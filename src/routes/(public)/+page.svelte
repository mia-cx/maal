<script lang="ts">
	import { onMount } from 'svelte';
	import { animateCursors } from '$lib/components/marketing/home/cursors';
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
	import { rememberLanguage } from '$lib/current-language.svelte.js';
	import { languageNames } from '$lib/language.js';
	import { getLocale, localizeHref } from '$lib/paraglide/runtime';
	import { alternatesFor, canonicalOrigin } from '$lib/public-site';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
	let signedIn = $state(false);
	let carrying = $state(false);

	const readSignedIn = async () => {
		const { isSignedInOnThisDevice } = await import('$lib/client/local/browser.js');
		signedIn = await isSignedInOnThisDevice();
	};
	// Without local data the subscribe link goes through sign-in, which is right for a new visitor.
	onMount(() => void readSignedIn().catch(() => {}));

	const locale = getLocale();
	const alternates = alternatesFor('/');
	const canonical = alternates.find((alternate) => alternate.locale === locale)!.url;
	const title = m.landing_title();
	const description = m.landing_description();
	const organization = `${canonicalOrigin}/#organization`;
	/** The UN/CEFACT codes schema.org expects for a billing period. */
	const unitCodes = { week: 'WEE', month: 'MON', year: 'ANN' } as const;
	const structuredData = $derived({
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
				offers: [
					{ '@type': 'Offer', name: m.landing_local_title(), price: 0, url: canonical },
					...data.prices.map(({ amountMinor, currency, interval }) => {
						const price = amountMinor / 100;
						const priceCurrency = currency.toUpperCase();
						return {
							'@type': 'Offer',
							name: m.landing_sync_title(),
							price,
							priceCurrency,
							priceSpecification: {
								'@type': 'UnitPriceSpecification',
								price,
								priceCurrency,
								referenceQuantity: {
									'@type': 'QuantitativeValue',
									value: 1,
									unitCode: unitCodes[interval]
								}
							},
							url: canonical
						};
					})
				]
			}
		]
	});
</script>

<PublicHead {title} {description} {canonical} {alternates} {structuredData} />

<div class="home" class:carrying {@attach animateCursors}>
	<header>
		<a class="logo" href={resolve(localizeHref('/') as '/')} aria-label={m.landing_home()}>
			<WordmarkLogo class="h-6 w-20" />
		</a>
		<nav aria-label={m.landing_nav()}>
			<a href="#pricing">{m.landing_pricing()}</a>
			<a class="open" href={resolve('/plan')} data-sveltekit-reload>{m.landing_open()}</a>
		</nav>
	</header>

	<main>
		<Hero />
		<TimerScene />

		<section class="board">
			<div class="copy">
				<h2>{m.landing_board_title()}</h2>
				<p>{m.landing_board_body({ tray: m.plan_no_day_yet() })}</p>
			</div>
			<DemoBoard oncarry={(held) => (carrying = held)} />
		</section>

		<CrookedWeek />
		<CheckInScene />
		<ServingsScene />
		<ZoomOut />

		<section class="offline">
			<h2>{m.landing_offline_title()}</h2>
			<p class="lines">{m.landing_offline_body()}</p>
		</section>

		<AgentScene />

		<section class="pricing" id="pricing">
			<h2>{m.landing_pricing_title()}</h2>
			<div class="plans">
				<div>
					<h3>{m.landing_device()}</h3>
					<p class="free">{m.landing_free()}</p>
					<ul>
						<li>{m.landing_free_meals()}</li>
						<li>{m.landing_free_check_ins()}</li>
						<li>{m.landing_free_offline()}</li>
						<li>{m.landing_free_export()}</li>
					</ul>
				</div>
				<div>
					<h3>{m.landing_household()}</h3>
					<PricingTable pricing={data.prices} {signedIn} />
					<ul>
						<li>{m.landing_paid_trial()}</li>
						<li>{m.landing_paid_price()}</li>
						<li>{m.landing_paid_sync()}</li>
						<li>{m.landing_paid_import()}</li>
						<li>{m.landing_paid_agent()}</li>
					</ul>
				</div>
			</div>
		</section>

		<ClosingScene />
	</main>

	<footer>
		<div>
			<a href="mailto:support@maal.is">support@maal.is</a>
			<a href="https://github.com/mia-cx/maal">GitHub</a>
		</div>
		<nav aria-label={m.landing_legal()}>
			<a href={resolve('/legal/privacy')}>{m.landing_privacy()}</a>
			<a href={resolve('/legal/terms')}>{m.landing_terms()}</a>
			<a href={resolve('/legal/cookies')}>{m.landing_cookies()}</a>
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
						onclick={() => rememberLanguage(language)}
					>
						{languageNames[language]}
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

	@media (hover: hover) and (pointer: fine) and (prefers-contrast: no-preference) and (forced-colors: none) {
		.home {
			--pose: arrow;
			cursor: var(--arrow, auto);
		}
		.home
			:global(
				:is(a[href], button, [role='button'], .choice label, .serve):not(
					:disabled,
					[aria-disabled='true'],
					[data-meal-card-id]
				)
			) {
			--pose: point;
			cursor: var(--point, pointer);
		}
		/* The cat and the board set these two themselves. A rule that looks for them with `:has()` makes
		   the browser style the whole page again for every step of the cat. */
		.home :global(.hero[data-under-paw]),
		.home :global(.hero[data-under-paw] *) {
			--draw-pointer: inline;
			cursor: none !important;
		}
		.home .board :global(.cursor-grab) {
			cursor: inherit;
		}
		.home .board :global([data-meal-card-id]) {
			--pose: grab;
			cursor: var(--grab, grab);
		}
		.home.carrying :global(*) {
			cursor: var(--grip, grabbing) !important;
		}
		.home .board :global([data-meal-card-id]:active) {
			cursor: var(--grip, grabbing);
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
		text-align: center;
	}
	.open {
		background: var(--brand-salmon);
		color: #fff;
	}
	/* Room for "Ouvrir le planning" on one line on a small phone. */
	@media (max-width: 24rem) {
		header {
			padding-left: 1rem;
		}
		header nav a {
			padding-inline: 0.7rem;
		}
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
		letter-spacing: var(--tracking-display);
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
		letter-spacing: var(--tracking-display);
		line-height: 1.15;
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
		letter-spacing: var(--tracking-display);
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
</style>
