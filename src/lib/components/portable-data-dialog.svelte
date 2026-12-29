<script lang="ts">
	import DownloadIcon from '@lucide/svelte/icons/download';
	import UploadIcon from '@lucide/svelte/icons/upload';

	import { decodePortableArchive } from '$lib/client/portability/archive.js';
	import { downloadPortableArchive, exportedMessage } from '$lib/client/portability/download.js';
	import {
		bulkResolutions,
		changedBetween,
		commitPortableImport,
		planPortableImport,
		type ImportResolution,
		type PortableImportPlan,
		type PortableImportStore
	} from '$lib/client/portability/import.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import { PortableArchiveError } from '$lib/domain/contracts/errors.js';
	import type { PortableArchive } from '$lib/domain/portability/schema.js';
	import { intoView } from '$lib/components/into-view.js';
	import { Button, buttonVariants } from '$lib/components/ui/button/index.js';
	import * as Dialog from '$lib/components/ui/dialog/index.js';
	import * as NativeSelect from '$lib/components/ui/native-select/index.js';
	import * as m from '$lib/paraglide/messages.js';

	let {
		database,
		profileId,
		open = $bindable(false)
	}: { database: MaalDatabase; profileId: string | null; open?: boolean } = $props();

	let archive = $state.raw<PortableArchive | null>(null);
	let plan = $state.raw<PortableImportPlan | null>(null);
	let resolutions = $state<Record<string, ImportResolution>>({});
	let fileName = $state('');
	let pending = $state(false);
	/** Nobody can choose while an import is being saved. */
	let saving = $state(false);
	let message = $state('');
	let failed = $state(false);

	const totalWrites = $derived(
		plan ? Object.values(plan.summary).reduce((total, count) => total + count, 0) : 0
	);
	const records = $derived(
		totalWrites === 1 ? m.data_record() : m.data_records({ count: totalWrites })
	);
	const canCopyAny = $derived(
		plan?.collisions.some(({ allowedResolutions }) =>
			allowedResolutions.includes('import-as-copy')
		) ?? false
	);

	const recordKind: Record<PortableImportStore, () => string> = {
		households: m.app_household,
		memberships: m.data_kind_membership,
		householdAppliances: m.data_kind_appliance,
		recipes: m.data_kind_recipe,
		recipeVersions: m.data_kind_recipe_version,
		meals: m.data_kind_meal,
		mealCheckIns: m.data_kind_check_in,
		groceryMarks: m.data_kind_grocery,
		groceryItems: m.data_kind_grocery,
		pantryItems: m.data_kind_pantry,
		pictures: m.menu_picture,
		userAttributions: m.data_kind_person,
		foods: m.household_food,
		foodAliases: m.data_kind_food_name,
		foodWeights: m.data_kind_food_weight,
		units: m.household_unit,
		unitAliases: m.data_kind_unit_name,
		userFoodPreferences: m.data_kind_food_preference,
		userFoodDisplayPreferences: m.data_kind_food_name,
		householdFoodDisplayPreferences: m.data_kind_food_name,
		userUnitDisplayPreferences: m.data_kind_unit_preference,
		householdUnitDisplayPreferences: m.data_kind_unit_preference,
		remoteProjectionMeta: m.data_kind_sync_record
	};

	const archiveErrors: Partial<Record<PortableArchiveError['code'], () => string>> = {
		unsupported_version: m.data_newer_version,
		resource_limit: m.data_too_large,
		invalid_zip: m.data_damaged,
		invalid_content: m.data_damaged,
		commit_failed: m.data_not_saved
	};
	const errorMessage = (error: unknown): string =>
		(
			(error instanceof PortableArchiveError && archiveErrors[error.code]) ||
			m.app_request_failed
		)();

	const exportData = async () => {
		if (!profileId) return;
		pending = true;
		message = '';
		failed = false;
		try {
			message = exportedMessage(await downloadPortableArchive(database, profileId));
		} catch (error) {
			failed = true;
			message = errorMessage(error);
		} finally {
			pending = false;
		}
	};

	/** The choices that the plan on screen was made with. */
	let planned: Record<string, ImportResolution> = {};
	let lastRequest = 0;

	/**
	 * Plans with the current choices. When that fails, the choices of the plan on screen come back.
	 * Someone can choose again before a plan is ready, and then only the last one counts.
	 */
	const makePlan = async (chosenArchive: PortableArchive) => {
		if (!profileId) return;
		const request = ++lastRequest;
		const choices = resolutions;
		pending = true;
		message = '';
		failed = false;
		try {
			const next = await planPortableImport(database, chosenArchive, profileId, choices);
			// A choice for one record also plans the others again, with whatever is here by now.
			const changed = plan !== null && (await changedBetween(database, plan, next));
			if (request !== lastRequest) return;
			plan = next;
			planned = choices;
			if (changed) message = m.data_changed_meanwhile();
		} catch (error) {
			if (request !== lastRequest) return;
			resolutions = planned;
			failed = true;
			message = errorMessage(error);
		} finally {
			if (request === lastRequest) pending = false;
		}
	};

	const chooseFile = async (event: Event) => {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;
		pending = true;
		message = '';
		failed = false;
		archive = null;
		plan = null;
		resolutions = {};
		planned = {};
		fileName = file.name;
		try {
			archive = await decodePortableArchive(file);
			await makePlan(archive);
		} catch (error) {
			failed = true;
			message = errorMessage(error);
		} finally {
			pending = false;
			input.value = '';
		}
	};

	const resolveCollisions = async (chosen: Record<string, ImportResolution>) => {
		if (!archive) return;
		resolutions = { ...resolutions, ...chosen };
		await makePlan(archive);
	};

	const resolveAll = async (resolution: ImportResolution) => {
		if (plan) await resolveCollisions(bulkResolutions(plan.collisions, resolution));
	};

	const importData = async () => {
		const chosenArchive = archive;
		if (!plan || !chosenArchive || pending || plan.unresolvedCollisionIds.length > 0) return;
		pending = true;
		saving = true;
		message = '';
		failed = false;
		try {
			await commitPortableImport(database, plan);
			message = m.data_imported({ records, file: fileName });
			archive = null;
			plan = null;
			resolutions = {};
		} catch (error) {
			if (error instanceof PortableArchiveError && error.code === 'changed_since_plan') {
				await makePlan(chosenArchive);
				if (!failed) message = m.data_changed_meanwhile();
				return;
			}
			failed = true;
			message = errorMessage(error);
		} finally {
			pending = false;
			saving = false;
		}
	};
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="gap-8 sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>{m.data_title()}</Dialog.Title>
			<Dialog.Description>{m.data_explained()}</Dialog.Description>
		</Dialog.Header>

		<section class="grid gap-3">
			<h3 class="text-lg">{m.data_export()}</h3>
			<Button
				variant="secondary"
				class="justify-self-start"
				disabled={pending || !profileId}
				onclick={() => void exportData()}
			>
				<DownloadIcon />
				{m.data_export_archive()}
			</Button>
		</section>

		<section class="grid gap-3">
			<h3 class="text-lg">{m.data_import()}</h3>
			<label
				class={[
					buttonVariants({ variant: 'secondary' }),
					'justify-self-start has-disabled:pointer-events-none has-disabled:text-muted-foreground'
				]}
			>
				<UploadIcon />
				{m.data_choose_archive()}
				<input
					class="sr-only"
					type="file"
					accept=".zip,application/zip"
					disabled={pending || !profileId}
					onchange={(event) => void chooseFile(event)}
				/>
			</label>

			{#if plan}
				<div class="grid gap-1 text-sm leading-relaxed">
					<p class="break-words">
						<span class="font-semibold">{fileName}</span> · {m.data_ready({ records })}
					</p>
					{#each plan.warnings as warning, warningIndex (warningIndex)}
						<p class="text-muted-foreground">{warning}</p>
					{/each}
				</div>

				{#if plan.collisions.length > 0}
					<div class="grid gap-3 pt-3">
						<h4 class="text-base">{m.data_matching()}</h4>
						<div class="flex flex-wrap gap-2">
							<Button
								size="sm"
								variant="secondary"
								disabled={pending}
								onclick={() => void resolveAll('keep-local')}>{m.data_keep_all()}</Button
							>
							<Button
								size="sm"
								variant="secondary"
								disabled={pending}
								onclick={() => void resolveAll('replace')}>{m.data_replace_all()}</Button
							>
							{#if canCopyAny}
								<Button
									size="sm"
									variant="secondary"
									disabled={pending}
									onclick={() => void resolveAll('import-as-copy')}>{m.data_copy_all()}</Button
								>
							{/if}
						</div>
						{#each plan.collisions as collision (collision.collisionId)}
							{@const kind = recordKind[collision.store]()}
							<div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
								<div class="grid min-w-0 flex-[1_1_7rem] leading-snug">
									<p class="font-medium">
										{collision.label || kind}
									</p>
									<p class="text-sm text-muted-foreground">
										{kind} · {collision.kind === 'primary-id'
											? m.data_same_id()
											: m.data_same_name()}
									</p>
								</div>
								<NativeSelect.Root
									class="w-44 max-w-full"
									aria-label={m.data_what_to_do({ name: collision.label || kind })}
									value={resolutions[collision.collisionId] ?? ''}
									disabled={saving}
									onchange={(event) =>
										void resolveCollisions({
											[collision.collisionId]: (event.currentTarget as HTMLSelectElement)
												.value as ImportResolution
										})}
								>
									<option value="" disabled>{m.data_choose()}</option>
									{#if collision.allowedResolutions.includes('keep-local')}
										<option value="keep-local">{m.data_keep()}</option>
									{/if}
									{#if collision.allowedResolutions.includes('replace')}
										<option value="replace">{m.data_replace()}</option>
									{/if}
									{#if collision.allowedResolutions.includes('import-as-copy')}
										<option value="import-as-copy">{m.data_copy()}</option>
									{/if}
								</NativeSelect.Root>
							</div>
						{/each}
					</div>
				{/if}

				<Button
					class="mt-2 justify-self-start"
					disabled={pending || plan.unresolvedCollisionIds.length > 0}
					onclick={() => void importData()}
				>
					{m.data_import_records({ records })}
				</Button>
			{/if}
		</section>

		{#if message}
			<p class={['break-words', failed && 'text-destructive']} role="status" {@attach intoView}>
				{message}
			</p>
		{/if}
	</Dialog.Content>
</Dialog.Root>
