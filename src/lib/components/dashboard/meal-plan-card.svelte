<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { CookIcon, PrepIcon } from '$lib/components/icons/solar-outline';
	import ReinstatedBadge from '$lib/components/reinstated-badge.svelte';
	import { cn } from '$lib/utils.js';
	import CheckIcon from '@lucide/svelte/icons/check';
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

	const loadAccentClasses: Record<MealLoad, string> = {
		low: 'before:bg-meal-load-low',
		medium: 'before:bg-meal-load-medium',
		high: 'before:bg-meal-load-high'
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

	const mealLoad = $derived(mentalLoadLevel(combinedMentalLoadScore(meal)));
	const displayedTime = $derived(startCookingTime(meal));
	const prepTimeMinutes = $derived(meal.prepTimeMinutes ?? 0);
	const effectiveCookMinutes = $derived(meal.adjustedCookTimeMinutes ?? meal.cookTimeMinutes ?? 0);
	const hasLearnedPace = $derived(
		meal.adjustedCookTimeMinutes !== undefined &&
			meal.cookTimeMinutes !== undefined &&
			meal.adjustedCookTimeMinutes !== meal.cookTimeMinutes
	);
	const isTitleOnly = $derived(density === 'title');
	const showMetadata = $derived(density !== 'title');
	const showDescription = $derived(density === 'detail' && meal.description);
	const showCardImage = $derived(showImage && density !== 'title' && meal.image);
	const showAdaptiveImage = $derived(showCardImage && imageLayout === 'adaptive');
	const showCompactSideImage = $derived(showCardImage && imageLayout === 'side-compact');
	const showTopImage = $derived(
		showCardImage && (imageLayout === 'top' || imageLayout === 'adaptive')
	);
	const showSideImage = $derived(
		showCardImage &&
			(imageLayout === 'side' || imageLayout === 'side-compact' || imageLayout === 'adaptive')
	);
	const topImageClass = $derived(
		cn(
			'pointer-events-none aspect-[2.15/1] w-full object-cover select-none [-webkit-user-drag:none]',
			showAdaptiveImage && '@max-h-[42rem]/multi-day-column:hidden'
		)
	);
	const compactSideImageVisibility = 'hidden @min-[14rem]:block';
	const adaptiveSideImageVisibility = 'hidden @min-[20rem]:block';
	const sideImageClass = $derived(
		imageAspect === 'portrait'
			? cn(
					'pointer-events-none aspect-square w-14 shrink-0 self-center rounded-lg object-cover select-none [-webkit-user-drag:none] @min-[20rem]:w-18 @min-[26rem]:w-22',
					showCompactSideImage
						? compactSideImageVisibility
						: showAdaptiveImage
							? adaptiveSideImageVisibility
							: 'hidden @min-[20rem]:block'
				)
			: cn(
					'pointer-events-none aspect-square w-14 shrink-0 self-center rounded-lg object-cover select-none [-webkit-user-drag:none] @min-[20rem]:w-20 @min-[30rem]:w-24',
					showCompactSideImage
						? compactSideImageVisibility
						: showAdaptiveImage
							? adaptiveSideImageVisibility
							: 'hidden @min-[20rem]:block'
				)
	);
	const sideLayoutClass = '@min-[14rem]:flex @min-[14rem]:items-center @min-[14rem]:gap-2.5';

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

	const releaseCapturedPointer = (event: PointerEvent) => {
		if (
			event.currentTarget instanceof HTMLElement &&
			event.currentTarget.hasPointerCapture(event.pointerId)
		) {
			event.currentTarget.releasePointerCapture(event.pointerId);
		}
	};

	const releasePointer = (event: PointerEvent) => {
		if (pendingPointerId !== event.pointerId) return;
		releaseCapturedPointer(event);
		resetPointer();
	};

	const cancelPointer = (event: PointerEvent) => {
		if (pendingPointerId !== event.pointerId) return;
		releaseCapturedPointer(event);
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

	const startPickupCandidate = (event: PointerEvent) => {
		if (!onpick || (event.pointerType === 'mouse' && event.button !== 0)) return;
		const target = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
		if (!target) return;

		if (event.pointerType === 'touch' && !event.isPrimary) return;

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
		if (event.key !== 'Enter' && event.key !== ' ') return;
		event.preventDefault();
		onselect?.(meal);
	};

	const wrapperClass = $derived(
		cn(
			'@container group/meal min-w-0 touch-none appearance-none border-0 bg-transparent p-0 text-left text-inherit select-none',
			onselect && 'cursor-pointer',
			onpick && !onselect && 'cursor-grab',
			hidden && 'opacity-0',
			className
		)
	);

	$effect(() => {
		const interval = setInterval(() => {
			currentDate = new Date();
		}, 60_000);
		return () => clearInterval(interval);
	});
</script>

{#snippet card()}
	<article
		data-slot="card"
		class={cn(
			"relative flex h-full w-full min-w-0 flex-col overflow-hidden border border-border/80 bg-card text-card-foreground shadow-[var(--card-shadow)] transition-[transform,box-shadow,border-color] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] before:pointer-events-none before:absolute before:left-1.5 before:w-[3px] before:rounded-full before:content-[''] group-hover/meal:-translate-y-px group-hover/meal:border-foreground/20 group-hover/meal:shadow-[var(--card-shadow-hover)]",
			isTitleOnly
				? 'rounded-lg py-1 pr-1 pl-2 before:top-1 before:bottom-1 before:left-0.5 @min-[7rem]:py-1.5 @min-[7rem]:pr-2 @min-[7rem]:pl-3.5 @min-[7rem]:before:top-1.5 @min-[7rem]:before:bottom-1.5 @min-[7rem]:before:left-1.5'
				: 'rounded-xl before:top-2.5 before:bottom-2.5',
			showTopImage && !isTitleOnly && 'before:top-2.5',
			loadAccentClasses[mealLoad]
		)}
	>
		{#if showTopImage}
			<div class="relative overflow-hidden">
				<img
					src={meal.image}
					alt=""
					loading="lazy"
					draggable="false"
					data-meal-card-thumbnail=""
					class={topImageClass}
				/>
			</div>
		{/if}

		<div
			class={cn(
				'min-w-0',
				!isTitleOnly && 'py-2.5 pr-3 pl-4',
				showTopImage && 'pt-2.5 pb-3',
				showSideImage && 'flex-1',
				showSideImage && sideLayoutClass
			)}
		>
			<div
				class={cn(
					'@container/meal-card-body min-w-0 flex-1',
					showSideImage && 'flex flex-col justify-center'
				)}
			>
				<div class="flex min-w-0 items-baseline justify-between gap-2">
					<p
						class={cn(
							'min-w-0 flex-1 tracking-[-0.01em] text-foreground',
							isTitleOnly
								? 'truncate text-xs leading-snug font-medium'
								: 'font-display line-clamp-2 text-[0.82rem] leading-snug font-semibold'
						)}
					>
						{meal.title}
					</p>
					{#if meal.reinstated}
						<ReinstatedBadge class="-my-0.5 h-4 shrink-0 self-center" />
					{/if}
					{#if displayedTime}
						<time
							class={cn(
								'shrink-0 leading-none font-medium text-muted-foreground tabular-nums',
								isTitleOnly
									? 'hidden text-[0.65rem] @min-[11rem]:block'
									: 'hidden text-[0.7rem] @min-[10rem]:block'
							)}
							datetime={displayedTime}
						>
							{displayedTime}
						</time>
					{/if}
				</div>

				{#if showMetadata}
					<div
						class="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-[0.72rem] leading-none text-muted-foreground"
					>
						{#if prepTimeMinutes > 0}
							<span
								class="inline-flex shrink-0 items-center gap-1 tabular-nums"
								title={m.plan_prep_time()}
							>
								<PrepIcon class="size-3 shrink-0 opacity-75" />
								<span>{prepTimeMinutes}m</span>
							</span>
						{/if}
						{#if effectiveCookMinutes > 0 || prepTimeMinutes === 0}
							<span
								class={cn(
									'inline-flex shrink-0 items-center gap-1 tabular-nums',
									hasLearnedPace && 'font-medium text-foreground'
								)}
								title={m.plan_cook_time_2()}
							>
								<CookIcon class="size-3 shrink-0 opacity-75" />
								<span>{effectiveCookMinutes}m</span>
							</span>
						{/if}
						{#if meal.familiarity}
							<span class="inline-flex min-w-0 items-center gap-1">
								<SparklesIcon class="size-3 shrink-0 opacity-70" />
								<span class="truncate">{familiarityLabels[meal.familiarity]}</span>
							</span>
						{/if}
					</div>
				{/if}

				{#if showDescription}
					<p class="mt-2 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
						{meal.description}
					</p>
				{/if}

				{#if showCheckIn && showSideImage}
					<div class="mt-2.5">
						<button
							type="button"
							class={cn(
								'inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[0.72rem] font-semibold transition-[background-color,color,transform] duration-[var(--duration-quick)] active:scale-[0.98]',
								hasCheckIn
									? 'border border-border/80 bg-surface-subtle text-muted-foreground hover:text-foreground'
									: 'bg-foreground text-background hover:opacity-90'
							)}
							onpointerdown={(event) => event.stopPropagation()}
							onclick={checkIn}
						>
							{#if hasCheckIn}
								<CheckIcon class="size-3 shrink-0" />
								<span>Edit check-in</span>
							{:else}
								<span>Check in</span>
							{/if}
						</button>
					</div>
				{/if}
			</div>

			{#if showSideImage}
				<img
					src={meal.image}
					alt=""
					loading="lazy"
					draggable="false"
					data-meal-card-thumbnail=""
					class={sideImageClass}
				/>
			{/if}
		</div>

		{#if showCheckIn && !showSideImage}
			<div
				class={cn(
					'px-3 pb-2.5 pl-4',
					isTitleOnly && 'hidden px-2 pt-1 pb-1.5 pl-3.5 @min-[7rem]:block'
				)}
			>
				<button
					type="button"
					class={cn(
						'inline-flex items-center gap-1.5 rounded-full font-semibold transition-[background-color,color,transform] duration-[var(--duration-quick)] active:scale-[0.98]',
						isTitleOnly ? 'h-5 px-2 text-[0.65rem]' : 'h-7 px-3 text-[0.72rem]',
						hasCheckIn
							? 'border border-border/80 bg-surface-subtle text-muted-foreground hover:text-foreground'
							: 'bg-foreground text-background hover:opacity-90'
					)}
					onpointerdown={(event) => event.stopPropagation()}
					onclick={checkIn}
				>
					{#if hasCheckIn}
						<CheckIcon class="size-3 shrink-0" />
						<span>Edit check-in</span>
					{:else}
						<span>Check in</span>
					{/if}
				</button>
			</div>
		{/if}
	</article>
{/snippet}

{#if onselect}
	<div
		role="button"
		tabindex="0"
		aria-label={`Open ${meal.title}`}
		data-meal-card-id={meal.id}
		onpointerdown={startPickupCandidate}
		onpointermove={maybeStartPickup}
		onpointerup={releasePointer}
		onpointercancel={cancelPointer}
		onclick={selectMeal}
		onkeydown={selectMealFromKeyboard}
		class={wrapperClass}
	>
		{@render card()}
	</div>
{:else}
	<div
		role="presentation"
		data-meal-card-id={meal.id}
		onpointerdown={startPickupCandidate}
		onpointermove={maybeStartPickup}
		onpointerup={releasePointer}
		onpointercancel={cancelPointer}
		class={wrapperClass}
	>
		{@render card()}
	</div>
{/if}
