import 'fake-indexeddb/auto';

import Dexie from 'dexie';
import { Schema } from 'effect';
import { uuidv7 } from 'uuidv7';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
	AuthSlotCapacityExceeded,
	MAX_AUTHENTICATED_SLOTS,
	type AuthSlotId
} from '$lib/auth-slots/index.js';
import {
	AuthSlotMetadataUnavailable,
	projectAuthCallback,
	refreshActiveProfileSlot,
	retainedAuthSlots,
	takeAuthCallbackMarker
} from '$lib/client/auth-slot-projection.js';
import { refreshBillingProjection } from '$lib/client/billing.js';
import { readActiveFeatureFlags } from '$lib/client/feature-previews.js';
import { openMaalDatabase, type MaalDatabase } from '$lib/client/local/database.js';
import { detachHouseholdSnapshot, listHouseholdsForProfile } from '$lib/client/local/households.js';
import {
	finalizeProfileSignOut,
	lockProfile,
	markProfileReauthRequired,
	requestProfilePinReset,
	setProfilePin,
	switchActiveProfile
} from '$lib/client/local/profiles.js';
import type { AuthSlotRecord, OutboxRecord } from '$lib/client/local/records.js';
import type { BillingCapability } from '$lib/domain/billing/contracts.js';
import {
	ProfileSchema,
	type Household,
	type Membership,
	type Profile
} from '$lib/domain/household/contracts.js';

const ALICE_SLOT = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as AuthSlotId;
const BOB_SLOT = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' as AuthSlotId;
const timestamp = '2026-08-22T09:00:00.000Z' as const;
const databases: MaalDatabase[] = [];

const openDatabase = async (): Promise<MaalDatabase> => {
	const database = await openMaalDatabase(`auth-projection-${crypto.randomUUID()}`);
	databases.push(database);
	return database;
};

afterEach(async () => {
	for (const database of databases) database.close();
	await Promise.all(databases.map((database) => Dexie.delete(database.name)));
	databases.length = 0;
});

const profile = (workosUserId: string, displayName: string): Profile =>
	Schema.decodeUnknownSync(ProfileSchema)({
		profileId: uuidv7(),
		workosUserId,
		displayName,
		email: `${displayName.toLowerCase()}@example.test`,
		profilePictureUrl: null,
		locale: 'en-NL',
		timezone: 'Europe/Amsterdam',
		pinSalt: null,
		pinVerifier: null,
		lockPolicy: 'none',
		lastUsedAt: timestamp,
		authState: 'authenticated'
	});

const addSlot = async (database: MaalDatabase, owner: Profile, authSlotId: AuthSlotId) => {
	await database.authSlots.add({
		authSlotId,
		profileId: owner.profileId,
		workosUserId: owner.workosUserId,
		sessionState: 'authenticated',
		lastRefreshedAt: timestamp,
		lastVerifiedAt: timestamp,
		nextRetryAt: null,
		retryCount: 0
	});
};

const localRecipe = () => ({
	id: uuidv7(),
	ownerUserId: 'user_alice',
	schemaVersion: 1,
	revision: 1,
	createdAt: timestamp,
	updatedAt: timestamp,
	deletedAt: null,
	conflictClocks: {}
});

const queuedMutation = (
	authSlotId: string,
	overrides: Partial<OutboxRecord> = {}
): OutboxRecord => ({
	mutationId: uuidv7(),
	authSlotId,
	scopeKind: 'household',
	scopeId: 'org_canal',
	status: 'pending',
	occurredAt: timestamp,
	aggregateId: uuidv7(),
	entityKind: 'meal',
	conflictGroup: 'meal',
	operation: 'upsert',
	originDeviceId: 'device',
	payload: {},
	nextAttemptAt: timestamp,
	attempts: 0,
	...overrides
});

const authenticatedResponse = (
	authSlotId: AuthSlotId,
	workosUserId: string,
	firstName: string,
	proof: { freshAuthentication?: true; pinResetNonce?: string; featureFlags?: string[] } = {
		freshAuthentication: true
	}
) =>
	new Response(
		JSON.stringify({
			schemaVersion: 1,
			authSlotId,
			status: 'authenticated',
			workosUserId,
			email: `${firstName.toLowerCase()}@example.test`,
			firstName,
			lastName: 'de Vries',
			profilePictureUrl: null,
			verifiedAt: timestamp,
			...proof,
			households: [],
			sealedSession: 'must be discarded'
		}),
		{ status: 200, headers: { 'content-type': 'application/json' } }
	);

test('projects feature flags only for the active authenticated slot', async () => {
	const database = await openDatabase();
	const project = (authSlotId: AuthSlotId, response: Response) =>
		projectAuthCallback(
			database,
			{ authSlotId, authStatus: 'authenticated' },
			{
				fetcher: async () => response,
				locale: 'en-NL',
				timezone: null,
				now: timestamp
			}
		);
	const alice = await project(
		ALICE_SLOT,
		authenticatedResponse(ALICE_SLOT, 'user_alice', 'Alice', {
			featureFlags: ['pantry', 'grocery-rollup']
		})
	);
	expect(alice.state).toBe('authenticated');
	await expect(readActiveFeatureFlags(database)).resolves.toEqual(['pantry', 'grocery-rollup']);

	await project(BOB_SLOT, authenticatedResponse(BOB_SLOT, 'user_bob', 'Bob'));
	await expect(readActiveFeatureFlags(database)).resolves.toEqual([]);
	await switchActiveProfile(database, alice.profileId!);
	await expect(readActiveFeatureFlags(database)).resolves.toEqual(['pantry', 'grocery-rollup']);

	await project(ALICE_SLOT, authenticatedResponse(ALICE_SLOT, 'user_alice', 'Alice'));
	await expect(readActiveFeatureFlags(database)).resolves.toEqual([]);
});

