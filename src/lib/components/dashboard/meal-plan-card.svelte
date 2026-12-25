<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import ReinstatedBadge from '$lib/components/reinstated-badge.svelte';
	import { cn } from '$lib/utils.js';
	import CheckIcon from '@lucide/svelte/icons/check';
	import { familiarityLabels } from './meal-labels';
	import MealPlate from './meal-plate.svelte';
	import { dateFromKey, dateKey } from './schedule-date';
	import SnowflakeIcon from '@lucide/svelte/icons/snowflake';
	import { cookMinutes, formatMinutes, mealCanCheckIn, startCookingTime } from './meal-time';
	import { getScheduleContext } from './schedule-context';
	import type {
		Meal,
		MealCardLayout,
		MealCheckInHandler,
		MealPickHandler,
		MealSelectHandler
	} from './schedule-types';

	/** PROTOTYPE: more boxes than one dinner needs show as a stack. */
	const stackAbove = 2;
	const dragStartThresholdPx = 6;
	const touchLongPressDelayMs = 420;
	const touchLongPressMoveTolerancePx = 16;

	/**
	 * One meal on the table. `layout` follows where it sits: a `column` in the week, a `feature` in
	 * the day, a `mini` in the month, or a `ticket` in the tray of meals without a day.
	 */
	let {
		meal,
		layout = 'column',
		solo = false,
		hidden = false,
		ghost = false,
		onpick,
		onselect,
		oncheckin,
		class: className
	}: {
		meal: Meal;
		layout?: MealCardLayout;
		/** The only meal in its month cell, which leaves room for a bigger plate. */
		solo?: boolean;
		hidden?: boolean;
		/** Previews where a dragged meal will land. */
		ghost?: boolean;
		onpick?: MealPickHandler;
		onselect?: MealSelectHandler;
		oncheckin?: MealCheckInHandler;
		class?: string;
	} = $props();

	const schedule = getScheduleContext();

	let minute = $state(0);
	const currentDate = $derived.by(() => {
		void minute;
		return schedule.now();
	});
	let pendingPointerId: number | null = null;
	let dragStarted = false;
	let suppressClick = false;
	let pointerStartX = 0;
	let pointerStartY = 0;
	let touchScrollLastX = 0;
	let touchScrollLastY = 0;
	let touchScrollElement: HTMLElement | null = null;
	let touchScrollStarted = false;
	let latestPickupEvent: PointerEvent | undefined;
	let longPressTimeout: ReturnType<typeof setTimeout> | undefined;

	const hasCheckIn = $derived(Boolean(meal.latestCheckIn));
	const portions = $derived(meal.servingsPlanned ?? 0);
	const isLeftover = $derived(meal.batch?.role === 'leftover');
	const isBatch = $derived(meal.batch?.role === 'cook');
	const isCookOnly = $derived(isBatch && portions === 0);
	const vessel = $derived(isLeftover ? 'box' : isBatch ? 'pot' : 'plate');
	/** A portion nobody checked in on asks for nothing once its day is over. */
	const isPast = $derived(Boolean(meal.date && meal.date < dateKey(currentDate)));
	const cookedOn = $derived(
		meal.batch?.cookedOn
			? new Intl.DateTimeFormat('en', { weekday: 'long' }).format(dateFromKey(meal.batch.cookedOn))
			: ''
	);
	const cookedLabel = $derived(`${meal.batch?.isCooked ? 'Cooked' : 'From'} ${cookedOn}`);
	const portionLabel = $derived(`${portions} ${portions === 1 ? 'portion' : 'portions'}`);
	const batchLabel = $derived(
		isCookOnly
			? `Makes ${meal.batch?.made}, cook only`
			: `Makes ${meal.batch?.made}, eat ${portions}`
	);
	const cardLabel = $derived(
		isLeftover
			? `Open ${meal.title}, ${portionLabel}, no cooking${meal.batch?.frozen ? ', from the freezer' : ''}`
			: isBatch
				? `Open ${meal.title}, ${batchLabel}`
				: `Open ${meal.title}`
	);
	const showCheckIn = $derived(
		Boolean(
			oncheckin && mealCanCheckIn(meal, currentDate) && !(isLeftover && isPast && !hasCheckIn)
		)
	);
	const checkInLabel = $derived(hasCheckIn ? 'Edit check-in' : 'Check in');
	const cooking = $derived(cookMinutes(meal));
	const prep = $derived(meal.prepTimeMinutes ?? 0);
	const startTime = $derived(startCookingTime(meal));
	const plateState = $derived(
		ghost
			? 'target'
			: hasCheckIn && meal.status === 'cooked' && !isCookOnly
				? 'eaten'
				: hasCheckIn && meal.status === 'skipped'
					? 'skipped'
					: 'served'
	);

	const clearLongPress = () => {
		clearTimeout(longPressTimeout);
		longPressTimeout = undefined;
	};

	const resetPointer = () => {
		clearLongPress();
		pendingPointerId = null;
		dragStarted = false;
		touchScrollElement = null;
		touchScrollStarted = false;
		latestPickupEvent = undefined;
	};

	const releasePointer = (event: PointerEvent) => {
		if (pendingPointerId !== event.pointerId) return;
		if (
			event.currentTarget instanceof HTMLElement &&
			event.currentTarget.hasPointerCapture(event.pointerId)
		) {
			event.currentTarget.releasePointerCapture(event.pointerId);
		}
		resetPointer();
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

	/**
	 * Stops the page from scrolling under a held meal. Picking a meal up takes its card out of the
	 * page, but the finger's touch events keep going to that card, so the card has to listen.
	 */
	const holdPageWhileDragging = (card: HTMLElement) => {
		const hold = (event: TouchEvent) => {
			if (dragStarted) event.preventDefault();
		};
		const release = () => {
			card.removeEventListener('touchmove', hold);
			card.removeEventListener('touchend', release);
			card.removeEventListener('touchcancel', release);
		};
		card.addEventListener('touchmove', hold, { passive: false });
		card.addEventListener('touchend', release);
		card.addEventListener('touchcancel', release);
	};

	const startPickupCandidate = (event: PointerEvent) => {
		if (!onpick || (event.pointerType === 'mouse' && event.button !== 0)) return;
		const target = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
		if (!target || (event.pointerType === 'touch' && !event.isPrimary)) return;

		pendingPointerId = event.pointerId;
		dragStarted = false;
		suppressClick = false;
		pointerStartX = event.clientX;
		pointerStartY = event.clientY;
		touchScrollLastX = event.clientX;
		touchScrollLastY = event.clientY;
		latestPickupEvent = event;

		if (event.pointerType !== 'touch') {
			target.setPointerCapture(event.pointerId);
			return;
		}
		// In a scrolling page the browser moves the page itself, until the long press takes the meal.
		if (schedule.inPage) {
			holdPageWhileDragging(target);
		} else {
			touchScrollElement = target.closest<HTMLElement>('[data-drag-secondary-scroll]');
			target.setPointerCapture(event.pointerId);
		}
		startTouchLongPress(event, target);
	};

	const maybeStartPickup = (event: PointerEvent) => {
		if (!onpick || pendingPointerId !== event.pointerId) return;
		latestPickupEvent = event;
		const distance = Math.hypot(event.clientX - pointerStartX, event.clientY - pointerStartY);

		if (event.pointerType === 'touch') {
			if (dragStarted) {
				event.preventDefault();
			} else if (touchScrollStarted || distance > touchLongPressMoveTolerancePx) {
				clearLongPress();
				touchScrollStarted = true;
				suppressClick = true;
				scrollTouchSource(event);
				event.preventDefault();
			}
			return;
		}

		if (dragStarted || distance < dragStartThresholdPx) return;
		dragStarted = true;
		suppressClick = true;
		event.preventDefault();
		event.stopPropagation();
		onpick(meal, event);
	};

	const selectMeal = (event: MouseEvent) => {
		if (suppressClick) {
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

	const selectMealFromKeyboard = (event: KeyboardEvent) => {
		if (event.target !== event.currentTarget) return;
		if (event.key !== 'Enter' && event.key !== ' ') return;
		event.preventDefault();
		onselect?.(meal);
	};

	const wrapperClass = $derived(
		cn(
			'meal block min-w-0 rounded-2xl text-left select-none',
			schedule.inPage ? 'touch-pan-y' : 'touch-none',
			onselect && 'cursor-pointer',
			hidden && 'opacity-0',
			schedule.landedMealId === meal.id && 'landed',
			className
		)
	);

	$effect(() => {
		const interval = setInterval(() => (minute += 1), 60_000);
		return () => {
			clearInterval(interval);
			clearLongPress();
		};
	});
</script>

{#snippet plate(size: string)}
	<MealPlate
		title={meal.title}
		image={meal.image}
		cookMinutes={hasCheckIn ? 0 : cooking}
		state={plateState}
		verdict={meal.latestVerdict}
		{vessel}
		stacked={meal.batch?.stack && portions > stackAbove}
		frozen={meal.batch?.frozen}
		class={cn('shrink-0', size)}
	/>
{/snippet}

{#snippet checkInButton()}
	<button
		type="button"
		class={cn(
			'inline-flex h-8 w-fit items-center rounded-full px-3.5 text-[0.8125rem] font-semibold transition-colors',
			hasCheckIn || isLeftover
				? '-ml-3.5 text-muted-foreground hover:bg-muted hover:text-foreground'
				: 'bg-[var(--brand-salmon)] text-white hover:bg-[var(--brand-salmon)]/90'
		)}
		onpointerdown={(event) => event.stopPropagation()}
		onclick={checkIn}
	>
		{checkInLabel}
	</button>
{/snippet}

{#snippet content()}
	{#if layout === 'mini'}
		<div
			class="flex min-w-0 flex-col items-center gap-x-2 @min-[7rem]/day:flex-row @min-[7rem]/day:items-center"
		>
			<div class="relative shrink-0">
				{@render plate(solo ? 'w-11 @min-[7rem]/day:w-[3.5rem]' : 'w-7 @min-[7rem]/day:w-9')}
				{#if showCheckIn}
					<button
						type="button"
						aria-label={checkInLabel}
						title={checkInLabel}
						class={cn(
							'absolute -right-1 bottom-0 size-6 place-items-center rounded-full border-2 border-background transition-colors',
							hasCheckIn || isLeftover
								? 'hidden bg-muted @min-[7rem]/day:grid text-muted-foreground hover:text-foreground'
								: 'grid bg-[var(--brand-salmon)] text-white'
						)}
						onpointerdown={(event) => event.stopPropagation()}
						onclick={checkIn}
					>
						<CheckIcon class="size-3" strokeWidth={3.5} />
					</button>
				{/if}
			</div>
			<p
				class={cn(
					'meal-title hidden min-w-0 flex-1 text-xs leading-[1.2] font-medium @min-[7rem]/day:line-clamp-3',
					hasCheckIn && 'text-muted-foreground'
				)}
			>
				{meal.title}
				{#if isLeftover || isBatch}
					<span class="block font-sans font-normal text-muted-foreground">
						{isLeftover ? 'No cooking' : `Makes ${meal.batch?.made}`}
					</span>
				{/if}
			</p>
		</div>
	{:else if layout === 'ticket'}
		<div class="flex h-full items-center gap-2 py-1 pr-6 pl-1.5">
			{@render plate('w-[3.75rem]')}
			<div class="min-w-0">
				<p class="meal-title line-clamp-2 text-sm leading-[1.2] font-medium">{meal.title}</p>
				{#if meal.reinstated}
					<ReinstatedBadge class="mt-0.5 h-4" />
				{:else if isLeftover}
					<p class="mt-0.5 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
						{portionLabel}, {cookedLabel.replace(/^\w/, (letter) => letter.toLowerCase())}
					</p>
				{:else if cooking}
					<p class="mt-0.5 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
						{formatMinutes(cooking)}{isBatch ? `, makes ${meal.batch?.made}` : ''}
					</p>
				{/if}
			</div>
		</div>
	{:else if layout === 'feature'}
		<div class="flex items-center gap-4 sm:gap-7">
			{@render plate('w-28 sm:w-44')}
			<div class="min-w-0 flex-1">
				<p class="meal-title text-xl leading-tight font-bold text-pretty sm:text-2xl">
					{meal.title}
				</p>
				{#if meal.reinstated}<ReinstatedBadge class="mt-1" />{/if}
				<dl
					class="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-sm text-muted-foreground tabular-nums [&_dd]:font-semibold [&_dd]:text-foreground [&>div]:flex [&>div]:gap-1.5"
				>
					{#if isLeftover}
						<div><dd>No cooking</dd></div>
						<div><dd>{portionLabel}</dd></div>
						<div><dt>{meal.batch?.frozen ? 'From the freezer' : cookedLabel}</dt></div>
					{:else if isBatch}
						<div><dd>{batchLabel}</dd></div>
					{/if}
					{#if startTime}
						<div>
							<dt>{m.plan_start_cooking()}</dt>
							<dd>{startTime}</dd>
						</div>
						<div>
							<dt>{m.plan_start_eating()}</dt>
							<dd>{meal.time}</dd>
						</div>
					{/if}
					{#if prep}<div>
							<dt>{m.plan_prep_time()}</dt>
							<dd>{formatMinutes(prep)}</dd>
						</div>{/if}
					{#if cooking}
						<div>
							<dt>{m.plan_cook_time_2()}</dt>
							<dd>{formatMinutes(cooking)}</dd>
						</div>
					{/if}
					{#if meal.familiarity}<div><dd>{familiarityLabels[meal.familiarity]}</dd></div>{/if}
				</dl>
				{#if meal.description}
					<p class="mt-2 line-clamp-2 max-w-prose text-[0.9375rem] leading-normal">
						{meal.description}
					</p>
				{/if}
				{#if showCheckIn}<div class="mt-3">{@render checkInButton()}</div>{/if}
			</div>
		</div>
	{:else}
		{@render plate('w-[8.25rem]')}
		<p
			class={cn(
				'meal-title mt-2 line-clamp-3 text-base leading-[1.2] font-medium text-pretty',
				hasCheckIn && 'text-muted-foreground'
			)}
		>
			{meal.title}
		</p>
		<div
			class="mt-1 flex flex-wrap items-baseline gap-x-1.5 text-[0.8125rem] leading-snug whitespace-nowrap text-muted-foreground tabular-nums"
		>
			{#if isLeftover}
				<span class="font-semibold text-foreground">No cooking</span>
				<span>{portionLabel}</span>
				{#if meal.batch?.frozen && !isPast}
					<span class="flex w-full items-center gap-1">
						<SnowflakeIcon class="size-3.5" /> From the freezer
					</span>
				{:else}
					<span class="w-full">{cookedLabel}</span>
				{/if}
			{/if}
			{#if startTime}
				<time
					class="font-semibold text-foreground"
					datetime={startTime}
					title={m.plan_start_cooking()}
				>
					{startTime}
				</time>
			{/if}
			{#if cooking}<span title={m.plan_cook_time_2()}>{formatMinutes(cooking)}</span>{/if}
			{#if prep}<span title={m.plan_prep_time()}>+{formatMinutes(prep)}</span>{/if}
			{#if isBatch}<span class="w-full font-semibold text-foreground">{batchLabel}</span>{/if}
		</div>
		{#if meal.reinstated}<ReinstatedBadge class="mt-1" />{/if}
		{#if showCheckIn}<div class="mt-2">{@render checkInButton()}</div>{/if}
	{/if}
{/snippet}

{#if ghost}
	<div class={wrapperClass}>{@render content()}</div>
{:else if onselect}
	<div
		role="button"
		tabindex="0"
		aria-label={cardLabel}
		data-meal-card-id={meal.id}
		data-layout={layout}
		onpointerdown={startPickupCandidate}
		onpointermove={maybeStartPickup}
		onpointerup={releasePointer}
		onpointercancel={releasePointer}
		onclick={selectMeal}
		onkeydown={selectMealFromKeyboard}
		class={wrapperClass}
	>
		{@render content()}
	</div>
{:else}
	<div
		role="presentation"
		data-meal-card-id={meal.id}
		data-layout={layout}
		onpointerdown={startPickupCandidate}
		onpointermove={maybeStartPickup}
		onpointerup={releasePointer}
		onpointercancel={releasePointer}
		class={wrapperClass}
	>
		{@render content()}
	</div>
{/if}

<style>
	.meal-title {
		font-family: var(--font-display);
	}
	.meal :global(.plate) {
		transition: transform var(--duration-fast) var(--ease-smooth-out);
	}
	@media (hover: hover) {
		.meal[data-meal-card-id]:hover :global(.plate) {
			transform: translateY(-3px) rotate(-3deg);
		}
	}
	.landed :global(.plate) {
		animation: settle 560ms var(--ease-smooth-out);
	}
	/* A plate put down on a table: it tips, rocks back, and lies still. */
	@keyframes settle {
		0% {
			transform: translateY(-14px) rotate(-10deg) scale(1.08);
		}
		45% {
			transform: rotate(5deg);
		}
		72% {
			transform: rotate(-2deg);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.meal :global(.plate) {
			animation: none;
			transition: none;
		}
		.meal[data-meal-card-id]:hover :global(.plate) {
			transform: none;
		}
	}
</style>
