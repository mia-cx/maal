<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { CookIcon, PrepIcon } from '$lib/components/icons/solar-outline';
	import Dish from './dish.svelte';
	import { Check, CircleCheck } from '@lucide/svelte';
	import ReinstatedBadge from '$lib/components/reinstated-badge.svelte';
	import { cn } from '$lib/utils.js';
	import SparklesIcon from '@lucide/svelte/icons/sparkles';
	import { familiarityLabels } from './meal-labels';
	import type {
		Meal,
		MealCardDensity,
		MealCheckInHandler,
		MealPickHandler,
		MealSelectHandler
	} from './schedule-types';

	type MealLoad = 'low' | 'medium' | 'high';

	const familiarityLoadScore: Record<Meal['familiarity'] & string, number> = {
		exploration: 0.55,
		safe: 0.15,
		wildcard: 0.85
	};

	// Use a kitchen motif for meals without a photo. The title alone chooses the sketch.
	const dishFor = (title: string) => {
		if (/pizza|flatbread/i.test(title)) return 'pizza';
		if (/salad|greens|broccoli|slaw|spinach|chickpea/i.test(title)) return 'greens';
		if (/pasta|ramen|spaghetti|udon|noodle|linguine|tagliatelle|penne/i.test(title))
			return 'noodles';
		if (/toast|egg|bread|sandwich|omelette/i.test(title)) return 'toast';
		return 'pot';
	};
	const dayMinutes = 24 * 60;
	const lowCookLoadMinutes = 20;
	const highCookLoadMinutes = 75;
	const defaultDragStartThresholdPx = 6;
	const touchLongPressDelayMs = 420;
	const touchLongPressMoveTolerancePx = 16;

	let {
		meal,
		density = 'summary',
		hidden = false,
		showImage = false,
		imageLayout = 'side',
		imageAspect = 'landscape',
		dragStartThreshold = defaultDragStartThresholdPx,
		onpick,
		onselect,
		oncheckin,
		class: className
	}: {
		meal: Meal;
		density?: MealCardDensity;
		hidden?: boolean;
		showImage?: boolean;
		imageLayout?: 'side' | 'side-compact' | 'top' | 'adaptive';
		imageAspect?: 'landscape' | 'portrait';
		dragStartThreshold?: number;
		onpick?: MealPickHandler;
		onselect?: MealSelectHandler;
		oncheckin?: MealCheckInHandler;
		class?: string;
	} = $props();

	const minutesFromTime = (time: string): number | null => {
		const match = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(time);
		if (!match) return null;
		return Number(match[1]) * 60 + Number(match[2]);
	};

	const timeFromMinutes = (minutes: number): string => {
		const wrappedMinutes = ((minutes % dayMinutes) + dayMinutes) % dayMinutes;
		const hours = Math.floor(wrappedMinutes / 60)
			.toString()
			.padStart(2, '0');
		const remainingMinutes = (wrappedMinutes % 60).toString().padStart(2, '0');
		return `${hours}:${remainingMinutes}`;
	};

	const startCookingTime = (meal: Meal): string | undefined => {
		if (!meal.time) return;
		const duration = meal.adjustedCookTimeMinutes ?? meal.cookTimeMinutes;
		if (!duration) return meal.time;
		const eatingTime = minutesFromTime(meal.time);
		return eatingTime === null ? meal.time : timeFromMinutes(eatingTime - duration);
	};

	const clamp = (value: number, min = 0, max = 1): number => Math.min(max, Math.max(min, value));

	const smoothstep = (edge0: number, edge1: number, value: number): number => {
		const progress = clamp((value - edge0) / (edge1 - edge0));
		return progress * progress * (3 - 2 * progress);
	};

	const cookTimeLoadScore = (meal: Meal): number =>
		smoothstep(
			lowCookLoadMinutes,
			highCookLoadMinutes,
			meal.adjustedCookTimeMinutes ?? meal.cookTimeMinutes ?? lowCookLoadMinutes
		);

	const combinedMentalLoadScore = (meal: Meal): number => {
		const familiarityScore = meal.familiarity ? familiarityLoadScore[meal.familiarity] : 0.45;
		const timeScore = cookTimeLoadScore(meal);
		const independentLoad = 1 - (1 - familiarityScore) ** 0.65 * (1 - timeScore) ** 0.45;
		const interactionLoad = 0.12 * familiarityScore * timeScore;
		return clamp(independentLoad + interactionLoad);
	};

	const mentalLoadLevel = (score: number): MealLoad => {
		if (score < 0.35) return 'low';
		if (score < 0.7) return 'medium';
		return 'high';
	};

	const dish = $derived(dishFor(meal.title));
	const mealLoad = $derived(mentalLoadLevel(combinedMentalLoadScore(meal)));
	const displayedTime = $derived(startCookingTime(meal));
	const compact = $derived(density === 'title');
	const side = $derived(imageLayout === 'side-compact' || imageLayout === 'side');
	let pendingPointerId: number | null = null;
	let pendingPointerType: PointerEvent['pointerType'] | null = null;
	let dragStarted = false;
	let suppressClick = false;
	let pointerStartX = 0;
	let pointerStartY = 0;
	let touchScrollLastX = 0;
	let touchScrollLastY = 0;
	let touchScrollElement: HTMLElement | null = null;
	let touchScrollStarted = false;
	let latestPickupEvent: PointerEvent | undefined;
	let currentDate = $state(new Date());
	let longPressTimeout: ReturnType<typeof setTimeout> | undefined;

	const localDateKey = (date: Date, timeZone?: string): string => {
		if (timeZone) {
			const parts = Object.fromEntries(
				new Intl.DateTimeFormat('en-CA', {
					timeZone,
					year: 'numeric',
					month: '2-digit',
					day: '2-digit'
				})
					.formatToParts(date)
					.map(({ type, value }) => [type, value])
			);
			return `${parts.year}-${parts.month}-${parts.day}`;
		}
		const year = date.getFullYear();
		const month = String(date.getMonth() + 1).padStart(2, '0');
		const day = String(date.getDate()).padStart(2, '0');
		return `${year}-${month}-${day}`;
	};

	const mealCanCheckIn = (meal: Meal, now: Date): boolean => {
		if (!meal.date) return false;
		const today = localDateKey(now, meal.householdTimeZone);
		if (meal.date < today) return true;
		if (meal.date > today) return false;
		const zonedTime = meal.householdTimeZone
			? Object.fromEntries(
					new Intl.DateTimeFormat('en-GB', {
						timeZone: meal.householdTimeZone,
						hour: '2-digit',
						minute: '2-digit',
						hourCycle: 'h23'
					})
						.formatToParts(now)
						.map(({ type, value }) => [type, value])
				)
			: null;
		const nowMinutes = zonedTime
			? Number(zonedTime.hour) * 60 + Number(zonedTime.minute)
			: now.getHours() * 60 + now.getMinutes();
		const mealMinutes = meal.time ? minutesFromTime(meal.time) : null;
		return nowMinutes >= 18 * 60 || (mealMinutes !== null && mealMinutes <= nowMinutes);
	};

	const showCheckIn = $derived(Boolean(oncheckin && mealCanCheckIn(meal, currentDate)));
	const hasCheckIn = $derived(Boolean(meal.latestCheckIn));

	const clearLongPress = () => {
		if (!longPressTimeout) return;
		clearTimeout(longPressTimeout);
		longPressTimeout = undefined;
	};

	const resetPointer = () => {
		clearLongPress();
		pendingPointerId = null;
		pendingPointerType = null;
		dragStarted = false;
		touchScrollElement = null;
		touchScrollStarted = false;
		latestPickupEvent = undefined;
	};

	const releasePointer = (event: PointerEvent) => {
		if (pendingPointerId === event.pointerId) resetPointer();
	};

	const scrollTouchSource = (event: PointerEvent) => {
		if (!touchScrollElement) return;
		touchScrollElement.scrollLeft -= event.clientX - touchScrollLastX;
		touchScrollElement.scrollTop -= event.clientY - touchScrollLastY;
		touchScrollLastX = event.clientX;
		touchScrollLastY = event.clientY;
	};

	const startTouchLongPress = (event: PointerEvent, target: HTMLElement) => {
		clearLongPress();
		longPressTimeout = setTimeout(() => {
			if (!onpick || pendingPointerId !== event.pointerId || touchScrollStarted) return;
			dragStarted = true;
			suppressClick = true;
			longPressTimeout = undefined;
			target.setPointerCapture(event.pointerId);
			onpick(meal, latestPickupEvent ?? event);
		}, touchLongPressDelayMs);
	};

	const startPickupCandidate = (event: PointerEvent) => {
		if (!onpick || (event.pointerType === 'mouse' && event.button !== 0)) return;
		const target = event.target instanceof HTMLElement ? event.target : null;
		if (!target) return;

		if (event.pointerType === 'touch' && !event.isPrimary) return;

		suppressClick = false;
		pendingPointerId = event.pointerId;
		pendingPointerType = event.pointerType;
		dragStarted = false;
		pointerStartX = event.clientX;
		pointerStartY = event.clientY;
		touchScrollLastX = event.clientX;
		touchScrollLastY = event.clientY;
		latestPickupEvent = event;

		if (event.pointerType === 'touch') {
			touchScrollElement = target.closest<HTMLElement>('[data-drag-secondary-scroll]');
			target.setPointerCapture(event.pointerId);
			startTouchLongPress(event, target);
			return;
		}

		target.setPointerCapture(event.pointerId);
	};

	const maybeStartPickup = (event: PointerEvent) => {
		if (!onpick || pendingPointerId !== event.pointerId) return;
		const distance = Math.hypot(event.clientX - pointerStartX, event.clientY - pointerStartY);

		if (pendingPointerType === 'touch') {
			if (dragStarted) {
				latestPickupEvent = event;
				event.preventDefault();
				return;
			}

			if (touchScrollStarted || distance > touchLongPressMoveTolerancePx) {
				clearLongPress();
				touchScrollStarted = true;
				suppressClick = true;
				scrollTouchSource(event);
				event.preventDefault();
				return;
			}

			latestPickupEvent = event;
			return;
		}

		if (dragStarted || distance < dragStartThreshold) return;
		dragStarted = true;
		suppressClick = true;
		event.preventDefault();
		event.stopPropagation();
		onpick(meal, event);
	};

	const selectMeal = (event: MouseEvent) => {
		if (suppressClick && event.detail > 0) {
			suppressClick = false;
			event.preventDefault();
			event.stopPropagation();
			return;
		}
		onselect?.(meal);
	};

	const checkIn = (event: MouseEvent) => {
		event.preventDefault();
		event.stopPropagation();
		oncheckin?.(meal);
	};

	const wrapperClass = $derived(
		cn(
			'@container relative min-w-0 rounded-2xl select-none',
			onpick && 'touch-none',
			hidden && 'opacity-0',
			className
		)
	);

	$effect(() => {
		if (!oncheckin || !meal.date) return;
		const interval = setInterval(() => {
			currentDate = new Date();
		}, 60_000);
		return () => clearInterval(interval);
	});
