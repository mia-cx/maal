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
</script>

<nav
	aria-label={m.settings_settings_categories()}
	class="flex flex-wrap px-2 py-1 md:grid md:gap-1 md:px-3"
>
	{#each categories as category (category.id)}
		<button
			type="button"
			disabled={category.disabled}
			class={cn(
				'flex min-h-11 cursor-pointer items-center gap-3 rounded-control px-3 text-left text-[0.9375rem] leading-tight font-semibold wrap-anywhere transition-colors md:px-4',
				activeCategory === category.id ? 'bg-field' : 'hover:bg-field',
				category.disabled &&
					'cursor-not-allowed text-muted-foreground opacity-60 hover:bg-transparent max-md:hidden'
			)}
			aria-current={activeCategory === category.id ? 'page' : undefined}
			title={category.disabled ? m.settings_coming_soon() : undefined}
			onclick={() => onchoose(category)}
		>
			<category.icon class="size-4 shrink-0 max-md:hidden" />
			<span class="min-w-0">{category.label()}</span>
		</button>
	{/each}
</nav>
