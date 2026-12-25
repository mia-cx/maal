<script lang="ts">
	import { resolve } from '$app/paths';

	import EmptyPlace from '$lib/components/empty-place.svelte';
	import PageHeader from '$lib/components/page-header.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as m from '$lib/paraglide/messages.js';

	/** A screen that a few accounts can already open, before there is anything on it. */
	let { title, message }: { title: string; message: string } = $props();
</script>

<section class="flex h-full min-w-0 flex-col bg-background text-foreground">
	<PageHeader {title} />
	<div class="grid min-h-0 flex-1 place-items-center overflow-y-auto pb-20">
		<EmptyPlace title={message}>
			<Button href={resolve('/plan')}>{m.household_back_to_meal_plan()}</Button>
		</EmptyPlace>
	</div>
</section>
