<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import type { Snippet } from 'svelte';

	import { resolve } from '$app/paths';
	import MarketingShell from '$lib/components/marketing/marketing-shell.svelte';
	import { localizeHref } from '$lib/paraglide/runtime';

	/** The frame of every legal page: the way back, one heading, and the text. */
	let {
		title,
		titleLanguage,
		links = [],
		children
	}: {
		title: string;
		titleLanguage?: string;
		/** Related pages, after the way back home. */
		links?: { label: string; href: string }[];
		children: Snippet;
	} = $props();
</script>

<MarketingShell>
	<article class="mx-auto grid max-w-3xl wrap-anywhere gap-10 px-6 pt-28 pb-20 md:pt-36">
		<header class="grid gap-4">
			<nav
				class="-ml-4 flex flex-wrap text-[0.9375rem] font-medium text-muted-foreground [&>a]:inline-flex [&>a]:h-11 [&>a]:items-center [&>a]:rounded-full [&>a]:px-4 [&>a]:transition-colors [&>a:hover]:bg-field [&>a:hover]:text-foreground"
			>
				<a href={resolve(localizeHref('/') as '/(public)')}>← {m.legal_home()}</a>
				{#each links as link (link.href)}
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- every caller resolves it -->
					<a href={link.href}>{link.label}</a>
				{/each}
			</nav>
			<h1
				lang={titleLanguage}
				class="text-[clamp(1.5rem,6.6vw,2.25rem)] leading-tight tracking-tight text-balance hyphens-auto md:text-5xl"
			>
				{title}
			</h1>
		</header>
		{@render children()}
	</article>
</MarketingShell>
