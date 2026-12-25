/**
 * D1 reads and writes for the catalog of foods, units, aliases, and food weights (spec §5.5).
 *
 * A shared row in review syncs in its submitter's scope, and their households receive it read-only,
 * so an ingredient shows the same food to every member. A row that a household keeps to itself syncs
 * in that household's scope like its meals do, and this module never sends it anywhere else.
 */
import { Schema } from 'effect';
import { uuidv7 } from 'uuidv7';

import type { MealAggregate } from '$lib/domain/meals/schema.js';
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

/**
 * Reads the household that each food and unit a write uses belongs to, or null for a shared one.
 * Makes the device retry while D1 does not hold one yet: user and household scopes sync
 * independently, so a meal can arrive before the food it uses.
 */
const readUsedRows = async (
	database: D1Database,
	foodIds: ReadonlySet<string>,
	unitIds: ReadonlySet<string>
): Promise<(string | null)[]> => {
	const count = foodIds.size + unitIds.size;
	if (count === 0) return [];
	const held = await queryAll<{ household_id: string | null }>(
		database,
		`SELECT household_id FROM foods WHERE id IN (${JSON_IDS})
		 UNION ALL SELECT household_id FROM units WHERE id IN (${JSON_IDS})`,
		JSON.stringify([...foodIds]),
		JSON.stringify([...unitIds])
	);
	if (held.length !== count) {
		throw new ServerSyncUnavailable({
			code: 'catalog_row_pending',
			message: 'This uses a food or unit that has not been uploaded yet.'
		});
	}
	return held.map(({ household_id }) => household_id);
};

/**
 * SQL for the name that a household gave a food it keeps to itself, or null. Only for its members, and
 * with `formerMembers` also for someone who left after D1 got that name. Anyone else can meet the
 * food's ID in a recipe, and may not learn its name.
 *
 * `foodId` and `userId` are binds, or columns with the alias of the caller's table. The tables in here
 * have names of their own, because a caller's `a.food_id` would mean the wrong table in a subquery
 * that has an `a` too.
 */
export const keptFoodNameSql = (
	foodId: string,
	userId: string,
	{ formerMembers = false } = {}
): string =>
	`(SELECT kept_name.alias FROM food_aliases kept_name
	  JOIN foods kept_food ON kept_food.id = kept_name.food_id
	  JOIN household_memberships kept_by ON kept_by.household_id = kept_food.household_id
	  WHERE kept_name.food_id = ${foodId} AND kept_name.deleted_at IS NULL
	  AND kept_by.workos_user_id = ${userId} AND (kept_by.status = 'active'${
			formerMembers
				? ` OR kept_by.updated_at >= COALESCE((SELECT MAX(kept_change.winning_received_at)
			 FROM sync_entity_versions kept_change WHERE kept_change.audience_kind = 'household'
			 AND kept_change.audience_id = kept_food.household_id
			 AND kept_change.entity_kind = 'foodAlias'
			 AND kept_change.entity_id = kept_name.id), kept_name.updated_at)`
				: ''
		})
	  ORDER BY kept_name.default_for_locale DESC, kept_name.created_at, kept_name.id LIMIT 1)`;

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

interface MeasuredPart {
	readonly unitId: string | null;
	readonly baseUnitId: string | null;
}

/** The parts of a recipe or meal that can name a food or a unit. */
interface CatalogParts {
	readonly ingredients: readonly (MeasuredPart & { readonly foodId: string | null })[];
	readonly instructionEvents: readonly MeasuredPart[];
	readonly nutritionFacts: readonly MeasuredPart[];
}

/** `aggregate` with only the foods and units that `keeps` accepts. The words of the others stay. */
export const keepingCatalogRows = <A extends CatalogParts>(
	aggregate: A,
	keeps: {
		readonly food: (id: string) => boolean;
		readonly unit: (id: string, baseId?: string | null) => boolean;
	}
): A => {
	const isKept = ({ unitId, baseUnitId }: MeasuredPart) =>
		unitId === null || keeps.unit(unitId, baseUnitId);
	const withKeptUnit = <B extends MeasuredPart>(part: B): B =>
		isKept(part) ? part : { ...part, unitId: null, baseUnitId: null };
	return {
		...aggregate,
		ingredients: aggregate.ingredients.map((line) => ({
			...withKeptUnit(line),
			foodId: line.foodId !== null && keeps.food(line.foodId) ? line.foodId : null
		})),
		// An amount in a step can't lose its unit, so the step keeps only its text.
		instructionEvents: aggregate.instructionEvents.filter(isKept),
		nutritionFacts: aggregate.nutritionFacts.map(withKeptUnit)
	};
};

