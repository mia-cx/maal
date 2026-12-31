import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import type { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { handleHouseholdAdministrationRequest } from '$lib/server/household-administration/index.js';
import { HouseholdAdministrationRepository } from '$lib/server/household-administration/repository.js';
import { createReferralIdentity } from '$lib/server/referrals/identity.js';
import { settleEndedReferrals } from '$lib/server/referrals/invitations.js';
import { createInviteCode, hashInviteCode } from '$lib/domain/household/invites.js';
import { WorkOS } from '@workos-inc/node';

import { createMcpTestDatabase } from './mcp-test-helpers.js';
import { createWorkOSStandIn } from './workos-stand-in.js';

const signedIn = vi.hoisted(() => ({ workosUserId: 'user_anna' }));
vi.mock('$lib/server/sync/auth.js', () => ({
	authenticateSyncSlot: async () => ({ ...signedIn })
}));
// The wait that hides which addresses have an account. Nothing here measures it.
vi.mock('$lib/server/referrals/at-least.js', () => ({ atLeast: (work: unknown) => work }));

const invitePage = await import('../../src/routes/invite/[code]/+page.server.js');
const acceptPage = await import('../../src/routes/invite/accept/+page.server.js');
const callback = await import('../../src/routes/api/auth/callback/+server.js');
const settings = await import('../../src/routes/api/auth-slots/[slot]/referrals/+server.js');

const DAY = 86_400_000;
const ENDED = 'This invite link doesn’t work anymore';

let miniflare: Miniflare;
let database: D1Database;
let workos: ReturnType<typeof createWorkOSStandIn>;
let withinLimit: boolean;
let jar: Map<string, string>;

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-04T12:00:00.000Z') });
	({ miniflare, database } = await createMcpTestDatabase());
	workos = createWorkOSStandIn();
	vi.stubGlobal('fetch', workos.fetch);
	withinLimit = true;
	jar = new Map();
	signedIn.workosUserId = 'user_anna';
	workos.addUser('user_anna', 'anna@example.test', 'Anna');
	vi.setSystemTime(Date.now() + DAY);
});

afterEach(async () => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	await miniflare.dispose();
});

const wait = (milliseconds: number) => vi.setSystemTime(Date.now() + milliseconds);

const eventFor = (path: string, params: Record<string, string> = {}, form?: FormData) =>
	({
		params,
		url: new URL(path, 'https://maal.test'),
		request: new Request(
			new URL(path, 'https://maal.test'),
			form && { method: 'POST', body: form }
		),
		cookies: {
			get: (name: string) => jar.get(name),
			set: (name: string, value: string) => jar.set(name, value),
			delete: (name: string) => jar.delete(name)
		},
		getClientAddress: () => '203.0.113.1',
		platform: {
			env: {
				DB: database,
				WORKOS_API_KEY: 'sk_test',
				WORKOS_CLIENT_ID: 'client_test',
				WORKOS_COOKIE_PASSWORD: 'a'.repeat(32),
				MCP_CONNECT_RATE_LIMIT: { limit: async () => ({ success: withinLimit }) }
			}
		}
	}) as never;

/** What a route answers, also when it answers by throwing. */
const outcome = async (run: () => unknown): Promise<unknown> => {
	try {
		return await run();
	} catch (thrown) {
		return thrown;
	}
};
const statusOf = (answer: unknown) =>
	isHttpError(answer) || isActionFailure(answer) || isRedirect(answer) ? answer.status : 200;

const openLink = (code: string) =>
	outcome(() => invitePage.load(eventFor(`/invite/${code}`, { code })));
const askFor = (code: string, email: string) => {
	const form = new FormData();
	form.set('email', email);
	return outcome(() => invitePage.actions.default!(eventFor(`/invite/${code}`, { code }, form)));
};
const summary = async (workosUserId = 'user_anna') => {
	signedIn.workosUserId = workosUserId;
	const response = await settings.GET(eventFor('/', { slot: 'a'.repeat(32) }));
	return (await response.json()) as { code: string; joined: (string | null)[]; waiting: number };
};
const makeNewLink = async () => {
	const response = await settings.POST(eventFor('/', { slot: 'a'.repeat(32) }));
	return ((await response.json()) as { code: string }).code;
};

