import { getContext, setContext } from 'svelte';

/** What every card and day needs to know about the board it sits on. */
export type ScheduleContext = {
	/** The current moment. A demo board can live in its own week. */
	now: () => Date;
	/** The board sits in a scrolling page, so a swipe on a card scrolls that page. */
	inPage: boolean;
	/** The meal that was dropped last, so its plate can settle on the table. */
	readonly landedMealId: string | null;
	/** PROTOTYPE: whether the meal being carried can't go on this day. */
	isClosed?: (date: string) => boolean;
	/** PROTOTYPE: dishes to take out of the freezer on this day. */
	takeOut?: (date: string) => string[];
};

const contextKey = Symbol('schedule');
const standalone: ScheduleContext = { now: () => new Date(), inPage: false, landedMealId: null };

export const setScheduleContext = (context: ScheduleContext): ScheduleContext =>
	setContext(contextKey, context);
export const getScheduleContext = (): ScheduleContext =>
	getContext<ScheduleContext | undefined>(contextKey) ?? standalone;
