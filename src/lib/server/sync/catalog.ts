/**
 * D1 reads and writes for the shared catalog of foods, units, aliases, and food weights
 * (spec §5.5). Devices only push rows they submitted, while those are in review. The submitter's
 * households receive them read-only, so an ingredient shows the same food to every member.
 */
import { Schema } from 'effect';
import { uuidv7 } from 'uuidv7';

import {
	CATALOG_ENTITY_KINDS,
	CatalogSchemas,
	type CatalogEntityKind,
	type CatalogRow
} from '$lib/domain/taxonomy/schema.js';
import { CATALOG_ROW_NOT_EDITABLE } from '$lib/sync/contracts.js';

import { ServerSyncUnavailable } from './errors.js';
import { JSON_IDS, camelize, queryAll } from './d1-snapshot.js';
import { sharedChangeStatements, type SharedEntity } from './shared-changes.js';

export const CATALOG_TABLES = {
	unit: 'units',
	unitAlias: 'unit_aliases',
	food: 'foods',
	foodAlias: 'food_aliases',
	foodWeight: 'food_weights'
} as const satisfies Record<CatalogEntityKind, string>;

const CATALOG_COLUMNS = [
	'id',
	'status',
	'source',
	'submittedByUserId',
	'correctsId',
	'schemaVersion',
	'revision',
	'createdAt',
	'updatedAt',
	'deletedAt'
] as const;

export const CATALOG_TABLE_COLUMNS = {
	unit: [...CATALOG_COLUMNS, 'baseUnitId', 'toBaseFactor', 'toBaseOffset'],
	unitAlias: [
		...CATALOG_COLUMNS,
		'unitId',
		'baseUnitId',
		'alias',
		'pluralAlias',
		'locale',
		'sourceDomain',
		'defaultForLocale'
	],
	food: [...CATALOG_COLUMNS, 'defaultMeasureUnitId', 'defaultMeasureBaseUnitId', 'mergedIntoId'],
	foodAlias: [
		...CATALOG_COLUMNS,
		'foodId',
		'alias',
		'pluralAlias',
		'locale',
		'sourceDomain',
		'defaultForLocale',
		'defaultMeasureUnitId',
		'defaultMeasureBaseUnitId'
	],
	foodWeight: [...CATALOG_COLUMNS, 'foodId', 'unitId', 'grams']
} as const satisfies Record<CatalogEntityKind, readonly string[]>;

/** The catalog row a D1 row holds, before its conflict clocks are attached. */
export const catalogRowFromD1 = (row: Record<string, unknown>): Record<string, unknown> => {
	const record = camelize(row);
	if ('defaultForLocale' in record) record.defaultForLocale = record.defaultForLocale === 1;
	return record;
};

/** Why this push may not write the row, or null when it may. */
export const refuseCatalogWrite = async (
	database: D1Database,
	kind: CatalogEntityKind,
	actorUserId: string,
	row: CatalogRow
): Promise<string | null> => {
	if (row.status !== 'in_review' || row.source !== 'community') return CATALOG_ROW_NOT_EDITABLE;
	const stored = await database
		.prepare(`SELECT status, submitted_by_user_id FROM ${CATALOG_TABLES[kind]} WHERE id = ?`)
		.bind(row.id)
		.first<{ status: string; submitted_by_user_id: string | null }>();
	return stored === null ||
		(stored.status === 'in_review' && stored.submitted_by_user_id === actorUserId)
		? null
		: CATALOG_ROW_NOT_EDITABLE;
};

/**
 * Makes the device retry while an ingredient uses a food or unit D1 does not hold yet. User and
 * household scopes sync independently, so a meal can arrive before the food it uses.
 */
export const requireCatalogRows = async (
	database: D1Database,
	ingredients: readonly { readonly foodId: string | null; readonly unitId: string | null }[]
): Promise<void> => {
	const used = (key: 'foodId' | 'unitId') => [
		...new Set(ingredients.flatMap((ingredient) => ingredient[key] ?? []))
	];
	const foodIds = used('foodId');
	const unitIds = used('unitId');
	if (foodIds.length + unitIds.length === 0) return;
	const held = await database
		.prepare(
			`SELECT (SELECT COUNT(*) FROM foods WHERE id IN (${JSON_IDS})) AS foods,
			 (SELECT COUNT(*) FROM units WHERE id IN (${JSON_IDS})) AS units`
		)
		.bind(JSON.stringify(foodIds), JSON.stringify(unitIds))
		.first<{ foods: number; units: number }>();
	if (held?.foods !== foodIds.length || held.units !== unitIds.length) {
		throw new ServerSyncUnavailable({
			code: 'catalog_row_pending',
			message: 'An ingredient uses a food or unit that has not been uploaded yet.'
		});
	}
};

