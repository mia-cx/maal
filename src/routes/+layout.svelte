<script lang="ts">
	import { page } from '$app/state';
	import { ModeWatcher } from 'mode-watcher';
	import type { Snippet } from 'svelte';
	import { getLocale } from '$lib/paraglide/runtime';
	import { isPublicRoute } from '$lib/public-site';
	import './layout.css';

	let { children }: { children: Snippet } = $props();

	let faviconHref = $state('/favicon.svg');
	const showAppServices = $derived(page.route.id !== '/recovery' && !isPublicRoute(page.route.id));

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
<ModeWatcher />
{#if showAppServices}
	<!-- Loaded here, so that public pages don't download them. -->
	{#await import('$lib/components/app-services.svelte') then { default: AppServices }}
		<AppServices />
	{/await}
{/if}

<!-- A new language draws the page again, so names and dates that were made once follow it too. -->
{#key getLocale()}
	{@render children()}
{/key}
