<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { legalDate } from '$lib/legal/policies';
	import { resolve } from '$app/paths';
	import type { Component } from 'svelte';
	import LegalPage from '$lib/components/legal/legal-page.svelte';
	import type { LegalPolicyVersion } from '$lib/legal/types';

	let {
		document,
		content
	}: {
		document: LegalPolicyVersion;
		content: Component;
	} = $props();

	let Content = $derived(content);
</script>

<LegalPage
	title={document.title}
	titleLanguage={document.language}
	links={[
		{ label: m.legal_index(), href: resolve('/legal') },
		{
			label: m.legal_archive(),
			href: resolve('/legal/[policy]/archive', { policy: document.policy })
		}
	]}
>
	<div class="grid gap-6">
		{#if document.archived}
			<p class="rounded-control bg-field px-5 py-3 text-base">
				{m.legal_archived()}
				<a
					class="font-semibold underline underline-offset-4"
					href={resolve('/legal/[policy]', { policy: document.policy })}>{m.legal_view_current()}</a
				>
			</p>
		{/if}
		<p class="text-base text-muted-foreground">
			{m.legal_effective({ date: legalDate(document.effectiveDate) })}
		</p>
		<div lang={document.language} class="legal-content"><Content /></div>
	</div>
</LegalPage>

<style>
	.legal-content :global(*) {
		max-width: 100%;
	}

	.legal-content :global(h2) {
		margin-top: 2.5rem;
		font-size: 1.375rem;
		letter-spacing: -0.01em;
	}

	.legal-content :global(h2:first-child) {
		margin-top: 0;
	}

	.legal-content :global(p),
	.legal-content :global(ul) {
		margin-top: 0.75rem;
		line-height: 1.75;
	}

	.legal-content :global(ul) {
		list-style: disc;
		padding-left: 1.25rem;
	}

	.legal-content :global(li + li) {
		margin-top: 0.5rem;
	}

	.legal-content :global(a) {
		font-weight: 600;
		text-decoration: underline;
		text-underline-offset: 4px;
		overflow-wrap: anywhere;
	}
</style>
