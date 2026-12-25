<script lang="ts">
	import DownloadIcon from '@lucide/svelte/icons/download';
	import UploadIcon from '@lucide/svelte/icons/upload';

	import { decodePortableArchive } from '$lib/client/portability/archive.js';
	import { downloadPortableArchive, exportedMessage } from '$lib/client/portability/download.js';
	import {
		bulkResolutions,
		commitPortableImport,
		planPortableImport,
		type ImportResolution,
		type PortableImportPlan,
		type PortableImportStore
	} from '$lib/client/portability/import.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import type { PortableArchive } from '$lib/domain/portability/schema.js';
	import { intoView } from '$lib/components/into-view.js';
	import { Button, buttonVariants } from '$lib/components/ui/button/index.js';
	import * as Dialog from '$lib/components/ui/dialog/index.js';
	import * as NativeSelect from '$lib/components/ui/native-select/index.js';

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
	let message = $state('');
	let failed = $state(false);

	const totalWrites = $derived(
		plan ? Object.values(plan.summary).reduce((total, count) => total + count, 0) : 0
	);
	const records = $derived(totalWrites === 1 ? '1 record' : `${totalWrites} records`);
	const canCopyAny = $derived(
		plan?.collisions.some(({ allowedResolutions }) =>
			allowedResolutions.includes('import-as-copy')
		) ?? false
	);

	const recordKind: Record<PortableImportStore, string> = {
		households: 'Household',
		memberships: 'Membership',
		householdAppliances: 'Appliance',
		recipes: 'Recipe',
		recipeVersions: 'Recipe version',
		meals: 'Meal',
		mealCheckIns: 'Check-in',
		pictures: 'Picture',
		userAttributions: 'Person',
		foods: 'Food',
		foodAliases: 'Food name',
		foodWeights: 'Food weight',
		units: 'Unit',
		unitAliases: 'Unit name',
		userFoodPreferences: 'Food preference',
		userFoodDisplayPreferences: 'Food display',
		householdFoodDisplayPreferences: 'Food display',
		userUnitDisplayPreferences: 'Unit display',
		householdUnitDisplayPreferences: 'Unit display',
		remoteProjectionMeta: 'Sync record'
	};

	const errorMessage = (error: unknown): string =>
		error instanceof Error ? error.message : 'That operation could not be completed.';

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

	const buildPlan = async (nextArchive: PortableArchive) => {
		if (!profileId) return;
		plan = await planPortableImport(database, nextArchive, profileId, resolutions);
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
		fileName = file.name;
		try {
			archive = await decodePortableArchive(file);
			await buildPlan(archive);
		} catch (error) {
			failed = true;
			message = errorMessage(error);
		} finally {
			pending = false;
			input.value = '';
		}
	};

	/** Plans again with these choices. When that fails, the choices of the plan on screen come back. */
	const resolveCollisions = async (chosen: Record<string, ImportResolution>) => {
		if (!archive) return;
		const before = resolutions;
		resolutions = { ...resolutions, ...chosen };
		pending = true;
		message = '';
		failed = false;
		try {
			await buildPlan(archive);
		} catch (error) {
			resolutions = before;
			failed = true;
			message = errorMessage(error);
		} finally {
			pending = false;
		}
	};

	const resolveAll = async (resolution: ImportResolution) => {
		if (plan) await resolveCollisions(bulkResolutions(plan.collisions, resolution));
	};

	const importData = async () => {
		if (!plan || plan.unresolvedCollisionIds.length > 0) return;
		pending = true;
		message = '';
		failed = false;
		try {
			await commitPortableImport(database, plan);
			message = `Imported ${records} from ${fileName}.`;
			archive = null;
			plan = null;
			resolutions = {};
		} catch (error) {
			failed = true;
			message = errorMessage(error);
		} finally {
			pending = false;
		}
	};
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="gap-8 sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>Import or export data</Dialog.Title>
			<Dialog.Description>
				An archive holds your recipes, meals, check-ins and preferences. It isn’t encrypted, so keep
				it private.
			</Dialog.Description>
		</Dialog.Header>

		<section class="grid gap-3">
			<h3 class="text-lg">Export this profile</h3>
			<Button
				variant="secondary"
				class="justify-self-start"
				disabled={pending || !profileId}
				onclick={() => void exportData()}
			>
				<DownloadIcon /> Export Maal archive
			</Button>
		</section>

		<section class="grid gap-3">
			<h3 class="text-lg">Import into this profile</h3>
			<label
				class={[
					buttonVariants({ variant: 'secondary' }),
					'justify-self-start has-disabled:pointer-events-none has-disabled:text-muted-foreground'
				]}
			>
				<UploadIcon /> Choose Maal archive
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
						<span class="font-semibold">{fileName}</span> · {records} ready
					</p>
					{#each plan.warnings as warning, warningIndex (warningIndex)}
						<p class="text-muted-foreground">{warning}</p>
					{/each}
				</div>

				{#if plan.collisions.length > 0}
					<div class="grid gap-3 pt-3">
						<h4 class="text-base">Choose how to handle matching records</h4>
						<div class="flex flex-wrap gap-2">
							<Button
								size="sm"
								variant="secondary"
								disabled={pending}
								onclick={() => void resolveAll('keep-local')}>Keep all local</Button
							>
							<Button
								size="sm"
								variant="secondary"
								disabled={pending}
								onclick={() => void resolveAll('replace')}>Replace all</Button
							>
							{#if canCopyAny}
								<Button
									size="sm"
									variant="secondary"
									disabled={pending}
									onclick={() => void resolveAll('import-as-copy')}>Import all as copies</Button
								>
							{/if}
						</div>
						{#each plan.collisions as collision (collision.collisionId)}
							<div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
								<div class="grid min-w-0 flex-[1_1_7rem] leading-snug">
									<p class="font-medium">
										{collision.label || recordKind[collision.store]}
									</p>
									<p class="text-sm text-muted-foreground">
										{recordKind[collision.store]} · {collision.kind === 'primary-id'
											? 'same ID'
											: 'same name'}
									</p>
								</div>
								<NativeSelect.Root
									class="w-44 max-w-full"
									aria-label={`What to do with ${collision.label || recordKind[collision.store]}`}
									value={resolutions[collision.collisionId] ?? ''}
									onchange={(event) =>
										void resolveCollisions({
											[collision.collisionId]: (event.currentTarget as HTMLSelectElement)
												.value as ImportResolution
										})}
								>
									<option value="" disabled>Choose…</option>
									{#if collision.allowedResolutions.includes('keep-local')}
										<option value="keep-local">Keep local</option>
									{/if}
									{#if collision.allowedResolutions.includes('replace')}
										<option value="replace">Replace local</option>
									{/if}
									{#if collision.allowedResolutions.includes('import-as-copy')}
										<option value="import-as-copy">Import a copy</option>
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
					Import {records}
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
