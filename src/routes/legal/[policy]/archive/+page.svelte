<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { legalDate } from '$lib/legal/policies';
	import { resolve } from '$app/paths';
	import LegalPage from '$lib/components/legal/legal-page.svelte';
	import { Badge } from '$lib/components/ui/badge';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<svelte:head>
	<title>{m.legal_archive_title({ title: data.policy.title })} · Maal</title>
	<meta name="description" content={m.legal_archive_description({ title: data.policy.title })} />
</svelte:head>

<LegalPage
	title={m.legal_archive_title({ title: data.policy.title })}
	links={[
		{ label: m.legal_index(), href: resolve('/legal') },
		{
			label: m.legal_current_version(),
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
						<span lang={version.language}>{version.title}</span> · {legalDate(
							version.effectiveDate
						)}
					</a>
					{#if !version.archived}<Badge variant="secondary">{m.legal_current()}</Badge>{/if}
				</h2>
				<p lang={version.language} class="text-base text-pretty text-muted-foreground">
					{version.summary}
				</p>
			</li>
		{/each}
	</ul>
</LegalPage>