</script>

<div
	role="presentation"
	class={wrapperClass}
	data-meal-card-id={meal.id}
	onpointerdown={startPickupCandidate}
	onpointermove={maybeStartPickup}
	onpointerup={releasePointer}
	onpointercancel={releasePointer}
>
	<div
		class="tile"
		class:compact
		class:side={side && !compact}
		class:detail={density === 'detail'}
		style:background="var(--dish-{dish})"
	>
		{#if !compact && showImage}
			<div class="art" class:portrait={imageAspect === 'portrait'}>
				{#if meal.image}
					<img
						src={meal.image}
						alt=""
						draggable="false"
						loading="lazy"
						data-meal-card-thumbnail=""
					/>
				{:else}
					<Dish kind={dish} />
				{/if}
			</div>
		{/if}

		<div class="copy">
			{#if !compact && displayedTime}<time datetime={displayedTime}>{displayedTime}</time>{/if}
			<div class="title">
				{#if onselect}
					<button
						class="open-meal"
						aria-label={`Open ${meal.title}`}
						title={meal.title}
						onclick={selectMeal}
						>{#if compact}<span class="mini"><Dish kind={dish} /></span>{/if}<span class="name"
							>{meal.title}</span
						></button
					>
				{:else}
					<span>{meal.title}</span>
				{/if}
			</div>
			{#if meal.reinstated}<ReinstatedBadge />{/if}
			{#if !compact}
				<div class="meta">
					{#if meal.prepTimeMinutes}
						<span title={m.plan_prep_time()}
							><PrepIcon class="size-3.5" />{meal.prepTimeMinutes} min</span
						>
					{/if}
					{#if meal.cookTimeMinutes}
						<span title={m.plan_cook_time_2()}
							><CookIcon class="size-3.5" />{meal.cookTimeMinutes} min</span
						>
					{/if}
					{#if meal.familiarity}
						<span><SparklesIcon class="size-3.5" />{familiarityLabels[meal.familiarity]}</span>
					{/if}
				</div>
				{#if density === 'detail' && meal.description}<p class="mt-1 line-clamp-3 text-sm">
						{meal.description}
					</p>{/if}
			{/if}
		</div>
		<span
			class="effort"
			data-load={mealLoad}
			title={`Cooking effort: ${mealLoad}`}
			aria-hidden="true"><i></i><i></i><i></i></span
		>
		{#if showCheckIn}
			<button
				class="check"
				aria-label={hasCheckIn ? 'Edit check-in' : 'Check in'}
				title={hasCheckIn ? 'Edit check-in' : 'Check in'}
				onpointerdown={(event) => event.stopPropagation()}
				onclick={checkIn}
			>
				{#if hasCheckIn}<Check size={16} />{:else}<CircleCheck size={16} />{/if}
				{#if !compact}{hasCheckIn ? 'Edit check-in' : 'Check in'}{/if}
			</button>
		{/if}
	</div>
</div>

<style>
	.tile {
		display: flex;
		position: relative;
		flex-direction: column;
		align-items: flex-start;
		height: 100%;
		border-radius: 1rem;
		font: 700 0.8rem/1.35 var(--planner-font);
		padding: 0.875rem;
		gap: 0.65rem;
		overflow: hidden;
	}
	.tile:has(.open-meal:hover) {
		box-shadow: inset 0 0 0 1.5px currentColor;
	}
	.art {
		width: calc(100% + 1.75rem);
		margin: -0.875rem -0.875rem 0;
		aspect-ratio: 1.55;
		display: grid;
		place-items: center;
		overflow: hidden;
	}
	.art :global(svg) {
		height: 100%;
		max-height: 7rem;
		width: 69%;
		padding-top: 0.7rem;
	}
	img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		min-height: 0;
	}
	.copy,
	.title {
		min-width: 0;
		width: 100%;
	}
	.title {
		font: 820 1.04rem/1.14 var(--planner-font);
		letter-spacing: -0.03em;
		overflow-wrap: anywhere;
	}
	time {
		display: block;
		font-variant-numeric: tabular-nums;
		margin-bottom: 0.3rem;
	}
	.open-meal {
		display: block;
		width: 100%;
		text-align: left;
		letter-spacing: inherit;
		line-height: inherit;
	}
	.open-meal::after {
		content: '';
		position: absolute;
		inset: 0;
		z-index: 1;
		border-radius: inherit;
	}
	.tile:has(.open-meal:focus-visible) {
		outline: 2px solid currentColor;
		outline-offset: -2px;
	}
	.open-meal:focus-visible {
		outline: none;
		box-shadow: none;
	}
	.meta {
		display: flex;
		flex-wrap: wrap;
		gap: 0.3rem 0.45rem;
		font-size: 0.75rem;
		margin-top: 0.5rem;
	}
	.meta:empty {
		display: none;
	}
	.meta span,
	.check {
		display: flex;
		gap: 0.22rem;
		align-items: center;
	}
	.effort {
		position: absolute;
		display: flex;
		gap: 2px;
		align-items: end;
		right: 10px;
		top: 10px;
	}
	.effort i {
		display: block;
		background: currentColor;
		width: 3px;
		height: 5px;
		border-radius: 2px;
	}
	.effort i:nth-child(2) {
		height: 8px;
	}
	.effort i:last-child {
		height: 11px;
	}
	[data-load='low'] i + i,
	[data-load='medium'] i:last-child {
		opacity: 0.22;
	}
	.tile:has(img) .effort {
		background: var(--background);
		padding: 4px;
		border-radius: 4px;
	}
	.check {
		position: relative;
		z-index: 2;
		min-height: 2rem;
		padding: 0 0.6rem;
		border-radius: 2rem;
		background: var(--background);
		font-weight: 800;
	}
	.check:hover {
		color: var(--background);
		background: var(--foreground);
	}
	.side,
	.compact {
		flex-direction: row;
		align-items: center;
		padding: 0.625rem;
		gap: 0.5rem;
	}
	.side .art {
		margin: 0;
		flex: none;
		width: 3.75rem;
		aspect-ratio: 1;
		border-radius: 0.65rem;
	}
	.side .art :global(svg) {
		width: 100%;
		padding: 0;
	}
	.side .title {
		font-size: 1rem;
		display: -webkit-box;
		line-clamp: 2;
		-webkit-line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}
	.side .meta {
		margin-top: 0.25rem;
	}
	.side .effort,
	.compact .effort {
		display: none;
	}
	.side .check {
		flex: none;
	}
	.side.detail {
		padding: 1rem;
		gap: 1rem;
		flex-wrap: wrap;
	}
	.detail .copy {
		flex: 1;
	}
	.detail .art {
		width: min(25%, 8rem);
	}
	.portrait {
		aspect-ratio: 4/5;
	}
	.compact {
		min-height: 1.9rem;
		border-radius: 0.5rem;
		padding: 0 0.5rem;
		gap: 2px;
	}
	.compact .title {
		font-size: 0.875rem;
		line-height: 1.9rem;
	}
	.compact .open-meal,
	.compact .title {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.compact .check {
		padding: 0;
		flex: none;
		justify-content: center;
		width: 1.75rem;
		min-height: 1.75rem;
		background: none;
	}
	.mini {
		display: none;
	}
	.compact .check:hover {
		color: inherit;
		outline: 1px solid;
	}
	@container (width < 7.5rem) {
		.compact {
			padding: 0;
			gap: 0;
			flex-wrap: wrap;
			justify-content: center;
		}
		.compact .name {
			display: none;
		}
		.mini {
			display: block;
			width: 100%;
			height: 1.9rem;
		}
		.mini :global(svg) {
			height: 100%;
			width: 100%;
			margin: auto;
		}
		.compact .check {
			min-height: 1.5rem;
			width: 100%;
		}
	}
	@container (width < 27rem) {
		.side.detail {
			display: grid;
			grid-template-columns: 24% 1fr;
			align-items: start;
			gap: 0.65rem;
		}
		.side.detail .check {
			grid-column: 2;
			justify-self: start;
		}
		.side.detail .art {
			width: 100%;
		}
	}
	@container (width < 13rem) {
		.side {
			flex-direction: column;
			align-items: start;
		}
		.side .art {
			width: 100%;
			aspect-ratio: 1.75;
		}
		.side.detail .copy {
			flex: auto;
		}
	}
	@container (width > 18rem) {
		.tile:not(.compact) .title {
			font-size: 1.25rem;
		}
		.art:not(.side .art) {
			max-height: 12rem;
		}
	}
</style>
