<script lang="ts">
	import { resolve } from '$app/paths';
	import { onMount } from 'svelte';
	import { toggleMode } from 'mode-watcher';
	import ArrowRightIcon from '@lucide/svelte/icons/arrow-right';
	import GithubIcon from '@lucide/svelte/icons/github';
	import MoonIcon from '@lucide/svelte/icons/moon';
	import SunIcon from '@lucide/svelte/icons/sun';
	import CookPaceScene from '$lib/components/marketing/cook-pace-scene.svelte';
	import HeroBoardDemo from '$lib/components/marketing/hero-board-demo.svelte';
	import HouseholdMcpScene from '$lib/components/marketing/household-mcp-scene.svelte';
	import PoolToWeekScene from '$lib/components/marketing/pool-to-week-scene.svelte';
	import PricingTable from '$lib/components/marketing/pricing-table.svelte';
	import ServingsScaleDemo from '$lib/components/marketing/servings-scale-demo.svelte';
	import PublicHead from '$lib/components/public-head.svelte';
	import WordmarkLogo from '$lib/components/wordmark-logo.svelte';
	import * as m from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';
	import { alternatesFor, canonicalOrigin } from '$lib/public-site';
	import type { PageData } from './$types';

	const brand = '#fe7156';
	const phrases = [
		'executive dysfunction',
		"people who can't meal plan",
		'tab-hoarders',
		'real life',
		'low spoons',
		'households with moving parts',
		'the 5PM food panic',
		'fridge-staring season',
		'people who live on backup meals',
		'imperfect weeks',
		'decision fatigue'
	] as const;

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

	let { data }: { data: PageData } = $props();

	const locale = getLocale();
	const alternates = alternatesFor('/');
	const canonical = alternates.find((alternate) => alternate.locale === locale)!.url;
	const title = 'Maal · Meal planning built for real life';
	const description =
		'A local-first meal planner and recipe library for real weeks. Float meals in a pool, learn your real cook times, and sync your household when you want.';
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
				offers: { '@type': 'Offer', name: 'Free on one device', price: 0, url: canonical }
			}
		]
	};

	let phraseIndex = $state(0);
	let rootElement: HTMLDivElement;

	const year = new Date().getFullYear();

	onMount(() => {
		const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
		let phraseInterval: ReturnType<typeof setInterval> | undefined;

		const startPhraseCycle = () => {
			if (phraseInterval) clearInterval(phraseInterval);
			if (reducedMotionQuery.matches) return;
			phraseInterval = setInterval(() => {
				phraseIndex = (phraseIndex + 1) % phrases.length;
			}, 3400);
		};
		startPhraseCycle();

		const scenes = Array.from(rootElement.querySelectorAll<HTMLElement>('[data-scroll-scene]'));
		let frameId = 0;

		const updateScrollVars = () => {
			frameId = 0;
			const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
			const pageProgress = Math.min(1, Math.max(0, window.scrollY / maxScroll));
			rootElement.style.setProperty('--page-p', pageProgress.toFixed(4));

			if (reducedMotionQuery.matches) {
				for (const scene of scenes) scene.style.setProperty('--p', '1');
				return;
			}

			const viewportHeight = window.innerHeight || 1;
			for (const scene of scenes) {
				const rect = scene.getBoundingClientRect();
				const totalTravel = Math.max(1, rect.height - viewportHeight * 0.45);
				const progress = Math.min(1, Math.max(0, (viewportHeight * 0.72 - rect.top) / totalTravel));
				scene.style.setProperty('--p', progress.toFixed(4));
			}
		};

		const scheduleUpdate = () => {
			if (frameId) return;
			frameId = requestAnimationFrame(updateScrollVars);
		};

		updateScrollVars();
		window.addEventListener('scroll', scheduleUpdate, { passive: true });
		window.addEventListener('resize', scheduleUpdate, { passive: true });
		reducedMotionQuery.addEventListener('change', () => {
			startPhraseCycle();
			scheduleUpdate();
		});

		return () => {
			if (phraseInterval) clearInterval(phraseInterval);
			if (frameId) cancelAnimationFrame(frameId);
			window.removeEventListener('scroll', scheduleUpdate);
			window.removeEventListener('resize', scheduleUpdate);
		};
	});
