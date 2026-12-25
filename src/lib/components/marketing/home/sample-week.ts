import { addDays, dateKey } from '$lib/components/dashboard/schedule-date';
import type { Meal } from '$lib/components/dashboard/schedule-types';
import noodlesPhoto from '$lib/assets/demo-photos/noodles.webp';
import pastaPhoto from '$lib/assets/demo-photos/pasta.webp';
import pizzaPhoto from '$lib/assets/demo-photos/pizza.webp';
import saladPhoto from '$lib/assets/demo-photos/salad.webp';
import shakshukaPhoto from '$lib/assets/demo-photos/shakshuka.webp';
import soupPhoto from '$lib/assets/demo-photos/soup.webp';
import tacosPhoto from '$lib/assets/demo-photos/tacos.webp';
import { drawingImage } from '$lib/menu/recipe-image';
import type { RecipeMenuItem } from '$lib/components/menu/index.js';
import type { IngredientLine } from '$lib/recipes/ingredient-display';

/** The person using the demos. They cook, so the check-in asks how long it took. */
export const demoUserId = 'demo-visitor';

/** The demos live on a Thursday afternoon of their own, so every visitor sees the same week. */
export const demoNow = (): Date => new Date(2026, 7, 27, 16);
const monday = new Date(2026, 7, 24);
export const demoWeek = Array.from({ length: 7 }, (_, index) => addDays(monday, index));

type SampleDish = Pick<
	Meal,
	| 'title'
	| 'image'
	| 'description'
	| 'prepTimeMinutes'
	| 'cookTimeMinutes'
	| 'ingredients'
	| 'instructions'
>;

/** An amount, its unit if it has one, and the food. */
type SampleLine = readonly [quantity: number, unit: string | null, food: string];

/** The line an imported recipe stores. The demos have no catalog, so units keep their written name. */
const ingredient = ([quantity, unit, food]: SampleLine): IngredientLine => ({
	originalText: [quantity, unit, food].filter(Boolean).join(' '),
	sourceUnitLabel: unit,
	sourceFoodLabel: food,
	foodId: null,
	quantity,
	quantityMax: null,
	unitId: null
});

export const tomatoPasta = {
	title: 'Tomato pasta',
	image: pastaPhoto,
	description: 'Garlic, a tin of tomatoes, and whatever pasta is open.',
	prepTimeMinutes: 5,
	cookTimeMinutes: 20,
	ingredients: (
		[
			[200, 'g', 'pasta'],
			[400, 'g', 'tinned tomatoes'],
			[3, 'cloves', 'garlic'],
			[2, 'tbsp', 'olive oil'],
			[40, 'g', 'parmesan']
		] as const
	).map(ingredient),
	instructions: [
		'Boil the pasta in salted water.',
		'Warm the garlic in the oil, add the tomatoes, and let them bubble.',
		'Toss everything together with the parmesan.'
	]
} satisfies SampleDish;

const dish = (
	title: string,
	cookTimeMinutes: number,
	prepTimeMinutes: number,
	description: string,
	lines: readonly SampleLine[],
	image?: string
): SampleDish => ({
	title,
	cookTimeMinutes,
	prepTimeMinutes,
	description,
	ingredients: lines.map(ingredient),
	image
});

/** Photos, drawings someone picked, and recipes with no picture, as in a real collection. */
const dishes = {
	pasta: tomatoPasta,
	soup: dish(
		'Tomato soup',
		30,
		5,
		'Blended smooth, with toast on the side.',
		[
			[800, 'g', 'tinned tomatoes'],
			[1, null, 'onion'],
			[500, 'ml', 'stock'],
			[4, 'slices', 'bread']
		],
		soupPhoto
	),
	bowls: dish('Ginger chicken rice bowls', 25, 15, 'Crunchy cucumber and sesame sauce.', [
		[300, 'g', 'chicken thighs'],
		[150, 'g', 'rice'],
		[1, null, 'cucumber'],
		[2, 'tbsp', 'soy sauce']
	]),
	tacos: dish(
		'Pulled chicken tacos',
		20,
		10,
		'Lime, coriander and crumbled cheese.',
		[
			[250, 'g', 'cooked chicken'],
			[6, null, 'tortillas'],
			[1, null, 'lime'],
			[60, 'g', 'feta']
		],
		tacosPhoto
	),
	salmon: dish(
		'Traybake salmon',
		20,
		5,
		'One tray, then done.',
		[
			[2, null, 'salmon fillets'],
			[200, 'g', 'green beans'],
			[1, null, 'lemon']
		],
		drawingImage('fish')
	),
	curry: dish('Chickpea curry', 35, 10, 'Tins and spices. Better the day after.', [
		[400, 'g', 'chickpeas'],
		[400, 'ml', 'coconut milk'],
		[2, 'tbsp', 'curry paste'],
		[150, 'g', 'rice']
	]),
	noodles: dish(
		'Curry noodle soup',
		15,
		10,
		'Whatever vegetables are left, in coconut broth.',
		[
			[160, 'g', 'rice noodles'],
			[400, 'ml', 'coconut milk'],
			[2, 'tbsp', 'curry paste'],
			[2, null, 'carrots']
		],
		noodlesPhoto
	),
	pizza: dish('Freezer pizza', 12, 0, '', [[1, null, 'frozen pizza']], pizzaPhoto),
	roast: dish(
		'Slow roast vegetables',
		75,
		15,
		'',
		[
			[600, 'g', 'root vegetables'],
			[1, null, 'red onion'],
			[3, 'tbsp', 'olive oil'],
			[100, 'g', 'feta']
		],
		drawingImage('roast')
	),
	salad: dish(
		'Big green salad',
		0,
		15,
		'For the end of the vegetable drawer.',
		[
			[1, null, 'lettuce'],
			[1, null, 'avocado'],
			[2, 'slices', 'sourdough']
		],
		saladPhoto
	),
	burgers: dish(
		'Bean burgers',
		25,
		15,
		'With oven fries.',
		[
			[400, 'g', 'black beans'],
			[4, null, 'buns']
		],
		drawingImage('burger')
	),
	eggs: dish(
		'Shakshuka',
		25,
		5,
		'Eggs in tomato, straight from the pan.',
		[
			[4, null, 'eggs'],
			[400, 'g', 'tinned tomatoes']
		],
		shakshukaPhoto
	)
} as const satisfies Record<string, SampleDish>;
export type DishName = keyof typeof dishes;
export const sampleDish = (name: DishName): SampleDish => dishes[name];

