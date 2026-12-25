<script lang="ts">
	import * as Dialog from '$lib/components/ui/dialog';
	import * as m from '$lib/paraglide/messages.js';
	import XIcon from '@lucide/svelte/icons/x';
	import type { Snippet } from 'svelte';

	let {
		leadIn = 0,
		closeLabel = m.app_close(),
		onclose,
		children,
		footer
	}: {
		leadIn?: number;
		closeLabel?: string;
		onclose: () => void;
		children: Snippet;
		footer?: Snippet;
	} = $props();

	let sheetElement = $state<HTMLElement>();
	let footerElement = $state<HTMLElement>();
	let viewportHeight = $state(0);
	let sheetHeight = $state(0);
	let footerHeight = $state(0);

	const minimumLeadInRatio = 0.12;
	const maximumLeadInRatio = 0.33;
	const balancedLeadIn = $derived.by(() => {
		if (!viewportHeight) return leadIn;
		const minimumLeadIn = viewportHeight * minimumLeadInRatio;
		const maximumLeadIn = viewportHeight * maximumLeadInRatio;
		const centeredLeadIn = (viewportHeight - sheetHeight - footerHeight) / 2;
		return Math.max(minimumLeadIn, Math.min(maximumLeadIn, leadIn, centeredLeadIn));
	});

	$effect(() => {
		const updateViewportHeight = () => {
			viewportHeight = window.visualViewport?.height ?? window.innerHeight;
		};
		updateViewportHeight();
		window.visualViewport?.addEventListener('resize', updateViewportHeight);
		window.addEventListener('resize', updateViewportHeight);

		return () => {
			window.visualViewport?.removeEventListener('resize', updateViewportHeight);
			window.removeEventListener('resize', updateViewportHeight);
		};
	});

	$effect(() => {
		const element = sheetElement;
		if (!element) return;
		const observer = new ResizeObserver(() => (sheetHeight = element.offsetHeight));
		observer.observe(element);
		sheetHeight = element.offsetHeight;
		return () => observer.disconnect();
	});

	$effect(() => {
		const element = footerElement;
		if (!element) {
			footerHeight = 0;
			return;
		}
		const observer = new ResizeObserver(() => (footerHeight = element.offsetHeight));
		observer.observe(element);
		footerHeight = element.offsetHeight;
		return () => observer.disconnect();
	});
</script>

<button
	type="button"
	aria-label={closeLabel}
	tabindex="-1"
	class="fixed inset-0 z-0 cursor-default bg-transparent"
	onclick={onclose}
></button>
<div class="pointer-events-none relative z-10 w-full sm:mx-auto sm:max-w-[44rem] sm:px-4">
	<!-- The padding keeps a control that gets the focus out from under the header and the footer. -->
	<div
		class="@container/sheet h-svh [scrollbar-width:none] overflow-y-auto sm:my-4 sm:h-[calc(100svh-2rem)] sm:rounded-surface [&::-webkit-scrollbar]:hidden"
		style:scroll-padding="5rem 0 {footerHeight + 12}px"
	>
		<div class="pt-0 sm:pt-[var(--sheet-lead-in)]" style={`--sheet-lead-in: ${balancedLeadIn}px;`}>
			<div class="pointer-events-none sticky top-0 z-30 h-0">
				<Dialog.Close
					aria-label={closeLabel}
					class="pointer-events-auto absolute top-4 right-4 inline-flex size-11 cursor-pointer items-center justify-center rounded-full bg-popover text-popover-foreground shadow-float transition-colors hover:bg-field"
				>
					<XIcon class="size-5" />
				</Dialog.Close>
			</div>
			<div
				bind:this={sheetElement}
				class={[
					'pointer-events-auto relative bg-popover text-popover-foreground max-sm:min-h-[calc(100svh-var(--footer))]',
					footer ? 'sm:rounded-t-surface' : 'sm:rounded-surface'
				]}
				style:--footer="{footerHeight}px"
			>
				{@render children()}
			</div>
			{#if footer}
				<div
					bind:this={footerElement}
					class="pointer-events-auto sticky bottom-0 z-20 bg-popover pb-[env(safe-area-inset-bottom)] sm:rounded-b-surface"
				>
					{@render footer()}
				</div>
			{/if}
		</div>
	</div>
</div>
