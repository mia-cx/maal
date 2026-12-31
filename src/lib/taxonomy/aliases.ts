export const normalizedAlias = (value: string): string =>
	value
		.trim()
		.toLowerCase()
		.replace(/[°º]\s*/gu, '')
		.replace(/\s+/gu, ' ')
		.replace(/[.,]+$/g, '');

/** The language of a locale. Norwegian pages say `nb` where the catalog may say `no`. */
export const languageOf = (locale: string): string => {
	const language = locale.split('-')[0]!.toLowerCase();
	return language === 'nb' ? 'no' : language;
};

/** Locales to look for a name in, best first: `nl-BE`, `nl`, `nl-NL`, then `en-US`. `nb` adds `no`. */
export const localeFallbacks = (locale: string): string[] => {
	try {
		const parsed = new Intl.Locale(locale);
		const { region } = new Intl.Locale(parsed.language).maximize();
		return [
			...new Set([
				parsed.toString(),
				parsed.language,
				languageOf(parsed.language),
				`${parsed.language}-${region}`,
				'en-US'
			])
		];
	} catch {
		return ['en-US'];
	}
};

export const localeRank = (locale: string): Map<string, number> =>
	new Map(localeFallbacks(locale).map((value, index) => [value, index]));

export const byScopeAndLocale =
	<T extends { locale: string; scopeRank: number }>(ranks: Map<string, number>) =>
	(left: T, right: T): number =>
		left.scopeRank - right.scopeRank ||
		(ranks.get(left.locale) ?? 100) - (ranks.get(right.locale) ?? 100);

/** The first row of each key: the lowest scope, then the closest locale. */
export const bestByKey = <T extends { locale: string; scopeRank: number }, K>(
	rows: readonly T[],
	key: (row: T) => K,
	ranks: Map<string, number>
): Map<K, T> => {
	const result = new Map<K, T>();
	for (const row of [...rows].sort(byScopeAndLocale(ranks))) {
		const rowKey = key(row);
		if (!result.has(rowKey)) result.set(rowKey, row);
	}
	return result;
};

/** A catalog name and what it names: a unit or a food. */
export interface NameRow {
	readonly id: string;
	readonly alias: string;
	readonly pluralAlias: string | null;
	readonly locale: string;
	readonly status: 'in_review' | 'in_production';
}

/**
 * Looks names up the way `language` uses them: its own names first, then English ones. With no
 * known language, any language's name counts. A name that means two things in one language is
 * missing, so nothing is guessed. A name in production wins over the same name in review.
 */
export const indexNames = (
	rows: readonly NameRow[],
	language: string | null
): ReadonlyMap<string, string> => {
	const own = language === null ? null : languageOf(language);
	const tiers: ((row: NameRow) => boolean)[] = [
		...(language === null ? [] : localeFallbacks(language))
			.filter((locale) => languageOf(locale) === own)
			.map((locale) => (row: NameRow) => row.locale === locale),
		...(own === null ? [] : [(row: NameRow) => languageOf(row.locale) === own]),
		(row: NameRow) => row.locale === 'en-US',
		(row: NameRow) => languageOf(row.locale) === 'en',
		...(own === null ? [() => true] : [])
	].flatMap((inTier) => [
		(row: NameRow) => row.status === 'in_production' && inTier(row),
		(row: NameRow) => row.status === 'in_review' && inTier(row)
	]);

	const index = new Map<string, string | null>();
	for (const inTier of tiers) {
		const found = new Map<string, string | null>();
		for (const row of rows.filter(inTier)) {
			for (const name of [row.alias, row.pluralAlias ?? row.alias].map(normalizedAlias)) {
				const known = found.get(name);
				found.set(name, known === undefined || known === row.id ? row.id : null);
			}
		}
		for (const [name, id] of found) if (!index.has(name)) index.set(name, id);
	}
	return new Map([...index].filter((entry): entry is [string, string] => entry[1] !== null));
};
