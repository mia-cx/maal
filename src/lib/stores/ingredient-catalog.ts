import { Schema } from 'effect';
import { derived, writable, type Readable } from 'svelte/store';

import { catalogReady, unitsReady, type MaalDatabase } from '$lib/client/local/database.js';
import { createDecodedLiveQuery } from '$lib/client/local/live-query.js';
import { activeHouseholdKey, signedOutAuthSlotId } from '$lib/client/local/profiles.js';
import { addFood, addUnit, type UnitSize } from '$lib/client/taxonomy/add-entries.js';
import type { TaxonomyCommandContext } from '$lib/client/taxonomy/commands.js';
import { FoodOptionsSchema, UnitOptionsSchema } from '$lib/client/taxonomy/display-overrides.js';
import {
	loadFoodOptions,
	loadUnitOptions,
	type TaxonomyOption
} from '$lib/client/taxonomy/queries.js';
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
	/**
	 * Each saves the entry and returns its ID. Null until a profile is open and there are foods or
	 * units to pick from: someone could otherwise add "flour" again.
	 */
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

/** Who picks: the active profile, in the household it has open, or '' without one. */
const ReaderSchema = Schema.Struct({
	profileId: Schema.String,
	workosUserId: Schema.String,
	householdId: Schema.String,
	canKeep: Schema.Boolean,
	locale: Schema.String
});
type Reader = typeof ReaderSchema.Type;
const isSameReader = Schema.equivalence(ReaderSchema);

const viewOf = <A>(options: Schema.Schema<A>) =>
	Schema.NullOr(Schema.Struct({ reader: ReaderSchema, options }));
const UnitsViewSchema = viewOf(UnitOptionsSchema);
const FoodsViewSchema = viewOf(FoodOptionsSchema);

const readReader = async (database: MaalDatabase): Promise<Reader | null> => {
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
	return {
		profileId,
		workosUserId,
		householdId: household?.householdId ?? '',
		// Keeping an entry changes the household. Sync stops for someone who sends what they may not.
		canKeep: hasCachedPermission(membership, 'meals:write'),
		locale: household?.locale ?? profile.locale
	};
};

/** Calls `show` with what the active reader can pick, once it is `ready`, and after each change. */
const follow = <A>(
	database: MaalDatabase,
	{
		ready,
		schema,
		load,
		show
	}: {
		ready: (database: MaalDatabase) => Promise<void>;
		schema: Schema.Schema<A | null>;
		load: (database: MaalDatabase, reader: Reader) => Promise<unknown>;
		show: (view: A | null) => void;
	}
): (() => void) => {
	let stopped = false;
	let stop = () => {};
	void ready(database).then(() => {
		if (stopped) return;
		stop = createDecodedLiveQuery<A | null>({
			database,
			schema,
			initialValue: null,
			query: async () => {
				const reader = await readReader(database);
				return reader && { reader, options: await load(database, reader) };
			}
		}).subscribe(show);
	});
	return () => {
		stopped = true;
		stop();
	};
};

const toCatalog = (
	database: MaalDatabase,
	units: typeof UnitsViewSchema.Type,
	foods: typeof FoodsViewSchema.Type
): IngredientCatalog => {
	if (units === null) return EMPTY;
	const { reader, options } = units;
	// After a switch of household, one of the two arrives first.
	const foodOptions =
		foods !== null && isSameReader(foods.reader, reader) ? foods.options.foodOptions : [];
	const context = async (): Promise<TaxonomyCommandContext> => {
		const slot = await database.authSlots.where('profileId').equals(reader.profileId).first();
		const device = await database.meta.get('deviceId');
		return {
			database,
			authSlotId: slot?.authSlotId ?? signedOutAuthSlotId(reader.profileId),
			originDeviceId: String(device?.value)
		};
	};
	const entry = ({ name, householdOnly }: NewEntry) => ({
		name,
		locale: reader.locale,
		submittedByUserId: reader.workosUserId,
		keptBy: householdOnly && reader.canKeep ? reader.householdId : null
	});
	return {
		locale: reader.locale,
		foods: foodOptions,
		units: options.ingredientUnitOptions,
		sizeUnits: options.sizeUnitOptions,
		canKeep: reader.canKeep,
		addFood:
			foodOptions.length === 0 ? null : async (added) => addFood(await context(), entry(added)),
		addUnit:
			options.ingredientUnitOptions.length === 0
				? null
				: async (added) => addUnit(await context(), { ...entry(added), size: added.size })
	};
};

const boundDatabase = writable<MaalDatabase | null>(null);

/**
 * Follows the active profile and household of the bound database. It reads the whole catalog, so it
 * does so only while an editor subscribes. The units come first, because the foods can take seconds
 * to install.
 */
export const ingredientCatalogStore: Readable<IngredientCatalog> = derived(
	boundDatabase,
	(database, set) => {
		set(EMPTY);
		if (database === null) return;
		let units: typeof UnitsViewSchema.Type = null;
		let foods: typeof FoodsViewSchema.Type = null;
		const show = () => set(toCatalog(database, units, foods));
		const stopUnits = follow(database, {
			ready: unitsReady,
			schema: UnitsViewSchema,
			load: loadUnitOptions,
			show: (view) => {
				units = view;
				show();
			}
		});
		const stopFoods = follow(database, {
			ready: catalogReady,
			schema: FoodsViewSchema,
			load: loadFoodOptions,
			show: (view) => {
				foods = view;
				show();
			}
		});
		return () => {
			stopUnits();
			stopFoods();
		};
	},
	EMPTY
);

/** Points the store at an open database. Returns how to let go of it. */
export const bindIngredientCatalog = (database: MaalDatabase): (() => void) => {
	boundDatabase.set(database);
	return () => boundDatabase.update((bound) => (bound === database ? null : bound));
};
