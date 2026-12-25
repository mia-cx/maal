/**
 * The meals in the homepage demos. Everything with text in it is a function, because one server
 * answers in every language.
 */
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
import * as m from '$lib/paraglide/messages';
import type { IngredientLine } from '$lib/recipes/ingredient-display';

/** The person using the demos. They cook, so the check-in asks how long it took. */
export const demoUserId = 'demo-visitor';

/** The demos live on a Thursday afternoon of their own, so every visitor sees the same week. */
export const demoNow = (): Date => new Date(2026, 7, 27, 16);
const monday = new Date(2026, 7, 24);
export const demoWeek = Array.from({ length: 7 }, (_, index) => addDays(monday, index));

interface SampleRecipe {
	readonly title: () => string;
	readonly description?: () => string;
	/** One ingredient per line, each starting with its amount: "200 g pasta". */
	readonly ingredients: () => string;
	/** One step per line. */
	readonly instructions?: () => string;
	readonly prepTimeMinutes: number;
	readonly cookTimeMinutes: number;
	readonly image?: string;
}

/** Photos, drawings someone picked, and recipes with no picture, as in a real collection. */
const recipes = {
	pasta: {
		title: m.landing_pasta,
		description: m.landing_pasta_body,
		ingredients: m.landing_pasta_lines,
		instructions: m.landing_pasta_steps,
		prepTimeMinutes: 5,
		cookTimeMinutes: 20,
		image: pastaPhoto
	},
	soup: {
		title: m.landing_soup,
		description: m.landing_soup_body,
		ingredients: m.landing_soup_lines,
		prepTimeMinutes: 5,
		cookTimeMinutes: 30,
		image: soupPhoto
	},
	bowls: {
		title: m.landing_bowls,
		description: m.landing_bowls_body,
		ingredients: m.landing_bowls_lines,
		prepTimeMinutes: 15,
		cookTimeMinutes: 25
	},
	tacos: {
		title: m.landing_tacos,
		description: m.landing_tacos_body,
		ingredients: m.landing_tacos_lines,
		prepTimeMinutes: 10,
		cookTimeMinutes: 20,
		image: tacosPhoto
	},
	salmon: {
		title: m.landing_salmon,
		description: m.landing_salmon_body,
		ingredients: m.landing_salmon_lines,
		prepTimeMinutes: 5,
		cookTimeMinutes: 20,
		image: drawingImage('fish')
	},
	curry: {
		title: m.landing_curry,
		description: m.landing_curry_body,
		ingredients: m.landing_curry_lines,
		prepTimeMinutes: 10,
		cookTimeMinutes: 35
	},
	noodles: {
		title: m.landing_noodles,
		description: m.landing_noodles_body,
		ingredients: m.landing_noodles_lines,
		prepTimeMinutes: 10,
		cookTimeMinutes: 15,
		image: noodlesPhoto
	},
	pizza: {
		title: m.landing_pizza,
		ingredients: m.landing_pizza_lines,
		prepTimeMinutes: 0,
		cookTimeMinutes: 12,
		image: pizzaPhoto
	},
	roast: {
		title: m.landing_roast,
		ingredients: m.landing_roast_lines,
		prepTimeMinutes: 15,
		cookTimeMinutes: 75,
		image: drawingImage('roast')
	},
	salad: {
		title: m.landing_salad,
		description: m.landing_salad_body,
		ingredients: m.landing_salad_lines,
		prepTimeMinutes: 15,
		cookTimeMinutes: 0,
		image: saladPhoto
	},
	burgers: {
		title: m.landing_burgers,
		description: m.landing_burgers_body,
		ingredients: m.landing_burgers_lines,
		prepTimeMinutes: 15,
		cookTimeMinutes: 25,
		image: drawingImage('burger')
	},
	eggs: {
		title: m.landing_eggs,
		description: m.landing_eggs_body,
		ingredients: m.landing_eggs_lines,
		prepTimeMinutes: 5,
		cookTimeMinutes: 25,
		image: shakshukaPhoto
	}
} satisfies Record<string, SampleRecipe>;
export type DishName = keyof typeof recipes;

/** The line an imported recipe stores. The demos have no catalog, so units keep their written name. */
const ingredient = (originalText: string): IngredientLine => {
	const [, quantity, unit, food] = /^(\d+) (?:(g|ml) )?(.+)$/.exec(originalText)!;
	return {
		originalText,
		sourceUnitLabel: unit ?? null,
		sourceFoodLabel: food!,
		foodId: null,
		quantity: Number(quantity),
		quantityMax: null,
		unitId: null
	};
};

export const sampleDish = (name: DishName) => {
	const { title, description, ingredients, instructions, ...rest }: SampleRecipe = recipes[name];
	return {
		...rest,
		title: title(),
		description: description?.() ?? '',
		ingredients: ingredients().split('\n').map(ingredient),
		instructions: instructions?.().split('\n')
	};
};

const meal = (id: string, name: DishName, planned: Partial<Meal> = {}): Meal => ({
	...sampleDish(name),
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

export const checkInMeal = (): Meal =>
	meal('check-in', 'pasta', { date: '2026-08-27', time: '18:30' });

/** Five weeks with the demo Thursday in the middle: eaten before it, planned after it. */
const monthDishes: readonly (DishName | null)[] = [
	...(['noodles', 'pasta', null, 'curry', 'tacos', 'pizza', 'roast'] as const),
	...(['soup', 'bowls', 'eggs', null, 'burgers', 'salad', 'curry'] as const),
	...(['pasta', 'bowls', 'noodles', 'salmon', 'tacos', 'roast', null] as const),
	...(['soup', null, 'curry', 'eggs', 'pizza', 'burgers', 'salad'] as const),
	...(['bowls', 'pasta', null, 'noodles', 'salmon', 'tacos', 'roast'] as const)
];
export const monthStart = addDays(monday, -14);
export const monthMeals = (): Meal[] =>
	monthDishes.flatMap((name, index) => {
		if (!name) return [];
		const day = addDays(monthStart, index);
		const eaten = day < new Date(2026, 7, 27);
		return meal(`month-${index}`, name, {
			date: dateKey(day),
			...(eaten ? cooked(index % 3 ? 'repeat' : 'neutral') : {})
		});
	});

/** What the demo's Add meal picker offers. */
export const demoRecipes = (): RecipeMenuItem[] =>
	(Object.keys(recipes) as DishName[]).map((name) => {
		const { title, description } = sampleDish(name);
		return {
			id: name,
			title,
			description,
			sourceSiteName: m.landing_board_recipe(),
			ingredientCount: 0,
			appliances: [],
			timesCooked: 0,
			plannedCount: 0,
			reviewSummary: { worthRepeating: 0, neutral: 0, neverAgain: 0, notes: [] }
		};
	});

export const mealFromRecipe = (recipe: RecipeMenuItem, id: string, date?: string): Meal =>
	recipe.id in recipes
		? meal(id, recipe.id as DishName, { date })
		: {
				id,
				title: recipe.title,
				date,
				status: 'planned',
				servingsPlanned: 2,
				plannedCookWorkosUserId: demoUserId
			};
