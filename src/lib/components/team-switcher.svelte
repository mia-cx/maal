<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { liveQuery } from 'dexie';
	import { onMount } from 'svelte';
	import CheckIcon from '@lucide/svelte/icons/check';
	import ChevronsUpDownIcon from '@lucide/svelte/icons/chevrons-up-down';
	import PlusIcon from '@lucide/svelte/icons/plus';

	import * as m from '$lib/paraglide/messages';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import {
		activeHouseholdKey,
		listHouseholdsForProfile,
		setActiveHousehold,
		type ProfileHouseholdView
	} from '$lib/client/local/index.js';
	import { HomeIcon } from '$lib/components/icons/solar-outline';
	import { intoView } from '$lib/components/into-view.js';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu/index.js';
	import * as Sidebar from '$lib/components/ui/sidebar/index.js';
	import { useSidebar } from '$lib/components/ui/sidebar/index.js';

	let { database, label = m.settings_households() }: { database: MaalDatabase; label?: string } =
		$props();
	const sidebar = useSidebar();
	let households = $state<readonly ProfileHouseholdView[]>([]);
	let activeProfileId = $state<string | null>(null);
	let activeHouseholdId = $state<string | null>(null);
	let menuOpen = $state(false);
	let failedHouseholdId = $state<string | null>(null);

	const activeView = $derived(
		households.find(({ household }) => household.householdId === activeHouseholdId) ??
			households[0] ??
			null
	);
	const householdName = $derived(activeView?.household.name ?? m.household_none());
	const householdMeta = $derived(
		activeView?.detached
			? m.app_household_copy()
			: activeView
				? m.app_household()
				: m.app_create_household()
	);

	onMount(() => {
		const subscription = liveQuery(async () => {
			const activeProfile = await database.uiState.get('activeProfileId');
			const profileId = typeof activeProfile?.value === 'string' ? activeProfile.value : null;
			if (!profileId) return { profileId: null, activeHouseholdId: null, households: [] };
			const activeHousehold = await database.uiState.get(activeHouseholdKey(profileId));
			return {
				profileId,
				activeHouseholdId:
					typeof activeHousehold?.value === 'string' ? activeHousehold.value : null,
				households: await listHouseholdsForProfile(database, profileId)
			};
		}).subscribe((value) => {
			activeProfileId = value.profileId;
			activeHouseholdId = value.activeHouseholdId;
			households = value.households;
		});
		return () => subscription.unsubscribe();
	});

	/** The menu stays open until this worked, so a failure shows at the household someone just chose. */
	const switchHousehold = async (householdId: string) => {
		if (!activeProfileId || householdId === activeHouseholdId) return;
		failedHouseholdId = null;
		try {
			await setActiveHousehold(database, activeProfileId, householdId);
			menuOpen = false;
		} catch {
			failedHouseholdId = householdId;
		}
	};
</script>

<Sidebar.Menu>
	<Sidebar.MenuItem>
		<DropdownMenu.Root bind:open={menuOpen} onOpenChange={() => (failedHouseholdId = null)}>
			<DropdownMenu.Trigger>
				{#snippet child({ props })}
					<Sidebar.MenuButton
						{...props}
						aria-label={sidebar.state === 'collapsed' ? householdName : undefined}
						class="h-auto min-h-11 gap-2.5 rounded-control p-1 pe-3 group-data-[collapsible=icon]:size-9! group-data-[collapsible=icon]:p-0! data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
					>
						<span
							class="flex size-[min(2.25rem,12vw)] shrink-0 items-center justify-center rounded-full bg-field text-foreground"
						>
							<HomeIcon class="size-4" />
						</span>
						<!-- One line each, so nothing moves when the name arrives. The menu shows all of it. -->
						<div class="grid min-w-0 flex-1 text-start text-sm leading-tight">
							<span class="truncate font-medium">{householdName}</span>
							<span class="truncate text-xs">{householdMeta}</span>
						</div>
						<ChevronsUpDownIcon class="ms-auto" />
					</Sidebar.MenuButton>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content
				class="w-(--bits-dropdown-menu-anchor-width) min-w-[min(16rem,calc(100vw-1rem))]"
				align="end"
				side={sidebar.isMobile ? 'top' : 'right'}
				sideOffset={8}
			>
				<DropdownMenu.Label>{label}</DropdownMenu.Label>
				{#each households as view (view.household.householdId)}
					{@const active = view.household.householdId === activeHouseholdId}
					<DropdownMenu.Item
						class="data-disabled:opacity-100"
						disabled={active}
						closeOnSelect={false}
						onclick={() => void switchHousehold(view.household.householdId)}
					>
						<div class="grid min-w-0 flex-1 leading-tight">
							<span class="font-medium">{view.household.name}</span>
							{#if view.detached}
								<span class="text-sm text-muted-foreground">
									{m.app_household_copy()}
								</span>
							{/if}
							<!-- Inside the item, because a menu may only hold items. -->
							{#if view.household.householdId === failedHouseholdId}
								<span role="alert" class="text-sm text-destructive" {@attach intoView}>
									{m.household_not_switched()}
								</span>
							{/if}
						</div>
						{#if active}<CheckIcon />{/if}
					</DropdownMenu.Item>
				{/each}
				{#if households.length > 0}<DropdownMenu.Separator />{/if}
				<DropdownMenu.Item onclick={() => goto(resolve('/household?create=1'))}>
					<PlusIcon />
					{m.app_new_household()}
				</DropdownMenu.Item>
			</DropdownMenu.Content>
		</DropdownMenu.Root>
	</Sidebar.MenuItem>
</Sidebar.Menu>
