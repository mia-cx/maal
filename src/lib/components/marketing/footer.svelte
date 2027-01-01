<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { resolve } from '$app/paths';
	import Anchor from '$lib/components/marketing/anchor.svelte';
	import WordmarkLogo from '$lib/components/wordmark-logo.svelte';
	import { localizeHref } from '$lib/paraglide/runtime';
	import GithubIcon from '@lucide/svelte/icons/github';

	const year = new Date().getFullYear();
	const landingHref = (fragment: string) =>
		`${resolve(localizeHref('/') as '/(public)')}${fragment}`;
</script>

<footer class="border-t border-border py-14 md:py-16">
	<div class="mx-auto grid max-w-7xl grid-cols-1 items-start gap-4 px-4 md:grid-cols-4 md:px-6">
		<section class="flex h-full flex-col justify-between md:col-span-2">
			<div class="grid justify-items-start gap-4">
				<WordmarkLogo class="h-10 w-auto" />
				<Anchor
					class="gap-0.5 font-bold text-muted-foreground"
					href="https://github.com/mia-cx/maal"
				>
					{m.legal_contribute()}
				</Anchor>
			</div>
			<div class="mt-4 flex flex-wrap items-center gap-8">
				<ul class="flex gap-4">
					<li>
						<Anchor
							class="inline-flex size-9 items-center justify-center text-muted-foreground md:size-7"
							href="https://github.com/mia-cx/maal"
							aria-label={m.legal_github()}
							showIcon={false}
						>
							<GithubIcon class="block size-6 md:size-5" />
						</Anchor>
					</li>
				</ul>
			</div>
		</section>

		<section>
			<h2 class="font-semibold">{m.legal_sitemap()}</h2>
			<ul class="mt-2 space-y-1 text-muted-foreground">
				<li>
					<Anchor href={landingHref('')}>{m.legal_home_link()}</Anchor>
				</li>
				<li>
					<Anchor href={landingHref('#pricing')}>{m.landing_pricing()}</Anchor>
				</li>
			</ul>
		</section>

		<section>
			<h2 class="font-semibold">{m.legal_support()}</h2>
			<p class="mt-2 text-muted-foreground">
				Maal<br />
				<Anchor href="mailto:support@maal.is">support@maal.is</Anchor><br />
			</p>
		</section>

		<div class="flex flex-wrap gap-x-4 gap-y-2 text-sm text-muted-foreground md:col-span-4">
			<span>© {year} Maal</span>
			<Anchor href={resolve('legal/privacy')} showIcon={false}>{m.landing_privacy()}</Anchor>
			<Anchor href={resolve('legal/terms')} showIcon={false}>{m.landing_terms()}</Anchor>
			<Anchor href={resolve('legal/cookies')} showIcon={false}>{m.landing_cookies()}</Anchor>
		</div>
	</div>
</footer>
