<script lang="ts">
	import { resolve } from '$app/paths';
	import AgentScene from '$lib/components/marketing/home/agent-scene.svelte';
	import CheckInScene from '$lib/components/marketing/home/check-in-scene.svelte';
	import ClosingScene from '$lib/components/marketing/home/closing-scene.svelte';
	import CrookedWeek from '$lib/components/marketing/home/crooked-week.svelte';
	import DemoBoard from '$lib/components/marketing/home/demo-board.svelte';
	import Hero from '$lib/components/marketing/home/hero.svelte';
	import ServingsScene from '$lib/components/marketing/home/servings-scene.svelte';
	import TimerScene from '$lib/components/marketing/home/timer-scene.svelte';
	import ZoomOut from '$lib/components/marketing/home/zoom-out.svelte';
	import PricingTable from '$lib/components/marketing/pricing-table.svelte';
	import PublicHead from '$lib/components/public-head.svelte';
	import WordmarkLogo from '$lib/components/wordmark-logo.svelte';
	import * as m from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';
	import { alternatesFor, canonicalOrigin } from '$lib/public-site';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const languages = {
		en: 'English',
		nl: 'Nederlands',
		de: 'Deutsch',
		sv: 'Svenska',
		da: 'Dansk',
		no: 'Norsk',
		es: 'Español',
		fr: 'Français',
		it: 'Italiano',
		pt: 'Português'
	};
	const locale = getLocale();
	const alternates = alternatesFor('/');
	const canonical = alternates.find((alternate) => alternate.locale === locale)!.url;
	const title = m.landing_title();
	const description = m.landing_description();
	const organization = `${canonicalOrigin}/#organization`;
	const structuredData = {
		'@context': 'https://schema.org',
		'@graph': [
			{
				'@type': 'Organization',
				'@id': organization,
				name: 'Maal',
				url: canonicalOrigin,
				logo: `${canonicalOrigin}/icon-512.png`
			},
			{
				'@type': 'SoftwareApplication',
				name: 'Maal',
				url: canonical,
				inLanguage: locale,
				description,
				applicationCategory: 'LifestyleApplication',
				operatingSystem: 'Web',
				publisher: { '@id': organization },
				offers: { '@type': 'Offer', name: m.landing_local_title(), price: 0, url: canonical }
			}
		]
	};
</script>

<PublicHead {title} {description} {canonical} {alternates} {structuredData} />

