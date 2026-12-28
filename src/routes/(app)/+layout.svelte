<script lang="ts">
	import { goto, invalidate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { navigating, page } from '$app/state';
	import { liveQuery } from 'dexie';
	import { onMount, type Component, type Snippet } from 'svelte';

	import { keyboardShortcut } from '$lib/actions/keyboard-shortcut.js';
	import {
		featurePreviewFlags,
		featurePreviewsDependency,
		readActiveFeatureFlags
	} from '$lib/client/feature-previews.js';
	import { readActiveHouseholdPlan, type HouseholdPlan } from '$lib/client/household-plan.js';
	import { getBrowserDatabase } from '$lib/client/local/browser.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import { readLockedActiveProfile } from '$lib/client/local/profiles.js';
	import { provideActivePlan } from '$lib/components/billing/plan-context.js';
	import type { Profile } from '$lib/domain/household/contracts.js';
	import { activeNavItemForPath } from '$lib/components/dashboard/active-nav.js';
	import DashboardSidebar from '$lib/components/dashboard/dashboard-sidebar.svelte';
	import ProfileLockScreen from '$lib/components/profile-lock-screen.svelte';
	import AccountDeletionNotice from '$lib/components/account-deletion-notice.svelte';
	import NoticeCard from '$lib/components/notice-card.svelte';
	import OpeningPlace from '$lib/components/opening-place.svelte';
	import SyncRejectionNotice from '$lib/components/sync-rejection-notice.svelte';
	import { textScale, usualTextSize } from '$lib/components/text-scale.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as Sidebar from '$lib/components/ui/sidebar/index.js';
	import { firstScreenShown } from '$lib/first-screen.js';
	import * as m from '$lib/paraglide/messages.js';

	const minSidebarWidth = 208;
	const maxSidebarWidth = 384;
	const shellStateKey = 'appShell';

	let { children }: { children: Snippet } = $props();
	let database = $state<MaalDatabase | null>(null);
	let error = $state<string | null>(null);
	let sidebarOpen = $state(true);
	/** In pixels at the usual text size. The sidebar grows along with larger text. */
	let sidebarWidth = $state(232);
	let resizingSidebar = $state(false);
	let SettingsDialog = $state<Component<{ database: MaalDatabase }> | null>(null);
	let settingsDialogLoading = $state(false);
	let settingsDialogError = $state<string | null>(null);
	// `undefined` until the first check, so a locked profile's data never flashes on load.
	let lockedProfile = $state<Profile | null | undefined>(undefined);
	let featureFlags = $state<readonly string[]>([]);
	// Read before the first paint, so an offer of a plan never pops in or out of a screen.
	let plan = $state.raw<HouseholdPlan | null>(null);
	provideActivePlan(() => plan);

	const activeNav = $derived(activeNavItemForPath(page.url.pathname));
	const navigatingWithinApp = $derived(Boolean(navigating.to?.url.pathname.startsWith('/')));

	$effect(() => {
		// The household's own screen has the plan now.
		if (page.url.searchParams.get('settings') === 'billing') {
			void goto(resolve('/household#plan'), { replaceState: true });
			return;
		}
		if (
			!database ||
			!page.url.searchParams.has('settings') ||
			SettingsDialog ||
			settingsDialogLoading ||
			settingsDialogError
		) {
			return;
		}

		settingsDialogLoading = true;
		void import('$lib/components/local-settings-dialog.svelte')
			.then(({ default: dialog }) => {
				SettingsDialog = dialog;
			})
			.catch(() => {
				settingsDialogError = m.app_settings_not_opened();
			})
			.finally(() => {
				settingsDialogLoading = false;
			});
	});

	$effect(() => {
		if (!database) return;
		const opened = database;
		const subscription = liveQuery(() =>
			Promise.all([
				readLockedActiveProfile(opened),
				readActiveFeatureFlags(opened),
				readActiveHouseholdPlan(opened)
			])
		).subscribe({
			next: ([profile, flags, activePlan]) => {
				lockedProfile = profile;
				plan = activePlan;
				const changed = Object.values(featurePreviewFlags).some(
					(flag) => featureFlags.includes(flag) !== flags.includes(flag)
				);
				featureFlags = flags;
				if (changed) void invalidate(featurePreviewsDependency);
			},
			error: () => {
				error = m.billing_local_data_unavailable();
			}
		});
		return () => subscription.unsubscribe();
	});

	// The plan says this itself, once its meals are there.
	$effect(() => {
		if (lockedProfile || (lockedProfile === null && page.route.id !== '/(app)/plan')) {
			firstScreenShown();
		}
	});

	const persistShellState = async () => {
		if (!database) return;
		await database.uiState.put({
			key: shellStateKey,
			value: { sidebarOpen, sidebarWidth }
		});
	};

	const toggleSidebar = () => {
		sidebarOpen = !sidebarOpen;
		void persistShellState();
	};

	const startSidebarResize = (event: PointerEvent) => {
		resizingSidebar = true;
		if (event.currentTarget instanceof HTMLElement) {
			event.currentTarget.setPointerCapture(event.pointerId);
		}
		event.preventDefault();
	};

	const resizeSidebar = (event: PointerEvent) => {
		if (!resizingSidebar) return;
		sidebarWidth = Math.min(
			maxSidebarWidth,
			Math.max(minSidebarWidth, event.clientX / textScale())
		);
	};

	const stopSidebarResize = () => {
		if (!resizingSidebar) return;
		resizingSidebar = false;
		void persistShellState();
	};

	onMount(() => {
		void getBrowserDatabase()
			.then(async (opened) => {
				database = opened;
				const stored = await opened.uiState.get(shellStateKey);
				if (typeof stored?.value !== 'object' || stored.value === null) return;
				if ('sidebarOpen' in stored.value && typeof stored.value.sidebarOpen === 'boolean') {
					sidebarOpen = stored.value.sidebarOpen;
				}
				if ('sidebarWidth' in stored.value && typeof stored.value.sidebarWidth === 'number') {
					sidebarWidth = Math.min(
						maxSidebarWidth,
						Math.max(minSidebarWidth, stored.value.sidebarWidth)
					);
				}
			})
			.catch(() => {
				error = m.billing_local_data_unavailable();
			});
	});
</script>

<svelte:head>
	<!-- A screen names itself. Before there is one, this does. -->
	{#if !database || lockedProfile !== null}<title>Maal</title>{/if}
</svelte:head>

<svelte:window onpointermove={resizeSidebar} onpointerup={stopSidebarResize} />

<div
	class="contents"
	use:keyboardShortcut={{
		target: 'window',
		bindings: [
			{
				id: 'sidebar.toggle',
				combo: { key: 's', meta: false, ctrl: false, alt: false },
				handler: toggleSidebar
			}
		]
	}}
>
	{#if database && lockedProfile}
		<ProfileLockScreen {database} profile={lockedProfile} />
	{:else if database && lockedProfile === null}
		<Sidebar.Provider
			bind:open={sidebarOpen}
			class={resizingSidebar ? 'sidebar-resizing' : undefined}
			style="--sidebar-width: {sidebarWidth / usualTextSize}rem;"
			data-testid="shared-app-shell"
		>
			{#if SettingsDialog}
				<SettingsDialog {database} />
			{:else if settingsDialogError}
				<NoticeCard title={settingsDialogError} urgency="high" role="alert">
					{#snippet actions()}
						<Button size="sm" onclick={() => window.location.reload()}>{m.app_reload()}</Button>
					{/snippet}
				</NoticeCard>
			{/if}
			<DashboardSidebar {database} {activeNav} {featureFlags} />
			{#if sidebarOpen}
				<button
					type="button"
					tabindex="-1"
					aria-label={m.app_resize_sidebar()}
					class="fixed top-0 bottom-0 z-[45] hidden w-3 cursor-col-resize bg-transparent -outline-offset-2! after:absolute after:top-0 after:bottom-0 after:left-1/2 after:w-px after:-translate-x-1/2 hover:after:bg-border md:block"
					style:left="calc({sidebarWidth / usualTextSize}rem - 6px)"
					onpointerdown={startSidebarResize}
				></button>
			{/if}
			<!-- Clip, not hidden: a hidden box still scrolls to a focused control and takes the header along. -->
			<Sidebar.Inset class="min-w-0 overflow-clip bg-background text-foreground">
				{#if navigatingWithinApp}
					<div class="fixed top-0 right-0 left-0 z-[70] h-0.5 overflow-hidden bg-transparent">
						<div
							class="h-full w-1/2 animate-pulse rounded-full bg-[var(--brand-salmon)]/80 shadow-[0_0_18px_rgb(254_113_86_/_0.55)]"
						></div>
					</div>
				{/if}
				<main
					data-dashboard-main
					tabindex="-1"
					aria-busy={navigatingWithinApp}
					class="@container/dashboard-main h-above-notice min-w-0 overflow-y-auto outline-none"
				>
					{@render children()}
				</main>
			</Sidebar.Inset>
			<AccountDeletionNotice {database} />
			<SyncRejectionNotice {database} />
		</Sidebar.Provider>
	{:else}
		<OpeningPlace {error} />
	{/if}
</div>
