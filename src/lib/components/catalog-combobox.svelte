<script lang="ts" module>
	import type { UnitSize } from '$lib/client/taxonomy/add-entries.js';

	export type NewCatalogEntry = {
		readonly name: string;
		/** Keep the entry in this household instead of sharing it for review. */
		readonly householdOnly: boolean;
		/** How much one of a new unit is, when someone said so. */
		readonly size: UnitSize | null;
	};
</script>

<script lang="ts">
	import InfoIcon from '@lucide/svelte/icons/info';
	import type { ComponentProps } from 'svelte';

	import { intoView } from '$lib/components/into-view.js';
	import { Button } from '$lib/components/ui/button';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import { Input } from '$lib/components/ui/input';
	import * as NativeSelect from '$lib/components/ui/native-select';
	import SearchCombobox, {
		type SearchComboboxOption
	} from '$lib/components/ui/search-combobox.svelte';
	import * as Tooltip from '$lib/components/ui/tooltip';
	import * as m from '$lib/paraglide/messages';
	import { createMeasureReader } from '$lib/taxonomy/reading.js';

	type ComboboxProps = Omit<
		ComponentProps<typeof SearchCombobox>,
		'addLabel' | 'onadd' | 'addOptions' | 'step' | 'onclose'
	>;

	let {
		value = $bindable(''),
		kind,
		locale,
		canKeep,
		sizeUnits = [],
		onadd,
		onchange,
		...rest
	}: ComboboxProps & {
		kind: 'food' | 'unit' | 'name';
		locale: string;
		/** Whether someone is in a household that can keep an entry to itself. */
		canKeep: boolean;
		/** The units a new unit's size can be given in. */
		sizeUnits?: readonly SearchComboboxOption[];
		/** Saves the entry and returns the ID to link, if it has one. Without it, nothing can be added. */
		onadd?: (entry: NewCatalogEntry) => Promise<string | undefined>;
	} = $props();

	const id = $props.id();
	let householdOnly = $state(false);
	let failed = $state(false);
	let saving = $state(false);
	/** A new unit waiting for its size. */
	let pending = $state<{ name: string; text: string } | null>(null);
	let quantity = $state('');
	let sizeUnitId = $state('');
	let showsHelp = $state(false);
	const size = $derived(createMeasureReader([], locale).amountFor(quantity)?.quantity ?? 0);

	const save = async (name: string, text: string, unitSize: UnitSize | null): Promise<boolean> => {
		if (!onadd || saving) return false;
		saving = true;
		failed = false;
		try {
			const added = await onadd({ name, householdOnly: canKeep && householdOnly, size: unitSize });
			value = text;
			onchange?.(text, added);
			pending = null;
			householdOnly = false;
			return true;
		} catch {
			failed = true;
			return false;
		} finally {
			saving = false;
		}
	};
	const add = async (name: string, text: string): Promise<boolean> => {
		if (kind !== 'unit') return save(name, text, null);
		pending = { name, text };
		quantity = '';
		sizeUnitId = sizeUnits[0]?.value ?? '';
		return false;
	};
	const saveUnit = (unitSize: UnitSize | null) =>
		pending ? save(pending.name, pending.text, unitSize) : Promise.resolve(false);
	/**
	 * Tab on the panel's last button goes back to its first field. The panel does that by itself, but
	 * not while a tooltip is open, and this button opens one as soon as it has the focus.
	 */
	const backToStart = (event: KeyboardEvent) => {
		if (event.key !== 'Tab' || event.shiftKey || !(event.target instanceof Element)) return;
		event.preventDefault();
		event.target
			.closest('[data-slot="popover-content"]')
			?.querySelector<HTMLInputElement>('input')
			?.focus();
	};
	const close = () => {
		// Leaving the question open is the same as skipping it. If that can't be saved, the word someone
		// typed still stays in the field.
		const asked = pending;
		if (asked) {
			void saveUnit(null).then((saved) => {
				if (saved) return;
				pending = null;
				failed = false;
				value = asked.text;
				onchange?.(asked.text);
			});
		}
		householdOnly = false;
		failed = false;
	};
</script>

{#snippet options()}
	{#if canKeep}
		<div class="flex items-center gap-3 py-2 pr-2.5 pl-5 text-sm leading-snug">
			<Checkbox
				id={`${id}-keep`}
				bind:checked={householdOnly}
				aria-describedby={`${id}-keep-help`}
			/>
			<label for={`${id}-keep`} class="min-w-0 flex-1">
				{#if kind === 'food'}
					{m.catalog_keep_food()}
				{:else if kind === 'unit'}
					{m.catalog_keep_unit()}
				{:else}
					{m.catalog_keep_name()}
				{/if}
			</label>
			<span id={`${id}-keep-help`} class="sr-only">{m.catalog_keep_help()}</span>
			<Tooltip.Provider delayDuration={0}>
				<Tooltip.Root bind:open={showsHelp} disableCloseOnTriggerClick>
					<Tooltip.Trigger>
						{#snippet child({ props })}
							<Button
								{...props}
								type="button"
								variant="ghost"
								size="icon-sm"
								class="text-muted-foreground"
								aria-label={m.catalog_keep_help_label()}
								onclick={() => (showsHelp = true)}
								onkeydown={backToStart}
							>
								<InfoIcon aria-hidden="true" />
							</Button>
						{/snippet}
					</Tooltip.Trigger>
					<Tooltip.Content>{m.catalog_keep_help()}</Tooltip.Content>
				</Tooltip.Root>
			</Tooltip.Provider>
		</div>
	{/if}
	{#if failed}
		<p role="alert" class="px-5 pb-4 text-sm text-destructive" {@attach intoView}>
			{m.catalog_add_failed()}
		</p>
	{/if}
{/snippet}

{#snippet question(closeList: () => void)}
	{@const answer = async (unitSize: UnitSize | null) => {
		if (await saveUnit(unitSize)) closeList();
	}}
	<form
		onsubmit={(event) => {
			event.preventDefault();
			if (size > 0) void answer({ quantity: size, unitId: sizeUnitId });
		}}
	>
		<div class="grid gap-3 p-5 pb-3">
			<label for={`${id}-size`} class="font-display text-base leading-snug font-bold break-words">
				{m.catalog_unit_size({ unit: pending?.name ?? '' })}
			</label>
			<div class="flex flex-wrap gap-2">
				<Input
					id={`${id}-size`}
					bind:value={quantity}
					inputmode="decimal"
					autocomplete="off"
					autofocus
					class="min-w-0 flex-[1_1_7rem]"
				/>
				<NativeSelect.Root bind:value={sizeUnitId} aria-label={m.household_unit_placeholder()}>
					{#each sizeUnits as unit (unit.value)}
						<NativeSelect.Option value={unit.value}>{unit.label ?? unit.value}</NativeSelect.Option>
					{/each}
				</NativeSelect.Root>
			</div>
			<div class="flex flex-wrap justify-end gap-2">
				<Button type="button" variant="ghost" onclick={() => void answer(null)}>
					{m.catalog_unit_size_skip()}
				</Button>
				<Button type="submit" disabled={!(size > 0) || saving}>
					{m.settings_save()}
				</Button>
			</div>
		</div>
		{@render options()}
	</form>
{/snippet}

<SearchCombobox
	{...rest}
	bind:value
	{onchange}
	addLabel={(name) => m.catalog_add({ name })}
	onadd={onadd && add}
	addOptions={options}
	step={pending ? question : undefined}
	onclose={close}
/>
