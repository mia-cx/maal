import { describe, expect, it, vi } from 'vitest';
import { rankRecipesByRelevance, rankRecipeWindow } from './recipe-ranking';
import type { RecipeMenuItem } from '$lib/menu/menu-types';

const recipe = (overrides: Partial<RecipeMenuItem>): RecipeMenuItem => ({
	id: overrides.id ?? overrides.title ?? crypto.randomUUID(),
	title: overrides.title ?? 'Untitled',
	description: '',
	ingredientCount: 0,
	appliances: [],
	timesCooked: 0,
	plannedCount: 0,
	reviewSummary: { worthRepeating: 0, neutral: 0, neverAgain: 0, notes: [] },
	...overrides
});

describe('recipe ranking', () => {
	it('orders menu recipes by frecency before title', () => {
		const ranked = rankRecipesByRelevance([
			recipe({ title: 'A oldest alphabetical recipe' }),
			recipe({ title: 'B planned recipe', plannedCount: 2 }),
			recipe({ title: 'C cooked recipe', timesCooked: 1 })
		]);

		expect(ranked.map((item) => item.title)).toEqual([
			'C cooked recipe',
			'B planned recipe',
			'A oldest alphabetical recipe'
		]);
	});

	it('uses fuzzy relevance before frecency for searched picker results', () => {
		const ranked = rankRecipesByRelevance(
			[
				recipe({ title: 'Pancakes', timesCooked: 10 }),
				recipe({ title: 'Taco night', timesCooked: 1 }),
				recipe({ title: 'Vegetable soup', timesCooked: 20 })
			],
			'taco'
		);

		expect(ranked.map((item) => item.title)).toEqual(['Taco night']);
	});

	it('keeps the order when a longer window follows, also of recipes that score the same', () => {
		const recipes = ['E', 'D', 'C', 'B', 'A', 'A'].map((title, index) =>
			recipe({ id: `${title}${index}`, title, timesCooked: 1, lastCookedAt: '2026-08-20' })
		);
		// The clock ticks while a slow computer is ranking.
		let now = Date.parse('2026-08-22');
		vi.spyOn(Date, 'now').mockImplementation(() => (now += 1));
		try {
			const ids = (limit: number) =>
				rankRecipeWindow(recipes, '', limit).recipes.map(({ id }) => id);
			expect(ids(6)).toEqual(['A4', 'A5', 'B3', 'C2', 'D1', 'E0']);
			for (const limit of [1, 2, 3, 4, 5]) expect(ids(limit)).toEqual(ids(6).slice(0, limit));
		} finally {
			vi.mocked(Date.now).mockRestore();
		}
	});

	it('returns the same leading results and match count from a bounded window', () => {
		const recipes = [
			recipe({ title: 'Taco night', timesCooked: 1 }),
			recipe({ title: 'Taco bowl', timesCooked: 3 }),
			recipe({ title: 'Vegetable soup', timesCooked: 20 }),
			recipe({ title: 'Taco salad', timesCooked: 2 })
		];

		const ranked = rankRecipesByRelevance(recipes, 'taco');
		const window = rankRecipeWindow(recipes, 'taco', 2);

		expect(window.total).toBe(ranked.length);
		expect(window.recipes).toEqual(ranked.slice(0, 2));
	});
});
