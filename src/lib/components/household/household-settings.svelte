<script lang="ts">
	import { liveQuery } from 'dexie';
	import { onMount, type Snippet } from 'svelte';
	import { uuidv7 } from 'uuidv7';

	import * as m from '$lib/paraglide/messages.js';
	import { getLocale } from '$lib/paraglide/runtime.js';
	import { recoverHousehold, requestHouseholdDeletion } from '$lib/client/billing.js';
	import {
		leaveRemoteHousehold,
		refreshRemoteHousehold
	} from '$lib/client/household-administration.js';
	import { readHouseholdPlan, type HouseholdPlan } from '$lib/client/household-plan.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import {
		deleteLocalHousehold,
		forkDetachedHouseholdSnapshot,
		updateHouseholdAppliances,
		updateHouseholdSettings
	} from '$lib/client/local/households.js';
	import type { AuthSlotRecord, HouseholdInviteRecord } from '$lib/client/local/records.js';
	import { readSyncStatus, type SyncStatus } from '$lib/client/sync/status.js';
	import { subscriptionIsOpen } from '$lib/domain/billing/capability.js';
	import { planPlaceAddress } from '$lib/domain/billing/plan-places.js';
	import { canWithdraw } from '$lib/domain/billing/withdrawal.js';
	import {
		applianceValues,
		type Appliance,
		type Household,
		type Membership,
		type Profile
	} from '$lib/domain/household/contracts.js';
	import { hasCachedPermission } from '$lib/domain/household/permissions.js';
	import { DEFAULT_STALENESS_THRESHOLD_MINUTES } from '$lib/domain/household/staleness.js';
	import { longDate, moneyText } from '$lib/components/billing/price-text.js';
	import DeleteConfirmDialog from '$lib/components/delete-confirm-dialog.svelte';
	import { intoView } from '$lib/components/into-view.js';
	import EmptyPlace from '$lib/components/empty-place.svelte';
	import { applianceLabels } from '$lib/components/household/appliance-labels.js';
	import HouseholdMembers, {
		type MemberView
	} from '$lib/components/household/household-members.svelte';
	import HouseholdSync from '$lib/components/household/household-sync.svelte';
	import HouseholdTaxonomyPreferences from '$lib/components/household/household-taxonomy-preferences.svelte';
	import PageHeader from '$lib/components/page-header.svelte';
	import SettingsFacts from '$lib/components/settings-facts.svelte';
	import SettingsGroup from '$lib/components/settings-group.svelte';
	import { signInAgainHref } from '$lib/components/sign-in-href.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as Dialog from '$lib/components/ui/dialog/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import SearchCombobox from '$lib/components/ui/search-combobox.svelte';
	import * as Select from '$lib/components/ui/select/index.js';

	const minutesPerHour = 60;
	const minutesPerDay = 24 * minutesPerHour;
	const thresholdChoices = [60, 180, 360, 720, minutesPerDay, 7 * minutesPerDay] as const;
	const duration = (value: number, unit: 'minute' | 'hour' | 'day' | 'week'): string =>
		new Intl.NumberFormat(getLocale(), { style: 'unit', unit, unitDisplay: 'long' }).format(value);
	const thresholdLabel = (minutes: number): string => {
		if (minutes % (7 * minutesPerDay) === 0) return duration(minutes / (7 * minutesPerDay), 'week');
		if (minutes % minutesPerDay === 0) return duration(minutes / minutesPerDay, 'day');
		if (minutes % minutesPerHour === 0) return duration(minutes / minutesPerHour, 'hour');
		return duration(minutes, 'minute');
	};

	const languageNames = new Intl.DisplayNames(getLocale(), {
		type: 'language',
		languageDisplay: 'standard'
	});
	/** "English (Netherlands)" for `en-NL`. Someone can type any code, so an unknown one shows as it is. */
	const languageName = (code: string): string => {
		try {
			return languageNames.of(code) ?? code;
		} catch {
			return code;
		}
	};
	const languageKeywords: Record<string, readonly string[]> = {
		en: ['english'],
		'en-US': ['english', 'us', 'usa'],
		'en-GB': ['english', 'uk', 'gb'],
		nl: ['dutch', 'nederlands'],
		'nl-NL': ['dutch', 'nederlands'],
		fr: ['french', 'français'],
		'fr-FR': ['french', 'français'],
		'fr-CA': ['french', 'canada', 'québec'],
		de: ['german', 'deutsch'],
		'de-DE': ['german', 'deutsch'],
		es: ['spanish', 'español'],
		'es-ES': ['spanish', 'español'],
		'es-MX': ['spanish', 'mexico', 'español'],
		'it-IT': ['italian', 'italiano'],
		'pt-BR': ['portuguese', 'brazil']
	};

	type ApplianceView = {
		id: string;
		appliance: Appliance;
		label: string;
		available: boolean;
		notes: string;
	};
	/** The group a result belongs to. It shows there, where the person just pressed a button. */
	type Group = 'basics' | 'appliances' | 'leaving' | 'copy';

	let {
		database,
		profileId,
		householdId,
		onexport,
		oncopy,
		notice
	}: {
		database: MaalDatabase;
		profileId: string;
		householdId: string;
		onexport?: (householdId: string) => void | Promise<void>;
		/** Called after a copy, with how many damaged meals are not in it. The copy is active by then. */
		oncopy?: (leftOutMealCount: number) => void;
		/** Shown between the header and the settings. */
		notice?: Snippet;
	} = $props();

	const id = $props.id();
	let loaded = $state(false);
	let household = $state<Household | null>(null);
	let membership = $state<Membership | null>(null);
	let members = $state<MemberView[]>([]);
	let invites = $state<HouseholdInviteRecord[]>([]);
	let profile = $state<Profile | null>(null);
	let plan = $state.raw<HouseholdPlan | null>(null);
	/** `undefined` until it is read. */
	let sync = $state.raw<SyncStatus | null>();
	let authSlot = $state<AuthSlotRecord | null>(null);
	let originDeviceId = $state<string | null>(null);
	let appliances = $state<ApplianceView[]>([]);
	let savedAppliances = $state('');
	let loadedRevision = $state<string | null>(null);
	let loadedAppliances: string | null = null;
	let name = $state('');
	let locale = $state('en-US');
	let timezone = $state('');
	let weekStartsOn = $state<'0' | '1'>('1');
	let defaultPlannedYield = $state('4');
	let preferredDinnerTime = $state('');
	let stalenessThresholdMinutes = $state(String(DEFAULT_STALENESS_THRESHOLD_MINUTES));
	let result = $state<{ group: Group; text: string; failed: boolean } | null>(null);
	let pending = $state(false);
	let leaveHouseholdOpen = $state(false);
	let forkOpen = $state(false);
	let forkName = $state('');
	let deleteHouseholdOpen = $state(false);

	const canManage = $derived(
		household?.localOnly || hasCachedPermission(membership ?? undefined, 'households:write')
	);
	const syncSignInHref = $derived(
		signInAgainHref(
			profile,
			authSlot,
			// This household can't have a plan, so the way to one is a new household.
			plan?.localOnly ? '/onboarding?new=1' : `/${planPlaceAddress('sync')}`
		)
	);
	const isDetached = $derived(membership?.status === 'detached');
	const readOnly = $derived(isDetached || !canManage);
	const activeAdminCount = $derived(
		members.filter((candidate) => candidate.status === 'active' && candidate.roleSlug === 'admin')
			.length
	);
	const canLeave = $derived(
		Boolean(
			membership &&
			membership.status === 'active' &&
			membership.source === 'workos' &&
			!membership.directoryManaged &&
			!(membership.roleSlug === 'admin' && activeAdminCount <= 1)
		)
	);
	const leaveDisabledReason = $derived(
		membership?.directoryManaged
			? m.household_leave_managed_elsewhere()
			: membership?.roleSlug === 'admin' && activeAdminCount <= 1
				? household?.deletionState === 'recoverable'
					? null
					: m.household_leave_last_manager()
				: null
	);
	/** The usual languages, and the household's own when it is another one. */
	const localeOptions = $derived(
		[...new Set([...Object.keys(languageKeywords), ...(locale ? [locale] : [])])].map((code) => ({
			value: code,
			label: languageName(code),
			keywords: [code, ...(languageKeywords[code] ?? [])]
		}))
	);
	const timezoneOptions = ['UTC', ...Intl.supportedValuesOf('timeZone')].map((timezone) => ({
		value: timezone,
		label: timezone.replaceAll('_', ' '),
		keywords: timezone.split(/[/_]/)
	}));

	/** The settings as they would be saved. */
	const settingsPatch = $derived({
		name: name.trim(),
		locale: locale.trim(),
		timezone: timezone.trim() || null,
		weekStartsOn: Number(weekStartsOn) as 0 | 1,
		defaultPlannedYield: Number(defaultPlannedYield),
		preferredDinnerTime: preferredDinnerTime || null,
		stalenessThresholdMinutes: Number(stalenessThresholdMinutes)
	});
	const settingsChanged = $derived.by(() => {
		const saved = household;
		if (!saved) return false;
		return (Object.keys(settingsPatch) as (keyof typeof settingsPatch)[]).some(
			(key) => settingsPatch[key] !== saved[key]
		);
	});
	const availableAppliances = (views: readonly ApplianceView[]): string =>
		views
			.filter(({ available }) => available)
			.map(({ appliance }) => appliance)
			.join();
	const appliancesChanged = $derived(availableAppliances(appliances) !== savedAppliances);

	// Household administration is a permitted remote action for free users (spec §2), so this
	// settings surface, and only this one, pulls the verified member and invite projection.
	const canRefresh = $derived(
		Boolean(
			household &&
			!household.localOnly &&
			membership?.source === 'workos' &&
			membership.status === 'active'
		)
	);
	let refreshing = false;
	let refreshedOnOpen = false;
	const refreshFromServer = async () => {
		if (refreshing || !canRefresh || !navigator.onLine) return;
		refreshing = true;
		try {
			await refreshRemoteHousehold(database, profileId, householdId);
		} catch {
			// Opportunistic, like a sync pull: the last verified projection stays on screen, and an
			// inactive membership has already been detached by refreshRemoteHousehold.
		} finally {
			refreshing = false;
		}
	};
	$effect(() => {
		if (!canRefresh || refreshedOnOpen) return;
		refreshedOnOpen = true;
		void refreshFromServer();
	});

	onMount(() => {
		const subscription = liveQuery(async () => {
			const [
				nextHousehold,
				nextProfile,
				nextAppliances,
				nextMembers,
				nextInvites,
				profiles,
				attributions,
				nextAuthSlot,
				device
			] = await Promise.all([
				database.households.get(householdId),
				database.profiles.get(profileId),
				database.householdAppliances.where('householdId').equals(householdId).toArray(),
				database.memberships.where('householdId').equals(householdId).toArray(),
				database.householdInvites.where('householdId').equals(householdId).toArray(),
				database.profiles.toArray(),
				database.userAttributions.toArray(),
				database.authSlots.where('profileId').equals(profileId).first(),
				database.meta.get('deviceId')
			]);
			const nextMembership = nextProfile
				? nextMembers.find(({ workosUserId }) => workosUserId === nextProfile.workosUserId)
				: undefined;
			const nextPlan = nextProfile
				? await readHouseholdPlan(database, householdId, nextProfile.workosUserId)
				: null;
			const profilesByUser = new Map(
				profiles.map((candidate) => [candidate.workosUserId, candidate])
			);
			const attributionsByUser = new Map(
				attributions.map((candidate) => [candidate.workosUserId, candidate])
			);
			return {
				household: nextHousehold ?? null,
				profile: nextProfile ?? null,
				plan: nextPlan,
				authSlot: nextAuthSlot ?? null,
				originDeviceId: typeof device?.value === 'string' ? device.value : null,
				membership: nextMembership ?? null,
				members: nextMembers
					.filter(({ status }) => status === 'active')
					.map((candidate) => {
						const local = profilesByUser.get(candidate.workosUserId);
						const attribution = attributionsByUser.get(candidate.workosUserId);
						return {
							...candidate,
							name: local?.displayName ?? attribution?.displayName ?? candidate.workosUserId,
							email: local?.email ?? attribution?.email ?? null
						};
					}),
				invites: nextInvites,
				applianceRevision: JSON.stringify(nextAppliances),
				appliances: applianceValues.map((appliance) => {
					const stored = nextAppliances.find((candidate) => candidate.appliance === appliance);
					return {
						id: stored?.id ?? uuidv7(),
						appliance,
						label: applianceLabels[appliance](),
						available: stored?.available ?? false,
						notes: stored?.notes ?? ''
					};
				})
			};
		}).subscribe((value) => {
			loaded = true;
			household = value.household;
			profile = value.profile;
			plan = value.plan;
			authSlot = value.authSlot;
			originDeviceId = value.originDeviceId;
			membership = value.membership;
			members = value.members;
			invites = value.invites;
			if (loadedAppliances !== value.applianceRevision) {
				loadedAppliances = value.applianceRevision;
				appliances = value.appliances;
				savedAppliances = availableAppliances(value.appliances);
			}
			if (
				value.household &&
				loadedRevision !== `${value.household.householdId}:${value.household.revision}`
			) {
				loadedRevision = `${value.household.householdId}:${value.household.revision}`;
				name = value.household.name;
				locale = value.household.locale;
				timezone = value.household.timezone ?? '';
				weekStartsOn = String(value.household.weekStartsOn) as '0' | '1';
				defaultPlannedYield = String(value.household.defaultPlannedYield);
				preferredDinnerTime = value.household.preferredDinnerTime ?? '';
				stalenessThresholdMinutes = String(value.household.stalenessThresholdMinutes);
			}
		});
		// Apart from the rest, because it changes with every sync.
		const syncSubscription = liveQuery(async () => {
			const owner = await database.profiles.get(profileId);
			return owner ? readSyncStatus(database, householdId, owner.workosUserId) : null;
		}).subscribe((status) => (sync = status));
		return () => {
			subscription.unsubscribe();
			syncSubscription.unsubscribe();
		};
	});

	/** Runs one action and says how it went in its own group. `action` returns the text for success. */
	const run = async (
		group: Group,
		action: () => Promise<string | void>,
		failure: string
	): Promise<void> => {
		pending = true;
		result = null;
		try {
			const text = await action();
			if (text) result = { group, text, failed: false };
		} catch {
			result = { group, text: failure, failed: true };
		} finally {
			pending = false;
		}
	};

	const saveSettings = () =>
		run(
			'basics',
			async () => {
				await updateHouseholdSettings(database, { profileId, householdId, patch: settingsPatch });
				return m.household_settings_saved();
			},
			m.household_could_not_update_household_settings()
		);

	const saveAppliances = () =>
		run(
			'appliances',
			async () => {
				await updateHouseholdAppliances(database, {
					profileId,
					householdId,
					appliances: appliances.map(({ id, appliance, available, notes }) => ({
						id,
						appliance,
						available,
						notes: notes.trim() || null
					}))
				});
				return m.household_appliances_saved();
			},
			m.household_could_not_update_appliances()
		);

	const leaveHousehold = () =>
		run(
			'leaving',
			async () => {
				await leaveRemoteHousehold(database, profileId, householdId);
				leaveHouseholdOpen = false;
			},
			m.household_could_not_leave_household()
		);

	const forkSnapshot = () =>
		run(
			'copy',
			async () => {
				// The copy becomes the active household, which replaces these settings before the call returns.
				const reportCopy = oncopy;
				const { leftOutMealCount } = await forkDetachedHouseholdSnapshot(database, {
					profileId,
					householdId,
					name: forkName
				});
				reportCopy?.(leftOutMealCount);
				forkOpen = false;
			},
			m.household_not_copied()
		);

	const deleteHousehold = () =>
		household?.localOnly
			? run(
					'leaving',
					async () => {
						await deleteLocalHousehold(database, { profileId, householdId });
						deleteHouseholdOpen = false;
					},
					m.household_not_deleted_here()
				)
			: run(
					'leaving',
					async () => {
						const refund = await requestHouseholdDeletion(database, profileId, householdId);
						deleteHouseholdOpen = false;
						return refund
							? `${m.household_deleted()} ${m.billing_refund_coming({ amount: moneyText(refund) })}`
							: m.household_deleted();
					},
					m.household_deletion_unfinished()
				);

	/** What deleting does to a plan that runs: it ends, and the money only goes back within the period. */
	const planEnds = $derived.by(() => {
		const capability = plan?.capability;
		if (!capability?.stripeStatus || !subscriptionIsOpen(capability.stripeStatus)) return null;
		if (!capability.withdrawalUntil) return m.household_delete_ends_plan();
		if (canWithdraw(capability, Date.now())) return m.billing_withdraw_explained();
		return capability.currentPeriodEnd
			? m.household_delete_not_paid_back({ date: longDate(capability.currentPeriodEnd) })
			: m.household_delete_ends_plan();
	});

	const recoverDeletion = () =>
		run(
			'leaving',
			async () => {
				await recoverHousehold(database, profileId, householdId);
				return m.household_recovered();
			},
			m.household_not_recovered()
		);

	const failureIn = (group: Group): string | null =>
		result?.group === group && result.failed ? result.text : null;
