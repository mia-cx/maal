<script lang="ts" module>
	export type SearchComboboxOption = {
		value: string;
		label?: string;
		keywords?: readonly string[];
	};

	/** Enough to scroll through. Typing narrows the rest down. */
	const MAX_SHOWN = 100;

	const searchable = (text: string): string => normalizedAlias(text.replace(/[_/-]+/g, ' '));

	/** How well one name fits what someone typed, or 0 when it does not. */
	const fit = (name: string, typed: string): number => {
		if (name === typed) return 4;
		if (name.startsWith(typed)) return 3;
		if (name.includes(` ${typed}`)) return 2;
		return typed.split(' ').every((word) => name.includes(word)) ? 1 : 0;
	};
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';

	import { Button } from '$lib/components/ui/button';
	import * as Command from '$lib/components/ui/command';
	import * as Popover from '$lib/components/ui/popover';
	import * as m from '$lib/paraglide/messages.js';
	import { normalizedAlias } from '$lib/taxonomy/aliases.js';
	import { cn } from '$lib/utils.js';

	let {
		value = $bindable(''),
		name,
		label,
		options,
		disabled = false,
		placeholder = m.app_select_option(),
		searchPlaceholder = m.app_search(),
		emptyText = m.app_no_results(),
		freeText = false,
		nameOf = (text: string) => text.trim(),
		onchange,
		addLabel,
		onadd,
		addOptions,
		step,
		onclose,
		class: className
	}: {
		value: string;
		name?: string;
		/** Names the field when no visible label does. */
		label?: string;
		options: readonly SearchComboboxOption[];
		disabled?: boolean;
		placeholder?: string;
		searchPlaceholder?: string;
		emptyText?: string;
		/** `value` is text someone can type. Options suggest it, and closing keeps what they typed. */
		freeText?: boolean;
		/** The part of the text that names an option: "flour" in "flour, sifted". */
		nameOf?: (text: string) => string;
		/** Called with each new value, and the option it came from when there is one. */
		onchange?: (value: string, option?: string) => void;
		addLabel?: (name: string) => string;
		/** Adds a name no option has. Return false to stay open, for a `step` or an error. */
		onadd?: (name: string, text: string) => Promise<boolean>;
		/** Shown under the list while a name can be added. */
		addOptions?: Snippet;
		/** Takes the place of the list, to ask something after `onadd`. Call `close` when it is done. */
		step?: Snippet<[close: () => void]>;
		/** Called when someone closes the list without picking. */
		onclose?: () => void;
		class?: string;
	} = $props();

	const listId = $props.id();
	let field = $state<HTMLElement | null>(null);
	let open = $state(false);
	let wasOpened = $state(false);
	let search = $state('');
	let input = $state<HTMLInputElement | null>(null);
	/** The first letters were typed on the field itself, so the text is not a value to replace. */
	let startedTyping = false;

	const selectedOption = $derived(
		freeText ? undefined : options.find((option) => option.value === value)
	);
	const displayValue = $derived(selectedOption?.label ?? (value || placeholder));
	const typedName = $derived(nameOf(search));
	const typed = $derived(searchable(typedName));
	const labelOf = (option: SearchComboboxOption) => option.label ?? option.value;
	/** Kept between letters: there are thousands of names, and a slow phone needs a while for them. */
	const searched = $derived(
		options.map((option) => ({
			option,
			label: searchable(labelOf(option)),
			keywords: (option.keywords ?? []).map(searchable)
		}))
	);
	const shown = $derived(
		typed === ''
			? options.slice(0, MAX_SHOWN)
			: searched
					.map(({ option, label, keywords }) => ({
						option,
						// A name in the list goes before the same word as another name for something.
						score: Math.max(
							fit(label, typed) + 0.5,
							...keywords.map((keyword) => fit(keyword, typed))
						)
					}))
					.filter(({ score }) => score >= 1)
					.toSorted((left, right) => right.score - left.score)
					.slice(0, MAX_SHOWN)
					.map(({ option }) => option)
	);
	const isKnown = $derived(
		searched.some(({ label, keywords }) => label === typed || keywords.includes(typed))
	);
	const canAdd = $derived(onadd !== undefined && typed !== '' && !isKnown);

	const set = (next: string, option?: string) => {
		value = next;
		onchange?.(next, option);
	};
	const start = (text: string) => {
		search = text;
		open = true;
		wasOpened = true;
	};
	const pick = (option: SearchComboboxOption) => {
		// Keeps what the text says about the food: ", sifted".
		const rest = search.trim().slice(typedName.length);
		set(freeText ? labelOf(option) + rest : option.value, option.value);
		open = false;
	};
	const add = async () => {
		if (await onadd?.(typedName, search.trim())) open = false;
	};
	const dismiss = () => {
		open = false;
		if (freeText && !step && search.trim() !== value) set(search.trim());
		onclose?.();
	};
	const toggle = (next: boolean) => {
		startedTyping = false;
		if (next) start(freeText ? value : '');
		else dismiss();
	};
