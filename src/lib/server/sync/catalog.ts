/**
 * D1 reads and writes for the catalog of foods, units, aliases, and food weights (spec §5.5).
 *
 * A shared row in review syncs in its submitter's scope, and their households receive it read-only,
 * so an ingredient shows the same food to every member. A row that a household keeps to itself syncs
 * in that household's scope like its meals do, and this module never sends it anywhere else.
 */
import { Schema } from 'effect';
import { uuidv7 } from 'uuidv7';

import {
	CATALOG_ENTITY_KINDS,
	CatalogSchemas,
	catalogOwner,
	sameCatalogOwner,
	type CatalogEntityKind,
	type CatalogOwner,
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
	'householdId',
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

/** The household each of these foods or units belongs to, or null for a shared one, by ID. */
const readHouseholds = async (
	database: D1Database,
	table: 'foods' | 'units',
	ids: ReadonlySet<string>
): Promise<Map<string, string | null>> =>
	new Map(
		ids.size === 0
			? []
			: (
					await queryAll<{ id: string; household_id: string | null }>(
						database,
						`SELECT id, household_id FROM ${table} WHERE id IN (${JSON_IDS})`,
						JSON.stringify([...ids])
					)
				).map((row) => [row.id, row.household_id])
	);

/**
 * Reads who the foods and units a write uses belong to, and makes the device retry while D1 does
 * not hold one yet. User and household scopes sync independently, so a meal can arrive before the
 * food it uses.
 */
const readUsedRows = async (
	database: D1Database,
	foodIds: ReadonlySet<string>,
	unitIds: ReadonlySet<string>
): Promise<(string | null)[]> => {
	const [foods, units] = await Promise.all([
		readHouseholds(database, 'foods', foodIds),
		readHouseholds(database, 'units', unitIds)
	]);
	if (foods.size !== foodIds.size || units.size !== unitIds.size) {
		throw new ServerSyncUnavailable({
			code: 'catalog_row_pending',
			message: 'This uses a food or unit that has not been uploaded yet.'
		});
	}
	return [...foods.values(), ...units.values()];
};

/** The foods and units a catalog row says something about, or is based on. */
const describedRows = (kind: CatalogEntityKind, row: CatalogRow) => {
	const fields = row as CatalogRow & Record<string, unknown>;
	const ids = (...names: string[]) =>
		new Set(
			names.flatMap((name) => {
				const id = fields[name];
				return typeof id === 'string' && id !== row.id ? [id] : [];
			})
		);
	return {
		foodIds: ids('foodId', 'mergedIntoId', ...(kind === 'food' ? ['correctsId'] : [])),
		unitIds: ids(
			'unitId',
			'baseUnitId',
			'defaultMeasureUnitId',
			'defaultMeasureBaseUnitId',
			...(kind === 'unit' ? ['correctsId'] : [])
		)
	};
};

/**
 * The server's one rule for who changes a catalog row (spec §5.5): `writer` pushes only rows of its
 * own, while they are in review. A person's scope owns what they submitted, and a household's scope
 * owns what that household keeps to itself. A row about a food or unit that a household keeps stays
 * in that household too, or it would carry the name to other people.
 *
 * Returns why the row may not be written, or null when it may.
 */
export const refuseCatalogWrite = async (
	database: D1Database,
	kind: CatalogEntityKind,
	writer: CatalogOwner,
	row: CatalogRow
): Promise<string | null> => {
	if (
		row.status !== 'in_review' ||
		row.source !== 'community' ||
		!sameCatalogOwner(catalogOwner(row), writer)
	) {
		return CATALOG_ROW_NOT_EDITABLE;
	}
	const stored = await database
		.prepare(
			`SELECT status, submitted_by_user_id AS submittedByUserId, household_id AS householdId
			 FROM ${CATALOG_TABLES[kind]} WHERE id = ?`
		)
		.bind(row.id)
		.first<{ status: string; submittedByUserId: string | null; householdId: string | null }>();
	if (
		stored !== null &&
		(stored.status !== 'in_review' || !sameCatalogOwner(catalogOwner(stored), writer))
	) {
		return CATALOG_ROW_NOT_EDITABLE;
	}
	const { foodIds, unitIds } = describedRows(kind, row);
	const households = await readUsedRows(database, foodIds, unitIds);
	return households.every((id) => id === null || id === row.householdId)
		? null
		: CATALOG_ROW_NOT_EDITABLE;
};

/** Makes the device retry while an ingredient uses a food or unit D1 does not hold yet. */
export const requireCatalogRows = async (
	database: D1Database,
	ingredients: readonly { readonly foodId: string | null; readonly unitId: string | null }[]
): Promise<void> => {
	const used = (key: 'foodId' | 'unitId') =>
		new Set(ingredients.flatMap((ingredient) => ingredient[key] ?? []));
	await readUsedRows(database, used('foodId'), used('unitId'));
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

/**
 * Reads shared rows in review. A row a household keeps never matches, whatever `where` says: a
 * meal planned elsewhere can use one, and a row without a submitter equals another without one.
 */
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
						`SELECT * FROM ${CATALOG_TABLES[kind]} AS shared
						 WHERE status = 'in_review' AND household_id IS NULL AND (${where(kind)})`,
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
	  AND parent.status = 'in_review' AND parent.household_id IS NULL AND parent.id IN (${used})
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

/** Every shared catalog row in review that this household receives read-only. */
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
