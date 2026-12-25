<script lang="ts">
	import { onMount } from 'svelte';

	import {
		getPwaUpdateCoordinator,
		type PwaUpdateState
	} from '$lib/client/pwa/update-coordinator.js';
	import NoticeCard from '$lib/components/notice-card.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as m from '$lib/paraglide/messages.js';

	let state = $state<PwaUpdateState>({
		status: 'idle',
		version: null,
		critical: false,
		message: null
	});

	onMount(() => {
		const coordinator = getPwaUpdateCoordinator();
		const unsubscribe = coordinator.subscribe((next) => (state = next));
		void coordinator.start();
		return unsubscribe;
	});
</script>

{#if state.status !== 'idle'}
	<NoticeCard
		title={state.status === 'reload-required' ? m.update_reload_required() : m.update_ready()}
		urgency={state.status === 'available' && !state.critical ? 'low' : 'high'}
	>
		{#if state.message}<p>{state.message}</p>{/if}
		{#snippet actions()}
			{#if state.status === 'available'}
				<Button size="sm" onclick={() => void getPwaUpdateCoordinator().activate()}>
					{m.update_reload()}
				</Button>
			{:else if (state.status === 'preparing' || state.status === 'waiting-for-tabs') && !state.critical}
				<Button variant="secondary" size="sm" onclick={() => getPwaUpdateCoordinator().cancel()}>
					{m.update_cancel()}
				</Button>
			{:else if state.status === 'reload-required'}
				<Button size="sm" onclick={() => window.location.reload()}>{m.app_reload()}</Button>
			{/if}
		{/snippet}
	</NoticeCard>
{/if}
