<script lang="ts">
	import type { DraftInstruction } from '$lib/menu/recipe-editor-model';

	/** The step under the pointer while someone drags it. */
	let {
		instruction,
		x,
		y,
		offsetX,
		offsetY,
		width
	}: {
		instruction: DraftInstruction | null;
		x: number;
		y: number;
		offsetX: number;
		offsetY: number;
		width: number;
	} = $props();
</script>

{#if instruction}
	<div
		class="pointer-events-none fixed z-[90] grid -rotate-1 grid-cols-[min(2.75rem,12vw)_minmax(0,1fr)] items-start gap-2 rounded-surface bg-popover py-1.5 pr-4 shadow-float dark:ring-1 dark:ring-border"
		style={`left: ${x - offsetX}px; top: ${y - offsetY}px; width: ${width}px; max-width: calc(100vw - 2rem);`}
	>
		<span class="py-2.5 text-center font-display text-lg leading-6 font-bold">
			{instruction.position}
		</span>
		<!-- The space is a margin: as padding it would show half of the fourth line. -->
		<p class="mx-[min(1rem,2vw)] my-2.5 line-clamp-3 text-base leading-snug wrap-anywhere">
			{instruction.text}
		</p>
	</div>
{/if}
