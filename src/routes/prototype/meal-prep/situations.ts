// PROTOTYPE, throwaway. Sample weeks to start from.
import { demoUserId, sampleDish, type DishName } from '$lib/components/marketing/home/sample-week';
import type { Meal } from '$lib/components/dashboard/schedule-types';
import { drawingImage } from '$lib/menu/recipe-image';
import { fillFreeDays, plus, setMade, setPortions } from './batches';

export const sunday = '2026-08-23';
const verdicts = ['repeat', 'neutral', 'repeat', 'avoid'] as const;

const meal = (id: string, dish: DishName, planned: Partial<Meal> = {}): Meal => ({
	...sampleDish(dish),
	id,
	status: 'planned',
	servingsPlanned: 2,
	baseServings: 2,
	plannedCookWorkosUserId: demoUserId,
	...planned
});
const chilli: Meal = {
	id: 'chilli',
	title: 'Chilli',
	image: drawingImage('curry'),
	description: 'Beans, tomatoes and time. Better the next day.',
	date: sunday,
	time: '18:30',
	prepTimeMinutes: 15,
	cookTimeMinutes: 40,
	status: 'planned',
	servingsPlanned: 2,
	baseServings: 4,
	plannedCookWorkosUserId: demoUserId,
	ingredients: [
		'500 g mince',
		'2 cans beans',
		'2 cans tomatoes',
		'2 onions',
		'3 cloves garlic',
		'2 tbsp chilli powder',
		'1 tbsp olive oil'
	]
};

const week = (): Meal[] => [
	...(['noodles', 'pizza', 'salad', 'curry', 'eggs', 'pasta'] as const).map((dish, index) =>
		meal(`past-${dish}`, dish, {
			date: plus(sunday, index - 7),
			time: '18:30',
			status: 'cooked',
			latestVerdict: verdicts[index % 4],
			latestCheckIn: { verdict: verdicts[index % 4]! }
		})
	),
	chilli,
	meal('tue', 'pasta', { date: plus(sunday, 2), time: '18:30' }),
	meal('thu', 'tacos', { date: plus(sunday, 4), time: '18:30' }),
	meal('sat', 'pizza', { date: plus(sunday, 6), time: '19:00' }),
	meal('next-mon', 'bowls', { date: plus(sunday, 8), time: '18:30' }),
	meal('next-wed', 'salmon', { date: plus(sunday, 10), time: '18:30' }),
	meal('soup', 'soup', { sortOrder: 1000 }),
	meal('roast', 'roast', { sortOrder: 2000 })
];

const cooked = (meals: Meal[], id: string): Meal[] =>
	meals.map((candidate) =>
		candidate.id === id
			? {
					...candidate,
					status: 'cooked',
					latestVerdict: 'repeat',
					latestCheckIn: { verdict: 'repeat' }
				}
			: candidate
	);
const at = (days: number, hours: number): Date => new Date(2026, 7, 23 + days, hours, 30);
const spread = () => fillFreeDays(setMade(week(), 'chilli', 6), 'chilli', sunday);

export type Situation = { id: string; name: string; hint: string; now: Date; meals: () => Meal[] };
export const situations: Situation[] = [
	{
		id: 'plan',
		name: 'A normal week',
		hint: 'Open the chilli, cook 6, then fill the free days.',
		now: at(0, 15),
		meals: week
	},
	{
		id: 'spread',
		name: 'Portions without a day',
		hint: 'Drag the boxes from the tray onto a day, or press Fill free days.',
		now: at(0, 15),
		meals: () => setMade(week(), 'chilli', 6)
	},
	{
		id: 'change',
		name: 'A week that changes',
		hint: 'Drag the chilli to Tuesday. Or open it and cook 4, or eat 4 on Monday.',
		now: at(0, 15),
		meals: spread
	},
	{
		id: 'cook-only',
		name: 'Cooking for later only',
		hint: 'Sunday is for cooking. Dinner that day is still open.',
		now: at(0, 15),
		meals: () =>
			fillFreeDays(setPortions(setMade(week(), 'chilli', 6), 'chilli', 0), 'chilli', sunday)
	},
	{
		id: 'cooked',
		name: 'Sunday evening',
		hint: 'Check in on the chilli. Say you skipped it, or that it made 4.',
		now: at(0, 20),
		meals: spread
	},
	{
		id: 'leftover',
		name: 'Monday evening',
		hint: "Check in on Monday's chilli, or press Next evening and leave it.",
		now: at(1, 20),
		meals: () => cooked(spread(), 'chilli')
	}
];
