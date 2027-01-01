<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { legalDate } from '$lib/legal/policies';
	import { resolve } from '$app/paths';
	import LegalPage from '$lib/components/legal/legal-page.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<svelte:head>
	<title>{m.landing_legal()} · Maal</title>
	<meta name="description" content={m.legal_description()} />
</svelte:head>

<LegalPage title={m.landing_legal()}>
	<ul class="grid gap-10">
		{#each data.policies as policy (policy.slug)}
			<li class="grid justify-items-start gap-1.5">
				<h2 class="text-xl tracking-tight">
					<a
						class="underline-offset-4 hover:underline"
						href={resolve('/legal/[policy]', { policy: policy.slug })}>{policy.title}</a
					>
				</h2>
				<p class="text-base text-pretty text-muted-foreground">
					{m.legal_effective({ date: legalDate(policy.current.effectiveDate) })}.
					<span lang={policy.current.language}>{policy.current.summary}</span>
				</p>
				<a
					class="inline-flex min-h-11 items-center text-[0.9375rem] font-semibold underline underline-offset-4"
					aria-label={m.legal_archive_title({ title: policy.title })}
					href={resolve('/legal/[policy]/archive', { policy: policy.slug })}>{m.legal_archive()}</a
				>
			</li>
		{/each}
	</ul>
</LegalPage>
