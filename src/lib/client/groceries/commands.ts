import { Schema } from 'effect';
import { uuidv7 } from 'uuidv7';

import { executeLocalCommands, type LocalCommand } from '$lib/client/local/commands.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import { derivedId } from '$lib/domain/contracts/derived-id.js';
import type { MutableAggregate, UtcInstant } from '$lib/domain/contracts/primitives.js';
import {
	boughtFor,
	familyOf,
	groceryMarkId,
	type GroceryNeed,
	type GroceryRow,
	type PantryView
} from '$lib/domain/groceries/list.js';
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

export const nowUtc = (): UtcInstant => new Date().toISOString() as UtcInstant;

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

/** The changes to records that are still as the tap at `savedAt` left them. */
export const unchangedSince = async (
	database: MaalDatabase,
	changes: readonly GroceryChange[],
	savedAt: UtcInstant
): Promise<GroceryChange[]> => {
	const records = await Promise.all(
		changes.map(({ kind, id }) => database.table<MutableAggregate>(STORES[kind]).get(id))
	);
	return changes.filter((_, index) => records[index]?.updatedAt === savedAt);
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

/** Have it, however much. */
export const noAmount = { quantity: null, unitId: null, countedAt: null } as const;

/**
 * Someone says that a food is at home. One that is not in sight can still have a record, with an
 * amount that meals have used up. `inSight` is what the pantry shows, or null until it is read.
 */
export const pantryAddition = (
	database: MaalDatabase,
	context: Pick<GroceryCommandContext, 'householdId'>,
	foodId: string,
	inSight: readonly PantryView[] | null
): Promise<GroceryChange> => {
	const isUsedUp =
		inSight !== null &&
		!inSight.some(({ item, others }) => [item, ...others].some((each) => each.foodId === foodId));
	return pantryChange(database, context, foodId, {
		status: 'have',
		...(isUsedUp ? noAmount : {})
	});
};

/** Takes a food out of what is at home, with the records of foods that were merged into it. */
export const forgetPantryItems = (items: readonly PantryItem[]): GroceryChange[] =>
	items.map(({ id }) => ({ kind: 'pantryItem', id, fields: null }));

/** The mark that says `action` about one need, and nothing about any other. */
const markChange = (
	householdId: string,
	row: GroceryRow,
	{ mealId, needed }: GroceryNeed,
	action: 'bought' | 'home' | 'list' | 'removed',
	/** All that was bought, or that should be at home. */
	quantity: number | null
): GroceryChange => {
	const fields = {
		mealId,
		foodId: row.foodId,
		label: row.label,
		kind: action === 'bought' ? 'purchase' : 'choice',
		action,
		quantity: quantity || null,
		unitId: needed?.unitId ?? null,
		unitLabel: needed?.unitLabel ?? null
	} as const;
	const id = groceryMarkId(householdId, { ...fields, quantity: needed?.quantity ?? null });
	return { kind: 'groceryMark', id, fields };
};

/** All that will have been bought for a need once its rest is bought too. */
const totalFor = (row: GroceryRow, { mealId, needed, toBuy }: GroceryNeed): number | null => {
	if (needed === null) return null;
	const before = boughtFor(mealId, row.marks, row.foodId).find(
		(amount) => familyOf(amount) === familyOf(needed)
	);
	return (before?.quantity ?? 0) + toBuy;
};

/**
 * Got it: the amount goes to each meal it was for, and a food that was running low is back. Of that
 * food nobody knows the amount anymore, unless these days count on what was still there.
 */
export const buyRow = async (
	database: MaalDatabase,
	context: GroceryCommandContext,
	row: GroceryRow
): Promise<GroceryChange[]> => {
	const boughtAt = context.occurredAt ?? nowUtc();
	return [
		...row.needs
			.filter(({ status }) => status === 'list')
			.map((need) => markChange(context.householdId, row, need, 'bought', totalFor(row, need))),
		...row.items
			.filter((item) => item.boughtAt === null)
			.map((item): GroceryChange => {
				return { kind: 'groceryItem', id: item.id, fields: itemFields(item, { boughtAt }) };
			}),
		...(row.runsLow && row.pantry
			? [
					await pantryChange(database, context, row.pantry.foodId, {
						status: 'have',
						boughtAt,
						...(row.atHome.length > 0 ? {} : noAmount)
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
	const purchases = row.marks.filter(
		({ kind, mealId }) => kind === 'purchase' && (row.isSpare || mealIds.has(mealId))
	);
	// One tick has one time in every record. The pantry was filled by the last tick, unless something
	// was bought later or someone said something about it since.
	const ticks = [
		...purchases.map(({ updatedAt }) => updatedAt),
		...row.items.flatMap(({ boughtAt }) => boughtAt ?? [])
	];
	const { pantry } = row;
	const filledPantry =
		!row.isSpare &&
		pantry !== null &&
		pantry.boughtAt === pantry.updatedAt &&
		ticks.every((at) => Date.parse(at) <= Date.parse(pantry.updatedAt));
	return [
		...purchases.map((mark): GroceryChange => {
			return { kind: 'groceryMark', id: mark.id, fields: markFields(mark, 'undone') };
		}),
		...row.items.map((item): GroceryChange => {
			return { kind: 'groceryItem', id: item.id, fields: itemFields(item, { boughtAt: null }) };
		}),
		...(filledPantry
			? [
					await pantryChange(database, context, pantry.foodId, {
						status: 'low',
						boughtAt: null
					})
				]
			: [])
	];
};

/**
 * Whether a choice about a row is about this need. The answer to a question is about what was asked:
 * the days that someone said "yes" for before stay covered, and what is known to be missing stays on
 * the list.
 */
export const isChosenFor = (row: GroceryRow, { status }: GroceryNeed): boolean =>
	row.status === 'question' ? status === 'question' : status !== 'bought';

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
	const marks = row.needs
		.filter((need) => isChosenFor(row, need))
		.map((need) =>
			markChange(context.householdId, row, need, action, action === 'list' ? null : need.unbought)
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
