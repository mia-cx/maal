<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import * as m from '$lib/paraglide/messages';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const asked = $derived(form !== null && 'asked' in form);
	const days = $derived(form !== null && 'days' in form ? (form.days ?? 0) : 0);
	const full = $derived((form !== null && 'full' in form) || (!data.open && !asked));
	const problem = $derived(form !== null && 'problem' in form ? form.problem : null);
	const invitation = $derived(
		data.household
			? data.inviterName === null
				? m.invite_to_household()
				: m.invite_to_household_by({ name: data.inviterName })
			: data.inviterName === null
				? m.invite_to_maal()
				: m.invite_to_maal_by({ name: data.inviterName })
	);
	const heading = $derived(
		asked ? m.invite_check_email() : full ? m.invite_link_full() : invitation
	);
</script>

<svelte:head><title>{invitation}</title></svelte:head>

<header class="grid gap-3">
	<h1 class="text-3xl leading-tight tracking-tight text-balance wrap-anywhere">{heading}</h1>
	{#if asked}
		<p class="text-pretty wrap-anywhere">
			{m.invite_email_sent({ email: form?.email ?? '' })}
			{days === 0
				? m.invite_email_works_today()
				: days === 1
					? m.invite_email_works_one_day()
					: m.invite_email_works_days({ days })}
		</p>
	{/if}
</header>

{#if !asked && !full}
	<form method="post" class="grid gap-3">
		<label class="grid gap-1.5 text-sm font-semibold">
			{m.invite_email()}
			<Input
				type="email"
				name="email"
				value={form?.email ?? ''}
				required
				maxlength={254}
				autocomplete="email"
				aria-invalid={problem ? 'true' : undefined}
				aria-describedby={problem ? 'invite-problem' : undefined}
			/>
		</label>
		{#if problem}
			<p id="invite-problem" class="text-sm text-destructive" role="alert">{problem}</p>
		{/if}
		<Button type="submit">{m.invite_email_me_a_link()}</Button>
	</form>
{/if}

<p class="flex flex-wrap items-center gap-x-4 gap-y-2">
	{m.invite_have_account()}
	<Button variant="secondary" href={data.signInHref}>{m.app_sign_in()}</Button>
</p>