</script>

<PublicHead {title} {description} {canonical} {alternates} {structuredData} />

<div bind:this={rootElement} class="maal-public min-h-svh bg-background text-foreground">
	<header class="sticky top-0 z-50 border-b border-border/80 bg-background/90 backdrop-blur-md">
		<div class="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-5 md:px-8">
			<a
				href={resolve('/')}
				aria-label="Maal home"
				class="inline-flex items-center text-[var(--brand-salmon)]"
			>
				<WordmarkLogo class="h-6 w-[4.75rem]" />
			</a>

			<nav
				aria-label="Sections"
				class="hidden items-center gap-7 text-sm font-medium text-muted-foreground md:flex"
			>
				<a href="#the-board" class="transition-colors hover:text-foreground">The board</a>
				<a href="#cook-pace" class="transition-colors hover:text-foreground">Cook pace</a>
				<a href="#household" class="transition-colors hover:text-foreground">Household</a>
				<a href="#pricing" class="transition-colors hover:text-foreground">Pricing</a>
			</nav>

			<div class="flex items-center gap-2.5">
				<button
					type="button"
					onclick={toggleMode}
					aria-label="Toggle color theme"
					class="inline-flex size-9 items-center justify-center rounded-full border border-border bg-background text-muted-foreground transition-colors duration-[var(--duration-quick)] hover:bg-surface-subtle hover:text-foreground"
				>
					<SunIcon class="hidden size-4 dark:block" />
					<MoonIcon class="block size-4 dark:hidden" />
				</button>
				<a
					href={resolve('/plan')}
					data-sveltekit-reload
					class="inline-flex h-9 items-center gap-1.5 rounded-full bg-[var(--brand-salmon)] px-4 text-sm font-bold text-white transition-[transform,box-shadow] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] hover:-translate-y-0.5 hover:shadow-[0_10px_24px_-8px_rgb(254_113_86_/_0.55)]"
				>
					Start planning
					<ArrowRightIcon class="size-3.5" aria-hidden="true" />
				</a>
			</div>
		</div>
		<div
			aria-hidden="true"
			class="scroll-progress-bar h-[2px] w-full origin-left bg-[var(--brand-salmon)]"
		></div>
	</header>

	<main>
		<section class="mx-auto max-w-7xl px-5 pt-12 pb-12 md:px-8 md:pt-16 md:pb-16">
			<div class="max-w-5xl">
				<h1
					class="text-[2.35rem] leading-[1.08] tracking-[-0.035em] text-foreground sm:text-5xl lg:text-[3.25rem]"
				>
					<span class="block">Meal planning built for</span>
					<span class="phrase-reserve mt-1 text-[var(--brand-salmon)]">
						{#each phrases as phrase, index (phrase)}
							<span
								aria-hidden={index !== phraseIndex}
								class="phrase-slot"
								class:is-active={index === phraseIndex}
							>
								{phrase}
							</span>
						{/each}
					</span>
				</h1>

				<p class="mt-5 max-w-xl text-base leading-relaxed text-muted-foreground sm:text-lg">
					Float meal ideas in a pool until you know which night works. Maal runs offline on your
					device for free, learns how long cooking actually takes you, and syncs your household when
					you add a plan.
				</p>

				<div class="mt-7 flex flex-wrap items-center gap-3">
					<a
						href={resolve('/plan')}
						data-sveltekit-reload
						class="inline-flex h-12 items-center gap-2 rounded-full bg-[var(--brand-salmon)] px-6 text-sm font-bold text-white transition-[transform,box-shadow] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] hover:-translate-y-0.5 hover:shadow-[0_12px_28px_-8px_rgb(254_113_86_/_0.55)]"
					>
						Start planning
						<ArrowRightIcon class="size-4" aria-hidden="true" />
					</a>
					<a
						href="#pricing"
						class="inline-flex h-12 items-center rounded-full border border-border bg-background px-6 text-sm font-semibold text-foreground transition-colors duration-[var(--duration-quick)] hover:bg-surface-subtle"
					>
						See pricing
					</a>
				</div>
			</div>

			<div
				id="the-board"
				data-scroll-scene="hero-board"
				class="hero-board-stage mt-12 scroll-mt-24 md:mt-16"
			>
				<div class="hero-board-plane">
					<HeroBoardDemo />
				</div>
			</div>
		</section>

		<PoolToWeekScene />

		<div id="cook-pace" class="scroll-mt-16">
			<CookPaceScene />
		</div>

		<ServingsScaleDemo />

		<div id="household" class="scroll-mt-16">
			<HouseholdMcpScene />
		</div>

		<section id="pricing" class="scroll-mt-16 border-t border-border/70 bg-background">
			<div class="mx-auto max-w-7xl px-5 py-20 md:px-8 lg:py-28">
				<div class="max-w-2xl space-y-4">
					<h2 class="text-3xl leading-[1.08] tracking-[-0.03em] text-foreground sm:text-4xl">
						Free on one device. Subscribe per household.
					</h2>
					<p class="text-base leading-relaxed text-muted-foreground">
						One device gets the full calendar, recipe library, check-ins, offline use, and portable
						exports with no account required. One Maal plan covers every member of your household
						for sync, shared planning, recipe URL import, and authenticated MCP access.
					</p>
				</div>

				<div class="mt-10 grid gap-8 border-y border-border/70 py-6 text-sm md:grid-cols-2">
					<div class="space-y-2">
						<h3 class="text-base text-foreground">Free on one device</h3>
						<p class="leading-relaxed text-muted-foreground">
							Day, multi-day, and month views, undated meal pool, mental-load cues, learned cook
							times, recipe scaling, and full offline storage in your browser.
						</p>
					</div>
					<div class="space-y-2">
						<h3 class="text-base text-foreground">Maal plan for your household</h3>
						<p class="leading-relaxed text-muted-foreground">
							Multi-device sync, shared household meal plans and check-ins, recipe URL imports, and
							scoped MCP keys for your AI assistants.
						</p>
					</div>
				</div>

				<div class="mt-10">
					<PricingTable pricing={data.pricing} signedIn={false} {brand} />
				</div>
			</div>
		</section>

		<section class="border-t border-border/70 bg-surface-subtle/60">
			<div
				class="mx-auto flex max-w-7xl flex-col items-start justify-between gap-6 px-5 py-16 md:flex-row md:items-center md:px-8 lg:py-20"
			>
				<div class="max-w-xl space-y-2">
					<h2 class="text-2xl leading-tight tracking-[-0.025em] text-foreground sm:text-3xl">
						Plan tonight without committing to the whole month.
					</h2>
					<p class="text-sm leading-relaxed text-muted-foreground">
						Open Maal directly in your browser. Your data stays on your device unless you turn on
						household sync.
					</p>
				</div>
				<a
					href={resolve('/plan')}
					data-sveltekit-reload
					class="inline-flex h-12 shrink-0 items-center gap-2 rounded-full bg-[var(--brand-salmon)] px-6 text-sm font-bold text-white transition-[transform,box-shadow] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] hover:-translate-y-0.5 hover:shadow-[0_12px_28px_-8px_rgb(254_113_86_/_0.55)]"
				>
					Open Maal
					<ArrowRightIcon class="size-4" aria-hidden="true" />
				</a>
			</div>
		</section>
	</main>

	<footer class="border-t border-border/80 bg-background">
		<div class="mx-auto max-w-7xl space-y-8 px-5 py-12 md:px-8">
			<div class="flex flex-wrap items-center justify-between gap-6">
				<div class="flex items-center gap-5">
					<span class="text-[var(--brand-salmon)]">
						<WordmarkLogo class="h-6 w-[4.75rem]" />
					</span>
					<a
						href="https://github.com/mia-cx/maal"
						class="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
					>
						<GithubIcon class="size-4" aria-hidden="true" />
						GitHub
					</a>
					<a
						href="mailto:maal@mia.cx"
						class="text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
					>
						maal@mia.cx
					</a>
				</div>

				<nav
					aria-label="Legal"
					class="flex flex-wrap items-center gap-5 text-sm text-muted-foreground"
				>
					<span>© {year} Maal</span>
					<a href={resolve('/legal/privacy')} class="hover:text-foreground">Privacy Policy</a>
					<a href={resolve('/legal/terms')} class="hover:text-foreground">Terms of Use</a>
					<a href={resolve('/legal/cookies')} class="hover:text-foreground">Cookie Policy</a>
				</nav>
			</div>

			<nav
				aria-label={m.landing_languages()}
				class="flex flex-wrap gap-x-4 gap-y-2 border-t border-border/60 pt-6 text-xs text-muted-foreground"
			>
				{#each alternates as { locale: language, href } (language)}
					{#if language !== 'x-default'}
						<a
							href={resolve(href as '/')}
							lang={language}
							hreflang={language}
							aria-current={language === locale ? 'page' : undefined}
							data-sveltekit-reload
							class="transition-colors hover:text-foreground aria-[current=page]:font-semibold aria-[current=page]:text-foreground"
						>
							{languages[language]}
						</a>
					{/if}
				{/each}
			</nav>
		</div>
	</footer>
</div>

<style>
	.maal-public {
		--page-p: 0;
	}

	.scroll-progress-bar {
		transform: scaleX(var(--page-p));
		will-change: transform;
	}

	@supports (animation-timeline: scroll(root block)) {
		@keyframes maal-page-progress {
			from {
				transform: scaleX(0);
			}
			to {
				transform: scaleX(1);
			}
		}

		.scroll-progress-bar {
			animation: maal-page-progress linear both;
			animation-timeline: scroll(root block);
		}
	}

	/* Zero-shift reserved-space phrase stack: every phrase shares cell 1/1. */
	.phrase-reserve {
		display: inline-grid;
		vertical-align: top;
	}

	.phrase-slot {
		grid-area: 1 / 1;
		opacity: 0;
		visibility: hidden;
		transform: translate3d(0, var(--distance-base), 0);
		filter: blur(var(--blur-small));
		transition:
			opacity var(--duration-fast) var(--ease-smooth-out),
			transform var(--duration-fast) var(--ease-smooth-out),
			filter var(--duration-fast) var(--ease-smooth-out),
			visibility 0s linear var(--duration-fast);
	}

	.phrase-slot.is-active {
		opacity: 1;
		visibility: visible;
		transform: translate3d(0, 0, 0);
		filter: blur(0);
		transition:
			opacity var(--duration-fast) var(--ease-smooth-out),
			transform var(--duration-fast) var(--ease-smooth-out),
			filter var(--duration-fast) var(--ease-smooth-out),
			visibility 0s linear 0s;
	}

	/* Hero live board scroll-unfold */
	.hero-board-stage {
		--p: 1;
		perspective: 1400px;
	}

	.hero-board-plane {
		--unfold: clamp(0, calc(var(--p) * 1.45), 1);
		transform: rotateX(calc((1 - var(--unfold)) * 5.5deg))
			scale(calc(0.975 + var(--unfold) * 0.025));
		transform-origin: top center;
		will-change: transform;
	}

	@media (prefers-reduced-motion: reduce) {
		.phrase-slot,
		.phrase-slot.is-active {
			transform: none;
			filter: none;
			transition: none;
		}
		.hero-board-plane {
			transform: none;
		}
		.scroll-progress-bar {
			animation: none;
		}
	}
</style>
