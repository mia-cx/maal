<script lang="ts">
	import type { Snippet } from 'svelte';
	import WordmarkLogo from '$lib/components/wordmark-logo.svelte';

	let { children }: { children: Snippet } = $props();
</script>

<main
	class="grid min-h-svh place-items-center bg-background px-4 py-10 text-foreground dark:scheme-dark"
>
	<div class="grid w-full max-w-md gap-6">
		<WordmarkLogo class="h-6 w-auto justify-self-start" />
		{@render children()}
	</div>
</main>
