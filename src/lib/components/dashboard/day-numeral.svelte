<script lang="ts">
	/** The date's number. Today sits on a salmon plate, in the same space as any other day. */
	let {
		day,
		today = false,
		large = false
	}: { day: Date; today?: boolean; large?: boolean } = $props();
</script>

<span
	class={[
		'numeral inline-grid shrink-0 place-items-center rounded-full leading-none font-bold tabular-nums',
		large ? 'size-14 text-[2rem]' : 'size-12 text-[1.75rem]',
		today ? 'bg-[var(--brand-salmon)] text-white' : 'justify-items-start'
	]}
>
	{day.getDate()}
</span>

<style>
	.numeral {
		font-family: var(--font-display);
		letter-spacing: var(--tracking-display);
	}
</style>