</script>

<svelte:window onfocus={() => void refreshFromServer()} ononline={() => void refreshFromServer()} />

{#snippet outcome(group: Group)}
	{#if result?.group === group}
		<p
			role={result.failed ? 'alert' : 'status'}
			class={['text-sm', result.failed ? 'text-destructive' : 'text-muted-foreground']}
			{@attach intoView}
		>
			{result.text}
		</p>
	{/if}
{/snippet}

<DeleteConfirmDialog
	bind:open={leaveHouseholdOpen}
	title={m.household_leave_household_2()}
	description={household ? m.household_leave_description({ householdName: household.name }) : ''}
	confirmLabel={m.household_leave_household()}
	busy={pending}
	error={failureIn('leaving')}
	onconfirm={leaveHousehold}
/>

<DeleteConfirmDialog
	bind:open={deleteHouseholdOpen}
	title={m.household_delete_household_2()}
	description={household?.localOnly
		? m.household_delete_here_explained()
		: [planEnds, m.household_delete_explained()].filter(Boolean).join(' ')}
	confirmLabel={m.household_delete_household()}
	confirmingLabel={household?.localOnly ? undefined : m.household_deleting()}
	busy={pending}
	error={failureIn('leaving')}
	onconfirm={deleteHousehold}
/>

<Dialog.Root bind:open={forkOpen}>
	<Dialog.Content>
		<form
			class="grid gap-5"
			onsubmit={(event) => {
				event.preventDefault();
				void forkSnapshot();
			}}
		>
			<Dialog.Title>{m.household_copy_title()}</Dialog.Title>
			<label class="grid gap-1.5 text-sm font-semibold">
				{m.household_household_name()}
				<Input bind:value={forkName} />
			</label>
			{@render outcome('copy')}
			<Dialog.Footer>
				<Button variant="ghost" onclick={() => (forkOpen = false)}>{m.settings_cancel()}</Button>
				<Button type="submit" disabled={pending}>{m.household_make_copy()}</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>

{#if household && profile && membership && sync}
	<PageHeader
		title={household.name}
		detail={readOnly ? m.household_read_only() : m.household_household_settings()}
	/>
	{@render notice?.()}
	<div class="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
		<div
			class="mx-auto grid w-full max-w-4xl gap-14 px-4 pt-6 pb-24 @min-[52rem]/dashboard-main:px-8"
		>
			{#if isDetached}
				<SettingsGroup title={m.app_household_copy()}>
					<p class="text-base text-pretty">{m.household_copy_explained()}</p>
					<div class="flex flex-wrap gap-2">
						<Button
							onclick={() => {
								result = null;
								forkName = m.household_copy_of({ name: household?.name ?? '' });
								forkOpen = true;
							}}>{m.household_make_editable_copy()}</Button
						>
						<Button variant="secondary" onclick={() => void onexport?.(householdId)}
							>{m.household_export_copy()}</Button
						>
					</div>
				</SettingsGroup>
			{/if}

			<HouseholdMembers
				{database}
				{household}
				{profile}
				{plan}
				{members}
				{invites}
				canManage={!readOnly}
			/>

			<SettingsGroup title={m.household_basic_settings()}>
				{#if readOnly}
					<SettingsFacts
						facts={[
							{
								label: m.household_language(),
								value: languageName(locale)
							},
							{ label: m.household_time_zone(), value: timezone.replaceAll('_', ' ') },
							{
								label: m.household_week_starts_on(),
								value: weekStartsOn === '0' ? m.household_sunday() : m.household_monday()
							},
							{ label: m.household_servings(), value: defaultPlannedYield },
							{ label: m.household_dinner_time(), value: preferredDinnerTime }
						]}
					/>
				{:else}
					<form
						class="grid gap-4"
						onsubmit={(event) => {
							event.preventDefault();
							void saveSettings();
						}}
					>
						<label class="grid min-w-0 gap-1.5 text-sm font-semibold">
							{m.settings_name()}
							<Input bind:value={name} maxlength={120} />
						</label>
						<div class="grid gap-x-3 gap-y-4 @min-[28rem]/group:grid-cols-2">
							<label class="grid min-w-0 gap-1.5 text-sm font-semibold">
								{m.household_language()}
								<SearchCombobox
									bind:value={locale}
									options={localeOptions}
									placeholder={m.household_select_locale()}
									searchPlaceholder={m.household_search_locales()}
									addLabel={(input) => m.household_use_custom_locale({ locale: input })}
									onadd={async (input) => {
										locale = input;
										return true;
									}}
								/>
							</label>
							<label class="grid min-w-0 gap-1.5 text-sm font-semibold">
								{m.household_time_zone()}
								<SearchCombobox
									bind:value={timezone}
									options={timezoneOptions}
									placeholder={m.household_select_timezone()}
									searchPlaceholder={m.household_search_timezones()}
								/>
							</label>
							<label class="grid min-w-0 content-end gap-1.5 text-sm font-semibold">
								{m.household_week_starts_on()}
								<Select.Root type="single" bind:value={weekStartsOn}>
									<Select.Trigger>
										{weekStartsOn === '0' ? m.household_sunday() : m.household_monday()}
									</Select.Trigger>
									<Select.Content aria-label={m.household_week_starts_on()}>
										<Select.Item value="0">{m.household_sunday()}</Select.Item>
										<Select.Item value="1">{m.household_monday()}</Select.Item>
									</Select.Content>
								</Select.Root>
							</label>
							<label class="grid min-w-0 content-end gap-1.5 text-sm font-semibold">
								{m.household_servings()}
								<Input type="number" min="1" max="24" bind:value={defaultPlannedYield} />
							</label>
							<label class="grid min-w-0 content-end gap-1.5 text-sm font-semibold">
								{m.household_dinner_time()}
								<Input type="time" bind:value={preferredDinnerTime} />
							</label>
							<label class="grid min-w-0 content-end gap-1.5 text-sm font-semibold">
								{m.household_undo_delete()}
								<Select.Root type="single" bind:value={stalenessThresholdMinutes}>
									<Select.Trigger aria-describedby={`${id}-undo-delete`}
										>{thresholdLabel(Number(stalenessThresholdMinutes))}</Select.Trigger
									>
									<Select.Content aria-label={m.household_undo_delete()}>
										{#each thresholdChoices as minutes (minutes)}
											<Select.Item value={String(minutes)}>{thresholdLabel(minutes)}</Select.Item>
										{/each}
									</Select.Content>
								</Select.Root>
							</label>
							<p
								id={`${id}-undo-delete`}
								class="-mt-2 text-sm text-pretty text-muted-foreground @min-[28rem]/group:col-start-2"
							>
								{m.household_undo_delete_help()}
							</p>
						</div>
						<div class="mt-1 flex flex-wrap items-center gap-x-4 gap-y-2">
							<Button type="submit" disabled={pending || !settingsChanged}>
								{m.household_save_household()}
							</Button>
							{@render outcome('basics')}
						</div>
					</form>
				{/if}
			</SettingsGroup>

			{#if plan && !isDetached}
				<HouseholdSync householdName={household.name} {plan} {sync} signInHref={syncSignInHref} />
			{/if}

			<SettingsGroup title={m.household_appliances()}>
				{#if readOnly}
					<p class="text-base font-medium">
						{appliances
							.filter(({ available }) => available)
							.map(({ label }) => label)
							.join(', ') || '–'}
					</p>
				{:else}
					<div class="flex flex-wrap gap-2">
						{#each appliances as appliance (appliance.appliance)}
							<label
								class={[
									'relative inline-flex h-11 cursor-pointer items-center rounded-full px-5 text-[0.9375rem] font-semibold transition-colors select-none',
									appliance.available
										? 'bg-foreground text-background'
										: 'bg-field hover:bg-field-hover'
								]}
							>
								<input type="checkbox" bind:checked={appliance.available} class="sr-only" />
								{appliance.label}
							</label>
						{/each}
					</div>
					<div class="flex flex-wrap items-center gap-x-4 gap-y-2">
						<Button disabled={pending || !appliancesChanged} onclick={() => void saveAppliances()}
							>{m.household_save_appliances()}</Button
						>
						{@render outcome('appliances')}
					</div>
				{/if}
			</SettingsGroup>

			{#if originDeviceId}
				<HouseholdTaxonomyPreferences
					{database}
					authSlotId={authSlot?.authSlotId ?? `signed-out:${profileId}`}
					{originDeviceId}
					workosUserId={profile.workosUserId}
					{householdId}
					locale={household.locale}
					canManageHousehold={!readOnly}
				/>
			{/if}

			{#if !isDetached}
				<SettingsGroup title={m.household_leave_or_delete()}>
					<div class="flex flex-wrap gap-2">
						{#if !household.localOnly}
							<Button
								variant="secondary"
								disabled={!canLeave}
								onclick={() => {
									result = null;
									leaveHouseholdOpen = true;
								}}>{m.household_leave_household()}</Button
							>
						{/if}
						{#if canManage && !household.localOnly && household.deletionState === 'recoverable'}
							<Button disabled={pending} onclick={() => void recoverDeletion()}
								>{m.household_recover()}</Button
							>
						{:else if canManage}
							<Button
								variant="destructive"
								disabled={pending}
								onclick={() => {
									result = null;
									deleteHouseholdOpen = true;
								}}>{m.household_delete_household()}</Button
							>
						{/if}
					</div>
					{#if !canLeave && leaveDisabledReason && !household.localOnly}
						<p class="max-w-prose text-sm text-pretty text-muted-foreground">
							{leaveDisabledReason}
						</p>
					{/if}
					<!-- An open dialog shows the failure itself. -->
					{#if !leaveHouseholdOpen && !deleteHouseholdOpen}{@render outcome('leaving')}{/if}
				</SettingsGroup>
			{/if}
		</div>
	</div>
{:else if loaded && sync !== undefined}
	<PageHeader title={m.app_household()} />
	<div class="grid min-h-0 flex-1 place-items-center overflow-y-auto pb-20">
		<EmptyPlace title={m.household_no_household_found()} />
	</div>
{/if}
