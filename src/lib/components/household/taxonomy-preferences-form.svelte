<script lang="ts">
	import { untrack } from 'svelte';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import XIcon from '@lucide/svelte/icons/x';

	import * as m from '$lib/paraglide/messages';
	import { intoView } from '$lib/components/into-view.js';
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
		busy = false,
		saveFailed = false,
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
		/** The last save did not work. What the person chose is still in the fields. */
		saveFailed?: boolean;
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
		disabled={busy}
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
		<!-- While the units install, the fields stand there quietly, without asking for a choice. -->
		<form class="grid gap-8" aria-busy={busy} onsubmit={submit}>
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
							placeholder={busy ? '' : m.household_select_weight_unit()}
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
							placeholder={busy ? '' : m.household_select_volume_unit()}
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
							placeholder={busy ? '' : m.household_select_temperature_unit()}
							searchPlaceholder={m.household_search_units()}
							onadd={addNameFor('unit', TEMPERATURE_FAMILY)}
						/>
					</label>
				</div>

				{#each unitOverrideRows as override (override.id)}
					<!-- Placeholders name empty fields. A filled one speaks for itself: "cup", "kopje". -->
					<div
						class="grid grid-cols-[minmax(0,1fr)_2.75rem] gap-2 @min-[16rem]/group:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.75rem]"
					>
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
							label={m.household_our_name()}
							class="@max-[16rem]/group:order-last"
							options={view.unitOptions.unitAliasOptions.filter(
								({ of }) => of === override.baseUnit
							)}
							disabled={fieldDisabled}
							placeholder={m.household_our_name()}
							searchPlaceholder={m.household_search_units()}
							onadd={override.baseUnit ? addNameFor('unit', override.baseUnit) : undefined}
						/>
						{@render removeButton(() => removeUnitOverrideRow(override.id))}
					</div>
				{/each}
				<Button
					variant="secondary"
					class="justify-self-start"
					disabled={busy}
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
						class="grid grid-cols-[minmax(0,1fr)_2.75rem] gap-2 @min-[16rem]/group:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.75rem] @min-[34rem]/group:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.8fr)_2.75rem]"
					>
						<SearchCombobox
							bind:value={override.baseFood}
							label={m.household_food()}
							class="@min-[16rem]/group:@max-[34rem]/group:col-span-2"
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
							label={m.household_our_name()}
							class="@max-[34rem]/group:order-last @max-[16rem]/group:col-start-1"
							options={foods.foodAliasOptions.filter(({ of }) => of === override.baseFood)}
							disabled={fieldDisabled}
							placeholder={m.household_our_name()}
							searchPlaceholder={m.household_search_foods()}
							onadd={override.baseFood && foods.foodOptions.length > 0
								? addNameFor('food', override.baseFood)
								: undefined}
						/>
						<SearchCombobox
							bind:value={override.preferredMeasureUnit}
							label={m.household_unit()}
							class="@max-[34rem]/group:order-last @max-[16rem]/group:col-start-1"
							options={view.unitOptions.measureUnitOptions}
							disabled={fieldDisabled}
							placeholder={m.household_unit()}
							searchPlaceholder={m.household_search_units()}
						/>
						{@render removeButton(() => removeIngredientOverrideRow(override.id))}
					</div>
				{/each}
				<Button
					variant="secondary"
					class="justify-self-start"
					disabled={busy}
					onclick={addIngredientOverrideRow}
				>
					<PlusIcon />
					{m.household_name_a_food()}
				</Button>
			</fieldset>

			<div class="flex flex-wrap items-center gap-3">
				<Button type="submit" disabled={!changed || busy}>
					{m.household_save_units_and_names()}
				</Button>
				{#if saveFailed}
					<p role="alert" class="text-sm text-destructive" {@attach intoView}>
						Household preferences could not be saved.
					</p>
				{/if}
			</div>
		</form>
	{/if}
</SettingsGroup>
