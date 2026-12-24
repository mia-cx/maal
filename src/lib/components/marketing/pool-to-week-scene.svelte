<script lang="ts">
	import MealPlanCard from '$lib/components/dashboard/meal-plan-card.svelte';
	import type { Meal } from '$lib/components/dashboard/schedule-types';

	const poolSampleMeals: Meal[] = [
		{
			id: 'scene2-lentil',
			title: 'Lentil herb salad',
			prepTimeMinutes: 10,
			cookTimeMinutes: 15,
			familiarity: 'safe'
		},
		{
			id: 'scene2-salmon',
			title: 'Salmon and greens',
			prepTimeMinutes: 15,
			cookTimeMinutes: 42,
			familiarity: 'exploration'
		},
		{
			id: 'scene2-tacos',
			title: 'Black bean tacos',
			prepTimeMinutes: 15,
			cookTimeMinutes: 25,
			familiarity: 'wildcard'
		}
	];

	const tuesdayMeal: Meal = {
		id: 'scene2-pasta',
		title: 'Lemon herb pasta',
		time: '18:30',
		prepTimeMinutes: 10,
		cookTimeMinutes: 20,
		familiarity: 'safe'
	};

	const thursdayMeal: Meal = {
		id: 'scene2-soup',
		title: 'Tomato soup',
		time: '19:00',
		prepTimeMinutes: 10,
		cookTimeMinutes: 35,
		familiarity: 'safe'
	};

	let placedInWednesday = $state<string | null>(null);

	const activeMovingMeal = $derived(
		poolSampleMeals.find((meal) => meal.id === (placedInWednesday ?? 'scene2-lentil')) ??
			poolSampleMeals[0]
	);
	const remainingPoolMeals = $derived(
		poolSampleMeals.filter((meal) => meal.id !== activeMovingMeal.id)
	);
</script>

