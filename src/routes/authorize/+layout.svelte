<script lang="ts">
	import type { Snippet } from 'svelte';
	import WordmarkLogo from '$lib/components/wordmark-logo.svelte';

	let { children }: { children: Snippet } = $props();
</script>

<main
	class="grid min-h-svh place-items-center bg-background px-6 py-12 text-base text-foreground dark:scheme-dark"
>
	<div class="grid w-full max-w-lg gap-8">
		<WordmarkLogo class="h-9 w-auto justify-self-start text-brand" />
		{@render children()}
	</div>
</main>
