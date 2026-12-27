<script lang="ts" module>
	export type SearchComboboxOption = {
		value: string;
		label?: string;
		keywords?: readonly string[];
	};

	/** Three times what fits in the list. More follow when someone gets near the end of these. */
	const PAGE = 24;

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
	import { flushSync, untrack, type ComponentProps, type Snippet } from 'svelte';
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
	/** What the list knows an option by. "Nobody" can have an empty value, and no key means no highlight. */
	const keyOf = (option: SearchComboboxOption) => option.value || labelOf(option);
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
			? options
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
					.map(({ option }) => option)
	);
	/** Always holds the current option. */
	const firstLimit = $derived.by(() => {
		const current = shown.findIndex((option) => option.value === value);
		return PAGE + Math.max(0, freeText ? 0 : current);
	});
	/** How many of them are drawn. It starts over with each letter, and each time the list opens. */
	let limit = $derived(firstLimit);
	const drawn = $derived(shown.slice(0, limit));
	const isKnown = $derived(
		searched.some(({ label, keywords }) => label === typed || keywords.includes(typed))
	);
	const canAdd = $derived(onadd !== undefined && typed !== '' && !isKnown);

	const set = (next: string, option?: string) => {
		value = next;
		onchange?.(next, option);
	};

	/** The key of the option that Enter picks. */
	let highlighted = $state('');
	let command = $state<ComponentProps<typeof Command.Root>['api']>(null);
	let listed: typeof shown | undefined;
	$effect(() => {
		const [list, options] = [command, shown];
		// Only a new list moves the highlight, not the highlight itself.
		untrack(() => {
			// An opened list starts on the current option. Every other list starts on its first one.
			const keepsHighlight = listed === undefined && highlighted !== '';
			listed = list ? options : undefined;
			if (!keepsHighlight) list?.updateSelectedToIndex(0);
		});
	});

	/** Bits-ui moves the highlight among the drawn options, so the one it goes to has to be there. */
	const drawForKey = (event: KeyboardEvent) => {
		const pressed = (arrow: string, letters: string) =>
			event.key === arrow || (event.ctrlKey && letters.includes(event.key));
		const goesUp = pressed('ArrowUp', 'pk');
		const goesToEnd = event.key === 'End' || (event.metaKey && event.key === 'ArrowDown');
		if (!goesUp && !goesToEnd && !pressed('ArrowDown', 'nj')) return;
		const at = drawn.findIndex((option) => keyOf(option) === highlighted);
		// Up from the first option goes around to the last one.
		const needed = goesToEnd || (goesUp && at <= 0) ? shown.length : at + PAGE;
		if (needed > limit) flushSync(() => (limit = needed));
	};
	/** Scrolls to the option that Enter picks, in the next frame. */
	const showHighlighted = () =>
		requestAnimationFrame(() =>
			input
				?.closest('[data-slot="command"]')
				?.querySelector('[aria-selected="true"]')
				?.scrollIntoView({ block: 'nearest' })
		);
	const drawMoreNear = (end: HTMLElement) => {
		const observer = new IntersectionObserver(
			([entry]) => {
				if (entry?.isIntersecting) limit += PAGE;
			},
			{ root: end.closest('[data-slot="command-list"]'), rootMargin: '300px' }
		);
		observer.observe(end);
		return () => observer.disconnect();
	};

	const start = (text: string) => {
		const opens = !open;
		if (opens) highlighted = freeText ? '' : value;
		search = text;
		if (opens) limit = firstLimit;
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

<!--
	One option. `Command.Item` draws the same, but it is slow in a long list, and puts the highlight back
	on the first option whenever one is added. These data attributes let `Command.Root` handle the keys.
-->
{#snippet row(key: string, index: number, text: string, onpick: () => void)}
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_interactive_supports_focus -->
	<div
		id={`${listId}-${index}`}
		role="option"
		aria-selected={key === highlighted}
		data-slot="command-item"
		data-command-item
		data-value={key}
		data-selected={key === highlighted ? '' : undefined}
		class="relative flex min-h-11 cursor-default items-center rounded-control py-2 pr-11 pl-4 text-[0.9375rem] outline-hidden select-none data-selected:bg-field pointer-fine:min-h-10"
		onpointermove={() => (highlighted = key)}
		onclick={onpick}
	>
		<span class="min-w-0 wrap-anywhere">{text}</span>
	</div>
{/snippet}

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
				showHighlighted();
			}}
		>
			{#if step}
				{@render step(() => (open = false))}
			{:else}
				<Command.Root bind:api={command} bind:value={highlighted} shouldFilter={false} loop>
					<Command.Input
						bind:ref={input}
						bind:value={search}
						placeholder={searchPlaceholder}
						aria-label={searchPlaceholder}
						onkeydown={(event: KeyboardEvent) => {
							drawForKey(event);
							// Bits-ui does this too, but not for the option it chose last, before the mouse moved on.
							showHighlighted();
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
							{#each drawn as option, index (option.value)}
								{@render row(keyOf(option), index, labelOf(option), () => pick(option))}
							{/each}
							{#if drawn.length < shown.length}
								{#key limit}<div {@attach drawMoreNear}></div>{/key}
							{:else if canAdd}
								{@render row(
									`add ${typedName}`,
									drawn.length,
									addLabel?.(typedName) ?? typedName,
									() => void add()
								)}
							{/if}
						</Command.List>
					{/if}
				</Command.Root>
				{#if canAdd}{@render addOptions?.()}{/if}
			{/if}
		</Popover.Content>
	</Popover.Root>
{/if}
