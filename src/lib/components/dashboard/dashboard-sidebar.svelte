<script lang="ts">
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
	<Sidebar.Header class="h-20 justify-center px-5 group-data-[collapsible=icon]:px-1.5">
		<WordmarkLogo
			class="h-8 w-26 text-[var(--brand-salmon)] group-data-[collapsible=icon]:h-3 group-data-[collapsible=icon]:w-9"
		/>
	</Sidebar.Header>
	<Sidebar.Content>
		<Sidebar.Group class="px-3 group-data-[collapsible=icon]:px-1.5">
			<Sidebar.GroupContent>
				<Sidebar.Menu class="gap-1">
					{#each links as link (link.href)}
						{@const unavailable = 'flag' in link && !featureFlags.includes(link.flag)}
						<Sidebar.MenuItem>
							<Sidebar.MenuButton
								isActive={activeNav === link.nav}
								aria-disabled={unavailable || undefined}
								aria-label={unavailable ? undefined : link.label()}
								tooltipContent={unavailable ? link.unavailable() : link.label()}
								class={[
									'h-11 gap-3 rounded-full px-4 text-[0.9375rem] font-medium group-data-[collapsible=icon]:size-9! group-data-[collapsible=icon]:p-2! data-active:font-semibold [&_svg]:size-[1.125rem] data-active:[&_svg]:text-[var(--brand-salmon)]',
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
	</Sidebar.Content>
	<Sidebar.Footer class="gap-1 p-3 group-data-[collapsible=icon]:p-1.5">
		<TeamSwitcher {database} label={m.settings_households()} />
		<ProfileSwitcher {database} />
	</Sidebar.Footer>
</Sidebar.Root>
<!-- eslint-enable svelte/no-navigation-without-resolve -->
