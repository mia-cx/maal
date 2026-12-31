<script lang="ts">
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import * as NativeSelect from '$lib/components/ui/native-select/index.js';
	import * as Popover from '$lib/components/ui/popover/index.js';
	import { amountReader } from '$lib/groceries/amounts.js';
	import * as m from '$lib/paraglide/messages.js';
	import { formatAmount } from '$lib/taxonomy/measures.js';

	/** Asks how much of one food there is. It opens beside the button that asked for it. */
	let {
		anchor,
		title,
		quantity,
		unitId,
		units,
		locale,
		onsave,
		onclear,
		onclose
	}: {
		anchor: HTMLElement | null;
		title: string;
		quantity: number | null;
		unitId: string | null;
		units: readonly { readonly value: string; readonly label: string }[];
		locale: string;
		onsave: (amount: { quantity: number; unitId: string }) => void;
		/** Forgets the amount, where there is one. */
		onclear?: () => void;
		onclose: () => void;
	} = $props();

	const id = $props.id();
	// svelte-ignore state_referenced_locally
	let typed = $state(
		quantity === null ? '' : formatAmount({ quantity, quantityMax: null }, locale)
	);
	// svelte-ignore state_referenced_locally
	let unit = $state(unitId ?? units[0]?.value ?? '');
	const read = $derived(amountReader(locale));
	const amount = $derived(read(typed));

	const save = (event: SubmitEvent) => {
		event.preventDefault();
		if (amount === null) return;
		onsave({ quantity: amount, unitId: unit });
		onclose();
	};
</script>

<Popover.Root bind:open={() => true, (open) => !open && onclose()}>
	<Popover.Content
		customAnchor={anchor}
		align="end"
		class="w-80"
		onCloseAutoFocus={(event) => {
			event.preventDefault();
			anchor?.focus();
		}}
	>
		<form class="grid gap-3" onsubmit={save}>
			<label for={`${id}-amount`} class="font-display text-base leading-snug font-bold break-words"
				>{title}</label
			>
			<div class="flex flex-wrap gap-2">
				<Input
					id={`${id}-amount`}
					bind:value={typed}
					inputmode="decimal"
					autocomplete="off"
					class="min-w-0 flex-[1_1_6rem]"
				/>
				<NativeSelect.Root bind:value={unit} aria-label={m.household_unit()}>
					{#each units as option (option.value)}
						<NativeSelect.Option value={option.value}>{option.label}</NativeSelect.Option>
					{/each}
				</NativeSelect.Root>
			</div>
			<div class="flex flex-wrap justify-end gap-2">
				{#if onclear}
					<Button
						variant="ghost"
						onclick={() => {
							onclear();
							onclose();
						}}>{m.pantry_forget_amount()}</Button
					>
				{/if}
				<Button type="submit" disabled={amount === null}>{m.settings_save()}</Button>
			</div>
		</form>
	</Popover.Content>
</Popover.Root>
