/**
 * The one rule for writing a synchronized row (spec §8.1): a stored row belongs to whoever D1 says,
 * never to whoever the submitted record names. It holds twice. Every write names the owner in its
 * SQL, so it can't touch someone else's row. And a guard fails the whole batch when such a row is in
 * the way, so nothing records a change that didn't happen. Both are evaluated inside the batch, so
 * two writes at once can't slip past them.
 */
import { uuidv7 } from 'uuidv7';

import type { MutationReceipt } from '$lib/sync/contracts.js';

import {
	JSON_IDS,
	assertIdentifier,
	queryAll,
	readCommitGuards,
	type CommitGuard,
	type SqlValue
} from './d1-snapshot.js';

/** The columns that say whose a row is, with the values of the one writing it. */
export type RowOwner = Readonly<Record<string, SqlValue>>;

const camelToSnake = (value: string): string =>
	value.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

const sqlValue = (value: unknown): SqlValue => {
	if (value === undefined) return null;
	if (
		value === null ||
		typeof value === 'string' ||
		typeof value === 'number' ||
		value instanceof ArrayBuffer
	) {
		return value;
	}
	if (typeof value === 'boolean') return value ? 1 : 0;
	throw new TypeError('A normalized D1 column received a non-scalar value.');
};

export const pickSnake = (
	source: Record<string, unknown>,
	keys: readonly string[]
): Record<string, SqlValue> =>
	Object.fromEntries(keys.map((key) => [camelToSnake(key), sqlValue(source[key])]));

const upsertWhere = (
	database: D1Database,
	table: string,
	row: Record<string, SqlValue>,
	key: string,
	where: string,
	binds: readonly SqlValue[] = []
): D1PreparedStatement => {
	const columns = Object.keys(row);
	const updates = columns.filter((column) => column !== key);
	return database
		.prepare(
			`INSERT INTO ${assertIdentifier(table)} (${columns.map(assertIdentifier).join(', ')})
			 VALUES (${columns.map(() => '?').join(', ')})
			 ON CONFLICT (${assertIdentifier(key)}) DO UPDATE SET
			 ${updates.map((column) => `${assertIdentifier(column)} = excluded.${assertIdentifier(column)}`).join(', ')}
			 WHERE ${where}`
		)
		.bind(...columns.map((column) => row[column]!), ...binds);
};

/** Writes a row that never changes. One that is stored already stays as it is. */
export const insertOnce = (
	database: D1Database,
	table: string,
	row: Record<string, SqlValue>
): D1PreparedStatement => {
	const columns = Object.keys(row);
	return database
		.prepare(
			`INSERT INTO ${assertIdentifier(table)} (${columns.map(assertIdentifier).join(', ')})
			 VALUES (${columns.map(() => '?').join(', ')}) ON CONFLICT (id) DO NOTHING`
		)
		.bind(...columns.map((column) => row[column]!));
};

/** Writes `row`. A stored row with its ID changes only while its `ownerColumns` hold the same. */
export const upsertOwned = (
	database: D1Database,
	table: string,
	row: Record<string, SqlValue>,
	ownerColumns: readonly string[],
	key = 'id'
): D1PreparedStatement =>
	upsertWhere(
		database,
		table,
		row,
		key,
		ownerColumns
			.map(
				(column) =>
					`${assertIdentifier(table)}.${assertIdentifier(column)} IS excluded.${assertIdentifier(column)}`
			)
			.join(' AND ')
	);

/** Holds while no row of `table` with this `key` belongs to anyone but `owner`. */
export const ownedRowGuard = (
	table: string,
	id: string,
	owner: RowOwner,
	key = 'id'
): CommitGuard => ({
	sql: `(EXISTS (SELECT 1 FROM ${assertIdentifier(table)} WHERE ${assertIdentifier(key)} = ?
		AND NOT (${Object.keys(owner)
			.map((column) => `${assertIdentifier(column)} IS ?`)
			.join(' AND ')})))`,
	binds: [id, ...Object.values(owner)],
	value: 0
});

