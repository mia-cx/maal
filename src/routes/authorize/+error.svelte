<script lang="ts">
	import { page } from '$app/state';
	import * as m from '$lib/paraglide/messages';

	// 409 means the first answer counted, so the agent may well be connected.
	const heading = $derived(page.status === 409 ? m.connect_already_answered() : m.connect_failed());
</script>

<svelte:head><title>{heading} · Maal</title></svelte:head>

<div class="grid gap-3">
	<h1 class="text-3xl leading-tight tracking-tight text-balance">{heading}</h1>
	<p class="text-pretty wrap-anywhere">{page.error?.message}</p>
</div>
