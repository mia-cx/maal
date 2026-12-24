<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import ChevronLeftIcon from '@lucide/svelte/icons/chevron-left';
	import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
	import * as Sidebar from '$lib/components/ui/sidebar';
	import { cn } from '$lib/utils.js';
	import type { ScheduleMode } from './schedule-types';

	let {
		mode,
		periodLabel = '',
		isCurrentPeriod = false,
		showDateControls = true,
		showStepControls = true,
		onmodechange,
		onprevious,
		onnext,
		ontoday
	}: {
		mode: ScheduleMode;
		periodLabel?: string;
		isCurrentPeriod?: boolean;
		showDateControls?: boolean;
		showStepControls?: boolean;
		onmodechange?: (mode: ScheduleMode) => void;
		onprevious?: () => void;
		onnext?: () => void;
		ontoday?: () => void;
	} = $props();

	const modes: { value: ScheduleMode; label: () => string }[] = [
		{ value: 'daily', label: m.plan_day },
		{ value: 'multi-day', label: m.plan_multi_day },
		{ value: 'monthly', label: m.plan_month }
	];
</script>

<header
	class="sticky top-0 z-40 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border/80 bg-background/95 px-3 backdrop-blur-md md:px-4"
>
	<div class="flex min-w-0 items-center gap-2.5 text-foreground">
		<div class="flex size-9 shrink-0 items-center justify-center">
			<Sidebar.Trigger class="size-8 rounded-lg hover:bg-surface-subtle" />
		</div>
		{#if periodLabel}
			<div class="hidden min-w-0 items-center gap-2 sm:flex">
				{#if isCurrentPeriod}
					<span aria-hidden="true" class="size-2 shrink-0 rounded-full bg-[var(--brand-salmon)]"
					></span>
				{/if}
				<p
					class="font-display truncate text-[0.95rem] font-semibold tracking-[-0.02em] text-foreground"
				>
					{periodLabel}
				</p>
			</div>
		{/if}
	</div>

	<div
		role="group"
		aria-label={m.plan_meal_plan_view()}
		class="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-border/70 bg-surface-subtle p-0.5"
	>
		{#each modes as option (option.value)}
			{@const active = mode === option.value}
			<button
				type="button"
				aria-pressed={active}
				onclick={() => onmodechange?.(option.value)}
				class={cn(
					'h-7 rounded-full px-3 text-xs font-medium transition-[background-color,color,box-shadow] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)]',
					active
						? 'bg-card font-semibold text-foreground shadow-[var(--card-shadow)]'
						: 'text-muted-foreground hover:text-foreground'
				)}
			>
				{option.label()}
			</button>
		{/each}
	</div>

	<div class="flex shrink-0 items-center justify-end">
		{#if showDateControls}
			<div class="hidden items-center gap-1 md:flex">
				{#if showStepControls}
					<button
						type="button"
						onclick={onprevious}
						aria-label={m.plan_previous()}
						class="inline-flex size-8 items-center justify-center rounded-full border border-border/80 bg-background text-muted-foreground transition-[background-color,color,border-color] duration-[var(--duration-quick)] hover:border-foreground/20 hover:bg-surface-subtle hover:text-foreground"
					>
						<ChevronLeftIcon class="size-4" />
					</button>
				{/if}
				<button
					type="button"
					onclick={ontoday}
					class="inline-flex h-8 items-center gap-1.5 rounded-full border border-border/80 bg-background px-3.5 text-xs font-semibold text-foreground transition-[background-color,border-color] duration-[var(--duration-quick)] hover:border-foreground/20 hover:bg-surface-subtle"
				>
					{#if !isCurrentPeriod}
						<span aria-hidden="true" class="size-1.5 rounded-full bg-[var(--brand-salmon)]"></span>
					{/if}
					{m.plan_today()}
				</button>
				{#if showStepControls}
					<button
						type="button"
						onclick={onnext}
						aria-label={m.plan_next()}
						class="inline-flex size-8 items-center justify-center rounded-full border border-border/80 bg-background text-muted-foreground transition-[background-color,color,border-color] duration-[var(--duration-quick)] hover:border-foreground/20 hover:bg-surface-subtle hover:text-foreground"
					>
						<ChevronRightIcon class="size-4" />
					</button>
				{/if}
			</div>
		{/if}
	</div>
</header>

{#if showDateControls}
	<button
		type="button"
		onclick={ontoday}
		class="fixed bottom-[calc(env(safe-area-inset-bottom)+1rem)] left-[calc(env(safe-area-inset-left)+1rem)] z-[45] inline-flex h-9 items-center gap-1.5 rounded-full border border-border bg-card px-4 text-xs font-semibold text-foreground shadow-md transition-transform duration-[var(--duration-quick)] active:scale-95 md:hidden"
	>
		<span aria-hidden="true" class="size-1.5 rounded-full bg-[var(--brand-salmon)]"></span>
		{m.plan_today()}
	</button>
{/if}
