<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { cn } from '$lib/utils';
	import type { SettingsCategory } from '$lib/settings/categories';
	import type { SettingsCategoryId } from '$lib/settings/types';

	/** A column beside the settings, or a row of pills above them on a phone. */
	let {
		activeCategory,
		categories,
		onchoose
	}: {
		activeCategory: SettingsCategoryId;
		categories: SettingsCategory[];
		onchoose: (category: SettingsCategory) => void;
	} = $props();

	let nav = $state<HTMLElement | null>(null);

	// The row can be wider than a phone, so the open category may start out of sight.
	$effect(() => {
		nav
			?.querySelector(`[data-category="${activeCategory}"]`)
			?.scrollIntoView({ block: 'nearest', inline: 'center' });
	});
</script>

<nav
	bind:this={nav}
	aria-label={m.settings_settings_categories()}
	class="flex overflow-x-auto px-2 py-1 [scrollbar-width:none] md:grid md:gap-1 md:overflow-visible md:px-3"
>
	{#each categories as category (category.id)}
		<button
			type="button"
			disabled={category.disabled}
			data-category={category.id}
			class={cn(
				'flex h-11 shrink-0 cursor-pointer items-center gap-3 rounded-control px-3 text-left md:px-4 text-[0.9375rem] font-semibold whitespace-nowrap transition-colors',
				activeCategory === category.id ? 'bg-field' : 'hover:bg-field',
				category.disabled &&
					'cursor-not-allowed text-muted-foreground opacity-60 hover:bg-transparent max-md:hidden'
			)}
			aria-current={activeCategory === category.id ? 'page' : undefined}
			title={category.disabled ? m.settings_coming_soon() : undefined}
			onclick={() => onchoose(category)}
		>
			<category.icon class="size-4 shrink-0 max-md:hidden" />
			<span class="truncate">{category.label()}</span>
		</button>
	{/each}
</nav>
