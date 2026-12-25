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
		canManageHousehold
	}: {
		database: MaalDatabase;
		authSlotId: string;
		originDeviceId: string;
		workosUserId: string;
		householdId: string;
		locale: string;
		canManageHousehold: boolean;
	} = $props();

	let view = $state.raw<HouseholdTaxonomyEditorView>(emptyHouseholdTaxonomyEditorView());
	let foods = $state.raw<FoodOptions>(emptyFoodOptions());
	let saving = $state(false);
	let saveFailed = $state(false);
	/**
	 * Every installed device has units to choose from. An earlier edit would save a list without the
	 * household's own overrides, which deletes them, or add a name for a unit that already has it.
	 */
	const loaded = $derived(view.unitOptions.temperaturePresetOptions.length > 0);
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
		saveFailed = false;
		try {
			await saveHouseholdDisplayOverrides(
				{ database, authSlotId, originDeviceId },
				{ workosUserId, householdId, locale },
				input
			);
		} catch (error) {
			console.error('Failed to save units and names', error);
			saveFailed = true;
		} finally {
			saving = false;
		}
	};
</script>

<!-- Overrides belong to one household in one language, so unsaved ones never carry over to another. -->
{#key `${householdId} ${locale}`}
	<TaxonomyPreferencesForm
		{view}
		{foods}
		{locale}
		{canManageHousehold}
		busy={saving || !loaded}
		{saveFailed}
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
{/key}
