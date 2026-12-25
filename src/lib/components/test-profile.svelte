<script module lang="ts">
	/**
	 * The build decides here whether test profiles exist: always in `pnpm dev`, and in a build made with
	 * `VITE_MAAL_TEST_PROFILE=true`. Any other build drops the import, and with it the code and the data.
	 */
	const controls =
		import.meta.env.DEV || import.meta.env.VITE_MAAL_TEST_PROFILE === 'true'
			? import('./test-profile-controls.svelte')
			: null;
</script>

<script lang="ts">
	import type { MaalDatabase } from '$lib/client/local/database.js';

	let props: { database: MaalDatabase; as: 'menu' | 'button' } = $props();
</script>

{#if controls}
	{#await controls then { default: Controls }}
		<Controls {...props} />
	{/await}
{/if}
