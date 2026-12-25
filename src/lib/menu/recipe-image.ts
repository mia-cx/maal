import { PICTURE_SCHEME } from '$lib/domain/pictures';

/**
 * A recipe's `imageUrl` holds one of three pictures: a link, an upload stored as `maal-image:<id>`,
 * or a drawing someone picked from Maal's library, stored as `maal-icon:<id>`. Every card, preview
 * and demo turns the stored value into a picture through `createRecipePicture`, which loads uploads
 * and asks `recipeImageSrc` for the rest.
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
export const isLinkImage = (image: string): boolean =>
	![drawingScheme, PICTURE_SCHEME].some((scheme) => image.startsWith(scheme));

/**
 * Where to load a link or a drawing from. An unknown drawing has no picture, so the plate shows its
 * china. An upload has no address of its own: its bytes are on the device.
 */
export const recipeImageSrc = (image: string | null | undefined): string | undefined => {
	if (!image || image.startsWith(PICTURE_SCHEME)) return;
	if (isLinkImage(image)) return image;
	const id = image.slice(drawingScheme.length);
	return isDrawingId(id) ? `/dishes/${id}.svg` : undefined;
};

/** The drawings in the order the picker shows them. */
export const drawings = (Object.keys(drawingNames) as DrawingId[]).map((id) => ({
	name: drawingNames[id],
	image: drawingImage(id)
}));
