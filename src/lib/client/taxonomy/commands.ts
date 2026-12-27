import { Schema } from 'effect';
import { uuidv7 } from 'uuidv7';

import { collectCatalogIds } from '$lib/client/local/catalog-usage.js';
import { executeLocalCommand } from '$lib/client/local/commands.js';
import type { AggregateStoreName } from '$lib/client/local/commands.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import { LocalDecodeError, TaxonomyInvariantError } from '$lib/domain/contracts/errors.js';
import { DomainIdSchema } from '$lib/domain/contracts/primitives.js';
import {
	TaxonomyEditableSchemas,
	catalogOwner,
	isCatalogEntityKind,
	sameCatalogOwner,
	type CatalogEntityKind,
	type CatalogOwner,
	type CatalogRow,
	type TaxonomyEditableEntityKind,
	type UserFoodPreference
} from '$lib/domain/taxonomy/schema.js';

import { getFoodAliases, getUnitAliases } from './alias-names.js';

type MutableKeys =
	'schemaVersion' | 'revision' | 'createdAt' | 'updatedAt' | 'deletedAt' | 'conflictClocks';

export type TaxonomyDraft<A> = Omit<A, MutableKeys>;

export type TaxonomyEditableRecordMap = {
	[K in TaxonomyEditableEntityKind]: (typeof TaxonomyEditableSchemas)[K]['Type'];
};

export interface TaxonomyCommandContext {
	database: MaalDatabase;
	authSlotId: string;
	originDeviceId: string;
	occurredAt?: string;
	mutationId?: string;
}

const mutableKeys = [
	'schemaVersion',
	'revision',
	'createdAt',
	'updatedAt',
	'deletedAt',
	'conflictClocks'
] as const;

const omitFields = Schema.omit as unknown as (
	...keys: readonly string[]
) => (schema: Schema.Schema.AnyNoContext) => Schema.Schema.AnyNoContext;

const draftSchema = (kind: TaxonomyEditableEntityKind): Schema.Schema.AnyNoContext =>
	omitFields(...mutableKeys)(TaxonomyEditableSchemas[kind]);

/** Where each kind is stored. */
const stores = {
	unit: 'units',
	unitAlias: 'unitAliases',
	food: 'foods',
	foodAlias: 'foodAliases',
	foodWeight: 'foodWeights',
	userFoodPreference: 'userFoodPreferences',
	userFoodDisplayPreference: 'userFoodDisplayPreferences',
	householdFoodDisplayPreference: 'householdFoodDisplayPreferences',
	userUnitDisplayPreference: 'userUnitDisplayPreferences',
	householdUnitDisplayPreference: 'householdUnitDisplayPreferences'
} as const satisfies Record<TaxonomyEditableEntityKind, AggregateStoreName>;

/** The scope a row syncs in: its person's, or its household's. */
const scopeOf = (row: Record<string, unknown>): CatalogOwner =>
	catalogOwner({
		submittedByUserId: row.workosUserId ?? row.submittedByUserId,
		householdId: row.householdId
	}) ?? invariant('The taxonomy row is missing its owner.');

const invariant = (message: string): never => {
	throw new TaxonomyInvariantError({ operation: 'validate taxonomy command', message });
};

const decodeLocal = <A>(schema: Schema.Schema<A>, input: unknown, operation: string): A => {
	try {
		return Schema.decodeUnknownSync(schema)(input);
	} catch {
		throw new LocalDecodeError({ operation, message: 'Taxonomy data did not match its contract.' });
	}
};

const encodeLocal = <A>(schema: Schema.Schema<A>, value: A, operation: string): unknown => {
	try {
		return Schema.encodeSync(schema)(value);
	} catch {
		throw new LocalDecodeError({ operation, message: 'Taxonomy data could not be encoded.' });
	}
};

const requireUnitPair = async (
	database: MaalDatabase,
	unitId: unknown,
	baseUnitId: unknown
): Promise<void> => {
	if (unitId === null && baseUnitId === null) return;
	const unit = typeof unitId === 'string' ? await database.units.get(unitId) : undefined;
	if (!unit || unit.baseUnitId !== baseUnitId) {
		invariant('The referenced unit does not belong to the requested base family.');
	}
};

/** The name of a food that a household keeps to itself, and that household. */
type KeptFood = Required<Pick<UserFoodPreference, 'foodName' | 'foodHouseholdId'>>;

/** What this preference already says about the same food, or null when it has no name. */
const storedFood = async (
	database: MaalDatabase,
	{ id, foodId }: Record<string, unknown>
): Promise<KeptFood | null> => {
	const stored = await database.userFoodPreferences.get(id as string);
	if (stored?.foodId !== foodId || !stored?.foodName) return null;
	return { foodName: stored.foodName, foodHouseholdId: stored.foodHouseholdId ?? null };
};

