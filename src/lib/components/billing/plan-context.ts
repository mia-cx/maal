import { getContext, setContext } from 'svelte';

import { resolve } from '$app/paths';
import type { HouseholdPlan } from '$lib/client/household-plan.js';
import type { PlanPlace } from '$lib/domain/billing/plan-places.js';
import * as m from '$lib/paraglide/messages.js';
import { getLocale } from '$lib/paraglide/runtime.js';

const contextKey = Symbol('active-household-plan');
const noPlanKnown = (): HouseholdPlan | null => null;

/** Lets every screen in the app know the open household's plan from its first paint. */
export const provideActivePlan = (plan: () => HouseholdPlan | null): void => {
	setContext(contextKey, plan);
};

/** Call it for the plan. Outside the app, as in the homepage's demo, there is none. */
export const useActivePlan = (): (() => HouseholdPlan | null) =>
	getContext<typeof noPlanKnown | undefined>(contextKey) ?? noPlanKnown;

/** Whether this person has to go without what a plan does for them. */
export const needsPlan = (plan: HouseholdPlan | null): boolean =>
	plan !== null && !plan.hasPlan && !plan.coversMember;

/** Where a household starts and manages its plan. Once it runs, someone goes back to `from`. */
export const planHref = (from: PlanPlace): string => `${resolve('/subscribe')}?from=${from}`;

/** What every way to the plan is called. */
export const planLinkLabel = (plan: HouseholdPlan | null): string =>
	plan?.canStart && plan.trialAvailable ? m.billing_start_trial() : m.billing_see_plans();

/** Who to ask, for a member who can't start a plan. */
export const whoCanStart = ({ managerName }: HouseholdPlan): string =>
	managerName ? m.billing_who_can_start({ name: managerName }) : m.billing_manager_can_start();

const longDate = (date: string): string =>
	new Date(date).toLocaleDateString(getLocale(), { dateStyle: 'long' });

/** How the household's plan stands, in a few words: "Trial until January 27, 2027". */
export const planStatus = ({ capability, planGrant }: HouseholdPlan): string => {
	if (capability?.state === 'enabled') {
		const label =
			capability.stripeStatus === 'trialing' && capability.currentPeriodEnd
				? m.billing_trial_until({ date: longDate(capability.currentPeriodEnd) })
				: m.billing_active();
		return capability.cancelAtPeriodEnd ? `${label} · ${m.billing_cancels_at_period_end()}` : label;
	}
	if (capability?.state === 'grace' && capability.graceUntil) {
		return m.billing_grace_through({ date: longDate(capability.graceUntil) });
	}
	return planGrant ? m.billing_active() : m.billing_no_active_plan();
};
