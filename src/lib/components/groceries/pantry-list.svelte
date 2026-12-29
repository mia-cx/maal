<script lang="ts">
	import { SvelteMap } from 'svelte/reactivity';
	import { DropdownMenu as MenuPrimitive } from 'bits-ui';
	import CheckIcon from '@lucide/svelte/icons/check';
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis';

	import type { RecipeOffer } from '$lib/client/groceries/recipes-with-food.js';
	import CatalogCombobox from '$lib/components/catalog-combobox.svelte';
	import EmptyPlace from '$lib/components/empty-place.svelte';
	import NoticeStrip from '$lib/components/notice-strip.svelte';
	import PageHeader from '$lib/components/page-header.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu/index.js';
	import type { PantryView } from '$lib/domain/groceries/list.js';
	import {
		pantryStatusValues,
		type PantryItem,
		type PantryPlace,
		type PantryStatus
	} from '$lib/domain/groceries/schema.js';
	import { unitOptions } from '$lib/groceries/amounts.js';
	import { asHeading, foodName, type GroceryWords } from '$lib/groceries/wording.js';
	import * as m from '$lib/paraglide/messages.js';
	import type { IngredientCatalog } from '$lib/stores/ingredient-catalog.js';
	import { formatMeasure } from '$lib/taxonomy/measures.js';

	import AmountPopover from './amount-popover.svelte';
	import RecipeOffers from './recipe-offers.svelte';

	export type PantryPatch = Partial<
		Pick<PantryItem, 'status' | 'place'> & {
			/** Null forgets the amount. */
			amount: { readonly quantity: number; readonly unitId: string } | null;
		}
	>;

	/** What is at home. A row says that a food is there; an amount only where someone wants one. */
	let {
		items,
		words,
		catalog,
		readOnly = false,
		error = null,
		onchange,
		onremove,
		onadd,
		onfindrecipes,
		onplan
	}: {
		/** Null until they are read. */
		items: readonly PantryView[] | null;
		words: GroceryWords | null;
		/** The foods someone can add. */
		catalog: IngredientCatalog;
		readOnly?: boolean;
		error?: string | null;
		onchange: (item: PantryItem, patch: PantryPatch) => void;
		/** Resolves to how to bring the food back, or null when it could not be removed. */
		onremove: (view: PantryView) => Promise<(() => Promise<void>) | null>;
		onadd: (foodId: string) => void;
		onfindrecipes: (item: PantryItem) => Promise<RecipeOffer[]>;
		onplan: (recipe: RecipeOffer) => Promise<boolean>;
	} = $props();

	/** What goes bad first stands first. */
	const places: readonly PantryPlace[] = ['fridge', 'freezer', 'pantry'];
	const placeNames: Record<PantryPlace, () => string> = {
		fridge: m.pantry_fridge,
		freezer: m.pantry_freezer,
		pantry: m.pantry_shelf
	};
	const statusNames: Record<PantryStatus, () => string> = {
		have: m.pantry_have,
		low: m.pantry_low,
		out: m.pantry_out
	};

	/** What stands in a row: what someone can do with a food they have, or the state of one they need. */
	const badges = { ...statusNames, have: m.pantry_mark_low };

	type Named = { readonly view: PantryView; readonly name: string };
	/** Foods that were just taken out. They keep their row, so they can come back in one tap. */
	const removed = new SvelteMap<string, { view: PantryView; undo: () => Promise<void> }>();
	const nameOf = ({ item }: PantryView, named: GroceryWords) =>
		foodName({ foodId: item.foodId, label: item.foodId, amounts: [] }, named);
	const groups = $derived.by(() => {
		if (!items || !words) return [];
		const named = words;
		const compare = new Intl.Collator(named.preferences.locale).compare;
		const here = items.map((view) => ({ view, isGone: false }));
		const gone = [...removed.values()]
			.filter(({ view }) => !items.some(({ item }) => item.id === view.item.id))
			.map(({ view }) => ({ view, isGone: true }));
		const all = [...here, ...gone]
			.map(({ view, isGone }) => ({ view, isGone, name: nameOf(view, named) }))
			.toSorted((left, right) => compare(left.name, right.name));
		return places.flatMap((place) => {
			const rows = all.filter(({ view }) => view.item.place === place);
			return rows.length > 0 ? [{ place, rows }] : [];
		});
	});

	/** The row whose menu, amount or recipes are open, and its button. */
	let opened = $state.raw<{ view: PantryView; name: string; button: HTMLElement } | null>(null);
	let shows = $state<'menu' | 'amount' | 'recipes' | null>(null);
	let recipes = $state.raw<RecipeOffer[] | null>(null);
	const open = (what: NonNullable<typeof shows>, { view, name }: Named, button: HTMLElement) => {
		opened = { view, name, button };
		shows = what;
		if (what !== 'recipes') return;
		recipes = null;
		void onfindrecipes(view.item).then((found) => {
			if (opened?.view === view) recipes = found;
		});
	};
	const close = () => (shows = null);

	const remove = async (view: PantryView) => {
		const undo = await onremove(view);
		if (undo) removed.set(view.item.id, { view, undo });
	};
	const bringBack = async (id: string) => {
		await removed.get(id)?.undo();
		removed.delete(id);
	};

	let added = $state('');
	const amountOf = ({ item, quantity }: PantryView, named: GroceryWords): string =>
		quantity === null
			? ''
			: formatMeasure(
					{ quantity: Number(quantity.toPrecision(3)), quantityMax: null, unitId: item.unitId },
					named.preferences
				);
