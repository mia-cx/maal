<script lang="ts">
	import { Badge } from '$lib/components/ui/badge/index.js';
	import * as m from '$lib/paraglide/messages.js';

	let { class: className }: { class?: string } = $props();
</script>

<!-- Marks a recipe or meal that a recent edit brought back after it was deleted (spec §8.5). -->
<Badge variant="secondary" class={className}>{m.app_brought_back()}</Badge>
