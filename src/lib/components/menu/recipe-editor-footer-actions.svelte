<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { Button } from '$lib/components/ui/button';

	let {
		canArchive,
		openArchiveConfirm,
		saveRecipe,
		saveBusy,
		saveError
	}: {
		canArchive: boolean;
		openArchiveConfirm: () => void;
		saveRecipe: () => void;
		saveBusy: boolean;
		saveError: string | null;
	} = $props();
</script>

<div class="flex flex-wrap items-center justify-end gap-x-3 gap-y-2 px-4 py-3 sm:px-6 sm:py-4">
	{#if saveError}
		<p role="alert" class="w-full text-sm text-destructive">{saveError}</p>
	{/if}
	{#if canArchive}
		<Button variant="ghost" class="mr-auto -ml-3" onclick={openArchiveConfirm}>
			{m.menu_archive_2()}
		</Button>
	{/if}
	<Button disabled={saveBusy} onclick={saveRecipe}>
		{saveBusy ? m.plan_saving() : m.menu_save_recipe()}
	</Button>
</div>
