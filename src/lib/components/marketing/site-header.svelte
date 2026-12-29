<!--
@component
The header of every public page. At the top it lies flat on the page. While the first screen scrolls
away, a veil grows out from under it, in which the page blurs and fades into the background, and the
header lifts off as a floating pill. A line on the pill shows how far the page is read.

Everything follows the scroll and only changes `transform` and `opacity`, which costs no layout or
painting. Without scroll timelines, a listener moves the same animations. With reduced motion,
nothing moves: the pill and the background fade in.
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import * as m from '$lib/paraglide/messages';
	import { localizeHref } from '$lib/paraglide/runtime';
	import WordmarkLogo from '$lib/components/wordmark-logo.svelte';

	const home = resolve(localizeHref('/') as '/(public)');
	let {
		pricingHref = `${home}#pricing`,
		scroller
	}: {
		pricingHref?: string;
		/** What scrolls under the header, when that is not the page itself. */
		scroller?: HTMLElement;
	} = $props();

	/**
	 * The blur gets stronger towards the header. Each strength, in pixels, is one band that slides to
	 * its place. Three low bands look the same as many tall ones, and what a blur costs is its area.
	 * Never scale a band instead: Chromium then shows a mirror image of the page in it.
	 */
	const blurs = [1.5, 4.5, 12];
	/** This computer draws the blur too slowly, so the header goes on without it. */
	let plain = $state(false);

	/** From the background to nothing, slowly at both ends, so that no edge shows. */
	const fade = Array.from({ length: 9 }, (_, index) => {
		const part = index / 8;
		const left = (1 - part) ** 2 * (1 + 2 * part);
		return `color-mix(in oklab, var(--background) ${(left * 100).toFixed(1)}%, transparent) ${part * 100}%`;
	}).join(', ');

	/** The part of the first screen over which the header changes. The same as in the styles. */
	const changeOver = 0.6;
	let header: HTMLElement;

	/** Moves the animations where CSS can't follow the scroll by itself. */
	const followScroll = (source: HTMLElement | Window) => {
		const page = scroller ?? document.documentElement;
		let frame = 0;
		const follow = () => {
			frame ||= requestAnimationFrame(() => {
				frame = 0;
				const change = page.scrollTop / (page.clientHeight * changeOver);
				const read = page.scrollTop / Math.max(1, page.scrollHeight - page.clientHeight);
				header.style.setProperty('--change', String(Math.min(1, change)));
				header.style.setProperty('--read', String(Math.min(1, read)));
			});
		};
		follow();
		source.addEventListener('scroll', follow, { passive: true });
		window.addEventListener('resize', follow);
		return () => {
			cancelAnimationFrame(frame);
			source.removeEventListener('scroll', follow);
			window.removeEventListener('resize', follow);
		};
	};

	/**
	 * A blur is drawn again for every step of a scroll. A graphics chip does that in no time, and a
	 * computer without one can't keep up. So this times the first frames in which someone scrolls.
	 */
	const watchFrames = (source: HTMLElement | Window) => {
		/** Half the usual 60 frames a second is 33 ms. */
		const slowMs = 25;
		const gaps: number[] = [];
		let frame = 0;
		let scrolledAt = 0;
		const time = (last: number) => (now: number) => {
			frame = 0;
			gaps.push(now - last);
			if (gaps.length >= 10 && gaps.toSorted((a, b) => a - b)[gaps.length >> 1]! > slowMs) {
				plain = true;
			}
			if (plain || gaps.length >= 40) stop();
			else if (now - scrolledAt < 100) frame = requestAnimationFrame(time(now));
		};
		const scrolled = () => {
			scrolledAt = performance.now();
			frame ||= requestAnimationFrame((now) => (frame = requestAnimationFrame(time(now))));
		};
		const stop = () => {
			cancelAnimationFrame(frame);
			source.removeEventListener('scroll', scrolled);
		};
		source.addEventListener('scroll', scrolled, { passive: true });
		return stop;
	};

	// Runs again once the page that holds this header knows its `scroller`.
	$effect(() => {
		const source = scroller ?? window;
		const stopWatching = watchFrames(source);
		const stopFollowing = CSS.supports('animation-timeline: scroll()')
			? undefined
			: followScroll(source);
		return () => {
			stopWatching();
			stopFollowing?.();
		};
	});
</script>

