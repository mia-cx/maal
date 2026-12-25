<script lang="ts">
	import { cn } from '$lib/utils.js';
	import type { MealFeedbackVerdict } from '$lib/domain/meal-feedback';
	import { recipeImageSrc } from '$lib/menu/recipe-image';
	import { chinaFor } from './china';
	import ChinaArt from './china-art.svelte';

	/**
	 * A meal as a plate, holding the recipe's own photo. Painted china lies under every photo, so a
	 * meal without one, or one that can't load, still has a finished plate.
	 *
	 * The ring is a kitchen timer: a full turn is one hour of cooking, and the second hour winds over
	 * the first as a thicker line. `state` says what is on the plate: the meal, what is left once it
	 * is eaten, a skipped meal, or an empty place at the table.
	 */
	let {
		title = '',
		image,
		cookMinutes = 0,
		state: plateState = 'served',
		verdict,
		class: className
	}: {
		title?: string;
		image?: string;
		cookMinutes?: number;
		state?: 'served' | 'eaten' | 'skipped' | 'setting' | 'target';
		verdict?: MealFeedbackVerdict;
		class?: string;
	} = $props();

	let failedSrc = $state<string>();
	const src = $derived(recipeImageSrc(image));
	const firstHour = $derived(Math.min(60, cookMinutes));
	const secondHour = $derived(Math.min(60, Math.max(0, cookMinutes - 60)));
	const showMeal = $derived(plateState === 'served' || plateState === 'skipped');
	const showRing = $derived(plateState === 'served' && cookMinutes > 0);
</script>

<div
	class={cn('plate relative aspect-square w-20', className)}
	data-plate={plateState}
	aria-hidden="true"
>
	<svg viewBox="0 0 120 120" class="block size-full overflow-visible">
		{#if plateState === 'setting' || plateState === 'target'}
			<circle class="place" cx="60" cy="60" r="36" />
			<g class="cutlery">
				<path d="M13 38v13a5 5 0 0 0 10 0V38M18 38v46" />
				<path d="M102 84V38c6 3 8 13 5 24h-5" />
			</g>
		{:else}
			{#if showRing}
				<g class="ring" transform="rotate(-90 60 60)">
					<circle class="track" cx="60" cy="60" r="57" />
					<circle
						class="hour"
						cx="60"
						cy="60"
						r="57"
						pathLength="60"
						stroke-dasharray="{firstHour} 60"
					/>
					{#if secondHour > 0}
						<circle
							class="hour second"
							cx="60"
							cy="60"
							r="57"
							pathLength="60"
							stroke-dasharray="{secondHour} 60"
						/>
					{/if}
				</g>
			{/if}
			<circle class="shade" cx="60" cy="62.5" r="50" />
			<circle class="base" cx="60" cy="60" r="50" />
			{#if showMeal}
				<g transform="translate(60 60)" class="face"><ChinaArt china={chinaFor(title)} /></g>
			{:else}
				<circle class="well" cx="60" cy="60" r="40" />
				<g class="crumbs">
					<circle cx="45" cy="44" r="1.8" /><circle cx="52" cy="38" r="1.2" /><circle
						cx="39"
						cy="56"
						r="1.3"
					/><circle cx="67" cy="42" r="1.5" />
				</g>
				{#if verdict === 'repeat'}
					<path
						class="heart"
						d="M50 68c-9-6-13-11-13-16 0-8 10-10 13-3 3-7 13-5 13 3 0 5-4 10-13 16Z"
					/>
				{:else if verdict === 'avoid'}
					<path class="cross" d="m43 51 13 13m0-13L43 64" />
				{/if}
				<g class="cutlery" transform="translate(76 76) rotate(-45)">
					<path d="M-8-25v11a4 4 0 0 0 8 0v-11M-4-25V21" />
					<path d="M9 21v-46c5 3 7 12 4 21H9" />
				</g>
			{/if}
		{/if}
	</svg>
	{#if showMeal && src && failedSrc !== src}
		<img
			{src}
			alt=""
			loading="lazy"
			decoding="async"
			draggable="false"
			data-meal-card-thumbnail=""
			class="pointer-events-none absolute inset-[11.66%] size-[76.68%] rounded-full object-cover select-none [-webkit-user-drag:none]"
			onerror={() => (failedSrc = src)}
		/>
	{/if}
</div>

<style>
	.shade {
		fill: var(--plate-shade);
	}
	.base {
		fill: var(--plate);
		stroke: var(--plate-edge);
	}
	.well {
		fill: none;
		stroke: var(--plate-edge);
	}
	.ring circle {
		fill: none;
		stroke-width: 5;
	}
	.track {
		stroke: var(--plate-track);
	}
	.hour {
		stroke: var(--ring-ink, var(--brand-salmon));
		stroke-linecap: round;
	}
	.ring .second {
		stroke-width: 9;
	}
	.place,
	.cutlery path {
		fill: none;
		stroke: var(--place-setting);
		stroke-width: 2;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
	.place {
		stroke-dasharray: 1 6.54;
	}
	.crumbs {
		fill: var(--crumb);
	}
	.heart {
		fill: var(--brand-salmon);
	}
	.cross {
		fill: none;
		stroke: var(--brand-salmon);
		stroke-width: 5;
		stroke-linecap: round;
	}
	[data-plate='eaten'] .cutlery path {
		stroke: var(--cutlery);
		stroke-width: 2.4;
	}
	[data-plate='skipped'] .face {
		filter: grayscale(1);
		opacity: 0.35;
	}
	/* Faded without transparency, or the china would show through. */
	[data-plate='skipped'] img {
		filter: grayscale(1) contrast(0.45) brightness(1.5);
	}
	[data-plate='target'] .place,
	[data-plate='target'] .cutlery path {
		stroke: var(--brand-salmon);
		stroke-width: 3;
	}
</style>