const lastToken = () => workos.invitations.at(-1)!.token;

/** Opens the link in an email, and returns the address of the hosted sign-in it leads to. */
const openEmail = async (token: string): Promise<URL> => {
	const answer = await outcome(() =>
		acceptPage.load(eventFor(`/invite/accept?invitation_token=${token}`))
	);
	if (!isRedirect(answer)) throw answer;
	return new URL(answer.location, 'https://maal.test');
};
/** Comes back from the hosted sign-in, and returns where Maal sends the browser. */
const comeBack = async (hosted: URL, code: string): Promise<URL> => {
	const state = encodeURIComponent(hosted.searchParams.get('state')!);
	const answer = await outcome(() =>
		callback.GET(eventFor(`/api/auth/callback?state=${state}&code=${code}`))
	);
	if (!isRedirect(answer)) throw answer;
	return new URL(answer.location, 'https://maal.test');
};
/** The whole way in for someone new. */
const joinThrough = async (code: string, id: string): Promise<URL> => {
	const email = `${id}@example.test`;
	expect(await askFor(code, email)).toEqual({ email, asked: true, days: 3 });
	const token = lastToken();
	const hosted = await openEmail(token);
	return comeBack(hosted, workos.signUp(token, id, email));
};

const settleAtNight = () =>
	settleEndedReferrals({
		database,
		identity: createReferralIdentity(new WorkOS('sk_test', { clientId: 'client_test' })),
		now: new Date().toISOString()
	});

const everythingStored = async (): Promise<string> => {
	const tables = ['users', 'referral_links', 'referrals', 'household_invites'];
	const rows = await Promise.all(
		tables.map((table) => database.prepare(`SELECT * FROM ${table}`).all())
	);
	return JSON.stringify(rows.map(({ results }) => results));
};

/** Presses "Join household" as this person. */
const joinHousehold = async (code: string, workosUserId: string): Promise<number> => {
	const response = await handleHouseholdAdministrationRequest(
		{
			...(eventFor('/') as object),
			request: new Request('https://maal.test/', {
				method: 'POST',
				body: JSON.stringify({ code })
			})
		} as never,
		'joinHousehold',
		{
			authenticate: async () => ({
				authSlotId: 'a'.repeat(32),
				workosUserId,
				activeOrganizationIds: []
			})
		}
	);
	return response.status;
};

const addHouseholdInvite = async (
	maxUses: number | null = null,
	lifetime = 30 * DAY
): Promise<string> => {
	await database.batch([
		database.prepare("INSERT OR IGNORE INTO users (workos_user_id) VALUES ('user_anna')"),
		database.prepare(
			"INSERT OR IGNORE INTO households (household_id, name, created_by_user_id) VALUES ('org_home', 'Home', 'user_anna')"
		)
	]);
	workos.memberships.push({ householdId: 'org_home', userId: 'user_anna', role: 'admin' });
	const code = createInviteCode();
	await new HouseholdAdministrationRepository(database).createInvite({
		householdId: 'org_home',
		codeHash: await hashInviteCode(code),
		createdByUserId: 'user_anna',
		roleSlug: 'member',
		maxUses,
		expiresAt: new Date(Date.now() + lifetime).toISOString(),
		now: new Date().toISOString()
	});
	return code;
};

