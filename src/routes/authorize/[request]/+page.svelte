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
		'flex min-h-11 cursor-pointer items-center gap-3 rounded-control bg-field px-4 py-2.5 leading-snug transition-colors hover:bg-field-hover';
	// The browser's own controls, because this page runs without scripts.
	const inputClass =
		'size-5 shrink-0 appearance-auto accent-foreground focus:ring-0 focus:ring-offset-0';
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

<header class="grid gap-3">
	<h1 class="text-3xl leading-tight tracking-tight text-balance wrap-anywhere">
		{m.connect_heading({ client: data.clientName })}
	</h1>
	<p class="text-pretty wrap-anywhere">
		{#if data.publisher}{m.connect_published_by({ publisher: data.publisher })}{/if}
		{destination}
	</p>
	<p class="text-muted-foreground wrap-anywhere">
		{m.connect_signed_in_as({ email: data.email })}
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
		<a class="touch-target underline underline-offset-4" href={data.switchAccountHref}
			>{m.connect_use_another_account()}</a
		>
	</p>
</header>

<form method="post" action="?/connect" class="grid gap-8">
	{#if data.blocked === null}
		{#if form?.problem}
			<p id="connect-problem" class="text-destructive" role="alert">{form.problem}</p>
		{/if}
		<fieldset aria-describedby={form?.problem ? 'connect-problem' : undefined}>
			<legend class="mb-3 font-display text-lg font-bold">{m.settings_households()}</legend>
			<div class="grid gap-2">
				{#each data.households as household (household.id)}
					<label class={choiceClass}>
						<input
							type="checkbox"
							name="household"
							value={household.id}
							checked={chosenHouseholds.includes(household.id)}
							class={inputClass}
						/>
						<span class="font-medium wrap-anywhere">{household.name}</span>
					</label>
				{/each}
			</div>
		</fieldset>
		<fieldset>
			<legend class="mb-3 font-display text-lg font-bold">{m.connect_access()}</legend>
			<div class="grid gap-2">
				{#each data.access as level (level)}
					<label class={choiceClass}>
						<input
							type="radio"
							name="access"
							value={level}
							checked={level === access}
							class={inputClass}
						/>
						<span class="grid gap-0.5">
							<span class="font-medium">{accessText[level].label()}</span>
							<span class="text-sm text-muted-foreground">{accessText[level].description()}</span>
						</span>
					</label>
				{/each}
			</div>
		</fieldset>
	{:else}
		<p class="text-pretty">
			{data.blocked === 'no-plan' ? m.connect_needs_plan() : m.connect_account_deletion()}
		</p>
	{/if}
	<div class="flex flex-wrap gap-2">
		{#if data.blocked === null}
			<Button type="submit">{m.connect_button()}</Button>
		{:else if data.blocked === 'no-plan'}
			<Button href="/subscribe">{m.connect_see_plans()}</Button>
		{:else}
			<Button href="/settings/account">{m.connect_open_account_settings()}</Button>
		{/if}
		<Button type="submit" variant="secondary" formaction="?/cancel">{m.settings_cancel()}</Button>
	</div>
</form>
