import Dexie from 'dexie';
import type { Component } from 'svelte';
import { afterEach, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { readHouseholdPlan } from '$lib/client/household-plan.js';
import { openMaalDatabase, type MaalDatabase } from '$lib/client/local/database.js';
import AddMealDialog from '$lib/components/dashboard/add-meal-dialog.svelte';
import HouseholdSettings from '$lib/components/household/household-settings.svelte';
import LocalSettingsDialog from '$lib/components/local-settings-dialog.svelte';
import RecipeLinkField from '$lib/components/menu/recipe-link-field.svelte';
import {
	householdId,
	manager,
	member,
	paidPlan,
	seedKitchen,
	storedPrices,
	stubBilling,
	trialing
} from '../fixtures/kitchen-plan.js';
import WithPlan from '../fixtures/with-plan.svelte';
import '../../src/routes/layout.css';

vi.mock('$app/state', () => ({
	page: { url: new URL('https://maal.test/plan?settings=mcp'), state: {} }
}));

const databases: MaalDatabase[] = [];

afterEach(async () => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	for (const database of databases) database.close();
	await Promise.all(databases.map((database) => Dexie.delete(database.name)));
	databases.length = 0;
});

type Who = Parameters<typeof seedKitchen>[1] & { grant?: 'household' | 'personal' };

const seed = async ({ grant, ...who }: Who = {}) => {
	const database = await openMaalDatabase(`locked-settings-${crypto.randomUUID()}`);
	databases.push(database);
	const profileId = await seedKitchen(database, who);
	await database.remoteProjectionMeta.put(storedPrices(true));
	if (grant) {
		await database.authSlots.toCollection().modify({ planGrants: { [householdId]: grant } });
	}
	return { database, profileId };
};

const show = async (
	of: Component<never>,
	{ database, ...ids }: Awaited<ReturnType<typeof seed>>,
	props: Record<string, unknown> = {}
) =>
	render(WithPlan, {
		plan: await readHouseholdPlan(database, householdId, 'user_bob'),
		of: of as Component,
		given: { database, ...ids, ...props }
	});

const linkField = {
	sourceUrl: '',
	canImport: true,
	ready: true,
	busy: false,
	error: null,
	onimport: () => {}
};

/** Each place: how it opens, what is locked, and the control that is out of reach until there is a plan. */
const places = {
	sync: {
		open: async (seeded: Awaited<ReturnType<typeof seed>>) =>
			show(HouseholdSettings, seeded, { householdId }),
		label: 'Cloud sync',
		control: { role: 'link', name: 'Manage plan' }
	},
	invites: {
		open: async (seeded: Awaited<ReturnType<typeof seed>>) =>
			show(HouseholdSettings, seeded, { householdId }),
		label: 'Invite people',
		control: { role: 'button', name: 'Invite people' }
	},
	mcp: {
		open: async (seeded: Awaited<ReturnType<typeof seed>>) => show(LocalSettingsDialog, seeded),
		label: 'MCP keys',
		control: { role: 'button', name: 'Create MCP key' }
	},
	recipe: {
		open: async (seeded: Awaited<ReturnType<typeof seed>>) =>
			show(RecipeLinkField, seeded, linkField),
		label: 'Import',
		control: { role: 'button', name: 'Import' }
	},
	meal: {
		open: async (seeded: Awaited<ReturnType<typeof seed>>) => {
			const screen = await show(AddMealDialog, seeded, { open: true, recipes: [] });
			await page.getByRole('combobox').fill('https://example.test/soup');
			return screen;
		},
		label: 'Import recipe from a link',
		control: { role: 'option', name: 'Import recipe from a link' }
	}
} as const;
type Place = keyof typeof places;
const names = Object.keys(places) as Place[];

/** The controls of a place that a pointer, the keyboard and a screen reader can get to. */
const withinReach = ({ role, name }: (typeof places)[Place]['control']) =>
	page
		.getByRole(role, { name })
		.elements()
		.filter((control) => !control.closest('[inert]'));

test.each(names)('without a plan, %s is locked and leads to the plan page', async (name) => {
	stubBilling({});
	const { open, label, control } = places[name];
	await open(await seed());

	const lock = page.getByRole('group', { name: label, exact: true });
	await expect.element(lock.getByText('Requires a paid plan')).toBeVisible();
	await expect
		.element(lock.getByRole('link', { name: 'See plans' }))
		.toHaveAttribute('href', expect.stringMatching(new RegExp(`/subscribe\\?from=${name}$`)));
	expect(withinReach(control)).toHaveLength(0);
});

test.each(
	(
		[
			{ has: 'a paid plan', who: { capability: paidPlan } },
			{
				has: 'a grace period',
				who: {
					capability: { ...paidPlan, state: 'grace', graceUntil: paidPlan.validUntil } as const
				}
			},
			{ has: 'a household grant', who: { grant: 'household' } },
			{ has: 'a grant for Bob alone', who: { grant: 'personal' } }
		] satisfies { has: string; who: Who }[]
	).flatMap((plan) => names.map((name) => ({ ...plan, name })))
)('with $has, $name is open, except inviting on a grant for one person', async ({ who, name }) => {
	stubBilling({});
	const { open, label, control } = places[name];
	await open(await seed(who));
	await expect.element(page.getByRole(control.role, { name: control.name }).first()).toBeVisible();

	// Whoever Bob invites has no plan through his own grant, and would see an empty household.
	const locked = who.grant === 'personal' && name === 'invites';
	expect(withinReach(control)).toHaveLength(locked ? 0 : 1);
	expect(page.getByRole('group', { name: label, exact: true }).elements()).toHaveLength(
		locked ? 1 : 0
	);
});

