import type { GroceryRow, GroceryStatus } from '$lib/domain/groceries/list.js';

/** The parts of the page. A question stands in the list, where its food would be. */
export const groceryPlaces = ['list', 'bought', 'home', 'removed'] as const;
export type GroceryPlace = (typeof groceryPlaces)[number];
/** The keys of the rows in each part, in the order they are shown. */
export type GroceryPlaces = Readonly<Record<GroceryPlace, readonly string[]>>;

export const noPlaces: GroceryPlaces = { list: [], bought: [], home: [], removed: [] };

const placeOf = (status: GroceryStatus): GroceryPlace => (status === 'question' ? 'list' : status);

/**
 * Keeps every row where it is for as long as someone looks at the list, so nothing jumps away from
 * under a thumb: a ticked row stays among the others, and what a housemate adds goes to the end. Only
 * a food that has to be bought after all comes to the list from another part. The parts are sorted
 * again the next time the list opens, or for other days. `rows` come in the order of a new list.
 */
export const keepPlaces = (
	places: GroceryPlaces,
	rows: readonly Pick<GroceryRow, 'key' | 'status'>[]
): GroceryPlaces => {
	const known = new Set(groceryPlaces.flatMap((place) => places[place]));
	const inList = new Set(places.list);
	const added = rows.filter(({ key, status }) =>
		placeOf(status) === 'list' ? !inList.has(key) : !known.has(key)
	);
	if (added.length === 0) return places;
	const newIn = Map.groupBy(added, ({ status }) => placeOf(status));
	const next = (place: GroceryPlace) => [
		...places[place],
		...(newIn.get(place) ?? []).map(({ key }) => key)
	];
	return {
		list: next('list'),
		bought: next('bought'),
		home: next('home'),
		removed: next('removed')
	};
};
