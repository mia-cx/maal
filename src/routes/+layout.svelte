<script lang="ts">
	import { page } from '$app/state';
	import { onMount, untrack, type Snippet } from 'svelte';
	import { afterFirstScreen, firstScreenShown } from '$lib/first-screen';
	import { importOnline } from '$lib/import-online';
	import { getLocale } from '$lib/paraglide/runtime';
	import { isPublicRoute } from '$lib/public-site';
	import './layout.css';

	let { children }: { children: Snippet } = $props();

	let faviconHref = $state('/favicon.svg');
	const showAppServices = $derived(page.route.id !== '/recovery' && !isPublicRoute(page.route.id));

	const importAppServices = importOnline(() => import('$lib/components/app-services.svelte'));
	/**
	 * Finishing a sign-in can't wait: it decides what the first screen shows. The address is untracked,
	 * or every navigation would start the services again and take their messages off the screen.
	 */
	const loadAppServices = async () => {
		const signsIn = untrack(() => page.url.searchParams.has('authStatus'));
		if (!signsIn) await afterFirstScreen();
		return importAppServices();
	};

	onMount(() => {
		// The homepage and the planner's screens say this themselves, once they show what matters.
		const saysItself = isPublicRoute(page.route.id) || page.route.id?.startsWith('/(app)/');
		if (!saysItself) firstScreenShown();
	});

	// The script in app.html loads a page again that couldn't open. From here on there is something to lose.
	$effect(() => {
		if (!page.error) window.dispatchEvent(new Event('maal:opened'));
	});

	$effect(() => {
		const colorScheme = window.matchMedia('(prefers-color-scheme: dark)');
		const updateFavicon = () => {
			faviconHref = `/favicon.svg?scheme=${colorScheme.matches ? 'dark' : 'light'}`;
		};

		updateFavicon();
		colorScheme.addEventListener('change', updateFavicon);
		return () => colorScheme.removeEventListener('change', updateFavicon);
	});
</script>

<svelte:head>
	<link rel="icon" type="image/svg+xml" href={faviconHref} />
	<link rel="manifest" href="/manifest.webmanifest" />
	<meta name="theme-color" content="#fe7156" />
	<meta name="mobile-web-app-capable" content="yes" />
	<meta name="apple-mobile-web-app-title" content="Maal" />
	<meta name="apple-mobile-web-app-status-bar-style" content="default" />
</svelte:head>
{#if showAppServices}
	<!-- Loaded here, so that public pages don't download them. -->
	{#await loadAppServices() then { default: AppServices }}
		<AppServices />
	{/await}
{/if}

<!-- A new language draws the page again, so names and dates that were made once follow it too. -->
{#key getLocale()}
	{@render children()}
{/key}