const meal = (id: string, name: DishName, planned: Partial<Meal> = {}): Meal => ({
	...dishes[name],
	id,
	status: 'planned',
	servingsPlanned: 2,
	baseServings: 2,
	plannedCookWorkosUserId: demoUserId,
	...planned
});

const cooked = (verdict: 'repeat' | 'neutral' | 'avoid'): Partial<Meal> => ({
	status: 'cooked',
	latestVerdict: verdict,
	latestCheckIn: { verdict }
});

export const boardMeals = (): Meal[] => [
	meal('mon', 'pasta', { date: '2026-08-24', time: '18:30', ...cooked('repeat') }),
	meal('tue', 'bowls', { date: '2026-08-25', time: '19:00', ...cooked('neutral') }),
	meal('wed', 'noodles', { date: '2026-08-26', time: '18:30' }),
	meal('fri', 'tacos', { date: '2026-08-28', time: '18:30' }),
	meal('soup', 'soup', { sortOrder: 1000 }),
	meal('curry', 'curry', { sortOrder: 2000 }),
	meal('pizza', 'pizza', { sortOrder: 3000 }),
	meal('roast', 'roast', { sortOrder: 4000 }),
	meal('salad', 'salad', { sortOrder: 5000 })
];

export const checkInMeal = meal('check-in', 'pasta', { date: '2026-08-27', time: '18:30' });

/** Five weeks with the demo Thursday in the middle: eaten before it, planned after it. */
const monthDishes: readonly (DishName | null)[] = [
	...(['noodles', 'pasta', null, 'curry', 'tacos', 'pizza', 'roast'] as const),
	...(['soup', 'bowls', 'eggs', null, 'burgers', 'salad', 'curry'] as const),
	...(['pasta', 'bowls', 'noodles', 'salmon', 'tacos', 'roast', null] as const),
	...(['soup', null, 'curry', 'eggs', 'pizza', 'burgers', 'salad'] as const),
	...(['bowls', 'pasta', null, 'noodles', 'salmon', 'tacos', 'roast'] as const)
];
export const monthStart = addDays(monday, -14);
export const monthMeals: Meal[] = monthDishes.flatMap((name, index) => {
	if (!name) return [];
	const day = addDays(monthStart, index);
	const eaten = day < new Date(2026, 7, 27);
	return meal(`month-${index}`, name, {
		date: dateKey(day),
		...(eaten ? cooked(index % 3 ? 'repeat' : 'neutral') : {})
	});
});

/** What the demo's Add meal picker offers. */
export const demoRecipes: RecipeMenuItem[] = (Object.keys(dishes) as DishName[]).map((name) => ({
	id: name,
	title: dishes[name].title,
	description: dishes[name].description ?? '',
	sourceSiteName: 'Sample recipe',
	ingredientCount: 0,
	appliances: [],
	timesCooked: 0,
	plannedCount: 0,
	reviewSummary: { worthRepeating: 0, neutral: 0, neverAgain: 0, notes: [] }
}));

export const mealFromRecipe = (recipe: RecipeMenuItem, id: string, date?: string): Meal =>
	recipe.id in dishes
		? meal(id, recipe.id as DishName, { date })
		: {
				id,
				title: recipe.title,
				date,
				status: 'planned',
				servingsPlanned: 2,
				plannedCookWorkosUserId: demoUserId
			};
