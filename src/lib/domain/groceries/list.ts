/**
 * Works out what a household still has to buy for a range of days (spec §5.6). Nothing here is
 * stored: the plan says what is needed, and the marks, items and foods at home say what of it is done.
 *
 * Amounts stay exact and in base units (grams, millilitres, pieces) until they are shown. Two amounts
 * add up only when they are in one family of units or the food has a weight that links them.
 */
import { derivedId } from '$lib/domain/contracts/derived-id.js';
import {
	COUNT_FAMILIES,
	COUNT_UNIT_ID,
	WEIGHT_FAMILY
} from '$lib/domain/taxonomy/regional-units.js';
import { normalizedAlias } from '$lib/taxonomy/aliases.js';
import { convertAmount } from '$lib/taxonomy/measures.js';
import type { MeasurePreferences } from '$lib/taxonomy/preferences.js';

import type { GroceryItem, GroceryMark, PantryItem } from './schema.js';

/** An amount in the base unit of its family, or in a word the catalog doesn't know. */
export interface GroceryAmount {
	readonly quantity: number;
	readonly unitId: string | null;
	readonly unitLabel: string | null;
}

export interface PlannedIngredient {
	readonly foodId: string | null;
	/** The recipe's own words for the food. */
	readonly label: string;
	/** The most the recipe asks for, before scaling. */
	readonly quantity: number | null;
	readonly unitId: string | null;
	readonly unitLabel: string | null;
}

/** A dated meal that was not skipped or deleted. */
export interface PlannedMeal {
	readonly id: string;
	readonly title: string;
	readonly date: string;
	/** When someone said it was cooked. Null while it is only planned. */
	readonly cookedAt: string | null;
	readonly scale: number;
	readonly ingredients: readonly PlannedIngredient[];
}

export interface GroceryFacts {
	readonly today: string;
	/** Every dated meal from `mealsNeededSince` on, up to the last day that matters. */
	readonly meals: readonly PlannedMeal[];
	readonly marks: readonly GroceryMark[];
	readonly pantry: readonly PantryItem[];
	readonly measures: Pick<MeasurePreferences, 'units' | 'foods'>;
	/** The food that replaced a merged one. */
	readonly mergedFoods: Readonly<Record<string, string>>;
	/** The household's calendar date of an instant. */
	readonly dateOf: (instant: string) => string;
}

export interface GroceryListInput extends GroceryFacts {
	readonly range: { readonly start: string; readonly end: string };
	/** The meals that marks name and that are gone or skipped, and since when. Null if nobody knows. */
	readonly droppedMeals: ReadonlyMap<string, string | null>;
	readonly items: readonly GroceryItem[];
}

/**
 * - `question`: at home without an amount, so someone has to say whether it is enough.
 * - `list`: still to buy.
 * - `bought`: got everything it was on the list for.
 * - `home`: not on the list because it is at home.
 * - `removed`: someone took it off the list.
 */
export type GroceryStatus = 'question' | 'list' | 'bought' | 'home' | 'removed';

/** What one meal needs of the row's food, in one family of units. */
export interface GroceryNeed {
	readonly mealId: string;
	readonly status: GroceryStatus;
	/** Null when the recipe gives no amount. */
	readonly needed: GroceryAmount | null;
	/** How much of `needed` was bought. */
	readonly bought: number;
	/** How much of `needed` is still to buy. */
	readonly toBuy: number;
	/** How much of `needed` was not bought, whether it is at home or not. */
	readonly unbought: number;
}

