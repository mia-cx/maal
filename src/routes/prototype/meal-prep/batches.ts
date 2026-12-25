// PROTOTYPE, throwaway. Cooking once and eating for days, as pure functions over the planned meals.
// Portions without a day are never stored: they are what was made minus what sits on a day, so the
// counts can't disagree. Every change goes through `settle`, which never plans food that isn't there.
import { addDays, dateFromKey, dateKey } from '$lib/components/dashboard/schedule-date';
import { moveMealToDropTarget } from '$lib/components/dashboard/schedule-dnd';
import type { Meal, MealDropTarget } from '$lib/components/dashboard/schedule-types';

export const rules = {
	/** Cooked food keeps this many days in the fridge. Later portions come from the freezer. Not confirmed yet. */
	fridgeDays: 2,
	/** "Fill free days" looks this far past the cooking day. */
	fillDays: 7,
	/** How many people usually eat here. */
	usualPortions: 2
};

const stackPrefix = 'stack:';
let lastId = 0;
/** `crypto.randomUUID` needs https, and the prototype is previewed over http. */
export const freshId = (prefix: string): string => `${prefix}-${(lastId += 1)}`;
export const plus = (key: string, days: number): string => dateKey(addDays(dateFromKey(key), days));
const daysBetween = (from: string, to: string): number =>
	Math.round((dateFromKey(to).getTime() - dateFromKey(from).getTime()) / 86_400_000);
export const weekday = (key: string): string =>
	new Intl.DateTimeFormat('en', { weekday: 'long' }).format(dateFromKey(key));
export const count = (portions: number): string =>
	`${portions} ${portions === 1 ? 'portion' : 'portions'}`;
const list = (words: string[]): string => new Intl.ListFormat('en-GB').format(words);

const portions = (meal: Meal): number => meal.servingsPlanned ?? 0;
const inBatch = (meals: readonly Meal[], id: string) =>
	meals.filter((meal) => meal.batch?.id === id);
export const cookOf = (meals: readonly Meal[], id: string): Meal | undefined =>
	inBatch(meals, id).find((meal) => meal.batch!.role === 'cook');
export const leftoversOf = (meals: readonly Meal[], id: string): Meal[] =>
	inBatch(meals, id)
		.filter((meal) => meal.batch!.role === 'leftover')
		.toSorted((a, b) => a.date!.localeCompare(b.date!));
export const madeBy = (meal: Meal): number => meal.batch?.made ?? portions(meal);
export const waiting = (meals: readonly Meal[], id: string): number =>
	inBatch(meals, id).reduce((left, meal) => left - portions(meal), madeOf(meals, id));
const madeOf = (meals: readonly Meal[], id: string) => {
	const cook = cookOf(meals, id);
	return cook ? madeBy(cook) : 0;
};
export const isFrozen = (cookedOn: string, date: string): boolean =>
	daysBetween(cookedOn, date) > rules.fridgeDays;

const change = (meals: Meal[], id: string, patch: Partial<Meal>): Meal[] =>
	meals.map((meal) => (meal.id === id ? { ...meal, ...patch } : meal));
const remove = (meals: Meal[], ids: string[]): Meal[] =>
	meals.filter((meal) => !ids.includes(meal.id));

/** Takes missing portions from the last open day first, and leaves `keepId` alone as long as it can. */
const settle = (meals: Meal[], batchId: string, keepId?: string): Meal[] => {
	let next = meals;
	for (let short = -waiting(next, batchId); short > 0; short = -waiting(next, batchId)) {
		const open = [cookOf(next, batchId)!, ...leftoversOf(next, batchId)].filter(
			(meal) => !meal.latestCheckIn && portions(meal) > 0
		);
		const from = open.filter((meal) => meal.id !== keepId).at(-1) ?? open.at(-1);
		if (!from) break;
		const left = Math.max(0, portions(from) - short);
		next =
			left === 0 && from.batch!.role === 'leftover'
				? remove(next, [from.id])
				: change(next, from.id, { servingsPlanned: left });
	}
	return next;
};

/** How many portions one cooking session makes. More than tonight's turns the meal into a batch. */
export const setMade = (meals: Meal[], cookId: string, made: number): Meal[] => {
	const cook = meals.find((meal) => meal.id === cookId)!;
	const id = cook.batch?.id ?? cook.id;
	const next = settle(
		change(meals, cookId, { batch: { id, role: 'cook', made: Math.max(1, made) } }),
		id
	);
	const after = cookOf(next, id)!;
	const isBatch = leftoversOf(next, id).length > 0 || portions(after) < madeBy(after);
	return isBatch ? next : change(next, cookId, { batch: undefined });
};

