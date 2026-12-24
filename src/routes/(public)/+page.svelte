<script lang="ts">
	import { resolve } from '$app/paths';
	import { ArrowDown, ArrowUpRight, ArrowRight } from '@lucide/svelte';
	import WordmarkLogo from '$lib/components/wordmark-logo.svelte';
	import KitchenCat from '$lib/components/dashboard/kitchen-cat.svelte';
	import Dish from '$lib/components/dashboard/dish.svelte';
	import MealIngredients from '$lib/components/dashboard/meal-ingredients.svelte';
	import PlanDemo from '$lib/components/marketing/plan-demo.svelte';
	import CheckInDemo from '$lib/components/marketing/check-in-demo.svelte';
	import PricingTable from '$lib/components/marketing/pricing-table.svelte';
	import type { PageData } from './$types';

	import PublicHead from '$lib/components/public-head.svelte';
	import * as m from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';
	import { alternatesFor, canonicalOrigin } from '$lib/public-site';

	let { data }: { data: PageData } = $props();
	const phrases = [
		'imperfect weeks',
		'executive dysfunction',
		"people who can't meal plan",
		'tab-hoarders',
		'real life',
		'low spoons',
		'households with moving parts',
		'the 5PM food panic',
		'fridge-staring season',
		'people who live on backup meals',
		'decision fatigue'
	];
	const toast = {
		id: 'toast',
		title: 'French toast',
		baseServings: 2,
		ingredients: ['4 slices of bread', '2 eggs', '100 ml milk', '1 tsp cinnamon', '10 g butter']
	};
	let servings = $state('2');
	const maxIllustratedPortions = 6;
	const portions = $derived(
		Math.min(maxIllustratedPortions, Math.max(1, Math.round(Number(servings) || 1)))
	);
	const login = resolve('/auth/login');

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

