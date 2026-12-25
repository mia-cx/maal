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
		onmodechange,
		onprevious,
		onnext,
		ontoday
	}: {
		mode: ScheduleMode;
		heading: ScheduleHeading;
		showStepControls?: boolean;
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
	<Sidebar.Trigger />
	<!-- As wide as the row leaves beside three buttons, so that the views start the next row. -->
	<h1
		class="@container flex min-w-0 flex-[1_1_max(8rem,100%-10rem)] items-baseline @min-[52rem]/dashboard-main:flex-1 gap-2.5 whitespace-nowrap [--title:min(1.5rem,11vw)] @min-[52rem]/dashboard-main:[--title:1.75rem]"
	>
		<!-- A long name, such as "La semaine prochaine", gets smaller letters where it wouldn't fit. -->
		<span
			class="shrink-0 text-[min(var(--title),100cqw/(var(--letters)*0.54))] leading-tight tracking-tight"
			style:--letters={heading.title.length}>{heading.title}</span
		>
		<span
			class="hidden min-w-0 truncate text-base font-medium text-muted-foreground @min-[36rem]/dashboard-main:block"
			>{heading.detail}</span
		>
	</h1>

	<!-- In a narrow window, "Today" stands beside the views, so that the title keeps its room. -->
	<div
		class="contents @min-[52rem]/dashboard-main:order-last @min-[52rem]/dashboard-main:flex @min-[52rem]/dashboard-main:shrink-0 @min-[52rem]/dashboard-main:items-center"
	>
		<button
			type="button"
			class="step"
			class:invisible={!showStepControls}
			onclick={onprevious}
			aria-label={m.plan_previous()}><ChevronLeftIcon class="size-5" /></button
		>
		<button
			type="button"
			class="step order-2 px-3 text-sm font-semibold @min-[52rem]/dashboard-main:order-none"
			onclick={ontoday}>{m.plan_today()}</button
		>
		<button
			type="button"
			class="step -ml-3 @min-[52rem]/dashboard-main:ml-0"
			class:invisible={!showStepControls}
			onclick={onnext}
			aria-label={m.plan_next()}><ChevronRightIcon class="size-5" /></button
		>
	</div>

	<div
		role="group"
		aria-label={m.plan_meal_plan_view()}
		class="order-1 grid flex-[1_1_12rem] grid-cols-3 rounded-full bg-muted p-1 @min-[52rem]/dashboard-main:order-none @min-[52rem]/dashboard-main:flex-none"
	>
		{#each modes as option (option.value)}
			<button
				type="button"
				aria-pressed={mode === option.value}
				class={[
					'touch-target h-9 min-w-0 rounded-full text-sm @min-[52rem]/dashboard-main:px-5 font-semibold transition-colors',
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
		height: 2.75rem;
		min-width: 2.75rem;
		place-items: center;
		border-radius: 999px;
		transition: background-color var(--duration-quick) var(--ease-out);
	}
	.step:hover {
		background: var(--muted);
	}
</style>
