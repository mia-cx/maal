<script lang="ts">
	import { onMount, type Snippet } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	import * as m from '$lib/paraglide/messages.js';
	import { noticeLine, type NoticeUrgency, type WaitingNotice } from './notice-line.svelte.js';

	/**
	 * Something that happened in the background. It has the bottom of the window for itself: screens
	 * end above it, see `h-above-notice`, so it never covers a control. Dialogs open over it.
	 */
	let {
		title,
		urgency = 'normal',
		count = 1,
		children,
		actions,
		...rest
	}: {
		title: string;
		urgency?: NoticeUrgency;
		/** How many more of these come after this one, this one included. */
		count?: number;
		/** What it means, in a sentence or two. */
		children?: Snippet;
		actions?: Snippet;
	} & Omit<HTMLAttributes<HTMLElement>, 'title'> = $props();

	const waiting: WaitingNotice = {
		get urgency() {
			return urgency;
		},
		get count() {
			return count;
		}
	};
	const shown = $derived(noticeLine.first === waiting);
	let element = $state<HTMLElement | null>(null);

	onMount(() => noticeLine.join(waiting));

	$effect(() => {
		const measured = element;
		if (!measured) return;
		const page = document.documentElement;
		const makeRoom = () =>
			page.style.setProperty('--notice-height', `${measured.getBoundingClientRect().height}px`);
		makeRoom();
		const observer = new ResizeObserver(makeRoom);
		observer.observe(measured);
		return () => {
			observer.disconnect();
			page.style.removeProperty('--notice-height');
		};
	});
</script>

{#if shown}
	<aside
		bind:this={element}
		class="fixed inset-x-0 bottom-0 z-40 bg-background px-2 pt-2 pb-[calc(env(safe-area-inset-bottom)+0.5rem)] sm:px-3 sm:pb-[calc(env(safe-area-inset-bottom)+0.75rem)]"
		aria-live="polite"
		{...rest}
	>
		<div
			class="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-surface bg-popover px-5 py-3.5 text-popover-foreground shadow-float dark:ring-1 dark:ring-border"
		>
			<!-- Long words in large letters scroll here, so the buttons are always there. -->
			<div class="grid max-h-[25svh] min-w-0 flex-[1_1_16rem] gap-0.5 overflow-y-auto">
				<p class="font-display text-base leading-snug font-bold text-pretty break-words">{title}</p>
				{#if children}
					<div class="grid gap-0.5 text-sm leading-relaxed break-words text-muted-foreground">
						{@render children()}
					</div>
				{/if}
			</div>
			<div class="flex flex-wrap items-center gap-x-4 gap-y-2">
				{#if noticeLine.count > 1}
					<p class="text-sm text-muted-foreground tabular-nums">
						{m.notice_one_of({ count: noticeLine.count })}
					</p>
				{/if}
				{#if actions}<div class="flex flex-wrap gap-2">{@render actions()}</div>{/if}
			</div>
		</div>
	</aside>
{/if}
