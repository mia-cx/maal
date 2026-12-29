<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { Button } from '$lib/components/ui/button';
	import FloatingBar from './floating-bar.svelte';

	/** Offers to take the last archiving back. It leaves by itself, but not from under a pointer or a focus. */
	let {
		count,
		height = $bindable(0),
		undoButton = $bindable(null),
		onundo,
		onclose
	}: {
		/** How many recipes were archived. Nothing shows for none. */
		count: number;
		/** What it covers at the bottom, in pixels, so the list can end above it. */
		height?: number;
		undoButton?: HTMLElement | null;
		onundo: () => void;
		onclose: () => void;
	} = $props();

	const showFor = 8000;
	let hovered = $state(false);
	let focused = $state(false);

	$effect(() => {
		if (!count) {
			hovered = focused = false;
			return;
		}
		if (hovered || focused) return;
		const timeout = setTimeout(onclose, showFor);
		return () => clearTimeout(timeout);
	});
</script>

<FloatingBar
	bind:height
	label={count > 1
		? m.menu_archived_recipes({ count })
		: count === 1
			? m.menu_archived_one_recipe()
			: null}
	closeLabel={m.app_close()}
	{onclose}
	onpointerenter={(event) => (hovered = event.pointerType === 'mouse')}
	onpointerleave={() => (hovered = false)}
	onfocusin={(event) => (focused = (event.target as Element).matches(':focus-visible'))}
	onfocusout={() => (focused = false)}
>
	<Button variant="ghost" size="sm" bind:ref={undoButton} onclick={onundo}>{m.menu_undo()}</Button>
</FloatingBar>
