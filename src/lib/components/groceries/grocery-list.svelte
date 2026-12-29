<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import CheckIcon from '@lucide/svelte/icons/check';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import ShareIcon from '@lucide/svelte/icons/share-2';

	import type { GroceryRange } from '$lib/client/groceries/queries.js';
	import { afterPaint } from '$lib/after-paint.js';
	import EmptyPlace from '$lib/components/empty-place.svelte';
	import NoticeStrip from '$lib/components/notice-strip.svelte';
	import PageHeader from '$lib/components/page-header.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import type { GroceryRow } from '$lib/domain/groceries/list.js';
	import type { GroceryAction } from '$lib/groceries/actions.svelte.js';
	import { unitOptions } from '$lib/groceries/amounts.js';
	import { keepPlaces, noPlaces, type GroceryPlace } from '$lib/groceries/places.js';
	import { shareText } from '$lib/groceries/share.js';
	import { foodName, listAsText, type GroceryWords } from '$lib/groceries/wording.js';
	import * as m from '$lib/paraglide/messages.js';

	import AmountPopover from './amount-popover.svelte';
	import DaysField from './days-field.svelte';
	import GroceryRowItem from './grocery-row.svelte';

	/**
	 * What to buy for the chosen days. Make a new one for other days: this one keeps every row where it
	 * is for as long as it is on screen.
	 */
	let {
		rows,
		words,
		range,
		today,
		weekStartsOn,
		readOnly = false,
		error = null,
		onrangechange,
		onact,
		onadd,
		onleftover
	}: {
		/** Null until they are read. */
		rows: readonly GroceryRow[] | null;
		words: GroceryWords | null;
		range: GroceryRange;
		today: string;
		weekStartsOn: number;
		readOnly?: boolean;
		error?: string | null;
		onrangechange: (range: GroceryRange) => void;
		onact: (row: GroceryRow, action: GroceryAction) => void;
		onadd: (text: string) => Promise<void>;
		onleftover: (row: GroceryRow, amount: { quantity: number; unitId: string }) => void;
	} = $props();

	let typed = $state('');
	let list = $state<HTMLElement>();
	let copied = $state(false);
	/** The row whose menu or amount is open, and its button. */
	let opened = $state.raw<{ row: GroceryRow; button: HTMLElement } | null>(null);
	let shows = $state<'menu' | 'amount' | null>(null);

	const byKey = $derived(new Map(rows?.map((row) => [row.key, row])));
	const sorted = $derived.by(() => {
		if (!rows || !words) return [];
		const named = words;
		const compare = new Intl.Collator(named.preferences.locale).compare;
		return rows
			.map((row) => ({ row, name: foodName(row, named) }))
			.toSorted((left, right) => compare(left.name, right.name))
			.map(({ row }) => row);
	});
	let kept = noPlaces;
	const places = $derived.by(() => {
		// Follows the rows alone: it builds on what it said before.
		kept = keepPlaces(kept, sorted);
		return kept;
	});
	const rowsIn = (place: GroceryPlace): GroceryRow[] =>
		places[place].flatMap((key) => byKey.get(key) ?? []);
	const listed = $derived(rowsIn('list'));
	const others = $derived(
		(
			[
				['bought', m.grocery_bought()],
				['home', m.grocery_at_home()],
				['removed', m.grocery_removed()]
			] as const
		).flatMap(([place, title]) => {
			const inPlace = rowsIn(place);
			return inPlace.length > 0 ? [{ place, title, rows: inPlace }] : [];
		})
	);
	/** Drawing hundreds of rows at once stops a small computer, so they come a screen or two at a time. */
	const DRAWN_AT_ONCE = 30;
	let limit = $state(DRAWN_AT_ONCE);
	const isDrawn = $derived(rows !== null && limit >= listed.length);
	$effect(() => {
		if (rows === null || limit >= listed.length) return;
		return afterPaint(() => (limit += DRAWN_AT_ONCE));
	});
	const isEmpty = $derived(rows !== null && words !== null && byKey.size === 0);
	const shared = $derived(words && rows ? listAsText(listed, words) : '');

	const canKeepLeftOver = (row: GroceryRow) => row.status === 'bought' && row.foodId !== null;
	const hasMenu = (row: GroceryRow) => row.status === 'list' || row.isSpare || canKeepLeftOver(row);

	const add = async (event: SubmitEvent) => {
		event.preventDefault();
		const text = typed.trim();
		if (!text) return;
		typed = '';
		const before = listed.length;
		await onadd(text);
		// The list reads the new item a moment later.
		showLast = before;
	};
	let showLast = $state<number | null>(null);
	$effect(() => {
		if (showLast === null || listed.length <= showLast) return;
		showLast = null;
		void tick().then(() => list?.lastElementChild?.scrollIntoView({ block: 'nearest' }));
	});

	const share = async () => {
		if ((await shareText(shared)) !== 'copied') return;
		copied = true;
		setTimeout(() => (copied = false), 2_000);
	};
	const openMenu = (row: GroceryRow, button: HTMLElement) => {
		opened = { row, button };
		shows = 'menu';
	};
	const act = (action: GroceryAction) => {
		const row = untrack(() => opened?.row);
		if (row) onact(row, action);
	};
</script>

