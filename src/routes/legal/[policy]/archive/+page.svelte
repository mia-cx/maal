<script lang="ts">
	import { resolve } from '$app/paths';
	import LegalPage from '$lib/components/legal/legal-page.svelte';
	import { Badge } from '$lib/components/ui/badge';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<svelte:head>
	<title>{data.policy.title} archive · Maal</title>
	<meta name="description" content={`Archived versions of the Maal ${data.policy.title}.`} />
</svelte:head>

<LegalPage
	title={`${data.policy.title} archive`}
	links={[
		{ label: 'Legal index', href: resolve('/legal') },
		{
			label: 'Current version',
			href: resolve('/legal/[policy]', { policy: data.policy.slug })
		}
	]}
>
	<ul class="grid gap-10">
		{#each data.policy.versions as version (version.version)}
			<li class="grid gap-1.5">
				<h2 class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xl tracking-tight">
					<a
						class="underline-offset-4 hover:underline"
						href={resolve('/legal/[policy]/[version]', {
							policy: version.policy,
							version: version.version
						})}
					>
						{version.title} · {version.effectiveDate}
					</a>
					{#if !version.archived}<Badge variant="secondary">Current</Badge>{/if}
				</h2>
				<p class="text-base text-pretty text-muted-foreground">{version.summary}</p>
			</li>
		{/each}
	</ul>
</LegalPage>