describe('auth callback marker', () => {
	test('removes only callback parameters before work starts and cannot replay from the clean URL', () => {
		const replacements: string[] = [];
		const url = new URL(
			`https://maal.test/plan?view=week&authSlot=${ALICE_SLOT}&authStatus=authenticated#dinner`
		);

		expect(takeAuthCallbackMarker(url, (value) => replacements.push(value))).toEqual({
			authSlotId: ALICE_SLOT,
			authStatus: 'authenticated'
		});
		expect(replacements).toEqual(['/plan?view=week#dinner']);

		const clean = new URL(replacements[0]!, url.origin);
		expect(takeAuthCallbackMarker(clean, (value) => replacements.push(value))).toBeNull();
		expect(replacements).toHaveLength(1);
	});
});

const householdOf = (householdId: string): Household => ({
	householdId,
	name: householdId,
	locale: 'en-NL',
	timezone: null,
	weekStartsOn: 1,
	defaultPlannedYield: 4,
	preferredDinnerTime: null,
	stalenessThresholdMinutes: 180,
	createdByUserId: 'user_alice',
	deletionState: 'active',
	localOnly: false,
	schemaVersion: 1,
	revision: 1,
	createdAt: timestamp,
	updatedAt: timestamp,
	deletedAt: null,
	conflictClocks: {}
});

const membershipOf = (householdId: string, overrides: Partial<Membership> = {}): Membership => ({
	membershipId: `membership_${householdId}`,
	householdId,
	workosUserId: 'user_alice',
	roleSlug: 'member',
	permissions: ['meals:read'],
	status: 'active',
	directoryManaged: false,
	workosCreatedAt: timestamp,
	lastVerifiedAt: timestamp,
	updatedAt: timestamp,
	detachedAt: null,
	denialCode: null,
	source: 'workos',
	...overrides
});

const unpaid = (householdId: string): BillingCapability => ({
	householdId,
	state: 'disabled',
	stripeStatus: null,
	subscriberUserId: null,
	stripePriceId: null,
	currentPeriodEnd: null,
	interruptionStartedAt: null,
	graceUntil: null,
	validUntil: null,
	cancelAtPeriodEnd: false,
	stale: false,
	source: 'stripe-d1'
});