export interface GroceryRow {
	/** The food, or the words of an ingredient without one. Food without a meal has a row of its own. */
	readonly key: string;
	readonly foodId: string | null;
	/** What the recipe or person called it, for a food without a name here. */
	readonly label: string;
	readonly status: GroceryStatus;
	/** What to buy, what was bought, or what should be at home. More than one can't be added up. */
	readonly amounts: readonly GroceryAmount[];
	/** The noted amounts at home that these days use, beside what is still to buy. */
	readonly atHome: readonly GroceryAmount[];
	readonly meals: readonly Pick<PlannedMeal, 'id' | 'title' | 'date'>[];
	readonly needs: readonly GroceryNeed[];
	readonly items: readonly GroceryItem[];
	readonly pantry: PantryItem | null;
	/** On the list because it is running low or out at home. */
	readonly runsLow: boolean;
	/** Every mark about this food, so an action can change those instead of adding new ones. */
	readonly marks: readonly GroceryMark[];
	/** Bought for a meal that was dropped. */
	readonly isSpare: boolean;
}

/** An amount someone noted longer ago says nothing anymore, so Maal asks again. */
const AMOUNT_HOLDS_DAYS = 60;
/** How long food that was bought for a dropped meal stays in sight. */
export const SPARE_FOOD_DAYS = 14;
/** Less than this is a rounding error, in any unit. */
const NOTHING = 1e-6;
/** Comes from the tap, in every language Maal speaks. */
const TAP_WATER = new Set('water wasser eau agua água acqua vatten vand vann'.split(' '));

export const addDays = (date: string, days: number): string =>
	new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

const isAfter = (left: string, right: string): boolean => Date.parse(left) > Date.parse(right);

const newestOf = <T extends { readonly updatedAt: string }>(rows: readonly T[]): T | null =>
	rows.reduce<T | null>(
		(newest, row) => (newest === null || isAfter(row.updatedAt, newest.updatedAt) ? row : newest),
		null
	);

type Measures = GroceryFacts['measures'];

/** `amount` in the base unit of its family. A piece and "each" are the same thing. */
export const toBaseAmount = (
	amount: Omit<GroceryAmount, 'unitLabel'> & { readonly unitLabel?: string | null },
	{ units }: Pick<Measures, 'units'>
): GroceryAmount => {
	const { quantity, unitId } = amount;
	const unit = units[unitId ?? ''];
	if (unit) {
		return {
			quantity: quantity * unit.toBaseFactor + unit.toBaseOffset,
			unitId: COUNT_FAMILIES.includes(unit.baseUnitId) ? COUNT_UNIT_ID : unit.baseUnitId,
			unitLabel: null
		};
	}
	// A unit that is hidden here still has the recipe's word for it.
	const word = amount.unitLabel?.trim() || unitId;
	return { quantity, unitId: word ? null : COUNT_UNIT_ID, unitLabel: word || null };
};

/** The same for amounts that are certain to be in the same unit. */
export const familyOf = ({ unitId, unitLabel }: Omit<GroceryAmount, 'quantity'>): string =>
	unitId ?? `word:${normalizedAlias(unitLabel ?? '')}`;

/** `amount` in the unit of `target`, or null when nothing certain links the two. */
const inUnitOf = (
	amount: GroceryAmount,
	target: GroceryAmount,
	foodId: string | null,
	{ units, foods }: Measures
): number | null => {
	if (familyOf(amount) === familyOf(target)) return amount.quantity;
	if (amount.unitId === null || target.unitId === null) return null;
	return convertAmount(amount.quantity, amount.unitId, target.unitId, foods[foodId ?? ''], units);
};

/** Weight first, so the same amounts always add up in the same unit, whatever their order. */
const familyRank = ({ unitId }: GroceryAmount): number =>
	unitId === WEIGHT_FAMILY ? 0 : unitId === null ? 2 : 1;

/** Adds up what is certain to be the same thing, and keeps the rest apart. */
export const addAmounts = (
	amounts: readonly GroceryAmount[],
	foodId: string | null,
	measures: Measures
): GroceryAmount[] => {
	const totals: GroceryAmount[] = [];
	const ordered = amounts.toSorted(
		(left, right) =>
			familyRank(left) - familyRank(right) || (familyOf(left) < familyOf(right) ? -1 : 1)
	);
	for (const amount of ordered) {
		if (amount.quantity <= NOTHING) continue;
		const added = totals.map((total) => inUnitOf(amount, total, foodId, measures));
		const index = added.findIndex((quantity) => quantity !== null);
		if (index < 0) totals.push(amount);
		else {
			const total = totals[index]!;
			totals[index] = { ...total, quantity: total.quantity + added[index]! };
		}
	}
	return totals;
};

