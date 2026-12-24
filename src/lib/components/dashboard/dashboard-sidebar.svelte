<script lang="ts">
	import KitchenCat from './kitchen-cat.svelte';
	import * as m from '$lib/paraglide/messages';
	import CalendarDaysIcon from '@lucide/svelte/icons/calendar-days';
	import HomeIcon from '@lucide/svelte/icons/house';
	import ListIcon from '@lucide/svelte/icons/list';
	import ShoppingCartIcon from '@lucide/svelte/icons/shopping-cart';
	import SoupIcon from '@lucide/svelte/icons/soup';

	import { featurePreviewFlags } from '$lib/client/feature-previews.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import ProfileSwitcher from '$lib/components/profile-switcher.svelte';
	import TeamSwitcher from '$lib/components/team-switcher.svelte';
	import * as Sidebar from '$lib/components/ui/sidebar/index.js';
	import WordmarkLogo from '$lib/components/wordmark-logo.svelte';
	import type { DashboardNavItem } from './dashboard-nav.js';

	let {
		database,
		activeNav = 'meal-plan',
		featureFlags = []
	}: {
		database: MaalDatabase;
		activeNav?: DashboardNavItem;
		featureFlags?: readonly string[];
	} = $props();

	const links = [
		{ href: '/plan', label: m.app_meal_plan, nav: 'meal-plan', icon: CalendarDaysIcon },
		{ href: '/menu', label: m.app_my_menu, nav: 'my-menu', icon: ListIcon },
		{
			href: '/pantry',
			label: m.app_pantry,
			nav: 'pantry',
			icon: SoupIcon,
			flag: featurePreviewFlags.pantry,
			unavailable: m.app_pantry_preview_unavailable
		},
		{
			href: '/groceries',
			label: m.app_grocery_rollup,
			nav: 'grocery-rollup',
			icon: ShoppingCartIcon,
			flag: featurePreviewFlags.groceryRollup,
			unavailable: m.app_grocery_rollup_preview_unavailable
		},
		{ href: '/household', label: m.app_household, nav: 'household', icon: HomeIcon }
	] as const;
</script>

<!-- eslint-disable svelte/no-navigation-without-resolve -->
<Sidebar.Root
	collapsible="icon"
	data-testid="app-sidebar"
	data-sveltekit-preload-code="eager"
	data-sveltekit-preload-data="hover"
>
	<Sidebar.Header class="gap-5 px-4 pt-6 group-data-[collapsible=icon]:px-2"
		><WordmarkLogo
			class="ml-1 h-8 w-fit text-[var(--brand-salmon)] group-data-[collapsible=icon]:hidden"
		/><TeamSwitcher {database} label={m.settings_households()} /></Sidebar.Header
	>
	<Sidebar.Content>
		<Sidebar.Group class="px-4 group-data-[collapsible=icon]:px-2">
			<Sidebar.GroupContent>
				<Sidebar.Menu class="gap-1.5">
					{#each links as link (link.href)}
						{@const unavailable = 'flag' in link && !featureFlags.includes(link.flag)}
						<Sidebar.MenuItem>
							<Sidebar.MenuButton
								isActive={activeNav === link.nav}
								aria-disabled={unavailable || undefined}
								tooltipContent={unavailable ? link.unavailable() : link.label()}
								class={[
									'h-11 gap-3 rounded-xl px-3 font-heading font-bold text-[15px] data-[active=true]:font-extrabold [&>svg]:size-[19px] group-data-[collapsible=icon]:size-9! group-data-[collapsible=icon]:p-2!',
									unavailable && 'text-muted-foreground'
								]}
							>
								{#snippet child({ props })}
									{#if unavailable}
										<span {...props}><link.icon /><span>{link.label()}</span></span>
									{:else}
										<a href={link.href} {...props}><link.icon /><span>{link.label()}</span></a>
									{/if}
								{/snippet}
							</Sidebar.MenuButton>
						</Sidebar.MenuItem>
					{/each}
				</Sidebar.Menu>
			</Sidebar.GroupContent>
		</Sidebar.Group>
		<KitchenCat
			class="sidebar-cat mx-auto mt-auto mb-4 w-3/4 max-w-52 shrink-0 group-data-[collapsible=icon]:hidden"
		/>
	</Sidebar.Content>
	<Sidebar.Footer class="border-t p-4 group-data-[collapsible=icon]:p-2"
		><ProfileSwitcher {database} /></Sidebar.Footer
	>
</Sidebar.Root>

<!-- eslint-enable svelte/no-navigation-without-resolve -->
<style>
	:global([data-slot='sidebar-wrapper']:has(.empty-week) .sidebar-cat) {
		display: none;
	}
</style>
