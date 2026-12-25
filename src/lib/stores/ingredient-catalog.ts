import { Schema } from 'effect';
import { writable } from 'svelte/store';

import { createDecodedLiveQuery } from '$lib/client/local/live-query.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import { activeHouseholdKey, signedOutAuthSlotId } from '$lib/client/local/profiles.js';
import { addFood, addUnit, type UnitSize } from '$lib/client/taxonomy/add-entries.js';
import type { TaxonomyCommandContext } from '$lib/client/taxonomy/commands.js';
import { TaxonomyOptionsSchema } from '$lib/client/taxonomy/display-overrides.js';
import { loadTaxonomyOptions, type TaxonomyOption } from '$lib/client/taxonomy/queries.js';
import { hasCachedPermission } from '$lib/domain/household/permissions.js';

interface NewEntry {
	readonly name: string;
	readonly householdOnly: boolean;
	readonly size: UnitSize | null;
}

/** What the recipe editor suggests for an ingredient, and how it adds what is missing. */
export interface IngredientCatalog {
	readonly locale: string;
	readonly foods: readonly TaxonomyOption[];
	readonly units: readonly TaxonomyOption[];
	readonly sizeUnits: readonly TaxonomyOption[];
	/** Whether the person is in a household that can keep an entry to itself. */
	readonly canKeep: boolean;
	/** Each saves the entry and returns its ID. Null until a profile is open. */
	readonly addFood: ((entry: NewEntry) => Promise<string>) | null;
	readonly addUnit: ((entry: NewEntry) => Promise<string>) | null;
}

const EMPTY: IngredientCatalog = {
	locale: 'en-US',
	foods: [],
	units: [],
	sizeUnits: [],
	canKeep: false,
	addFood: null,
	addUnit: null
};

export const ingredientCatalogStore = writable<IngredientCatalog>(EMPTY);

const ViewSchema = Schema.NullOr(
	Schema.Struct({
		profileId: Schema.String,
		workosUserId: Schema.String,
		householdId: Schema.NullOr(Schema.String),
		locale: Schema.String,
		options: TaxonomyOptionsSchema
	})
);

/** The active profile, the household it can keep entries in, if any, and what it can pick. */
const readView = async (database: MaalDatabase): Promise<unknown> => {
	const activeId = (await database.uiState.get('activeProfileId'))?.value;
	const profile = typeof activeId === 'string' ? await database.profiles.get(activeId) : undefined;
	if (!profile) return null;
	const { profileId, workosUserId } = profile;
	const selected = (await database.uiState.get(activeHouseholdKey(profileId)))?.value;
	const household =
		typeof selected === 'string' ? await database.households.get(selected) : undefined;
	const membership = household
		? await database.memberships
				.where('[householdId+workosUserId]')
				.equals([household.householdId, workosUserId])
				.first()
		: undefined;
	const locale = household?.locale ?? profile.locale;
	return {
		profileId,
		workosUserId,
		// Keeping an entry changes the household. Sync stops for someone who sends what they may not.
		householdId: hasCachedPermission(membership, 'meals:write') ? membership!.householdId : null,
		locale,
		options: await loadTaxonomyOptions(database, {
			workosUserId,
			householdId: household?.householdId ?? '',
			locale
		})
	};
};

/** Keeps the store in step with the active profile and household. Returns how to stop. */
export const bindIngredientCatalog = (database: MaalDatabase): (() => void) => {
	const context = async (profileId: string): Promise<TaxonomyCommandContext> => {
		const slot = await database.authSlots.where('profileId').equals(profileId).first();
		const device = await database.meta.get('deviceId');
		return {
			database,
			authSlotId: slot?.authSlotId ?? signedOutAuthSlotId(profileId),
			originDeviceId: String(device?.value)
		};
	};
	const unsubscribe = createDecodedLiveQuery({
		database,
		schema: ViewSchema,
		initialValue: null,
		query: () => readView(database)
	}).subscribe((view) => {
		if (view === null) {
			ingredientCatalogStore.set(EMPTY);
			return;
		}
		const { profileId, workosUserId, householdId, locale, options } = view;
		const entry = ({ name, householdOnly }: NewEntry) => ({
			name,
			locale,
			submittedByUserId: workosUserId,
			keptBy: householdOnly ? householdId : null
		});
		ingredientCatalogStore.set({
			locale,
			foods: options.foodOptions,
			units: options.ingredientUnitOptions,
			sizeUnits: options.sizeUnitOptions,
			canKeep: householdId !== null,
			addFood: async (added) => addFood(await context(profileId), entry(added)),
			addUnit: async (added) =>
				addUnit(await context(profileId), { ...entry(added), size: added.size })
		});
	});
	return () => {
		unsubscribe();
		ingredientCatalogStore.set(EMPTY);
	};
};
