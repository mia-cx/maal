import { Miniflare } from 'miniflare';

import type { HouseholdRole } from '$lib/domain/household/contracts.js';
import type { HouseholdIdentityAdapter } from '$lib/server/household-administration/index.js';

import { D1_TEST_WORKER, applyD1Migrations, readD1MigrationFiles } from './d1-test-migrations.js';

export const MCP_TEST_NOW = '2026-08-22T12:00:00.000Z';
export const MCP_TEST_USER = 'user_alice';
export const MCP_TEST_HOUSEHOLD = 'org_family';
/** Stands in for the MCP key ID the domain port attributes writes to. */
export const MCP_TEST_DEVICE = '0198d3bc-e600-7000-8000-0000000000ff';
export const MCP_TEST_PERMISSIONS = [
	'households:write',
	'recipes:read',
	'recipes:write',
	'meals:read',
	'meals:write'
] as const;

export const createMcpTestDatabase = async (): Promise<{
	miniflare: Miniflare;
	database: D1Database;
}> => {
	const miniflare = new Miniflare(D1_TEST_WORKER);
	const database = await miniflare.getD1Database('DB');
	await applyD1Migrations(database, await readD1MigrationFiles());
	return { miniflare, database };
};

export const seedMcpHousehold = async (
	database: D1Database,
	input: {
		householdId?: string;
		membershipId?: string;
		billingStatus?: string;
		graceUntil?: string | null;
	} = {}
): Promise<void> => {
	const householdId = input.householdId ?? MCP_TEST_HOUSEHOLD;
	const membershipId = input.membershipId ?? `membership_${householdId}`;
	await database
		.prepare('INSERT OR IGNORE INTO users (workos_user_id) VALUES (?)')
		.bind(MCP_TEST_USER)
		.run();
	await database
		.prepare('INSERT INTO households (household_id, created_by_user_id) VALUES (?, ?)')
		.bind(householdId, MCP_TEST_USER)
		.run();
	await database
		.prepare(
			`INSERT INTO household_memberships
			 (membership_id, household_id, workos_user_id, role_slug, permissions, status,
			  workos_created_at, last_verified_at)
			 VALUES (?, ?, ?, 'admin', ?, 'active', ?, ?)`
		)
		.bind(
			membershipId,
			householdId,
			MCP_TEST_USER,
			JSON.stringify(MCP_TEST_PERMISSIONS),
			MCP_TEST_NOW,
			MCP_TEST_NOW
		)
		.run();
	await database
		.prepare(
			`INSERT INTO billing_subscriptions
			 (household_id, stripe_customer_id, stripe_subscription_id, stripe_price_id, status,
			  current_period_end, grace_until)
			 VALUES (?, ?, ?, 'price_maal', ?, '2026-09-22T12:00:00.000Z', ?)`
		)
		.bind(
			householdId,
			`cus_${householdId}`,
			`sub_${householdId}`,
			input.billingStatus ?? 'active',
			input.graceUntil ?? null
		)
		.run();
};

/** Someone in a household, as WorkOS knows them. */
export interface McpTestMember {
	readonly householdId: string;
	readonly userId: string;
	/** What the app shows for them: their name, or their email address when they have none. */
	readonly displayName: string;
	readonly roleSlug: HouseholdRole;
}

export const testMembershipId = ({ householdId, userId }: McpTestMember): string =>
	userId === MCP_TEST_USER ? `membership_${householdId}` : `membership_${householdId}_${userId}`;

/** Stores a member in D1, as a sync does after WorkOS named them. */
export const seedMcpMember = async (database: D1Database, member: McpTestMember): Promise<void> => {
	await database
		.prepare('INSERT OR IGNORE INTO users (workos_user_id) VALUES (?)')
		.bind(member.userId)
		.run();
	await database
		.prepare(
			`INSERT INTO household_memberships
			 (membership_id, household_id, workos_user_id, role_slug, permissions, status,
			  workos_created_at, last_verified_at)
			 VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`
		)
		.bind(
			testMembershipId(member),
			member.householdId,
			member.userId,
			member.roleSlug,
			JSON.stringify(MCP_TEST_PERMISSIONS),
			MCP_TEST_NOW,
			MCP_TEST_NOW
		)
		.run();
};

/** The part of WorkOS that lists members and knows their names. */
export const mcpTestIdentity = (members: () => readonly McpTestMember[]) =>
	({
		listMemberships: async (householdId: string) =>
			members()
				.filter((member) => member.householdId === householdId)
				.map((member) => ({
					id: testMembershipId(member),
					householdId,
					workosUserId: member.userId,
					roleSlug: member.roleSlug,
					permissions: MCP_TEST_PERMISSIONS,
					directoryManaged: false,
					createdAt: MCP_TEST_NOW,
					updatedAt: MCP_TEST_NOW
				})),
		getUser: async (userId: string) => ({
			id: userId,
			displayName: members().find((member) => member.userId === userId)!.displayName,
			email: `${userId}@example.test`,
			profilePictureUrl: null
		})
	}) as unknown as HouseholdIdentityAdapter;
