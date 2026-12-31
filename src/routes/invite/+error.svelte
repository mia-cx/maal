<script lang="ts">
	import { page } from '$app/state';
	import { Button } from '$lib/components/ui/button';
	import * as m from '$lib/paraglide/messages';
</script>

<svelte:head><title>Maal</title></svelte:head>

<h1 class="text-3xl leading-tight tracking-tight text-balance">{page.error?.message}</h1>
<!-- The planner works without an account. -->
<Button variant="secondary" class="justify-self-start" href="/plan">{m.invite_open_maal()}</Button>
