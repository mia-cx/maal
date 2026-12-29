<script lang="ts">
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import TeamSwitcher from '$lib/components/team-switcher.svelte';
	import * as Sidebar from '$lib/components/ui/sidebar/index.js';

	let { database }: { database: MaalDatabase } = $props();
</script>

<Sidebar.Provider>
	<Sidebar.Root><Sidebar.Footer><TeamSwitcher {database} /></Sidebar.Footer></Sidebar.Root>
</Sidebar.Provider>
