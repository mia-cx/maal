/**
 * Stores what WorkOS says about memberships. Its answer can be older than what D1 holds by the time
 * it arrives, and clocks can't tell, because two times can be equal and two Workers can disagree. So
 * every write to a membership raises its `revision`. Read the stored memberships before asking
 * WorkOS, and hand them over with the answer: one that changed in between stays as it is.
 */
import { activeHouseholdIds, newMemberCatalogStatements } from '$lib/server/sync/catalog.js';
import {
	MAX_COMMIT_ATTEMPTS,
	assertStatement,
	queryAll,
	type CommitGuard
} from '$lib/server/sync/d1-snapshot.js';
import { departureCopies } from '$lib/server/sync/household-d1-repository.js';

import { asHouseholdAdministrationError } from './errors.js';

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
 * Ends exactly this active membership and, in the same batch, turns the household's meals that
 * follow the leaver's recipes into meal copies (spec §4.3). The batch writes nothing unless the
 * membership is still the one that was read, its household is still there, and nothing the copies
 * were planned from changed. Then everything is read again. A membership that already ended, or that
 * changed after `revision`, stays as it is.
 */
export const endMembership = async (
	database: D1Database,
	membershipId: string,
	now: string,
	revision?: number
): Promise<void> => {
	for (let attempt = 1; ; attempt += 1) {
		const membership = await database
			.prepare(
				`SELECT household_id, workos_user_id, status, revision
				 FROM household_memberships WHERE membership_id = ?`
			)
			.bind(membershipId)
			.first<{ household_id: string; workos_user_id: string; status: string; revision: number }>();
		if (membership?.status !== 'active') return;
		if (revision !== undefined && membership.revision !== revision) return;
		const { household_id: householdId, workos_user_id: leaverUserId } = membership;
		const copies = await departureCopies(database, { householdId, leaverUserId, receivedAt: now });
		const sameMembership: CommitGuard = {
			sql: `(SELECT COUNT(*) FROM household_memberships m
				JOIN households h ON h.household_id = m.household_id
				WHERE m.membership_id = ? AND m.household_id = ? AND m.workos_user_id = ?
				AND m.status = 'active' AND m.revision = ?)`,
			binds: [membershipId, householdId, leaverUserId, membership.revision],
			value: 1
		};
		try {
			await database.batch([
				assertStatement(database, [sameMembership, copies.guard]),
				database
					.prepare(
						`UPDATE household_memberships SET status = 'revoked', last_verified_at = ?,
						  updated_at = ?, revision = revision + 1 WHERE membership_id = ?`
					)
					.bind(now, now, membershipId),
				...copies.statements
			]);
			return;
		} catch (cause) {
			if (attempt === MAX_COMMIT_ATTEMPTS) {
				throw asHouseholdAdministrationError(cause, 'projection_write_failed');
			}
		}
	}
};

/**
 * Ends every active membership in `asked` that WorkOS left out of `answered`. Only pass a complete,
 * successful answer about the same household or person as `asked`. One that changed since it was
 * read stays, because the answer can't know about it.
 */
export const endAbsentMemberships = async (
	database: D1Database,
	asked: readonly StoredMembership[],
	answered: readonly Pick<AnsweredMembership, 'householdId' | 'workosUserId'>[],
	now: string
): Promise<void> => {
	for (const { membershipId, householdId, workosUserId, active, revision } of asked) {
		const listed = answered.some(
			(one) => one.householdId === householdId && one.workosUserId === workosUserId
		);
		if (active && !listed) await endMembership(database, membershipId, now, revision);
	}
};

/** Statements that share what someone has in review with the households where they aren't active yet. */
const joinStatements = async (
	database: D1Database,
	workosUserId: string,
	memberships: readonly AnsweredMembership[],
	now: string
): Promise<D1PreparedStatement[]> => {
	const current = new Set(await activeHouseholdIds(database, workosUserId));
	const joining = memberships
		.filter(({ householdId }) => !current.has(householdId))
		.map(({ id, householdId }) => ({ membershipId: id, householdId }));
	return newMemberCatalogStatements(database, workosUserId, joining, now);
};

/**
 * Statements that store the memberships WorkOS answered with, where `asked` is what D1 held before it
 * was asked. One that changed since, for example because the person left, stays as it is. Run them in
 * one batch, after the households they name exist.
 *
 * A new membership ID means that the person left and joined again. So the membership D1 still has
 * ends first, like any departure, while its recipes still count as shared.
 */
export const membershipStatements = async (
	database: D1Database,
	answered: readonly AnsweredMembership[],
	asked: readonly StoredMembership[],
	now: string
): Promise<D1PreparedStatement[]> => {
	const statements: D1PreparedStatement[] = [];
	for (const [workosUserId, theirs] of Map.groupBy(answered, (one) => one.workosUserId)) {
		/** What each household's stored membership has to be by the time the answer is stored. */
		const expected = new Map<string, { readonly id: string; readonly revision: number }>();
		for (const { id, householdId } of theirs) {
			const before = asked.find(
				(stored) => stored.householdId === householdId && stored.workosUserId === workosUserId
			);
			if (before === undefined) continue;
			const { membershipId, active, revision } = before;
			const rejoined = active && membershipId !== id;
			if (rejoined) await endMembership(database, membershipId, now, revision);
			expected.set(householdId, {
				id: membershipId,
				revision: rejoined ? revision + 1 : revision
			});
		}
		statements.push(
			database
				.prepare('INSERT INTO users (workos_user_id) VALUES (?) ON CONFLICT DO NOTHING')
				.bind(workosUserId),
			...theirs.map((membership) => {
				// No revision is 0, so a row that appeared since is left alone.
				const { id, revision } = expected.get(membership.householdId) ?? { id: '', revision: 0 };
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
						 WHERE stored.membership_id = ? AND stored.revision = ?
						  -- A new ID only takes the place of a membership that ended, with its copies.
						  AND (stored.status <> 'active' OR stored.membership_id = excluded.membership_id)`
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
						id,
						revision
					);
			}),
			...(await joinStatements(database, workosUserId, theirs, now))
		);
	}
	return statements;
};
