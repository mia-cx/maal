/** Amounts that people type for a food at home, and the units they can pick. */
import { VOLUME_FAMILY, WEIGHT_FAMILY } from '$lib/domain/taxonomy/regional-units.js';
import type { MeasurePreferences } from '$lib/taxonomy/preferences.js';
import { createMeasureReader } from '$lib/taxonomy/reading.js';

/** What the catalog calls one of something. */
const PIECE_UNIT_ID = 'pieces';

/** Reads "1,5" and "½" the way `locale` writes them. Null for nothing, or no amount. */
export const amountReader = (locale: string): ((typed: string) => number | null) => {
	const reader = createMeasureReader([], locale);
	return (typed) => {
		const quantity = reader.amountFor(typed)?.quantity ?? 0;
		return quantity > 0 ? quantity : null;
	};
};

/** The units to note an amount in: the one it has, the food's own, and those the household uses. */
export const unitOptions = (
	foodId: string,
	currentUnitId: string | null,
	{ foods, regionalUnits, unitChoices, unitLabels }: MeasurePreferences
): { value: string; label: string }[] => {
	const food = foods[foodId];
	const ids = [
		currentUnitId,
		food?.preferredUnitId,
		food?.defaultUnitId,
		...[WEIGHT_FAMILY, VOLUME_FAMILY].flatMap((family) => [
			...(unitChoices[family]?.unitIds ?? []),
			...(regionalUnits[family] ?? [])
		]),
		PIECE_UNIT_ID
	];
	return [...new Set(ids)].flatMap((id) => {
		const label = unitLabels[id ?? ''];
		return id && label ? [{ value: id, label: label.other }] : [];
	});
};
