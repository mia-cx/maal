/** What unit and food rows share. It names no food, so units can load without the food names. */
import { CURRENT_SCHEMA_VERSION } from '$lib/domain/contracts/versions.js';

import type { CatalogSource } from '../schema.js';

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

/**
 * What the ID of every shipped name starts with. With a language it covers the regions too: `en`
 * also finds `en-GB`. So one ID range reads one language.
 */
export const seedAliasPrefix = (kind: 'unit' | 'food', locale?: string): string =>
	`${kind}_alias_seed_${locale === undefined ? '' : `${locale.toLowerCase().replaceAll('-', '_')}_`}`;

/** A name's ID comes from what it names and its place in the list, so it survives a correction. */
export const seedAliasId = (
	kind: 'unit' | 'food',
	locale: string,
	namedId: string,
	index: number
): string => `${seedAliasPrefix(kind, locale)}${namedId}_${index}`;
