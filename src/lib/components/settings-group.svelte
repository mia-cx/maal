<script lang="ts">
	import type { Snippet } from 'svelte';

	import { arriveHere } from '$lib/components/arrive-here.js';
	import { cn } from '$lib/utils.js';

	/**
	 * One subject on a settings screen. Space separates the groups, not lines or boxes. With enough
	 * room the heading stands beside its fields, so the page reads down one column of subjects.
	 */
	let {
		title,
		id,
		class: className,
		children
	}: {
		title: string;
		/** For links that lead to this group. */
		id?: string;
		class?: string;
		children: Snippet;
	} = $props();

	const headingId = $props.id();
</script>

<section
	{id}
	class={cn('@container/group', className)}
	aria-labelledby={headingId}
	{@attach arriveHere}
>
	<div
		class="grid grid-cols-1 gap-x-10 gap-y-4 @min-[44rem]/group:items-baseline @min-[44rem]/group:grid-cols-[12rem_minmax(0,1fr)]"
	>
		<h2 id={headingId} class="text-lg leading-snug tracking-tight">
			{title}
		</h2>
		<div class="grid min-w-0 grid-cols-1 content-start gap-5">{@render children()}</div>
	</div>
</section>
