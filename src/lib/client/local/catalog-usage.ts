import type { Membership } from '$lib/domain/household/contracts.js';
import type { StoredMeal } from '$lib/domain/meals/schema.js';
import type { StoredRecipe } from '$lib/domain/recipes/schema.js';
import { catalogOwner, sameCatalogOwner, type CatalogRow } from '$lib/domain/taxonomy/schema.js';

const CATALOG_REFERENCE = /(?:food|unit|alias)Id$|^(?:correctsId|mergedIntoId)$/i;

/** Adds the IDs of every catalog row that `value` refers to, at any depth. */
export const collectCatalogIds = (value: unknown, ids: Set<string>): void => {
	if (Array.isArray(value)) {
		for (const item of value) collectCatalogIds(item, ids);
		return;
	}
	if (typeof value !== 'object' || value === null) return;
	for (const [key, field] of Object.entries(value)) {
		if (typeof field === 'string' && CATALOG_REFERENCE.test(key)) ids.add(field);
		else collectCatalogIds(field, ids);
	}
};

type MembershipFacts = Pick<Membership, 'householdId' | 'workosUserId' | 'status'>;
type OwnedRow = Parameters<typeof catalogOwner>[0];

/**
 * The device's one rule for who can pick a row that is in review (spec §5.5). A person can pick
 * what they and the people they are in a household with now submitted, and what those households
 * keep to themselves. A detached member keeps an old copy of the household, but shares nothing new
 * with it. Pass the memberships of one household to leave out what the person's other households keep.
 */
export const catalogViewer = (
	viewerId: string,
	memberships: readonly MembershipFacts[]
): ((row: OwnedRow) => boolean) => {
	const active = memberships.filter(({ status }) => status === 'active');
	const households = new Set(
		active
			.filter(({ workosUserId }) => workosUserId === viewerId)
			.map(({ householdId }) => householdId)
	);
	const submitters = new Set([
		viewerId,
		...active
			.filter(({ householdId }) => households.has(householdId))
			.map(({ workosUserId }) => workosUserId)
	]);
	return (row) => {
		const owner = catalogOwner(row);
		if (owner === null) return false;
		return (owner.scopeKind === 'household' ? households : submitters).has(owner.scopeId);
	};
};

/**
 * Whether a row may show at all while someone looks at this household. Another household's own row
 * never does, even when a recipe here uses it: the line then shows the recipe's own words.
 */
export const showsInHousehold =
	(householdId: string) =>
	(row: OwnedRow): boolean =>
		typeof row.householdId !== 'string' || row.householdId === householdId;

/** The food or unit that an alias or weight describes. */
const describedId = (row: CatalogRow): string | null =>
	'foodId' in row ? row.foodId : 'unitId' in row ? row.unitId : null;

/**
 * IDs of the catalog rows `records` need: those they refer to, what those refer to in turn, and the
 * names and weights that a food's or unit's own submitter or household gave it. A correction is only
 * a proposal, so a food does not need the corrections about it.
 */
export const catalogIdsInUse = (
	records: readonly unknown[],
	catalog: readonly CatalogRow[]
): Set<string> => {
	const used = new Set<string>();
	collectCatalogIds(records, used);
	const inReview = catalog.filter(({ status }) => status === 'in_review');
	const owners = new Map(inReview.map((row) => [row.id, catalogOwner(row)]));
	let before: number;
	do {
		before = used.size;
		for (const row of inReview) {
			const described = describedId(row);
			if (
				described !== null &&
				row.correctsId === null &&
				used.has(described) &&
				owners.has(described) &&
				sameCatalogOwner(owners.get(described)!, catalogOwner(row))
			) {
				used.add(row.id);
			}
			if (used.has(row.id)) collectCatalogIds(row, used);
		}
	} while (used.size > before);
	return used;
};

type IsKnown = (id: string) => boolean;

/** Clears two fields that name a unit and its base when either is unknown. */
export const clearUnknownPair = <A extends object>(
	row: A,
	first: keyof A,
	second: keyof A,
	isKnown: IsKnown
): A =>
	[row[first], row[second]].every((id) => id === null || isKnown(id as string))
		? row
		: { ...row, [first]: null, [second]: null };

/**
 * Clears the links of a recipe or meal to foods and units that are not known, so its lines fall back
 * to the recipe's own words. Returns the same record when every link is known.
 */
export const unlinkUnknownRows = <A extends StoredRecipe | StoredMeal>(
	record: A,
	isKnown: IsKnown
): A => {
	if (!('ingredients' in record)) return record;
	const has = (id: string | null) => id === null || isKnown(id);
	const ingredients = record.ingredients.map((ingredient) => {
		const next = clearUnknownPair(ingredient, 'unitId', 'baseUnitId', isKnown);
		return has(next.foodId) ? next : { ...next, foodId: null };
	});
	const instructionEvents = record.instructionEvents.filter(
		(event) => has(event.unitId) && has(event.baseUnitId)
	);
	const nutritionFacts = record.nutritionFacts.map((fact) => {
		const next = clearUnknownPair(fact, 'unitId', 'baseUnitId', isKnown);
		return next === fact ? fact : { ...next, amount: null, baseAmount: null };
	});
	return ingredients.some((item, index) => item !== record.ingredients[index]) ||
		instructionEvents.length !== record.instructionEvents.length ||
		nutritionFacts.some((item, index) => item !== record.nutritionFacts[index])
		? { ...record, ingredients, instructionEvents, nutritionFacts }
		: record;
};

/** A food's display preference without unknown names and units, or null when its food is unknown. */
export const knownFoodDisplay = <
	A extends {
		readonly foodId: string;
		readonly preferredFoodAliasId: string | null;
		readonly preferredMeasureUnitId: string | null;
		readonly preferredMeasureBaseUnitId: string | null;
	}
>(
	row: A,
	isKnown: IsKnown
): A | null => {
	if (!isKnown(row.foodId)) return null;
	const next = clearUnknownPair(
		row,
		'preferredMeasureUnitId',
		'preferredMeasureBaseUnitId',
		isKnown
	);
	return next.preferredFoodAliasId === null || isKnown(next.preferredFoodAliasId)
		? next
		: { ...next, preferredFoodAliasId: null };
};

/**
 * A grocery record without links to a food or unit that is not known. A mark or item keeps its own
 * words. A food at home has none, so it is null without its food.
 */
export const knownGroceries = <
	A extends {
		readonly foodId: string | null;
		readonly unitId: string | null;
		readonly quantity: number | null;
		readonly label?: string;
	}
>(
	row: A,
	isKnown: IsKnown
): A | null => {
	const has = (id: string | null) => id === null || isKnown(id);
	if (has(row.foodId) && has(row.unitId)) return row;
	if (!has(row.foodId) && row.label === undefined) return null;
	return {
		...row,
		foodId: has(row.foodId) ? row.foodId : null,
		// An amount says nothing without its unit.
		...(has(row.unitId)
			? {}
			: { unitId: null, quantity: null, ...('countedAt' in row ? { countedAt: null } : {}) })
	};
};

/** A unit's display preference without an unknown name, or null when its unit is unknown. */
export const knownUnitDisplay = <
	A extends {
		readonly baseUnitId: string;
		readonly preferredUnitId: string;
		readonly preferredUnitAliasId: string | null;
	}
>(
	row: A,
	isKnown: IsKnown
): A | null => {
	if (!isKnown(row.baseUnitId) || !isKnown(row.preferredUnitId)) return null;
	return row.preferredUnitAliasId === null || isKnown(row.preferredUnitAliasId)
		? row
		: { ...row, preferredUnitAliasId: null };
};
