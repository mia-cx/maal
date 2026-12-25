<script lang="ts">
	import * as Avatar from '$lib/components/ui/avatar/index.js';

	/** A person's picture, or their initials. Their name always stands beside it, so it is decoration. */
	let {
		name,
		src,
		size = 'default',
		class: className
	}: {
		name: string;
		src?: string | null;
		size?: 'default' | 'sm' | 'lg';
		class?: string;
	} = $props();

	const initials = $derived(
		name
			.split(/\s+/)
			.map((part) => part[0] ?? '')
			.join('')
			.slice(0, 2)
			.toUpperCase()
	);
</script>

<Avatar.Root {size} class={className}>
	<Avatar.Image src={src ?? undefined} alt="" />
	<Avatar.Fallback>{initials}</Avatar.Fallback>
</Avatar.Root>
