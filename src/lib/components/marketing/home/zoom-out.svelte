<script lang="ts">
	import MonthDayCell from '$lib/components/dashboard/month-day-cell.svelte';
	import { setScheduleContext } from '$lib/components/dashboard/schedule-context.js';
	import { addDays, dateKey } from '$lib/components/dashboard/schedule-date.js';
	import { scheduleDays } from '$lib/components/dashboard/schedule-types.js';
	import { demoNow, monthMeals, monthStart } from './sample-week';

	setScheduleContext({ now: demoNow, inPage: true, landedMealId: null });
	const days = Array.from({ length: 35 }, (_, index) => addDays(monthStart, index));
	const mealsOn = (key: string) => monthMeals.filter(({ date }) => date === key);
</script>

<!-- The month view, starting so close that only tonight fits on the screen. -->
<section class="zoom">
	<div class="stage">
		<h2>One dinner, or the whole month</h2>
		<div
			class="month"
			role="img"
			aria-label="A month of dinners: clean plates up to today, full plates after it"
		>
			<div class="sheet @container/month" inert>
				<div class="grid grid-cols-7">
					{#each scheduleDays as day (day)}
						<div
							class="py-2 text-center text-[0.8125rem] font-semibold text-muted-foreground @min-[49rem]/month:pl-3 @min-[49rem]/month:text-left"
						>
							{day}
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
		<p>Clean plates are behind you. Full ones are still to come.</p>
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
	h2,
	p {
		position: relative;
		z-index: 1;
	}
	p {
		font-size: clamp(1.0625rem, 1.4vw, 1.3rem);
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
			h2,
			p {
				animation: appear linear both;
				animation-timeline: --zoom;
				animation-range: contain 62% contain 80%;
			}
		}
	}
	@keyframes step-back {
		from {
			transform: translateY(-56%) scale(2);
			animation-timing-function: cubic-bezier(0.3, 0.6, 0.4, 1);
		}
	}
	@keyframes appear {
		from {
			opacity: 0;
		}
	}
</style>