/** Takes `quantity` of `unit` out of `pool`, its own unit first, and returns what is missing. */
const takeFrom = (
	pool: GroceryAmount[],
	quantity: number,
	unit: GroceryAmount,
	foodId: string | null,
	measures: Measures
): number => {
	let missing = quantity;
	const isOwn = (index: number) => Number(familyOf(pool[index]!) === familyOf(unit));
	for (const index of [...pool.keys()].toSorted((left, right) => isOwn(right) - isOwn(left))) {
		const amount = pool[index]!;
		const available = inUnitOf(amount, unit, foodId, measures) ?? 0;
		const taken = Math.min(available, missing);
		if (taken <= NOTHING) continue;
		missing -= taken;
		pool[index] = { ...amount, quantity: amount.quantity * (1 - taken / available) };
	}
	return missing <= NOTHING ? 0 : missing;
};

const amountOf = ({ quantity, unitId, unitLabel }: GroceryMark): GroceryAmount | null =>
	quantity === null ? null : { quantity, unitId, unitLabel };

const wordsKey = (label: string): string => `words:${normalizedAlias(label)}`;

/** The ID that every device gives the same tick or answer (spec §8.2). */
export const groceryMarkId = (
	householdId: string,
	mark: Pick<
		GroceryMark,
		'mealId' | 'foodId' | 'label' | 'kind' | 'quantity' | 'unitId' | 'unitLabel'
	>
): string =>
	derivedId(
		'grocery-mark',
		householdId,
		mark.mealId,
		mark.foodId ?? wordsKey(mark.label),
		mark.quantity === null ? '' : familyOf(mark),
		mark.kind
	);

/** The first day whose meals can have used some of an amount that someone noted. */
export const mealsNeededSince = ({
	pantry,
	today,
	dateOf
}: Pick<GroceryFacts, 'pantry' | 'today' | 'dateOf'>): string =>
	pantry
		.flatMap(({ countedAt, deletedAt }) =>
			countedAt === null || deletedAt !== null ? [] : dateOf(countedAt)
		)
		.filter((date) => date >= addDays(today, -AMOUNT_HOLDS_DAYS))
		.reduce((first, date) => (date < first ? date : first), today);

interface MealNeed {
	readonly meal: PlannedMeal;
	readonly label: string;
	readonly needed: GroceryAmount | null;
}

/** Everything known about one food, or about one word for an unknown food. */
interface FoodFacts {
	readonly foodId: string | null;
	readonly needs: MealNeed[];
	readonly marks: GroceryMark[];
	readonly items: GroceryItem[];
	readonly pantry: PantryItem[];
}

const isLive = ({ deletedAt }: { readonly deletedAt: string | null }): boolean =>
	deletedAt === null;

