<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import * as m from '$lib/paraglide/messages';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// The least access is chosen until the person picks more. One household leaves nothing to pick.
	const access = $derived(form?.access ?? data.access[0]);
	const chosenHouseholds = $derived(
		form?.householdIds ?? (data.households.length === 1 ? [data.households[0].id] : [])
	);
	const accessText = {
		read: { label: m.connect_read_only, description: m.connect_read_only_description },
		full: { label: m.settings_full_access, description: m.connect_full_access_description }
	};
	const destination = $derived(
		data.destination.kind === 'app'
			? m.connect_returns_to_app({ scheme: data.destination.scheme })
			: data.destination.kind === 'computer'
				? m.connect_returns_to_computer({ host: data.destination.host })
				: m.connect_returns_to_website({ host: data.destination.host })
	);
	const choiceClass =
		'flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-ring';
	// The browser's own controls. The whole row shows focus, so the control needs no ring of its own.
	const inputClass =
		'size-4 shrink-0 appearance-auto accent-primary focus:ring-0 focus:ring-offset-0';
</script>

<svelte:head>
	<title>{m.connect_title({ client: data.clientName })} · Maal</title>
	<!-- A double click must not replace the way back to the agent with "already answered". -->
	<script>
		let submittedAt = -Infinity;
		addEventListener('submit', (event) => {
			if (event.timeStamp - submittedAt < 1000) event.preventDefault();
			else submittedAt = event.timeStamp;
		});
	</script>
</svelte:head>

<header class="grid gap-2">
	<h1 class="text-2xl font-semibold tracking-tight text-balance wrap-anywhere">
		{m.connect_heading({ client: data.clientName })}
	</h1>
	<p class="text-sm text-pretty wrap-anywhere">
		{#if data.publisher}{m.connect_published_by({ publisher: data.publisher })}{/if}
		{destination}
	</p>
	<p class="text-sm text-muted-foreground wrap-anywhere">
		{m.connect_signed_in_as({ email: data.email })}
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
		<a class="underline underline-offset-4" href={data.switchAccountHref}
			>{m.connect_use_another_account()}</a
		>
	</p>
</header>

<form method="post" action="?/connect" class="grid gap-6">
	{#if data.blocked === null}
		{#if form?.problem}
			<p id="connect-problem" class="text-sm text-destructive" role="alert">{form.problem}</p>
		{/if}
		<fieldset aria-describedby={form?.problem ? 'connect-problem' : undefined}>
			<legend class="mb-2 text-sm font-medium">{m.settings_households()}</legend>
			<div class="divide-y rounded-lg border bg-card">
				{#each data.households as household (household.id)}
					<label class={choiceClass}>
						<input
							type="checkbox"
							name="household"
							value={household.id}
							checked={chosenHouseholds.includes(household.id)}
							class={inputClass}
						/>
						<span class="text-sm wrap-anywhere">{household.name}</span>
					</label>
				{/each}
			</div>
		</fieldset>
		<fieldset>
			<legend class="mb-2 text-sm font-medium">{m.connect_access()}</legend>
			<div class="divide-y rounded-lg border bg-card">
				{#each data.access as level (level)}
					<label class={choiceClass}>
						<input
							type="radio"
							name="access"
							value={level}
							checked={level === access}
							class={inputClass}
						/>
						<span class="grid text-sm">
							{accessText[level].label()}
							<span class="text-muted-foreground">{accessText[level].description()}</span>
						</span>
					</label>
				{/each}
			</div>
		</fieldset>
	{:else}
		<p class="text-sm text-pretty">
			{data.blocked === 'no-plan' ? m.connect_needs_plan() : m.connect_account_deletion()}
		</p>
	{/if}
	<div class="flex flex-wrap gap-3">
		{#if data.blocked === null}
			<Button type="submit" class="min-h-11 px-5 text-sm">{m.connect_button()}</Button>
		{:else if data.blocked === 'no-plan'}
			<Button href="/subscribe" class="min-h-11 px-5 text-sm">{m.connect_see_plans()}</Button>
		{:else}
			<Button href="/settings/account" class="min-h-11 px-5 text-sm">
				{m.connect_open_account_settings()}
			</Button>
		{/if}
		<Button type="submit" variant="outline" formaction="?/cancel" class="min-h-11 px-5 text-sm">
			{m.settings_cancel()}
		</Button>
	</div>
</form>
