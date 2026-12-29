<script lang="ts">
	import { liveQuery } from 'dexie';
	import { Schema } from 'effect';
	import { onMount, untrack } from 'svelte';

	import {
		deleteMeal,
		liveMealCalendarRange,
		liveMealPool,
		liveOwnCookTimes,
		defaultScheduleUiState,
		mealAggregateToScheduleMeal,
		mealHeaderCommands,
		mealScheduleCommand,
		membershipsToHouseholdMembers,
		planRecipeAsMeal,
		readScheduleUiState,
		recipeAggregateToPickerItem,
		reorderMeals,
		saveMealCheckIn,
		writeScheduleUiState,
		type MealCalendarRange,
		type MealCalendarRangeResult,
		type MealCommandContext,
		type ScheduleUiState
	} from '$lib/client/meals/index.js';
	import { getBrowserDatabase } from '$lib/client/local/browser.js';
	import { dismissReinstatement, readReinstatedIds } from '$lib/client/sync/reinstatements.js';
	import {
		asLocalCommitError,
		executeLocalCommands,
		type LocalCommand
	} from '$lib/client/local/commands.js';
	import { activeHouseholdKey } from '$lib/client/local/profiles.js';
	import {
		forgetUnfinished,
		keepUnfinished,
		readUnfinished,
		type UnfinishedMeal
	} from '$lib/client/local/unfinished.js';
	import { lostPhotoMessage, savePicture } from '$lib/client/pictures/store.js';
	import { saveWithPicture } from '$lib/client/recipes/save-with-picture.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import {
		commitImportedCandidateAndPlanMeal,
		createRecipeAndPlanMeal,
		readRecipeLibrary
	} from '$lib/client/recipes/index.js';
	import { fetchRecipeUrlCandidate } from '$lib/client/recipes/url-import.js';
	import ScheduleDashboard from '$lib/components/dashboard/schedule-dashboard.svelte';
	import OpeningPlace from '$lib/components/opening-place.svelte';
	import PageHeader from '$lib/components/page-header.svelte';
	import StartPlace from '$lib/components/start-place.svelte';
	import { firstScreenShown } from '$lib/first-screen.js';
	import * as m from '$lib/paraglide/messages.js';
	import type {
		HouseholdMember,
		Meal,
		MealCheckInPayload
	} from '$lib/components/dashboard/schedule-types.js';
	import type { RecipeMenuItem } from '$lib/components/menu/index.js';
	import { DomainIdSchema } from '$lib/domain/contracts/primitives.js';
	import {
		hasCachedPermission,
		householdWritePermission
	} from '$lib/domain/household/permissions.js';
	import type { PictureChoice } from '$lib/menu/menu-types.js';
	import { recipeMenuItemToEditorPatch } from '$lib/menu/recipe-local-adapter.js';
	import { bindIngredientCatalog } from '$lib/stores/ingredient-catalog.js';
	import {
		bindTaxonomyPreferences,
		taxonomyPreferencesStore
	} from '$lib/stores/taxonomy-preferences.js';

	type PlanView = {
		profileId: string;
		userId: string;
		householdId: string;
		locale: string;
		defaultMealServings: number;
		weekStartsOn: 'sunday' | 'monday';
		householdTimeZone?: string;
		householdMembers: HouseholdMember[];
		readOnly: boolean;
	};
	type RecipesToPlan = { recipes: RecipeMenuItem[]; unreadableIds: string[] };

	/** Stands for "not read yet". After a failed read there is a copy instead, so the rest goes on. */
	const noMeals: MealCalendarRangeResult = {
		meals: [],
		checkIns: [],
		ownContent: new Set(),
		unreadable: { meals: [], checkIns: [], recipes: [] }
	};
	const readError = m.plan_not_read();
	/** Scroll and mode changes arrive every frame; Dexie gets at most one write per interval. */
	const uiStateWriteIntervalMs = 250;

	let database = $state<MaalDatabase | null>(null);
	let view = $state<PlanView | null>(null);
	/** Set by the first read, so nobody is asked to sign in while their plan still opens. */
	let viewWasRead = $state(false);
	let uiState = $state<{
		scope: string;
		state: ScheduleUiState;
		unfinishedMeal: UnfinishedMeal | null;
	} | null>(null);
	let rangeMeals = $state.raw(noMeals);
	let poolMeals = $state.raw(noMeals);
	/** Null until read, so nobody hears that a recipe they have doesn't exist. */
	let library = $state.raw<RecipesToPlan | null>(null);
	/** Null until read, so no meal first shows the recipe's time and then jumps to the household's. */
	let ownCookTimes = $state.raw<ReadonlyMap<string, number> | null>(null);
	let reinstatedMealIds = $state.raw<ReadonlySet<string>>(new Set());
	let renderedMealRange = $state<MealCalendarRange | null>(null);
	let error = $state<string | null>(null);
	let pictureError = $state<string | null>(null);
	let pendingUiStateWrite: (() => Promise<void>) | null = null;
	let uiStateWriteTimer: ReturnType<typeof setTimeout> | undefined;

	const scope = $derived(view ? `${view.profileId}:${view.householdId}` : null);
	const householdId = $derived(view?.householdId ?? null);
	const userId = $derived(view?.userId ?? null);
	const locale = $derived(view?.locale ?? null);
	/** What every card needs beside its own meal. */
	const cardContext = $derived({
		householdTimeZone: view?.householdTimeZone,
		ownCookTimes: ownCookTimes ?? undefined,
		ownContent: new Set([...rangeMeals.ownContent, ...poolMeals.ownContent])
	});
	const dashboardMeals = $derived.by((): Meal[] => {
		if (!view || !ownCookTimes) return [];
		// The range and pool queries re-run independently, so a meal crossing between them can
		// briefly appear in both. The higher revision is the newer local write.
		const latest = new Map(
			[...rangeMeals.meals, ...poolMeals.meals]
				.toSorted((left, right) => left.revision - right.revision)
				.map((meal) => [meal.id, meal])
		);
		// Check-ins are unique per (meal, reporter); the card and dialog show only this profile's.
		const { userId } = view;
		const ownCheckInByMeal = new Map(
			[...rangeMeals.checkIns, ...poolMeals.checkIns]
				.filter(({ mealId, reporterUserId }) => mealId !== null && reporterUserId === userId)
				.map((checkIn) => [checkIn.mealId!, checkIn])
		);
		return [...latest.values()].map((meal) => ({
			...mealAggregateToScheduleMeal(meal, {
				...cardContext,
				checkIn: ownCheckInByMeal.get(meal.id)
			}),
			reinstated: reinstatedMealIds.has(meal.id)
		}));
	});
	const recipesToPlan = $derived(
		library?.recipes.map((recipe) => {
			const ownCookTimeMinutes = ownCookTimes?.get(recipe.id);
			return ownCookTimeMinutes === undefined ? recipe : { ...recipe, ownCookTimeMinutes };
		}) ?? null
	);
	// The three reads can meet the same damaged record, which counts once.
	const unreadable = $derived.by(() => {
		const [range, pool] = [rangeMeals.unreadable, poolMeals.unreadable];
		return {
			recipes: new Set([...(library?.unreadableIds ?? []), ...range.recipes, ...pool.recipes]).size,
			meals: new Set([...range.meals, ...pool.meals]).size,
			checkIns: new Set([...range.checkIns, ...pool.checkIns]).size
		};
	});

	$effect(() => {
		const opened = database;
		if (!opened) return;
		const subscription = liveQuery(() => readReinstatedIds(opened, 'meal')).subscribe({
			next: (ids) => {
				reinstatedMealIds = ids;
			},
			error: () => {
				error = readError;
			}
		});
		return () => subscription.unsubscribe();
	});

	const commandContext = async (): Promise<MealCommandContext> => {
		if (!database || !view) throw new Error('Choose a local household first.');
		const slot = await database.authSlots.where('profileId').equals(view.profileId).first();
		const device = await database.meta.get('deviceId');
		return {
			authSlotId: slot?.authSlotId ?? `signed-out:${view.profileId}`,
			householdId: view.householdId,
			reporterUserId: view.userId,
			originDeviceId: Schema.decodeUnknownSync(DomainIdSchema)(device?.value)
		};
	};

	const keepMeal = async (meal: UnfinishedMeal): Promise<void> => {
		if (!database || !view) throw new Error('Choose a local household first.');
		const { profileId, householdId } = view;
		try {
			await keepUnfinished(database, { profileId, householdId }, 'meal', meal);
		} catch (cause) {
			throw asLocalCommitError(cause, 'keep unfinished meal');
		}
	};

	const planRecipe = async (recipe: RecipeMenuItem, date?: string): Promise<Meal> => {
		if (!database || !view) throw new Error('Local meal storage is still opening.');
		const planned = await planRecipeAsMeal(database, await commandContext(), recipe.id, {
			date: date ?? null,
			plannedYield: view.defaultMealServings
		});
		return mealAggregateToScheduleMeal(planned, cardContext);
	};

	const changeMeal = async (meal: Meal, previous?: Meal): Promise<void> => {
		if (!database) throw new Error('Local meal storage is still opening.');
		const context = await commandContext();
		const commands: LocalCommand[] = [];
		const headerChanged =
			previous !== undefined &&
			(meal.title !== previous.title ||
				(meal.description ?? '') !== (previous.description ?? '') ||
				meal.cookTimeMinutes !== previous.cookTimeMinutes);
		if (headerChanged) {
			commands.push(
				...(await mealHeaderCommands(database, context, meal.id, {
					title: meal.title,
					description: meal.description ?? null,
					cookTimeMinutes: meal.cookTimeMinutes ?? null
				}))
			);
		}
		commands.push(
			mealScheduleCommand(context, meal.id, {
				date: meal.date ?? null,
				time: meal.time ?? null,
				sortOrder: meal.sortOrder ?? null,
				plannedCookUserId: meal.plannedCookWorkosUserId ?? null,
				plannedYield: meal.servingsPlanned ?? null
			})
		);
		await executeLocalCommands(database, commands);
	};

	const reorderMealsInOneCommit = async (moves: { meal: Meal }[]): Promise<void> => {
		if (!database) throw new Error('Local meal storage is still opening.');
		const context = await commandContext();
		await reorderMeals(
			database,
			context,
			moves.map(({ meal }) => ({
				mealId: meal.id,
				patch: {
					date: meal.date ?? null,
					time: meal.time ?? null,
					sortOrder: meal.sortOrder ?? null,
					plannedCookUserId: meal.plannedCookWorkosUserId ?? null,
					plannedYield: meal.servingsPlanned ?? null
				}
			}))
		);
	};

	const removeMeal = async (meal: Meal): Promise<void> => {
		if (!database) throw new Error('Local meal storage is still opening.');
		await deleteMeal(database, await commandContext(), meal.id);
	};

	const checkIn = async (payload: MealCheckInPayload): Promise<Meal> => {
		if (!database) throw new Error('Local meal storage is still opening.');
		const result = await saveMealCheckIn(database, await commandContext(), payload.meal.id, {
			status: payload.cooked ? 'cooked' : 'skipped',
			verdict: payload.verdict,
			cookTimeMinutes: payload.cookTime ?? null,
			reason: payload.reason ?? null
		});
		return mealAggregateToScheduleMeal(result.meal, { ...cardContext, checkIn: result.checkIn });
	};

	const createRecipeAndMeal = async (
		recipe: RecipeMenuItem,
		picture: PictureChoice,
		date?: string
	): Promise<Meal> => {
		if (!database || !view) throw new Error('Local recipe storage is still opening.');
		const { defaultMealServings } = view;
		const opened = database;
		const context = await commandContext();
		pictureError = null;
		const { meal } = await saveWithPicture(database, {
			recipeId: recipe.id,
			picture,
			save: () =>
				createRecipeAndPlanMeal(opened, context, recipeMenuItemToEditorPatch(recipe), {
					date: date ?? null,
					sortOrder: null,
					plannedYield: defaultMealServings
				}),
			onfailed: (cause) => (pictureError = lostPhotoMessage(recipe.title, cause))
		});
		return mealAggregateToScheduleMeal(meal, cardContext);
	};

	const uploadPicture = async (file: File): Promise<string> => {
		if (!database || !view) throw new Error('Local recipe storage is still opening.');
		return savePicture(database, file, view.userId);
	};

	const importRecipeAndMeal = async (url: string, date?: string): Promise<Meal> => {
		if (!database || !view) throw new Error('Local recipe storage is still opening.');
		const candidate = await fetchRecipeUrlCandidate(database, url);
		const { meal } = await commitImportedCandidateAndPlanMeal(
			database,
			await commandContext(),
			candidate,
			{
				date: date ?? null,
				sortOrder: null,
				plannedYield: view.defaultMealServings
			}
		);
		return mealAggregateToScheduleMeal(meal, cardContext);
	};

	const flushUiState = (): void => {
		clearTimeout(uiStateWriteTimer);
		uiStateWriteTimer = undefined;
		const write = pendingUiStateWrite;
		pendingUiStateWrite = null;
		write?.().catch(() => {
			error = m.plan_position_not_saved();
		});
	};

	const saveUiState = (state: ScheduleUiState): void => {
		if (!database || !view) return;
		const opened = database;
		const { profileId, householdId } = view;
		pendingUiStateWrite = () => writeScheduleUiState(opened, profileId, householdId, state);
		uiStateWriteTimer ??= setTimeout(flushUiState, uiStateWriteIntervalMs);
	};

	const updateRenderedMealRange = (range: MealCalendarRange): void => {
		if (renderedMealRange?.start === range.start && renderedMealRange.end === range.end) return;
		renderedMealRange = range;
	};

	onMount(() => {
		let subscription: { unsubscribe: () => void } | undefined;
		let viewFailed = false;
		void getBrowserDatabase()
			.then((opened) => {
				database = opened;
				subscription = liveQuery(async (): Promise<PlanView | null> => {
					const activeProfile = await opened.uiState.get('activeProfileId');
					if (typeof activeProfile?.value !== 'string') return null;
					const profile = await opened.profiles.get(activeProfile.value);
					if (!profile) return null;
					const activeHousehold = await opened.uiState.get(activeHouseholdKey(profile.profileId));
					if (typeof activeHousehold?.value !== 'string') return null;
					const household = await opened.households.get(activeHousehold.value);
					if (!household) return null;
					const [memberships, profiles, attributions] = await Promise.all([
						opened.memberships.where('householdId').equals(household.householdId).toArray(),
						opened.profiles.toArray(),
						opened.userAttributions.toArray()
					]);
					return {
						profileId: profile.profileId,
						userId: profile.workosUserId,
						householdId: household.householdId,
						locale: household.locale,
						defaultMealServings: household.defaultPlannedYield,
						weekStartsOn: household.weekStartsOn === 0 ? 'sunday' : 'monday',
						householdTimeZone: household.timezone ?? undefined,
						householdMembers: membershipsToHouseholdMembers(memberships, profiles, attributions),
						readOnly: !hasCachedPermission(
							memberships.find(({ workosUserId }) => workosUserId === profile.workosUserId),
							householdWritePermission('meal')
						)
					};
				}).subscribe({
					next: (nextView) => {
						const previousScope = view ? `${view.profileId}:${view.householdId}` : null;
						const nextScope = nextView ? `${nextView.profileId}:${nextView.householdId}` : null;
						const scopeChanged = previousScope !== nextScope;
						if (scopeChanged) {
							rangeMeals = noMeals;
							renderedMealRange = null;
						}
						view = nextView;
						viewWasRead = true;
						// Meals or schedule state that could not be read stay unread when only a profile changes.
						if (scopeChanged || viewFailed || error !== readError) error = null;
						viewFailed = false;
					},
					error: () => {
						viewFailed = true;
						error = readError;
					}
				});
			})
			.catch(() => {
				error = m.billing_local_data_unavailable();
			});
		return () => {
			subscription?.unsubscribe();
			flushUiState();
		};
	});

	// The schedule owns its UI state after the first render, so it is read once per scope and
	// kept out of the live view query. Otherwise every scroll write would re-run that query.
	$effect(() => {
		const opened = database;
		const readScope = scope;
		if (!opened || !readScope) return;
		const { profileId, householdId, householdTimeZone } = untrack(() => view!);
		const owner = { profileId, householdId };
		let current = true;
		Promise.all([
			readScheduleUiState(opened, profileId, householdId, householdTimeZone),
			readUnfinished(opened, owner, 'meal')
		]).then(
			([state, unfinishedMeal]) => {
				if (!current) return;
				uiState = { scope: readScope, state, unfinishedMeal };
				// Forgotten now that it is on screen, so it comes back only once.
				if (unfinishedMeal) void forgetUnfinished(opened, owner, 'meal');
			},
			() => {
				if (!current) return;
				error = readError;
				// Render the first-visit state anyway; the failed read may succeed next scope change.
				const state = defaultScheduleUiState(householdTimeZone);
				uiState = { scope: readScope, state, unfinishedMeal: null };
			}
		);
		return () => {
			current = false;
			flushUiState();
		};
	});

	// The plan opens in this order: the week, what a tap on a meal needs, what "Add meal" needs, and
	// then the rest of the app. Side by side they would all be late on a small computer.
	const weekRead = $derived(
		Boolean(view) && rangeMeals !== noMeals && poolMeals !== noMeals && ownCookTimes !== null
	);
	const unitsRead = $derived($taxonomyPreferencesStore !== null);
	const libraryRead = $derived(library !== null);
	$effect(() => {
		if (viewWasRead && (!view || (weekRead && unitsRead && libraryRead))) firstScreenShown();
	});

	// Unit and temperature preferences for the meal sheet, live for this profile and household.
	$effect(() => {
		const opened = database;
		if (!opened || !scope || !locale) return;
		const { userId, householdId } = untrack(() => view!);
		return bindTaxonomyPreferences(opened, { workosUserId: userId, householdId, locale });
	});

	$effect(() => {
		const opened = database;
		const owner = userId;
		if (!opened || !weekRead || !unitsRead || !owner) return;
		const subscription = liveQuery(() => readRecipeLibrary(opened, owner)).subscribe({
			next: ({ active, unreadableIds }) => {
				library = { recipes: active.map(recipeAggregateToPickerItem), unreadableIds };
			},
			error: () => {
				error = readError;
				// The plan says that something could not be read, and a new recipe can still be added.
				library ??= { recipes: [], unreadableIds: [] };
			}
		});
		return () => {
			subscription.unsubscribe();
			library = null;
		};
	});

	$effect(() => (database && libraryRead ? bindIngredientCatalog(database) : undefined));

	$effect(() => {
		const opened = database;
		if (!opened || !householdId) return;
		const subscription = liveMealPool(opened, householdId).subscribe({
			next: (result) => {
				poolMeals = result;
			},
			error: () => {
				error = readError;
				if (poolMeals === noMeals) poolMeals = { ...noMeals };
			}
		});
		return () => {
			subscription.unsubscribe();
			poolMeals = noMeals;
		};
	});

	$effect(() => {
		const opened = database;
		if (!opened || !householdId) return;
		const subscription = liveOwnCookTimes(opened, householdId).subscribe({
			next: (times) => {
				ownCookTimes = times;
			},
			error: () => {
				// The plan still works with the recipes' own times.
				ownCookTimes = new Map();
			}
		});
		return () => {
			subscription.unsubscribe();
			ownCookTimes = null;
		};
	});

	$effect(() => {
		const opened = database;
		const range = renderedMealRange;
		if (!opened || !householdId || !range) return;
		const subscription = liveMealCalendarRange(opened, householdId, range).subscribe({
			next: (result) => {
				rangeMeals = result;
			},
			error: () => {
				error = readError;
				if (rangeMeals === noMeals) rangeMeals = { ...noMeals };
			}
		});
		return () => subscription.unsubscribe();
	});
