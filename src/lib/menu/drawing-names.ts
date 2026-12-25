import type { DrawingId } from '$lib/menu/recipe-image';
import * as m from '$lib/paraglide/messages';

/** What each drawing shows, for the picker. Apart from `recipe-image`, so the homepage doesn't load it. */
export const drawingNames: Readonly<Record<DrawingId, () => string>> = {
	pasta: m.drawing_pasta,
	noodles: m.drawing_noodles,
	soup: m.drawing_soup,
	curry: m.drawing_curry,
	bowl: m.drawing_bowl,
	'stir-fry': m.drawing_stir_fry,
	dumplings: m.drawing_dumplings,
	sushi: m.drawing_sushi,
	fish: m.drawing_fish,
	shrimp: m.drawing_shrimp,
	chicken: m.drawing_chicken,
	steak: m.drawing_steak,
	roast: m.drawing_roast,
	salad: m.drawing_salad,
	pizza: m.drawing_pizza,
	burger: m.drawing_burger,
	'hot-dog': m.drawing_hot_dog,
	sandwich: m.drawing_sandwich,
	wrap: m.drawing_wrap,
	burrito: m.drawing_burrito,
	tacos: m.drawing_tacos,
	falafel: m.drawing_falafel,
	pie: m.drawing_pie,
	eggs: m.drawing_eggs,
	toast: m.drawing_toast,
	pancakes: m.drawing_pancakes,
	waffles: m.drawing_waffles,
	cake: m.drawing_cake
};