const validateDraft = async (
	database: MaalDatabase,
	kind: TaxonomyEditableEntityKind,
	row: Record<string, unknown>
): Promise<void> => {
	if (
		typeof row.foodId === 'string' &&
		!(await database.foods.get(row.foodId)) &&
		// A preference with the name of its food outlives that food.
		!(kind === 'userFoodPreference' && (await storedFood(database, row)) !== null)
	) {
		invariant('The referenced food does not exist.');
	}
	if ('defaultMeasureUnitId' in row) {
		await requireUnitPair(database, row.defaultMeasureUnitId, row.defaultMeasureBaseUnitId);
	}
	if ('preferredMeasureUnitId' in row) {
		await requireUnitPair(database, row.preferredMeasureUnitId, row.preferredMeasureBaseUnitId);
	}
	if (kind === 'unitAlias') await requireUnitPair(database, row.unitId, row.baseUnitId);
	if (kind === 'foodWeight' && !(await database.units.get(String(row.unitId)))) {
		invariant('The referenced unit does not exist.');
	}
	if (kind === 'unit' && row.baseUnitId !== row.id) {
		const base = await database.units.get(String(row.baseUnitId));
		if (base?.id !== base?.baseUnitId || !base) invariant('A unit must reference a base unit.');
	}
	if ('preferredUnitId' in row) {
		await requireUnitPair(database, row.preferredUnitId, row.baseUnitId);
		if (typeof row.preferredUnitAliasId === 'string') {
			const [alias] = await getUnitAliases(database, [row.preferredUnitAliasId]);
			if (alias?.unitId !== row.preferredUnitId) {
				invariant('The preferred alias does not name the preferred unit.');
			}
		}
	}
	if (typeof row.preferredFoodAliasId === 'string') {
		const [alias] = await getFoodAliases(database, [row.preferredFoodAliasId]);
		if (alias?.foodId !== row.foodId) invariant('The preferred alias does not name the food.');
	}
};

/** The kinds whose rows never name a food. */
const namesOnlyUnits: ReadonlySet<TaxonomyEditableEntityKind> = new Set([
	'unit',
	'unitAlias',
	'userUnitDisplayPreference',
	'householdUnitDisplayPreference'
]);

/**
 * What a household keeps to itself stays there: only its own rows and preferences may name it, or
 * that name would reach other people. Someone's personal preferences are theirs alone, so they may.
 */
const requireOwnHousehold = async (
	database: MaalDatabase,
	kind: TaxonomyEditableEntityKind,
	row: Record<string, unknown>
): Promise<void> => {
	if (typeof row.workosUserId === 'string') return;
	const named = new Set<string>();
	collectCatalogIds(row, named);
	// Even an empty read of the foods waits for the batch that is installing.
	const mayName = namesOnlyUnits.has(kind)
		? (['units', 'unitAliases'] as const)
		: (['units', 'unitAliases', 'foods', 'foodAliases'] as const);
	for (const store of mayName) {
		for (const other of await database.table(store).bulkGet([...named])) {
			if (typeof other?.householdId === 'string' && other.householdId !== row.householdId) {
				invariant('Only the household that keeps a food or unit can say something about it.');
			}
		}
	}
};

const currentRow = async (
	database: MaalDatabase,
	kind: CatalogEntityKind,
	id: string
): Promise<CatalogRow | undefined> => {
	if (kind === 'foodAlias') return (await getFoodAliases(database, [id]))[0];
	if (kind === 'unitAlias') return (await getUnitAliases(database, [id]))[0];
	return database.table(stores[kind]).get(id);
};

/**
 * The device's one rule for who changes a catalog row (spec §5.5): the person who submitted it, or
 * any member of the household that keeps it, and only while it is in review. Approval alone changes
 * what is in production.
 */
const requireEditable = async (
	database: MaalDatabase,
	kind: CatalogEntityKind,
	id: string,
	owner: CatalogOwner
): Promise<void> => {
	const current = await currentRow(database, kind, id);
	if (
		current &&
		(current.status !== 'in_review' || !sameCatalogOwner(catalogOwner(current), owner))
	) {
		invariant('Only the owner of a row can change it, and only while it is in review.');
	}
};

/**
 * What to remember of a food that a household of this person keeps to itself, or null. The server may
 * lose it before a sync. Someone else on this device can be in the household that keeps it.
 */
const keptFood = async (
	database: MaalDatabase,
	{ foodId, workosUserId }: Record<string, unknown>
): Promise<KeptFood | null> => {
	const food = await database.foods.get(foodId as string);
	if (typeof food?.householdId !== 'string') return null;
	const membership = await database.memberships
		.where('[householdId+workosUserId]')
		.equals([food.householdId, workosUserId as string])
		.first();
	if (membership?.status !== 'active') return null;
	const names = await database.foodAliases
		.filter((alias) => alias.foodId === foodId && alias.deletedAt === null)
		.toArray();
	const name = names.find(({ defaultForLocale }) => defaultForLocale) ?? names[0];
	return name ? { foodName: name.alias, foodHouseholdId: food.householdId } : null;
};

