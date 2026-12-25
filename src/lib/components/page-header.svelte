<script lang="ts">
	import type { Snippet } from 'svelte';

	import * as Sidebar from '$lib/components/ui/sidebar/index.js';

	/** The top of every screen in the app: the sidebar button, one large heading, and the screen's actions. */
	let {
		title,
		detail,
		children
	}: {
		/** Left out where the screen's own content opens with the heading. */
		title?: string;
		/** Quiet words after the heading. Left out where there is no room. */
		detail?: string;
		children?: Snippet;
	} = $props();
</script>

<header
	class="z-40 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 bg-background px-3 pt-3 pb-2 @min-[52rem]/dashboard-main:h-20 @min-[52rem]/dashboard-main:flex-nowrap @min-[52rem]/dashboard-main:px-5 @min-[52rem]/dashboard-main:py-0"
>
	<Sidebar.Trigger />
	{#if title}
		<h1 class="flex min-w-0 flex-1 items-baseline gap-2.5 whitespace-nowrap">
			<span
				class="truncate text-2xl leading-tight tracking-tight @min-[52rem]/dashboard-main:text-[1.75rem]"
				>{title}</span
			>
			{#if detail}
				<span
					class="hidden shrink-[999] truncate text-base font-medium text-muted-foreground @min-[30rem]/dashboard-main:block"
					>{detail}</span
				>
			{/if}
		</h1>
	{/if}
	{@render children?.()}
</header>
