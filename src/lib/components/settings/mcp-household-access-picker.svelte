<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { Button } from '$lib/components/ui/button';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import * as Command from '$lib/components/ui/command';
	import * as Popover from '$lib/components/ui/popover';
	import * as RadioGroup from '$lib/components/ui/radio-group';
	import type { SettingsHousehold } from '$lib/settings/types';
	import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';

	let {
		mcpKeyHouseholdKind = $bindable<'all' | 'households'>('households'),
		mcpHouseholdPickerOpen = $bindable(false),
		mcpHouseholdQuery = $bindable(''),
		mcpHouseholdPickerLabel,
		filteredMcpHouseholds,
		mcpKeyHouseholdIds,
		toggleMcpHousehold
	}: {
		mcpKeyHouseholdKind: 'all' | 'households';
		mcpHouseholdPickerOpen: boolean;
		mcpHouseholdQuery: string;
		mcpHouseholdPickerLabel: string;
		filteredMcpHouseholds: SettingsHousehold[];
		mcpKeyHouseholdIds: string[];
		toggleMcpHousehold: (householdId: string, checked: boolean) => void;
	} = $props();

	const id = $props.id();
</script>

<div class="grid gap-1.5">
	<span {id} class="text-sm font-semibold">{m.settings_households()}</span>
	<RadioGroup.Root bind:value={mcpKeyHouseholdKind} class="gap-0" aria-labelledby={id}>
		<label class="flex min-h-11 items-center gap-3 text-base">
			<RadioGroup.Item value="all" />
			{m.settings_all_current_and_future_households()}
		</label>
		<label class="flex min-h-11 items-center gap-3 text-base">
			<RadioGroup.Item value="households" />
			{m.settings_selected_households()}
		</label>
	</RadioGroup.Root>
	{#if mcpKeyHouseholdKind === 'households'}
		<Popover.Root bind:open={mcpHouseholdPickerOpen}>
			<Popover.Trigger>
				{#snippet child({ props })}
					<Button
						{...props}
						variant="secondary"
						class="w-full justify-between px-4 text-base font-normal"
					>
						<span class="truncate">{mcpHouseholdPickerLabel}</span>
						<ChevronDownIcon class="text-muted-foreground" />
					</Button>
				{/snippet}
			</Popover.Trigger>
			<Popover.Content align="start" class="w-[var(--bits-popover-anchor-width)] min-w-72 p-0">
				<Command.Root shouldFilter={false}>
					<Command.Input
						bind:value={mcpHouseholdQuery}
						placeholder={m.settings_search_households()}
						aria-label={m.settings_search_households()}
					/>
					<Command.List>
						{#if filteredMcpHouseholds.length === 0}
							<p class="px-4 py-5 text-center text-sm text-muted-foreground">
								{m.settings_no_households_found()}
							</p>
						{/if}
						{#each filteredMcpHouseholds as household (household.id)}
							{@const checked = mcpKeyHouseholdIds.includes(household.id)}
							<Command.Item
								value={household.id}
								onSelect={() => toggleMcpHousehold(household.id, !checked)}
							>
								<Checkbox
									{checked}
									class="pointer-events-none"
									tabindex={-1}
									aria-label={household.name}
								/>
								<span class="truncate">{household.name}</span>
							</Command.Item>
						{/each}
					</Command.List>
				</Command.Root>
			</Popover.Content>
		</Popover.Root>
	{/if}
</div>