/**
 * `meals` without the foods and units D1 does not hold; their words stay. A recipe version is stored
 * as it came, so it can name one. For copies the Worker makes itself, which have to succeed: a
 * member's departure waits for them.
 */
export const withStoredCatalogRows = async (
	database: D1Database,
	meals: readonly MealAggregate[]
): Promise<MealAggregate[]> => {
	const foods = meals.flatMap(({ ingredients }) =>
		ingredients.flatMap(({ foodId }) => foodId ?? [])
	);
	const units = meals
		.flatMap((meal) => [...meal.ingredients, ...meal.instructionEvents, ...meal.nutritionFacts])
		.flatMap(({ unitId }: MeasuredPart) => unitId ?? []);
	const [storedFoods, storedUnits] = await Promise.all([
		queryAll<{ id: string }>(
			database,
			`SELECT id FROM foods WHERE id IN (${JSON_IDS})`,
			JSON.stringify([...new Set(foods)])
		).then((rows) => new Set(rows.map(({ id }) => id))),
		queryAll<{ id: string; base_unit_id: string }>(
			database,
			`SELECT id, base_unit_id FROM units WHERE id IN (${JSON_IDS})`,
			JSON.stringify([...new Set(units)])
		).then((rows) => new Map(rows.map((row) => [row.id, row.base_unit_id])))
	]);
	return meals.map((meal) =>
		keepingCatalogRows(meal, {
			food: (id) => storedFoods.has(id),
			unit: (id, baseId) => storedUnits.get(id) === baseId
		})
	);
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

export const activeMemberIds = async (
	database: D1Database,
	householdId: string
): Promise<string[]> =>
	(
		await queryAll<{ workos_user_id: string }>(
			database,
			`SELECT workos_user_id FROM household_memberships
			 WHERE household_id = ? AND status = 'active' ORDER BY workos_user_id`,
			householdId
		)
	).map(({ workos_user_id }) => workos_user_id);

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
	...binds: (string | null)[]
): Promise<NonNullable<ReturnType<typeof sharedEntity>>[]> =>
	(
		await Promise.all(
			CATALOG_ENTITY_KINDS.map(async (kind) =>
				(
					await queryAll(
						database,
						`SELECT * FROM ${CATALOG_TABLES[kind]} AS shared
						 WHERE status = 'in_review' AND household_id IS NULL AND (${where(kind)})`,
						...binds
					)
				).flatMap((row) => sharedEntity(kind, row) ?? [])
			)
		)
	).flat();

/** What the meals of household `?1` use, and the recipes and preferences of the reader, `?2`. */
const used = (column: 'food_id' | 'unit_id', key: 'foodId' | 'unitId'): string =>
	`SELECT i.${column} FROM meal_ingredients i JOIN meals m ON m.id = i.meal_id
	  WHERE m.household_id = ?1 AND i.${column} IS NOT NULL
	 UNION SELECT i.${column} FROM recipe_ingredients i JOIN recipes r ON r.id = i.recipe_id
	  WHERE r.owner_user_id = ?2 AND i.${column} IS NOT NULL
	 UNION SELECT field.atom FROM recipe_versions v, json_tree(v.recipe) field
	  WHERE v.owner_user_id = ?2 AND field.key = '${key}' AND field.atom IS NOT NULL`;
const USED_UNITS = `${used('unit_id', 'unitId')}
	 UNION SELECT preferred_unit_id FROM user_unit_display_overrides WHERE workos_user_id = ?2
	 UNION SELECT preferred_measure_unit_id FROM user_food_display_overrides
	  WHERE workos_user_id = ?2 AND preferred_measure_unit_id IS NOT NULL`;
