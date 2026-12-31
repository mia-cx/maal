/**
 * Finds foods by name for an agent, with the rules of the app's own food picker: `usableRows` decides
 * which foods and names someone may pick, and `fit` how well a name fits. The picker knows only the
 * household's language. This search knows every language, because people talk to an agent in any.
 */
import type { Membership } from '$lib/domain/household/contracts.js';
import type { FoodAlias } from '$lib/domain/taxonomy/schema.js';
import { usableRows } from '$lib/domain/taxonomy/usable.js';
import { SHIPPED_CATALOG } from '$lib/recipes/source-normalization.js';
import { JSON_IDS, queryAll } from '$lib/server/sync/d1-snapshot.js';
import { bestByKey, localeRank } from '$lib/taxonomy/aliases.js';
import { fit, searchable } from '$lib/taxonomy/search.js';

export interface FoodSearch {
	readonly query: string;
	readonly ownerUserId: string;
	/** The households the reader may see. What any other household keeps or has in review stays out. */
	readonly householdIds: readonly string[];
	/** The household whose language and preferred names the answer uses. */
	readonly shownInHouseholdId: string;
}

export interface FoundFood {
	readonly foodId: string;
	/** The name this person sees in the app. */
	readonly name: string;
	/** The name that fits the search best, and its language. */
	readonly matchedName: string;
	readonly matchedLocale: string;
}

type AddedFields = Pick<
	FoodAlias,
	'id' | 'status' | 'correctsId' | 'deletedAt' | 'submittedByUserId' | 'householdId'
>;
type FoodName = Pick<FoodAlias, 'id' | 'foodId' | 'alias' | 'pluralAlias' | 'locale'> & {
	readonly defaultForLocale: boolean | number;
};
type SearchedName = FoodName & {
	readonly forms: readonly { readonly name: string; readonly searched: string }[];
};

const searchedName = (name: FoodName): SearchedName => ({
	...name,
	forms: [name.alias, ...(name.pluralAlias === null ? [] : [name.pluralAlias])].map((form) => ({
		name: form,
		searched: searchable(form)
	}))
});

let shipped: readonly SearchedName[] | undefined;
/** The names that ship with the app. Kept, because there are thousands to prepare. */
const shippedNames = (): readonly SearchedName[] =>
	(shipped ??= SHIPPED_CATALOG.foodAliases
		.filter(({ sourceDomain }) => sourceDomain === null)
		.map(searchedName));

const ADDED_FIELDS = `id, status, corrects_id AS correctsId, deleted_at AS deletedAt,
	submitted_by_user_id AS submittedByUserId, household_id AS householdId`;
/** Rows from households `?1`, their members, and the reader `?2`. `usableRows` has the last word. */
const ADDED_BY_READER = `status = 'in_review' AND (household_id IN (SELECT value FROM json_each(?1))
	OR submitted_by_user_id = ?2
	OR submitted_by_user_id IN (SELECT workos_user_id FROM household_memberships
	 WHERE status = 'active' AND household_id IN (SELECT value FROM json_each(?1))))`;

/** The names a person (`scopeRank` 0) and a household (1) chose for foods. */
const PREFERRED_NAMES = `SELECT preferred_food_alias_id AS aliasId, locale, 0 AS scopeRank
	 FROM user_food_display_overrides
	 WHERE workos_user_id = ?1 AND deleted_at IS NULL AND preferred_food_alias_id IS NOT NULL
	UNION ALL SELECT preferred_food_alias_id, locale, 1 FROM household_food_display_overrides
	 WHERE household_id = ?2 AND deleted_at IS NULL AND preferred_food_alias_id IS NOT NULL`;

