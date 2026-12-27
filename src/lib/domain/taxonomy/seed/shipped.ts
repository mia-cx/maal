/** What unit and food rows share. It names no food, so units can load without the food names. */
import { CURRENT_SCHEMA_VERSION } from '$lib/domain/contracts/versions.js';

import type { CatalogSource, FoodAlias } from '../schema.js';

/** The catalog fields of a row that ships with the app. */
export const shippedAt = <T extends `${string}Z`, S extends CatalogSource>(
	seededAt: T,
	source: S
) =>
	({
		status: 'in_production',
		source,
		submittedByUserId: null,
		householdId: null,
		correctsId: null,
		schemaVersion: CURRENT_SCHEMA_VERSION,
		revision: 1,
		createdAt: seededAt,
		updatedAt: seededAt,
		deletedAt: null,
		conflictClocks: {}
	}) as const;

/** Rows that came with the starter foods. */
export const starter = /* @__PURE__ */ shippedAt('2026-12-25T00:00:00.000Z', 'ai');

/** Reads `'Zehe/Zehen | Knoblauchzehe'`. Either apostrophe may be typed; rows always hold `'`. */
export const readNames = (names: string) =>
	names
		.replaceAll('’', "'")
		.split('|')
		.map((name) => {
			const [alias = '', pluralAlias = null] = name.split('/').map((form) => form.trim());
			return { alias, pluralAlias };
		});

/** What the ID of every shipped name starts with, in every language or in one locale. */
export const seedAliasPrefix = (kind: 'unit' | 'food', locale?: string): string =>
	`${kind}_alias_seed_${locale === undefined ? '' : `${locale.toLowerCase().replaceAll('-', '_')}_`}`;

/**
 * A name's ID comes from what it names and its place in the list, so it survives a correction.
 * People's preferences hold these IDs, so add new names at the end, and never remove or move one.
 */
export const seedAliasId = (
	kind: 'unit' | 'food',
	locale: string,
	namedId: string,
	index: number
): string => `${seedAliasPrefix(kind, locale)}${namedId}_${index}`;

/**
 * The food names that ship in one language, as the seed writes them. A device stores these instead of
 * thousands of rows, and turns them into rows when it reads them.
 */
export interface ShippedFoodNames {
	readonly language: string;
	/** The names of each food, for the language and for each region with its own: `nl` and `nl-BE`. */
	readonly locales: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

const foodAliasRow = (
	locale: string,
	foodId: string,
	index: number,
	name: ReturnType<typeof readNames>[number]
): FoodAlias => ({
	...starter,
	id: seedAliasId('food', locale, foodId, index),
	foodId,
	...name,
	locale,
	sourceDomain: null,
	defaultForLocale: index === 0,
	defaultMeasureUnitId: null,
	defaultMeasureBaseUnitId: null
});

/** The catalog rows of these names, or only those of one food. */
export const shippedFoodAliases = (
	locales: ShippedFoodNames['locales'],
	onlyFoodId?: string
): FoodAlias[] =>
	Object.entries(locales).flatMap(([locale, foods]) =>
		Object.entries(foods).flatMap(([foodId, names]) =>
			onlyFoodId === undefined || onlyFoodId === foodId
				? readNames(names).map((name, index) => foodAliasRow(locale, foodId, index, name))
				: []
		)
	);

/** Whether an ID has the shape of a shipped food name, which people's own names never have. */
export const isShippedFoodAliasId = (id: string): boolean => id.startsWith(seedAliasPrefix('food'));

/** The language in the ID of a shipped food name. */
export const languageOfFoodAliasId = (id: string): string =>
	id.slice(seedAliasPrefix('food').length).split('_')[0]!;

/** The shipped name with this ID, without making a row of every other name. */
export const findShippedFoodAlias = (
	locales: ShippedFoodNames['locales'],
	id: string
): FoodAlias | undefined => {
	for (const [locale, foods] of Object.entries(locales)) {
		const prefix = seedAliasPrefix('food', locale);
		if (!id.startsWith(prefix)) continue;
		const end = id.lastIndexOf('_');
		const foodId = id.slice(prefix.length, end);
		const index = Number(id.slice(end + 1));
		// `en` also starts the IDs of `en-US`, where it finds no food called `us_garlic`.
		const name = Object.hasOwn(foods, foodId) ? readNames(foods[foodId]!)[index] : undefined;
		if (name) return foodAliasRow(locale, foodId, index, name);
	}
	return undefined;
};