const USED_FOODS = `${used('food_id', 'foodId')}
	 UNION SELECT food_id FROM user_food_preferences WHERE workos_user_id = ?2
	 UNION SELECT food_id FROM user_food_display_overrides WHERE workos_user_id = ?2`;

/** Rows about a food or unit in review that is in use, from the person who submitted it. */
const fromSubmitterOf = (table: 'units' | 'foods', reference: string, used: string): string =>
	`EXISTS (SELECT 1 FROM ${table} parent WHERE parent.id = shared.${reference}
	  AND parent.status = 'in_review' AND parent.household_id IS NULL AND parent.id IN (${used})
	  AND parent.submitted_by_user_id IS shared.submitted_by_user_id)`;

const preferredAs = (kind: 'food' | 'unit'): string => {
	const column = `preferred_${kind}_alias_id`;
	return `id IN (SELECT ${column} FROM household_${kind}_display_overrides
	  WHERE household_id = ?1 AND ${column} IS NOT NULL AND deleted_at IS NULL
	 UNION SELECT ${column} FROM user_${kind}_display_overrides
	  WHERE workos_user_id = ?2 AND ${column} IS NOT NULL AND deleted_at IS NULL)`;
};

/**
 * What the household and the reader keep after a submitter leaves: the foods and units they use, with
 * their submitter's names and weights, and the names they prefer. Other people's names for the same
 * food or unit stay private to their own households.
 */
const stillInUse: Record<CatalogEntityKind, string> = {
	unit: `id IN (${USED_UNITS})`,
	unitAlias: `${fromSubmitterOf('units', 'unit_id', USED_UNITS)} OR ${preferredAs('unit')}`,
	food: `id IN (${USED_FOODS})`,
	foodAlias: `${fromSubmitterOf('foods', 'food_id', USED_FOODS)} OR ${preferredAs('food')}`,
	foodWeight: fromSubmitterOf('foods', 'food_id', USED_FOODS)
};

/**
 * Every shared catalog row in review that this household receives read-only. `readerUserId` adds what
 * that member's own recipes and preferences use, for them alone.
 */
export const readHouseholdCatalog = (
	database: D1Database,
	householdId: string,
	readerUserId: string | null = null
) =>
	readCatalog(
		database,
		(kind) => `submitted_by_user_id IN (SELECT workos_user_id FROM household_memberships
			WHERE household_id = ?1 AND status = 'active') OR ${stillInUse[kind]}`,
		householdId,
		readerUserId
	);

/** Whether any row of `table` that passes `condition` names this submission in `column`. */
const namedIn = (table: string, column: string, condition = '1 = 1'): string =>
	`EXISTS (SELECT 1 FROM ${table} n WHERE n.${column} = shared.id AND ${condition})`;

/** A household the purge has claimed keeps nothing. */
const remainingHousehold = (alias: string): string =>
	`${alias}.household_id NOT IN (
	  SELECT household_id FROM household_deletion_requests WHERE state = 'requested')`;
const REMAINING_HOUSEHOLD = remainingHousehold('n');
const REMAINING_MEAL = `EXISTS (SELECT 1 FROM meals m
	WHERE m.id = n.meal_id AND ${remainingHousehold('m')})`;
const SOMEONE_ELSE = 'n.submitted_by_user_id IS NOT ?1';

/** The submitter's own food or unit in review that this row describes is still there. */
const describesKept = (table: 'units' | 'foods', reference: string): string =>
	`EXISTS (SELECT 1 FROM ${table} parent WHERE parent.id = shared.${reference}
	  AND parent.status = 'in_review' AND parent.submitted_by_user_id = ?1)`;

/**
 * Whether any recipe version names this submission. A meal can show an earlier version, and an edit
 * then copies that version's ingredients. The versions are read once per statement, not once per row.
 */
const namedInVersions = (key: 'foodId' | 'unitId'): string =>
	`shared.id IN (SELECT field.atom FROM recipe_versions v, json_tree(v.recipe) field
	  WHERE field.key = '${key}' AND field.atom IS NOT NULL)`;