describe('a personal invite link', () => {
	test('lets someone new in, counts them, and gives them a link of their own', async () => {
		const { code } = await summary();
		expect(await openLink(code)).toEqual({
			inviterName: 'Anna',
			open: true,
			household: false,
			signInHref: '/auth/login'
		});

		await askFor(code, 'bram@example.test');
		expect(await summary()).toMatchObject({ joined: [], waiting: 1 });
		const hosted = await openEmail(lastToken());
		expect(hosted.searchParams.get('invitation_token')).toBe(lastToken());
		expect(hosted.searchParams.get('screen_hint')).toBe('sign-up');
		const landing = await comeBack(
			hosted,
			workos.signUp(lastToken(), 'user_bram', 'bram@example.test', 'Bram')
		);

		expect(landing.pathname).toBe('/plan');
		expect(await summary()).toMatchObject({ code, joined: ['Bram'], waiting: 0 });
		const own = await summary('user_bram');
		expect(own).toMatchObject({ joined: [], waiting: 0 });
		expect(own.code).not.toBe(code);
		const { results } = await database
			.prepare('SELECT inviter_user_id, invited_user_id FROM referrals')
			.all();
		expect(results).toEqual([{ inviter_user_id: 'user_anna', invited_user_id: 'user_bram' }]);
	});

	test('stores no email address, and gives the token to nobody but the inbox', async () => {
		const { code } = await summary();
		const answer = await askFor(code, 'Bram@Example.test');
		expect(JSON.stringify(answer)).not.toContain(lastToken());
		expect((await everythingStored()).toLowerCase()).not.toMatch(/@|example\.test/);
	});

	test('has 5 places, and two people can never both get the last one', async () => {
		const { code } = await summary();
		for (const id of ['user_1', 'user_2', 'user_3', 'user_4']) await joinThrough(code, id);

		const answers = await Promise.all([
			askFor(code, 'left@example.test'),
			askFor(code, 'right@example.test')
		]);

		expect(answers.map(statusOf).sort()).toEqual([200, 409]);
		expect(await summary()).toMatchObject({ waiting: 1 });
		expect(await openLink(code)).toMatchObject({ open: false });
	});

	test('says the same about a link that ended and one that never existed', async () => {
		const { code } = await summary();
		const newCode = await makeNewLink();
		await database
			.prepare(
				`INSERT INTO account_deletion_requests (workos_user_id, state, requested_at, recoverable_until)
				 VALUES ('user_leaving', 'recoverable', '', '')`
			)
			.run();
		workos.addUser('user_leaving', 'leaving@example.test', 'Lea');
		const { code: leavingCode } = await summary('user_leaving');

		for (const ended of [code, leavingCode, 'ABCDEFGH2345', 'not-a-code']) {
			for (const answer of [await openLink(ended), await askFor(ended, 'bram@example.test')]) {
				expect(isHttpError(answer) && [answer.status, answer.body.message]).toEqual([404, ENDED]);
			}
		}
		expect(await openLink(newCode)).toMatchObject({ open: true });
		expect(workos.invitations).toEqual([]);
	});

	test('never shows an address that someone uses as their name', async () => {
		workos.addUser('user_mail', 'mail@example.test', 'mail@example.test');
		const { code } = await summary('user_mail');
		expect(await openLink(code)).toMatchObject({ inviterName: null });
		await askFor(code, 'bram@example.test');
		expect(workos.invitations[0]).toMatchObject({ inviterUserId: null });
	});
});

describe('an address', () => {
	test('with an account gets the same answer and holds a place in the same way', async () => {
		workos.addUser('user_bram', 'bram@example.test', 'Bram');
		const { code } = await summary();

		const existing = await askFor(code, 'bram@example.test');
		await askFor(code, 'bram@example.test');
		const afterExisting = await summary();
		const unknown = await askFor(code, 'chris@example.test');
		await askFor(code, 'chris@example.test');

		expect(existing).toEqual({ email: 'bram@example.test', asked: true, days: 3 });
		expect(unknown).toEqual({ email: 'chris@example.test', asked: true, days: 3 });
		expect(afterExisting.waiting).toBe(1);
		expect((await summary()).waiting).toBe(2);
	});

	test('typed again gets a few more emails, each ending the one before, for one place', async () => {
		const { code } = await summary();
		await askFor(code, 'bram@example.test');
		await askFor(code, 'bram@example.test');
		expect(workos.invitations).toHaveLength(1);
		for (let tries = 0; tries < 5; tries += 1) {
			wait(10 * 60_000);
			await askFor(code, 'BRAM@example.test');
		}
		expect(workos.invitations.map(({ state }) => state)).toEqual(['revoked', 'revoked', 'pending']);
		expect((await summary()).waiting).toBe(1);
	});

	test('that the waitlist invited already gets in through the link instead', async () => {
		await workos.fetch('https://api.workos.com/user_management/invitations', {
			method: 'POST',
			body: JSON.stringify({ email: 'bram@example.test', expires_in_days: 7 })
		});
		const { code } = await summary();
		await joinThrough(code, 'bram');
		expect(await summary()).toMatchObject({ joined: ['bram'], waiting: 0 });
	});

	test('that WorkOS refuses, or an outage, takes no place', async () => {
		const { code } = await summary();
		expect(statusOf(await askFor(code, 'someone@no-mail.test'))).toBe(400);
		expect(statusOf(await askFor(code, 'not an address'))).toBe(400);
		workos.faults.down = true;
		expect(statusOf(await askFor(code, 'bram@example.test'))).toBe(503);
		workos.faults.down = false;
		expect((await summary()).waiting).toBe(0);
	});
});