/**
 * A pushed record under the ID it has in D1. Another device can have made the same thing, such as a
 * check-in on the same meal, under an ID of its own. Then the stored ID stays and the two merge
 * (spec §8.2): `merges` is true, and the push only wins when it is newer. The guard holds while no
 * other row has the record's unique key, so of two that arrive at once, the second finds the first.
 */
export const underStoredId = async <M extends { entityId: string; aggregate: unknown }>(
	database: D1Database,
	table: string,
	uniqueKey: readonly string[] | undefined,
	mutation: M
): Promise<{
	readonly mutation: M;
	readonly merges: boolean;
	readonly guards: readonly CommitGuard[];
}> => {
	const aggregate = mutation.aggregate as Record<string, unknown>;
	const key = pickSnake(aggregate, uniqueKey ?? []);
	const values = Object.values(key);
	if (values.length === 0 || values.includes(null)) return { mutation, merges: false, guards: [] };
	const holder = `SELECT id FROM ${assertIdentifier(table)} WHERE ${Object.keys(key)
		.map((column) => `${assertIdentifier(column)} = ?`)
		.join(' AND ')} AND id <> ?`;
	const stored = await database
		.prepare(holder)
		.bind(...values, mutation.entityId)
		.first<{ id: string }>();
	const id = stored?.id ?? mutation.entityId;
	return {
		mutation: { ...mutation, entityId: id, aggregate: { ...aggregate, id } },
		merges: stored !== null,
		guards: [{ sql: `(EXISTS (${holder}))`, binds: [...values, id], value: 0 }]
	};
};

/** `receipt`, which tells the device the stored ID when the record was sent under another one. */
export const withStoredId = (
	receipt: MutationReceipt,
	sentId: string,
	storedId: string
): MutationReceipt => (storedId === sentId ? receipt : { ...receipt, storedEntityId: storedId });

/** True while every guard still returns the value it has to. */
export const guardsHold = async (
	database: D1Database,
	guards: readonly CommitGuard[]
): Promise<boolean> => {
	if (guards.length === 0) return true;
	const current = await readCommitGuards(database, guards);
	return current.every(({ value }, index) => value === guards[index]!.value);
};

type PartOwner = 'recipe' | 'meal';

/** The parts of a recipe or meal: the property that lists them, and the end of their table's name. */
const PARTS = [
	['ingredients', 'ingredients'],
	['instructions', 'instructions'],
	['instructionEvents', 'instruction_events'],
	['applianceRequirements', 'appliance_requirements'],
	['classifications', 'classifications'],
	['media', 'media'],
	['nutritionFacts', 'nutrition_facts']
] as const;

const partsIn = (
	aggregate: Record<string, unknown>,
	property: string
): readonly Record<string, unknown>[] => {
	const parts = aggregate[property];
	return Array.isArray(parts) ? parts : [];
};

/** SQL for the ID of the recipe or meal that the part `part` belongs to. */
const parentOf = (owner: PartOwner, name: string, part: string): string =>
	name === 'instruction_events'
		? `(SELECT step.${owner}_id FROM ${owner}_instructions step
		    WHERE step.id = ${part}.${owner}_instruction_id)`
		: `${part}.${owner}_id`;

/**
 * Replaces every part of a recipe or meal that `rowOwner` owns. Run it after the statement that
 * writes the recipe or meal itself. A part another one holds stays as it is.
 */
