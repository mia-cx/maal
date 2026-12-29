import { Schema } from 'effect';
import { uuidv7 } from 'uuidv7';

import { executeLocalCommands, type LocalCommand } from '$lib/client/local/commands.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import { derivedId } from '$lib/domain/contracts/derived-id.js';
import type { MutableAggregate, UtcInstant } from '$lib/domain/contracts/primitives.js';
import { groceryMarkId, type GroceryNeed, type GroceryRow } from '$lib/domain/groceries/list.js';
import {
	GrocerySchemas,
	type GroceryItem,
	type GroceryMark,
	type GroceryStore,
	type PantryItem
} from '$lib/domain/groceries/schema.js';

export interface GroceryCommandContext {
	readonly authSlotId: string;
	readonly householdId: string;
	readonly originDeviceId: string;
	readonly occurredAt?: UtcInstant;
}

interface RecordOf {
	readonly groceryMark: GroceryMark;
	readonly groceryItem: GroceryItem;
	readonly pantryItem: PantryItem;
}
type Kind = keyof RecordOf;
type FieldsOf<K extends Kind> = Omit<RecordOf[K], keyof MutableAggregate | 'id' | 'householdId'>;
/** One record as it should be. `null` deletes it. */
export type GroceryChange = {
	[K in Kind]: { readonly kind: K; readonly id: string; readonly fields: FieldsOf<K> | null };
}[Kind];

const STORES = {
	groceryMark: 'groceryMarks',
	groceryItem: 'groceryItems',
	pantryItem: 'pantryItems'
} as const satisfies Record<Kind, GroceryStore>;

const PayloadSchema = Schema.Struct({ id: Schema.String });

const nowUtc = (): UtcInstant => new Date().toISOString() as UtcInstant;

const commandFor = (
	context: GroceryCommandContext,
	{ kind, id, fields }: GroceryChange,
	occurredAt: UtcInstant
): LocalCommand => ({
	authSlotId: context.authSlotId,
	scopeKind: 'household',
	scopeId: context.householdId,
	entityKind: kind,
	aggregateId: id,
	conflictGroup: 'row',
	operation: fields === null ? 'delete' : 'upsert',
	originDeviceId: context.originDeviceId,
	occurredAt,
	payload: { id },
	payloadSchema: PayloadSchema,
	writes: [
		{
			store: STORES[kind],
			aggregateId: id,
			identity: { id, householdId: context.householdId },
			conflictGroups: ['row'],
			schema: GrocerySchemas[kind],
			update: (current) =>
				fields === null
					? { ...(current as object), deletedAt: occurredAt }
					: { ...fields, deletedAt: null }
		}
	]
});

const markFields = (mark: GroceryMark, action = mark.action): FieldsOf<'groceryMark'> => ({
	mealId: mark.mealId,
	foodId: mark.foodId,
	label: mark.label,
	kind: mark.kind,
	action,
	quantity: mark.quantity,
	unitId: mark.unitId,
	unitLabel: mark.unitLabel
});
const itemFields = (
	{ foodId, label, quantity, unitId, boughtAt }: GroceryItem,
	changed: Partial<FieldsOf<'groceryItem'>> = {}
): FieldsOf<'groceryItem'> => ({ foodId, label, quantity, unitId, boughtAt, ...changed });
const pantryFields = (
	{ foodId, status, place, quantity, unitId, countedAt, boughtAt }: PantryItem,
	changed: Partial<FieldsOf<'pantryItem'>> = {}
): FieldsOf<'pantryItem'> => ({
	foodId,
	status,
	place,
	quantity,
	unitId,
	countedAt,
	boughtAt,
	...changed
});

/** The change that makes a record what it is now, for taking a later one back. */
const toRestore = async (
	database: MaalDatabase,
	{ kind, id, fields }: GroceryChange
): Promise<GroceryChange> => {
	if (kind === 'groceryMark') {
		const mark = await database.groceryMarks.get(id);
		// A tick that is taken back stays as a record, so it can come back from an offline device.
		if (mark) return { kind, id, fields: markFields(mark) };
		return { kind, id, fields: fields && { ...fields, action: 'undone' } };
	}
	if (kind === 'groceryItem') {
		const item = await database.groceryItems.get(id);
		return { kind, id, fields: item && item.deletedAt === null ? itemFields(item) : null };
	}
	const item = await database.pantryItems.get(id);
	return { kind, id, fields: item && item.deletedAt === null ? pantryFields(item) : null };
};