<div class="landing" id="top">
	<header class="wrap">
		<WordmarkLogo class="w-24 text-[var(--brand-salmon)] sm:w-32" />
		<nav aria-label="Main">
			<a href="#demo" class="hidden sm:inline-flex">Try it</a>
			<a href="#pricing">Pricing</a>
			<a class="button" href={resolve('/plan')} data-sveltekit-reload
				>Open Maal <ArrowUpRight size={18} /></a
			>
		</nav>
	</header>
	<main>
		<section class="intro">
			<h1>
				Meal planning <span>built for</span>
				<span class="sr-only">imperfect weeks.</span><span class="swap" aria-hidden="true">
					{#each phrases as phrase, index (phrase)}
						<span style:--slot={index} style:--letters={phrase.length}>{phrase}.</span>
					{/each}
				</span>
			</h1>
			<div class="actions">
				<a href={login} class="button" data-sveltekit-reload
					>Start planning for free <ArrowRight size={19} /></a
				>
				<a href="#demo" class="plain">Try it here <ArrowDown size={18} /></a>
			</div>
			<div class="counter" aria-hidden="true">
				<div class="scatter far left"><Dish kind="noodles" /></div>
				<div class="scatter near left"><Dish kind="toast" /></div>
				<div class="cat"><KitchenCat class="w-full" /></div>
				<div class="scatter near right"><Dish kind="pizza" /></div>
				<div class="scatter far right"><Dish kind="greens" /></div>
				{#each ['a', 'b', 'c', 'd'] as mark (mark)}
					<svg
						class="star {mark}"
						viewBox="0 0 42 46"
						fill="none"
						stroke="currentColor"
						stroke-width="3.3"
						stroke-linejoin="round"
						><path d="M22 3Q19 22 3 23Q21 25 19 43Q24 24 39 22Q22 21 22 3Z" /></svg
					>
				{/each}
			</div>
		</section>
		<section id="demo" class="chapter wrap">
			<div class="story">
				<h2>Pizza sounds good. Tuesday? <em>Maybe.</em></h2>
				<p>
					Save a few dinners in your meal pool. When you know who's home and how much energy you've
					got, pick a day to cook one.
				</p>
				<p>Drag the pizza onto Tuesday, or tap it to pick a day. You can always move it back.</p>
				<svg
					class="arrow"
					viewBox="0 0 170 80"
					aria-hidden="true"
					fill="none"
					stroke="currentColor"
					stroke-width="4"
					stroke-linecap="round"
					stroke-linejoin="round"
				>
					<path d="M5 48C44 88 102 66 90 32C77-7 42 63 109 52Q136 48 160 12M132 20l30-11-3 31" />
				</svg>
			</div>
			<PlanDemo />
		</section>
		<section class="servings">
			<div class="chapter wrap">
				<div class="story">
					<h2>One more for breakfast?</h2>
					<p>
						Change the servings for this meal and Maal scales the ingredients. Your original recipe
						stays the same.
					</p>
					<div class="plates" aria-hidden="true">
						{#each Array(portions).keys() as index (index)}
							<div style:--offset={((index - (portions - 1) / 2) * 2) / Math.max(2, portions - 1)}>
								<Dish kind="toast" />
							</div>
						{/each}
					</div>
				</div>
				<div class="recipe">
					<h3>French toast</h3>
					<MealIngredients meal={toast} bind:servings />
				</div>
			</div>
		</section>
		<section class="chapter wrap timing">
			<div class="story">
				<h2>Whose <em>20&nbsp;minutes</em> are we talking about?</h2>
				<p>If the soup takes twice as long in your kitchen, your plan should allow for that.</p>
				<p>
					Check in after dinner. Tell Maal how long it took and whether you'd make it again. Maal
					uses your times to estimate when to start cooking.
				</p>
			</div>
			<div class="clock">
				<svg
					viewBox="0 0 440 440"
					aria-hidden="true"
					stroke="currentColor"
					fill="none"
					stroke-linecap="round"
				>
					<circle cx="220" cy="220" r="217" stroke-width="3" />
					{#each Array(60).keys() as i (i)}
						<path
							d={i % 5 === 0 ? 'M220 18v22' : 'M220 18v6'}
							transform="rotate({i * 6} 220 220)"
							stroke-width={i % 5 === 0 ? 5 : 2}
						/>
					{/each}
					<path class="hand" d="M220 220V53" stroke-width="11" /><circle
						cx="220"
						cy="220"
						r="13"
						fill="currentColor"
					/>
				</svg>
				<CheckInDemo />
			</div>
		</section>
		<section class="sharing">
			<div class="wrap">
				<h2>Who's cooking tonight?</h2>
				<div class="answers">
					<div>
						<h3>Just me</h3>
						<p>
							Sign in once to set up your profile. Save your recipes and plan meals on one device
							for free, even offline.
						</p>
						<p>You can export your recipes and meal plan to a file whenever you like.</p>
						<a class="button" href={login} data-sveltekit-reload
							>Start planning <ArrowRight size={18} /></a
						>
					</div>
					<div>
						<h3>We take turns</h3>
						<p>
							One subscription covers your household. Share the calendar across devices and pick
							who's cooking each meal.
						</p>
						<p>
							You can also import recipes from links and give an AI assistant access to your plan
							through MCP.
						</p>
						<a class="plain" href="#pricing">Household pricing <ArrowDown size={18} /></a>
					</div>
				</div>
			</div>
		</section>
		<section id="pricing" class="wrap">
			<h2>Household pricing</h2>
			<PricingTable pricing={data.pricing} />
		</section>
	</main>
	<footer class="wrap">
		<div class="end">
			<a href="#top" aria-label="Maal, back to top"
				><WordmarkLogo class="w-32 text-[var(--brand-salmon)]" /></a
			>
			<nav aria-label="Legal">
				<a href={resolve('/legal/privacy')}>Privacy Policy</a>
				<a href={resolve('/legal/terms')}>Terms of Use</a>
				<a href={resolve('/legal/cookies')}>Cookie Policy</a>
			</nav>
		</div>
		<nav aria-label={m.landing_languages()}>
			{#each alternates as { locale: language, href } (language)}
				{#if language !== 'x-default'}
					<a
						href={resolve(href as '/')}
						lang={language}
						hreflang={language}
						aria-current={language === locale ? 'page' : undefined}
						data-sveltekit-reload>{languages[language]}</a
					>
				{/if}
			{/each}
		</nav>
	</footer>
</div>

<style>
	:global(html):has(.landing),
	:global(body):has(.landing) {
		height: auto;
		overflow: visible;
	}
	.landing {
		overflow: clip;
		--space: clamp(5rem, 11vw, 11rem);
		font: 550 1.18rem/1.55 var(--planner-font);
	}
	.wrap {
		width: min(100% - 3rem, 74rem);
		margin-inline: auto;
	}
	header,
	nav,
	.actions,
	.end {
		display: flex;
		align-items: center;
	}
	header,
	.end {
		justify-content: space-between;
	}
	header {
		padding-top: 2rem;
	}
	nav,
	.actions {
		gap: clamp(1rem, 3vw, 2.4rem);
		font-size: 1.04rem;
		font-weight: 800;
	}
	.button,
	.plain {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 0.55rem;
		font-weight: 800;
	}
	.button {
		color: var(--background);
		background: var(--foreground);
		border-radius: 3rem;
		padding: 0.8rem 1.4rem;
		font-size: 1rem;
	}
	.button:hover {
		outline: 2px solid var(--foreground);
		outline-offset: 3px;
	}
	.plain {
		min-height: 3rem;
	}
	a:not(.button):hover,
	a[aria-current] {
		text-decoration: underline;
		text-underline-offset: 0.25rem;
	}
	.intro {
		text-align: center;
		padding-top: clamp(4rem, min(8vw, 10svh), 9rem);
		border-bottom: 1px solid var(--border);
	}
	h1,
	h2,
	h3 {
		letter-spacing: -0.046em;
		text-wrap: balance;
		line-height: 1.04;
	}
	h1 {
		font-size: min(7.15vw, 7.3rem);
	}
	.swap {
		display: grid;
		align-items: center;
		height: 1.16em;
		justify-items: center;
	}
	.swap span {
		grid-area: 1/1;
		position: relative;
		visibility: hidden;
		white-space: nowrap;
		letter-spacing: -0.047em;
		font-size: min(1em, calc(161vw / var(--letters)));
	}
	.swap span:first-child {
		visibility: visible;
	}
	.actions {
		justify-content: center;
		margin-top: clamp(2.5rem, 5vw, 5.25rem);
	}
	.actions .button {
		font-size: 1.125rem;
		padding: 1rem 1.75rem;
	}
	.counter {
		display: block;
		position: relative;
		width: min(100%, 100rem);
		height: clamp(17rem, 24vw, 25rem);
		margin: 2rem auto 0;
	}
	.cat,
	.scatter,
	.star {
		position: absolute;
	}
	.cat {
		z-index: 1;
		width: 37%;
		left: 31.5%;
		bottom: 4%;
	}
	.scatter {
		width: 15%;
		bottom: 14%;
		--direction: 1;
		--travel: 155%;
	}
	.scatter.left {
		--direction: -1;
	}
	.far {
		--travel: 255%;
		bottom: 42%;
		rotate: calc(var(--direction) * 16deg);
	}
	.near {
		rotate: calc(var(--direction) * -11deg);
	}
	.far.left {
		left: 1%;
	}
	.far.right {
		right: 1%;
	}
	.near.left {
		left: 14%;
	}
	.near.right {
		right: 14%;
	}
	.star {
		width: 2.4rem;
	}
	.a {
		left: 22%;
		top: 10%;
		rotate: 12deg;
	}
	.b {
		right: 20%;
		top: 14%;
		rotate: -18deg;
	}
	.c {
		left: 6%;
		bottom: 15%;
		scale: 0.62;
	}
	.d {
		right: 7%;
		bottom: 17%;
		scale: 0.65;
	}
	.chapter {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 9%;
		align-items: center;
		padding-block: var(--space);
		min-height: 94svh;
	}
	h2 {
		font-size: clamp(2.6rem, 5vw, 5rem);
		line-height: 1.1;
	}
	em {
		font-style: normal;
		position: relative;
		white-space: nowrap;
	}
	.swap span:after,
	em:after {
		content: '';
		position: absolute;
		width: 95%;
		height: 0.25em;
		left: 2.5%;
		top: calc(100% + 0.12em);
		background: var(--brand-salmon);
		clip-path: polygon(
			0 60%,
			2% 46%,
			17% 23%,
			38% 8%,
			60% 2%,
			85% 12%,
			99% 28%,
			100% 42%,
			97% 47%,
			81% 38%,
			68% 32%,
			56% 30%,
			33% 47%,
			63% 45%,
			79% 59%,
			90% 78%,
			89% 93%,
			72% 79%,
			49% 73%,
			27% 82%,
			15% 96%,
			13% 80%,
			19% 59%,
			1% 77%
		);
	}
	em:after {
		top: auto;
		bottom: 0;
		height: 0.11em;
	}
	:global(.dark) .swap,
	:global(.dark) em {
		color: var(--brand-salmon);
	}
	:global(.dark) .swap span:after,
	:global(.dark) em:after {
		content: none;
	}
	p {
		margin-top: 1.25rem;
		max-width: 38ch;
		text-wrap: pretty;
	}
	.arrow {
		width: 9rem;
		margin: 1.5rem 1rem 0 auto;
	}
	.servings {
		background: var(--dish-toast);
	}
	.plates {
		margin: 2.8rem auto 0;
		display: grid;
		justify-items: center;
	}
	.plates div {
		grid-area: 1/1;
		width: 42%;
		transform: translateX(calc(var(--offset) * 69%)) rotate(calc(var(--offset) * 13deg));
	}
	.recipe {
		font-size: 1.3rem;
	}
	.recipe > h3,
	.answers h3 {
		margin-bottom: 1.75rem;
		font-size: clamp(2.125rem, 3vw, 3rem);
	}
	.recipe :global(section h3) {
		font-size: 1.125rem;
	}
	.clock {
		position: relative;
		display: grid;
		place-items: end center;
		aspect-ratio: 1;
		width: 100%;
		margin-bottom: 2rem;
	}
	.clock > svg {
		position: absolute;
		top: 0;
		width: 85%;
		max-width: 28rem;
	}
	.hand {
		transform-origin: center;
		transform: rotate(45deg);
		stroke: var(--brand-salmon);
	}
	.sharing {
		background: var(--dish-noodles);
		padding-block: var(--space);
	}
	.answers {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 9%;
		margin-top: 4rem;
	}
	.answers a {
		margin-top: 2rem;
		font-size: 1.1rem;
	}
	#pricing {
		padding-block: var(--space);
		max-width: 54rem;
	}
	#pricing h2 {
		margin-bottom: 3rem;
	}
	footer {
		border-top: 1px solid var(--border);
		padding-block: 3rem;
	}
	footer nav {
		flex-wrap: wrap;
		font-size: 0.95rem;
		gap: 0.5rem 1.75rem;
	}
	footer > nav {
		margin-top: 2rem;
		color: var(--muted-foreground);
	}
	footer nav a {
		padding: 0.35rem 0;
	}
	@media (width < 58rem) {
		.chapter {
			gap: 5%;
		}
		.clock {
			min-height: 23rem;
		}
		.clock > svg {
			width: 95%;
		}
		.landing {
			font-size: 1.1rem;
		}
		.counter {
			height: 28vw;
		}
		.cat {
			width: 43%;
			left: 28.5%;
		}
		.star {
			width: 1.5rem;
		}
	}
	@media (width < 46rem) {
		header {
			padding-top: 1.2rem;
		}
		h1 {
			font-size: 11.2vw;
			line-height: 1.04;
		}
		h1 > span:first-child {
			display: block;
		}
		.swap {
			height: 2.15em;
		}
		.swap span {
			white-space: normal;
			text-wrap: balance;
			font-size: min(1em, calc(288vw / var(--letters)));
			padding-inline: 0.25em;
		}
		.actions {
			flex-direction: column;
			gap: 0.4rem;
			margin-top: 2.25rem;
		}
		.counter {
			height: 53vw;
			margin-top: 1rem;
		}
		.cat {
			width: 63%;
			left: 18.5%;
			bottom: 1%;
		}
		.scatter {
			width: 22%;
		}
		.near {
			display: none;
		}
		.far {
			bottom: 58%;
		}
		.star {
			width: 1.3rem;
		}
		.a {
			left: 29%;
		}
		.b {
			right: 29%;
		}
		.chapter,
		.answers {
			grid-template-columns: 100%;
			gap: 3rem;
			min-height: 0;
		}
		.clock {
			width: min(100%, 28rem);
			margin: 2rem auto;
		}
		.clock > svg {
			width: 100%;
		}
		.arrow {
			width: 5.5rem;
			rotate: 90deg;
			margin: 2.2rem auto 0;
		}
		.end {
			flex-direction: column;
			align-items: start;
			gap: 2rem;
		}
		.recipe {
			font-size: 1.1rem;
		}
		.answers {
			margin-top: 3rem;
		}
		header nav {
			gap: 0.7rem;
			font-size: 0.9rem;
		}
		header .button {
			font-size: 0.875rem;
			padding: 0.75rem 0.9rem;
		}
	}
	@media (prefers-reduced-motion: no-preference) {
		.swap span {
			animation: swap 55s calc(var(--slot) * 5s) infinite;
		}
	}
	@keyframes swap {
		9.09%,
		100% {
			visibility: hidden;
			transform: translateY(4px);
		}
		0%,
		8.82% {
			visibility: visible;
			transform: none;
		}
	}
	@supports (animation-timeline: view()) {
		@media (prefers-reduced-motion: no-preference) {
			.intro {
				view-timeline: --hero;
			}
			.scatter,
			.cat,
			.star {
				animation: gather linear both;
				animation-timeline: --hero;
				animation-range: exit-crossing 0% exit-crossing 83%;
			}
			.cat {
				animation-name: peek;
			}
			.star {
				animation-name: sparkle;
			}
			.arrow {
				animation: draw linear both;
				animation-timeline: view();
				animation-range: entry 0% cover 27%;
				stroke-dasharray: 310;
			}
			.plates {
				view-timeline: --breakfast;
			}
			.plates div {
				animation: share both linear;
				animation-timeline: --breakfast;
				animation-range: entry 0% cover 52%;
			}
			.clock {
				view-timeline: --dinner;
			}
			.hand {
				animation: tick linear both;
				animation-timeline: --dinner;
				animation-range: cover 0% cover 90%;
			}
		}
	}
	@keyframes gather {
		0%,
		8% {
			transform: none;
		}
		43% {
			transform: translate(calc(var(--direction) * -45%), -62%)
				rotate(calc(24deg * var(--direction)));
		}
		90%,
		100% {
			transform: translate(calc(var(--direction) * var(--travel) * -1), 0)
				rotate(calc(-50deg * var(--direction))) scale(0.22);
			opacity: 0;
		}
	}
	@keyframes peek {
		to {
			transform: scale(1.09) translateY(-8%);
		}
	}
	@keyframes sparkle {
		50% {
			transform: rotate(95deg) scale(1.4);
		}
		to {
			transform: rotate(180deg) scale(0);
		}
	}
	@keyframes draw {
		from {
			stroke-dashoffset: 310;
		}
		to {
			stroke-dashoffset: 0;
		}
	}
	@keyframes share {
		from {
			transform: translateX(0) rotate(0);
		}
	}
	@keyframes tick {
		from {
			transform: rotate(-85deg);
		}
		to {
			transform: rotate(95deg);
		}
	}
</style>
