<script lang="ts">
	import { tick } from 'svelte';
	import * as Dialog from '$lib/components/ui/dialog';
	import MealPool from '$lib/components/dashboard/meal-pool.svelte';
	import MultiDayColumn from '$lib/components/dashboard/multi-day-column.svelte';
	import MealDragOverlay from '$lib/components/dashboard/meal-drag-overlay.svelte';
	import { dateKey } from '$lib/components/dashboard/schedule-date';
	import {
		dropTargetFromPointer,
		moveMealToDropTarget
	} from '$lib/components/dashboard/schedule-dnd';
	import { sortMealPool, sortScheduledMeals } from '$lib/components/dashboard/schedule-ordering';
	import type { Meal, MealDropTarget } from '$lib/components/dashboard/schedule-types';

	const days = [new Date(2026, 5, 15), new Date(2026, 5, 16)];
	let meals = $state<Meal[]>([
		{ id: 'pizza', title: 'Margherita pizza', prepTimeMinutes: 10, cookTimeMinutes: 15 },
		{
			id: 'salad',
			title: 'Chickpea salad',
			date: dateKey(days[0]),
			prepTimeMinutes: 10,
			cookTimeMinutes: 5
		}
	]);
	const pool = $derived(sortMealPool(meals.filter((meal) => !meal.date)));
	let picked = $state<Meal | null>(null);
	let choosing = $state(false);
	let dragging = $state<Meal | null>(null);
	let pointer = 0;
	let x = $state(0);
	let y = $state(0);
	let target = $state<MealDropTarget | null>(null);
	let board: HTMLDivElement;
	let interacted = $state(false);

	function move(event: PointerEvent) {
		if (!dragging || event.pointerId !== pointer) return;
		x = event.clientX;
		y = event.clientY;
		target = dropTargetFromPointer(event, dragging, meals);
	}
	function pick(meal: Meal, event: PointerEvent) {
		if (dragging) return;
		interacted = true;
		dragging = meal;
		pointer = event.pointerId;
		move(event);
	}
	function cancel() {
		dragging = null;
		target = null;
	}
	function release(event: PointerEvent) {
		if (pointer !== event.pointerId || !dragging) return;
		if (target) meals = moveMealToDropTarget(meals, dragging, target);
		cancel();
	}
	function choose(meal: Meal) {
		interacted = true;
		picked = meal;
		choosing = true;
	}
	async function place(destination: MealDropTarget) {
		if (!picked) return;
		const id = picked.id;
		meals = moveMealToDropTarget(meals, picked, destination);
		choosing = false;
		await tick();
		board
			.querySelector<HTMLButtonElement>(`[data-meal-card-id="${id}"] button`)
			?.focus({ preventScroll: true });
	}
</script>

<svelte:window
	onpointermove={move}
	onpointerup={release}
	onpointercancel={cancel}
	onkeydown={(e) => {
		if (e.key === 'Escape') cancel();
	}}
/>

<div bind:this={board} class="board" class:interacted aria-label="Example meal plan" role="group">
	<MealPool
		meals={pool}
		showImages
		onpick={pick}
		onselect={choose}
		draggedMeal={dragging}
		draggingMealId={dragging?.id}
		dropTarget={target}
	/>
	<div class="dates">
		{#each days as day, index (dateKey(day))}
			<MultiDayColumn
				{day}
				{index}
				meals={sortScheduledMeals(meals.filter((meal) => meal.date === dateKey(day)))}
				onpick={pick}
				onselect={choose}
				draggedMeal={dragging}
				draggingMealId={dragging?.id}
				dropTarget={target}
			/>
		{/each}
	</div>
</div>
<MealDragOverlay meal={dragging} {x} {y} />
<Dialog.Root bind:open={choosing}>
	<Dialog.Content>
		<Dialog.Title>Move {picked?.title}</Dialog.Title>
		<Dialog.Description>When would you like to cook it?</Dialog.Description>
		{#each days as day (dateKey(day))}
			<button
				disabled={picked?.date === dateKey(day)}
				onclick={() => place({ kind: 'date', date: dateKey(day), index: meals.length })}
				>{day.toLocaleDateString('en', { weekday: 'long', month: 'long', day: 'numeric' })}</button
			>
		{/each}
		<button disabled={!picked?.date} onclick={() => place({ kind: 'pool', index: pool.length })}
			>Meal pool</button
		>
	</Dialog.Content>
</Dialog.Root>

<style>
	.board {
		min-width: 0;
		container-type: inline-size;
	}
	.dates {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		border-block: 1px solid var(--border);
		min-height: 22rem;
	}
	button {
		background: var(--muted);
		font: 800 1rem var(--planner-font);
		padding: 0.75rem;
		border-radius: 1rem;
	}
	button:disabled {
		opacity: 0.5;
	}
	button:enabled:hover {
		background: var(--foreground);
		color: var(--background);
	}
	.board :global(.pool) {
		padding-inline: 0.5rem;
	}
	.board :global(.pool [data-meal-card-id]) {
		width: clamp(13rem, 56cqw, 17rem);
	}
	@supports (animation-timeline: view()) {
		@media (prefers-reduced-motion: no-preference) {
			.board:not(.interacted) :global([data-meal-card-id='pizza']) {
				animation: collect linear both;
				animation-timeline: view();
				animation-range: entry 0% entry 100%;
			}
		}
	}
	@keyframes collect {
		from {
			transform: translateX(42%) rotate(-5deg);
		}
		to {
			transform: none;
		}
	}
</style>