{#snippet item(row: GroceryRow, place: GroceryPlace, named: GroceryWords)}
	<GroceryRowItem
		{row}
		words={named}
		{today}
		{readOnly}
		hasMenu={hasMenu(row)}
		isListed={place !== 'list' && places.list.includes(row.key)}
		onact={(action) => onact(row, action)}
		onmenu={(button) => openMenu(row, button)}
	/>
{/snippet}

<section class="flex h-full min-w-0 flex-col bg-background text-foreground">
	<PageHeader title={m.app_grocery_rollup()}>
		<DaysField
			{range}
			{today}
			{weekStartsOn}
			onchange={onrangechange}
			class="order-last mx-1 w-full flex-1 @min-[36rem]/dashboard-main:order-none @min-[36rem]/dashboard-main:mx-0 @min-[36rem]/dashboard-main:w-auto @min-[36rem]/dashboard-main:flex-none @max-[36rem]/dashboard-main:basis-full @max-[36rem]/dashboard-main:max-w-[calc(100%-0.5rem)]"
		/>
		<Button
			variant="ghost"
			size="icon"
			aria-label={copied ? m.household_invite_copied() : m.grocery_share()}
			title={m.grocery_share()}
			disabled={!shared}
			onclick={() => void share()}
		>
			{#if copied}<CheckIcon />{:else}<ShareIcon />{/if}
		</Button>
		<span class="sr-only" role="status">{copied ? m.household_invite_copied() : ''}</span>
	</PageHeader>
	{#if error}<NoticeStrip role="alert"><p>{error}</p></NoticeStrip>{/if}

	<div
		class="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-4 pb-8 @min-[52rem]/dashboard-main:px-8"
	>
		{#if isEmpty}
			<EmptyPlace title={m.grocery_empty()} class="min-h-full content-center">
				<Button variant="secondary" href={resolve('/plan')}>{m.plan_a_meal()}</Button>
			</EmptyPlace>
		{:else if words}
			<div
				class="grid items-start gap-x-16 gap-y-8 @min-[60rem]/dashboard-main:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]"
			>
				<ul bind:this={list} class="divide-y" aria-label={m.app_grocery_rollup()}>
					{#each listed.slice(0, limit) as row (row.key)}{@render item(row, 'list', words)}{/each}
				</ul>
				<!-- After the whole list, so nothing on screen moves down for a row above it. -->
				{#if isDrawn && others.length > 0}
					<div class="grid gap-8 pt-2 @min-[60rem]/dashboard-main:pt-0">
						{#each others as part (part.place)}
							<section>
								<h2 class="pb-1 text-lg">{part.title}</h2>
								<ul class="divide-y">
									{#each part.rows as row (row.key)}{@render item(row, part.place, words)}{/each}
								</ul>
							</section>
						{/each}
					</div>
				{/if}
			</div>
		{/if}
	</div>

	{#if !readOnly}
		<!-- At the bottom, in reach of a thumb. -->
		<form
			class="flex shrink-0 gap-2 px-4 pt-2 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] @min-[52rem]/dashboard-main:px-8"
			onsubmit={add}
		>
			<Input
				bind:value={typed}
				aria-label={m.grocery_add_item()}
				placeholder={m.grocery_add_item()}
				autocomplete="off"
				enterkeyhint="done"
				maxlength={200}
				class="flex-1 @min-[60rem]/dashboard-main:max-w-xl"
			/>
			<Button type="submit" size="icon" aria-label={m.grocery_add()} disabled={!typed.trim()}>
				<PlusIcon strokeWidth={3} />
			</Button>
		</form>
	{/if}
</section>

{#if opened && shows === 'menu'}
	{@const { row, button } = opened}
	<DropdownMenu.Root bind:open={() => true, (open) => !open && shows === 'menu' && (shows = null)}>
		<DropdownMenu.Content
			customAnchor={button}
			align="end"
			onCloseAutoFocus={(event) => {
				event.preventDefault();
				if (shows === null) button.focus();
			}}
		>
			{#if canKeepLeftOver(row)}
				<DropdownMenu.Item onSelect={() => (shows = 'amount')}
					>{m.grocery_some_left()}</DropdownMenu.Item
				>
			{/if}
			{#if row.status === 'list'}
				<DropdownMenu.Item onSelect={() => act('home')}>{m.grocery_have_it()}</DropdownMenu.Item>
			{/if}
			{#if row.isSpare}
				<DropdownMenu.Item onSelect={() => act('unbuy')}>{m.menu_remove()}</DropdownMenu.Item>
			{:else if row.status === 'list' && !row.runsLow}
				<DropdownMenu.Item onSelect={() => act('removed')}>{m.menu_remove()}</DropdownMenu.Item>
			{/if}
		</DropdownMenu.Content>
	</DropdownMenu.Root>
{:else if opened && shows === 'amount' && words}
	{@const { row, button } = opened}
	<AmountPopover
		anchor={button}
		title={m.grocery_how_much_left({ food: foodName(row, words) })}
		quantity={row.isSpare && row.amounts.length === 1 ? row.amounts[0]!.quantity : null}
		unitId={row.isSpare && row.amounts.length === 1 ? row.amounts[0]!.unitId : null}
		units={unitOptions(
			row.foodId ?? '',
			row.isSpare ? (row.amounts[0]?.unitId ?? null) : null,
			words.preferences
		)}
		locale={words.preferences.locale}
		onsave={(amount) => onleftover(row, amount)}
		onclose={() => (shows = null)}
	/>
{/if}
