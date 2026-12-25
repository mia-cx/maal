<script lang="ts">
	import { browser } from '$app/environment';
	import * as m from '$lib/paraglide/messages';
	import { textScale } from '$lib/components/text-scale';
	import {
		createFastScrollGate,
		createGridSnapper,
		createRetargetableScroll,
		createWheelGestureClassifier,
		preservePrependScrollPosition,
		startInertiaScroll as startSdkInertiaScroll,
		touchById,
		type ProgrammaticScrollBehavior
	} from '$lib/interaction/scroll-sdk';
	import { onMount, tick } from 'svelte';
	import MonthDayCell from './month-day-cell.svelte';
	import {
		addDays,
		addMonths,
		dateFromKey,
		dateKey,
		formatMonth,
		startOfDay,
		startOfWeek,
		weekdayNames
	} from './schedule-date';
	import { DrawInTurn } from './draw-in-turn.svelte';
	import { mealsByDate } from './schedule-ordering';
	import type { Meal, MealCheckInHandler, MealDropTarget } from './schedule-types';

	const pageSizeWeeks = 6;
	const visibleWeekCount = 5;
	/** Room for the day's number and one meal. */
	const minWeekRowHeight = 104;
	const scale = browser ? textScale() : 1;
	const trackpadInputActiveMs = 360;
	const trackpadTailSnapIdleMs = 96;
	const touchPanThresholdPx = 6;
	const touchVerticalAxisBias = 0.72;
	const touchDistanceSnapRatio = 0.28;
	const touchNearestSnapRatio = 0.85;
	const touchMinDistanceSnapPx = 44;
	const touchVelocityThreshold = 0.16;
	const touchInertiaSnapVelocityThreshold = 1.0;
	const touchInertiaDecay = 0.82;
	const touchSnapIdleMs = 120;
	const dragVelocityThreshold = 0.32;
	const dragInertiaSnapVelocityThreshold = 1.0;
	const dragInertiaDecay = 0.82;
	const dragSnapIdleMs = 120;
	const discreteWheelActiveMs = 180;
	const scrollSnapIdleMs = 140;

	let {
		plannedMeals,
		anchorDate,
		weekStartsOn = 'monday',
		draggingMealId,
		draggedMeal,
		dropTarget,
		onaddmeal,
		onpick,
		onselect,
		oncheckin,
		onselectdate,
		onanchordatechange,
		onloadedrangechange
	}: {
		plannedMeals: Meal[];
		anchorDate: Date;
		weekStartsOn?: 'sunday' | 'monday';
		draggingMealId?: string;
		draggedMeal?: Meal | null;
		dropTarget?: MealDropTarget | null;
		onaddmeal?: (date?: string) => void;
		onpick?: (meal: Meal, event: PointerEvent) => void;
		onselect?: (meal: Meal) => void;
		oncheckin?: MealCheckInHandler;
		onselectdate?: (date: Date) => void;
		onanchordatechange?: (date: Date) => void;
		onloadedrangechange?: (range: { start: string; end: string }) => void;
	} = $props();

	let weeks = $state<Date[]>([]);
	let scroller: HTMLDivElement;
	let contentHeight = $state(0);
	let loadingMoreWeeks = false;
	let scrollFrame: number | undefined;
	let cancelInertiaScroll: (() => void) | undefined;
	let scrollReleaseTimeout: ReturnType<typeof setTimeout> | undefined;
	let suppressAnchorUpdate = false;
	let draggingScroller = $state(false);
	let pendingDragScrollPointerId: number | null = null;
	let dragStartY = 0;
	let dragStartScrollTop = 0;
	let dragLastY = 0;
	let dragLastTime = 0;
	let dragVelocity = 0;
	let touchScrollId: number | undefined;
	let touchScrollAxis: 'horizontal' | 'vertical' | undefined;
	let touchStartX = 0;
	let touchStartY = 0;
	let touchStartScrollTop = 0;
	let touchStartWeek: Date | undefined;
	let touchTotalY = 0;
	let touchLastY = 0;
	let touchLastTime = 0;
	let touchVelocity = 0;
	let snapTimeout: ReturnType<typeof setTimeout> | undefined;
	let reflowTimeout: ReturnType<typeof setTimeout> | undefined;
	let wheelTargetClearTimeout: ReturnType<typeof setTimeout> | undefined;
	let reflowingLayout = false;
	let wheelTargetWeek: Date | undefined;
	let wheelInputActiveUntil = 0;
	let directionalWheelSnapUntil = 0;
	let directionalWheelSnapDelay = trackpadInputActiveMs;
	let lastScrollTop = 0;
	let lastAnchorTime = $state(0);
	let lastContentHeight = $state(0);
	let lastAnnouncedKey = $state('');
	let fastScrollOverlayLabel = $state('');
	let fastScrollOverlayVisible = $state(false);

	const weeksAround = (date: Date): Date[] => {
		const start = addDays(startOfWeek(date, weekStartsOn), -pageSizeWeeks * 7);
		return Array.from({ length: pageSizeWeeks * 3 }, (_, index) => addDays(start, index * 7));
	};

	const daysForWeek = (weekStart: Date): Date[] =>
		Array.from({ length: 7 }, (_, index) => addDays(weekStart, index));

	const displayDateForWeek = (weekStart: Date): Date => startOfDay(addDays(weekStart, 3));

	const byDate = $derived(mealsByDate(plannedMeals));
	/** The top of the screen. The three weeks below it follow within a few frames. */
	const topWeeks = $derived.by(() => {
		const first = startOfWeek(anchorDate, weekStartsOn);
		return new Set([dateKey(first), dateKey(addDays(first, 7))]);
	});
	/** Whole weeks, because an empty day takes nearly as long to draw as one with meals. */
	const drawn = new DrawInTurn(
		() => weeks.map((week) => ({ key: dateKey(week), cost: 7 })),
		() => topWeeks
	);
	/** A day fits its meals to its height, so it waits until that is known and does it once. */
	const daysToDraw = (week: Date): Date[] =>
		contentHeight > 0 && drawn.has(dateKey(week)) ? daysForWeek(week) : [];
	const noMeals: Meal[] = [];

	const ensureDateLoaded = (date: Date) => {
		const weekKey = dateKey(startOfWeek(date, weekStartsOn));
		if (weeks.some((week) => dateKey(week) === weekKey)) return;
		weeks = weeksAround(date);
	};

	const wheelGesture = createWheelGestureClassifier();

	const fastScrollGate = createFastScrollGate<Date>({
		debugName: 'monthly',
		label: formatMonth,
		onOverlayChange: ({ visible, label }) => {
			fastScrollOverlayVisible = visible;
			fastScrollOverlayLabel = label;
		}
	});

	const cancelProgrammaticScroll = () => {
		verticalScroll.cancel();
		cancelInertiaScroll?.();
		cancelInertiaScroll = undefined;
		if (scrollReleaseTimeout) clearTimeout(scrollReleaseTimeout);
		scrollReleaseTimeout = undefined;
	};

	const releaseAnchorUpdateSuppression = (delay = 80) => {
		if (scrollReleaseTimeout) clearTimeout(scrollReleaseTimeout);
		scrollReleaseTimeout = setTimeout(() => {
			suppressAnchorUpdate = false;
			scrollReleaseTimeout = undefined;
		}, delay);
	};

	const verticalScroll = createRetargetableScroll({
		axis: 'y',
		getElement: () => scroller,
		onSettle: () => releaseAnchorUpdateSuppression()
	});

	const weekGrid = createGridSnapper({
		getElement: () => scroller,
		grid: { y: { selector: '[data-week-start]', dataAttribute: 'weekStart' } },
		scroll: { y: verticalScroll }
	});

	const scrollToWeek = async (
		date: Date,
		behavior: ProgrammaticScrollBehavior = 'auto'
	): Promise<boolean> => {
		if (!scroller) return false;
		await tick();
		suppressAnchorUpdate = true;
		if (snapTimeout) clearTimeout(snapTimeout);
		return weekGrid.scrollToKey('y', dateKey(startOfWeek(date, weekStartsOn)), behavior);
	};

	const adjustActiveDragStartAfterPrepend = (scrollDelta: number) => {
		if (pendingDragScrollPointerId !== null) dragStartScrollTop += scrollDelta;
		if (touchScrollId !== undefined) touchStartScrollTop += scrollDelta;
		lastScrollTop = scroller?.scrollTop ?? lastScrollTop;
	};

	const prependWeeks = async () => {
		if (!scroller || loadingMoreWeeks) return;
		loadingMoreWeeks = true;
		cancelProgrammaticScroll();
		suppressAnchorUpdate = true;
		const previousScrollTop = scroller.scrollTop;
		const firstWeek = weeks[0];
		await preservePrependScrollPosition(
			scroller,
			'y',
			() => {
				weeks = [
					...Array.from({ length: pageSizeWeeks }, (_, index) =>
						addDays(firstWeek, (index - pageSizeWeeks) * 7)
					),
					...weeks
				];
			},
			() => tick()
		);
		adjustActiveDragStartAfterPrepend(scroller.scrollTop - previousScrollTop);
		releaseAnchorUpdateSuppression();
		loadingMoreWeeks = false;
	};

	const appendWeeks = async () => {
		if (loadingMoreWeeks) return;
		loadingMoreWeeks = true;
		const lastWeek = weeks.at(-1)!;
		weeks = [
			...weeks,
			...Array.from({ length: pageSizeWeeks }, (_, index) => addDays(lastWeek, (index + 1) * 7))
		];
		await tick();
		loadingMoreWeeks = false;
	};

	const currentTopWeek = (): Date | undefined => {
		const key = weekGrid.keyAtEdge('y');
		return key ? dateFromKey(key) : undefined;
	};

	const weekRowHeight = $derived(
		Math.max(minWeekRowHeight * scale, contentHeight / visibleWeekCount || 0)
	);
	const rowHeight = (): number => weekRowHeight;

	const loadMoreWeeks = () => {
		if (!scroller) return;
		const edgeThreshold = Math.max(contentHeight, rowHeight() * 2);
		if (scroller.scrollTop < edgeThreshold) void prependWeeks();
		const remaining = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
		if (remaining < edgeThreshold) void appendWeeks();
	};

	const publishAnchorDate = () => {
		if (suppressAnchorUpdate || draggingScroller || reflowingLayout) return;
		const week = currentTopWeek();
		if (!week) return;
		const displayDate = displayDateForWeek(week);
		const key = dateKey(displayDate);
		if (key === lastAnnouncedKey) return;
		lastAnnouncedKey = key;
		lastAnchorTime = displayDate.getTime();
		onanchordatechange?.(displayDate);
	};

	const publishWeekAndScroll = (week: Date) => {
		const displayDate = displayDateForWeek(week);
		lastAnnouncedKey = dateKey(displayDate);
		lastAnchorTime = displayDate.getTime();
		onanchordatechange?.(displayDate);
		void scrollToWeek(week, 'animated');
	};

	const snapToNearestWeek = () => {
		if (draggingScroller) return;
		const week = currentTopWeek();
		if (!week) return;
		publishWeekAndScroll(week);
	};

	const currentDirectionalWeek = (direction: number): Date | undefined => {
		const key = weekGrid.keyAtEdge('y', direction);
		return key ? dateFromKey(key) : currentTopWeek();
	};

	const snapToDirectionalWeek = (direction: number) => {
		if (draggingScroller) return;
		const week = currentDirectionalWeek(direction);
		if (!week) return;
		publishWeekAndScroll(week);
	};

	const scheduleSnapToNearestWeek = (delay = scrollSnapIdleMs, direction = 0) => {
		if (draggingScroller || suppressAnchorUpdate || reflowingLayout) return;
		if (snapTimeout) clearTimeout(snapTimeout);
		const inputQuietDelay = Math.max(delay, wheelInputActiveUntil - performance.now());
		snapTimeout = setTimeout(() => {
			snapTimeout = undefined;
			if (direction) {
				snapToDirectionalWeek(Math.sign(direction));
				return;
			}
			snapToNearestWeek();
		}, inputQuietDelay);
	};

	const handleScroll = () => {
		if (!scroller) return;
		const nextScrollTop = scroller.scrollTop;
		const verticalScrollDelta = nextScrollTop - lastScrollTop;
		const verticalScrollChanged = Math.abs(verticalScrollDelta) > 0.5;
		lastScrollTop = nextScrollTop;
		const verticalScrollDirection = Math.sign(verticalScrollDelta);
		const now = performance.now();
		if (verticalScrollChanged && verticalScrollDirection && now <= directionalWheelSnapUntil) {
			directionalWheelSnapUntil = now + directionalWheelSnapDelay;
		}
		loadMoreWeeks();
		if (scrollFrame === undefined) {
			scrollFrame = requestAnimationFrame(() => {
				scrollFrame = undefined;
				publishAnchorDate();
			});
		}
		scheduleSnapToNearestWeek(
			scrollSnapIdleMs,
			performance.now() <= directionalWheelSnapUntil ? verticalScrollDirection : 0
		);
	};

	const clearWheelTargetSoon = () => {
		if (wheelTargetClearTimeout) clearTimeout(wheelTargetClearTimeout);
		wheelTargetClearTimeout = setTimeout(() => {
			wheelTargetWeek = undefined;
			wheelTargetClearTimeout = undefined;
		}, discreteWheelActiveMs);
	};

	const scrollByWheelStep = async (direction: number) => {
		const topWeek = wheelTargetWeek ?? currentTopWeek() ?? startOfWeek(anchorDate, weekStartsOn);
		const fastDisplayDate = startOfDay(addMonths(displayDateForWeek(topWeek), direction));
		const fastScroll = fastScrollGate.shouldSkipAnimation(direction, fastDisplayDate);
		const nextWeek = fastScroll
			? startOfWeek(fastDisplayDate, weekStartsOn)
			: addDays(topWeek, direction * 7);
		const displayDate = fastScroll ? fastDisplayDate : displayDateForWeek(nextWeek);
		const behavior: ProgrammaticScrollBehavior = fastScroll ? 'auto' : 'animated';
		wheelTargetWeek = nextWeek;
		clearWheelTargetSoon();
		ensureDateLoaded(nextWeek);
		lastAnnouncedKey = dateKey(displayDate);
		lastAnchorTime = displayDate.getTime();
		onanchordatechange?.(displayDate);
		const snapped = await scrollToWeek(nextWeek, behavior);
		if (!snapped && scroller) {
			scroller.scrollTop += direction * (fastScroll ? rowHeight() * visibleWeekCount : rowHeight());
		}
	};

	const clearPendingSnap = () => {
		if (!snapTimeout) return;
		clearTimeout(snapTimeout);
		snapTimeout = undefined;
	};

	/**
	 * Keeps the month with the Tab key. A snap that still runs would pull it back, and so would the
	 * next one if only the day's number were in view, so the whole week comes along.
	 */
	const followFocus = (event: FocusEvent) => {
		if (!(event.target instanceof Element) || !event.target.matches(':focus-visible')) return;
		clearPendingSnap();
		cancelProgrammaticScroll();
		suppressAnchorUpdate = false;
		event.target.closest('[data-week-start]')?.scrollIntoView({ block: 'nearest' });
	};

	const clearTouchInput = () => {
		wheelInputActiveUntil = 0;
		directionalWheelSnapUntil = 0;
		directionalWheelSnapDelay = trackpadInputActiveMs;
	};

	const snapAfterTouch = (direction?: number) => {
		clearPendingSnap();
		clearTouchInput();
		suppressAnchorUpdate = false;
		if (direction) {
			snapToDirectionalWeek(direction);
			return;
		}
		snapToNearestWeek();
	};

	const snapTouchDistance = (): number =>
		Math.max(touchMinDistanceSnapPx, rowHeight() * touchDistanceSnapRatio);

	const snapTouchNearestDistance = (): number => rowHeight() * touchNearestSnapRatio;

	const snapToTouchAdjacentWeek = (direction: number) => {
		const baseWeek = touchStartWeek ?? currentTopWeek() ?? startOfWeek(anchorDate, weekStartsOn);
		const nextWeek = addDays(baseWeek, direction * 7);
		ensureDateLoaded(nextWeek);
		const displayDate = displayDateForWeek(nextWeek);
		lastAnnouncedKey = dateKey(displayDate);
		lastAnchorTime = displayDate.getTime();
		onanchordatechange?.(displayDate);
		void scrollToWeek(nextWeek, 'animated');
	};

	const startInertiaScroll = (
		velocity: number,
		snapVelocityThreshold = touchInertiaSnapVelocityThreshold,
		decay = touchInertiaDecay,
		snapIdleMs = touchSnapIdleMs
	) => {
		if (!scroller) return;
		cancelProgrammaticScroll();
		const keepInputActive = () => (wheelInputActiveUntil = performance.now() + snapIdleMs);
		keepInputActive();
		cancelInertiaScroll = startSdkInertiaScroll({
			axis: 'y',
			getElement: () => scroller,
			velocity,
			snapVelocityThreshold,
			decay,
			onActive: keepInputActive,
			onSettle: () => {
				cancelInertiaScroll = undefined;
				snapAfterTouch(Math.sign(velocity));
			}
		});
	};

	const browserNavigationEdgePx = 32;

	const startsInBrowserNavigationEdge = (touch: Touch): boolean =>
		touch.clientX <= browserNavigationEdgePx ||
		(window.innerWidth > 0 && touch.clientX >= window.innerWidth - browserNavigationEdgePx);

	const startTouchScroll = (event: TouchEvent) => {
		if (!scroller || event.touches.length !== 1 || draggingMealId) return;
		const touch = event.changedTouches[0];
		if (startsInBrowserNavigationEdge(touch)) return;
		clearPendingSnap();
		clearTouchInput();
		cancelProgrammaticScroll();
		suppressAnchorUpdate = false;
		touchScrollId = touch.identifier;
		touchScrollAxis = undefined;
		touchStartX = touch.clientX;
		touchStartY = touch.clientY;
		touchStartScrollTop = scroller.scrollTop;
		touchStartWeek = currentTopWeek() ?? startOfWeek(anchorDate, weekStartsOn);
		touchTotalY = 0;
		touchLastY = touch.clientY;
		touchLastTime = performance.now();
		touchVelocity = 0;
	};

	const moveTouchScroll = (event: TouchEvent) => {
		if (!scroller || touchScrollId === undefined || draggingMealId || reflowingLayout) return;
		const touch = touchById(event.touches, touchScrollId);
		if (!touch) return;
		const totalX = touch.clientX - touchStartX;
		const totalY = touch.clientY - touchStartY;

		if (!touchScrollAxis) {
			if (Math.hypot(totalX, totalY) < touchPanThresholdPx) return;
			touchScrollAxis =
				Math.abs(totalY) >= Math.abs(totalX) * touchVerticalAxisBias ? 'vertical' : 'horizontal';
		}

		if (touchScrollAxis !== 'vertical') return;

		event.preventDefault();
		clearPendingSnap();
		wheelTargetWeek = undefined;
		if (wheelTargetClearTimeout) clearTimeout(wheelTargetClearTimeout);
		wheelTargetClearTimeout = undefined;
		const now = performance.now();
		const delta = touchLastY - touch.clientY;
		const elapsed = Math.max(1, now - touchLastTime);
		touchVelocity = touchVelocity * 0.62 + (delta / elapsed) * 0.38;
		touchTotalY = totalY;
		wheelInputActiveUntil = now + touchSnapIdleMs;
		scroller.scrollTop = touchStartScrollTop - totalY;
		touchLastY = touch.clientY;
		touchLastTime = now;
	};

	const stopTouchScroll = (event: TouchEvent) => {
		if (touchScrollId === undefined) return;
		const touchEnded = Boolean(touchById(event.changedTouches, touchScrollId));
		if (!touchEnded) return;
		const wasVertical = touchScrollAxis === 'vertical';
		const releaseVelocity = touchVelocity;
		const releaseDistance = touchTotalY;
		touchScrollId = undefined;
		touchScrollAxis = undefined;
		touchVelocity = 0;
		touchTotalY = 0;
		if (!wasVertical || !scroller) return;

		if (Math.abs(releaseVelocity) >= touchVelocityThreshold) {
			startInertiaScroll(releaseVelocity, touchInertiaSnapVelocityThreshold);
			return;
		}

		if (Math.abs(releaseDistance) >= snapTouchNearestDistance()) {
			snapAfterTouch();
			return;
		}

		if (Math.abs(releaseDistance) >= snapTouchDistance()) {
			snapToTouchAdjacentWeek(releaseDistance < 0 ? 1 : -1);
			return;
		}

		snapAfterTouch();
	};

	const handleWheel = (event: WheelEvent) => {
		if (!scroller) return;
		const delta = event.deltaY;
		if (!delta) return;

		const wheel = wheelGesture.classify(event);
		if (wheel.kind === 'continuous') {
			if (draggingScroller || reflowingLayout) return;
			clearPendingSnap();
			wheelTargetWeek = undefined;
			if (wheelTargetClearTimeout) clearTimeout(wheelTargetClearTimeout);
			wheelTargetClearTimeout = undefined;
			const now = performance.now();
			const snapDelay = wheel.settleSoon ? trackpadTailSnapIdleMs : trackpadInputActiveMs;
			wheelInputActiveUntil = now + snapDelay;
			directionalWheelSnapDelay = snapDelay;
			directionalWheelSnapUntil = now + snapDelay;
			cancelProgrammaticScroll();
			suppressAnchorUpdate = false;
			scheduleSnapToNearestWeek(snapDelay, Math.sign(wheel.dominantDelta));
			return;
		}

		if (wheel.kind === 'pending') return;

		event.preventDefault();
		event.stopPropagation();
		if (draggingScroller || reflowingLayout) return;
		clearPendingSnap();

		directionalWheelSnapUntil = 0;
		directionalWheelSnapDelay = trackpadInputActiveMs;
		wheelInputActiveUntil = performance.now() + discreteWheelActiveMs;
		void scrollByWheelStep(delta > 0 ? 1 : -1);
	};

	const startDragScroll = (event: PointerEvent) => {
		if (!scroller || event.pointerType === 'touch' || event.button !== 0) return;
		if (
			event.target instanceof Element &&
			event.target.closest(
				'button, a, input, textarea, select, [contenteditable=""], [contenteditable="true"], [data-meal-card-id]'
			)
		)
			return;
		pendingDragScrollPointerId = event.pointerId;
		dragStartY = event.clientY;
		dragStartScrollTop = scroller.scrollTop;
		dragLastY = event.clientY;
		dragLastTime = performance.now();
		dragVelocity = 0;
	};

	const dragScroll = (event: PointerEvent) => {
		if (!scroller || pendingDragScrollPointerId !== event.pointerId) return;
		if (!draggingScroller) {
			if (Math.abs(event.clientY - dragStartY) < touchPanThresholdPx) return;
			clearPendingSnap();
			clearTouchInput();
			cancelProgrammaticScroll();
			suppressAnchorUpdate = false;
			draggingScroller = true;
			scroller.setPointerCapture(event.pointerId);
		}
		const now = performance.now();
		const delta = dragLastY - event.clientY;
		const elapsed = Math.max(1, now - dragLastTime);
		dragVelocity = dragVelocity * 0.62 + (delta / elapsed) * 0.38;
		wheelInputActiveUntil = now + dragSnapIdleMs;
		scroller.scrollTop = dragStartScrollTop - (event.clientY - dragStartY);
		dragLastY = event.clientY;
		dragLastTime = now;
		event.preventDefault();
	};

	const stopDragScroll = (event: PointerEvent) => {
		if (!scroller || pendingDragScrollPointerId !== event.pointerId) return;
		pendingDragScrollPointerId = null;
		if (!draggingScroller) return;
		const releaseVelocity = dragVelocity;
		draggingScroller = false;
		dragVelocity = 0;
		if (scroller.hasPointerCapture(event.pointerId))
			scroller.releasePointerCapture(event.pointerId);
		if (Math.abs(releaseVelocity) >= dragVelocityThreshold) {
			startInertiaScroll(
				releaseVelocity,
				dragInertiaSnapVelocityThreshold,
				dragInertiaDecay,
				dragSnapIdleMs
			);
			return;
		}
		snapAfterTouch();
	};

	onMount(() => {
		ensureDateLoaded(anchorDate);
		lastAnnouncedKey = dateKey(anchorDate);
		void scrollToWeek(anchorDate);
		scroller?.addEventListener('wheel', handleWheel, { passive: false });
		scroller?.addEventListener('touchstart', startTouchScroll, { passive: true });
		scroller?.addEventListener('touchmove', moveTouchScroll, { passive: false });
		scroller?.addEventListener('touchend', stopTouchScroll);
		scroller?.addEventListener('touchcancel', stopTouchScroll);
		return () => {
			scroller?.removeEventListener('wheel', handleWheel);
			scroller?.removeEventListener('touchstart', startTouchScroll);
			scroller?.removeEventListener('touchmove', moveTouchScroll);
			scroller?.removeEventListener('touchend', stopTouchScroll);
			scroller?.removeEventListener('touchcancel', stopTouchScroll);
			if (scrollFrame !== undefined) cancelAnimationFrame(scrollFrame);
			cancelProgrammaticScroll();
			if (snapTimeout) clearTimeout(snapTimeout);
			if (wheelTargetClearTimeout) clearTimeout(wheelTargetClearTimeout);
			if (reflowTimeout) clearTimeout(reflowTimeout);
			wheelGesture.reset();
			fastScrollGate.destroy();
		};
	});

	$effect(() => {
		const nextContentHeight = contentHeight;
		if (nextContentHeight === lastContentHeight || weeks.length === 0) return;
		lastContentHeight = nextContentHeight;

		reflowingLayout = true;
		clearPendingSnap();
		if (reflowTimeout) clearTimeout(reflowTimeout);

		const stableDate = lastAnnouncedKey ? dateFromKey(lastAnnouncedKey) : anchorDate;
		void scrollToWeek(stableDate);
		reflowTimeout = setTimeout(() => {
			reflowingLayout = false;
			void scrollToWeek(stableDate);
		}, 180);
	});

	$effect(() => {
		if (!weeks.length) return;
		onloadedrangechange?.({
			start: dateKey(weeks[0]),
			end: dateKey(addDays(weeks.at(-1)!, 6))
		});
	});

	$effect(() => {
		const nextAnchorTime = anchorDate.getTime();
		if (nextAnchorTime === lastAnchorTime && weeks.length > 0) return;
		lastAnchorTime = nextAnchorTime;
		ensureDateLoaded(anchorDate);
		lastAnnouncedKey = dateKey(anchorDate);
		void scrollToWeek(anchorDate, 'animated');
	});
