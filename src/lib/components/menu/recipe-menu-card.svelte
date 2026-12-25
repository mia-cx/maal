<script lang="ts">
	import HeartIcon from '@lucide/svelte/icons/heart';
	import XIcon from '@lucide/svelte/icons/x';

	import * as m from '$lib/paraglide/messages';
	import MealPlate from '$lib/components/dashboard/meal-plate.svelte';
	import { formatMinutes } from '$lib/components/dashboard/meal-time';
	import ReinstatedBadge from '$lib/components/reinstated-badge.svelte';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import type { RecipeMenuItem } from '$lib/menu/menu-types';

	/** A recipe as a plate, like the meals it becomes in the plan. */
	let {
		recipe,
		selected = false,
		selecting = false,
		onselect,
		onselectionchange
	}: {
		recipe: RecipeMenuItem;
		selected?: boolean;
		/** Shows the checkbox without a pointer over the recipe, as on a phone. */
		selecting?: boolean;
		onselect?: (recipe: RecipeMenuItem) => void;
		onselectionchange?: (recipe: RecipeMenuItem, selected: boolean, range: boolean) => void;
	} = $props();

	let rangeSelection = false;

	/** The household's own average, then the recipe's time. */
	const minutes = $derived(
		Math.round(
			recipe.averageActualMinutes ?? recipe.cookTimeMinutes ?? recipe.sourceClaimedMinutes ?? 0
		)
	);
	const facts = $derived(
		[
			minutes > 0 && formatMinutes(minutes),
			recipe.timesCooked > 0 && m.menu_cooked_times({ count: recipe.timesCooked })
		].filter(Boolean)
	);
	const verdict = $derived(
		recipe.latestVerdict === 'repeat'
			? { label: m.menu_plan_again(), icon: HeartIcon }
			: recipe.latestVerdict === 'avoid'
				? { label: m.menu_do_not_plan_again(), icon: XIcon }
				: null
	);
</script>

<div class="recipe group relative min-w-0" data-selected={selected || undefined}>
	<Checkbox
		class={[
			'absolute top-0 left-0 z-10 size-7 rounded-full bg-background transition-opacity pointer-fine:after:inset-0',
			// Hidden, it lets every tap through to the plate.
			!selected &&
				!selecting &&
				'pointer-events-none opacity-0 focus-visible:opacity-100 [@media(hover:hover)]:group-hover:pointer-events-auto [@media(hover:hover)]:group-hover:opacity-100'
		]}
		checked={selected}
		aria-label={m.menu_select_recipe({ title: recipe.title })}
		onpointerdown={(event) => (rangeSelection = event.shiftKey)}
		onkeydown={(event) => {
			if (event.key === ' ' || event.key === 'Enter') rangeSelection = event.shiftKey;
		}}
		onCheckedChange={(checked) => {
			onselectionchange?.(recipe, checked, rangeSelection);
			rangeSelection = false;
		}}
	/>

	<button
		type="button"
		aria-label={m.plan_open_meal({ title: recipe.title })}
		class="-m-2 block w-[calc(100%+1rem)] scroll-m-3 rounded-control p-2 text-left"
		onclick={() => onselect?.(recipe)}
	>
		<span class="relative block w-[8.25rem] sm:w-40">
			<MealPlate title={recipe.title} image={recipe.image} cookMinutes={minutes} class="w-full" />
			{#if verdict}
				<span
					class="absolute right-0 bottom-0 grid size-9 place-items-center rounded-full border-3 border-background bg-field"
					title={verdict.label}
				>
					<verdict.icon
						class={[
							'size-4',
							recipe.latestVerdict === 'repeat' ? 'fill-brand text-brand' : 'text-muted-foreground'
						]}
						strokeWidth={3}
					/>
					<span class="sr-only">{verdict.label}</span>
				</span>
			{/if}
		</span>
		<span
			class="mt-2.5 line-clamp-6 font-display text-base leading-[1.2] font-medium text-pretty break-words sm:text-lg"
		>
			{recipe.title}
		</span>
		{#if facts.length}
			<span class="mt-1 block text-sm text-muted-foreground tabular-nums">{facts.join(' · ')}</span>
		{/if}
		{#if recipe.reinstated}<ReinstatedBadge class="mt-1.5" />{/if}
	</button>
</div>

<style>
	.recipe :global(.plate) {
		transition: transform var(--duration-fast) var(--ease-smooth-out);
	}
	@media (hover: hover) {
		.recipe:hover :global(.plate) {
			transform: translateY(-3px) rotate(-3deg);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.recipe :global(.plate) {
			transition: none;
		}
		.recipe:hover :global(.plate) {
			transform: none;
		}
	}
</style>
