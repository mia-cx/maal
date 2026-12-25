/**
 * A recipe's `imageUrl` holds one of three pictures: a link, an uploaded photo's address, or a
 * drawing someone picked from Maal's library, stored as `maal-icon:<id>`. Every card, preview and
 * demo turns the stored value into a picture through `recipeImageSrc`.
 */
const drawingScheme = 'maal-icon:';

/**
 * The library, in picker order: bowls and noodles, mains, food you hold, then breakfast and dessert.
 * Saved recipes hold these ids and `static/dishes/<id>.svg` draws them, so ids stay. The drawings are
 * Microsoft's Fluent Emoji, credited in `static/dishes/LICENSE.txt`.
 */
export const drawingIds = [
	'pasta',
	'noodles',
	'soup',
	'curry',
	'bowl',
	'stir-fry',
	'dumplings',
	'sushi',
	'fish',
	'shrimp',
	'chicken',
	'steak',
	'roast',
	'salad',
	'pizza',
	'burger',
	'hot-dog',
	'sandwich',
	'wrap',
	'burrito',
	'tacos',
	'falafel',
	'pie',
	'eggs',
	'toast',
	'pancakes',
	'waffles',
	'cake'
] as const;
export type DrawingId = (typeof drawingIds)[number];

const isDrawingId = (id: string): id is DrawingId => drawingIds.some((known) => known === id);

export const drawingImage = (id: DrawingId): string => `${drawingScheme}${id}`;
/** Whether the stored value is a web address, and not one of Maal's own names for a picture. */
export const isLinkImage = (image: string): boolean => !/^maal-\w+:/.test(image);

/** Where to load a stored image from. An unknown drawing has no picture, so the plate shows its china. */
export const recipeImageSrc = (image: string | null | undefined): string | undefined => {
	if (!image) return;
	if (isLinkImage(image)) return image;
	const id = image.slice(drawingScheme.length);
	return isDrawingId(id) ? `/dishes/${id}.svg` : undefined;
};