test('locked MCP keys ask the server for nothing', async () => {
	stubBilling({});
	await places.mcp.open(await seed());
	await expect.element(page.getByText('Requires a paid plan')).toBeVisible();
	await expect.element(page.getByText('MCP server address').first()).toBeVisible();

	await new Promise((resolve) => setTimeout(resolve, 200));
	expect(fetch).not.toHaveBeenCalled();
});

test('a member who can’t manage reads who can start a plan, and gets no button for it', async () => {
	stubBilling({});
	await places.sync.open(await seed({ permissions: member }));

	const lock = page.getByRole('group', { name: 'Cloud sync' });
	await expect.element(lock.getByText('Alice can start a plan for this household.')).toBeVisible();
	expect(page.getByRole('link').elements()).toHaveLength(0);
});

test.each(
	[360, 1280].flatMap((width) =>
		[manager, member].map((permissions) => ({
			width,
			permissions,
			who: permissions === manager ? 'manager' : 'member'
		}))
	)
)(
	'at $width wide, a $who can type a link without a plan, and nothing stands on the field',
	async ({ width, permissions }) => {
		await page.viewport(width, 800);
		await show(RecipeLinkField, await seed({ permissions }), linkField);
		const words = page.getByText('Requires a paid plan');
		await expect.element(words).toBeVisible();

		const field = page.getByRole('textbox', { name: 'Link' });
		await field.fill('https://example.test/soup');
		await expect.element(field).toHaveValue('https://example.test/soup');
		const overlay = words.element().parentElement!.getBoundingClientRect();
		expect(overlay.top).toBeGreaterThanOrEqual(field.element().getBoundingClientRect().bottom);
	}
);

test.each([360, 1280])(
	'at %i wide, nothing on the household page moves when a trial starts',
	async (width) => {
		await page.viewport(width, 900);
		stubBilling({});
		const seeded = await seed({ permissions: manager });
		await places.sync.open(seeded);
		const place = (name: string) =>
			page.getByRole('heading', { name }).element().getBoundingClientRect().top;
		await expect.element(page.getByText('Requires a paid plan').first()).toBeVisible();
		const before = ['Basic settings', 'Appliances'].map(place);

		await seeded.database.billingCapabilities.put(trialing);

		await expect.element(page.getByText('Trial until January 27, 2099')).toBeVisible();
		expect(page.getByText('Requires a paid plan').elements()).toHaveLength(0);
		for (const [index, name] of ['Basic settings', 'Appliances'].entries()) {
			expect(place(name)).toBeCloseTo(before[index]!, 0);
		}
	}
);

test('Cloud sync says what still waits, and only then that everything is synced', async () => {
	stubBilling({});
	const seeded = await seed({ capability: paidPlan });
	const { database } = seeded;
	await places.sync.open(seeded);
	await expect.element(page.getByText('Not everything is synced yet')).toBeVisible();

	const scope = { cursor: 1, bootstrapGeneration: 1, retainedFloor: 0, state: 'idle' } as const;
	const upload = { priorityBoundary: null, lastAggregateId: null, processedCount: 0 };
	for (const [scopeKind, scopeId] of [
		['household', householdId],
		['user', 'user_bob']
	] as const) {
		await database.syncScopes.put({
			...scope,
			scopeKind,
			scopeId,
			leaseOwner: null,
			leaseExpiresAt: null,
			lastSuccessAt: '2026-12-29T09:30:00.000Z',
			lastErrorCode: null
		});
		await database.backfillCheckpoints.put({
			...upload,
			scopeKind,
			scopeId,
			entityKind: scopeKind === 'user' ? 'recipe' : 'meal',
			state: 'complete'
		});
	}
	await expect.element(page.getByText('Everything is synced')).toBeVisible();

	const change = {
		mutationId: 'mutation',
		authSlotId: 'b'.repeat(32),
		scopeKind: 'user',
		scopeId: 'user_bob',
		status: 'pending',
		occurredAt: '2026-12-29T09:31:00.000Z',
		aggregateId: 'recipe',
		entityKind: 'recipe',
		conflictGroup: 'content',
		operation: 'upsert',
		originDeviceId: 'device',
		payload: null,
		nextAttemptAt: '2026-12-29T09:31:00.000Z',
		attempts: 0
	} as const;
	await database.outbox.put(change);
	await expect.element(page.getByText('1 change waiting')).toBeVisible();

	// Too large for the server, so this device alone has it, until a smaller version arrives there.
	await database.outbox.put({
		...change,
		status: 'rejected',
		rejectionCode: 'backfill_payload_too_large'
	});
	await expect.element(page.getByText('Not everything is synced yet')).toBeVisible();
	await database.outbox.put({
		...change,
		mutationId: 'smaller',
		status: 'acknowledged',
		occurredAt: '2026-12-29T09:32:00.000Z'
	});
	await expect.element(page.getByText('Everything is synced')).toBeVisible();
});
