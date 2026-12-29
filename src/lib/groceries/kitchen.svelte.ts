/** What the grocery list and the pantry are worked out from, live from this device. */
import { liveQuery } from 'dexie';
import { Schema } from 'effect';

import type { GroceryCommandContext } from '$lib/client/groceries/commands.js';
import {
	firstMealDay,
	readGroceryFoods,
	readGroceryRecords,
	readPantry,
	readPlannedMeals,
	type GroceryFoods,
	type GroceryRange,
	type GroceryRecords
} from '$lib/client/groceries/queries.js';
import { getBrowserDatabase } from '$lib/client/local/browser.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import { activeHouseholdKey, signedOutAuthSlotId } from '$lib/client/local/profiles.js';
import { createTaxonomyPreferencesLiveQuery } from '$lib/client/taxonomy/live.js';
import { everyMinute } from '$lib/components/dashboard/every-minute.js';
import { DomainIdSchema } from '$lib/domain/contracts/primitives.js';
import type { GroceryListInput, PlannedMeal } from '$lib/domain/groceries/list.js';
import type { Household } from '$lib/domain/household/contracts.js';
import {
	hasCachedPermission,
	householdWritePermission
} from '$lib/domain/household/permissions.js';
import { localDateOf } from '$lib/domain/meals/recipe-following.js';
import * as m from '$lib/paraglide/messages.js';
import { emptyTaxonomyPreferences } from '$lib/taxonomy/empty-preferences.js';
import type { EffectiveTaxonomyPreferences } from '$lib/taxonomy/preferences.js';

import { todayIn } from './range.js';
import type { GroceryWords } from './wording.js';

export interface KitchenView {
	readonly profileId: string;
	readonly userId: string;
	readonly householdId: string;
	readonly locale: string;
	readonly timeZone: string;
	readonly weekStartsOn: Household['weekStartsOn'];
	readonly defaultServings: number;
	/** Someone who may only look sees the same list, without anything to tap. */
	readonly readOnly: boolean;
}

const readView = async (database: MaalDatabase): Promise<KitchenView | null> => {
	const profileId = (await database.uiState.get('activeProfileId'))?.value;
	const profile = typeof profileId === 'string' ? await database.profiles.get(profileId) : null;
	if (!profile) return null;
	const householdId = (await database.uiState.get(activeHouseholdKey(profile.profileId)))?.value;
	const household =
		typeof householdId === 'string' ? await database.households.get(householdId) : null;
	if (!household) return null;
	const membership = await database.memberships
		.where('[householdId+workosUserId]')
		.equals([household.householdId, profile.workosUserId])
		.first();
	return {
		profileId: profile.profileId,
		userId: profile.workosUserId,
		householdId: household.householdId,
		locale: household.locale,
		timeZone: household.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
		weekStartsOn: household.weekStartsOn,
		defaultServings: household.defaultPlannedYield,
		readOnly: !hasCachedPermission(membership, householdWritePermission('groceryItem'))
	};
};

/** Everything but the days and what was dropped, for whoever works something out from it. */
export type KitchenFacts = Omit<GroceryListInput, 'range'>;

/**
 * Make it while a component starts, with the days it is about: the reads stop with the component. The
 * reads are apart, so that a tick reads the ticks again and not weeks of meals.
 */
export class Kitchen {
	database = $state.raw<MaalDatabase | null>(null);
	/** Null without someone in a household, once `wasRead`. */
	view = $state.raw<KitchenView | null>(null);
	wasRead = $state(false);
	error = $state<string | null>(null);

	/** The first day whose meals matter: earlier ones can have used some of what is at home. */
	#firstDay = $state<string | null>(null);
	#meals = $state.raw<{ readonly range: GroceryRange; readonly meals: PlannedMeal[] } | null>(null);
	#records = $state.raw<GroceryRecords | null>(null);
	#foods = $state.raw<GroceryFoods | null>(null);
	#preferences = $state.raw<EffectiveTaxonomyPreferences | null>(null);

