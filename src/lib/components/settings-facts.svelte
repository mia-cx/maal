<script lang="ts">
	/** Settings someone can read but not change: names with their values, without any fields. */
	let { facts }: { facts: readonly { label: string; value: string }[] } = $props();
</script>

<dl class="grid gap-x-6 gap-y-4 @min-[28rem]/group:grid-cols-2">
	{#each facts as fact, index (index)}
		<div class="min-w-0">
			<dt class="text-sm text-muted-foreground">{fact.label}</dt>
			<dd class="text-base font-medium break-words">{fact.value || '–'}</dd>
		</div>
	{/each}
</dl>
