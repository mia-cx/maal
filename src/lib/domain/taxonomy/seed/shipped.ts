/** What unit and food rows share. It names no food, so units can load without the food names. */
import { CURRENT_SCHEMA_VERSION } from '$lib/domain/contracts/versions.js';

import type { CatalogSource, FoodAlias, UnitAlias } from '../schema.js';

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

const SHIPPED_ALIAS_ID = /^(?:unit|food)_alias_seed_([a-z]+)_/;

/** The language in the ID of a shipped name. The ID of a name someone added has none. */
export const shippedAliasLanguage = (id: string): string | undefined =>
	SHIPPED_ALIAS_ID.exec(id)?.[1];

/**
 * The unit names that ship in one language, regions included. A device stores each language as one
 * record, because storing a row for every name took most of a second on a slow phone.
 */
export interface ShippedUnitNames {
	readonly language: string;
	readonly rows: readonly UnitAlias[];
}

/** Like `ShippedUnitNames`, but there are thousands of these, so they stay as the seed writes them. */
export interface ShippedFoodNames {
	readonly language: string;
	/** The names of each food, for the language and for each region with its own: `nl` and `nl-BE`. */
	readonly locales: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

/** The catalog rows of these names. With `ids`, only those of the foods that these IDs name. */
export const shippedFoodAliases = (
	locales: ShippedFoodNames['locales'],
	ids?: ReadonlySet<string>
): FoodAlias[] => {
	const wanted = ids && new Set([...ids].map((id) => id.slice(0, id.lastIndexOf('_'))));
	return Object.entries(locales).flatMap(([locale, foods]) => {
		const prefix = seedAliasPrefix('food', locale);
		return Object.entries(foods).flatMap(([foodId, names]) =>
			wanted && !wanted.has(prefix + foodId)
				? []
				: readNames(names).map((name, index) => ({
						...starter,
						id: seedAliasId('food', locale, foodId, index),
						foodId,
						...name,
						locale,
						sourceDomain: null,
						defaultForLocale: index === 0,
						defaultMeasureUnitId: null,
						defaultMeasureBaseUnitId: null
					}))
		);
	});
};
