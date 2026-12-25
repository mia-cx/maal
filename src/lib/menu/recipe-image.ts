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
const drawingNames = {
	pasta: 'Pasta',
	noodles: 'Noodles',
	soup: 'Soup',
	curry: 'Curry',
	bowl: 'Rice bowl',
	'stir-fry': 'Stir-fry',
	dumplings: 'Dumplings',
	sushi: 'Sushi',
	fish: 'Fish',
	shrimp: 'Shrimp',
	chicken: 'Chicken',
	steak: 'Steak',
	roast: 'Roast vegetables',
	salad: 'Salad',
	pizza: 'Pizza',
	burger: 'Burger',
	'hot-dog': 'Hot dog',
	sandwich: 'Sandwich',
	wrap: 'Wrap',
	burrito: 'Burrito',
	tacos: 'Tacos',
	falafel: 'Falafel',
	pie: 'Pie',
	eggs: 'Eggs',
	toast: 'Toast',
	pancakes: 'Pancakes',
	waffles: 'Waffles',
	cake: 'Cake'
} as const;
export type DrawingId = keyof typeof drawingNames;

const isDrawingId = (id: string): id is DrawingId => Object.hasOwn(drawingNames, id);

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

/** The drawings in the order the picker shows them. */
export const drawings = (Object.keys(drawingNames) as DrawingId[]).map((id) => ({
	name: drawingNames[id],
	image: drawingImage(id)
}));