const factsByFood = (
	input: GroceryFacts,
	items: readonly GroceryItem[] = []
): Map<string, FoodFacts> => {
	const { measures, mergedFoods } = input;
	const facts = new Map<string, FoodFacts>();
	const factsOf = (foodId: string | null, label: string): FoodFacts => {
		const current = foodId === null ? null : (mergedFoods[foodId] ?? foodId);
		const key = current === null ? wordsKey(label) : `food:${current}`;
		const known = facts.get(key);
		if (known) return known;
		const added = { foodId: current, needs: [], marks: [], items: [], pantry: [] };
		facts.set(key, added);
		return added;
	};
	/** An ingredient can get its food after someone ticked its words. */
	const factsOfWords = new Map<string, FoodFacts>();
	const wordsIn = (mealId: string, label: string) => `${mealId}\u0000${wordsKey(label)}`;
	for (const meal of input.meals) {
		for (const { foodId, label, quantity, unitId, unitLabel } of meal.ingredients) {
			const found = factsOf(foodId, label);
			factsOfWords.set(wordsIn(meal.id, label), found);
			const needed =
				quantity === null
					? null
					: toBaseAmount({ quantity: quantity * meal.scale, unitId, unitLabel }, measures);
			found.needs.push({ meal, label, needed });
		}
	}
	for (const mark of input.marks.filter(isLive)) {
		if (mark.action === 'undone') continue;
		const linked =
			mark.foodId === null ? factsOfWords.get(wordsIn(mark.mealId, mark.label)) : undefined;
		(linked ?? factsOf(mark.foodId, mark.label)).marks.push(mark);
	}
	for (const item of items.filter(isLive)) factsOf(item.foodId, item.label).items.push(item);
	for (const item of input.pantry.filter(isLive)) factsOf(item.foodId, '').pantry.push(item);
	return facts;
};

/** One need for each family of units a meal asks for, earliest meal first. */
const needsPerMeal = (needs: readonly MealNeed[]): MealNeed[] =>
	[...Map.groupBy(needs, ({ meal }) => meal.id).values()]
		.flatMap((ofMeal) => {
			const first = ofMeal[0]!;
			const amounts = ofMeal.flatMap(({ needed }) => needed ?? []);
			// "Salt, to taste" beside "1 tsp salt" asks for nothing more.
			if (amounts.length === 0) return [first];
			return [...Map.groupBy(amounts, familyOf).values()].map((alike) => ({
				...first,
				needed: {
					...alike[0]!,
					quantity: alike.reduce((total, { quantity }) => total + quantity, 0)
				}
			}));
		})
		.toSorted((left, right) => Date.parse(left.meal.date) - Date.parse(right.meal.date));

/*
 * What the records mean. This is the only place that reads them, and `commands.ts` writes them so.
 *
 * - A purchase (`boughtFor`) is all that was bought of a food for one meal, in one unit. Buying more
 *   makes the same record larger. Other units add up beside it.
 * - An answer (`choiceFor`) is about one meal and one unit. The newest counts.
 * - A count (`leftAtHome`) is what was at home at that moment. It replaces every older answer, and
 *   goes down by what later meals use and did not buy.
 */

/**
 * What was bought of a food for one meal, once per unit. There can be more records of it than one: a
 * restored copy has new IDs, and two phones can tick the same thing under two names, before and after
 * its words got their food or the food was merged into another. Nobody can tell that from buying it
 * twice, so the largest counts: asking again is better than coming home with too little.
 */
export const boughtFor = (
	mealId: string,
	marks: readonly GroceryMark[],
	foodId: string | null
): GroceryAmount[] => {
	const amounts = marks.flatMap((mark) => {
		const amount = mark.kind === 'purchase' && mark.mealId === mealId ? amountOf(mark) : null;
		return amount ? [{ amount, name: mark.foodId ?? wordsKey(mark.label) }] : [];
	});
	return [...Map.groupBy(amounts, ({ amount }) => familyOf(amount)).values()].map((alike) => {
		const perName = new Map<string, number>();
		for (const { name, amount } of alike) {
			perName.set(name, Math.max(perName.get(name) ?? 0, amount.quantity));
		}
		const now = perName.get(foodId ?? '') ?? 0;
		const underOldNames = [...perName.values()].reduce((sum, each) => sum + each, 0) - now;
		return { ...alike[0]!.amount, quantity: Math.max(now, underOldNames) };
	});
};

/** What was bought for each need. A purchase stays with its meal, whatever happens to the meal. */
const purchases = (
	needs: readonly MealNeed[],
	marks: readonly GroceryMark[],
	foodId: string | null,
	measures: Measures
): Map<
	MealNeed,
	{ readonly bought: number; readonly unbought: number; readonly done: boolean }