describe('an invitation', () => {
	test('from the waitlist or the dashboard leads to sign-up without taking a place', async () => {
		await workos.fetch('https://api.workos.com/user_management/invitations', {
			method: 'POST',
			body: JSON.stringify({ email: 'bram@example.test', expires_in_days: 7 })
		});
		const hosted = await openEmail(lastToken());
		const landing = await comeBack(
			hosted,
			workos.signUp(lastToken(), 'user_bram', 'bram@example.test')
		);
		expect(landing.pathname).toBe('/plan');
		expect(await openEmail(lastToken())).toMatchObject({ pathname: '/auth/login' });
	});

	test('that is unknown, ended or made up says that the link ended', async () => {
		const { code } = await summary();
		await askFor(code, 'bram@example.test');
		wait(4 * DAY);
		for (const token of [lastToken(), 'unknown', '', '../users/user_anna']) {
			await expect(openEmail(token)).rejects.toMatchObject({ status: 404 });
		}
	});

	test('used by someone who has an account gives the place back', async () => {
		workos.addUser('user_bram', 'bram@example.test', 'Bram');
		wait(DAY);
		const { code } = await summary();
		await askFor(code, 'bram.other@example.test');
		await comeBack(await openEmail(lastToken()), workos.signIn('user_bram', lastToken()));
		expect(await summary()).toMatchObject({ joined: [], waiting: 0 });
	});

	test('keeps its count when someone signs up, never comes back, and asks for another email', async () => {
		const { code } = await summary();
		await askFor(code, 'bram@example.test');
		workos.signUp(lastToken(), 'user_bram', 'bram@example.test', 'Bram');
		wait(DAY);

		expect(statusOf(await askFor(code, 'bram@example.test'))).toBe(200);
		wait(4 * DAY);
		await settleAtNight();
		expect(await summary()).toMatchObject({ joined: ['Bram'], waiting: 0 });
	});

	test('counts at night for someone who signed up and never came back, and is free when unused', async () => {
		const { code } = await summary();
		await askFor(code, 'bram@example.test');
		// They may sign up with another address than the one the email went to.
		workos.signUp(lastToken(), 'user_bram', 'other@example.test', 'Bram');
		await askFor(code, 'chris@example.test');

		wait(DAY);
		await settleAtNight();
		expect(await summary()).toMatchObject({ joined: [], waiting: 2 });
		wait(3 * DAY);
		expect(await settleAtNight()).toEqual({ settled: 2, failed: 0 });
		expect(await summary()).toMatchObject({ joined: ['Bram'], waiting: 0 });
	});
});

