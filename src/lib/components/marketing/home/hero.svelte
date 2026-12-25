<script lang="ts">
	import { resolve } from '$app/paths';
	import { ArrowRight } from '@lucide/svelte';
	import MealPlate from '$lib/components/dashboard/meal-plate.svelte';
	import { sampleDish, type DishName } from './sample-week';

	const seats = [
		['imperfect weeks', 'eggs'],
		['executive dysfunction', 'pasta'],
		["people who can't meal plan", 'soup'],
		['tab-hoarders', 'tacos'],
		['real life', 'pizza'],
		['low spoons', 'noodles'],
		['households with moving parts', 'eggs'],
		['the 5PM food panic', 'pasta'],
		['fridge-staring season', 'noodles'],
		['people who live on backup meals', 'pizza'],
		['decision fatigue', 'salad']
	] as const satisfies readonly [string, DishName][];

	let selected = $state(0);
	const wrap = (index: number) => (index + seats.length) % seats.length;
	const middle = Math.floor(seats.length / 2);

	// Load the offscreen dishes before the first turn brings them into view.
	function loadPhotos(table: HTMLElement) {
		for (const image of table.querySelectorAll('img')) image.loading = 'eager';
	}
</script>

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

<section class="hero">
	<div class="invitation">
		<h1 aria-label="Meal planning built for {seats[selected][0]}.">
			Meal planning <span class="lead">built for</span>
			<span class="slot" role="radiogroup" aria-label="Meal planning built for">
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
						<span class="phrase" style:--letters={phrase.length}>
							{phrase}.
							<svg
								class="stroke"
								viewBox="0 0 600 24"
								preserveAspectRatio="none"
								aria-hidden="true"
							>
								<path
									d="M1 15Q245 -8 591 7L600 11Q325 5 170 13Q384 6 544 19L537 22Q284 14 84 23L73 19L111 14L7 19Z"
								/>
							</svg>
						</span>
						<label class="next" for="seat-{wrap(index + 1)}">{@render arrow()}</label>
					</span>
				{/each}
			</span>
		</h1>
		<a href={resolve('/plan')} data-sveltekit-reload
			>Start planning for free <ArrowRight size={20} /></a
		>
	</div>
	<div class="table" aria-hidden="true" {@attach loadPhotos}>
		<svg
			class="cat"
			viewBox="0 0 240 140"
			fill="none"
			stroke="currentColor"
			stroke-width="4"
			stroke-linecap="round"
			stroke-linejoin="round"
		>
			<path
				fill="var(--fur)"
				d="M59 120Q43 101 48 73Q47 47 53 10Q54 3 62 9L95 37Q120 31 146 38L181 12Q189 6 188 17L184 75Q191 100 175 120Z"
			/>
			<path d="M67 40L61 21L78 36M159 39L178 25L174 46" stroke="white" stroke-width="3" />
			<g stroke="none" fill="white">
				<ellipse cx="96" cy="73" rx="16" ry="19" transform="rotate(8 96 73)" />
				<ellipse cx="142" cy="72" rx="15" ry="19" />
			</g>
			<g class="pupils" fill="var(--fur)" stroke="none">
				<ellipse cx="98" cy="80" rx="7.5" ry="10" />
				<ellipse cx="140" cy="79" rx="7" ry="10" />
			</g>
			<path d="M114 93l6 5 6-6Z" fill="white" stroke="white" stroke-width="2" />
			<path d="M108 102q7 6 12-4 5 10 12 3" stroke="white" stroke-width="2.8" />
			<path
				d="M48 82L13 72M49 93L9 96M52 103L26 113M185 82L222 74M186 92L230 97M182 103L209 112"
				stroke-width="3"
			/>
			<path d="M2 120Q115 117 238 120" stroke-width="3" />
			<g fill="white" stroke="var(--fur)">
				<path
					d="M52 121c-2-26 37-29 38-4q1 14-12 12-6 6-13 1-11 3-13-9ZM149 119c-1-24 35-26 36 0q1 12-10 11-6 5-12 1-12 2-14-12Z"
				/>
				<path d="M64 130l-1-8m15 7-1-9m86 10-1-9m13 8-1-8" stroke-width="3" />
			</g>
		</svg>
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
		<!-- The farthest plate changes sides off screen, so the table wraps in both directions. -->
		{#each seats as [, name], index (index)}
			{@const offset = wrap(index - selected + middle) - middle}
			{@const { title, image } = sampleDish(name)}
			<div class="dish" style:--offset={offset} class:away={Math.abs(offset) === middle}>
				<MealPlate {title} {image} class="w-full" />
				{#if offset !== 0}
					<label class="serve" for="seat-{index}" aria-label={title}></label>
				{/if}
			</div>
		{/each}
	</div>
</section>

<style>
	.hero {
		--fur: #0a0a0a;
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
		font-size: min(7.25vw, 12svh, 8rem);
		letter-spacing: -0.05em;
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
		letter-spacing: -0.05em;
	}
	.stroke {
		position: absolute;
		top: calc(100% + 0.08em);
		left: 0;
		width: 100%;
		height: 0.23em;
		fill: var(--brand-salmon);
		transform-origin: left;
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
		left: 50%;
		translate: -50% 0;
	}
	.cat {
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
		top: 0;
		transform: translate(
				calc(var(--offset) * var(--seat-width)),
				calc(min(var(--offset) * var(--offset), 4) * -8%)
			)
			rotate(calc(var(--offset) * 15deg));
	}
	.away {
		/* Break the transition before a plate wraps, even on repeated keypresses. */
		display: none;
	}
	.serve {
		position: absolute;
		inset: 8.33%;
		border-radius: 50%;
		cursor: pointer;
	}
	@media (max-width: 48rem), (orientation: portrait) {
		.hero {
			--plate-size: min(49vw, 24svh);
			--seat-width: max(33.333vw, var(--plate-size));
			--cat-size: min(59vw, 33svh);
		}
		h1 {
			font-size: min(12vw, 7.15svh);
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
			/* Two lines between the arrow targets, even on a narrow phone. */
			font-size: min(1em, calc((100cqi - 88px) * 3.15 / var(--letters)));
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
		.dish:has(.serve:hover) :global(.plate) {
			transform: translateY(-4%);
		}
		.dish :global(.plate) {
			transition: transform var(--duration-fast) var(--ease-smooth-out);
		}
		.stroke {
			animation: underline var(--duration-very-slow) var(--ease-smooth-out);
		}
		.pupils,
		label svg {
			transition: transform var(--duration-quick) var(--ease-smooth-out);
		}
		label:hover svg {
			transform: translateX(10%);
		}
		.hero:has(.next:hover) .pupils {
			transform: translate(6px, -5px);
		}
		.hero:has(.prev:hover) .pupils {
			transform: translate(-6px, -5px);
		}
	}
	@keyframes underline {
		from {
			transform: scaleX(0);
		}
	}
</style>