export const activeHouseholdIds = async (
	database: D1Database,
	workosUserId: string
): Promise<string[]> =>
	(
		await queryAll<{ household_id: string }>(
			database,
			`SELECT household_id FROM household_memberships
			 WHERE workos_user_id = ? AND status = 'active' ORDER BY household_id`,
			workosUserId
		)
	).map(({ household_id }) => household_id);

const sharedEntity = (
	kind: CatalogEntityKind,
	row: Record<string, unknown>
): (SharedEntity & { readonly aggregate: CatalogRow }) | null => {
	const schema: Schema.Schema.AnyNoContext = CatalogSchemas[kind];
	try {
		const aggregate = Schema.decodeUnknownSync(schema)({
			...catalogRowFromD1(row),
			conflictClocks: {}
		}) as CatalogRow;
		return { entityKind: kind, entityId: aggregate.id, revision: aggregate.revision, aggregate };
	} catch {
		return null;
	}
};

const readCatalog = async (
	database: D1Database,
	where: (kind: CatalogEntityKind) => string,
	bind: string
): Promise<NonNullable<ReturnType<typeof sharedEntity>>[]> =>
	(
		await Promise.all(
			CATALOG_ENTITY_KINDS.map(async (kind) =>
				(
					await queryAll(
						database,
						`SELECT * FROM ${CATALOG_TABLES[kind]} AS shared WHERE status = 'in_review' AND (${where(kind)})`,
						bind
					)
				).flatMap((row) => sharedEntity(kind, row) ?? [])
			)
		)
	).flat();

const USED_UNITS = `SELECT i.unit_id FROM meal_ingredients i JOIN meals m ON m.id = i.meal_id
	WHERE m.household_id = ?1 AND i.unit_id IS NOT NULL`;
const USED_FOODS = `SELECT i.food_id FROM meal_ingredients i JOIN meals m ON m.id = i.meal_id
	WHERE m.household_id = ?1 AND i.food_id IS NOT NULL`;

/** Rows about a food or unit in review that the household uses, from the person who submitted it. */
const fromSubmitterOf = (table: 'units' | 'foods', reference: string, used: string): string =>
	`EXISTS (SELECT 1 FROM ${table} parent WHERE parent.id = ${reference}
	  AND parent.status = 'in_review' AND parent.id IN (${used})
	  AND parent.submitted_by_user_id IS shared.submitted_by_user_id)`;

const preferredBy = (column: string, table: string): string =>
	`id IN (SELECT ${column} FROM ${table}
	  WHERE household_id = ?1 AND ${column} IS NOT NULL AND deleted_at IS NULL)`;

/**
 * What the household keeps after a submitter leaves: the foods and units its meal copies use, with
 * their submitter's names and weights, and the names it prefers. Other people's names for the same
 * food or unit stay private to their own households.
 */
const usedByHousehold: Record<CatalogEntityKind, string> = {
	unit: `id IN (${USED_UNITS})`,
	unitAlias: `${fromSubmitterOf('units', 'unit_id', USED_UNITS)}
	 OR ${preferredBy('preferred_unit_alias_id', 'household_unit_display_overrides')}`,
	food: `id IN (${USED_FOODS})`,
	foodAlias: `${fromSubmitterOf('foods', 'food_id', USED_FOODS)}
	 OR ${preferredBy('preferred_food_alias_id', 'household_food_display_overrides')}`,
	foodWeight: fromSubmitterOf('foods', 'food_id', USED_FOODS)
};

/** Every catalog row in review that this household receives. */
export const readHouseholdCatalog = (database: D1Database, householdId: string) =>
	readCatalog(
		database,
		(kind) => `submitted_by_user_id IN (SELECT workos_user_id FROM household_memberships
			WHERE household_id = ?1 AND status = 'active') OR ${usedByHousehold[kind]}`,
		householdId
	);

/**
 * Statements that share what someone already has in review with the households they are joining.
 * Put them in the batch that records the memberships. Households they were already in get nothing.
 */
export const newMemberCatalogStatements = async (
	database: D1Database,
	workosUserId: string,
	householdIds: readonly string[],
	now: string
): Promise<D1PreparedStatement[]> => {
	const current = new Set(await activeHouseholdIds(database, workosUserId));
	const joining = householdIds.filter((householdId) => !current.has(householdId));
	if (joining.length === 0) return [];
	return sharedChangeStatements(database, {
		entities: await readCatalog(database, () => 'submitted_by_user_id = ?1', workosUserId),
		householdIds: joining,
		actorUserId: workosUserId,
		deviceId: uuidv7(),
		occurredAt: now,
		receivedAt: now
	});
};