export const setPortions = (meals: Meal[], mealId: string, wanted: number): Meal[] => {
	const meal = meals.find((candidate) => candidate.id === mealId)!;
	if (!meal.batch) return change(meals, mealId, { servingsPlanned: Math.max(0, wanted) });
	const { id, role } = meal.batch;
	if (wanted <= 0 && role === 'leftover') return remove(meals, [mealId]);
	const others = leftoversOf(meals, id)
		.filter((other) => other.id !== mealId && !other.latestCheckIn)
		.reduce((sum, other) => sum + portions(other), 0);
	const reachable = portions(meal) + waiting(meals, id) + others;
	// Eating more on the cooking day than there is means cooking more. A later day can't do that.
	if (role === 'cook' && wanted > reachable) {
		const grown = change(meals, mealId, {
			batch: { ...meal.batch, made: madeBy(meal) + wanted - reachable }
		});
		return settle(change(grown, mealId, { servingsPlanned: wanted }), id, mealId);
	}
	return settle(
		change(meals, mealId, { servingsPlanned: Math.max(0, Math.min(wanted, reachable)) }),
		id,
		mealId
	);
};

/** Puts portions of a batch on a day, on top of any that are already there. */
export const addOn = (meals: Meal[], batchId: string, date: string, amount: number): Meal[] => {
	const cook = cookOf(meals, batchId)!;
	const there = [cook, ...leftoversOf(meals, batchId)].find((meal) => meal.date === date);
	if (there) return setPortions(meals, there.id, portions(there) + amount);
	const { title, image, description, householdTimeZone } = cook;
	const portion: Meal = {
		id: freshId(batchId),
		title,
		image,
		description,
		householdTimeZone,
		date,
		status: 'planned',
		servingsPlanned: amount,
		batch: { id: batchId, role: 'leftover' }
	};
	return settle([...meals, portion], batchId, portion.id);
};

export const isDayFree = (meals: readonly Meal[], date: string): boolean =>
	!meals.some((meal) => meal.date === date && !isCookOnly(meal));
export const isCookOnly = (meal: Meal): boolean =>
	meal.batch?.role === 'cook' && portions(meal) === 0;

/** One tap for someone who can't decide: the usual number of portions on each free day, soonest first. */
export const fillFreeDays = (meals: Meal[], batchId: string, today: string): Meal[] => {
	const cookedOn = cookOf(meals, batchId)?.date;
	if (!cookedOn) return meals;
	let next = meals;
	for (let ahead = 1; ahead <= rules.fillDays; ahead += 1) {
		const date = plus(cookedOn, ahead);
		const left = waiting(next, batchId);
		if (left <= 0) break;
		if (date < today || !isDayFree(next, date)) continue;
		next = addOn(next, batchId, date, Math.min(rules.usualPortions, left));
	}
	return next;
};

export const batchOf = (meal: Meal): string | undefined =>
	meal.id.startsWith(stackPrefix) ? meal.id.slice(stackPrefix.length) : meal.batch?.id;

/** Portions can't be eaten before they are cooked, or in the past. */
export const canDrop = (meals: Meal[], meal: Meal, date: string, today: string): boolean => {
	if (meal.batch?.role !== 'leftover') return true;
	const cookedOn = cookOf(meals, meal.batch.id)?.date;
	return Boolean(cookedOn && date >= cookedOn && date >= today);
};

export const drop = (meals: Meal[], meal: Meal, target: MealDropTarget): Meal[] => {
	const batch = meal.batch;
	if (!batch) return moveMealToDropTarget(meals, meal, target);

	if (batch.role === 'leftover') {
		const stack = meal.id.startsWith(stackPrefix);
		if (target.kind === 'pool') return stack ? meals : remove(meals, [meal.id]);
		if (stack) {
			const amount = Math.min(rules.usualPortions, waiting(meals, batch.id));
			return addOn(meals, batch.id, target.date, amount);
		}
		if (target.date === meal.date) return meals;
		return addOn(remove(meals, [meal.id]), batch.id, target.date, portions(meal));
	}

	// The cooking itself moves. Days that would come before it lose their portions to the tray.
	const moved = moveMealToDropTarget(meals, meal, target);
	const cookedOn = target.kind === 'date' ? target.date : undefined;
	const sameDay = leftoversOf(moved, batch.id).find((portion) => portion.date === cookedOn);
	const early = leftoversOf(moved, batch.id).filter(
		(portion) => !cookedOn || portion.date! <= cookedOn
	);
	const next = remove(
		moved,
		early.map(({ id }) => id)
	);
	return sameDay && portions(meal) === 0
		? change(next, meal.id, { servingsPlanned: portions(sameDay) })
		: next;
};

