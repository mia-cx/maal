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
	class="border-sidebar-border/80"
>
	<Sidebar.Header class="gap-3 px-3 pt-4 pb-3 group-data-[collapsible=icon]:px-2">
		<div
			class="flex h-8 items-center px-1 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0"
		>
			<a
				href="/plan"
				aria-label="Maal"
				class="inline-flex items-center text-[var(--brand-salmon)] transition-opacity duration-[var(--duration-quick)] hover:opacity-85"
			>
				<WordmarkLogo class="h-6 w-[4.75rem] group-data-[collapsible=icon]:hidden" />
				<img
					src="/favicon.svg"
					alt=""
					width="26"
					height="26"
					class="hidden size-6.5 rounded-md group-data-[collapsible=icon]:block"
				/>
			</a>
		</div>
		<div class="pt-0.5">
			<TeamSwitcher {database} label={m.settings_households()} />
		</div>
	</Sidebar.Header>

	<Sidebar.Content class="px-2 py-2">
		<Sidebar.Group class="p-0">
			<Sidebar.GroupContent>
				<Sidebar.Menu class="gap-1">
					{#each links as link (link.href)}
						{@const unavailable = 'flag' in link && !featureFlags.includes(link.flag)}
						{@const active = activeNav === link.nav}
						<Sidebar.MenuItem>
							<Sidebar.MenuButton
								isActive={active}
								aria-disabled={unavailable || undefined}
								tooltipContent={unavailable ? link.unavailable() : link.label()}
								class={[
									'relative h-10 rounded-lg px-3 text-[0.84rem] font-medium transition-[background-color,color,box-shadow] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)] group-data-[collapsible=icon]:size-10! group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:p-0!',
									active &&
										'bg-card! font-semibold text-foreground! shadow-[var(--card-shadow)] ring-1 ring-border/70 before:absolute before:top-2.5 before:bottom-2.5 before:left-1 before:w-[3px] before:rounded-full before:bg-[var(--brand-salmon)] before:content-[""]',
									!active &&
										!unavailable &&
										'text-muted-foreground hover:bg-sidebar-accent/80 hover:text-foreground',
									unavailable && 'cursor-default text-muted-foreground/55 hover:bg-transparent'
								]}
							>
								{#snippet child({ props })}
									{#if unavailable}
										<span {...props}>
											<link.icon class="size-[17px] shrink-0 opacity-60" />
											<span>{link.label()}</span>
										</span>
									{:else}
										<a href={link.href} {...props}>
											<link.icon
												class={[
													'size-[17px] shrink-0 transition-colors duration-[var(--duration-quick)]',
													active ? 'text-[var(--brand-salmon)]' : 'text-muted-foreground'
												]}
											/>
											<span>{link.label()}</span>
										</a>
									{/if}
								{/snippet}
							</Sidebar.MenuButton>
						</Sidebar.MenuItem>
					{/each}
				</Sidebar.Menu>
			</Sidebar.GroupContent>
		</Sidebar.Group>
	</Sidebar.Content>

	<Sidebar.Footer
		class="border-t border-sidebar-border/70 px-3 py-3 group-data-[collapsible=icon]:px-2"
	>
		<ProfileSwitcher {database} />
	</Sidebar.Footer>
</Sidebar.Root>
<!-- eslint-enable svelte/no-navigation-without-resolve -->