/** Every food that someone may pick and that has a name like `query`, the best fit first. */
export const searchFoods = async (
	database: D1Database,
	{ query, ownerUserId, householdIds, shownInHouseholdId }: FoodSearch
): Promise<FoundFood[]> => {
	const typed = searchable(query);
	if (typed === '') return [];
	const readable = JSON.stringify(householdIds);
	const [memberships, addedFoods, addedNames, preferred, [household]] = await Promise.all([
		queryAll<Pick<Membership, 'householdId' | 'workosUserId' | 'status'>>(
			database,
			`SELECT household_id AS householdId, workos_user_id AS workosUserId, status
			 FROM household_memberships WHERE status = 'active' AND household_id IN (${JSON_IDS})`,
			readable
		),
		queryAll<AddedFields & { mergedIntoId: string | null }>(
			database,
			`SELECT ${ADDED_FIELDS}, merged_into_id AS mergedIntoId FROM foods WHERE ${ADDED_BY_READER}`,
			readable,
			ownerUserId
		),
		queryAll<AddedFields & FoodName>(
			database,
			`SELECT ${ADDED_FIELDS}, food_id AS foodId, alias, plural_alias AS pluralAlias, locale,
			  default_for_locale AS defaultForLocale
			 FROM food_aliases WHERE source_domain IS NULL AND ${ADDED_BY_READER}`,
			readable,
			ownerUserId
		),
		queryAll<{ aliasId: string; locale: string; scopeRank: number }>(
			database,
			PREFERRED_NAMES,
			ownerUserId,
			shownInHouseholdId
		),
		queryAll<{ locale: string }>(
			database,
			'SELECT locale FROM households WHERE household_id = ?',
			shownInHouseholdId
		)
	]);

	const usable = usableRows(ownerUserId, memberships);
	const foodIds = new Set(
		[...SHIPPED_CATALOG.foods, ...usable(addedFoods)]
			.filter(({ mergedIntoId }) => mergedIntoId === null)
			.map(({ id }) => id)
	);
	const names = Map.groupBy(
		[...shippedNames(), ...usable(addedNames).map(searchedName)].filter(({ foodId }) =>
			foodIds.has(foodId)
		),
		({ foodId }) => foodId
	);
	const ranks = localeRank(household?.locale ?? 'en-US');
	const chosen = preferred.filter(({ locale }) => ranks.has(locale));

	/** The chosen name, then the default one in the closest language, then any, as the picker does. */
	const labelOf = (ofFood: readonly SearchedName[]): string => {
		const byId = new Map(ofFood.map((name) => [name.id, name.alias]));
		const choices = chosen.flatMap((choice) => {
			const alias = byId.get(choice.aliasId);
			return alias === undefined ? [] : [{ ...choice, alias }];
		});
		const own = ofFood.map(({ alias, locale, defaultForLocale }) => ({
			alias,
			locale,
			// After both kinds of choice, and names in languages nobody here reads go last.
			scopeRank: (ranks.has(locale) ? 2 : 4) + (defaultForLocale ? 0 : 1)
		}));
		return bestByKey([...choices, ...own], () => 'label', ranks).get('label')!.alias;
	};

	return [...names]
		.flatMap(([foodId, ofFood]) => {
			const fits = ofFood
				.flatMap(({ forms, locale }) =>
					forms.map(({ name, searched }) => ({ name, locale, score: fit(searched, typed) }))
				)
				.filter(({ score }) => score > 0);
			if (fits.length === 0) return [];
			const best = fits.toSorted(
				(left, right) =>
					right.score - left.score ||
					(ranks.get(left.locale) ?? ranks.size) - (ranks.get(right.locale) ?? ranks.size)
			)[0]!;
			const name = labelOf(ofFood);
			return [
				{
					food: { foodId, name, matchedName: best.name, matchedLocale: best.locale },
					// The name people see goes before the same word as another name for something.
					score: Math.max(best.score, fit(searchable(name), typed) + 0.5)
				}
			];
		})
		.toSorted(
			(left, right) => right.score - left.score || left.food.name.localeCompare(right.food.name)
		)
		.map(({ food }) => food);
};
