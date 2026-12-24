<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { ChevronLeft, ChevronRight } from '@lucide/svelte';
	import * as Sidebar from '$lib/components/ui/sidebar';
	import type { ScheduleMode } from './schedule-types';

	let {
		mode,
		date,
		showDateControls = true,
		showStepControls = true,
		onmodechange,
		onprevious,
		onnext,
		ontoday
	}: {
		date: Date;
		mode: ScheduleMode;
		showDateControls?: boolean;
		showStepControls?: boolean;
		onmodechange?: (mode: ScheduleMode) => void;
		onprevious?: () => void;
		onnext?: () => void;
		ontoday?: () => void;
	} = $props();
	const views = [
		['daily', m.plan_day()],
		['multi-day', m.plan_multi_day()],
		['monthly', m.plan_month()]
	] as const;
	const month = new Intl.DateTimeFormat('en', { month: 'long' });
</script>

<header>
	<Sidebar.Trigger class="size-10 shrink-0" />
	<h1>{month.format(date)} <span>{date.getFullYear()}</span></h1>
	{#if showDateControls}
		<div class="dates">
			{#if showStepControls}<button onclick={onprevious} aria-label={m.plan_previous()}
					><ChevronLeft size={18} /></button
				>{/if}
			<button class="today" onclick={ontoday}>{m.plan_today()}</button>
			{#if showStepControls}<button onclick={onnext} aria-label={m.plan_next()}
					><ChevronRight size={18} /></button
				>{/if}
		</div>
	{/if}
	<div class="views" role="group" aria-label={m.plan_meal_plan_view()}>
		{#each views as [value, label] (value)}
			<button aria-pressed={mode === value} onclick={() => onmodechange?.(value)}>{label}</button>
		{/each}
	</div>
</header>

<style>
	header,
	.views,
	.dates {
		display: flex;
		align-items: center;
	}
	header {
		gap: 1rem;
		flex-wrap: wrap;
		padding: 1.35rem 1.5rem;
		border-bottom: 1px solid var(--border);
		font: 800 0.94rem var(--planner-font);
	}
	h1 {
		font-size: clamp(1.5rem, 2.1vw, 2rem);
		letter-spacing: -0.055em;
		line-height: 1.1;
		min-width: 7.8em;
	}
	h1 span {
		color: var(--muted-foreground);
		font-weight: 500;
	}
	button {
		display: grid;
		place-items: center;
		min-height: 2.4rem;
		min-width: 2.4rem;
		border-radius: 100px;
	}
	button:hover,
	.views {
		background: var(--muted);
	}
	.today {
		padding: 0 1rem;
		border: 1px solid var(--border);
	}
	.views {
		margin-left: auto;
		border-radius: 100px;
		padding: 4px;
	}
	.views button {
		padding: 0 1.25rem;
		color: var(--muted-foreground);
	}
	.views button:hover {
		color: var(--foreground);
	}
	.views button[aria-pressed='true'] {
		background: var(--foreground);
		color: var(--background);
	}
	@container dashboard-main (width < 56rem) {
		header {
			padding: 0.75rem;
			gap: 0.45rem;
		}
		h1 {
			font-size: 1.3rem;
			min-width: 0;
		}
		.views button {
			padding: 0 0.8rem;
		}
	}
	@container dashboard-main (width < 43rem) {
		.dates {
			margin-left: auto;
		}
		.views {
			width: 100%;
		}
		.views button {
			flex: 1;
			white-space: nowrap;
			padding: 0 0.4rem;
		}
		.today {
			padding: 0 0.6rem;
		}
		h1 {
			font-size: clamp(1rem, 5.1vw, 1.35rem);
		}
	}
	@container dashboard-main (width < 23rem) {
		h1 span {
			display: none;
		}
	}
</style>
