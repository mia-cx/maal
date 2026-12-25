<script lang="ts">
	import MonthDayCell from '$lib/components/dashboard/month-day-cell.svelte';
	import { setScheduleContext } from '$lib/components/dashboard/schedule-context.js';
	import { addDays, dateKey } from '$lib/components/dashboard/schedule-date.js';
	import * as m from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';
	import { demoNow, demoWeek, monthMeals, monthStart } from './sample-week';

	setScheduleContext({ now: demoNow, inPage: true, landedMealId: null });
	const weekday = new Intl.DateTimeFormat(getLocale(), { weekday: 'short' });
	const days = Array.from({ length: 35 }, (_, index) => addDays(monthStart, index));
	const meals = monthMeals();
	const mealsOn = (key: string) => meals.filter(({ date }) => date === key);
</script>

<!-- The month view, starting so close that only tonight fits on the screen. -->
<section class="zoom">
	<div class="stage">
		<h2 class="sr-only">{m.landing_month_title()}</h2>
		<div class="month" role="img" aria-label={m.landing_month_label()}>
			<div class="sheet @container/month" inert>
				<div class="grid grid-cols-7">
					{#each demoWeek as day (dateKey(day))}
						<div
							class="py-2 text-center text-[0.8125rem] font-semibold text-muted-foreground @min-[49rem]/month:pl-3 @min-[49rem]/month:text-left"
						>
							{weekday.format(day)}
						</div>
					{/each}
				</div>
				<div class="cells">
					{#each days as day (dateKey(day))}
						<MonthDayCell {day} anchorDate={demoNow()} meals={mealsOn(dateKey(day))} />
					{/each}
				</div>
			</div>
		</div>
	</div>
</section>

<style>
	.stage {
		display: flex;
		min-height: 100svh;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: clamp(0.75rem, 2svh, 1.5rem);
		overflow: clip;
		padding: 5rem 1.25rem 1.25rem;
		text-align: center;
	}
	.month {
		width: min(100%, 78rem);
	}
	.sheet {
		text-align: left;
	}
	.cells {
		display: grid;
		height: max(36rem, 62svh);
		grid-template: repeat(5, minmax(0, 1fr)) / repeat(7, minmax(0, 1fr));
		row-gap: 0.25rem;
	}
	@media (prefers-reduced-motion: no-preference) {
		@supports (animation-timeline: view()) {
			.zoom {
				view-timeline: --zoom block;
				height: 280svh;
			}
			.stage {
				position: sticky;
				top: 0;
				height: 100svh;
			}
			/* Drawn at 2.6 times its size and scaled down, so the close-up stays sharp. */
			.month {
				position: relative;
				height: calc(max(36rem, 62svh) + 2.4rem);
			}
			.sheet {
				position: absolute;
				top: 50%;
				left: -80%;
				width: 260%;
				zoom: 2.6;
				transform: translateY(-50%) scale(0.3846);
				animation: step-back linear both;
				animation-timeline: --zoom;
				animation-range: contain 0% contain 72%;
			}
		}
	}
	@keyframes step-back {
		from {
			transform: translateY(-56%) scale(2);
			animation-timing-function: cubic-bezier(0.3, 0.6, 0.4, 1);
		}
	}
</style>