</script>

<div class="@container/month flex h-full min-w-0 flex-col overflow-hidden px-1 md:px-3">
	<div class="grid grid-cols-[repeat(7,minmax(0,1fr))]">
		{#each weekdayNames(weekStartsOn) as day (day)}
			<div
				class="min-w-0 py-2 text-center text-[min(0.8125rem,5vw)] font-semibold text-muted-foreground @min-[49rem]/month:pl-3.5 @min-[49rem]/month:text-left"
			>
				{day}
			</div>
		{/each}
	</div>
	<div class="relative min-h-0 flex-1">
		<div
			bind:this={scroller}
			bind:clientHeight={contentHeight}
			data-drag-secondary-scroll
			role="region"
			aria-label={m.app_monthly_schedule()}
			onscroll={handleScroll}
			onfocusin={followFocus}
			onpointerdown={startDragScroll}
			onpointermove={dragScroll}
			onpointerup={stopDragScroll}
			onpointercancel={stopDragScroll}
			class="h-full min-h-0 touch-pan-x [scrollbar-width:none] overflow-x-hidden overflow-y-auto [overflow-anchor:none] [&::-webkit-scrollbar]:hidden"
			class:select-none={draggingScroller}
		>
			<div class="grid grid-cols-1" style="grid-auto-rows: {weekRowHeight}px;">
				{#each weeks as week (dateKey(week))}
					<div
						data-week-start={dateKey(week)}
						class="grid min-h-0 grid-cols-[repeat(7,minmax(0,1fr))] gap-px border-t border-border py-1"
					>
						{#each daysToDraw(week) as day (dateKey(day))}
							<MonthDayCell
								{day}
								{anchorDate}
								meals={byDate.get(dateKey(day)) ?? noMeals}
								{draggingMealId}
								{draggedMeal}
								{dropTarget}
								{onaddmeal}
								{onpick}
								{onselect}
								{oncheckin}
								{onselectdate}
							/>
						{/each}
					</div>
				{/each}
			</div>
		</div>
		{#if fastScrollOverlayVisible}
			<div
				class="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-background/70"
			>
				<div
					class="rounded-full bg-[var(--brand-salmon)] px-6 py-3 text-lg font-bold text-white [font-family:var(--font-display)]"
				>
					{fastScrollOverlayLabel}
				</div>
			</div>
		{/if}
	</div>
</div>
