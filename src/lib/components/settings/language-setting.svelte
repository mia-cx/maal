<script lang="ts">
	import SettingsGroup from '$lib/components/settings-group.svelte';
	import * as NativeSelect from '$lib/components/ui/native-select/index.js';
	import { chooseLanguage } from '$lib/current-language.svelte.js';
	import { languageNames } from '$lib/language.js';
	import * as m from '$lib/paraglide/messages.js';
	import { getLocale, locales } from '$lib/paraglide/runtime.js';
</script>

<!-- The language of the app on this device. A household has its own, for the names of foods. -->
<SettingsGroup title={m.household_language()}>
	<NativeSelect.Root
		class="max-w-full"
		aria-label={m.household_language()}
		bind:value={getLocale, chooseLanguage}
	>
		{#each locales as language (language)}
			<NativeSelect.Option value={language} lang={language}>
				{languageNames[language]}
			</NativeSelect.Option>
		{/each}
	</NativeSelect.Root>
</SettingsGroup>