export const upsertTaxonomyRecord = async <K extends TaxonomyEditableEntityKind>(
	context: TaxonomyCommandContext,
	kind: K,
	draft: TaxonomyDraft<TaxonomyEditableRecordMap[K]>
): Promise<TaxonomyEditableRecordMap[K]> => {
	const payloadSchema = draftSchema(kind);
	const row = decodeLocal(payloadSchema, draft, `decode ${kind} command`) as Record<
		string,
		unknown
	>;
	const id = row.id as string;
	const scope = scopeOf(row);
	if (isCatalogEntityKind(kind)) {
		if (row.status !== 'in_review' || row.source !== 'community') {
			invariant('A submitted row starts in review and comes from the community.');
		}
		await requireEditable(context.database, kind, id, scope);
	}
	await validateDraft(context.database, kind, row);
	await requireOwnHousehold(context.database, kind, row);
	if (kind === 'userFoodPreference' && !row.foodName) {
		const known =
			(await keptFood(context.database, row)) ?? (await storedFood(context.database, row));
		Object.assign(row, known ?? { foodName: null, foodHouseholdId: null });
	}

	const result = await executeLocalCommand(context.database, {
		authSlotId: context.authSlotId,
		...scope,
		entityKind: kind,
		aggregateId: id,
		conflictGroup: 'row',
		operation: 'upsert',
		originDeviceId: context.originDeviceId,
		occurredAt: context.occurredAt,
		mutationId: context.mutationId,
		payload: row,
		payloadSchema,
		writes: [
			{
				store: stores[kind],
				aggregateId: id,
				conflictGroups: ['row'],
				schema: TaxonomyEditableSchemas[kind],
				update: () => ({ ...row, deletedAt: null })
			}
		]
	});
	return result.aggregates[0] as TaxonomyEditableRecordMap[K];
};

type SubmissionKeys =
	'id' | 'status' | 'source' | 'submittedByUserId' | 'householdId' | 'correctsId';

/**
 * Submits a new catalog row, or a correction of the row `correctsId` names. It is usable at once by
 * its submitter and their households, and reaches everyone after approval. With `keptBy`, the row
 * belongs to that household instead: only its members see it, and nobody reviews it (spec §5.5).
 */
export const submitCatalogRow = <K extends CatalogEntityKind>(
	context: TaxonomyCommandContext,
	kind: K,
	{
		keptBy = null,
		...input
	}: Omit<TaxonomyEditableRecordMap[K], MutableKeys | SubmissionKeys> & {
		id?: string;
		submittedByUserId: string;
		keptBy?: string | null;
		correctsId?: string;
	}
): Promise<TaxonomyEditableRecordMap[K]> =>
	upsertTaxonomyRecord(context, kind, {
		...input,
		id: input.id ?? uuidv7(),
		status: 'in_review',
		source: 'community',
		submittedByUserId: keptBy === null ? input.submittedByUserId : null,
		householdId: keptBy,
		correctsId: input.correctsId ?? null
	} as unknown as TaxonomyDraft<TaxonomyEditableRecordMap[K]>);

export const deleteTaxonomyRecord = async <K extends TaxonomyEditableEntityKind>(
	context: TaxonomyCommandContext,
	kind: K,
	recordId: string
): Promise<TaxonomyEditableRecordMap[K]> => {
	const id = decodeLocal(DomainIdSchema, recordId, `decode ${kind} ID`);
	const current: Record<string, unknown> | undefined = await context.database
		.table(stores[kind])
		.get(id);
	if (!current) return invariant('The taxonomy row to delete does not exist.');
	const scope = scopeOf(current);
	if (isCatalogEntityKind(kind)) await requireEditable(context.database, kind, id, scope);
	const occurredAt = context.occurredAt ?? new Date().toISOString();
	const result = await executeLocalCommand(context.database, {
		authSlotId: context.authSlotId,
		...scope,
		entityKind: kind,
		aggregateId: id,
		conflictGroup: 'row',
		operation: 'delete',
		originDeviceId: context.originDeviceId,
		occurredAt,
		mutationId: context.mutationId,
		payload: { id },
		payloadSchema: Schema.Struct({ id: DomainIdSchema }),
		writes: [
			{
				store: stores[kind],
				aggregateId: id,
				conflictGroups: ['row'],
				schema: TaxonomyEditableSchemas[kind],
				update: () => ({ ...current, deletedAt: occurredAt })
			}
		]
	});
	return result.aggregates[0] as TaxonomyEditableRecordMap[K];
};

export const decodeTaxonomyRecord = <K extends TaxonomyEditableEntityKind>(
	kind: K,
	input: unknown
): TaxonomyEditableRecordMap[K] =>
	decodeLocal(
		TaxonomyEditableSchemas[kind] as unknown as Schema.Schema<TaxonomyEditableRecordMap[K]>,
		input,
		`decode ${kind} record`
	);

export const encodeTaxonomyRecord = <K extends TaxonomyEditableEntityKind>(
	kind: K,
	record: TaxonomyEditableRecordMap[K]
): unknown =>
	encodeLocal(
		TaxonomyEditableSchemas[kind] as unknown as Schema.Schema<TaxonomyEditableRecordMap[K]>,
		record,
		`encode ${kind} record`
	);
