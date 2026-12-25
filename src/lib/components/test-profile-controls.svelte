<script lang="ts">
	import { liveQuery } from 'dexie';
	import { onMount } from 'svelte';
	import FlaskConicalIcon from '@lucide/svelte/icons/flask-conical';
	import FlaskConicalOffIcon from '@lucide/svelte/icons/flask-conical-off';

	import type { MaalDatabase } from '$lib/client/local/database.js';
	import {
		addTestProfiles,
		hasTestProfiles,
		removeTestProfiles
	} from '$lib/client/test-profile.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu/index.js';

	let { database, as }: { database: MaalDatabase; as: 'menu' | 'button' } = $props();
	let present = $state<boolean>();
	let pending = $state(false);

	onMount(() => {
		const subscription = liveQuery(() => hasTestProfiles(database)).subscribe((next) => {
			present = next;
		});
		return () => subscription.unsubscribe();
	});

	const run = async (change: (database: MaalDatabase) => Promise<void>) => {
		pending = true;
		try {
			await change(database);
		} finally {
			pending = false;
		}
	};
</script>

{#if as === 'button'}
	<Button class="justify-self-center" disabled={pending} onclick={() => void run(addTestProfiles)}
		>Use a test profile</Button
	>
{:else if present === false}
	<DropdownMenu.Item disabled={pending} onclick={() => void run(addTestProfiles)}>
		<FlaskConicalIcon /> Use a test profile
	</DropdownMenu.Item>
{:else if present}
	<DropdownMenu.Item disabled={pending} onclick={() => void run(removeTestProfiles)}>
		<FlaskConicalOffIcon /> Remove test profiles
	</DropdownMenu.Item>
{/if}