</script>

{#snippet choice(value: string, label: string)}
	<MenuPrimitive.RadioItem
		{value}
		class="relative flex min-h-11 cursor-default items-center gap-3 rounded-control px-4 py-2 text-[0.9375rem] outline-hidden select-none data-highlighted:bg-field pointer-fine:min-h-10"
	>
		{#snippet children({ checked })}
			<span class="min-w-0 flex-1">{label}</span>
			<CheckIcon class={['size-4 shrink-0', !checked && 'invisible']} />
		{/snippet}
	</MenuPrimitive.RadioItem>
{/snippet}

<section class="flex h-full min-w-0 flex-col bg-background text-foreground">
	<PageHeader title={m.app_pantry()} />
	{#if error}<NoticeStrip role="alert"><p>{error}</p></NoticeStrip>{/if}

	<div
		class="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-4 pt-2 pb-8 @min-[52rem]/dashboard-main:px-8"
	>
		{#if items && words && groups.length === 0}
			<EmptyPlace title={m.pantry_empty()} class="min-h-full content-center" />
		{:else if words}
			<div
				class="grid items-start gap-x-16 gap-y-8 @min-[60rem]/dashboard-main:grid-cols-[repeat(2,minmax(0,1fr))] @min-[84rem]/dashboard-main:grid-cols-[repeat(3,minmax(0,1fr))]"
			>
				{#each groups as group (group.place)}
					<section>
						<h2 class="pb-1 text-lg">{placeNames[group.place]()}</h2>
						<ul class="divide-y">
							{#each group.rows as row (row.view.item.id)}
								{@const { view, name, isGone: isRemoved } = row}
								{@const { item } = view}
								{@const amount = amountOf(view, words)}
								<li class="flex min-h-14 items-center gap-1">
									<div
										class={[
											'min-w-0 flex-1 py-2',
											isRemoved && 'text-muted-foreground line-through'
										]}
									>
										<span class="block text-base leading-snug font-medium break-words"
											>{asHeading(name)}</span
										>
										{#if amount}
											<span class="flex flex-wrap items-center gap-x-3 text-sm leading-snug">
												<span class="text-muted-foreground tabular-nums"
													>{m.pantry_amount_left({ amount })}</span
												>
												{#if !isRemoved}
													<button
														type="button"
														class="touch-target font-semibold underline underline-offset-4 hover:decoration-2"
														aria-label={m.pantry_recipes_with({ food: name })}
														onclick={(event) => open('recipes', row, event.currentTarget)}
														>{m.pantry_recipes()}</button
													>
												{/if}
											</span>
										{/if}
									</div>
									{#if isRemoved}
										<Button variant="ghost" size="sm" onclick={() => void bringBack(item.id)}
											>{m.menu_undo()}</Button
										>
									{:else}
										<!-- Only a food that needs attention shows its state. All words take their room, so
										nothing moves when they change. -->
										<Button
											variant="ghost"
											size="sm"
											disabled={readOnly}
											aria-label={`${name}: ${badges[item.status]()}`}
											class={[
												'group grid max-w-32 justify-items-center px-1 *:[grid-area:1/1]',
												item.status === 'have'
													? readOnly && 'invisible'
													: 'hover:bg-transparent disabled:opacity-100'
											]}
											onclick={() =>
												onchange(item, { status: item.status === 'have' ? 'low' : 'have' })}
										>
											{#each pantryStatusValues as status (status)}
												<span
													class={[
														status === 'have'
															? 'text-balance text-muted-foreground'
															: 'rounded-control bg-foreground px-3 py-1.5 text-background group-hover:bg-foreground/85',
														status !== item.status && 'invisible'
													]}>{badges[status]()}</span
												>
											{/each}
										</Button>
										{#if !readOnly}
											<Button
												variant="ghost"
												size="icon"
												class="text-muted-foreground"
												aria-label={m.grocery_options({ name })}
												aria-haspopup="menu"
												onclick={(event: MouseEvent) =>
													open('menu', row, event.currentTarget as HTMLElement)}
											>
												<EllipsisIcon />
											</Button>
										{/if}
									{/if}
								</li>
							{/each}
						</ul>
					</section>
				{/each}
			</div>
		{/if}
	</div>

	{#if !readOnly}
		<!-- At the bottom, in reach of a thumb. -->
		<div
			class="shrink-0 px-4 pt-2 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] @min-[52rem]/dashboard-main:px-8"
		>
			<CatalogCombobox
				kind="food"
				class="@min-[60rem]/dashboard-main:max-w-xl"
				bind:value={added}
				label={m.pantry_add_food()}
				placeholder={m.pantry_add_food()}
				searchPlaceholder={m.household_search_foods()}
				options={catalog.foods}
				locale={catalog.locale}
				canKeep={catalog.canKeep}
				onadd={catalog.addFood ?? undefined}
				onchange={(_text, foodId) => {
					added = '';
					if (foodId) onadd(foodId);
				}}
			/>
		</div>
	{/if}
</section>

{#if opened && shows === 'menu'}
	{@const { view, button } = opened}
	{@const { item } = view}
	<DropdownMenu.Root bind:open={() => true, (isOpen) => !isOpen && shows === 'menu' && close()}>
		<DropdownMenu.Content
			customAnchor={button}
			align="end"
			onCloseAutoFocus={(event) => {
				event.preventDefault();
				if (shows === null) button.focus();
			}}
		>
			<MenuPrimitive.RadioGroup
				value={item.status}
				onValueChange={(status) => onchange(item, { status: status as PantryStatus })}
			>
				{#each pantryStatusValues as status (status)}
					{@render choice(status, statusNames[status]())}
				{/each}
			</MenuPrimitive.RadioGroup>
			<DropdownMenu.Separator />
			<MenuPrimitive.RadioGroup
				value={item.place}
				onValueChange={(place) => onchange(item, { place: place as PantryPlace })}
			>
				{#each places as place (place)}
					{@render choice(place, placeNames[place]())}
				{/each}
			</MenuPrimitive.RadioGroup>
			<DropdownMenu.Separator />
			<DropdownMenu.Item onSelect={() => (shows = 'amount')}>{m.pantry_amount()}</DropdownMenu.Item>
			<DropdownMenu.Item onSelect={() => void remove(view)}>{m.menu_remove()}</DropdownMenu.Item>
		</DropdownMenu.Content>
	</DropdownMenu.Root>
{:else if opened && shows === 'amount' && words}
	{@const { view, name, button } = opened}
	<AmountPopover
		anchor={button}
		title={m.grocery_how_much_left({ food: name })}
		quantity={view.quantity === null ? null : Number(view.quantity.toPrecision(3))}
		unitId={view.item.unitId}
		units={unitOptions(view.item.foodId, view.item.unitId, words.preferences)}
		locale={words.preferences.locale}
		onsave={(amount) => onchange(view.item, { amount })}
		onclear={view.quantity === null ? undefined : () => onchange(view.item, { amount: null })}
		onclose={close}
	/>
{:else if opened && shows === 'recipes'}
	<RecipeOffers anchor={opened.button} food={opened.name} {recipes} {onplan} onclose={close} />
{/if}
