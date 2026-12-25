<script lang="ts">
	import SnowflakeIcon from '@lucide/svelte/icons/snowflake';
	import MealPlate from '$lib/components/dashboard/meal-plate.svelte';
	import {
		cookMinutes,
		formatMinutes,
		startCookingTime
	} from '$lib/components/dashboard/meal-time';
	import type { Meal } from '$lib/components/dashboard/schedule-types';
	import * as Dialog from '$lib/components/ui/dialog';
	import { scaleIngredientText } from '$lib/recipes/ingredient-text';
	import {
		cookOf,
		count,
		isFrozen,
		leftoversOf,
		madeBy,
		plus,
		rules,
		waiting,
		weekday
	} from './batches';
	import Stepper from './stepper.svelte';

	/** One place for a dish: how much to cook, how much that day, and where the rest goes. Changes apply at once. */
	let {
		open = $bindable(false),
		meals,
		meal,
		today,
		canCheckIn,
		onmade,
		onday,
		onfill,
		onmove,
		oncheckin
	}: {
		open?: boolean;
		meals: Meal[];
		meal: Meal | null;
		today: string;
		canCheckIn: boolean;
		onmade: (made: number) => void;
		onday: (date: string, portions: number) => void;
		onfill: () => void;
		onmove: (date: string) => void;
		oncheckin: () => void;
	} = $props();

	const batchId = $derived(meal?.batch?.id);
	const cook = $derived((batchId && cookOf(meals, batchId)) || meal);
	const made = $derived(cook ? madeBy(cook) : 0);
	const isBatch = $derived(cook?.batch !== undefined);
	const left = $derived(batchId ? waiting(meals, batchId) : 0);
	const done = $derived(Boolean(cook?.latestCheckIn));
	const choices = $derived([1, 2, 3, 4].map((times) => times * rules.usualPortions));
	const dateLabel = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
	const short = (key: string) => dateLabel.format(new Date(`${key}T12:00`));

	const days = $derived.by(() => {
		if (!cook?.date || !batchId || !isBatch) return [];
		const cookedOn = cook.date;
		const portions = new Map(
			leftoversOf(meals, batchId).map((portion) => [portion.date!, portion])
		);
		const last = Math.max(
			rules.fillDays,
			...[...portions.keys()].map((date) =>
				Math.round((Date.parse(date) - Date.parse(cookedOn)) / 86_400_000)
			)
		);
		return Array.from({ length: last }, (_, index) => plus(cookedOn, index + 1))
			.filter((date) => date >= today || portions.has(date))
			.map((date) => ({
				date,
				portion: portions.get(date),
				frozen: isFrozen(cookedOn, date),
				others: meals
					.filter((other) => other.date === date && other.batch?.id !== batchId)
					.map(({ title }) => title)
			}));
	});
	const spare = $derived(
		days.reduce(
			(sum, { portion }) => sum + (portion?.latestCheckIn ? 0 : (portion?.servingsPlanned ?? 0)),
			left
		)
	);
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		class="max-h-[calc(100svh-1.5rem)] gap-0 overflow-y-auto rounded-3xl p-0 sm:max-w-[30rem]"
	>
		{#if meal && cook}
			<div class="flex items-center gap-4 p-5 pb-3">
				<MealPlate
					title={cook.title}
					image={cook.image}
					cookMinutes={done ? 0 : cookMinutes(cook)}
					vessel={isBatch ? 'pot' : 'plate'}
					class="mx-1 w-24 shrink-0"
				/>
				<Dialog.Header class="min-w-0 text-left">
					<Dialog.Title class="text-2xl leading-tight">{cook.title}</Dialog.Title>
					<Dialog.Description class="text-sm">
						{#if cook.date}
							{weekday(cook.date)}{done
								? ', cooked'
								: cook.time
									? `, start at ${startCookingTime(cook)}`
									: ''}{done ? '' : `, ${formatMinutes(cookMinutes(cook))}`}
						{:else}
							No day yet, {formatMinutes(cookMinutes(cook))}
						{/if}
					</Dialog.Description>
				</Dialog.Header>
			</div>

			<div class="grid gap-5 px-5 pb-5">
				<section class="grid gap-2">
					<div class="flex items-center justify-between gap-3">
						<h3 class="text-base">{done ? 'It made' : 'Cook'}</h3>
						<Stepper value={made} min={1} label="portions to cook" onchange={onmade} />
					</div>
					{#if !done}
						<div class="grid grid-cols-4 gap-1.5" role="group" aria-label="Portions to cook">
							{#each choices as choice (choice)}
								<button
									type="button"
									aria-label={count(choice)}
									aria-pressed={made === choice}
									class={[
										'h-12 rounded-2xl text-lg font-bold tabular-nums [font-family:var(--font-display)]',
										made === choice ? 'bg-foreground text-background' : 'bg-muted hover:bg-accent'
									]}
									onclick={() => onmade(choice)}>{choice}</button
								>
							{/each}
						</div>
					{/if}
				</section>

				{#if isBatch && cook.date}
					<section>
						<div class="flex min-h-11 items-center justify-between gap-3">
							<h3 class="text-base">Where they go</h3>
							{#if left > 0}
								<button
									type="button"
									class="h-10 rounded-full bg-[var(--brand-salmon)] px-4 text-sm font-semibold text-white hover:opacity-90"
									onclick={onfill}>Fill free days</button
								>
							{/if}
						</div>
						<ul class="mt-1 divide-y divide-border">
							<li class="row" data-current={meal.id === cook.id || undefined}>
								<span class="day"><strong>{weekday(cook.date)}</strong> {short(cook.date)}</span>
								<span class="what">{cook.servingsPlanned ? 'Eat that day' : 'Cook only'}</span>
								{#if done}
									<span class="fixed-count">{cook.servingsPlanned}</span>
								{:else}
									<Stepper
										value={cook.servingsPlanned ?? 0}
										label="portions on {weekday(cook.date)}"
										onchange={(value) => onday(cook.date!, value)}
									/>
								{/if}
							</li>
							{#each days as { date, portion, frozen, others } (date)}
								<li class="row" data-current={portion?.id === meal.id || undefined}>
									<span class="day"><strong>{weekday(date)}</strong> {short(date)}</span>
									<span class="what">
										{#if portion && frozen}
											<SnowflakeIcon class="size-3.5 shrink-0" /> Freezer
										{:else if portion}
											Fridge
										{:else}
											{others.join(', ')}
										{/if}
									</span>
									{#if portion?.latestCheckIn || date < today}
										<span class="fixed-count">{portion?.servingsPlanned ?? 0}</span>
									{:else}
										<Stepper
											value={portion?.servingsPlanned ?? 0}
											max={spare}
											label="portions on {weekday(date)}"
											onchange={(value) => onday(date, value)}
										/>
									{/if}
								</li>
							{/each}
							<li class="row">
								<span class="day"><strong>No day yet</strong></span>
								<span class="what"></span>
								<span class="fixed-count">{left}</span>
							</li>
						</ul>
					</section>
				{/if}

				{#if !done}
					<label
						class="flex items-center justify-between gap-3 text-base font-bold [font-family:var(--font-display)]"
					>
						Cooking day
						<input
							type="date"
							min={today}
							value={cook.date ?? ''}
							class="h-11 rounded-xl border-border bg-transparent px-3 font-sans text-base font-normal"
							onchange={(event) => event.currentTarget.value && onmove(event.currentTarget.value)}
						/>
					</label>
				{/if}

				{#if cook.ingredients?.length}
					<details>
						<summary class="cursor-pointer py-2 text-sm font-semibold">
							Ingredients for {made}
						</summary>
						<ul class="mt-1 grid gap-1 text-sm">
							{#each cook.ingredients as ingredient (ingredient)}
								<li>{scaleIngredientText(ingredient, cook.baseServings ?? 2, made)}</li>
							{/each}
						</ul>
					</details>
				{/if}

				<div class="flex justify-end gap-2">
					{#if canCheckIn}
						<button
							type="button"
							class="h-11 rounded-full px-5 text-sm font-semibold hover:bg-muted"
							onclick={oncheckin}>{meal.latestCheckIn ? 'Edit check-in' : 'Check in'}</button
						>
					{/if}
					<button
						type="button"
						class="h-11 rounded-full bg-foreground px-6 text-sm font-semibold text-background"
						onclick={() => (open = false)}>Done</button
					>
				</div>
			</div>
		{/if}
	</Dialog.Content>
</Dialog.Root>

<style>
	.row {
		display: grid;
		min-height: 3.5rem;
		grid-template-columns: 6.5rem minmax(0, 1fr) auto;
		align-items: center;
		gap: 0.5rem;
		font-size: 0.875rem;
	}
	.row[data-current] {
		margin-inline: -0.75rem;
		border-radius: 1rem;
		background: var(--lane);
		padding-inline: 0.75rem;
	}
	.day {
		color: var(--muted-foreground);
	}
	.day strong {
		display: block;
		color: var(--foreground);
		font-weight: 600;
	}
	.what {
		display: flex;
		align-items: center;
		gap: 0.3rem;
		color: var(--muted-foreground);
		line-height: 1.2;
	}
	.fixed-count {
		width: 7.75rem;
		text-align: center;
		font: 700 1.25rem var(--font-display);
	}
</style>