export const partStatements = (
	database: D1Database,
	owner: PartOwner,
	rowOwner: RowOwner,
	aggregate: Record<string, unknown>
): D1PreparedStatement[] => {
	const id = String(aggregate.id);
	const own = `(SELECT id FROM ${owner}s WHERE id = ? AND ${Object.keys(rowOwner)
		.map((column) => `${assertIdentifier(column)} IS ?`)
		.join(' AND ')})`;
	const binds = [id, ...Object.values(rowOwner)];
	return [
		database
			.prepare(
				`DELETE FROM ${owner}_instruction_events WHERE ${owner}_instruction_id IN (
				 SELECT id FROM ${owner}_instructions WHERE ${owner}_id IN ${own})`
			)
			.bind(...binds),
		...PARTS.filter(([, name]) => name !== 'instruction_events').map(([, name]) =>
			database.prepare(`DELETE FROM ${owner}_${name} WHERE ${owner}_id IN ${own}`).bind(...binds)
		),
		...PARTS.flatMap(([property, name]) =>
			partsIn(aggregate, property).map((part) => {
				const table = `${owner}_${name}`;
				return upsertWhere(
					database,
					table,
					{
						...pickSnake(part, Object.keys(part)),
						...(name === 'instruction_events' ? {} : { [`${owner}_id`]: id })
					},
					'id',
					`${parentOf(owner, name, table)} = ?`,
					[id]
				);
			})
		)
	];
};

/** SQL that is true when `ids` names a part of another recipe or meal than the one bound first. */
const takenPartSql = (owner: PartOwner, name: string): string =>
	`EXISTS (SELECT 1 FROM ${owner}_${name} part
	  WHERE ${parentOf(owner, name, 'part')} <> ? AND part.id IN (${JSON_IDS}))`;

/** Holds while no part `aggregate` names belongs to another recipe or meal. */
export const ownPartsGuards = (
	owner: PartOwner,
	aggregate: Record<string, unknown>
): CommitGuard[] => {
	const named = PARTS.flatMap(([property, name]) => {
		const ids = partsIn(aggregate, property).map(({ id }) => id);
		return ids.length === 0 ? [] : [{ name, ids: JSON.stringify(ids) }];
	});
	if (named.length === 0) return [];
	return [
		{
			sql: `(${named.map(({ name }) => takenPartSql(owner, name)).join(' OR ')})`,
			binds: named.flatMap(({ ids }) => [String(aggregate.id), ids]),
			value: 0
		}
	];
};

/** Whether two parts of one kind have the same ID. D1 would keep only one of them. */
export const repeatsPartId = (aggregate: Record<string, unknown>): boolean =>
	PARTS.some(([property]) => {
		const parts = partsIn(aggregate, property);
		return new Set(parts.map(({ id }) => id)).size !== parts.length;
	});

/**
 * `meals`, in the same order, with a new ID for each part whose ID a different meal holds, or an
 * earlier part of the same meal. A copy's part IDs follow from the meal's ID, so someone who knew it
 * could hold one. For copies the Worker makes itself, which have to succeed: a member's departure
 * waits for them.
 */
export const withFreePartIds = async (
	database: D1Database,
	meals: readonly Record<string, unknown>[]
): Promise<Record<string, unknown>[]> => {
	const rows = (
		await Promise.all(
			PARTS.map(([property, name]) =>
				queryAll<{ id: string }>(
					database,
					`SELECT part.id FROM json_each(?) wanted
					 JOIN meal_${name} part ON part.id = json_extract(wanted.value, '$[1]')
					 WHERE ${parentOf('meal', name, 'part')} <> json_extract(wanted.value, '$[0]')`,
					JSON.stringify(
						meals.flatMap((meal) => partsIn(meal, property).map(({ id }) => [meal.id, id]))
					)
				)
			)
		)
	).flat();
	const taken = new Set<unknown>(rows.map(({ id }) => id));
	return meals.map((meal) => {
		// Steps come before their events, which name them by ID.
		const steps = new Map<unknown, unknown>();
		const parts = PARTS.map(([property]) => {
			const used = new Set<unknown>();
			return [
				property,
				partsIn(meal, property).map((part) => {
					const id = taken.has(part.id) || used.has(part.id) ? uuidv7() : part.id;
					used.add(part.id);
					if (property === 'instructions' && !steps.has(part.id)) steps.set(part.id, id);
					return property === 'instructionEvents'
						? { ...part, id, mealInstructionId: steps.get(part.mealInstructionId) }
						: { ...part, id };
				})
			];
		});
		return { ...meal, ...Object.fromEntries(parts) };
	});
};
