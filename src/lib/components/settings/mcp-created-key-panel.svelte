<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { intoView } from '$lib/components/into-view.js';
	import { Button } from '$lib/components/ui/button';

	/** A new key, shown this once. `message` says how it got here, and then that it was copied. */
	let {
		createdMcpKey,
		message,
		error,
		copyCreatedMcpKey
	}: {
		createdMcpKey: string;
		message: string | null;
		error: string | null;
		copyCreatedMcpKey: () => void;
	} = $props();
</script>

<!-- It appears above the list where the key was made, so the page goes to it. -->
<div class="grid justify-items-start gap-4 rounded-surface bg-field p-5" {@attach intoView}>
	<p class="font-medium text-pretty" role="status">
		{message ?? m.settings_copy_this_mcp_key_now_it_will_not_be_shown_a()}
	</p>
	<code class="font-mono text-sm break-all">{createdMcpKey}</code>
	{#if error}
		<p class="text-sm text-destructive" role="alert" {@attach intoView}>{error}</p>
	{/if}
	<Button onclick={copyCreatedMcpKey}>{m.settings_copy_mcp_key()}</Button>
</div>