/**
 * Saves all changes of one tap together, or none. Returns the changes that take it back. Nothing
 * else writes these records on this device, except sync and an import.
 */
export const saveGroceries = async (
	database: MaalDatabase,
	context: GroceryCommandContext,
	changes: readonly GroceryChange[]
): Promise<GroceryChange[]> => {
	if (changes.length === 0) return [];
	const before = await Promise.all(changes.map((change) => toRestore(database, change)));
	const occurredAt = context.occurredAt ?? nowUtc();
	await executeLocalCommands(
		database,
		changes.map((change) => commandFor(context, change, occurredAt))
	);
	return before;
};

type PantryPatch = Partial<Omit<FieldsOf<'pantryItem'>, 'foodId'>>;

const pantryItemId = (householdId: string, foodId: string): string =>
	derivedId('pantry-item', householdId, foodId);

/** Changes what is known about a food at home, or notes it for the first time. */
export const pantryChange = async (
	database: MaalDatabase,
	{ householdId }: Pick<GroceryCommandContext, 'householdId'>,
	foodId: string,
	patch: PantryPatch
): Promise<GroceryChange> => {
	const stored = await database.pantryItems
		.where('[householdId+foodId]')
		.equals([householdId, foodId])
		.first();
	const known = stored?.deletedAt === null ? stored : undefined;
	return {
		kind: 'pantryItem',
		// A food that was taken out keeps its record, because there can be only one per food.
		id: stored?.id ?? pantryItemId(householdId, foodId),
		fields: {
			foodId,
			status: 'have',
			place: 'pantry',
			quantity: null,
			unitId: null,
			countedAt: null,
			boughtAt: null,
			...(known && pantryFields(known)),
			...patch
		}
	};
};

/** Takes a food out of what is at home, with the records of foods that were merged into it. */
export const forgetPantryItems = (items: readonly PantryItem[]): GroceryChange[] =>
	items.map(({ id }) => ({ kind: 'pantryItem', id, fields: null }));

/**
 * The marks that say `action` about these needs. They replace what was said before about the same
 * meal and food, also when that food had another ID or no ID at all then.
 */
const markChanges = (
	householdId: string,
	row: GroceryRow,
	needs: readonly GroceryNeed[],
	kind: GroceryMark['kind'],
	action: GroceryMark['action'],
	quantityOf: (need: GroceryNeed) => number
): GroceryChange[] => {
	const changes = new Map<string, GroceryChange>();
	const mealIds = new Set(needs.map(({ mealId }) => mealId));
	for (const mark of row.marks) {
		if (mark.kind !== kind || !mealIds.has(mark.mealId)) continue;
		changes.set(mark.id, { kind: 'groceryMark', id: mark.id, fields: markFields(mark, 'undone') });
	}
	for (const need of needs) {
		const quantity = need.needed === null ? 0 : quantityOf(need);
		const fields = {
			mealId: need.mealId,
			foodId: row.foodId,
			label: row.label,
			kind,
			action,
			quantity: quantity > 0 ? quantity : null,
			unitId: need.needed?.unitId ?? null,
			unitLabel: need.needed?.unitLabel ?? null
		} as const;
		const id = groceryMarkId(householdId, { ...fields, quantity: need.needed?.quantity ?? null });
		changes.set(id, { kind: 'groceryMark', id, fields });
	}
	return [...changes.values()];
};

/** Which part of a row a tap is about: every need that it still has. */
const openNeeds = ({ needs }: GroceryRow): GroceryNeed[] =>
	needs.filter(({ status }) => status === 'list' || status === 'question');

