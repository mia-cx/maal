<script lang="ts">
	import { keepLeftOver, newItem, saveGroceries } from '$lib/client/groceries/commands.js';
	import { linkTypedItem } from '$lib/client/groceries/link-item.js';
	import type { GroceryRange } from '$lib/client/groceries/queries.js';
	import GroceryList from '$lib/components/groceries/grocery-list.svelte';
	import OpeningPlace from '$lib/components/opening-place.svelte';
	import PageHeader from '$lib/components/page-header.svelte';
	import StartPlace from '$lib/components/start-place.svelte';
	import { groceryRows, type GroceryRow } from '$lib/domain/groceries/list.js';
	import { GroceryActions } from '$lib/groceries/actions.svelte.js';
	import { Kitchen } from '$lib/groceries/kitchen.svelte.js';
	import { currentRange, readChosenRange, saveChosenRange } from '$lib/groceries/range.js';
	import * as m from '$lib/paraglide/messages.js';
	import { errorText } from '$lib/readable-error.js';

	/** What this person chose before, for the household that is open. Null until it is read. */
	let chosen = $state.raw<{ readonly scope: string; readonly range: unknown } | null>(null);
	let saveError = $state<string | null>(null);

	const range = $derived.by((): GroceryRange | null => {
		const { view, today } = kitchen;
		if (!view || chosen?.scope !== scopeOf(view)) return null;
		return currentRange(chosen.range, today, view.weekStartsOn);
	});
	// The same days again, such as after a new minute, change nothing.
	const start = $derived(range?.start);
	const end = $derived(range?.end);
	const days = $derived(start && end ? { start, end } : null);

	const kitchen: Kitchen = new Kitchen(
		() => days,
		() => actions.settle()
	);
	const scopeOf = ({ profileId, householdId }: { profileId: string; householdId: string }) =>
		`${profileId}:${householdId}`;

	const failed = (cause: unknown) => (saveError = errorText(cause, m.notice_change_not_saved()));
	const read = $derived(kitchen.facts && groceryRows(kitchen.facts));
	const scope = $derived(kitchen.view && scopeOf(kitchen.view));
	/** Taps are about one household and its chosen days, so others start without them. */
	const actions = $derived.by(() => {
		void [scope, days];
		return new GroceryActions(kitchen.open, () => read, failed);
	});
	const rows = $derived(read && actions.withTaps(read));

	$effect(() => {
		const { database, view } = kitchen;
		if (!database || !view) return;
		const scope = scopeOf(view);
		if (chosen?.scope === scope) return;
		readChosenRange(database, view.profileId, view.householdId).then(
			(range) => (chosen = { scope, range }),
			() => (chosen = { scope, range: null })
		);
	});

	const choose = (next: GroceryRange) => {
		const { database, view } = kitchen;
		if (!database || !view) return;
		chosen = { scope: scopeOf(view), range: next };
		saveChosenRange(database, view.profileId, view.householdId, next).catch(failed);
	};

	const act = (row: GroceryRow, action: Parameters<typeof actions.run>[1]) => {
		saveError = null;
		void actions.run(row, action);
	};

	const add = async (text: string) => {
		saveError = null;
		try {
			const { database, context } = await kitchen.open();
			const item = newItem({ label: text });
			await saveGroceries(database, context, [item]);
			const { userId, locale } = kitchen.view!;
			// Without it, the item keeps the words someone typed.
			void linkTypedItem(database, context, item.id, { workosUserId: userId, locale }).catch(
				() => undefined
			);
		} catch (cause) {
			failed(cause);
		}
	};

	const keep = async (row: GroceryRow, amount: { quantity: number; unitId: string }) => {
		if (row.foodId === null) return;
		saveError = null;
		try {
			const { database, context } = await kitchen.open();
			const withFood = { ...row, foodId: row.foodId };
			await saveGroceries(
				database,
				context,
				await keepLeftOver(database, context, withFood, amount)
			);
		} catch (cause) {
			failed(cause);
		}
	};
</script>

<svelte:head><title>{m.app_grocery_rollup_maal()}</title></svelte:head>

{#if kitchen.view}
	{#if days}
		{#key `${scopeOf(kitchen.view)}:${days.start}:${days.end}`}
			<GroceryList
				rows={kitchen.facts?.range === days ? rows : null}
				words={kitchen.words}
				range={days}
				today={kitchen.today}
				weekStartsOn={kitchen.view.weekStartsOn}
				readOnly={kitchen.view.readOnly}
				error={kitchen.error ?? saveError}
				onrangechange={choose}
				onact={act}
				onadd={add}
				onleftover={(row, amount) => void keep(row, amount)}
			/>
		{/key}
	{/if}
{:else if kitchen.error || !kitchen.database}
	<OpeningPlace error={kitchen.error} />
{:else if kitchen.wasRead}
	<section class="flex h-full flex-col">
		<PageHeader title={m.app_grocery_rollup()} />
		<div class="grid min-h-0 flex-1 place-items-center overflow-y-auto pb-20">
			<StartPlace database={kitchen.database} signInTitle={m.grocery_sign_in()} />
		</div>
	</section>
{/if}
