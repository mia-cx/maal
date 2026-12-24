<script lang="ts">
	import MealPlanCard from '$lib/components/dashboard/meal-plan-card.svelte';
	import type { Meal } from '$lib/components/dashboard/schedule-types';

	const cooks = ['Maya', 'Sam', 'Unassigned'] as const;
	let assignedCook = $state<(typeof cooks)[number]>('Maya');

	const sharedMeal = $derived<Meal>({
		id: 'scene5-shared-pasta',
		title: 'Lemon herb pasta',
		date: '2026-12-26',
		time: '18:30',
		prepTimeMinutes: 10,
		cookTimeMinutes: 20,
		familiarity: 'safe',
		description: assignedCook === 'Unassigned' ? 'No cook assigned yet.' : `Cook: ${assignedCook}`
	});
</script>

<section
	data-scroll-scene="household-mcp"
	class="collab-scene border-t border-border/70 bg-surface-subtle/45"
>
	<div class="mx-auto max-w-7xl px-5 py-20 md:px-8 lg:py-28">
		<div class="max-w-2xl space-y-4">
			<h2 class="text-3xl leading-[1.08] tracking-[-0.03em] text-foreground sm:text-4xl">
				Sync one household, or let your assistant help plan.
			</h2>
			<p class="text-base leading-relaxed text-muted-foreground">
				Planning on one device is free and local. Add a household subscription when more than one
				person shares the kitchen, or when you want an LLM connected over MCP with scoped keys.
			</p>
		</div>

		<div class="mt-12 grid gap-8 md:grid-cols-2 lg:gap-12">
			<div class="collab-left flex flex-col justify-between gap-6 border-t border-border pt-6">
				<div class="space-y-3">
					<h3 class="text-xl tracking-[-0.02em] text-foreground">Shared household schedule</h3>
					<p class="text-sm leading-relaxed text-muted-foreground">
						Everyone in the household sees the same planned week, check-ins, and who is cooking
						tonight. Edits queue locally offline and sync when the connection returns.
					</p>
				</div>

				<div class="space-y-4">
					<div class="flex flex-wrap items-center gap-2">
						<span class="text-xs font-medium text-muted-foreground">Cook tonight:</span>
						{#each cooks as cook (cook)}
							<button
								type="button"
								onclick={() => (assignedCook = cook)}
								class={[
									'h-7 rounded-full border px-3 text-xs font-semibold transition-colors duration-[var(--duration-quick)]',
									assignedCook === cook
										? 'border-[var(--brand-salmon)] bg-[var(--brand-salmon)] text-white'
										: 'border-border bg-background text-foreground hover:border-foreground/30'
								]}
							>
								{cook}
							</button>
						{/each}
					</div>

					<MealPlanCard meal={sharedMeal} density="detail" />
				</div>
			</div>

			<div class="collab-right flex flex-col justify-between gap-6 border-t border-border pt-6">
				<div class="space-y-3">
					<h3 class="text-xl tracking-[-0.02em] text-foreground">Authenticated MCP server</h3>
					<p class="text-sm leading-relaxed text-muted-foreground">
						Issue scoped keys for your household so an assistant can read your recipes, check what
						is already on the calendar, and add meals to the pool without full account access.
					</p>
				</div>

				<div
					class="overflow-x-auto rounded-xl border border-border bg-card p-4 font-mono text-xs leading-relaxed text-foreground shadow-[var(--card-shadow)]"
				>
					<p class="text-muted-foreground">POST /mcp · Bearer maal_scoped_key</p>
					<pre class="mt-2 whitespace-pre-wrap text-foreground"><code
							>{`{
  "tool": "plan_meal",
  "arguments": {
    "recipe": "Lemon herb pasta",
    "date": "2026-12-26",
    "cook": "${assignedCook}"
  }
}`}</code
						></pre>
				</div>
			</div>
		</div>
	</div>
</section>

<style>
	.collab-scene {
		--p: 0.5;
	}

	@media (min-width: 48rem) and (prefers-reduced-motion: no-preference) {
		.collab-left {
			transform: translate3d(0, calc((0.5 - var(--p)) * 22px), 0);
			will-change: transform;
		}
		.collab-right {
			transform: translate3d(0, calc((var(--p) - 0.5) * 22px), 0);
			will-change: transform;
		}
	}
</style>