/** Got it: the amount goes to each meal it was for, and a food that was running low is back. */
export const buyRow = async (
	database: MaalDatabase,
	context: GroceryCommandContext,
	row: GroceryRow
): Promise<GroceryChange[]> => {
	const boughtAt = context.occurredAt ?? nowUtc();
	return [
		...markChanges(
			context.householdId,
			row,
			openNeeds(row),
			'purchase',
			'bought',
			({ bought, toBuy, unbought, status }) => bought + (status === 'question' ? unbought : toBuy)
		),
		...row.items
			.filter((item) => item.boughtAt === null)
			.map((item): GroceryChange => {
				return { kind: 'groceryItem', id: item.id, fields: itemFields(item, { boughtAt }) };
			}),
		...(row.runsLow && row.pantry
			? [
					await pantryChange(database, context, row.pantry.foodId, {
						status: 'have',
						quantity: null,
						unitId: null,
						countedAt: null,
						boughtAt
					})
				]
			: [])
	];
};

/** Not bought after all, long after the tick. Right after it, `saveGroceries` knows better. */
export const unbuyRow = async (
	database: MaalDatabase,
	context: GroceryCommandContext,
	row: GroceryRow
): Promise<GroceryChange[]> => {
	const mealIds = new Set(row.needs.map(({ mealId }) => mealId));
	return [
		...row.marks
			.filter(({ kind, mealId }) => kind === 'purchase' && (row.isSpare || mealIds.has(mealId)))
			.map((mark): GroceryChange => {
				return { kind: 'groceryMark', id: mark.id, fields: markFields(mark, 'undone') };
			}),
		...row.items.map((item): GroceryChange => {
			return { kind: 'groceryItem', id: item.id, fields: itemFields(item, { boughtAt: null }) };
		}),
		...(!row.isSpare && row.pantry?.boughtAt
			? [
					await pantryChange(database, context, row.pantry.foodId, {
						status: 'low',
						boughtAt: null
					})
				]
			: [])
	];
};

/**
 * What to do with a row instead of buying it. `home` says that there is enough at home, and
 * remembers that the household has this food. `list` puts it back on the list.
 */
export const chooseForRow = async (
	database: MaalDatabase,
	context: GroceryCommandContext,
	row: GroceryRow,
	action: 'home' | 'list' | 'removed'
): Promise<GroceryChange[]> => {
	const needs =
		action === 'list'
			? // A day that someone said "yes" for stays covered when the question comes back for more.
				row.needs.filter(({ status }) =>
					row.status === 'question' ? status === 'question' : status !== 'bought'
				)
			: row.needs.filter(({ status }) => status !== 'bought');
	const marks = markChanges(context.householdId, row, needs, 'choice', action, ({ unbought }) =>
		action === 'list' ? 0 : unbought
	);
	if (action === 'list') return marks;
	const remembers =
		action === 'home' &&
		row.foodId !== null &&
		(row.pantry === null || row.pantry.status !== 'have');
	return [
		...marks,
		...row.items
			.filter(({ boughtAt }) => boughtAt === null)
			.map(({ id }): GroceryChange => ({ kind: 'groceryItem', id, fields: null })),
		...(remembers
			? [
					await pantryChange(database, context, row.pantry?.foodId ?? row.foodId!, {
						status: 'have'
					})
				]
			: [])
	];
};

/** Food left over from a pack, or bought for a meal that was dropped: an amount at home. */
export const keepLeftOver = async (
	database: MaalDatabase,
	context: GroceryCommandContext,
	row: GroceryRow & { readonly foodId: string },
	amount: { readonly quantity: number; readonly unitId: string | null }
): Promise<GroceryChange[]> => [
	await pantryChange(database, context, row.foodId, {
		...amount,
		status: 'have',
		countedAt: context.occurredAt ?? nowUtc(),
		...(row.pantry === null ? { place: 'fridge' as const } : {})
	}),
	// It is at home now, so it no longer waits for a meal.
	...(row.isSpare ? await unbuyRow(database, context, row) : [])
];

export const newItem = (
	fields: Pick<FieldsOf<'groceryItem'>, 'label'> & Partial<FieldsOf<'groceryItem'>>
): GroceryChange => ({
	kind: 'groceryItem',
	id: uuidv7(),
	fields: { foodId: null, quantity: null, unitId: null, boughtAt: null, ...fields }
});