describe('background refresh of the open profile', () => {
	/** Alice's profile is open and her refresh is waiting for the server when `meanwhile` runs. */
	const refreshDuring = async (
		meanwhile: (database: MaalDatabase, alice: Profile, bob: Profile) => Promise<unknown>,
		answer: () => Response | Promise<Response> = () =>
			authenticatedResponse(ALICE_SLOT, 'user_alice', 'Alicia', {}),
		before?: (database: MaalDatabase) => Promise<unknown>
	) => {
		const database = await openDatabase();
		const alice = profile('user_alice', 'Alice');
		const bob = profile('user_bob', 'Bob');
		await database.profiles.bulkAdd([alice, bob]);
		await addSlot(database, alice, ALICE_SLOT);
		await addSlot(database, bob, BOB_SLOT);
		await switchActiveProfile(database, alice.profileId);
		await before?.(database);
		await refreshActiveProfileSlot(database, {
			fetcher: async () => {
				await meanwhile(database, alice, bob);
				return answer();
			}
		});
		return { database, alice, bob };
	};

	/** What a refresh leaves of `cached` memberships when the server lists only `listed`. */
	const membershipsAfterRefresh = async (
		cached: readonly Membership[],
		listed: readonly Membership[],
		extra: object = {}
	) => {
		const database = await openDatabase();
		const alice = profile('user_alice', 'Alice');
		await database.profiles.add(alice);
		await addSlot(database, alice, ALICE_SLOT);
		await switchActiveProfile(database, alice.profileId);
		await database.households.bulkPut(cached.map((row) => householdOf(row.householdId)));
		await database.memberships.bulkPut([...cached]);
		await refreshActiveProfileSlot(database, {
			fetcher: async () => {
				const body = await authenticatedResponse(ALICE_SLOT, 'user_alice', 'Alice', {}).json();
				return Response.json({
					...(body as object),
					...extra,
					households: listed.map((membership) => ({
						household: householdOf(membership.householdId),
						membership,
						capability: unpaid(membership.householdId),
						planGrant: 'personal'
					}))
				});
			}
		});
		return database;
	};

	test('takes the new membership of someone who rejoined from another device', async () => {
		const earlier = membershipOf('org_family', {
			membershipId: 'membership_before',
			status: 'detached',
			detachedAt: timestamp
		});
		const database = await membershipsAfterRefresh([earlier], [membershipOf('org_family')]);

		expect(await database.memberships.toArray()).toEqual([membershipOf('org_family')]);
		expect((await database.authSlots.get(ALICE_SLOT))?.planGrants).toEqual({
			org_family: 'personal'
		});
	});

	test('detaches a household the person was removed from, but not one joined after the answer', async () => {
		const joinedSince = membershipOf('org_new', { lastVerifiedAt: '2026-08-22T09:00:01.000Z' });
		const database = await membershipsAfterRefresh(
			[membershipOf('org_family'), membershipOf('org_left'), joinedSince],
			[membershipOf('org_family')]
		);

		const statuses = (await database.memberships.toArray()).map((row) => [
			row.householdId,
			row.status
		]);
		expect(Object.fromEntries(statuses)).toEqual({
			org_family: 'active',
			org_left: 'detached',
			org_new: 'active'
		});
	});

	test('keeps the households of an account that can still be restored', async () => {
		const recoverableUntil = '2026-09-21T09:00:00.000Z';
		const database = await membershipsAfterRefresh([membershipOf('org_family')], [], {
			accountDeletion: { recoverableUntil }
		});

		expect(await database.memberships.toArray()).toEqual([membershipOf('org_family')]);
		expect(await database.authSlots.get(ALICE_SLOT)).toMatchObject({
			sessionState: 'reauthRequired',
			accountRecoverableUntil: recoverableUntil
		});
	});

	test('updates the profile it asked about and leaves the newly chosen one open', async () => {
		const { database, alice, bob } = await refreshDuring((database, _alice, bob) =>
			switchActiveProfile(database, bob.profileId)
		);
		expect((await database.uiState.get('activeProfileId'))?.value).toBe(bob.profileId);
		expect((await database.profiles.get(alice.profileId))?.displayName).toBe('Alicia de Vries');
	});

	test('does not sign a profile back in after it signed out', async () => {
		const { database } = await refreshDuring((database) => database.authSlots.delete(ALICE_SLOT));
		expect(await database.authSlots.get(ALICE_SLOT)).toBeUndefined();
	});

	test.each([
		{
			since: 'signed out',
			meanwhile: (database: MaalDatabase, alice: Profile): Promise<unknown> =>
				finalizeProfileSignOut(database, alice.profileId),
			sessionState: 'revoked',
			authState: 'signedOut'
		},
		{
			since: 'signed in again',
			meanwhile: (database: MaalDatabase): Promise<unknown> =>
				database.authSlots.update(ALICE_SLOT, { lastVerifiedAt: '2026-08-22T09:00:01.000Z' }),
			sessionState: 'authenticated',
			authState: 'authenticated'
		},
		{
			since: 'done nothing',
			meanwhile: async (): Promise<unknown> => undefined,
			sessionState: 'reauthRequired',
			authState: 'reauthRequired'
		}
	])(
		'a refused refresh leaves $authState for someone who has $since',
		async ({ meanwhile, sessionState, authState }) => {
			const { database, alice } = await refreshDuring(meanwhile, () =>
				Response.json({ schemaVersion: 1, authSlotId: ALICE_SLOT, status: 'reauthRequired' })
			);
			expect((await database.authSlots.get(ALICE_SLOT))?.sessionState).toBe(sessionState);
			expect((await database.profiles.get(alice.profileId))?.authState).toBe(authState);
		}
	);

	test('keeps the household, trial and grant that arrived while the server answered', async () => {
		const trial: BillingCapability = {
			...unpaid('org_new'),
			state: 'enabled',
			stripeStatus: 'trialing',
			validUntil: '2026-09-21T09:00:00.000Z'
		};
		const { database } = await refreshDuring(
			async (database) => {
				// Its creation started before the refresh, so the server verified it earlier.
				await database.memberships.bulkPut([
					membershipOf('org_new', { lastVerifiedAt: '2026-08-22T08:59:59.000Z' }),
					membershipOf('org_listed')
				]);
				await database.billingCapabilities.bulkPut([
					trial,
					{ ...trial, householdId: 'org_listed' }
				]);
				await database.authSlots.update(ALICE_SLOT, {
					planGrants: { org_new: 'personal', org_listed: 'personal' }
				});
			},
			async () =>
				Response.json({
					...((await authenticatedResponse(
						ALICE_SLOT,
						'user_alice',
						'Alice',
						{}
					).json()) as object),
					// The server already lists this one, but from before its trial and grant.
					households: [
						{
							household: householdOf('org_listed'),
							membership: membershipOf('org_listed'),
							capability: unpaid('org_listed')
						}
					]
				})
		);

		expect((await database.memberships.toArray()).map(({ status }) => status)).toEqual([
			'active',
			'active'
		]);
		expect((await database.billingCapabilities.toArray()).map(({ state }) => state)).toEqual([
			'enabled',
			'enabled'
		]);
		expect((await database.authSlots.get(ALICE_SLOT))?.planGrants).toEqual({
			org_new: 'personal',
			org_listed: 'personal'
		});
	});

	test('takes the plan and grant the server lists after a refused sync switched them off here', async () => {
		const paid: BillingCapability = {
			...unpaid('org_listed'),
			state: 'enabled',
			stripeStatus: 'active',
			validUntil: '2026-09-21T09:00:00.000Z'
		};
		const { database } = await refreshDuring(
			async (database) => {
				await database.billingCapabilities.update('org_listed', { state: 'disabled' });
				await database.authSlots.update(ALICE_SLOT, { planGrants: {} });
			},
			async () =>
				Response.json({
					...((await authenticatedResponse(
						ALICE_SLOT,
						'user_alice',
						'Alice',
						{}
					).json()) as object),
					households: [
						{
							household: householdOf('org_listed'),
							membership: membershipOf('org_listed'),
							capability: paid,
							planGrant: 'personal'
						}
					]
				}),
			async (database) => {
				await database.billingCapabilities.put(paid);
				await database.authSlots.update(ALICE_SLOT, { planGrants: { org_listed: 'personal' } });
			}
		);

		expect((await database.billingCapabilities.get('org_listed'))?.state).toBe('enabled');
		expect((await database.authSlots.get(ALICE_SLOT))?.planGrants).toEqual({
			org_listed: 'personal'
		});
	});

	test('a plan the server lists stays when an older billing answer arrives after it', async () => {
		const { promise: answer, resolve: answerLate } = Promise.withResolvers<Response>();
		let late: Promise<unknown> = Promise.resolve();
		const { database } = await refreshDuring(
			async () => {},
			async () =>
				Response.json({
					...((await authenticatedResponse(
						ALICE_SLOT,
						'user_alice',
						'Alice',
						{}
					).json()) as object),
					households: [
						{
							household: householdOf('org_listed'),
							membership: membershipOf('org_listed'),
							capability: {
								...unpaid('org_listed'),
								state: 'enabled',
								stripeStatus: 'active',
								validUntil: '2026-09-21T09:00:00.000Z'
							}
						}
					]
				}),
			async (database) => {
				const { profileId } = (await database.authSlots.get(ALICE_SLOT))!;
				late = refreshBillingProjection(database, profileId, 'org_listed', () => answer);
			}
		);
		const prices = [
			{
				id: 'price_month',
				lookupKey: 'maal_monthly_v1',
				amountMinor: 300,
				currency: 'eur',
				interval: 'month',
				intervalCount: 1
			}
		];
		answerLate(
			Response.json({
				schemaVersion: 1,
				capability: unpaid('org_listed'),
				prices,
				trialAvailable: true,
				trialUnavailableReason: null,
				refreshedAt: '2026-08-21T09:00:00.000Z'
			})
		);
		await late;

		expect((await database.billingCapabilities.get('org_listed'))?.state).toBe('enabled');
		// The server's list has no prices, so the first ones to arrive are still worth keeping.
		expect((await database.remoteProjectionMeta.get('billing:org_listed'))?.value).toMatchObject({
			prices
		});
	});

	test('keeps the restore deadline of an account scheduled for deletion while the server answered', async () => {
		const accountRecoverableUntil = '2026-09-21T09:00:00.000Z';
		const { database } = await refreshDuring((database) =>
			markProfileReauthRequired(database, ALICE_SLOT, { accountRecoverableUntil })
		);
		expect(await database.authSlots.get(ALICE_SLOT)).toMatchObject({
			sessionState: 'reauthRequired',
			accountRecoverableUntil
		});
	});

	test('an accepted refresh does not replace what a newer sign-in in another tab stored', async () => {
		const { database, alice } = await refreshDuring((database) =>
			database.authSlots.update(ALICE_SLOT, {
				lastVerifiedAt: '2026-08-22T09:00:01.000Z',
				planGrants: { org_family: 'personal' }
			})
		);
		expect((await database.authSlots.get(ALICE_SLOT))?.planGrants).toEqual({
			org_family: 'personal'
		});
		expect((await database.profiles.get(alice.profileId))?.displayName).toBe('Alice');
	});
});

