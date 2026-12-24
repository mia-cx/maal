<script lang="ts">
	import MealCheckInDialog, {
		type MealCheckInPayload
	} from '$lib/components/dashboard/meal-check-in-dialog.svelte';
	import MealPlanCard from '$lib/components/dashboard/meal-plan-card.svelte';
	import type { Meal } from '$lib/components/dashboard/schedule-types';
	import { demoCurrentUserId } from './demo-meals';

	const recipeClaimMinutes = 30;
	const dinnerMinutes = 19 * 60;
	const quickPresets = [25, 35, 42, 55] as const;

	let reportedMinutes = $state<number>(42);
	let lastVerdict = $state<'repeat' | 'neutral' | 'avoid'>('repeat');
	let checkInOpen = $state(false);

	const formatClock = (totalMinutes: number): string => {
		const wrapped = ((totalMinutes % 1440) + 1440) % 1440;
		const h = String(Math.floor(wrapped / 60)).padStart(2, '0');
		const m = String(wrapped % 60).padStart(2, '0');
		return `${h}:${m}`;
	};

	const recipeStartClock = formatClock(dinnerMinutes - recipeClaimMinutes);
	const learnedStartClock = $derived(formatClock(dinnerMinutes - reportedMinutes));
	const barScale = $derived(Math.min(1, reportedMinutes / 60));

	const liveMeal = $derived<Meal>({
		id: 'scene3-salmon',
		title: 'Salmon and lemony greens',
		date: '2026-12-24',
		time: '19:00',
		prepTimeMinutes: 15,
		cookTimeMinutes: recipeClaimMinutes,
		adjustedCookTimeMinutes: reportedMinutes,
		plannedCookWorkosUserId: demoCurrentUserId,
		familiarity: 'exploration',
		status: 'cooked',
		latestCheckIn: {
			verdict: lastVerdict,
			cookTime: reportedMinutes
		}
	});

	const handleCheckIn = (payload: MealCheckInPayload) => {
		if (payload.cooked && payload.cookTime) {
			reportedMinutes = Math.max(10, Math.min(90, payload.cookTime));
		}
		lastVerdict = payload.verdict;
	};
</script>

<section
	data-scroll-scene="cook-pace"
	class="pace-track relative border-t border-border/70 bg-surface-subtle/45"
>
	<div
		class="pace-sticky mx-auto grid max-w-7xl items-center gap-10 px-5 py-16 md:grid-cols-12 md:gap-12 md:px-8 lg:py-20"
	>
		<div class="order-2 md:order-1 md:col-span-7">
			<div class="space-y-6">
				<div class="pace-card-wrap max-w-md">
					<MealPlanCard meal={liveMeal} density="summary" oncheckin={() => (checkInOpen = true)} />
				</div>

				<div class="space-y-4 border-t border-border/80 pt-5">
					<div class="space-y-1.5">
						<div class="flex items-baseline justify-between gap-4 text-xs">
							<span class="font-medium text-muted-foreground">Recipe estimate</span>
							<span class="font-medium text-muted-foreground tabular-nums">
								{recipeClaimMinutes} min · start cooking {recipeStartClock}
							</span>
						</div>
						<div class="h-2.5 w-full overflow-hidden rounded-full bg-border/60">
							<div
								class="h-full origin-left rounded-full bg-muted-foreground/45"
								style:transform="scaleX({recipeClaimMinutes / 60})"
							></div>
						</div>
					</div>

					<div class="space-y-1.5">
						<div class="flex items-baseline justify-between gap-4 text-xs">
							<span class="font-semibold text-foreground">Your learned pace</span>
							<span class="font-semibold text-[var(--brand-salmon)] tabular-nums">
								{reportedMinutes} min · start cooking {learnedStartClock}
							</span>
						</div>
						<div class="h-2.5 w-full overflow-hidden rounded-full bg-border/60">
							<div
								class="pace-learned-bar h-full origin-left rounded-full bg-[var(--brand-salmon)] transition-transform duration-[var(--duration-medium)] ease-[var(--ease-smooth-out)]"
								style:--bar-target={barScale}
							></div>
						</div>
					</div>
				</div>

				<div class="flex flex-wrap items-center gap-2 pt-1">
					<span class="mr-1 text-xs font-medium text-muted-foreground"
						>Try your real cook time:</span
					>
					{#each quickPresets as minutes (minutes)}
						<button
							type="button"
							onclick={() => (reportedMinutes = minutes)}
							class={[
								'h-8 rounded-full border px-3 text-xs font-semibold tabular-nums transition-[background-color,border-color,color] duration-[var(--duration-quick)]',
								reportedMinutes === minutes
									? 'border-[var(--brand-salmon)] bg-[var(--brand-salmon)] text-white'
									: 'border-border bg-background text-foreground hover:border-foreground/30'
							]}
						>
							{minutes} min
						</button>
					{/each}
					<button
						type="button"
						onclick={() => (checkInOpen = true)}
						class="h-8 rounded-full border border-border bg-background px-3.5 text-xs font-semibold text-foreground transition-colors duration-[var(--duration-quick)] hover:bg-surface-subtle"
					>
						Open check-in
					</button>
				</div>
			</div>
		</div>

		<div class="order-1 space-y-5 md:order-2 md:col-span-5">
			<h2 class="text-3xl leading-[1.08] tracking-[-0.03em] text-foreground sm:text-4xl">
				Cook times that learn your actual pace.
			</h2>
			<p class="max-w-md text-base leading-relaxed text-muted-foreground">
				Recipe blogs count boiling water like it takes zero minutes. After you eat, check in with
				how long dinner really took and whether it is worth repeating.
			</p>
			<p class="max-w-md text-base leading-relaxed text-muted-foreground">
				Maal shifts future start-cooking times toward your real kitchen, so a 19:00 dinner tells you
				to start at {learnedStartClock}, not {recipeStartClock}.
			</p>
		</div>
	</div>
</section>

<MealCheckInDialog
	bind:open={checkInOpen}
	meal={liveMeal}
	currentUserId={demoCurrentUserId}
	onsubmit={handleCheckIn}
/>

<style>
	.pace-track {
		--p: 1;
	}

	@media (min-width: 64rem) and (prefers-reduced-motion: no-preference) {
		.pace-track {
			min-height: 155svh;
		}
		.pace-sticky {
			position: sticky;
			top: 4rem;
			height: calc(100svh - 4rem);
			align-content: center;
		}
	}

	.pace-learned-bar {
		--reveal: clamp(0.18, calc(var(--p) * 1.15), 1);
		transform: scaleX(calc(var(--bar-target) * var(--reveal)));
		will-change: transform;
	}

	.pace-card-wrap {
		--settle: clamp(0, calc(var(--p) * 1.3), 1);
		transform: translate3d(0, calc((1 - var(--settle)) * 18px), 0);
		will-change: transform;
	}

	@media (max-width: 63.99rem), (prefers-reduced-motion: reduce) {
		.pace-learned-bar {
			transform: scaleX(var(--bar-target));
		}
		.pace-card-wrap {
			transform: none;
		}
	}
</style>
