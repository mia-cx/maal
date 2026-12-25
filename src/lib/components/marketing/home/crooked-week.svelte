<script lang="ts">
	import MealPlate from '$lib/components/dashboard/meal-plate.svelte';
	import { sampleDish, type DishName } from './sample-week';

	const days: { day: string; dish?: DishName; text: string }[] = [
		{ day: 'Monday', dish: 'pasta', text: 'Cooked and eaten. One down.' },
		{ day: 'Tuesday', text: 'Home late. The soup rolls to Thursday.' },
		{ day: 'Wednesday', dish: 'pizza', text: 'Low spoons. Pizza counts.' },
		{ day: 'Thursday', dish: 'soup', text: 'Soup, two days late and just as good.' },
		{ day: 'Friday', dish: 'tacos', text: 'Skipped. The plate goes grey.' },
		{ day: 'Saturday', dish: 'roast', text: 'There was time, so it got used.' },
		{ day: 'Sunday', text: 'Nothing planned. Leave it open.' }
	];
</script>

<!-- The table slides past as you scroll, one evening at a time. -->
<section class="week">
	<div class="stage">
		<h2>A week that goes sideways</h2>
		<div class="window">
			<ol class="table">
				{#each days as { day, dish, text } (day)}
					{@const meal = dish && sampleDish(dish)}
					<li>
						<h3>{day}</h3>
						<div class="place">
							{#if !meal}
								<MealPlate state="setting" class="w-full" />
							{:else if day === 'Thursday'}
								<div class="base"><MealPlate state="setting" class="w-full" /></div>
								<div class="soup">
									<div class="spin">
										<MealPlate
											title={meal.title}
											image={meal.image}
											cookMinutes={meal.cookTimeMinutes}
											class="w-full"
										/>
									</div>
								</div>
							{:else}
								<MealPlate
									title={meal.title}
									image={meal.image}
									cookMinutes={meal.cookTimeMinutes}
									state={day === 'Friday' ? 'skipped' : 'served'}
									class="w-full"
								/>
							{/if}
						</div>
						<p>{text}</p>
					</li>
				{/each}
			</ol>
		</div>
	</div>
</section>

<style>
	.week {
		--evening: clamp(17rem, 38vw, 36rem);
		--dinner: min(calc(var(--evening) * 0.72), 40svh);
		background: var(--brand-salmon);
		color: #fff;
		--place-setting: rgb(255 255 255 / 75%);
		--plate-track: rgb(255 255 255 / 35%);
		--plate-shade: transparent;
		--ring-ink: #fff;
	}
	.stage {
		display: flex;
		min-height: 100svh;
		flex-direction: column;
		justify-content: center;
		gap: clamp(1.5rem, 5svh, 3.5rem);
		overflow: clip;
		padding-block: 5rem 3rem;
	}
	h2 {
		width: min(100% - 2.5rem, 84rem);
		margin-inline: auto;
	}
	.window {
		overflow-x: auto;
	}
	.table {
		display: flex;
		width: max-content;
		padding-inline: max(1.25rem, calc((100vw - 84rem) / 2));
	}
	li {
		width: var(--evening);
		flex: none;
	}
	h3 {
		font-size: clamp(1.4rem, 2.4vw, 2.2rem);
	}
	.place {
		position: relative;
		width: var(--dinner);
		margin-block: 1.25rem;
	}
	.soup {
		position: absolute;
		inset: 0;
	}
	.base {
		visibility: hidden;
	}
	p {
		max-width: 19rem;
		padding-right: 1.5rem;
		font-size: clamp(1.0625rem, 1.4vw, 1.3rem);
		font-weight: 600;
		line-height: 1.4;
	}
	@media (prefers-reduced-motion: no-preference) {
		@supports (animation-timeline: view()) {
			.week {
				view-timeline: --week block;
				height: 480svh;
			}
			.stage {
				position: sticky;
				top: 0;
				height: 100svh;
			}
			.window {
				overflow: visible;
			}
			.table {
				animation: pass linear both;
				animation-timeline: --week;
				animation-range: contain 4% contain 96%;
			}
			.base {
				visibility: visible;
			}
			/* A real roll: the turn equals the distance over the plate's edge. */
			.soup {
				animation: roll-over linear both;
				animation-timeline: --week;
				animation-range: contain 14% contain 42%;
			}
			.spin {
				animation: spin-over linear both;
				animation-timeline: --week;
				animation-range: contain 14% contain 42%;
			}
		}
	}
	@keyframes pass {
		to {
			transform: translateX(calc(-100% + 100vw));
		}
	}
	@keyframes roll-over {
		from {
			transform: translateX(calc(var(--evening) * -2));
		}
	}
	@keyframes spin-over {
		from {
			transform: rotate(-318deg);
		}
	}
</style>
