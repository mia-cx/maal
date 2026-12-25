<script lang="ts">
	import { liveQuery } from 'dexie';

	import type { MaalDatabase } from '$lib/client/local/database.js';
	import {
		markRejectionsSeen,
		readUnseenRejections,
		type RejectionNotice
	} from '$lib/client/sync/rejections.js';
	import NoticeCard from '$lib/components/notice-card.svelte';
	import { Button } from '$lib/components/ui/button/index.js';

	const visibleMessages = 3;

	let { database }: { database: MaalDatabase } = $props();

	let notices = $state<RejectionNotice[]>([]);

	$effect(() => {
		const opened = database;
		const subscription = liveQuery(() => readUnseenRejections(opened)).subscribe({
			next: (value) => (notices = value),
			error: () => (notices = [])
		});
		return () => subscription.unsubscribe();
	});

	const shown = $derived(notices.slice(0, visibleMessages));
	const hiddenCount = $derived(notices.length - shown.length);
</script>

{#if notices.length > 0}
	<NoticeCard
		title={notices.length === 1 ? 'Change not saved' : `${notices.length} changes not saved`}
		data-testid="sync-rejection-notice"
	>
		{#each shown as notice (notice.mutationId)}
			<p>{notice.message}</p>
		{/each}
		{#if hiddenCount > 0}
			<p>
				{hiddenCount === 1
					? '1 more change wasn’t saved.'
					: `${hiddenCount} more changes weren’t saved.`}
			</p>
		{/if}
		{#snippet actions()}
			<!-- Dismissing marks only the shown messages, so the hidden ones show next. -->
			<Button
				variant="secondary"
				size="sm"
				onclick={() =>
					void markRejectionsSeen(
						database,
						shown.map(({ mutationId }) => mutationId)
					)}
			>
				Dismiss
			</Button>
		{/snippet}
	</NoticeCard>
{/if}
