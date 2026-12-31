<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { intoView } from '$lib/components/into-view.js';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';

	/** A value someone takes to another app. The button keeps its width when it says "Copied". */
	let {
		label,
		value,
		labelHidden = false
	}: {
		label: string;
		/** Empty while it still loads. */
		value: string;
		/** For a value whose heading already says what it is. */
		labelHidden?: boolean;
	} = $props();

	const id = $props.id();
	let copied = $state(false);
	let failed = $state(false);

	const copy = async () => {
		failed = false;
		try {
			await navigator.clipboard.writeText(value);
			copied = true;
		} catch {
			failed = true;
		}
	};
</script>

<div class="grid gap-1.5">
	{#if !labelHidden}
		<label for={`${id}-value`} id={`${id}-label`} class="text-sm font-semibold">{label}</label>
	{/if}
	<div class="flex flex-wrap items-center gap-2">
		<Input
			id={`${id}-value`}
			aria-label={labelHidden ? label : undefined}
			readonly
			{value}
			class="min-w-0 flex-[1_1_12rem] font-mono text-[length:min(0.875rem,4.5vw)]"
			onfocus={(event) => event.currentTarget.select()}
		/>
		<Button
			id={`${id}-copy`}
			variant="secondary"
			disabled={value === ''}
			aria-labelledby={labelHidden ? undefined : `${id}-copy ${id}-label`}
			onclick={copy}
		>
			<span class="grid *:col-start-1 *:row-start-1">
				<span class={[copied && 'invisible']}>{m.settings_copy()}</span>
				<span class={[!copied && 'invisible']}>{m.household_invite_copied()}</span>
			</span>
		</Button>
	</div>
	{#if failed}
		<p class="text-sm text-destructive" role="alert" {@attach intoView}>
			{m.settings_copy_failed()}
		</p>
	{/if}
</div>
