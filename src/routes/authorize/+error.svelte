<script lang="ts">
	import { page } from '$app/state';
	import * as m from '$lib/paraglide/messages';
</script>

<svelte:head><title>{m.connect_failed()} · Maal</title></svelte:head>

<h1 class="text-2xl font-semibold tracking-tight text-balance">{m.connect_failed()}</h1>
<p class="text-sm text-pretty wrap-anywhere">{page.error?.message}</p>
