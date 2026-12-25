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
	import * as m from '$lib/paraglide/messages.js';

	/** Says which of this person's changes the server refused, one after the other. */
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

	const dismiss = (dismissed: readonly RejectionNotice[]) =>
		void markRejectionsSeen(
			database,
			dismissed.map(({ mutationId }) => mutationId)
		);
</script>

{#if notices[0]}
	{@const notice = notices[0]}
	<NoticeCard
		title={m.notice_change_not_saved()}
		count={notices.length}
		data-testid="sync-rejection-notice"
	>
		<p>{notice.message}</p>
		{#snippet actions()}
			<Button variant="secondary" size="sm" onclick={() => dismiss([notice])}>
				{m.notice_dismiss()}
			</Button>
			{#if notices.length > 1}
				<Button variant="ghost" size="sm" onclick={() => dismiss(notices)}>
					{m.notice_dismiss_all()}
				</Button>
			{/if}
		{/snippet}
	</NoticeCard>
{/if}
