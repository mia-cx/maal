<script lang="ts">
	import { untrack } from 'svelte';

	import * as m from '$lib/paraglide/messages';
	import { Button } from '$lib/components/ui/button';
	import CatalogCombobox, { type NewCatalogEntry } from '$lib/components/catalog-combobox.svelte';
	import SearchCombobox from '$lib/components/ui/search-combobox.svelte';
	import type {
		HouseholdTaxonomyEditorView,
		SaveHouseholdDisplayOverridesInput
	} from '$lib/client/taxonomy/display-overrides.js';
	import type { FoodOptions } from '$lib/client/taxonomy/queries.js';
	import {
		TEMPERATURE_FAMILY,
		VOLUME_FAMILY,
		WEIGHT_FAMILY
	} from '$lib/domain/taxonomy/regional-units.js';

	let {
		view,
		foods,
		locale,
		canManageHousehold,
		busy = false,
		onsave,
		onaddname
	}: {
		view: HouseholdTaxonomyEditorView;
		/** Empty until the foods are installed. */
		foods: FoodOptions;
		locale: string;
		canManageHousehold: boolean;
		/** Loading or saving. Nothing can be edited, and no new view is taken in. */
		busy?: boolean;
		onsave: (input: SaveHouseholdDisplayOverridesInput) => void | Promise<void>;
		/** Adds a name for a food or unit, shared or kept in this household. */
		onaddname: (
			target: { kind: 'food' | 'unit'; id: string },
			name: string,
			householdOnly: boolean
		) => Promise<void>;
	} = $props();

	type UnitOverrideRow = { id: string; baseUnit: string; preferredUnitAlias: string };
	type IngredientOverrideRow = {
		id: string;
		baseFood: string;
		preferredFoodAlias: string;
		preferredMeasureUnit: string;
	};

	const cloneUnitRows = (rows: readonly UnitOverrideRow[]): UnitOverrideRow[] =>
		rows.map((row) => ({ ...row }));
	const cloneIngredientRows = (rows: readonly IngredientOverrideRow[]): IngredientOverrideRow[] =>
		rows.map((row) => ({ ...row }));
	const serializeUnitRows = (rows: readonly UnitOverrideRow[]): string =>
		JSON.stringify(
			rows.map(({ baseUnit, preferredUnitAlias }) => ({
				baseUnit: baseUnit.trim(),
				preferredUnitAlias: preferredUnitAlias.trim()
			}))
		);
	const serializeIngredientRows = (rows: readonly IngredientOverrideRow[]): string =>
		JSON.stringify(
			rows.map(({ baseFood, preferredFoodAlias, preferredMeasureUnit }) => ({
				baseFood: baseFood.trim(),
				preferredFoodAlias: preferredFoodAlias.trim(),
				preferredMeasureUnit: preferredMeasureUnit.trim()
			}))
		);

	let nextOverrideRowId = 0;
	let preferredMassUnit = $state('');
	let preferredVolumeUnit = $state('');
	let preferredTemperatureUnit = $state('');
	let unitOverrideRows = $state<UnitOverrideRow[]>([]);
	let ingredientOverrideRows = $state<IngredientOverrideRow[]>([]);

	const current = $derived({
		mass: preferredMassUnit,
		volume: preferredVolumeUnit,
		temperature: preferredTemperatureUnit,
		units: serializeUnitRows(unitOverrideRows),
		ingredients: serializeIngredientRows(ingredientOverrideRows)
	});
	/** What the last view held. A field that differs from it is the person's own edit. */
	let shown = $state({ mass: '', volume: '', temperature: '', units: '[]', ingredients: '[]' });
	const changed = $derived(JSON.stringify(current) !== JSON.stringify(shown));

	/** Follows a new view field by field, and keeps what the person changed. */
	const applyView = ({ displayOverrideRows: rows, unitOptions: options }: typeof view) => {
		const next = {
			mass: rows.preferredMassUnit ?? options.weightPresetOptions[0]?.value ?? '',
			volume: rows.preferredVolumeUnit ?? options.volumePresetOptions[0]?.value ?? '',
			temperature:
				rows.preferredTemperatureUnit ?? options.temperaturePresetOptions[0]?.value ?? '',
			units: serializeUnitRows(rows.unitOverrides),
			ingredients: serializeIngredientRows(rows.ingredientOverrides)
		};
		const before = current;
		if (before.mass === shown.mass) preferredMassUnit = next.mass;
		if (before.volume === shown.volume) preferredVolumeUnit = next.volume;
		if (before.temperature === shown.temperature) preferredTemperatureUnit = next.temperature;
		if (before.units === shown.units) unitOverrideRows = cloneUnitRows(rows.unitOverrides);
		if (before.ingredients === shown.ingredients) {
			ingredientOverrideRows = cloneIngredientRows(rows.ingredientOverrides);
		}
		shown = next;
	};

	$effect(() => {
		if (busy) return;
		const next = view;
		untrack(() => applyView(next));
	});

	const fieldDisabled = $derived(!canManageHousehold || busy);
	const addUnitOverrideRow = () => {
		unitOverrideRows = [
			...unitOverrideRows,
			{ id: `unit-override-new-${nextOverrideRowId++}`, baseUnit: '', preferredUnitAlias: '' }
		];
	};
	const removeUnitOverrideRow = (id: string) => {
		unitOverrideRows = unitOverrideRows.filter((row) => row.id !== id);
	};
	const addIngredientOverrideRow = () => {
		ingredientOverrideRows = [
			...ingredientOverrideRows,
			{
				id: `ingredient-override-new-${nextOverrideRowId++}`,
				baseFood: '',
				preferredFoodAlias: '',
				preferredMeasureUnit: ''
			}
		];
	};
	const removeIngredientOverrideRow = (id: string) => {
		ingredientOverrideRows = ingredientOverrideRows.filter((row) => row.id !== id);
	};
	/** Saves a new name for a food or unit right away, so saving the form finds it. */
	const addNameFor =
		(kind: 'food' | 'unit', id: string) =>
		async ({ name, householdOnly }: NewCatalogEntry): Promise<undefined> => {
			await onaddname({ kind, id }, name, householdOnly);
		};
	const submit = async (event: SubmitEvent) => {
		event.preventDefault();
		await onsave({
			preferredMassUnit,
			preferredVolumeUnit,
			preferredTemperatureUnit,
			unitOverrides: unitOverrideRows,
			ingredientOverrides: ingredientOverrideRows
		});
	};