> => {
	const marksByMeal = Map.groupBy(
		marks.filter(({ kind }) => kind === 'purchase'),
		({ mealId }) => mealId
	);
	const pools = new Map<string, GroceryAmount[]>();
	return new Map(
		needs.map((need) => {
			const ofMeal = marksByMeal.get(need.meal.id) ?? [];
			const pool = pools.get(need.meal.id) ?? boughtFor(need.meal.id, ofMeal, foodId);
			pools.set(need.meal.id, pool);
			const quantity = need.needed?.quantity ?? 0;
			const isAll =
				ofMeal.some((mark) => mark.quantity === null) ||
				(need.needed === null && ofMeal.length > 0);
			const unbought =
				isAll || need.needed === null ? 0 : takeFrom(pool, quantity, need.needed, foodId, measures);
			const done = isAll || (need.needed !== null && unbought === 0);
			return [need, { bought: quantity - unbought, unbought, done }];
		})
	);
};

type Purchases = ReturnType<typeof purchases>;

/** What is left of a noted amount, or null when nobody knows how much there is. */
const leftAtHome = (
	{ countedAt, quantity, unitId, foodId, status }: PantryItem,
	needs: readonly MealNeed[],
	bought: Purchases,
	{ today, dateOf, measures }: GroceryFacts
): GroceryAmount[] | null => {
	if (countedAt === null || quantity === null || status === 'out') return null;
	const countedOn = dateOf(countedAt);
	if (countedOn < addDays(today, -AMOUNT_HOLDS_DAYS)) return null;
	const pool = [toBaseAmount({ quantity, unitId }, measures)];
	for (const need of needs) {
		const { date, cookedAt } = need.meal;
		// Nobody has to check in, so a meal counts as eaten once its day has passed.
		const wasEaten = cookedAt !== null || date < today;
		const isSince =
			date > countedOn ||
			(date === countedOn && (cookedAt === null || isAfter(cookedAt, countedAt)));
		if (wasEaten && isSince && need.needed !== null) {
			takeFrom(pool, bought.get(need)!.unbought, need.needed, foodId, measures);
		}
	}
	return pool;
};

/** The latest answer about a need, unless someone said something newer about the food at home. */
const choiceFor = (
	{ meal, needed }: MealNeed,
	marks: readonly GroceryMark[],
	pantry: PantryItem | null
): GroceryMark | null => {
	const hasUnit = ({ unitId, unitLabel }: GroceryMark) => unitId !== null || unitLabel !== null;
	const choice = newestOf(
		marks.filter(
			(mark) =>
				mark.kind === 'choice' &&
				mark.mealId === meal.id &&
				(needed === null || !hasUnit(mark) || familyOf(mark) === familyOf(needed))
		)
	);
	if (choice === null || pantry === null || choice.action === 'removed') return choice;
	const isGone = choice.action === 'home' && pantry.status !== 'have';
	const saidAt = isGone ? pantry.updatedAt : pantry.countedAt;
	return saidAt !== null && isAfter(saidAt, choice.updatedAt) ? null : choice;
};