/** What still uses a submission once the submitter's own recipes and preferences are gone. */
const stillUsed: Record<CatalogEntityKind, readonly string[]> = {
	food: [
		namedInVersions('foodId'),
		namedIn('meal_ingredients', 'food_id', REMAINING_MEAL),
		namedIn('recipe_ingredients', 'food_id'),
		namedIn('user_food_preferences', 'food_id'),
		namedIn('user_food_display_overrides', 'food_id'),
		namedIn('household_food_display_overrides', 'food_id', REMAINING_HOUSEHOLD),
		namedIn('food_aliases', 'food_id', SOMEONE_ELSE),
		namedIn('food_weights', 'food_id', SOMEONE_ELSE)
	],
	foodAlias: [
		describesKept('foods', 'food_id'),
		namedIn('user_food_display_overrides', 'preferred_food_alias_id'),
		namedIn('household_food_display_overrides', 'preferred_food_alias_id', REMAINING_HOUSEHOLD)
	],
	foodWeight: [describesKept('foods', 'food_id')],
	// Any use keeps a unit, because an instruction's amount can't lose its unit in D1.
	unit: [
		namedInVersions('unitId'),
		...['meal', 'recipe'].flatMap((owner) =>
			['ingredients', 'instruction_events', 'nutrition_facts'].map((part) =>
				namedIn(`${owner}_${part}`, 'unit_id')
			)
		),
		namedIn('units', 'base_unit_id', 'n.id <> shared.id'),
		namedIn('foods', 'default_measure_unit_id'),
		namedIn('food_aliases', 'default_measure_unit_id'),
		namedIn('food_weights', 'unit_id'),
		namedIn('unit_aliases', 'unit_id', SOMEONE_ELSE),
		namedIn('user_food_display_overrides', 'preferred_measure_unit_id'),
		namedIn('household_food_display_overrides', 'preferred_measure_unit_id'),
		namedIn('user_unit_display_overrides', 'preferred_unit_id'),
		namedIn('household_unit_display_overrides', 'preferred_unit_id')
	],
	unitAlias: [
		describesKept('units', 'unit_id'),
		namedIn('user_unit_display_overrides', 'preferred_unit_alias_id'),
		namedIn('household_unit_display_overrides', 'preferred_unit_alias_id', REMAINING_HOUSEHOLD)
	]
};

/**
 * Statements that delete what someone has in review, except what another person or a remaining
 * household still uses (spec §5.5). Put them in the batch that deletes the `users` row, which clears
 * the submitter from every row that stays. A unit goes only after the units based on it, so units
 * run twice.
 */
export const forgetSubmitterStatements = (
	database: D1Database,
	workosUserId: string
): D1PreparedStatement[] =>
	(['food', 'foodAlias', 'foodWeight', 'unit', 'unit', 'unitAlias'] as const).map((kind) =>
		database
			.prepare(
				`DELETE FROM ${CATALOG_TABLES[kind]} AS shared
				 WHERE submitted_by_user_id = ?1 AND status = 'in_review'
				 AND NOT ${namedIn(CATALOG_TABLES[kind], 'corrects_id', SOMEONE_ELSE)}
				 AND NOT (${stillUsed[kind].join(' OR ')})`
			)
			.bind(workosUserId)
	);

/**
 * Statements that share what someone already has in review with the households they are joining.
 * Put them after the statements that store these memberships, in the same batch. They share nothing
 * with a household unless exactly this membership of it is active by then.
 */
export const newMemberCatalogStatements = async (
	database: D1Database,
	workosUserId: string,
	joining: readonly { readonly membershipId: string; readonly householdId: string }[],
	now: string
): Promise<D1PreparedStatement[]> => {
	if (joining.length === 0) return [];
	const entities = await readCatalog(database, () => 'submitted_by_user_id = ?1', workosUserId);
	return joining.flatMap(({ membershipId, householdId }) =>
		sharedChangeStatements(database, {
			onlyIf: {
				sql: `(SELECT COUNT(*) FROM household_memberships WHERE membership_id = ?
					AND household_id = ? AND workos_user_id = ? AND status = 'active')`,
				binds: [membershipId, householdId, workosUserId],
				value: 1
			},
			entities,
			householdIds: [householdId],
			actorUserId: workosUserId,
			deviceId: uuidv7(),
			occurredAt: now,
			receivedAt: now
		})
	);
};
