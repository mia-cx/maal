<script lang="ts">
	import { prefersReducedMotion } from 'svelte/motion';
	import { resolve } from '$app/paths';
	import { ArrowRight } from '@lucide/svelte';
	import * as m from '$lib/paraglide/messages';
	import SketchedUnderline from '../sketched-underline.svelte';
	import HeroCat from './hero-cat.svelte';
	import HeroDish from './hero-dish.svelte';

	const seats = [
		[m.landing_for_dysfunction(), 'pot'],
		[m.landing_for_weeks(), 'pizza'],
		[m.landing_for_planless(), 'greens'],
		[m.landing_for_tabs(), 'pancakes'],
		[m.landing_for_life(), 'burger'],
		[m.landing_for_spoons(), 'sushi'],
		[m.landing_for_households(), 'cake'],
		[m.landing_for_panic(), 'taco'],
		[m.landing_for_fridge(), 'dumplings'],
		[m.landing_for_backup(), 'noodles'],
		[m.landing_for_decisions(), 'toast']
	] as const;
	const start = m.landing_headline_start();
	const end = m.landing_headline_end();
	const headline = `${start} ${end}`;
	/** Letters in the longer line when the phrase breaks into two as evenly as it can. */
	const longerLine = (phrase: string) => {
		const words = `${phrase}.`.split(' ');
		const breaks = words.map((_, index) =>
			Math.max(words.slice(0, index).join(' ').length, words.slice(index).join(' ').length)
		);
		return Math.min(...breaks);
	};

	/** How long a phrase stays before the next one. */
	const PHRASE_MS = 4_000;

	let selected = $state(0);
	/** Someone points at the phrase or moves through the phrases with the keyboard. */
	let held = $state(false);
	let hero: HTMLElement;
	let inView = $state(true);
	let visibilityState = $state<DocumentVisibilityState>('visible');
	const rotates = $derived(
		!held && !prefersReducedMotion.current && inView && visibilityState === 'visible'
	);
	const wrap = (index: number) => (index + seats.length) % seats.length;
	const middle = Math.floor(seats.length / 2);

	$effect(() => {
		// Reading `scrollY` instead would make the browser lay out the whole page while it loads.
		const observer = new IntersectionObserver(([entry]) => (inView = entry.isIntersecting));
		observer.observe(hero);
		return () => observer.disconnect();
	});

	$effect(() => {
		if (!rotates) return;
		// Reading `selected` here gives a phrase someone picked its full time too.
		const next = wrap(selected + 1);
		const timer = setTimeout(() => (selected = next), PHRASE_MS);
		return () => clearTimeout(timer);
	});
</script>

<svelte:document bind:visibilityState />