const isTapWater = (label: string): boolean =>
	TAP_WATER.has(normalizedAlias(label.split(/[,;(]/, 1)[0]!));

const rowOf = (key: string, facts: FoodFacts, input: GroceryListInput): GroceryRow | null => {
	const { today, range, measures, dateOf } = input;
	const { foodId, marks } = facts;
	// Two foods that became one can each have a record. The latest one counts.
	const pantry = newestOf(facts.pantry);
	const allNeeds = needsPerMeal(facts.needs);
	const bought = purchases(allNeeds, marks, foodId, measures);
	const home = pantry && leftAtHome(pantry, allNeeds, bought, input);
	const isAtHome =
		pantry?.status === 'have' && (home === null || home.some(({ quantity }) => quantity > NOTHING));

	const planned = allNeeds
		.filter(({ meal }) => meal.cookedAt === null && meal.date >= today)
		.map((need) => ({
			...need,
			...bought.get(need)!,
			choice: choiceFor(need, marks, pantry)?.action ?? null,
			covered: choiceFor(need, marks, pantry)?.quantity ?? Infinity,
			isInRange: need.meal.date >= range.start && need.meal.date <= range.end
		}));
	const asksToBuy = facts.items.some(({ boughtAt }) => boughtAt === null);
	/** Someone already said that there isn't enough at home for these days. */
	const buysAnyway =
		asksToBuy ||
		planned.some(({ isInRange, choice, done }) => isInRange && choice === 'list' && !done);

	/** What each meal takes of a noted amount at home. */
	const used: { readonly mealId: string; readonly amount: GroceryAmount }[] = [];
	const settle = (need: (typeof planned)[number]): Pick<GroceryNeed, 'status' | 'toBuy'> => {
		const { needed, unbought, done, choice } = need;
		// Bought the part that wasn't at home: that is bought too.
		const covered = { status: need.bought > 0 ? 'bought' : 'home', toBuy: 0 } as const;
		if (done) return { status: 'bought', toBuy: 0 };
		if (choice === 'removed') return { status: 'removed', toBuy: 0 };
		if (choice === 'list') return { status: 'list', toBuy: unbought };
		const isKnown =
			home !== null &&
			needed !== null &&
			home.some((amount) => inUnitOf(amount, needed, foodId, measures) !== null);
		// What an earlier meal uses is not there for a later one, also before the chosen days.
		const missing = isKnown ? takeFrom(home, unbought, needed, foodId, measures) : unbought;
		if (isKnown && need.isInRange && missing < unbought) {
			used.push({
				mealId: need.meal.id,
				amount: { ...needed, quantity: unbought - missing }
			});
		}
		if (choice === 'home' && need.covered >= unbought - NOTHING) return covered;
		if (pantry === null && isTapWater(need.label)) return { status: 'home', toBuy: 0 };
		if (needed === null) return { status: isAtHome ? 'home' : 'list', toBuy: 0 };
		if (isKnown) return missing === 0 ? covered : { status: 'list', toBuy: missing };
		return isAtHome && !buysAnyway
			? { status: 'question', toBuy: 0 }
			: { status: 'list', toBuy: unbought };
	};
	const needs = planned.flatMap((need) => {
		const settled = settle(need);
		return need.isInRange ? [{ ...need, ...settled }] : [];
	});

	// What was bought stays on the list for the rest of the day, so a wrong tick is easy to undo.
	const isToday = (instant: string | null) => instant !== null && dateOf(instant) === today;
	const items = facts.items.filter(({ boughtAt }) => boughtAt === null || isToday(boughtAt));
	const runsLow = pantry !== null && pantry.status !== 'have';
	const has = (status: GroceryStatus) => needs.some((need) => need.status === status);
	const status = has('question')
		? 'question'
		: has('list') || asksToBuy || runsLow
			? 'list'
			: has('bought') || items.length > 0 || isToday(pantry?.boughtAt ?? null)
				? 'bought'
				: has('home')
					? 'home'
					: has('removed')
						? 'removed'
						: null;
	if (status === null) return null;

	/**
	 * What someone who says "yes" has at home covers the days that were answered before too. And beside
	 * "300 g at home" stand all the meals that use it.
	 */
	const usesHome = ({ id }: PlannedMeal) => used.some(({ mealId }) => mealId === id);
	const about = needs.filter(
		({ status: own, meal }) =>
			own === status ||
			(own === 'home' && (status === 'question' || (status === 'list' && usesHome(meal))))
	);
	const neededIn = (read: (need: GroceryNeed) => number): GroceryAmount[] =>
		about.flatMap((need) =>
			need.needed === null
				? []
				: { ...need.needed, quantity: read({ ...need, mealId: need.meal.id }) }
		);
	const itemAmounts = items.flatMap(({ quantity, unitId, boughtAt }) =>
		quantity === null || (boughtAt === null) !== (status === 'list')
			? []
			: toBaseAmount({ quantity, unitId }, measures)
	);
	const meals = new Map(
		about.map(({ meal: { id, title, date } }) => [id, { id, title, date }] as const)
	);
	const purchased = [...meals.keys()].flatMap((mealId) => boughtFor(mealId, marks, foodId));
	const amounts =
		status === 'list'
			? [...neededIn(({ toBuy }) => toBuy), ...itemAmounts]
			: status === 'bought'
				? [...purchased, ...itemAmounts]
				: neededIn(({ unbought }) => unbought);
	return {
		key,
		foodId,
		label: facts.needs[0]?.label ?? facts.items[0]?.label ?? '',
		status,
		amounts: addAmounts(amounts, foodId, measures),
		atHome:
			status === 'list'
				? addAmounts(
						used.map(({ amount }) => amount),
						foodId,
						measures
					)
				: [],
		meals: [...meals.values()],
		needs: needs.map(({ meal, status, needed, bought, toBuy, unbought }) => ({
			mealId: meal.id,
			status,
			needed,
			bought,
			toBuy,
			unbought
		})),
		items,
		pantry,
		runsLow,
		marks,
		isSpare: false
	};
};

/** What was bought for meals that are gone. It stays in sight, so someone can use or freeze it. */
const spareRow = (key: string, facts: FoodFacts, input: GroceryListInput): GroceryRow | null => {
	const oldest = addDays(input.today, -SPARE_FOOD_DAYS);
	const marks = facts.marks.filter(({ kind, mealId, updatedAt }) => {
		const droppedAt = input.droppedMeals.get(mealId);
		if (kind !== 'purchase' || droppedAt === undefined) return false;
		// Someone can shop weeks ahead, or tick something for a meal that a housemate just dropped.
		return [updatedAt, droppedAt].some((at) => at !== null && input.dateOf(at) >= oldest);
	});
	const [first] = marks;
	if (!first) return null;
	return {
		key: `spare:${key}`,
		foodId: facts.foodId,
		label: first.label,
		status: 'bought',
		amounts: addAmounts(
			[...new Set(marks.map(({ mealId }) => mealId))].flatMap((mealId) =>
				boughtFor(mealId, marks, facts.foodId)
			),
			facts.foodId,
			input.measures
		),
		atHome: [],
		meals: [],
		needs: [],
		items: [],
		pantry: newestOf(facts.pantry),
		runsLow: false,
		marks,
		isSpare: true
	};
};

/** Every food that the chosen days, or someone in the household, ask for. In no particular order. */
export const groceryRows = (input: GroceryListInput): GroceryRow[] =>
	[...factsByFood(input, input.items)].flatMap(([key, facts]) =>
		[rowOf(key, facts, input), spareRow(key, facts, input)].filter((row) => row !== null)
	);

export interface PantryView {
	readonly item: PantryItem;
	/** What is left of a noted amount, in the unit someone noted it in. Null when nobody knows. */
	readonly quantity: number | null;
	/** Records of foods that were merged into this one. They go when this one goes. */
	readonly others: readonly PantryItem[];
}

/** What is at home, without the noted amounts that meals have used up since. */
export const pantryView = (facts: GroceryFacts): PantryView[] =>
	[...factsByFood(facts).values()].flatMap(({ foodId, needs, marks, pantry }): PantryView[] => {
		const item = newestOf(pantry);
		if (item === null) return [];
		const others = pantry.filter((other) => other !== item);
		const perMeal = needsPerMeal(needs);
		const bought = purchases(perMeal, marks, foodId, facts.measures);
		const left = leftAtHome(item, perMeal, bought, facts)?.[0];
		if (!left || item.quantity === null) return [{ item, quantity: null, others }];
		const whole = toBaseAmount({ quantity: item.quantity, unitId: item.unitId }, facts.measures);
		const quantity = item.quantity * (left.quantity / whole.quantity);
		return quantity <= NOTHING && item.status === 'have' ? [] : [{ item, quantity, others }];
	});
