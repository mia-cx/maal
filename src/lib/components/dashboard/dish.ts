/** The drawings a plate can hold. Each one is cut from flat shapes in `dish-art.svelte`. */
export const dishes = [
	'pasta',
	'soup',
	'bowl',
	'tacos',
	'fish',
	'salad',
	'curry',
	'pizza',
	'eggs',
	'noodles',
	'roast',
	'burger',
	'toast',
	'pancakes'
] as const;
export type Dish = (typeof dishes)[number];

/** First match wins, so the words that name a whole dish come before single ingredients. */
const dishWords: readonly (readonly [RegExp, Dish])[] = [
	[/pizza|flatbread|focaccia/i, 'pizza'],
	[/soup|soep|broth|chowder|stew|chil+i|goulash/i, 'soup'],
	[/noodle|noedel|ramen|udon|soba|pho\b|pad thai/i, 'noodles'],
	[/pasta|spaghetti|lasagn|gnocchi|macaroni|penne|carbonara|bolognese/i, 'pasta'],
	[/taco|burrito|wrap|fajita|quesadilla|enchilada/i, 'tacos'],
	[/curry|dal\b|dhal|tikka|masala|korma|chickpea|kikkererwt/i, 'curry'],
	[/burger|sandwich|hot ?dog|broodje|fries|friet/i, 'burger'],
	[/pancake|pannenkoek|waffle|wafel|crepe|porridge|oat|cake/i, 'pancakes'],
	[/egg|ei\b|eieren|omelet|shakshuka|frittata/i, 'eggs'],
	[/toast|tosti|bread|brood|bagel/i, 'toast'],
	[/rice|rijst|bowl|bibimbap|risotto|poke|sushi|couscous|quinoa/i, 'bowl'],
	[/fish|vis\b|salmon|zalm|cod\b|tuna|tonijn|prawn|shrimp/i, 'fish'],
	[/roast|traybake|tray bake|oven|potato|aardappel|stamppot|chicken|kip\b/i, 'roast'],
	[/salad|salade|greens|slaw/i, 'salad']
];

/** Picks a drawing from the meal's title. An unknown title always gets the same one. */
export const dishFor = (title: string): Dish => {
	const known = dishWords.find(([words]) => words.test(title));
	if (known) return known[1];
	let hash = 0;
	for (const character of title) hash = (hash * 31 + character.codePointAt(0)!) >>> 0;
	return dishes[hash % dishes.length]!;
};
