<script lang="ts">
	import { onMount } from 'svelte';
	import { afterNavigate, preloadCode } from '$app/navigation';
	import { page } from '$app/state';
	import { afterFirstScreen } from '$lib/first-screen';
	import * as m from '$lib/paraglide/messages';
	import CalendarDaysIcon from '@lucide/svelte/icons/calendar-days';
	import HomeIcon from '@lucide/svelte/icons/house';
	import ListIcon from '@lucide/svelte/icons/list';
	import ShoppingCartIcon from '@lucide/svelte/icons/shopping-cart';
	import SoupIcon from '@lucide/svelte/icons/soup';

	import type { MaalDatabase } from '$lib/client/local/database.js';
	import ProfileSwitcher from '$lib/components/profile-switcher.svelte';
	import TeamSwitcher from '$lib/components/team-switcher.svelte';
	import * as Sidebar from '$lib/components/ui/sidebar/index.js';
	import WordmarkLogo from '$lib/components/wordmark-logo.svelte';
	import type { DashboardNavItem } from './dashboard-nav.js';

	let {
		database,
		activeNav = 'meal-plan'
	}: {
		database: MaalDatabase;
		activeNav?: DashboardNavItem;
	} = $props();

	const sidebar = Sidebar.useSidebar();
	let wentSomewhere = false;

	// On a phone the drawer lies over the page someone just chose.
	afterNavigate(() => {
		if (!sidebar.openMobile) return;
		wentSomewhere = true;
		sidebar.setOpenMobile(false);
	});

	/** After a choice the focus goes to the page. The settings open over it and take it themselves. */
	const focusPage = (event: Event) => {
		if (!wentSomewhere) return;
		wentSomewhere = false;
		event.preventDefault();
		if (page.url.searchParams.has('settings')) return;
		document.querySelector<HTMLElement>('[data-dashboard-main]')?.focus();
	};

	const links = [
		{ href: '/plan', label: m.app_meal_plan, nav: 'meal-plan', icon: CalendarDaysIcon },
		{ href: '/menu', label: m.app_my_menu, nav: 'my-menu', icon: ListIcon },
		{ href: '/pantry', label: m.app_pantry, nav: 'pantry', icon: SoupIcon },
		{
			href: '/groceries',
			label: m.app_grocery_rollup,
			nav: 'grocery-rollup',
			icon: ShoppingCartIcon
		},
		{ href: '/household', label: m.app_household, nav: 'household', icon: HomeIcon }
	] as const;

	const menuButtonClass =
		'h-auto min-h-11 gap-3 rounded-control px-4 text-[0.9375rem] leading-tight font-medium group-data-[collapsible=icon]:size-9! group-data-[collapsible=icon]:p-2! data-active:font-semibold [&_svg]:size-[1.125rem] data-active:[&_svg]:text-[var(--brand-salmon)]';

	// The other screens open at once, and getting them ready doesn't hold up this one.
	onMount(() => {
		void afterFirstScreen().then(async () => {
			for (const { href } of links) await preloadCode(`/(app)${href}`);
		});
	});
</script>

<!-- eslint-disable svelte/no-navigation-without-resolve -->
<Sidebar.Root
	collapsible="icon"
	onMobileCloseAutoFocus={focusPage}
	data-testid="app-sidebar"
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
						<Sidebar.MenuItem>
							<Sidebar.MenuButton
								isActive={activeNav === link.nav}
								aria-label={link.label()}
								tooltipContent={link.label()}
								class={menuButtonClass}
							>
								{#snippet child({ props })}
									<a href={link.href} {...props}><link.icon /><span>{link.label()}</span></a>
								{/snippet}
							</Sidebar.MenuButton>
						</Sidebar.MenuItem>
					{/each}
				</Sidebar.Menu>
			</Sidebar.GroupContent>
		</Sidebar.Group>
	</Sidebar.Content>
	<!-- Long names in large text leave room for the screens above. -->
	<Sidebar.Footer class="max-h-3/5 gap-1 overflow-y-auto p-3 group-data-[collapsible=icon]:p-1.5">
		<TeamSwitcher {database} label={m.settings_households()} />
		<ProfileSwitcher {database} />
	</Sidebar.Footer>
</Sidebar.Root>
<!-- eslint-enable svelte/no-navigation-without-resolve -->
