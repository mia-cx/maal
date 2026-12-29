<script lang="ts">
	import CheckIcon from '@lucide/svelte/icons/check';
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis';

	import { keepsHeight } from '$lib/components/keeps-height.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import type { GroceryRow } from '$lib/domain/groceries/list.js';
	import type { GroceryAction } from '$lib/groceries/actions.svelte.js';
	import {
		amountsText,
		asHeading,
		daysText,
		foodName,
		rowAmount,
		type GroceryWords
	} from '$lib/groceries/wording.js';
	import * as m from '$lib/paraglide/messages.js';

	/** One food. It keeps its place and its height whatever someone does with it. */
	let {
		row,
		words,
		today,
		readOnly,
		hasMenu,
		isListed = false,
		onact,
		onmenu
	}: {
		row: GroceryRow;
		words: GroceryWords;
		today: string;
		readOnly: boolean;
		hasMenu: boolean;
		/** In another part of the page, a food that is on the list by now. */
		isListed?: boolean;
		onact: (action: GroceryAction) => void;
		onmenu: (button: HTMLElement) => void;
	} = $props();

	const name = $derived(asHeading(foodName(row, words)));
	const amount = $derived(rowAmount(row, words));
	const isTickable = $derived(!isListed && (row.status === 'list' || row.status === 'bought'));
	const isDone = $derived(row.status === 'bought');
	const details = $derived(
		[
			row.runsLow && row.status === 'list'
				? row.pantry?.status === 'out'
					? m.pantry_out()
					: m.pantry_low()
				: '',
			row.atHome.length > 0
				? m.grocery_amount_at_home({ amount: amountsText(row.atHome, row.foodId, words) })
				: '',
			row.isSpare ? m.grocery_without_meal() : '',
			row.meals.map(({ title }) => title).join(', ')
		]
			.filter(Boolean)
			.join(' · ')
	);
	const question = $derived.by(() => {
		if (row.status !== 'question') return '';
		const parts = { amount, food: foodName(row, words) };
		// "900 g of rice", but "4 onions".
		const counts = row.amounts.every(({ unitId }) => unitId === 'each');
		const asked = counts ? m.grocery_question_count(parts) : m.grocery_question(parts);
		const days = daysText(
			row.meals.map(({ date }) => date),
			today
		);
		return `${asked} ${m.grocery_question_days({ days })}`;
	});
</script>

{#snippet text()}
	<span class="min-w-0 flex-1 py-1">
		<span
			class={[
				'block text-base leading-snug font-medium break-words',
				isDone && 'text-muted-foreground line-through',
				(row.status === 'home' || row.status === 'removed') && 'text-muted-foreground'
			]}>{name}</span
		>
		{#if details}
			<span class="block text-sm leading-snug break-words text-muted-foreground">{details}</span>
		{/if}
	</span>
	{#if amount}
		<span
			class={[
				'max-w-[45%] shrink-0 text-right text-base leading-snug tabular-nums',
				row.status === 'list' ? 'font-medium' : 'text-muted-foreground'
			]}>{amount}</span
		>
	{/if}
{/snippet}

<li class="flex min-h-14 items-center gap-1" {@attach keepsHeight} data-status={row.status}>
	{#if row.status === 'question' && !isListed}
		<div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-2 py-3">
			<p class="min-w-0 flex-[1_1_16rem] text-base leading-snug font-medium text-pretty">
				{question}
			</p>
			{#if !readOnly}
				<div class="flex flex-wrap gap-2">
					<Button variant="secondary" size="sm" onclick={() => onact('home')}
						>{m.grocery_yes()}</Button
					>
					<Button variant="secondary" size="sm" onclick={() => onact('list')}
						>{m.grocery_add_to_list()}</Button
					>
				</div>
			{/if}
		</div>
	{:else if isTickable && !row.isSpare}
		<label class="flex min-h-14 min-w-0 flex-1 cursor-pointer items-center gap-4">
			<span class="relative grid size-6 shrink-0 place-items-center">
				<input
					type="checkbox"
					checked={isDone}
					disabled={readOnly}
					class="peer size-6 cursor-pointer rounded-[0.5rem] border-2 border-muted-foreground/60 bg-transparent bg-none text-foreground checked:border-foreground checked:bg-foreground hover:border-foreground checked:hover:bg-foreground focus:ring-0 focus:ring-offset-0 checked:focus:bg-foreground disabled:opacity-50"
					onchange={() => onact(isDone ? 'unbuy' : 'buy')}
				/>
				<CheckIcon
					strokeWidth={3}
					class="pointer-events-none absolute size-4 text-background opacity-0 peer-checked:opacity-100"
				/>
			</span>
			{@render text()}
		</label>
	{:else}
		<div class="flex min-h-14 min-w-0 flex-1 items-center gap-4">
			{@render text()}
		</div>
		{#if row.status === 'home' || row.status === 'removed' || isListed}
			<!-- As wide as its longest words, so nothing moves when they change. -->
			<span class="grid shrink-0 justify-items-end *:[grid-area:1/1]">
				<Button
					variant="ghost"
					size="sm"
					class={[(isListed || readOnly) && 'invisible']}
					onclick={() => onact('list')}>{m.grocery_add_to_list()}</Button
				>
				{#if isListed}
					<span class="self-center px-2 text-sm text-muted-foreground">{m.grocery_on_list()}</span>
				{/if}
			</span>
		{/if}
	{/if}
	{#if !readOnly && row.status !== 'question' && !(row.status === 'home' || row.status === 'removed' || isListed)}
		<!-- Its place stays when there is nothing in the menu, so the amounts line up. -->
		<Button
			variant="ghost"
			size="icon"
			class={['shrink-0 text-muted-foreground', !hasMenu && 'invisible']}
			aria-label={m.grocery_options({ name })}
			aria-haspopup="menu"
			onclick={(event: MouseEvent) => onmenu(event.currentTarget as HTMLElement)}
		>
			<EllipsisIcon />
		</Button>
	{/if}
</li>
