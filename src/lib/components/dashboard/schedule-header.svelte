<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import ChevronLeftIcon from '@lucide/svelte/icons/chevron-left';
	import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
	import * as Sidebar from '$lib/components/ui/sidebar';
	import type { ScheduleHeading } from './schedule-date';
	import type { ScheduleMode } from './schedule-types';

	let {
		mode,
		heading,
		showStepControls = true,
		menu = true,
		onmodechange,
		onprevious,
		onnext,
		ontoday
	}: {
		mode: ScheduleMode;
		heading: ScheduleHeading;
		showStepControls?: boolean;
		/** The sidebar button. */
		menu?: boolean;
		onmodechange?: (mode: ScheduleMode) => void;
		onprevious?: () => void;
		onnext?: () => void;
		ontoday?: () => void;
	} = $props();

	const modes = [
		{ value: 'daily', label: m.plan_day },
		{ value: 'multi-day', label: m.plan_multi_day },
		{ value: 'monthly', label: m.plan_month }
	] as const satisfies readonly { value: ScheduleMode; label: () => string }[];
</script>

<header
	class="z-40 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 bg-background px-3 pt-3 pb-2 @min-[52rem]/dashboard-main:h-20 @min-[52rem]/dashboard-main:flex-nowrap @min-[52rem]/dashboard-main:px-5 @min-[52rem]/dashboard-main:py-0"
>
	{#if menu}<Sidebar.Trigger class="size-10 shrink-0" />{/if}
	<h1 class="flex min-w-0 flex-1 items-baseline gap-2.5 whitespace-nowrap">
		<span
			class="truncate text-2xl leading-tight tracking-tight @min-[52rem]/dashboard-main:text-[1.75rem]"
			>{heading.title}</span
		>
		<span
			class="hidden truncate text-base font-medium text-muted-foreground @min-[30rem]/dashboard-main:block"
			>{heading.detail}</span
		>
	</h1>

	<div class="flex shrink-0 items-center @min-[52rem]/dashboard-main:order-last">
		<button
			type="button"
			class="step"
			class:invisible={!showStepControls}
			onclick={onprevious}
			aria-label={m.plan_previous()}><ChevronLeftIcon class="size-5" /></button
		>
		<button type="button" class="step px-3 text-sm font-semibold" onclick={ontoday}
			>{m.plan_today()}</button
		>
		<button
			type="button"
			class="step"
			class:invisible={!showStepControls}
			onclick={onnext}
			aria-label={m.plan_next()}><ChevronRightIcon class="size-5" /></button
		>
	</div>

	<div
		role="group"
		aria-label={m.plan_meal_plan_view()}
		class="grid w-full grid-cols-3 rounded-full bg-muted p-1 @min-[52rem]/dashboard-main:w-auto"
	>
		{#each modes as option (option.value)}
			<button
				type="button"
				aria-pressed={mode === option.value}
				class={[
					'h-9 rounded-full px-5 text-sm font-semibold transition-colors',
					mode === option.value
						? 'bg-background text-foreground shadow-sm dark:bg-foreground dark:text-background'
						: 'text-muted-foreground hover:text-foreground'
				]}
				onclick={() => onmodechange?.(option.value)}
			>
				{option.label()}
			</button>
		{/each}
	</div>
</header>

<style>
	.step {
		display: inline-grid;
		height: 2.5rem;
		min-width: 2.5rem;
		place-items: center;
		border-radius: 999px;
		transition: background-color var(--duration-quick) var(--ease-out);
	}
	.step:hover {
		background: var(--muted);
	}
</style>
