<script lang="ts">
	import MinusIcon from '@lucide/svelte/icons/minus';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import {
		convertInstructionTemperatures,
		scaleIngredientText,
		type UnitPreferences
	} from '$lib/recipes/ingredient-text';
	import { demoScalingRecipe } from './demo-meals';

	const temperatureConversions: UnitPreferences['unitConversions'] = {
		celsius: { baseUnitId: 'kelvin', toBaseFactor: 1, toBaseOffset: 273.15 },
		fahrenheit: { baseUnitId: 'kelvin', toBaseFactor: 5 / 9, toBaseOffset: 459.67 * (5 / 9) }
	};
	const temperatureAliases: UnitPreferences['unitAliases'] = {
		'°c': 'celsius',
		c: 'celsius',
		'°f': 'fahrenheit',
		f: 'fahrenheit'
	};

	let servings = $state(4);
	let temperatureUnit = $state<'celsius' | 'fahrenheit'>('celsius');

	const temperaturePreferences = $derived<UnitPreferences>({
		preferredTemperatureUnit: temperatureUnit,
		preferredTemperatureUnitLabel: temperatureUnit === 'celsius' ? '°C' : '°F',
		unitConversions: temperatureConversions,
		unitAliases: temperatureAliases
	});

	const scaledIngredients = $derived(
		demoScalingRecipe.ingredients.map((line) =>
			scaleIngredientText(line, demoScalingRecipe.baseServings, servings)
		)
	);
	const convertedInstructions = $derived(
		demoScalingRecipe.instructions.map((step) =>
			convertInstructionTemperatures(step, temperaturePreferences)
		)
	);

	const stepServings = (delta: number) => {
		servings = Math.max(1, Math.min(12, servings + delta));
	};
</script>

<section
	data-scroll-scene="servings-scale"
	class="scale-scene border-t border-border/70 bg-background"
