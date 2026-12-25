/**
 * A recipe's `imageUrl` holds one of three pictures: a link, an uploaded photo's address, or a
 * drawing someone picked from Maal's library, stored as `maal-icon:<id>`. Every card, preview and
 * demo turns the stored value into a picture through `recipeImageSrc`.
 */
const drawingScheme = 'maal-icon:';

/** The library. Saved recipes hold these ids and `static/dishes/<id>.svg` draws them, so ids stay. */
const drawingNames = {
	pasta: 'Pasta',
	noodles: 'Noodles',
	soup: 'Soup',
	curry: 'Curry',
	bowl: 'Rice bowl',
	fish: 'Fish',
	roast: 'Roast vegetables',
	salad: 'Salad',
	tacos: 'Tacos',
	pizza: 'Pizza',
	burger: 'Burger',
	eggs: 'Eggs',
	toast: 'Toast',
	pancakes: 'Pancakes'
} as const;
export type DrawingId = keyof typeof drawingNames;

const isDrawingId = (id: string): id is DrawingId => Object.hasOwn(drawingNames, id);

export const drawingImage = (id: DrawingId): string => `${drawingScheme}${id}`;
export const isDrawingImage = (image: string): boolean => image.startsWith(drawingScheme);

/** Where to load a stored image from. An unknown drawing has no picture, so the plate shows its china. */
export const recipeImageSrc = (image: string | null | undefined): string | undefined => {
	if (!image) return;
	if (!isDrawingImage(image)) return image;
	const id = image.slice(drawingScheme.length);
	return isDrawingId(id) ? `/dishes/${id}.svg` : undefined;
};

/** The drawings in the order the picker shows them. */
export const drawings = (Object.keys(drawingNames) as DrawingId[]).map((id) => ({
	name: drawingNames[id],
	image: drawingImage(id)
}));
