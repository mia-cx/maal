const formats = new Map<string, Intl.DateTimeFormat>();

/**
 * The same formatter for the same language and options. Making one costs far more than using it, and
 * a schedule holds hundreds of days and meals.
 */
export const dateFormat = (
	locale: string,
	options: Intl.DateTimeFormatOptions
): Intl.DateTimeFormat => {
	const key = locale + JSON.stringify(options);
	const known = formats.get(key) ?? new Intl.DateTimeFormat(locale, options);
	formats.set(key, known);
	return known;
};
