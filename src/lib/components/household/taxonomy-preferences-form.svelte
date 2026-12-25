<script lang="ts">
	import PlusIcon from '@lucide/svelte/icons/plus';
	import XIcon from '@lucide/svelte/icons/x';

	import * as m from '$lib/paraglide/messages';
	import SettingsFacts from '$lib/components/settings-facts.svelte';
	import SettingsGroup from '$lib/components/settings-group.svelte';
	import { Button } from '$lib/components/ui/button';
	import CatalogCombobox, { type NewCatalogEntry } from '$lib/components/catalog-combobox.svelte';
	import SearchCombobox, {
		type SearchComboboxOption
	} from '$lib/components/ui/search-combobox.svelte';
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
		saving = false,
		onsave,
		onaddname
	}: {
		view: HouseholdTaxonomyEditorView;
		/** Empty until the foods are installed. */
		foods: FoodOptions;
		locale: string;
		canManageHousehold: boolean;
		saving?: boolean;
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
	let appliedRows = '';
	let preferredMassUnit = $state('');
	let preferredVolumeUnit = $state('');
	let preferredTemperatureUnit = $state('');
	let unitOverrideRows = $state<UnitOverrideRow[]>([]);
	let ingredientOverrideRows = $state<IngredientOverrideRow[]>([]);
	let initialValues = $state('');

	const serializeValues = (
		mass: string,
		volume: string,
		temperature: string,
		units: readonly UnitOverrideRow[],
		ingredients: readonly IngredientOverrideRow[]
	) =>
		JSON.stringify({
			mass,
			volume,
			temperature,
			units: serializeUnitRows(units),
			ingredients: serializeIngredientRows(ingredients)
		});
	const currentValues = () =>
		serializeValues(
			preferredMassUnit,
			preferredVolumeUnit,
			preferredTemperatureUnit,
			unitOverrideRows,
			ingredientOverrideRows
		);
	const changed = $derived(currentValues() !== initialValues);
	const applyView = (nextView: HouseholdTaxonomyEditorView) => {
		const { displayOverrideRows: rows, unitOptions: options } = nextView;
		const persisted = serializeValues(
			rows.preferredMassUnit ?? '',
			rows.preferredVolumeUnit ?? '',
			rows.preferredTemperatureUnit ?? '',
			rows.unitOverrides,
			rows.ingredientOverrides
		);
		if (persisted === appliedRows && changed) return;
		appliedRows = persisted;
		const mass = rows.preferredMassUnit ?? options.weightPresetOptions[0]?.value ?? '';
		const volume = rows.preferredVolumeUnit ?? options.volumePresetOptions[0]?.value ?? '';
		const temperature =
			rows.preferredTemperatureUnit ?? options.temperaturePresetOptions[0]?.value ?? '';
		const incoming = serializeValues(
			mass,
			volume,
			temperature,
			rows.unitOverrides,
			rows.ingredientOverrides
		);
		if (incoming === initialValues) return;
		preferredMassUnit = mass;
		preferredVolumeUnit = volume;
		preferredTemperatureUnit = temperature;
		unitOverrideRows = cloneUnitRows(rows.unitOverrides);
		ingredientOverrideRows = cloneIngredientRows(rows.ingredientOverrides);
		initialValues = incoming;
	};

	$effect(() => {
		if (!saving) applyView(view);
	});

	const fieldDisabled = $derived(!canManageHousehold || saving);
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
	const labelIn = (options: readonly SearchComboboxOption[], value: string): string =>
		options.find((option) => option.value === value)?.label ?? value;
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

{#snippet removeButton(remove: () => void)}
	<Button
		variant="ghost"
		size="icon"
		class="text-muted-foreground"
		disabled={saving}
		aria-label={m.menu_remove()}
		title={m.menu_remove()}
		onclick={remove}
	>
		<XIcon />
	</Button>
{/snippet}

<SettingsGroup title={m.household_units_and_names()}>
	{#if !canManageHousehold}
		<SettingsFacts
			facts={[
				{ label: m.household_weight_unit(), value: preferredMassUnit },
				{ label: m.household_volume_unit(), value: preferredVolumeUnit },
				{ label: m.household_temperature_unit(), value: preferredTemperatureUnit },
				...unitOverrideRows.map((row) => ({
					label: labelIn(view.unitOptions.baseUnitOptions, row.baseUnit),
					value: row.preferredUnitAlias
				})),
				...ingredientOverrideRows.map((row) => ({
					label: labelIn(foods.foodOptions, row.baseFood),
					value: [row.preferredFoodAlias, row.preferredMeasureUnit].filter(Boolean).join(' · ')
				}))
			]}
		/>
	{:else}
		<form class="grid gap-8" onsubmit={submit}>
			<fieldset class="grid gap-4">
				<legend class="sr-only">{m.household_units()}</legend>
				<div class="grid gap-3 @min-[34rem]/group:grid-cols-3">
					<label class="grid min-w-0 gap-1.5 text-sm font-semibold" data-testid="weight-unit">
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
					<label class="grid min-w-0 gap-1.5 text-sm font-semibold">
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
					<label class="grid min-w-0 gap-1.5 text-sm font-semibold">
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

				{#each unitOverrideRows as override (override.id)}
					<!-- Placeholders name empty fields. A filled one speaks for itself: "cup", "kopje". -->
					<div class="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.75rem] gap-2">
						<SearchCombobox
							bind:value={override.baseUnit}
							label={m.household_unit()}
							options={view.unitOptions.baseUnitOptions}
							disabled={fieldDisabled}
							placeholder={m.household_unit()}
							searchPlaceholder={m.household_search_units()}
						/>
						<CatalogCombobox
							kind="name"
							{locale}
							canKeep
							bind:value={override.preferredUnitAlias}
							label={m.household_your_name()}
							options={view.unitOptions.unitAliasOptions.filter(
								({ of }) => of === override.baseUnit
							)}
							disabled={fieldDisabled}
							placeholder={m.household_your_name()}
							searchPlaceholder={m.household_search_units()}
							onadd={override.baseUnit ? addNameFor('unit', override.baseUnit) : undefined}
						/>
						{@render removeButton(() => removeUnitOverrideRow(override.id))}
					</div>
				{/each}
				<Button
					variant="secondary"
					class="justify-self-start"
					disabled={saving}
					onclick={addUnitOverrideRow}
				>
					<PlusIcon />
					{m.household_name_a_unit()}
				</Button>
			</fieldset>

			<fieldset class="grid gap-4">
				<legend class="sr-only">{m.menu_ingredients()}</legend>
				{#each ingredientOverrideRows as override (override.id)}
					<div
						class="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.75rem] gap-2 @min-[34rem]/group:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.7fr)_2.75rem]"
					>
						<SearchCombobox
							bind:value={override.baseFood}
							label={m.household_food()}
							class="@max-[34rem]/group:col-span-2"
							options={foods.foodOptions}
							disabled={fieldDisabled}
							placeholder={m.household_food()}
							searchPlaceholder={m.household_search_foods()}
						/>
						<CatalogCombobox
							kind="name"
							{locale}
							canKeep
							bind:value={override.preferredFoodAlias}
							label={m.household_your_name()}
							class="@max-[34rem]/group:order-last"
							options={foods.foodAliasOptions.filter(({ of }) => of === override.baseFood)}
							disabled={fieldDisabled}
							placeholder={m.household_your_name()}
							searchPlaceholder={m.household_search_foods()}
							onadd={override.baseFood && foods.foodOptions.length > 0
								? addNameFor('food', override.baseFood)
								: undefined}
						/>
						<SearchCombobox
							bind:value={override.preferredMeasureUnit}
							label={m.household_measure_in()}
							class="@max-[34rem]/group:order-last"
							options={view.unitOptions.measureUnitOptions}
							disabled={fieldDisabled}
							placeholder={m.household_measure_in()}
							searchPlaceholder={m.household_search_units()}
						/>
						{@render removeButton(() => removeIngredientOverrideRow(override.id))}
					</div>
				{/each}
				<Button
					variant="secondary"
					class="justify-self-start"
					disabled={saving}
					onclick={addIngredientOverrideRow}
				>
					<PlusIcon />
					{m.household_name_a_food()}
				</Button>
			</fieldset>

			<Button type="submit" class="justify-self-start" disabled={!changed || saving}>
				{m.household_save_units_and_names()}
			</Button>
		</form>
	{/if}
</SettingsGroup>
