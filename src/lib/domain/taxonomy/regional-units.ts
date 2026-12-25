/** The base units of the families that amounts convert between. Food weights are in grams. */
export const WEIGHT_FAMILY = 'grams';
export const VOLUME_FAMILY = 'milliliters';
export const TEMPERATURE_FAMILY = 'celsius';
export const DURATION_FAMILY = 'minutes';

/** The unit of an ingredient that is simply counted: "2 onions". */
export const COUNT_UNIT_ID = 'each';
export const COUNT_FAMILIES: readonly string[] = [COUNT_UNIT_ID, 'pieces'];

type RegionalUnits = Readonly<Record<string, readonly string[]>>;

export const METRIC_UNITS: RegionalUnits = {
	[WEIGHT_FAMILY]: ['grams', 'kilograms'],
	[VOLUME_FAMILY]: ['milliliters', 'liters', 'tablespoons', 'teaspoons'],
	[TEMPERATURE_FAMILY]: ['celsius']
};
const metricWithDeciliters: RegionalUnits = {
	...METRIC_UNITS,
	[VOLUME_FAMILY]: ['milliliters', 'deciliters', 'liters', 'tablespoons', 'teaspoons']
};
const metricWithCups: RegionalUnits = {
	...METRIC_UNITS,
	[VOLUME_FAMILY]: ['cups', 'milliliters', 'liters', 'tablespoons', 'teaspoons']
};
export const CUSTOMARY_UNITS: RegionalUnits = {
	[WEIGHT_FAMILY]: ['ounces', 'pounds'],
	[VOLUME_FAMILY]: ['cups', 'tablespoons', 'teaspoons'],
	[TEMPERATURE_FAMILY]: ['fahrenheit']
};

const byRegion: Readonly<Record<string, RegionalUnits>> = {
	US: CUSTOMARY_UNITS,
	CA: metricWithCups,
	AU: metricWithCups,
	NZ: metricWithCups,
	DK: metricWithDeciliters,
	FI: metricWithDeciliters,
	IS: metricWithDeciliters,
	NO: metricWithDeciliters,
	SE: metricWithDeciliters
};

/** The units people cook with where `locale` is used, per family, the main one first. */
export const regionalUnitsFor = (locale: string): RegionalUnits => {
	try {
		return byRegion[new Intl.Locale(locale).maximize().region ?? ''] ?? METRIC_UNITS;
	} catch {
		return METRIC_UNITS;
	}
};
