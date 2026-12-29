<script lang="ts">
	import type { Snippet } from 'svelte';

	import { goto } from '$app/navigation';
	import type { HouseholdPlan } from '$lib/client/household-plan.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import type { PlanPlace } from '$lib/domain/billing/plan-places.js';
	import * as m from '$lib/paraglide/messages.js';

	import { planHref, whoCanStart } from './plan-context.js';

	/**
	 * Wraps the controls of something that needs a plan. Unlocked it adds nothing. Locked, the controls
	 * stay in sight, greyed out and out of reach, under the words that say so and the way to a plan.
	 * The controls stay mounted either way, so what they fetch has to wait for the plan too.
	 */
	let {
		label,
		locked,
		plan,
		from,
		small = false,
		instead,
		onleave,
		children
	}: {
		/** What is locked, for a screen reader, which skips the controls. */
		label: string;
		locked: boolean;
		plan: HouseholdPlan | null;
		/** Where this is, so someone comes back here once the plan runs. */
		from: PlanPlace;
		/** For a single row. The words then stand on its bottom edge, as tall as one control. */
		small?: boolean;
		/** Other words, for a household that can't have a plan. */
		instead?: Snippet;
		/** Keeps what is open here. When it answers `false`, that failed, and nobody leaves. */
		onleave?: () => Promise<boolean>;
		children: Snippet;
	} = $props();

	const id = $props.id();
	const asksSomeoneElse = $derived(plan !== null && !plan.localOnly && !plan.canManage);

	/** A new tab leaves this one as it is, so there is nothing to keep. */
	const leave = async (event: MouseEvent) => {
		if (!onleave || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
		event.preventDefault();
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- `planHref` resolves it
		if (await onleave()) await goto(planHref(from));
	};
</script>

<!-- Both boxes pass on the gap around them, so the controls are as far apart as without a lock. -->
<div
	role={locked ? 'group' : undefined}
	aria-label={locked ? label : undefined}
	class={locked ? 'grid min-w-0 grid-cols-1 gap-[inherit] *:[grid-area:1/1]' : 'contents'}
>
	<div
		inert={locked}
		class={locked
			? 'grid min-w-0 grid-cols-1 content-start gap-[inherit] opacity-45 grayscale select-none'
			: 'contents'}
	>
		{@render children()}
	</div>
	{#if locked}
		<!-- Positioned either way, or the faded controls would be drawn over the words. -->
		<div
			class={[
				'flex max-w-full flex-wrap items-center justify-center bg-popover text-center text-popover-foreground shadow-float dark:ring-1 dark:ring-border',
				small
					? 'relative min-h-11 gap-x-2 gap-y-1 self-end justify-self-end rounded-control sm:justify-self-center py-1 pr-1 pl-3 text-sm leading-tight'
					: 'sticky inset-y-6 max-w-sm flex-col gap-3 place-self-center rounded-surface px-6 py-5'
			]}
		>
			{#if instead}
				{@render instead()}
			{:else}
				<p {id} class="font-semibold text-pretty">{m.billing_requires_plan()}</p>
				{#if plan && asksSomeoneElse}
					<p class={['text-pretty wrap-anywhere', small && 'pr-2']}>{whoCanStart(plan)}</p>
				{:else}
					<!-- It only opens the plan page, so it never promises to start a trial. -->
					<Button
						href={planHref(from)}
						variant={small ? 'secondary' : 'default'}
						size={small ? 'sm' : 'default'}
						aria-describedby={id}
						onclick={leave}>{m.billing_see_plans()}</Button
					>
				{/if}
			{/if}
		</div>
	{/if}
</div>