<header bind:this={header} class="site-header" class:plain>
	<div class="veil" aria-hidden="true">
		{#each blurs as blur, index (blur)}
			<div class="band" style:--at={1 - (index + 0.5) / blurs.length} style:--blur="{blur}px"></div>
		{/each}
		<div class="fade" style:background-image="linear-gradient(to bottom, {fade})"></div>
	</div>
	<div class="pill" aria-hidden="true"><div class="read"></div></div>
	<a class="logo" href={home} aria-label={m.landing_home()}>
		<WordmarkLogo class="h-6 w-20" />
	</a>
	<nav aria-label={m.landing_nav()}>
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- every caller resolves it -->
		<a href={pricingHref}>{m.landing_pricing()}</a>
		<a class="open" href={resolve('plan')} data-sveltekit-reload>{m.landing_open()}</a>
	</nav>
</header>

<style>
	.site-header {
		--logo-inset: 1.4rem;
		/* From the edge of the pill to the edge of the page's text, where the logo starts. */
		--text-edge: calc((min(100vw - 1.5rem, 85.5rem) - min(100vw - 2.5rem, 84rem)) / 2);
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
		padding: 0.4rem 0.4rem 0.4rem var(--logo-inset);
		isolation: isolate;
	}

	.veil {
		/* How far down it blurs when it is tallest, and once it has settled. */
		--tallest: 10rem;
		--settled: 6.5rem;
		position: fixed;
		z-index: -2;
		inset: 0 0 auto;
		pointer-events: none;
	}
	.band,
	.fade {
		position: absolute;
		top: 0;
		right: 0;
		left: 0;
	}
	/* `--at` is the middle of the band: 0 at the top of the screen, 1 where the blur ends. */
	.band {
		height: 5rem;
		mask-image: linear-gradient(transparent, black 33%, black 67%, transparent);
		backdrop-filter: blur(var(--blur));
		transition:
			opacity var(--duration-fast),
			visibility var(--duration-fast);
	}
	.plain .band {
		visibility: hidden;
		opacity: 0;
	}
	.fade {
		height: 13rem;
		transform-origin: top;
	}

	.pill {
		position: absolute;
		z-index: -1;
		inset: 0;
		overflow: clip;
		border: 1px solid var(--border);
		border-radius: 999px;
		background: var(--background);
		transition: background var(--duration-fast);
	}
	/* See-through only where the page behind it is blurred. Sharp letters would run through the links. */
	@supports (backdrop-filter: blur(1px)) {
		@media (prefers-reduced-motion: no-preference) {
			.site-header:not(.plain) .pill {
				background: color-mix(in oklab, var(--background) 72%, transparent);
			}
		}
	}
	/* From curve to curve. The ends of the pill clip it to a point. */
	.read {
		position: absolute;
		right: 1rem;
		bottom: 0;
		left: 1rem;
		height: 2px;
		background: var(--brand-salmon);
		transform-origin: left;
	}

	.logo {
		display: inline-flex;
		min-height: 2.75rem;
		align-items: center;
		color: var(--brand-salmon);
	}
	nav {
		display: flex;
		align-items: center;
		gap: 0.25rem;
		font-size: 0.9375rem;
		font-weight: 600;
	}
	nav a {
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
		.site-header {
			--logo-inset: 1rem;
		}
		nav a {
			padding-inline: 0.7rem;
		}
	}

	/*
	 * The script plays these by hand: a paused second, of which `--change` is the part that passed.
	 * Written out, because the build shortens an `animation` without a name to `none`.
	 */
	.band,
	.fade,
	.pill,
	.logo,
	.read {
		animation-delay: calc(var(--change, 0) * -1s);
		animation-duration: 1s;
		animation-fill-mode: both;
		animation-play-state: paused;
		animation-timing-function: linear;
	}
	.band {
		animation-name: slide;
	}
	.fade {
		animation-name: grow;
	}
	.pill {
		animation-name: lift;
	}
	.logo {
		animation-name: step-in;
	}
	.read {
		animation-name: read;
		animation-delay: calc(var(--read, 0) * -1s);
	}
	@supports (animation-timeline: scroll()) {
		.band,
		.fade,
		.pill,
		.logo,
		.read {
			animation-delay: 0s;
			animation-duration: auto;
			animation-play-state: running;
			animation-timeline: var(--page-scroll, scroll());
		}
		.band,
		.fade,
		.pill,
		.logo {
			animation-range-start: 0px;
			animation-range-end: 60svh;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.band,
		.read {
			display: none;
		}
		.logo {
			animation: none;
		}
		.fade {
			animation-name: appear;
			transform: scaleY(0.6);
		}
		.pill {
			animation-name: appear;
		}
	}

	/* Off the screen, down to its place in the tallest blur, and back up to where it stays. */
	@keyframes slide {
		0% {
			transform: translateY(-100%);
		}
		16% {
			transform: translateY(calc(var(--at) * var(--tallest) - 50%));
		}
		100% {
			transform: translateY(calc(var(--at) * var(--settled) - 50%));
		}
	}
	@keyframes grow {
		0% {
			transform: scaleY(0);
		}
		16% {
			transform: scaleY(1);
		}
		100% {
			transform: scaleY(0.6);
		}
	}
	@keyframes lift {
		0%,
		4% {
			opacity: 0;
			transform: scale(1.02, 1.2);
		}
		34%,
		100% {
			opacity: 1;
			transform: none;
		}
	}
	@keyframes step-in {
		0%,
		4% {
			transform: translateX(calc(var(--text-edge) - var(--logo-inset)));
		}
		34%,
		100% {
			transform: none;
		}
	}
	@keyframes appear {
		0%,
		4% {
			opacity: 0;
		}
		34%,
		100% {
			opacity: 1;
		}
	}
	@keyframes read {
		from {
			transform: scaleX(0);
		}
		to {
			transform: scaleX(1);
		}
	}
</style>