describe('a household invite link', () => {
	test('lets someone new in, who then joins the household without using a personal place', async () => {
		const code = await addHouseholdInvite();
		expect(await openLink(code)).toEqual({
			inviterName: 'Anna',
			open: true,
			household: true,
			signInHref: `/household?join=${code}`
		});

		const landing = await joinThrough(code, 'user_bram');
		expect(landing.pathname).toBe('/household');
		expect(landing.searchParams.get('join')).toBe(code);
		expect(await joinHousehold(code, 'user_bram')).toBe(200);
		expect(workos.memberships).toContainEqual({
			householdId: 'org_home',
			userId: 'user_bram',
			role: 'member'
		});
		expect(await summary()).toMatchObject({ joined: [], waiting: 0 });
	});

	test('keeps its own limit, and never opens sign-up to everyone', async () => {
		const small = await addHouseholdInvite(1);
		expect(statusOf(await askFor(small, 'one@example.test'))).toBe(200);
		expect(statusOf(await askFor(small, 'two@example.test'))).toBe(409);

		const unlimited = await addHouseholdInvite();
		const answers = [];
		for (let number = 0; number < 10; number += 1) {
			answers.push(statusOf(await askFor(unlimited, `person${number}@example.test`)));
		}
		expect(answers).toEqual([...Array(9).fill(200), 409]);
	});

	test('still leads to the household when the email is opened again before joining', async () => {
		const code = await addHouseholdInvite();
		await joinThrough(code, 'user_bram');

		const again = await openEmail(lastToken());
		expect([again.pathname, again.searchParams.get('join')]).toEqual(['/household', code]);

		expect(await joinHousehold(code, 'user_bram')).toBe(200);
		expect(await joinHousehold(code, 'user_bram')).toBe(200);
		const uses = await database.prepare('SELECT uses_count FROM household_invites').first();
		expect(uses).toEqual({ uses_count: 1 });
		// Nothing about the household stays behind once they are in it.
		expect(await database.prepare('SELECT household_code FROM referrals').first()).toEqual({
			household_code: null
		});
		expect((await openEmail(lastToken())).pathname).toBe('/auth/login');
	});

	test('leads to the household for someone who signed up and never came back', async () => {
		const code = await addHouseholdInvite(1);
		await askFor(code, 'bram@example.test');
		workos.signUp(lastToken(), 'user_bram', 'bram@example.test');

		expect((await openEmail(lastToken())).pathname).toBe('/household');
		expect(await joinHousehold(code, 'user_bram')).toBe(200);
	});

	test('keeps the last place for someone who signed up, until they join or 3 days pass', async () => {
		workos.addUser('user_dora', 'dora@example.test', 'Dora');
		const code = await addHouseholdInvite(1);
		await joinThrough(code, 'user_bram');

		expect(statusOf(await askFor(code, 'chris@example.test'))).toBe(409);
		expect(await joinHousehold(code, 'user_dora')).not.toBe(200);
		wait(4 * DAY);
		await settleAtNight();
		expect(statusOf(await askFor(code, 'chris@example.test'))).toBe(200);
		expect(await joinHousehold(code, 'user_dora')).toBe(200);
	});

	test('sends invitations that never outlast it, and says for how long they work', async () => {
		const long = await addHouseholdInvite();
		expect(await askFor(long, 'one@example.test')).toMatchObject({ days: 3 });
		const short = await addHouseholdInvite(null, 1.5 * DAY);
		expect(await askFor(short, 'two@example.test')).toMatchObject({ days: 1 });
		expect(workos.invitations.at(-1)!.expiresAt).toBe(Date.now() + DAY);

		const ending = await addHouseholdInvite(null, DAY / 2);
		expect(await askFor(ending, 'three@example.test')).toMatchObject({ days: 0 });
		const token = lastToken();
		expect((await openEmail(token)).searchParams.get('invitation_token')).toBe(token);
		wait(DAY / 2);
		await expect(openEmail(token)).rejects.toMatchObject({ status: 404 });
		expect(workos.invitations.at(-1)!.state).toBe('revoked');
	});
});

test('refuses a network that asks too often', async () => {
	const { code } = await summary();
	withinLimit = false;
	const answers = [
		await openLink(code),
		await askFor(code, 'bram@example.test'),
		await outcome(() => acceptPage.load(eventFor('/invite/accept?invitation_token=token_1')))
	];
	expect(answers.map(statusOf)).toEqual([429, 429, 429]);
	expect(workos.invitations).toEqual([]);
});