</script>

{#if name}
	<input type="hidden" {name} {value} />
{/if}

<Button
	bind:ref={field}
	type="button"
	variant="secondary"
	{disabled}
	aria-label={label && (value ? `${label}: ${displayValue}` : label)}
	aria-haspopup="dialog"
	aria-expanded={open}
	aria-controls={open ? listId : undefined}
	class={cn(
		'w-full min-w-0 justify-between px-[min(1rem,4.5vw)] text-left text-base leading-tight font-normal',
		className
	)}
	onclick={() => toggle(!open)}
	onkeydown={(event: KeyboardEvent) => {
		if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return;
		// A space opens the closed field, like any button.
		if (!open && (!freeText || event.key === ' ')) return;
		event.preventDefault();
		// A fast typist gets here before the focus moves to the search field.
		start(open && startedTyping ? search + event.key : event.key);
		startedTyping = true;
	}}
>
	<span class={cn('min-w-0', !value && 'text-muted-foreground')}>{displayValue}</span>
	<!-- A field for text looks like the ones beside it. -->
	{#if !freeText}<ChevronDownIcon class="text-muted-foreground" />{/if}
</Button>

<!-- A recipe has dozens of these fields, and setting up a popover for each made the editor slow to open. -->
{#if wasOpened}
	<Popover.Root bind:open={() => open, toggle}>
		<Popover.Content
			id={listId}
			customAnchor={field}
			align="start"
			class="w-[var(--bits-popover-anchor-width)] min-w-[min(18rem,calc(100vw-1rem))] gap-0 p-0"
			onOpenAutoFocus={(event) => {
				event.preventDefault();
				input?.focus();
				if (!startedTyping) input?.select();
				// The list gets its height a moment after it opens. Then the current option can come into view.
				requestAnimationFrame(() =>
					input
						?.closest('[data-slot="command"]')
						?.querySelector('[aria-selected="true"]')
						?.scrollIntoView({ block: 'nearest' })
				);
			}}
		>
			{#if step}
				{@render step(() => (open = false))}
			{:else}
				<Command.Root value={freeText ? undefined : value} shouldFilter={false} loop>
					<Command.Input
						bind:ref={input}
						bind:value={search}
						placeholder={searchPlaceholder}
						aria-label={searchPlaceholder}
						onkeydown={(event: KeyboardEvent) => {
							if (event.key !== 'Enter' || !freeText || shown.length > 0 || canAdd) return;
							event.preventDefault();
							dismiss();
						}}
					/>
					{#if shown.length === 0 && !canAdd}
						<p class="px-4 py-5 text-center text-sm text-muted-foreground" role="status">
							{emptyText}
						</p>
					{:else}
						<Command.List>
							{#each shown as option (option.value)}
								<Command.Item value={option.value} onSelect={() => pick(option)}>
									<span class="min-w-0 wrap-anywhere">{labelOf(option)}</span>
								</Command.Item>
							{/each}
							{#if canAdd}
								<Command.Item value={`add ${typedName}`} onSelect={() => void add()}>
									<span class="min-w-0 wrap-anywhere">{addLabel?.(typedName) ?? typedName}</span>
								</Command.Item>
							{/if}
						</Command.List>
					{/if}
				</Command.Root>
				{#if canAdd}{@render addOptions?.()}{/if}
			{/if}
		</Popover.Content>
	</Popover.Root>
{/if}
