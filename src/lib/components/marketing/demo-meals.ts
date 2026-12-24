import { addDays, dateKey, startOfDay } from '$lib/components/dashboard/schedule-date';
import type { HouseholdMember, Meal } from '$lib/components/dashboard/schedule-types';

export const demoMembers: HouseholdMember[] = [
	{
		id: 'demo-member-maya',
		userId: 'demo-maya',
		name: 'Maya',
		email: 'maya@example.test',
		role: 'admin'
	},
	{
		id: 'demo-member-sam',
		userId: 'demo-sam',
		name: 'Sam',
		email: 'sam@example.test',
		role: 'member'
	}
];

export const demoCurrentUserId = 'demo-maya';

export const createHeroDemoWeek = (reference = new Date()): { days: Date[]; meals: Meal[] } => {
	const today = startOfDay(reference);
	const days = Array.from({ length: 5 }, (_, index) => addDays(today, index - 1));
	const yesterdayKey = dateKey(days[0]);
	const todayKey = dateKey(days[1]);
	const tomorrowKey = dateKey(days[2]);
	const dayFourKey = dateKey(days[3]);

	const meals: Meal[] = [
		{
			id: 'demo-pool-1',
			title: 'Ginger chicken rice bowls',
			sortOrder: 1000,
			prepTimeMinutes: 10,
			cookTimeMinutes: 25,
			baseServings: 4,
			servingsPlanned: 4,
			familiarity: 'safe',
			description: 'Crisp chicken thighs, steamed rice, cold cucumber, and sesame ginger dressing.',
			ingredients: [
				'500 g boneless chicken thighs',
				'250 g jasmine rice',
				'1 cucumber, thinly sliced',
				'3 tbsp soy sauce',
				'1 tbsp toasted sesame oil'
			],
			instructions: [
				'Cook the rice while you slice the cucumber and scallions.',
				'Brown the chicken in a hot pan for 12 minutes at 200°C or over medium-high heat.',
				'Whisk ginger, soy sauce, and sesame oil, then spoon over the bowls.'
			]
		},
		{
			id: 'demo-pool-2',
			title: 'Roasted tomato soup',
			sortOrder: 2000,
			prepTimeMinutes: 10,
			cookTimeMinutes: 35,
			baseServings: 4,
			servingsPlanned: 4,
			familiarity: 'safe',
			description: 'Sheet-pan tomatoes blended smooth with toast soldiers on the side.',
			ingredients: [
				'800 g ripe tomatoes',
				'1 yellow onion, quartered',
				'4 cloves garlic',
				'500 ml vegetable broth',
				'100 ml cream'
			],
			instructions: [
				'Roast tomatoes, onion, and garlic at 210°C for 25 minutes.',
				'Blend with warm broth until smooth.',
				'Stir in cream and serve with toasted sourdough.'
			]
		},
		{
			id: 'demo-pool-3',
			title: 'Crispy chickpea flatbreads',
			sortOrder: 3000,
			prepTimeMinutes: 10,
			cookTimeMinutes: 20,
			baseServings: 2,
			servingsPlanned: 2,
			familiarity: 'exploration',
			description: 'Spiced chickpeas, garlicky yogurt, herbs, and warm flatbreads.',
			ingredients: [
				'400 g canned chickpeas, drained',
				'2 flatbreads',
				'150 g plain yogurt',
				'1 clove garlic, grated',
				'1 lemon'
			],
			instructions: [
				'Roast chickpeas with cumin and olive oil at 200°C for 18 minutes.',
				'Stir garlic and lemon juice into the yogurt.',
				'Pile chickpeas and herbs onto warm flatbreads.'
			]
		},
		{
			id: 'demo-past-1',
			title: 'Lemon herb pasta',
			date: yesterdayKey,
			time: '18:30',
			prepTimeMinutes: 10,
			cookTimeMinutes: 20,
			adjustedCookTimeMinutes: 24,
			baseServings: 4,
			servingsPlanned: 4,
			plannedCookWorkosUserId: 'demo-maya',
			familiarity: 'safe',
			status: 'cooked',
			latestCheckIn: {
				verdict: 'repeat',
				cookTime: 24,
				reason: 'Fast weeknight win, zero leftovers.'
			},
			description: 'Bright weeknight pasta tossed with lemon zest, butter, and parmesan.',
			ingredients: [
				'400 g spaghetti',
				'60 g grated parmesan',
				'2 lemons',
				'40 g butter',
				'1 bunch flat-leaf parsley'
			],
			instructions: [
				'Boil pasta in well-salted water until al dente.',
				'Toss pasta with butter, lemon zest, lemon juice, and pasta water.',
				'Finish with parmesan and chopped parsley.'
			]
		},
		{
			id: 'demo-past-2',
			title: 'Crispy tofu stir-fry',
			date: yesterdayKey,
			sortOrder: 1000,
			prepTimeMinutes: 10,
			cookTimeMinutes: 20,
			baseServings: 2,
			servingsPlanned: 2,
			plannedCookWorkosUserId: 'demo-maya',
			familiarity: 'safe',
			description: 'Pan-seared tofu with broccoli, garlic, and dark soy glaze.',
			ingredients: [
				'300 g firm tofu, cubed',
				'250 g broccoli florets',
				'2 cloves garlic',
				'2 tbsp soy sauce',
				'1 tsp chili crisp'
			],
			instructions: [
				'Crisp tofu in a wide skillet for 8 minutes.',
				'Toss in broccoli and garlic with a splash of water.',
				'Glaze with soy sauce and serve hot.'
			]
		},
		{
			id: 'demo-today-1',
			title: 'Salmon and greens',
			date: todayKey,
			time: '19:00',
			prepTimeMinutes: 15,
			cookTimeMinutes: 30,
			adjustedCookTimeMinutes: 42,
			baseServings: 4,
			servingsPlanned: 4,
			plannedCookWorkosUserId: 'demo-maya',
			familiarity: 'exploration',
			description: 'Sheet-pan salmon, crisp baby potatoes, and garlicky greens.',
			ingredients: [
				'600 g salmon fillets',
				'700 g baby potatoes, halved',
				'250 g broccolini or kale',
				'2 cloves garlic',
				'1 lemon'
			],
			instructions: [
				'Roast the halved potatoes at 200°C for 25 minutes until golden.',
				'Slide salmon onto the tray and roast 12 minutes until flaky.',
				'Toss greens in the pan residual heat with lemon juice.'
			]
		},
		{
			id: 'demo-tomorrow-1',
			title: 'Black bean tacos',
			date: tomorrowKey,
			time: '18:30',
			prepTimeMinutes: 15,
			cookTimeMinutes: 25,
			baseServings: 4,
			servingsPlanned: 4,
			plannedCookWorkosUserId: 'demo-sam',
			familiarity: 'wildcard',
			description: 'Spiced black beans, crisp cabbage slaw, pickled onion, and warm tortillas.',
			ingredients: [
				'8 corn tortillas',
				'400 g black beans',
				'200 g shredded cabbage',
				'1 lime',
				'1 avocado'
			],
			instructions: [
				'Simmer black beans with smoked paprika, cumin, and a splash of water.',
				'Toss cabbage with lime juice and salt.',
				'Warm tortillas and put every topping bowl on the table.'
			]
		},
		{
			id: 'demo-day4-1',
			title: 'Lentil herb salad',
			date: dayFourKey,
			sortOrder: 1000,
			prepTimeMinutes: 10,
			cookTimeMinutes: 15,
			baseServings: 2,
			servingsPlanned: 2,
			familiarity: 'safe',
			description: 'No-clock dinner with cooked lentils, dill, feta, and lemon.',
			ingredients: [
				'400 g cooked green lentils',
				'100 g feta, crumbled',
				'1 cucumber, diced',
				'1 lemon',
				'3 tbsp olive oil'
			],
			instructions: [
				'Rinse lentils and pat dry.',
				'Whisk lemon juice, olive oil, salt, and black pepper.',
				'Toss lentils, cucumber, herbs, and feta together.'
			]
		}
	];

	return { days, meals };
};

export const demoScalingRecipe = {
	title: 'Sheet-pan miso chicken',
	baseServings: 4,
	ingredients: [
		'600 g boneless chicken thighs',
		'400 g sweet potatoes, cubed',
		'2 tbsp white miso paste',
		'2 cloves garlic, minced',
		'150 g baby spinach',
		'200 g jasmine rice'
	],
	instructions: [
		'Heat the oven to 200°C and line a wide sheet pan.',
		'Toss sweet potatoes with oil and roast for 15 minutes.',
		'Coat chicken with miso and garlic, add to the pan, and roast 18 minutes at 200°C.',
		'Broil at 230°C for 3 minutes until caramelized, then fold in spinach off the heat.'
	]
};