describe('auth callback projection', () => {
	test('projects household membership and paid capability before fresh-device authentication returns', async () => {
		const database = await openDatabase();
		const home = {
			householdId: 'org_family',
			name: 'Family kitchen',
			locale: 'en-NL',
			timezone: 'Europe/Amsterdam',
			weekStartsOn: 1,
			defaultPlannedYield: 4,
			preferredDinnerTime: '18:30',
			stalenessThresholdMinutes: 180,
			createdByUserId: 'user_alice',
			deletionState: 'active',
			localOnly: false,
			schemaVersion: 1,
			revision: 1,
			createdAt: timestamp,
			updatedAt: timestamp,
			deletedAt: null,
			conflictClocks: {}
		} as const;
		const aliceMembership = {
			membershipId: 'membership_alice',
			householdId: home.householdId,
			workosUserId: 'user_alice',
			roleSlug: 'admin',
			permissions: [
				'households:write',
				'recipes:read',
				'recipes:write',
				'meals:read',
				'meals:write'
			],
			status: 'active',
			directoryManaged: false,
			workosCreatedAt: timestamp,
			lastVerifiedAt: timestamp,
			updatedAt: timestamp,
			detachedAt: null,
			denialCode: null,
			source: 'workos'
		} as const;
		const capability = {
			householdId: home.householdId,
			state: 'enabled',
			stripeStatus: 'active',
			subscriberUserId: 'user_alice',
			stripePriceId: 'price_monthly',
			currentPeriodEnd: '2026-09-22T09:00:00.000Z',
			interruptionStartedAt: null,
			graceUntil: null,
			validUntil: '2026-09-22T09:00:00.000Z',
			cancelAtPeriodEnd: false,
			stale: false,
			source: 'stripe-d1'
		} as const;
		const fetcher = vi.fn(async () => {
			const response = await authenticatedResponse(ALICE_SLOT, 'user_alice', 'Alice');
			const body = (await response.json()) as Record<string, unknown>;
			return Response.json({
				...body,
				households: [{ household: home, membership: aliceMembership, capability }]
			});
		});

		const outcome = await projectAuthCallback(
			database,
			{ authSlotId: ALICE_SLOT, authStatus: 'authenticated' },
			{ fetcher, now: timestamp }
		);

		expect(outcome.state).toBe('authenticated');
		await expect(database.households.get(home.householdId)).resolves.toEqual(home);
		await expect(database.memberships.get(aliceMembership.membershipId)).resolves.toEqual(
			aliceMembership
		);
		await expect(database.billingCapabilities.get(home.householdId)).resolves.toEqual(capability);
		await expect(database.uiState.get(`activeHouseholdId:${outcome.profileId}`)).resolves.toEqual({
			key: `activeHouseholdId:${outcome.profileId}`,
			value: home.householdId
		});
	});

	test('adds Bob, selects him, and keeps Alice plus all unrelated local data', async () => {
		const database = await openDatabase();
		const alice = profile('user_alice', 'Alice');
		await database.profiles.add(alice);
		await addSlot(database, alice, ALICE_SLOT);
		await database.uiState.put({ key: 'activeProfileId', value: alice.profileId });
		await database.households.add({
			schemaVersion: 1,
			revision: 1,
			createdAt: timestamp,
			updatedAt: timestamp,
			deletedAt: null,
			conflictClocks: {},
			householdId: 'org_canal',
			name: 'Canal kitchen',
			locale: 'en-NL',
			timezone: 'Europe/Amsterdam',
			weekStartsOn: 1,
			defaultPlannedYield: 4,
			preferredDinnerTime: null,
			stalenessThresholdMinutes: 180,
			createdByUserId: 'user_alice',
			deletionState: 'active',
			localOnly: false
		});
		await database.recipes.add(localRecipe());

		const fetcher = vi.fn(async () => authenticatedResponse(BOB_SLOT, 'user_bob', 'Bob'));
		const outcome = await projectAuthCallback(
			database,
			{ authSlotId: BOB_SLOT, authStatus: 'authenticated' },
			{ fetcher, locale: 'en-NL', timezone: 'Europe/Amsterdam', now: timestamp }
		);

		expect(fetcher).toHaveBeenCalledWith(`/api/auth-slots/${BOB_SLOT}/`, {
			method: 'GET',
			credentials: 'same-origin',
			cache: 'no-store',
			headers: { accept: 'application/json' }
		});
		expect(outcome).toMatchObject({ state: 'authenticated', authSlotId: BOB_SLOT });
		await expect(database.profiles.count()).resolves.toBe(2);
		await expect(database.authSlots.count()).resolves.toBe(2);
		await expect(database.authSlots.get(ALICE_SLOT)).resolves.toMatchObject({
			profileId: alice.profileId,
			workosUserId: 'user_alice',
			sessionState: 'authenticated'
		});
		const bob = await database.profiles.where('workosUserId').equals('user_bob').first();
		expect(bob).toMatchObject({ displayName: 'Bob de Vries', authState: 'authenticated' });
		await expect(database.uiState.get('activeProfileId')).resolves.toMatchObject({
			value: bob?.profileId
		});
		await expect(database.households.count()).resolves.toBe(1);
		await expect(database.recipes.count()).resolves.toBe(1);
		await expect(database.userAttributions.get('user_bob')).resolves.toMatchObject({
			displayName: 'Bob de Vries'
		});
		expect(
			JSON.stringify({
				profiles: await database.profiles.toArray(),
				authSlots: await database.authSlots.toArray(),
				attributions: await database.userAttributions.toArray()
			})
		).not.toContain('must be discarded');
	});

	test('reauthenticates Alice idempotently without replacing Bob or Alice local state', async () => {
		const database = await openDatabase();
		const alice = {
			...profile('user_alice', 'Alice'),
			pinSalt: 'salt',
			pinVerifier: 'verifier',
			lockPolicy: 'pin' as const,
			authState: 'reauthRequired' as const
		};
		const bob = profile('user_bob', 'Bob');
		await database.profiles.bulkAdd([alice, bob]);
		await addSlot(database, alice, ALICE_SLOT);
		await addSlot(database, bob, BOB_SLOT);
		await database.authSlots.update(ALICE_SLOT, { sessionState: 'reauthRequired' });
		await database.uiState.bulkPut([
			{ key: 'activeProfileId', value: bob.profileId },
			{ key: `profileLock:${alice.profileId}`, value: true }
		]);
		const fetcher = vi.fn(async () => authenticatedResponse(ALICE_SLOT, 'user_alice', 'Alice'));

		for (let attempt = 0; attempt < 2; attempt += 1) {
			await projectAuthCallback(
				database,
				{ authSlotId: ALICE_SLOT, authStatus: 'authenticated' },
				{ fetcher, now: timestamp }
			);
		}

		await expect(database.profiles.count()).resolves.toBe(2);
		await expect(database.authSlots.count()).resolves.toBe(2);
		await expect(database.profiles.get(alice.profileId)).resolves.toMatchObject({
			authState: 'authenticated',
			pinSalt: 'salt',
			pinVerifier: 'verifier',
			lockPolicy: 'pin'
		});
		await expect(database.uiState.get(`profileLock:${alice.profileId}`)).resolves.toMatchObject({
			value: false
		});
		await expect(database.uiState.get('activeProfileId')).resolves.toMatchObject({
			value: alice.profileId
		});
		await expect(database.authSlots.get(BOB_SLOT)).resolves.toMatchObject({
			profileId: bob.profileId,
			sessionState: 'authenticated'
		});
	});

	test('rejects a ninth authenticated profile without changing the existing projection', async () => {
		const database = await openDatabase();
		for (let index = 0; index < MAX_AUTHENTICATED_SLOTS; index += 1) {
			const retained = profile(`user_${index}`, `Cook ${index}`);
			await database.profiles.add(retained);
			await addSlot(database, retained, index.toString(16).padStart(32, '0') as AuthSlotId);
		}
		await database.uiState.put({ key: 'activeProfileId', value: 'original-profile' });
		const fetcher = vi.fn(async () => authenticatedResponse(BOB_SLOT, 'user_nine', 'Nine'));

		await expect(
			projectAuthCallback(
				database,
				{ authSlotId: BOB_SLOT, authStatus: 'authenticated' },
				{ fetcher }
			)
		).rejects.toBeInstanceOf(AuthSlotCapacityExceeded);

		expect(fetcher).toHaveBeenLastCalledWith(`/api/auth-slots/${BOB_SLOT}/?preserveIdentity=true`, {
			method: 'DELETE'
		});
		await expect(database.profiles.count()).resolves.toBe(MAX_AUTHENTICATED_SLOTS);
		await expect(database.authSlots.count()).resolves.toBe(MAX_AUTHENTICATED_SLOTS);
		await expect(database.profiles.where('workosUserId').equals('user_nine').count()).resolves.toBe(
			0
		);
		await expect(database.userAttributions.get('user_nine')).resolves.toBeUndefined();
		await expect(database.uiState.get('activeProfileId')).resolves.toMatchObject({
			value: 'original-profile'
		});
	});

	test('leaves reauth-required and signed-out profiles out of the eight-slot count', async () => {
		const database = await openDatabase();
		const views: { profile: Profile; slot: AuthSlotRecord }[] = [];
		for (let index = 0; index < MAX_AUTHENTICATED_SLOTS; index += 1) {
			const retained = profile(`user_${index}`, `Cook ${index}`);
			const authSlotId = index.toString(16).padStart(32, '0') as AuthSlotId;
			await database.profiles.add(retained);
			await addSlot(database, retained, authSlotId);
			views.push({ profile: retained, slot: (await database.authSlots.get(authSlotId))! });
		}
		await database.profiles.update(views[0]!.profile.profileId, { authState: 'reauthRequired' });
		views[0] = { ...views[0]!, profile: { ...views[0]!.profile, authState: 'reauthRequired' } };

		expect(retainedAuthSlots(views)).toHaveLength(MAX_AUTHENTICATED_SLOTS - 1);
		await expect(
			projectAuthCallback(
				database,
				{ authSlotId: BOB_SLOT, authStatus: 'authenticated' },
				{ fetcher: async () => authenticatedResponse(BOB_SLOT, 'user_nine', 'Nine') }
			)
		).resolves.toMatchObject({ state: 'authenticated' });
	});

	test('keeps a capacity-rejected profile ready to retry reauthentication on the same slot', async () => {
		const database = await openDatabase();
		const alice = { ...profile('user_alice', 'Alice'), authState: 'reauthRequired' as const };
		await database.profiles.add(alice);
		await addSlot(database, alice, ALICE_SLOT);
		await database.authSlots.update(ALICE_SLOT, { sessionState: 'reauthRequired' });
		const others: Profile[] = [];
		for (let index = 0; index < MAX_AUTHENTICATED_SLOTS; index += 1) {
			const retained = profile(`user_${index}`, `Cook ${index}`);
			others.push(retained);
			await database.profiles.add(retained);
			await addSlot(database, retained, index.toString(16).padStart(32, '0') as AuthSlotId);
		}
		const fetcher = vi.fn(async () => authenticatedResponse(ALICE_SLOT, 'user_alice', 'Alice'));
		const marker = { authSlotId: ALICE_SLOT, authStatus: 'authenticated' as const };

		await expect(projectAuthCallback(database, marker, { fetcher })).rejects.toBeInstanceOf(
			AuthSlotCapacityExceeded
		);
		expect(fetcher).toHaveBeenLastCalledWith(
			`/api/auth-slots/${ALICE_SLOT}/?preserveIdentity=true`,
			{
				method: 'DELETE'
			}
		);
		await expect(database.authSlots.get(ALICE_SLOT)).resolves.toMatchObject({
			profileId: alice.profileId,
			sessionState: 'reauthRequired'
		});
		await finalizeProfileSignOut(database, others[0]!.profileId);
		await expect(projectAuthCallback(database, marker, { fetcher })).resolves.toMatchObject({
			state: 'authenticated',
			profileId: alice.profileId,
			authSlotId: ALICE_SLOT
		});
	});

	test('moves work queued while signed out onto the slot Alice signs back in with', async () => {
		const database = await openDatabase();
		const alice = profile('user_alice', 'Alice');
		const bob = profile('user_bob', 'Bob');
		await database.profiles.bulkAdd([alice, bob]);
		await addSlot(database, alice, ALICE_SLOT);
		await addSlot(database, bob, BOB_SLOT);
		await finalizeProfileSignOut(database, alice.profileId);
		const oldSlotRow = queuedMutation(ALICE_SLOT);
		const signedOutRow = queuedMutation(`signed-out:${alice.profileId}`, { status: 'quarantined' });
		const acknowledgedRow = queuedMutation(ALICE_SLOT, { status: 'acknowledged' });
		const bobRow = queuedMutation(BOB_SLOT);
		await database.outbox.bulkAdd([oldSlotRow, signedOutRow, acknowledgedRow, bobRow]);
		const newSlot = 'c'.repeat(32) as AuthSlotId;

		await projectAuthCallback(
			database,
			{ authSlotId: newSlot, authStatus: 'authenticated' },
			{ fetcher: async () => authenticatedResponse(newSlot, 'user_alice', 'Alice'), now: timestamp }
		);

		await expect(database.authSlots.get(ALICE_SLOT)).resolves.toBeUndefined();
		const slotFor = async (row: OutboxRecord) =>
			(await database.outbox.get(row.mutationId))?.authSlotId;
		await expect(slotFor(oldSlotRow)).resolves.toBe(newSlot);
		await expect(slotFor(signedOutRow)).resolves.toBe(newSlot);
		await expect(slotFor(acknowledgedRow)).resolves.toBe(ALICE_SLOT);
		await expect(slotFor(bobRow)).resolves.toBe(BOB_SLOT);
	});

	test.each(['retained slot', 'fresh slot'])(
		'clears a forgotten PIN after owner sign-in on a %s',
		async (scenario) => {
			const database = await openDatabase();
			const alice = profile('user_alice', 'Alice');
			const bob = profile('user_bob', 'Bob');
			await database.profiles.bulkAdd([alice, bob]);
			await addSlot(database, alice, ALICE_SLOT);
			await addSlot(database, bob, BOB_SLOT);
			await switchActiveProfile(database, alice.profileId);
			await setProfilePin(database, alice.profileId, '4826');
			await switchActiveProfile(database, bob.profileId);
			if (scenario === 'fresh slot') await finalizeProfileSignOut(database, alice.profileId);
			const pinResetNonce = await requestProfilePinReset(database, alice.profileId);
			const authSlotId = scenario === 'fresh slot' ? ('c'.repeat(32) as AuthSlotId) : ALICE_SLOT;

			await projectAuthCallback(
				database,
				{ authSlotId, authStatus: 'authenticated' },
				{
					fetcher: async () =>
						authenticatedResponse(authSlotId, 'user_alice', 'Alice', {
							freshAuthentication: true,
							pinResetNonce
						})
				}
			);

			await expect(database.profiles.get(alice.profileId)).resolves.toMatchObject({
				lockPolicy: 'none',
				pinSalt: null,
				pinVerifier: null
			});
			await expect(database.uiState.get('activeProfileId')).resolves.toMatchObject({
				value: alice.profileId
			});
			await expect(database.uiState.get(`profileLock:${alice.profileId}`)).resolves.toMatchObject({
				value: false
			});
		}
	);

	test.each([
		'retained session',
		'unrelated sign-in',
		'wrong reset request',
		'nonce without proof'
	])('does not clear a forgotten PIN using %s', async (scenario) => {
		const database = await openDatabase();
		const alice = profile('user_alice', 'Alice');
		await database.profiles.add(alice);
		await addSlot(database, alice, ALICE_SLOT);
		await switchActiveProfile(database, alice.profileId);
		await setProfilePin(database, alice.profileId, '4826');
		await lockProfile(database, alice.profileId);
		const pinResetNonce = await requestProfilePinReset(database, alice.profileId);
		const proof =
			scenario === 'retained session'
				? {}
				: scenario === 'unrelated sign-in'
					? { freshAuthentication: true as const }
					: scenario === 'wrong reset request'
						? { freshAuthentication: true as const, pinResetNonce: 'd'.repeat(32) }
						: { pinResetNonce };

		await projectAuthCallback(
			database,
			{ authSlotId: ALICE_SLOT, authStatus: 'authenticated' },
			{ fetcher: async () => authenticatedResponse(ALICE_SLOT, 'user_alice', 'Alice', proof) }
		);

		await expect(database.profiles.get(alice.profileId)).resolves.toMatchObject({
			lockPolicy: 'pin',
			pinVerifier: expect.any(String)
		});
		if (scenario === 'retained session' || scenario === 'nonce without proof') {
			await expect(database.uiState.get(`profileLock:${alice.profileId}`)).resolves.toMatchObject({
				value: true
			});
		}
	});

	test('keeps a household with pending local edits when sign-in discovers it', async () => {
		const database = await openDatabase();
		const household = (householdId: string, name: string, revision: number) =>
			({
				schemaVersion: 1,
				revision,
				createdAt: timestamp,
				updatedAt: timestamp,
				deletedAt: null,
				conflictClocks: {},
				householdId,
				name,
				locale: 'en-NL',
				timezone: 'Europe/Amsterdam',
				weekStartsOn: 1,
				defaultPlannedYield: 4,
				preferredDinnerTime: null,
				stalenessThresholdMinutes: 180,
				createdByUserId: 'user_alice',
				deletionState: 'active',
				localOnly: false
			}) as const;
		const edited = household('org_canal', 'Friday table', 2);
		const untouched = household('org_garden', 'Garden kitchen', 1);
		await database.households.bulkAdd([edited, untouched]);
		await database.outbox.add(
			queuedMutation(`signed-out:profile_alice`, {
				aggregateId: 'org_canal',
				entityKind: 'household'
			})
		);
		const discovered = (home: ReturnType<typeof household>) => ({
			household: home,
			membership: {
				membershipId: `membership_${home.householdId}`,
				householdId: home.householdId,
				workosUserId: 'user_alice',
				roleSlug: 'admin',
				permissions: ['households:write', 'meals:read', 'meals:write'],
				status: 'active',
				directoryManaged: false,
				workosCreatedAt: timestamp,
				lastVerifiedAt: timestamp,
				updatedAt: timestamp,
				detachedAt: null,
				denialCode: null,
				source: 'workos'
			},
			capability: {
				householdId: home.householdId,
				state: 'disabled',
				stripeStatus: null,
				subscriberUserId: null,
				stripePriceId: null,
				currentPeriodEnd: null,
				interruptionStartedAt: null,
				graceUntil: null,
				validUntil: null,
				cancelAtPeriodEnd: false,
				stale: false,
				source: 'stripe-d1'
			}
		});
		const fetcher = async () => {
			const body = (await authenticatedResponse(
				ALICE_SLOT,
				'user_alice',
				'Alice'
			).json()) as Record<string, unknown>;
			return Response.json({
				...body,
				households: [
					discovered(household('org_canal', 'Canal kitchen', 1)),
					discovered(household('org_garden', 'Garden table', 3))
				]
			});
		};

		await projectAuthCallback(
			database,
			{ authSlotId: ALICE_SLOT, authStatus: 'authenticated' },
			{ fetcher, now: timestamp }
		);

		await expect(database.households.get('org_canal')).resolves.toEqual(edited);
		await expect(database.households.get('org_garden')).resolves.toMatchObject({
			name: 'Garden table',
			revision: 3
		});
		await expect(database.memberships.get('membership_org_canal')).resolves.toBeDefined();
	});

	test('a sign-in reply from before a removal does not undo it', async () => {
		const database = await openDatabase();
		const alice = profile('user_alice', 'Alice');
		const bob = profile('user_bob', 'Bob');
		await database.profiles.bulkAdd([alice, bob]);
		await addSlot(database, bob, BOB_SLOT);
		const home = {
			schemaVersion: 1,
			revision: 1,
			createdAt: timestamp,
			updatedAt: timestamp,
			deletedAt: null,
			conflictClocks: {},
			householdId: 'org_canal',
			name: 'Canal kitchen',
			locale: 'en-NL',
			timezone: 'Europe/Amsterdam',
			weekStartsOn: 1,
			defaultPlannedYield: 4,
			preferredDinnerTime: null,
			stalenessThresholdMinutes: 180,
			createdByUserId: 'user_alice',
			deletionState: 'active',
			localOnly: false
		} as const;
		const membership = (workosUserId: string): Membership => ({
			membershipId: `membership_${workosUserId}`,
			householdId: home.householdId,
			workosUserId,
			roleSlug: 'member',
			permissions: ['meals:read', 'meals:write'],
			status: 'active',
			directoryManaged: false,
			workosCreatedAt: timestamp,
			lastVerifiedAt: timestamp,
			updatedAt: timestamp,
			detachedAt: null,
			denialCode: null,
			source: 'workos'
		});
		await database.households.add(home);
		await database.memberships.bulkAdd([membership('user_alice'), membership('user_bob')]);
		const capability = {
			householdId: home.householdId,
			state: 'disabled',
			stripeStatus: null,
			subscriberUserId: null,
			stripePriceId: null,
			currentPeriodEnd: null,
			interruptionStartedAt: null,
			graceUntil: null,
			validUntil: null,
			cancelAtPeriodEnd: false,
			stale: false,
			source: 'stripe-d1'
		};
		const signIn = (whileWaiting: () => Promise<void>) =>
			projectAuthCallback(
				database,
				{ authSlotId: BOB_SLOT, authStatus: 'authenticated' },
				{
					fetcher: async () => {
						const reply = (await authenticatedResponse(
							BOB_SLOT,
							'user_bob',
							'Bob'
						).json()) as Record<string, unknown>;
						const households = [
							{ household: home, membership: membership('user_bob'), capability }
						];
						await whileWaiting();
						return Response.json({ ...reply, households });
					},
					now: timestamp
				}
			);

		await signIn(() =>
			detachHouseholdSnapshot(database, {
				profileId: bob.profileId,
				householdId: home.householdId,
				denialCode: 'workos_membership_missing'
			})
		);
		const kept = await listHouseholdsForProfile(database, bob.profileId);
		expect(kept).toMatchObject([{ detached: true, household: { localOnly: true } }]);

		// A later sign-in that still finds the membership means he is a member again.
		await signIn(async () => undefined);
		await expect(listHouseholdsForProfile(database, bob.profileId)).resolves.toMatchObject([
			{ detached: false, household: { householdId: home.householdId } }
		]);
	});

	test('rolls back every projected store when the atomic write fails', async () => {
		const database = await openDatabase();
		await database.uiState.put({ key: 'activeProfileId', value: 'original-profile' });
		vi.spyOn(database.userAttributions, 'put').mockRejectedValueOnce(
			new Error('simulated attribution write failure')
		);

		await expect(
			projectAuthCallback(
				database,
				{ authSlotId: BOB_SLOT, authStatus: 'authenticated' },
				{ fetcher: async () => authenticatedResponse(BOB_SLOT, 'user_bob', 'Bob') }
			)
		).rejects.toThrow('simulated attribution write failure');

		await expect(database.profiles.count()).resolves.toBe(0);
		await expect(database.authSlots.count()).resolves.toBe(0);
		await expect(database.userAttributions.count()).resolves.toBe(0);
		await expect(database.uiState.get('activeProfileId')).resolves.toMatchObject({
			value: 'original-profile'
		});
		await expect(
			database.uiState.filter(({ key }) => key.startsWith('profileLock:')).count()
		).resolves.toBe(0);
	});

	test.each([
		['stale', 'stale'],
		['reauthRequired', 'reauthRequired']
	] as const)(
		'marks only the selected slot %s and keeps its local content',
		async (status, state) => {
			const database = await openDatabase();
			const alice = profile('user_alice', 'Alice');
			const bob = profile('user_bob', 'Bob');
			await database.profiles.bulkAdd([alice, bob]);
			await addSlot(database, alice, ALICE_SLOT);
			await addSlot(database, bob, BOB_SLOT);
			await database.recipes.add(localRecipe());

			const outcome = await projectAuthCallback(
				database,
				{ authSlotId: ALICE_SLOT, authStatus: 'authenticated' },
				{
					fetcher: async () =>
						new Response(JSON.stringify({ schemaVersion: 1, authSlotId: ALICE_SLOT, status }), {
							status: 200,
							headers: { 'content-type': 'application/json' }
						})
				}
			);

			expect(outcome).toMatchObject({ state, profileId: alice.profileId });
			await expect(database.profiles.get(alice.profileId)).resolves.toMatchObject({
				authState: state
			});
			await expect(database.authSlots.get(ALICE_SLOT)).resolves.toMatchObject({
				sessionState: 'reauthRequired'
			});
			await expect(database.authSlots.get(BOB_SLOT)).resolves.toMatchObject({
				sessionState: 'authenticated'
			});
			await expect(database.recipes.count()).resolves.toBe(1);
		}
	);

	test('contains a failed selected-slot request to Alice', async () => {
		const database = await openDatabase();
		const alice = profile('user_alice', 'Alice');
		const bob = profile('user_bob', 'Bob');
		await database.profiles.bulkAdd([alice, bob]);
		await addSlot(database, alice, ALICE_SLOT);
		await addSlot(database, bob, BOB_SLOT);

		await expect(
			projectAuthCallback(
				database,
				{ authSlotId: ALICE_SLOT, authStatus: 'authenticated' },
				{ fetcher: async () => Promise.reject(new TypeError('offline')) }
			)
		).rejects.toBeInstanceOf(AuthSlotMetadataUnavailable);
		await expect(database.profiles.get(alice.profileId)).resolves.toMatchObject({
			authState: 'stale'
		});
		await expect(database.profiles.get(bob.profileId)).resolves.toMatchObject({
			authState: 'authenticated'
		});
		await expect(database.authSlots.get(BOB_SLOT)).resolves.toMatchObject({
			sessionState: 'authenticated'
		});
	});
});
