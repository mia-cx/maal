/**
 * A record can name something the server doesn't have: a food of a household that doesn't sync, or a
 * meal that this device has yet to send. The server refuses that one record with `reference_missing`
 * and takes the others (spec §8.6). Here the device decides what becomes of it: it waits while what it
 * names is on its way, a recipe or meal goes without the link, and anything else stays refused.
 */
import { collectCatalogIds, unlinkUnknownRows } from '$lib/client/local/catalog-usage.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import type { OutboxRecord } from '$lib/client/local/records.js';
import type { StoredMeal } from '$lib/domain/meals/schema.js';
import type { StoredRecipe } from '$lib/domain/recipes/schema.js';
import { isShippedId } from '$lib/domain/taxonomy/schema.js';
import { REFERENCE_MISSING, type MutationReceipt } from '$lib/sync/contracts.js';
import { HOUSEHOLD_SYNC_ENTITY_DESCRIPTORS } from '$lib/sync/household-entities.js';
import { USER_SYNC_ENTITY_DESCRIPTORS } from '$lib/sync/user-entities.js';

import { resolveLocalHouseholdSyncCapability } from './household-capability.js';
import { syncableRows } from './outbox.js';

/** The person whose rows are being sent, and when. */
interface Sender {
	readonly database: MaalDatabase;
	readonly workosUserId: string;
	readonly now: Date;
}

type LocalRow = Record<string, unknown>;

/** After this many refusals a recipe or meal has shed every link it can, and is refused itself. */
const LAST_ANSWER = 3;

const rowOf = async ({ database }: Sender, id: string): Promise<LocalRow | undefined> => {
	for (const store of ['foods', 'foodAliases', 'units', 'unitAliases', 'meals'] as const) {
		const row: LocalRow | undefined = await database.table(store).get(id);
		if (row) return row;
	}
	return undefined;
};

/** Whether the server can have a row at all: not while the household that keeps it doesn't sync. */
const canArrive = async (sender: Sender, row: LocalRow): Promise<boolean> =>
	typeof row.householdId !== 'string' ||
	(
		await resolveLocalHouseholdSyncCapability(
			sender.database,
			sender.workosUserId,
			row.householdId,
			sender.now
		)
	).enabled;

/** Whether this device still has to send a row, and can. One that the server answered about is not. */
const isOnItsWay = async (sender: Sender, id: string): Promise<boolean> => {
	const row = await rowOf(sender, id);
	if (!row || !(await canArrive(sender, row))) return false;
	const sent = await sender.database.outbox.where('aggregateId').equals(id).toArray();
	// Without a change of its own, such as after an import, it goes with the backfill.
	if (sent.length === 0) {
		return typeof row.householdId === 'string' || row.submittedByUserId === sender.workosUserId;
	}
	const unsent = sent.filter(({ status }) => status === 'pending' || status === 'sending');
	return (await syncableRows(sender.database, unsent)).length > 0;
};

const some = async (
	ids: Iterable<string>,
	test: (id: string) => Promise<boolean>
): Promise<boolean> => {
	for (const id of ids) if (await test(id)) return true;
	return false;
};

const referencesOf = (record: LocalRow): Set<string> => {
	const ids = new Set<string>();
	collectCatalogIds(record, ids);
	if (typeof record.mealId === 'string') ids.add(record.mealId);
	ids.delete(String(record.id));
	return ids;
};

/**
 * The record to send for `row`. Once the server has missed something, a recipe or meal leaves out the
 * links that cannot arrive, and after the next refusal every link that isn't on its way. Its lines keep
 * the recipe's own words.
 */
export const withoutMissingLinks = async <A>(
	{ missing = 0 }: OutboxRecord,
	aggregate: A,
	sender: Sender
): Promise<A> => {
	const record = aggregate as StoredRecipe | StoredMeal;
	if (missing === 0 || !('ingredients' in record)) return aggregate;
	const kept = new Set<string>();
	for (const id of referencesOf(record as unknown as LocalRow)) {
		const row = await rowOf(sender, id);
		const keeps =
			// The server has every shipped row, also when this device has yet to install it.
			isShippedId(id) ||
			(missing === 1
				? row !== undefined && (await canArrive(sender, row))
				: await isOnItsWay(sender, id));
		if (keeps) kept.add(id);
	}
	return unlinkUnknownRows(record, (id) => kept.has(id)) as A;
};

/**
 * The receipts to apply. A refusal of a record that may still go through is left out, so its rows are
 * sent again later, and nothing else waits for them.
 */
export const withoutWaiting = async (
	sent: readonly OutboxRecord[],
	receipts: readonly MutationReceipt[],
	sender: Sender
): Promise<MutationReceipt[]> => {
	const rows = new Map(sent.map((row) => [row.mutationId, row]));
	const stores = { ...USER_SYNC_ENTITY_DESCRIPTORS, ...HOUSEHOLD_SYNC_ENTITY_DESCRIPTORS };
	const applied: MutationReceipt[] = [];
	for (const receipt of receipts) {
		const row = rows.get(receipt.mutationId);
		if (!row || !('errorCode' in receipt) || receipt.errorCode !== REFERENCE_MISSING) {
			applied.push(receipt);
			continue;
		}
		const { store } = stores[row.entityKind as keyof typeof stores];
		const record = (row.snapshot ?? (await sender.database.table(store).get(row.aggregateId))) as
			LocalRow | undefined;
		const missing = (row.missing ?? 0) + 1;
		const waits =
			record !== undefined &&
			(('ingredients' in record && missing < LAST_ANSWER) ||
				(await some(referencesOf(record), (id) => isOnItsWay(sender, id))));
		await sender.database.outbox.update(row.mutationId, { missing });
		if (!waits) applied.push(receipt);
	}
	return applied;
};