	/** The household's date. It changes at midnight, also on a page that stays open. */
	readonly today = $derived.by(() => {
		everyMinute();
		return todayIn(this.view?.timeZone ?? null);
	});
	readonly words = $derived<GroceryWords | null>(
		this.#foods && this.#preferences
			? { names: this.#foods.names, preferences: this.#preferences }
			: null
	);
	/** Null until everything is read. */
	readonly facts = $derived.by((): (KitchenFacts & { readonly range: GroceryRange }) | null => {
		if (!this.view || !this.#meals || !this.#records || !this.#foods || !this.#preferences) {
			return null;
		}
		const { timeZone } = this.view;
		return {
			...this.#records,
			today: this.today,
			range: this.#meals.range,
			meals: this.#meals.meals,
			measures: this.#preferences,
			mergedFoods: this.#foods.merged,
			dateOf: (instant) => localDateOf(instant, timeZone)
		};
	});

	constructor(rangeOf: () => GroceryRange | null, onrecords?: () => void) {
		const failed = () => (this.error = m.grocery_not_read());
		const follow = <A>(read: () => Promise<A>, show: (value: A) => void) => {
			const subscription = liveQuery(read).subscribe({ next: show, error: failed });
			return () => subscription.unsubscribe();
		};
		$effect(() => {
			void getBrowserDatabase().then(
				(opened) => (this.database = opened),
				() => (this.error = m.billing_local_data_unavailable())
			);
		});
		$effect(() => {
			const { database } = this;
			if (!database) return;
			return follow(
				() => readView(database),
				(view) => {
					// The same view again would start every other read over.
					if (JSON.stringify(view) !== JSON.stringify(this.view)) this.view = view;
					this.wasRead = true;
				}
			);
		});
		const householdId = $derived(this.view?.householdId ?? null);
		// Nothing of one household shows while another is read.
		$effect(() => {
			void householdId;
			this.#meals = null;
			this.#records = null;
		});
		const reader = $derived(
			this.view && {
				workosUserId: this.view.userId,
				householdId: this.view.householdId,
				locale: this.view.locale
			}
		);
		$effect(() => {
			const { database } = this;
			const params = reader;
			if (!database || !params) return;
			this.#foods = null;
			this.#preferences = null;
			const stopFoods = follow(
				() => readGroceryFoods(database, params),
				(foods) => (this.#foods = foods)
			);
			// It answers once at once, with a value that stands for "not read yet".
			let wasAnswered = false;
			const stopPreferences = createTaxonomyPreferencesLiveQuery(database, params, () => {
				this.#preferences ??= emptyTaxonomyPreferences(params.locale);
			}).subscribe((preferences) => {
				if (wasAnswered) this.#preferences = preferences;
				wasAnswered = true;
			});
			return () => {
				stopFoods();
				stopPreferences();
			};
		});
		// Only the day matters to the meals, so a food that runs low doesn't read them again.
		$effect(() => {
			const { database, today } = this;
			const id = householdId;
			const range = rangeOf();
			const timeZone = this.view?.timeZone ?? null;
			if (!database || !id || !range) return;
			return follow(
				() => readPantry(database, id),
				(pantry) => {
					this.#firstDay = firstMealDay(
						{ pantry, today, dateOf: (instant) => localDateOf(instant, timeZone) },
						range
					);
				}
			);
		});
		$effect(() => {
			const { database } = this;
			const id = householdId;
			const range = rangeOf();
			const start = this.#firstDay;
			if (!database || !id || !range || !start) return;
			return follow(
				() => readPlannedMeals(database, id, { start, end: range.end }),
				(meals) => (this.#meals = { range, meals })
			);
		});
		$effect(() => {
			const { database, today } = this;
			const id = householdId;
			const meals = this.#meals?.meals;
			if (!database || !id || !meals) return;
			return follow(
				() => readGroceryRecords(database, id, { meals, today }),
				(records) => {
					this.#records = records;
					onrecords?.();
				}
			);
		});
	}

	/** Who saves something, and on which device. */
	readonly open = async (): Promise<{
		database: MaalDatabase;
		context: GroceryCommandContext;
	}> => {
		const { database, view } = this;
		if (!database || !view) throw new Error('Choose a local household first.');
		const slot = await database.authSlots.where('profileId').equals(view.profileId).first();
		const device = await database.meta.get('deviceId');
		return {
			database,
			context: {
				authSlotId: slot?.authSlotId ?? signedOutAuthSlotId(view.profileId),
				householdId: view.householdId,
				originDeviceId: Schema.decodeUnknownSync(DomainIdSchema)(device?.value)
			}
		};
	};
}