<section data-scroll-scene="pool-to-week" class="scene-track relative border-t border-border/70">
	<div
		class="scene-sticky mx-auto grid max-w-7xl items-center gap-10 px-5 py-16 md:grid-cols-12 md:gap-12 md:px-8 lg:py-20"
	>
		<div class="space-y-6 md:col-span-5">
			<h2 class="text-3xl leading-[1.08] tracking-[-0.03em] text-foreground sm:text-4xl">
				Keep meals floating until a night makes sense.
			</h2>
			<p class="max-w-md text-base leading-relaxed text-muted-foreground">
				A plan that demands seven dinners on Sunday breaks by Tuesday. Drop ideas into the undated
				pool first, read their mental load at a glance, and place one onto a day when you actually
				know what tonight looks like.
			</p>

			<ol class="space-y-3 pt-2 text-sm">
				<li class="scene-step scene-step-1 flex items-start gap-3">
					<span class="mt-1 size-2 shrink-0 rounded-full bg-meal-load-low" aria-hidden="true"
					></span>
					<span class="text-foreground">
						<strong>Safe fallbacks</strong> carry a green load bar for low-energy nights.
					</span>
				</li>
				<li class="scene-step scene-step-2 flex items-start gap-3">
					<span class="mt-1 size-2 shrink-0 rounded-full bg-meal-load-medium" aria-hidden="true"
					></span>
					<span class="text-foreground">
						<strong>Explorations</strong> show blue when you have a bit more bandwidth.
					</span>
				</li>
				<li class="scene-step scene-step-3 flex items-start gap-3">
					<span class="mt-1 size-2 shrink-0 rounded-full bg-meal-load-high" aria-hidden="true"
					></span>
					<span class="text-foreground">
						<strong>Wildcards</strong> show plum for bigger cooks worth saving for an open evening.
					</span>
				</li>
			</ol>

			<div class="flex flex-wrap items-center gap-2 pt-1">
				{#each poolSampleMeals as option (option.id)}
					{@const active = activeMovingMeal.id === option.id}
					<button
						type="button"
						onclick={() => (placedInWednesday = option.id)}
						class={[
							'h-8 rounded-full border px-3 text-xs font-medium transition-[background-color,border-color,color] duration-[var(--duration-quick)]',
							active
								? 'border-[var(--brand-salmon)] bg-[var(--brand-salmon)] font-semibold text-white'
								: 'border-border bg-background text-muted-foreground hover:border-foreground/25 hover:text-foreground'
						]}
					>
						Place {option.title.toLowerCase()}
					</button>
				{/each}
			</div>
		</div>

		<div class="md:col-span-7">
			<div class="rounded-2xl border border-border bg-background shadow-[var(--card-shadow)]">
				<div class="rounded-t-2xl border-b border-border/80 bg-surface-subtle/75 px-4 py-3">
					<div class="grid gap-2.5 sm:grid-cols-3">
						<div class="pool-ghost-slot relative">
							<div
								class="pool-ghost-outline pointer-events-none absolute inset-0 rounded-xl border-[1.5px] border-dashed border-border/90"
							></div>
							<div class="pool-traveler">
								<MealPlanCard meal={activeMovingMeal} density="summary" />
							</div>
						</div>
						{#each remainingPoolMeals as meal (meal.id)}
							<div class="pool-stay-card">
								<MealPlanCard {meal} density="summary" />
							</div>
						{/each}
					</div>
				</div>

				<div class="grid divide-y divide-border/70 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
					<div class="p-3">
						<div class="mb-2.5 flex items-baseline gap-2">
							<span
								class="text-[0.6875rem] font-semibold tracking-[0.06em] text-muted-foreground uppercase"
								>Tue</span
							>
							<span class="font-display text-base font-semibold tabular-nums">12</span>
						</div>
						<MealPlanCard meal={tuesdayMeal} density="summary" />
					</div>

					<div class="relative p-3">
						<div class="mb-2.5 flex items-baseline gap-2">
							<span
								class="text-[0.6875rem] font-semibold tracking-[0.06em] text-[var(--brand-salmon)] uppercase"
								>Wed</span
							>
							<span
								class="font-display inline-flex size-6 items-center justify-center rounded-full bg-[var(--brand-salmon)] text-xs font-bold text-white tabular-nums"
								>13</span
							>
						</div>
						<div class="relative min-h-[4.5rem]">
							<div
								aria-hidden="true"
								class="wed-drop-target pointer-events-none absolute inset-0 rounded-xl border-[1.5px] border-dashed border-[var(--brand-salmon)] bg-[var(--brand-salmon)]/[0.06]"
							></div>
							<div class="wed-landed-card">
								<MealPlanCard meal={activeMovingMeal} density="summary" />
							</div>
						</div>
					</div>

					<div class="p-3">
						<div class="mb-2.5 flex items-baseline gap-2">
							<span
								class="text-[0.6875rem] font-semibold tracking-[0.06em] text-muted-foreground uppercase"
								>Thu</span
							>
							<span class="font-display text-base font-semibold tabular-nums">14</span>
						</div>
						<MealPlanCard meal={thursdayMeal} density="summary" />
					</div>
				</div>
			</div>
		</div>
	</div>
</section>

<style>
	.scene-track {
		--p: 1;
	}

	@media (min-width: 64rem) and (prefers-reduced-motion: no-preference) {
		.scene-track {
			min-height: 185svh;
		}
		.scene-sticky {
			position: sticky;
			top: 4rem;
			height: calc(100svh - 4rem);
			align-content: center;
		}
	}

	/* Scrubbed motion phases using --p (0 -> 1). GPU transform + opacity only. */
	.pool-traveler {
		--lift: clamp(0, calc((var(--p) - 0.14) / 0.48), 1);
		--hide-source: clamp(0, calc((var(--p) - 0.62) / 0.12), 1);
		position: relative;
		z-index: 20;
		transform: translate3d(calc(var(--lift) * 145px), calc(var(--lift) * 98px), 0)
			rotate(calc(var(--lift) * 2.2deg)) scale(calc(1 + var(--lift) * 0.03));
		opacity: calc(1 - var(--hide-source));
		will-change: transform, opacity;
	}

	.pool-ghost-outline {
		opacity: clamp(0, calc((var(--p) - 0.25) / 0.3), 1);
	}

	.wed-drop-target {
		--show-target: clamp(0, calc((var(--p) - 0.22) / 0.25), 1);
		--fade-target: clamp(0, calc((var(--p) - 0.68) / 0.12), 1);
		opacity: calc(var(--show-target) * (1 - var(--fade-target)));
	}

	.wed-landed-card {
		--land: clamp(0, calc((var(--p) - 0.62) / 0.22), 1);
		opacity: var(--land);
		transform: translate3d(0, calc((1 - var(--land)) * -14px), 0)
			scale(calc(0.97 + var(--land) * 0.03));
		will-change: transform, opacity;
	}

	.scene-step-1 {
		opacity: calc(0.45 + 0.55 * clamp(0, calc(var(--p) / 0.25), 1));
	}
	.scene-step-2 {
		opacity: calc(0.45 + 0.55 * clamp(0, calc((var(--p) - 0.25) / 0.25), 1));
	}
	.scene-step-3 {
		opacity: calc(0.45 + 0.55 * clamp(0, calc((var(--p) - 0.5) / 0.25), 1));
	}

	@media (max-width: 63.99rem), (prefers-reduced-motion: reduce) {
		.pool-traveler {
			transform: none;
			opacity: 0.35;
		}
		.pool-ghost-outline {
			opacity: 1;
		}
		.wed-drop-target {
			opacity: 0;
		}
		.wed-landed-card {
			opacity: 1;
			transform: none;
		}
		.scene-step-1,
		.scene-step-2,
		.scene-step-3 {
			opacity: 1;
		}
	}
</style>
