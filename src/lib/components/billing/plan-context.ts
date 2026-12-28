import { getContext, setContext } from 'svelte';

import { resolve } from '$app/paths';
import type { HouseholdPlan } from '$lib/client/household-plan.js';
import * as m from '$lib/paraglide/messages.js';

const contextKey = Symbol('active-household-plan');
const noPlanKnown = (): HouseholdPlan | null => null;

/** Lets every screen in the app know the open household's plan from its first paint. */
export const provideActivePlan = (plan: () => HouseholdPlan | null): void => {
	setContext(contextKey, plan);
};

/** Call it for the plan. Outside the app, as in the homepage's demo, there is none. */
export const useActivePlan = (): (() => HouseholdPlan | null) =>
	getContext<typeof noPlanKnown | undefined>(contextKey) ?? noPlanKnown;

/** Where a household starts and manages its plan. */
export const planHref = (): string => resolve('/household#plan');

/** What every way to the plan is called. */
export const planLinkLabel = (plan: HouseholdPlan | null): string =>
	plan?.canStart && plan.trialAvailable ? m.billing_start_trial() : m.billing_see_plans();

/** Who to ask, for a member who can't start a plan. */
export const whoCanStart = ({ managerName }: HouseholdPlan): string =>
	managerName ? m.billing_who_can_start({ name: managerName }) : m.billing_manager_can_start();