</script>

<section class="grid gap-4 border-t border-border pt-4" aria-labelledby="aliases-overrides-title">
	<h2 id="aliases-overrides-title" class="text-sm font-medium">
		{m.household_aliases_overrides()}
	</h2>
	<form class="grid gap-5" onsubmit={submit}>
		<fieldset class="grid gap-3">
			<legend class="text-xs font-semibold text-muted-foreground">{m.household_units()}</legend>
			<div class="grid gap-3 md:grid-cols-3">
				<label class="grid min-w-0 gap-1 text-xs font-medium" data-testid="weight-unit">
					{m.household_weight_unit()}
					<CatalogCombobox
						kind="name"
						{locale}
						canKeep
						bind:value={preferredMassUnit}
						options={view.unitOptions.weightPresetOptions}
						disabled={fieldDisabled}
						placeholder={m.household_select_weight_unit()}
						searchPlaceholder={m.household_search_units()}
						onadd={addNameFor('unit', WEIGHT_FAMILY)}
					/>
				</label>
				<label class="grid min-w-0 gap-1 text-xs font-medium">
					{m.household_volume_unit()}
					<CatalogCombobox
						kind="name"
						{locale}
						canKeep
						bind:value={preferredVolumeUnit}
						options={view.unitOptions.volumePresetOptions}
						disabled={fieldDisabled}
						placeholder={m.household_select_volume_unit()}
						searchPlaceholder={m.household_search_units()}
						onadd={addNameFor('unit', VOLUME_FAMILY)}
					/>
				</label>
				<label class="grid min-w-0 gap-1 text-xs font-medium">
					{m.household_temperature_unit()}
					<CatalogCombobox
						kind="name"
						{locale}
						canKeep
						bind:value={preferredTemperatureUnit}
						options={view.unitOptions.temperaturePresetOptions}
						disabled={fieldDisabled}
						placeholder={m.household_select_temperature_unit()}
						searchPlaceholder={m.household_search_units()}
						onadd={addNameFor('unit', TEMPERATURE_FAMILY)}
					/>
				</label>
			</div>

			<div class="grid gap-2">
				{#each unitOverrideRows as override (override.id)}
					<div class="grid gap-2 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] md:items-end">
						<label class="grid min-w-0 gap-1 text-xs font-medium">
							{m.household_base_unit()}
							<SearchCombobox
								bind:value={override.baseUnit}
								options={view.unitOptions.baseUnitOptions}
								disabled={fieldDisabled}
								placeholder={m.household_base_unit_2()}
								searchPlaceholder={m.household_search_units()}
							/>
						</label>
						<label class="grid min-w-0 gap-1 text-xs font-medium">
							{m.household_preferred_alias()}
							<CatalogCombobox
								kind="name"
								{locale}
								canKeep
								bind:value={override.preferredUnitAlias}
								options={view.unitOptions.unitAliasOptions.filter(
									({ of }) => of === override.baseUnit
								)}
								disabled={fieldDisabled}
								placeholder={m.household_alias_placeholder()}
								searchPlaceholder={m.household_search_units()}
								onadd={override.baseUnit ? addNameFor('unit', override.baseUnit) : undefined}
							/>
						</label>
						{#if canManageHousehold}
							<Button
								type="button"
								variant="ghost"
								disabled={busy}
								onclick={() => removeUnitOverrideRow(override.id)}
							>
								{m.menu_remove()}
							</Button>
						{/if}
					</div>
				{/each}
				{#if canManageHousehold}
					<div>
						<Button type="button" variant="outline" disabled={busy} onclick={addUnitOverrideRow}>
							{m.household_add_unit_override()}
						</Button>
					</div>
				{/if}
			</div>
		</fieldset>

		<fieldset class="grid gap-3">
			<legend class="text-xs font-semibold text-muted-foreground">{m.menu_ingredients()}</legend>
			<div class="grid gap-2">
				{#each ingredientOverrideRows as override (override.id)}
					<div
						class="grid gap-2 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] md:items-end"
					>
						<label class="grid min-w-0 gap-1 text-xs font-medium">
							{m.household_base_food()}
							<SearchCombobox
								bind:value={override.baseFood}
								options={foods.foodOptions}
								disabled={fieldDisabled}
								placeholder={m.household_base_food_2()}
								searchPlaceholder={m.household_search_foods()}
							/>
						</label>
						<label class="grid min-w-0 gap-1 text-xs font-medium">
							{m.household_preferred_alias()}
							<CatalogCombobox
								kind="name"
								{locale}
								canKeep
								bind:value={override.preferredFoodAlias}
								options={foods.foodAliasOptions.filter(({ of }) => of === override.baseFood)}
								disabled={fieldDisabled}
								placeholder={m.household_alias_placeholder()}
								searchPlaceholder={m.household_search_foods()}
								onadd={override.baseFood && foods.foodOptions.length > 0
									? addNameFor('food', override.baseFood)
									: undefined}
							/>
						</label>
						<label class="grid min-w-0 gap-1 text-xs font-medium">
							{m.household_measure_unit()}
							<SearchCombobox
								bind:value={override.preferredMeasureUnit}
								options={view.unitOptions.measureUnitOptions}
								disabled={fieldDisabled}
								placeholder={m.household_unit_placeholder()}
								searchPlaceholder={m.household_search_units()}
							/>
						</label>
						{#if canManageHousehold}
							<Button
								type="button"
								variant="ghost"
								disabled={busy}
								onclick={() => removeIngredientOverrideRow(override.id)}
							>
								{m.menu_remove()}
							</Button>
						{/if}
					</div>
				{/each}
				{#if canManageHousehold}
					<div>
						<Button
							type="button"
							variant="outline"
							disabled={busy}
							onclick={addIngredientOverrideRow}
						>
							{m.household_add_ingredient_override()}
						</Button>
					</div>
				{/if}
			</div>
		</fieldset>

		{#if canManageHousehold}
			<div>
				<Button type="submit" disabled={!changed || busy}>{m.household_save_overrides()}</Button>
			</div>
		{/if}
	</form>
</section>
