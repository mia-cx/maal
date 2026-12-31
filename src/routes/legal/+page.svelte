<script lang="ts">
	import { resolve } from '$app/paths';
	import LegalPage from '$lib/components/legal/legal-page.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<svelte:head>
	<title>Legal · Maal</title>
	<meta
		name="description"
		content="Read Maal’s terms, privacy policy and cookie policy, including earlier versions."
	/>
</svelte:head>

<LegalPage title="Legal">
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
					Effective {policy.current.effectiveDate}. {policy.current.summary}
				</p>
				<a
					class="inline-flex min-h-11 items-center text-[0.9375rem] font-semibold underline underline-offset-4"
					aria-label={`${policy.title} archive`}
					href={resolve('/legal/[policy]/archive', { policy: policy.slug })}>Archive</a
				>
			</li>
		{/each}
	</ul>
</LegalPage>