>
	<div
		class="mx-auto grid max-w-7xl items-start gap-12 px-5 py-20 md:grid-cols-12 md:px-8 lg:py-28"
	>
		<div class="space-y-5 md:col-span-5">
			<h2 class="text-3xl leading-[1.08] tracking-[-0.03em] text-foreground sm:text-4xl">
				Your recipes, scaled in place and stored on your device.
			</h2>
			<p class="max-w-md text-base leading-relaxed text-muted-foreground">
				Cooking for two tonight or doubling for lunch tomorrow changes every quantity at once. Oven
				temperatures switch between Celsius and Fahrenheit without mental math.
			</p>

			<ul class="space-y-3 pt-2 text-sm leading-relaxed text-foreground">
				<li class="flex gap-3">
					<span
						aria-hidden="true"
						class="mt-2 size-1.5 shrink-0 rounded-full bg-[var(--brand-salmon)]"
					></span>
					<span
						>Import recipes from any URL that publishes structured recipe data, or write your own.</span
					>
				</li>
				<li class="flex gap-3">
					<span
						aria-hidden="true"
						class="mt-2 size-1.5 shrink-0 rounded-full bg-[var(--brand-salmon)]"
					></span>
					<span>Search across titles, sources, descriptions, and ingredients in one menu.</span>
				</li>
				<li class="flex gap-3">
					<span
						aria-hidden="true"
						class="mt-2 size-1.5 shrink-0 rounded-full bg-[var(--brand-salmon)]"
					></span>
					<span
						>Works offline on one device for free, with portable archive export and restore whenever
						you want.</span
					>
				</li>
			</ul>
		</div>

		<div class="md:col-span-7">
			<div class="rounded-2xl border border-border bg-card p-6 shadow-[var(--card-shadow)] sm:p-7">
				<div
					class="flex flex-wrap items-center justify-between gap-4 border-b border-border/80 pb-5"
				>
					<h3 class="text-xl tracking-[-0.02em] text-foreground">
						{demoScalingRecipe.title}
					</h3>

					<div class="flex flex-wrap items-center gap-3">
						<div
							class="inline-flex items-center gap-1 rounded-full border border-border bg-surface-subtle p-0.5"
						>
							<button
								type="button"
								aria-label="Decrease servings"
								onclick={() => stepServings(-1)}
								disabled={servings <= 1}
								class="inline-flex size-7 items-center justify-center rounded-full text-foreground transition-colors hover:bg-card disabled:opacity-35"
							>
								<MinusIcon class="size-3.5" />
							</button>
							<span
								class="min-w-[5.25rem] text-center text-xs font-semibold text-foreground tabular-nums"
							>
								{servings}
								{servings === 1 ? 'serving' : 'servings'}
							</span>
							<button
								type="button"
								aria-label="Increase servings"
								onclick={() => stepServings(1)}
								disabled={servings >= 12}
								class="inline-flex size-7 items-center justify-center rounded-full text-foreground transition-colors hover:bg-card disabled:opacity-35"
							>
								<PlusIcon class="size-3.5" />
							</button>
						</div>

						<div
							role="group"
							aria-label="Temperature unit"
							class="inline-flex items-center rounded-full border border-border bg-surface-subtle p-0.5"
						>
							<button
								type="button"
								aria-pressed={temperatureUnit === 'celsius'}
								onclick={() => (temperatureUnit = 'celsius')}
								class={[
									'h-7 rounded-full px-2.5 text-xs font-semibold transition-colors',
									temperatureUnit === 'celsius'
										? 'bg-[var(--brand-salmon)] text-white'
										: 'text-muted-foreground hover:text-foreground'
								]}
							>
								°C
							</button>
							<button
								type="button"
								aria-pressed={temperatureUnit === 'fahrenheit'}
								onclick={() => (temperatureUnit = 'fahrenheit')}
								class={[
									'h-7 rounded-full px-2.5 text-xs font-semibold transition-colors',
									temperatureUnit === 'fahrenheit'
										? 'bg-[var(--brand-salmon)] text-white'
										: 'text-muted-foreground hover:text-foreground'
								]}
							>
								°F
							</button>
						</div>
					</div>
				</div>

				<div class="mt-5 grid gap-6 sm:grid-cols-2">
					<div>
						<h4 class="text-xs tracking-[0.06em] text-muted-foreground uppercase">Ingredients</h4>
						<ul class="mt-3 space-y-2 text-sm text-foreground tabular-nums">
							{#each scaledIngredients as ingredient, index (index)}
								<li class="scale-row flex items-baseline gap-2.5" style:--row-index={index}>
									<span
										aria-hidden="true"
										class="size-1.5 shrink-0 translate-y-[-1px] rounded-full bg-meal-load-medium"
									></span>
									<span>{ingredient}</span>
								</li>
							{/each}
						</ul>
					</div>

					<div>
						<h4 class="text-xs tracking-[0.06em] text-muted-foreground uppercase">Steps</h4>
						<ol class="mt-3 space-y-2.5 text-sm leading-relaxed text-muted-foreground tabular-nums">
							{#each convertedInstructions as step, index (index)}
								<li class="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-2">
									<span
										class="font-display flex size-5 items-center justify-center rounded-full bg-surface-subtle text-[0.7rem] font-semibold text-foreground"
									>
										{index + 1}
									</span>
									<span class="text-foreground/90">{step}</span>
								</li>
							{/each}
						</ol>
					</div>
				</div>
			</div>
		</div>
	</div>
</section>

<style>
	.scale-scene {
		--p: 1;
	}

	.scale-row {
		--row-progress: clamp(0, calc((var(--p) - var(--row-index) * 0.06) / 0.35), 1);
		opacity: calc(0.62 + 0.38 * var(--row-progress));
		transform: translate3d(calc((1 - var(--row-progress)) * -10px), 0, 0);
		will-change: transform, opacity;
	}

	@media (prefers-reduced-motion: reduce) {
		.scale-row {
			opacity: 1;
			transform: none;
		}
	}
</style>
