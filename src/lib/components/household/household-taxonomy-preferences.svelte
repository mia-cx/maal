<script lang="ts">
	import {
		addName,
		createFoodOptionsLiveQuery,
		createHouseholdTaxonomyEditorLiveQuery,
		emptyFoodOptions,
		emptyHouseholdTaxonomyEditorView,
		saveHouseholdDisplayOverrides,
		type FoodOptions,
		type HouseholdTaxonomyEditorView,
		type SaveHouseholdDisplayOverridesInput
	} from '$lib/client/taxonomy/index.js';
	import { catalogReady, unitsReady, type MaalDatabase } from '$lib/client/local/database.js';
	import { subscribeWhenReady } from '$lib/client/local/live-query.js';

	import TaxonomyPreferencesForm from './taxonomy-preferences-form.svelte';

	let {
		database,
		authSlotId,
		originDeviceId,
		workosUserId,
		householdId,
		locale,
		canManageHousehold,
		onerror
	}: {
		database: MaalDatabase;
		authSlotId: string;
		originDeviceId: string;
		workosUserId: string;
		householdId: string;
		locale: string;
		canManageHousehold: boolean;
		onerror?: (error: unknown) => void;
	} = $props();

	let view = $state.raw<HouseholdTaxonomyEditorView>(emptyHouseholdTaxonomyEditorView());
	let foods = $state.raw<FoodOptions>(emptyFoodOptions());
	let saving = $state(false);
	// The units install in batches. All of them come first, or the form would open with an empty field.
	$effect(() =>
		subscribeWhenReady(
			unitsReady(database),
			createHouseholdTaxonomyEditorLiveQuery(database, { workosUserId, householdId, locale }),
			(value) => (view = value)
		)
	);
	$effect(() =>
		subscribeWhenReady(
			catalogReady(database),
			createFoodOptionsLiveQuery(database, { workosUserId, householdId, locale }),
			(value) => (foods = value)
		)
	);

	const save = async (input: SaveHouseholdDisplayOverridesInput) => {
		saving = true;
		try {
			await saveHouseholdDisplayOverrides(
				{ database, authSlotId, originDeviceId },
				{ workosUserId, householdId, locale },
				input
			);
		} catch (error) {
			onerror?.(error);
		} finally {
			saving = false;
		}
	};
</script>

<TaxonomyPreferencesForm
	{view}
	{foods}
	{locale}
	{canManageHousehold}
	{saving}
	onsave={save}
	onaddname={(target, name, householdOnly) =>
		addName(
			{ database, authSlotId, originDeviceId },
			{
				target,
				name,
				locale,
				submittedByUserId: workosUserId,
				keptBy: householdOnly ? householdId : null
			}
		)}
/>
