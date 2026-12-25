<script lang="ts">
	import { resolve } from '$app/paths';
	import MealPlate from '$lib/components/dashboard/meal-plate.svelte';

	import { sampleDish, type DishName } from './sample-week';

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
	];
	const separator = ', ';
	const plates: DishName[] = [
		'pasta',
		'bowls',
		'eggs',
		'pizza',
		'curry',
		'soup',
		'roast',
		'tacos',
		'burgers',
		'salad',
		'salmon'
	];
</script>

<section class="hero" style="--count: {phrases.length}">
	<div class="stage">
		<div class="copy">
			<h1>
				<span class="lead">Meal planning built for</span>
				<span class="slot">
					<span class="reel">
						{#each phrases as phrase, index (phrase)}
							<span class="phrase" aria-hidden={index > 0 || undefined}
								>{phrase}{#if index < phrases.length - 1}<span class="comma">{separator}</span
									>{/if}</span
							>
						{/each}
					</span>
				</span>
			</h1>
			<p class="intro">
				Put dinner on a day, or keep it for later. Maal is free on your device and works offline.
			</p>
			<a class="button on-salmon" href={resolve('/plan')} data-sveltekit-reload>Open the planner</a>
		</div>
		<div class="shelf" aria-hidden="true">
			<div class="arrive">
				<div class="roll">
					{#each plates as name (name)}
						{@const { title, image, cookTimeMinutes } = sampleDish(name)}
						<div class="wheel">
							<MealPlate {title} {image} cookMinutes={cookTimeMinutes} class="w-full" />
						</div>
					{/each}
				</div>
			</div>
		</div>
	</div>
</section>

<style>
	.hero {
		--type: clamp(2.7rem, min(8.2vw, 11.6svh), 8.5rem);
		--slot: calc(var(--type) * 2.2);
		--wheel: clamp(11rem, min(17vw, 26svh), 17rem);
		background: var(--brand-salmon);
		color: #fff;
	}
	.stage {
		display: flex;
		min-height: 100svh;
		flex-direction: column;
		justify-content: space-between;
		overflow: clip;
		padding-top: clamp(6rem, 13svh, 8rem);
	}
	.copy {
		width: min(100% - 2.5rem, 84rem);
		margin-inline: auto;
	}
	h1 {
		font-size: var(--type);
		letter-spacing: -0.045em;
		line-height: 1.02;
		text-wrap: wrap;
	}
	h1 span {
		display: block;
	}
	/* Without scroll scenes, the other phrases follow as one small paragraph. */
	.reel {
		font-size: clamp(1.1rem, 2vw, 1.5rem);
		letter-spacing: -0.01em;
		line-height: 1.5;
	}
	.phrase:first-child {
		margin-bottom: 1rem;
		font-size: var(--type);
		letter-spacing: -0.045em;
		line-height: 1.02;
	}
	.phrase:not(:first-child) {
		display: inline;
	}
	h1 .comma {
		display: inline;
	}
	.phrase:first-child .comma {
		display: none;
	}
	.intro {
		max-width: 34rem;
		margin-top: clamp(1rem, 2.5svh, 1.75rem);
		font-size: clamp(1.0625rem, 1.5vw, 1.3rem);
		font-weight: 600;
		line-height: 1.45;
	}
	.button {
		display: inline-flex;
		min-height: 3.25rem;
		align-items: center;
		margin-top: clamp(1rem, 2.5svh, 1.75rem);
		border-radius: 999px;
		background: #fff;
		padding-inline: 1.75rem;
		color: var(--brand-salmon);
		font-weight: 700;
	}
	.shelf {
		--plate-track: rgb(255 255 255 / 35%);
		--plate-shade: transparent;
		--ring-ink: #fff;
		margin-top: 2rem;
		padding-bottom: 1.25rem;
	}
	.roll {
		display: flex;
		width: max-content;
		padding-left: max(1.25rem, calc((100vw - 84rem) / 2));
	}
	.wheel {
		width: var(--wheel);
		flex: none;
	}

	@media (prefers-reduced-motion: no-preference) {
		/* The plates roll in from the right: one turn moves a plate by its own circumference. */
		.arrive {
			animation: arrive 1100ms var(--ease-smooth-out) both;
		}
		.arrive .wheel :global(.plate) {
			animation: spin 1100ms var(--ease-smooth-out) both;
		}

		@supports (animation-timeline: view()) {
			.hero {
				view-timeline: --hero block;
				height: calc(100svh + var(--count) * 17svh);
			}
			.stage {
				position: sticky;
				top: 0;
				height: 100svh;
			}
			.slot {
				height: var(--slot);
				overflow: clip;
			}
			.phrase,
			.phrase:not(:first-child) {
				display: block;
				height: var(--slot);
				margin: 0;
				font-size: var(--type);
				letter-spacing: -0.045em;
				line-height: 1.02;
			}
			h1 .comma {
				display: none;
			}
			.reel {
				animation: reel linear both;
				animation-timeline: --hero;
				animation-range: contain 0% contain 100%;
			}
			.roll {
				animation: roll linear both;
				animation-timeline: --hero;
				animation-range: contain 0% contain 100%;
			}
			.wheel {
				animation: turn linear both;
				animation-timeline: --hero;
				animation-range: contain 0% contain 100%;
			}
		}
	}

	@keyframes arrive {
		from {
			transform: translateX(calc(var(--wheel) * 3.1416));
		}
	}
	@keyframes spin {
		from {
			transform: rotate(360deg);
		}
	}
	@keyframes roll {
		to {
			transform: translateX(calc(var(--wheel) * -4.7124));
		}
	}
	@keyframes turn {
		to {
			transform: rotate(-540deg);
		}
	}
	/* Each phrase rests, then the next one takes its place. */
	@keyframes reel {
		0%,
		5% {
			transform: translateY(0);
		}
		9%,
		14% {
			transform: translateY(calc(var(--slot) * -1));
		}
		18%,
		23% {
			transform: translateY(calc(var(--slot) * -2));
		}
		27%,
		32% {
			transform: translateY(calc(var(--slot) * -3));
		}
		36%,
		41% {
			transform: translateY(calc(var(--slot) * -4));
		}
		45%,
		50% {
			transform: translateY(calc(var(--slot) * -5));
		}
		54%,
		59% {
			transform: translateY(calc(var(--slot) * -6));
		}
		63%,
		68% {
			transform: translateY(calc(var(--slot) * -7));
		}
		72%,
		77% {
			transform: translateY(calc(var(--slot) * -8));
		}
		81%,
		87% {
			transform: translateY(calc(var(--slot) * -9));
		}
		93%,
		100% {
			transform: translateY(calc(var(--slot) * -10));
		}
	}
	@media (max-width: 40rem) {
		.hero {
			--slot: calc(var(--type) * 3.2);
		}
	}
</style>