/** Nothing was cooked: later days open up again, and the dish waits on the tray to be cooked. */
export const skipCooking = (meals: Meal[], cookId: string, reason?: string): Meal[] => {
	const cook = meals.find((meal) => meal.id === cookId)!;
	const again = freshId(cook.id);
	const rest = cook.batch
		? remove(
				meals,
				leftoversOf(meals, cook.batch.id).map(({ id }) => id)
			)
		: meals;
	const skipped = change(rest, cookId, {
		status: 'skipped',
		batch: undefined,
		servingsPlanned: Math.max(1, portions(cook)),
		latestVerdict: 'neutral',
		latestCheckIn: { verdict: 'neutral', reason }
	});
	return [
		...skipped,
		{
			...cook,
			id: again,
			date: undefined,
			time: undefined,
			sortOrder: 0,
			batch: cook.batch && { ...cook.batch, id: again }
		}
	];
};

export type LeftoverOutcome = 'eaten' | 'kept' | 'thrown';
export const checkInLeftover = (
	meals: Meal[],
	mealId: string,
	outcome: LeftoverOutcome,
	amount: number
): Meal[] => {
	if (outcome === 'kept') return remove(meals, [mealId]);
	return change(setPortions(meals, mealId, amount), mealId, {
		status: outcome === 'eaten' ? 'cooked' : 'skipped',
		latestVerdict: 'neutral',
		latestCheckIn: { verdict: 'neutral' }
	});
};

/** What the calendar shows: batches with their stack of undated portions, and freezer marks. */
export const present = (meals: Meal[]): Meal[] => {
	const shown = meals.map((meal): Meal => {
		if (meal.batch?.role !== 'leftover') return meal;
		const cook = cookOf(meals, meal.batch.id);
		const cookedOn = cook?.date;
		const isCooked = cook?.status === 'cooked';
		return {
			...meal,
			batch: {
				...meal.batch,
				cookedOn,
				isCooked,
				frozen: Boolean(cookedOn && isFrozen(cookedOn, meal.date!))
			}
		};
	});
	const stacks = meals.flatMap((cook, index): Meal[] => {
		if (cook.batch?.role !== 'cook' || !cook.date) return [];
		const left = waiting(meals, cook.batch.id);
		if (left <= 0) return [];
		return [
			{
				id: `${stackPrefix}${cook.batch.id}`,
				title: cook.title,
				image: cook.image,
				servingsPlanned: left,
				sortOrder: -1000 + index,
				batch: {
					id: cook.batch.id,
					role: 'leftover',
					cookedOn: cook.date,
					isCooked: cook.status === 'cooked',
					stack: true
				}
			}
		];
	});
	return [...stacks, ...shown];
};

/** The evening before a frozen portion, its dish has to come out of the freezer. */
export const takeOutOn = (meals: Meal[], date: string, today: string): string[] => {
	if (date < today) return [];
	const next = plus(date, 1);
	return present(meals)
		.filter((meal) => meal.date === next && meal.batch?.frozen && !meal.latestCheckIn)
		.map(({ title }) => title);
};

/** Where the portions go once the cooking is done. */
export const storage = (meals: Meal[], batchId: string): string => {
	const cookedOn = cookOf(meals, batchId)?.date;
	if (!cookedOn) return '';
	const later = leftoversOf(meals, batchId);
	const freezer = later
		.filter(({ date }) => isFrozen(cookedOn, date!))
		.reduce((sum, meal) => sum + portions(meal), 0);
	const fridge = later.reduce((sum, meal) => sum + portions(meal), 0) - freezer;
	const places = [
		fridge && `${fridge} in the fridge`,
		freezer && `${freezer} in the freezer`
	].filter(Boolean);
	return places.length ? `Put ${places.join(' and ')}.` : '';
};

/** Says what else changed, so nobody has to look for it. Days in `known` are the ones they just touched. */
export const sideEffects = (
	before: Meal[],
	after: Meal[],
	batchId: string,
	known: (string | undefined)[] = []
): string => {
	const title = [...before, ...after].find((meal) => batchOf(meal) === batchId)?.title ?? '';
	const amounts = (meals: Meal[]) =>
		new Map(leftoversOf(meals, batchId).map((meal) => [meal.date!, portions(meal)]));
	const [was, is] = [amounts(before), amounts(after)];
	const days = (from: Map<string, number>, missing: Map<string, number>) =>
		[...from.keys()].filter((date) => !missing.has(date) && !known.includes(date)).map(weekday);
	const [gone, added] = [days(was, is), days(is, was)];
	const smaller = [...is].filter(
		([date, amount]) => amount < (was.get(date) ?? 0) && !known.includes(date)
	);
	const left = cookOf(after, batchId)?.date ? waiting(after, batchId) : 0;
	return [
		gone.length && `${title} is off ${list(gone)}.`,
		added.length && `${title} is on ${list(added)}.`,
		...smaller.map(([date, amount]) => `${weekday(date)} now has ${count(amount)}.`),
		left > Math.max(0, waiting(before, batchId)) &&
			`${count(left)} ${left === 1 ? 'has' : 'have'} no day yet.`
	]
		.filter(Boolean)
		.join(' ');
};
