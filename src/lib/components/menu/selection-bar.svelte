<script lang="ts">
	import type { Snippet } from 'svelte';
	import XIcon from '@lucide/svelte/icons/x';

	import * as m from '$lib/paraglide/messages';

	/** What to do with the ticked recipes. It floats, so nothing moves when the first one is ticked. */
	let { count, onclear, children }: { count: number; onclear: () => void; children: Snippet } =
		$props();
</script>

{#if count > 0}
	<div
		class="pointer-events-none absolute inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+1rem)] z-30 flex justify-center px-3"
	>
		<div
			role="group"
			aria-label={m.menu_selected_count({ count })}
			class="pointer-events-auto flex max-w-full items-center gap-1 rounded-full bg-foreground p-1.5 text-background shadow-float [&_button]:text-background max-sm:[&_[data-slot=button]]:px-3 [&_button:hover]:bg-background/15"
		>
			<p
				class="min-w-0 truncate pr-1 pl-3 text-sm font-semibold tabular-nums sm:px-4"
				aria-live="polite"
			>
				{m.menu_selected_count({ count })}
			</p>
			{@render children()}
			<button
				type="button"
				aria-label={m.menu_deselect_all()}
				title={m.menu_deselect_all()}
				class="grid size-11 shrink-0 place-items-center rounded-full transition-colors"
				onclick={onclear}
			>
				<XIcon class="size-5" />
			</button>
		</div>
	</div>
{/if}