<div class="home" lang="en">
	<header>
		<a class="logo" href={resolve('/')} aria-label="Maal home"><WordmarkLogo class="h-6 w-20" /></a>
		<nav aria-label="Main">
			<a href="#pricing">Pricing</a>
			<a class="open" href={resolve('/plan')} data-sveltekit-reload>Open the planner</a>
		</nav>
	</header>

	<main>
		<Hero />
		<TimerScene />

		<section class="board">
			<div class="copy">
				<h2>Not every meal needs a day</h2>
				<p>
					Keep ideas in the salmon tray. When you know what Thursday looks like, drag one onto it.
					This is the real planner with a sample week, so go ahead.
				</p>
			</div>
			<DemoBoard />
		</section>

		<CrookedWeek />
		<CheckInScene />
		<ServingsScene />
		<ZoomOut />

		<section class="offline">
			<h2>No signal, still dinner</h2>
			<p class="lines">
				<span>Your plan and recipes live on your device.</span>
				<span>They open offline and save offline.</span>
				<span>Export everything to a file whenever you want.</span>
			</p>
		</section>

		<AgentScene />

		<section class="pricing" id="pricing">
			<h2>Free on one device. Pay to share.</h2>
			<div class="plans">
				<div>
					<h3>On this device</h3>
					<p class="free">Free</p>
					<ul>
						<li>Plan meals and keep recipes, with no limit</li>
						<li>Check-ins and your own cooking times</li>
						<li>Works offline after you sign in once</li>
						<li>Import and export as a file</li>
					</ul>
				</div>
				<div>
					<h3>For the household</h3>
					<PricingTable pricing={data.pricing} />
					<ul>
						<li>One price covers everyone in the household</li>
						<li>The same plan on every device</li>
						<li>Import recipes from a link</li>
						<li>Access for AI agents</li>
					</ul>
				</div>
			</div>
		</section>

		<ClosingScene />
	</main>

	<footer>
		<div>
			<a href="mailto:maal@mia.cx">maal@mia.cx</a>
			<a href="https://github.com/mia-cx/maal">GitHub</a>
		</div>
		<nav aria-label="Legal">
			<a href={resolve('/legal/privacy')}>Privacy Policy</a>
			<a href={resolve('/legal/terms')}>Terms of Use</a>
			<a href={resolve('/legal/cookies')}>Cookie Policy</a>
		</nav>
		<nav aria-label={m.landing_languages()}>
			{#each alternates as { locale: language, href } (language)}
				{#if language !== 'x-default'}
					<a
						href={resolve(href as '/')}
						lang={language}
						hreflang={language}
						aria-current={language === locale ? 'page' : undefined}
						data-sveltekit-reload
					>
						{languages[language]}
					</a>
				{/if}
			{/each}
		</nav>
	</footer>
</div>

<style>
	/* The app fills one screen and never scrolls its page. This page does. */
	:global(html:has(.home)),
	:global(html:has(.home) body) {
		height: auto;
		overflow: visible;
	}
	@media (prefers-reduced-motion: no-preference) {
		:global(html:has(.home)) {
			scroll-behavior: smooth;
		}
	}

	header {
		position: fixed;
		z-index: 50;
		top: 0.75rem;
		right: 0;
		left: 0;
		display: flex;
		width: min(100% - 1.5rem, 85.5rem);
		align-items: center;
		justify-content: space-between;
		margin-inline: auto;
		border-radius: 999px;
		background: var(--background);
		box-shadow: 0 0 0 1px var(--border);
		padding: 0.4rem 0.4rem 0.4rem 1.4rem;
	}
	.logo {
		display: inline-flex;
		min-height: 2.75rem;
		align-items: center;
		color: var(--brand-salmon);
	}
	header nav {
		display: flex;
		align-items: center;
		gap: 0.25rem;
		font-size: 0.9375rem;
		font-weight: 600;
	}
	header nav a {
		display: inline-flex;
		min-height: 2.75rem;
		align-items: center;
		border-radius: 999px;
		padding-inline: 1.1rem;
	}
	.open {
		background: var(--brand-salmon);
		color: #fff;
	}

	/* Plates roll and tip past the edges. `clip` keeps the pinned scenes pinned. */
	main {
		overflow-x: clip;
	}

	/* Section headings only: the calendar inside the demos keeps its own. */
	main :global(section > h2),
	main :global(.stage > h2),
	main :global(.copy > h2) {
		font-size: clamp(2.5rem, 5.6vw, 5.25rem);
		letter-spacing: -0.04em;
		line-height: 1.02;
		text-wrap: balance;
	}
	.copy p,
	main :global(.copy > p) {
		font-size: clamp(1.125rem, 1.5vw, 1.375rem);
		line-height: 1.5;
	}

	.board {
		display: grid;
		gap: clamp(2rem, 5svh, 3.5rem);
		width: min(100% - 1.5rem, 90rem);
		margin-inline: auto;
		padding-block: clamp(6rem, 16svh, 11rem);
	}
	.board .copy {
		display: grid;
		gap: 1.5rem 4rem;
		padding-inline: clamp(0.5rem, 3vw, 3rem);
	}
	.board .copy p {
		max-width: 34rem;
	}
	@media (min-width: 60rem) {
		.board .copy {
			grid-template-columns: 1.2fr 1fr;
			align-items: end;
		}
	}

	.offline {
		width: min(100% - 2.5rem, 84rem);
		margin-inline: auto;
		padding-block: clamp(7rem, 20svh, 14rem) clamp(2rem, 6svh, 4rem);
	}
	.lines {
		margin-top: 2.5rem;
		font-family: var(--font-display);
		font-size: clamp(1.75rem, 4.2vw, 3.75rem);
		font-weight: 500;
		letter-spacing: -0.03em;
		line-height: 1.15;
	}
	.lines span {
		display: block;
		padding-block: 0.35em;
	}

	.pricing {
		width: min(100% - 2.5rem, 84rem);
		margin-inline: auto;
		padding-block: clamp(6rem, 16svh, 10rem);
	}
	.plans {
		display: grid;
		gap: 4rem clamp(2rem, 7vw, 7rem);
		margin-top: clamp(2.5rem, 6svh, 4.5rem);
	}
	.plans h3 {
		font-size: 1.5rem;
	}
	.free {
		margin-top: 1rem;
		color: var(--brand-salmon);
		font-family: var(--font-display);
		font-size: clamp(3.5rem, 8vw, 7rem);
		font-weight: 700;
		letter-spacing: -0.05em;
		line-height: 1;
	}
	.plans ul {
		margin-top: 2rem;
		font-size: 1.0625rem;
		line-height: 1.5;
	}
	.plans li {
		border-top: 1px solid var(--border);
		padding-block: 0.75rem;
	}
	@media (min-width: 52rem) {
		.plans {
			grid-template-columns: 1fr 1.25fr;
		}
	}

	footer {
		display: flex;
		width: min(100% - 2.5rem, 84rem);
		flex-wrap: wrap;
		justify-content: space-between;
		gap: 0.5rem 3rem;
		margin-inline: auto;
		padding-block: 2.5rem;
		color: var(--muted-foreground);
		font-size: 0.875rem;
	}
	footer > * {
		display: flex;
		flex-wrap: wrap;
		gap: 0 1.25rem;
	}
	footer a {
		display: inline-flex;
		min-height: 2rem;
		align-items: center;
	}
	footer a:hover,
	footer a[aria-current] {
		color: var(--foreground);
		text-decoration: underline;
		text-underline-offset: 0.25em;
	}

	@media (prefers-reduced-motion: no-preference) {
		@supports (animation-timeline: view()) {
			.lines span {
				animation: read linear both;
				animation-timeline: view();
				animation-range: cover 12% cover 88%;
			}
		}
	}
	@keyframes read {
		0%,
		100% {
			opacity: 0.18;
		}
		38%,
		62% {
			opacity: 1;
		}
	}
</style>
