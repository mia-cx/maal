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
	import { catalogReady, type MaalDatabase } from '$lib/client/local/database.js';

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
	$effect(() =>
		createHouseholdTaxonomyEditorLiveQuery(database, {
			workosUserId,
			householdId,
			locale
		}).subscribe((value) => (view = value))
	);
	$effect(() => {
		const query = createFoodOptionsLiveQuery(database, { workosUserId, householdId, locale });
		let closed = false;
		let unsubscribe = () => {};
		void catalogReady(database).then(() => {
			if (!closed) unsubscribe = query.subscribe((value) => (foods = value));
		});
		return () => {
			closed = true;
			unsubscribe();
		};
	});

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
