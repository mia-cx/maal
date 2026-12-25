/**
 * Stores what WorkOS says about memberships. Its answer can be older than what D1 holds by the time
 * it arrives, and clocks can't tell, because two times can be equal and two Workers can disagree. So
 * every write to a membership raises its `revision`. Read the stored memberships before asking
 * WorkOS, and hand them over with the answer: one that changed in between stays as it is.
 */
import { activeHouseholdIds, newMemberCatalogStatements } from '$lib/server/sync/catalog.js';
import { queryAll } from '$lib/server/sync/d1-snapshot.js';
import { endLeftoverLinks } from '$lib/server/sync/household-d1-repository.js';

/** A membership as D1 held it when WorkOS was asked. */
export interface StoredMembership {
	readonly membershipId: string;
	readonly householdId: string;
	readonly workosUserId: string;
	readonly active: boolean;
	readonly revision: number;
}

/** A membership as WorkOS answered. */
export interface AnsweredMembership {
	readonly id: string;
	readonly householdId: string;
	readonly workosUserId: string;
	readonly roleSlug: string;
	readonly permissions: readonly string[];
	readonly directoryManaged: boolean;
	readonly createdAt: string;
}

/** The stored memberships of a household or a person. Read them before asking WorkOS. */
export const readStoredMemberships = async (
	database: D1Database,
	of: { readonly householdId: string } | { readonly workosUserId: string }
): Promise<StoredMembership[]> => {
	const [column, id] =
		'householdId' in of ? ['household_id', of.householdId] : ['workos_user_id', of.workosUserId];
	const rows = await queryAll<{
		membership_id: string;
		household_id: string;
		workos_user_id: string;
		status: string;
		revision: number;
	}>(
		database,
		`SELECT membership_id, household_id, workos_user_id, status, revision
		 FROM household_memberships WHERE ${column} = ?`,
		id
	);
	return rows.map((row) => ({
		membershipId: row.membership_id,
		householdId: row.household_id,
		workosUserId: row.workos_user_id,
		active: row.status === 'active',
		revision: row.revision
	}));
};

/**
 * Prepares someone to become active in the households where they aren't yet. First, the links to
 * their recipes that an earlier departure left behind end, so nothing they edited while away is
 * shared (spec §4.3). The statements it returns share what they have in review.
 */
const prepareToJoin = async (
	database: D1Database,
	workosUserId: string,
	memberships: readonly AnsweredMembership[],
	now: string
): Promise<D1PreparedStatement[]> => {
	const current = new Set(await activeHouseholdIds(database, workosUserId));
	const joining = memberships.filter(({ householdId }) => !current.has(householdId));
	for (const { householdId } of joining) {
		await endLeftoverLinks(database, { householdId, ownerUserId: workosUserId, receivedAt: now });
	}
	return newMemberCatalogStatements(
		database,
		workosUserId,
		joining.map(({ id, householdId }) => ({ membershipId: id, householdId })),
		now
	);
};

/**
 * Statements that store the memberships WorkOS answered with, where `asked` is what D1 held before it
 * was asked. A membership that changed since, for example because the person left, stays as it is.
 * Only a newer role still reaches one that is active under the same ID. Run them in one batch, after
 * the households they name exist.
 */
export const membershipStatements = async (
	database: D1Database,
	answered: readonly AnsweredMembership[],
	asked: readonly StoredMembership[],
	now: string
): Promise<D1PreparedStatement[]> => {
	const statements: D1PreparedStatement[] = [];
	for (const [workosUserId, theirs] of Map.groupBy(answered, (one) => one.workosUserId)) {
		statements.push(
			database
				.prepare('INSERT INTO users (workos_user_id) VALUES (?) ON CONFLICT DO NOTHING')
				.bind(workosUserId),
			...theirs.map((membership) => {
				const before = asked.find(
					(stored) =>
						stored.householdId === membership.householdId && stored.workosUserId === workosUserId
				);
				return database
					.prepare(
						`INSERT INTO household_memberships AS stored
						 (membership_id, household_id, workos_user_id, role_slug, permissions, status,
						  directory_managed, workos_created_at, last_verified_at, updated_at)
						 VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)
						 ON CONFLICT(household_id, workos_user_id) DO UPDATE SET
						  membership_id = excluded.membership_id,
						  role_slug = excluded.role_slug,
						  permissions = excluded.permissions,
						  status = 'active',
						  directory_managed = excluded.directory_managed,
						  workos_created_at = CASE stored.membership_id WHEN excluded.membership_id
						   THEN stored.workos_created_at ELSE excluded.workos_created_at END,
						  last_verified_at = excluded.last_verified_at,
						  updated_at = excluded.updated_at,
						  revision = stored.revision + 1
						 WHERE stored.revision = ? OR (stored.status = 'active'
						  AND stored.membership_id = excluded.membership_id
						  AND stored.last_verified_at <= excluded.last_verified_at)`
					)
					.bind(
						membership.id,
						membership.householdId,
						workosUserId,
						membership.roleSlug,
						JSON.stringify(membership.permissions),
						membership.directoryManaged ? 1 : 0,
						membership.createdAt,
						now,
						now,
						// No revision is 0, so a row that appeared since is left alone.
						before?.revision ?? 0
					);
			}),
			...(await prepareToJoin(database, workosUserId, theirs, now))
		);
	}
	return statements;
};