</script>

<svelte:head><title>{m.settings_meal_plan()} · Maal</title></svelte:head>
<svelte:window onpagehide={flushUiState} />

{#if database}
	{#if view}
		{#if uiState?.scope === scope}
			{#key scope}
				<ScheduleDashboard
					unfinishedMeal={uiState.unfinishedMeal}
					onkeepmeal={keepMeal}
					meals={dashboardMeals}
					mealsRead={weekRead}
					recipes={recipesToPlan}
					weekStartsOn={view.weekStartsOn}
					householdTimeZone={view.householdTimeZone}
					currentUserId={view.userId}
					householdMembers={view.householdMembers}
					unitPreferences={$taxonomyPreferencesStore}
					initialUiState={uiState.state}
					readOnly={view.readOnly}
					{error}
					{pictureError}
					{unreadable}
					onplanrecipe={planRecipe}
					onmealchange={changeMeal}
					onmealsreorder={reorderMealsInOneCommit}
					onmealdelete={removeMeal}
					onmealcheckin={checkIn}
					onmealopen={(meal) => {
						if (database && meal.reinstated) void dismissReinstatement(database, 'meal', meal.id);
					}}
					oncreaterecipe={createRecipeAndMeal}
					onimporturl={importRecipeAndMeal}
					onupload={uploadPicture}
					onloadedrangechange={updateRenderedMealRange}
					onuistatechange={saveUiState}
				/>
			{/key}
		{/if}
	{:else if error}
		<OpeningPlace {error} />
	{:else if viewWasRead}
		<section class="flex h-full flex-col">
			<PageHeader title={m.app_meal_plan()} />
			<div class="grid min-h-0 flex-1 place-items-center overflow-y-auto pb-20">
				<StartPlace {database} signInTitle={m.app_sign_in_to_plan()} />
			</div>
		</section>
	{/if}
{:else}
	<OpeningPlace {error} />
{/if}