{#snippet arrow()}
	<svg
		viewBox="0 0 56 48"
		fill="none"
		stroke="currentColor"
		stroke-width="4"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
	>
		<path d="M5 26Q25 23 50 24M34 8Q42 18 51 24Q41 30 33 40" />
	</svg>
{/snippet}

<section class="hero" bind:this={hero}>
	<div class="invitation">
		<h1
			aria-label="{headline} {seats[selected][0]}."
			style:--letters={headline.length}
			style:--line-letters={Math.max(start.length, end.length)}
		>
			{start} <span class="lead">{end}</span>
			<span
				class="slot"
				role="radiogroup"
				tabindex="-1"
				aria-label={headline}
				onpointerenter={() => (held = true)}
				onpointerleave={() => (held = false)}
				onfocusin={(event) => (held ||= (event.target as Element).matches(':focus-visible'))}
				onfocusout={() => (held = false)}
			>
				{#each seats as [phrase], index (phrase)}
					<input
						type="radio"
						name="audience"
						id="seat-{index}"
						aria-label={phrase}
						class="sr-only"
						value={index}
						bind:group={selected}
					/>
					<span class="choice" aria-hidden="true">
						<label class="prev" for="seat-{wrap(index - 1)}">{@render arrow()}</label>
						<span
							class="phrase"
							style:--letters={phrase.length}
							style:--line-letters={longerLine(phrase)}
						>
							{phrase}.
							<SketchedUnderline seed={index} />
						</span>
						<label class="next" for="seat-{wrap(index + 1)}">{@render arrow()}</label>
					</span>
				{/each}
			</span>
		</h1>
		<a href={resolve('/plan')} data-sveltekit-reload>{m.landing_start()} <ArrowRight size={20} /></a
		>
	</div>
	<div class="table" aria-hidden="true">
		<div class="cat"><HeroCat /></div>
		<svg
			class="sparkles"
			viewBox="0 0 600 160"
			fill="none"
			stroke="currentColor"
			stroke-width="3.2"
			stroke-linejoin="round"
		>
			<path
				d="M98 37Q96 55 79 56Q96 59 96 76Q100 58 115 58Q98 55 98 37ZM60 84Q59 95 49 95Q60 97 60 108Q62 97 72 97Q61 94 60 84ZM502 15Q499 34 485 34Q501 36 502 54Q505 36 520 36Q503 32 502 15ZM555 85Q554 98 541 98Q553 101 554 113Q557 100 568 99Q556 96 555 85Z"
			/>
		</svg>
		<!-- The farthest dish changes sides off screen, so the table wraps in both directions. -->
		{#each seats as [phrase, kind], index (kind)}
			{@const offset = wrap(index - selected + middle) - middle}
			<div class="dish" style:--offset={offset} class:away={Math.abs(offset) === middle}>
				<HeroDish {kind} />
				{#if offset !== 0}
					<label class="serve" for="seat-{index}" aria-label={phrase}></label>
				{/if}
			</div>
		{/each}
	</div>
</section>

<style>
	.hero {
		--plate-size: min(20vw, 26svh);
		--seat-width: 20vw;
		--cat-size: min(22vw, 33svh);
		display: flex;
		flex-direction: column;
		min-height: 100svh;
		padding-top: 5rem;
		text-align: center;
	}
	.invitation {
		margin-block: auto;
		padding: 1.5rem 0;
	}
	h1 {
		/* Each language gets one line, however long its headline is. */
		font-size: min(7.25vw, 12svh, 8rem, calc(167vw / var(--letters)));
		letter-spacing: var(--tracking-display);
		line-height: 1.06;
	}
	.slot {
		display: grid;
		position: relative;
		width: 12em;
		max-width: 100%;
		margin: 0.05em auto 0;
	}
	.choice {
		display: none;
		grid-template-columns: max(0.75em, 44px) 1fr max(0.75em, 44px);
		align-items: center;
		justify-items: center;
		min-height: 1.12em;
	}
	input:checked + .choice {
		display: grid;
	}
	input:focus-visible + .choice label {
		outline: 2px solid;
		outline-offset: 2px;
	}
	.choice label {
		display: grid;
		width: 100%;
		aspect-ratio: 1;
		place-items: center;
		cursor: pointer;
		border-radius: 50%;
	}
	label svg {
		width: 70%;
	}
	.prev {
		transform: rotate(180deg);
	}
	.phrase {
		position: relative;
		font-size: min(1em, calc(18em / var(--letters)));
		letter-spacing: var(--tracking-display);
	}
	a {
		display: inline-flex;
		align-items: center;
		gap: 0.85rem;
		margin-top: clamp(2.5rem, 5vw, 5rem);
		padding: 1.1rem 1.8rem;
		border-radius: 999px;
		background: var(--foreground);
		color: var(--background);
		font-size: clamp(1rem, 1.3vw, 1.25rem);
		font-weight: 700;
	}
	.table {
		position: relative;
		--check: calc(var(--plate-size) * 0.28);
		height: var(--plate-size);
		margin-top: calc(var(--cat-size) * 0.5);
		background-color: color-mix(in srgb, var(--brand-salmon) 66%, white);
		background-image:
			linear-gradient(90deg, #fff5 50%, transparent 50%),
			linear-gradient(#fff5 50%, transparent 50%);
		background-size: var(--check) var(--check);
		background-position: center top;
	}
	.cat,
	.sparkles,
	.dish {
		position: absolute;
	}
	.sparkles,
	.dish {
		left: 50%;
		translate: -50% 0;
	}
	.cat {
		/* A fractional transform here would blur the pointer under her paw. */
		inset-inline: 0;
		margin-inline: auto;
		pointer-events: none;
		width: var(--cat-size);
		bottom: calc(100% - var(--cat-size) * 0.09);
		z-index: 1;
	}
	.sparkles {
		width: min(106%, calc(var(--cat-size) * 2.45));
		bottom: 98%;
	}
	.dish {
		width: var(--plate-size);
		top: 16%;
		transform: translate(
				calc(var(--offset) * var(--seat-width)),
				calc(min(var(--offset) * var(--offset), 4) * -3%)
			)
			rotate(calc(var(--offset) * 4deg));
	}
	.away {
		/* Break the transition before a dish wraps, even on repeated keypresses. */
		display: none;
	}
	.serve {
		position: absolute;
		inset: 4%;
		border-radius: 25%;
		cursor: pointer;
	}
	@media (max-width: 48rem), (orientation: portrait) {
		.hero {
			--plate-size: min(49vw, 24svh);
			--seat-width: max(33.333vw, var(--plate-size));
			--cat-size: min(59vw, 33svh);
		}
		h1 {
			font-size: min(12vw, 7.15svh, calc(156vw / var(--line-letters)));
		}
		.lead {
			display: block;
		}
		.slot {
			width: 100%;
			margin-top: 0.3em;
		}
		.choice {
			container-type: inline-size;
			min-height: 2.2em;
			padding-inline: 0.5rem;
		}
		.phrase {
			/* Two lines between the arrow targets, in every language, even on a narrow phone. */
			font-size: min(1em, calc((100cqi - 88px) * 1.7 / var(--line-letters)));
			text-wrap: balance;
		}
		a {
			margin-top: max(2.5rem, 6svh);
		}
	}
	@media (max-height: 48rem) and (orientation: landscape) {
		.hero {
			--plate-size: 22svh;
			--cat-size: 28svh;
		}
	}
	@media (prefers-reduced-motion: no-preference) {
		.dish {
			transition: transform var(--duration-very-slow) var(--ease-smooth-out);
		}
		.dish:has(.serve:hover) :global(svg) {
			transform: translateY(-4%);
		}
		.dish :global(svg) {
			transition: transform var(--duration-fast) var(--ease-smooth-out);
		}
		label svg {
			transition: transform var(--duration-quick) var(--ease-smooth-out);
		}
		label:hover svg {
			transform: translateX(10%);
		}
	}
</style>
