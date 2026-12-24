import { Schema } from 'effect';
import { uuidv7 } from 'uuidv7';

import { executeLocalCommand } from '$lib/client/local/commands.js';
import type { AggregateStoreName } from '$lib/client/local/commands.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import { LocalDecodeError, TaxonomyInvariantError } from '$lib/domain/contracts/errors.js';
import { DomainIdSchema, type ScopeKind } from '$lib/domain/contracts/primitives.js';
import {
	TaxonomyEditableSchemas,
	isCatalogEntityKind,
	type CatalogEntityKind,
	type CatalogRow,
	type TaxonomyEditableEntityKind
} from '$lib/domain/taxonomy/schema.js';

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

/** Where each kind is stored, and the field that names the audience it syncs in. */
const descriptors = {
	unit: { store: 'units', ownerKey: 'submittedByUserId', scopeKind: 'user' },
	unitAlias: { store: 'unitAliases', ownerKey: 'submittedByUserId', scopeKind: 'user' },
	food: { store: 'foods', ownerKey: 'submittedByUserId', scopeKind: 'user' },
	foodAlias: { store: 'foodAliases', ownerKey: 'submittedByUserId', scopeKind: 'user' },
	foodWeight: { store: 'foodWeights', ownerKey: 'submittedByUserId', scopeKind: 'user' },
	userFoodPreference: {
		store: 'userFoodPreferences',
		ownerKey: 'workosUserId',
		scopeKind: 'user'
	},
	userFoodDisplayPreference: {
		store: 'userFoodDisplayPreferences',
		ownerKey: 'workosUserId',
		scopeKind: 'user'
	},
	householdFoodDisplayPreference: {
		store: 'householdFoodDisplayPreferences',
		ownerKey: 'householdId',
		scopeKind: 'household'
	},
	userUnitDisplayPreference: {
		store: 'userUnitDisplayPreferences',
		ownerKey: 'workosUserId',
		scopeKind: 'user'
	},
	householdUnitDisplayPreference: {
		store: 'householdUnitDisplayPreferences',
		ownerKey: 'householdId',
		scopeKind: 'household'
	}
} as const satisfies Record<
	TaxonomyEditableEntityKind,
	{
		store: AggregateStoreName;
		ownerKey: 'workosUserId' | 'householdId' | 'submittedByUserId';
		scopeKind: ScopeKind;
	}
>;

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

const validateDraft = async (
	database: MaalDatabase,
	kind: TaxonomyEditableEntityKind,
	row: Record<string, unknown>
): Promise<void> => {
	if (typeof row.foodId === 'string' && !(await database.foods.get(row.foodId))) {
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
			const alias = await database.unitAliases.get(row.preferredUnitAliasId);
			if (alias?.unitId !== row.preferredUnitId) {
				invariant('The preferred alias does not name the preferred unit.');
			}
		}
	}
	if (typeof row.preferredFoodAliasId === 'string') {
		const alias = await database.foodAliases.get(row.preferredFoodAliasId);
		if (alias?.foodId !== row.foodId) invariant('The preferred alias does not name the food.');
	}
};

/** Only a row in review changes from a device. Approval alone changes what is in production. */
const requireEditable = async (
	database: MaalDatabase,
	kind: CatalogEntityKind,
	id: string,
	submittedByUserId: unknown
): Promise<void> => {
	const current: CatalogRow | undefined = await database.table(descriptors[kind].store).get(id);
	if (
		current &&
		(current.status !== 'in_review' || current.submittedByUserId !== submittedByUserId)
	) {
		invariant('Only the person who submitted a row can change it, and only while it is in review.');
	}
};

export const upsertTaxonomyRecord = async <K extends TaxonomyEditableEntityKind>(
	context: TaxonomyCommandContext,
	kind: K,
	draft: TaxonomyDraft<TaxonomyEditableRecordMap[K]>
): Promise<TaxonomyEditableRecordMap[K]> => {
	const descriptor = descriptors[kind];
	const payloadSchema = draftSchema(kind);
	const row = decodeLocal(payloadSchema, draft, `decode ${kind} command`) as Record<
		string,
		unknown
	>;
	const id = row.id as string;
	const scopeId = row[descriptor.ownerKey];
	if (typeof scopeId !== 'string') return invariant('The taxonomy row is missing its owner.');
	if (isCatalogEntityKind(kind)) {
		if (row.status !== 'in_review' || row.source !== 'community') {
			invariant('A submitted row starts in review and comes from the community.');
		}
		await requireEditable(context.database, kind, id, scopeId);
	}
	await validateDraft(context.database, kind, row);

	const result = await executeLocalCommand(context.database, {
		authSlotId: context.authSlotId,
		scopeKind: descriptor.scopeKind,
		scopeId,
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
				store: descriptor.store,
				aggregateId: id,
				conflictGroups: ['row'],
				schema: TaxonomyEditableSchemas[kind],
				update: () => ({ ...row, deletedAt: null })
			}
		]
	});
	return result.aggregates[0] as TaxonomyEditableRecordMap[K];
};

type SubmissionKeys = 'id' | 'status' | 'source' | 'submittedByUserId' | 'correctsId';

/**
 * Submits a new catalog row, or a correction of the row `correctsId` names. It is usable at once by
 * its submitter and their households, and reaches everyone after approval (spec §5.5).
 */
export const submitCatalogRow = <K extends CatalogEntityKind>(
	context: TaxonomyCommandContext,
	kind: K,
	input: Omit<TaxonomyEditableRecordMap[K], MutableKeys | SubmissionKeys> & {
		submittedByUserId: string;
		correctsId?: string;
	}
): Promise<TaxonomyEditableRecordMap[K]> =>
	upsertTaxonomyRecord(context, kind, {
		...input,
		id: uuidv7(),
		status: 'in_review',
		source: 'community',
		correctsId: input.correctsId ?? null
	} as unknown as TaxonomyDraft<TaxonomyEditableRecordMap[K]>);

export const deleteTaxonomyRecord = async <K extends TaxonomyEditableEntityKind>(
	context: TaxonomyCommandContext,
	kind: K,
	recordId: string
): Promise<TaxonomyEditableRecordMap[K]> => {
	const descriptor = descriptors[kind];
	const id = decodeLocal(DomainIdSchema, recordId, `decode ${kind} ID`);
	const current: Record<string, unknown> | undefined = await context.database
		.table(descriptor.store)
		.get(id);
	if (!current) return invariant('The taxonomy row to delete does not exist.');
	const scopeId = current[descriptor.ownerKey];
	if (typeof scopeId !== 'string') return invariant('The taxonomy row is missing its owner.');
	if (isCatalogEntityKind(kind)) await requireEditable(context.database, kind, id, scopeId);
	const occurredAt = context.occurredAt ?? new Date().toISOString();
	const result = await executeLocalCommand(context.database, {
		authSlotId: context.authSlotId,
		scopeKind: descriptor.scopeKind,
		scopeId,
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
				store: descriptor.store,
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
