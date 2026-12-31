import type { ToolAnnotations } from '@modelcontextprotocol/server';
import { Schema } from 'effect';
import { uuidv7 } from 'uuidv7';

import { MEAL_CONTENT_GROUPS, type LiveMeal } from '$lib/domain/meals/schema.js';
import type { RecipeAggregate, RecipeImportedCandidate } from '$lib/domain/recipes/schema.js';
import {
	allMealConflictGroups,
	allRecipeConflictGroups,
	copyMealBeforeEdit,
	createRecipeAggregate,
	followRecipeAsMeal,
	type RemoteDomainPort,
	type RemoteMeal
} from '$lib/server/domain/remote-port.js';
import {
	authorizeMcpRecipeImport,
	consumeRecipeImportLimit
} from '$lib/server/recipe-import/remote-compute.js';

import {
	candidateFromToolRecipe,
	customMealFromArgs,
	isRecord,
	makeCheckIn,
	optionalNumber,
	mealPatchConflictGroups,
	patchMeal,
	patchRecipe,
	planRecipeCopy,
	recipePatchConflictGroups,
	requiredText,
	text
} from './builders.js';
import type { McpContext } from './context.js';
import {
	householdIdsOf,
	mayWriteRecipes,
	requireScope,
	resolveHousehold,
	resolveUserDataProof,
	resolveUserRecipeProof
} from './context.js';
import { asToolError, toolError } from './results.js';
import {
	createRecipeShape,
	decodeToolInput,
	emptyInput,
	foodQuery,
	mealFields,
	mealPatchShape,
	mealShape,
	optionalHouseholdInput,
	recipeShape,
	uncheckedMeal,
	type ToolInputSchema
} from './schemas.js';
import { checkInSummary, mealSummary, recipeSummary } from './summaries.js';

export interface ToolDefinition {
	readonly name: string;
	readonly description: string;
	readonly inputSchema: ToolInputSchema;
	readonly annotations?: ToolAnnotations;
	readonly handler: (context: McpContext, args: Record<string, unknown>) => Promise<unknown>;
}

const boundedInt = (value: unknown, fallback: number, minimum: number, maximum: number): number =>
	typeof value === 'number' && Number.isFinite(value)
		? Math.min(maximum, Math.max(minimum, Math.trunc(value)))
		: fallback;

const requireRecipe = async (domain: RemoteDomainPort, ownerUserId: string, recipeId: string) => {
	const recipe = await domain.getUserRecipe(ownerUserId, recipeId);
	if (!recipe || recipe.deletedAt !== null) throw toolError('not_found', 'Recipe not found.');
	return recipe;
};

const requireMeal = async (domain: RemoteDomainPort, householdId: string, mealId: string) => {
	const meal = await domain.getHouseholdMeal(householdId, mealId);
	if (!meal || meal.deletedAt !== null) throw toolError('not_found', 'Meal not found.');
	return meal;
};

/** A meal an upsert just wrote; only a deletion leaves none. */
const written = (meal: RemoteMeal | null): RemoteMeal => {
	if (!meal) throw toolError('not_found', 'Meal not found.');
	return meal;
};

const dateRange = (args: Record<string, unknown>): { startDate: string; endDate: string } => {
	const today = new Date().toISOString().slice(0, 10);
	const startDate = text(args.startDate) ?? today;
	const parsedStart = new Date(`${startDate}T00:00:00.000Z`);
	if (Number.isNaN(parsedStart.getTime()) || parsedStart.toISOString().slice(0, 10) !== startDate) {
		throw toolError('invalid_input', 'startDate must be a valid YYYY-MM-DD date.');
	}
	const defaultEnd = new Date(parsedStart.getTime() + 14 * 86_400_000).toISOString().slice(0, 10);
	const requestedEnd = text(args.endDate) ?? defaultEnd;
	const parsedEnd = new Date(`${requestedEnd}T00:00:00.000Z`);
	if (Number.isNaN(parsedEnd.getTime()) || parsedEnd.toISOString().slice(0, 10) !== requestedEnd) {
		throw toolError('invalid_input', 'endDate must be a valid YYYY-MM-DD date.');
	}
	if (parsedEnd < parsedStart)
		throw toolError('invalid_input', 'endDate must not precede startDate.');
	const maxEnd = new Date(parsedStart.getTime() + 62 * 86_400_000);
	return {
		startDate,
		endDate: (parsedEnd > maxEnd ? maxEnd : parsedEnd).toISOString().slice(0, 10)
	};
};

/** Names a failed batch item by its title first, so the agent can tell items apart. */
const mealFailureLabel = (args: Record<string, unknown>, index: number): string =>
	text(args.title) ??
	(isRecord(args.customMeal) ? text(args.customMeal.title) : null) ??
	(isRecord(args.recipe) ? text(args.recipe.title) : null) ??
	text(args.url) ??
	text(args.userRecipeId) ??
	`Meal ${index + 1}`;

const createMeal = async (
	context: McpContext,
	householdId: string,
	args: Record<string, unknown>
) => {
	const url = text(args.url);
	const userRecipeId = text(args.userRecipeId);
	const recipeInput = isRecord(args.recipe) ? args.recipe : null;
	const customMeal = isRecord(args.customMeal) ? args.customMeal : null;
	if ([url, userRecipeId, recipeInput, customMeal].filter(Boolean).length !== 1) {
		throw toolError(
			'invalid_input',
			'Pass exactly one meal source: url, userRecipeId, recipe, or customMeal.'
		);
	}
	const { ownerUserId } = context.principal;
	const plan = {
		householdId,
		date: text(args.date),
		time: text(args.time),
		plannedCookUserId: text(args.plannedCookUserId),
		plannedYield: optionalNumber(args.servingsPlanned, 'servingsPlanned') ?? null
	};
	const write = async (aggregate: LiveMeal) =>
		written(
			await context.domain.writeHouseholdMeal({
				actorUserId: ownerUserId,
				householdId,
				aggregate,
				conflictGroups: allMealConflictGroups,
				operation: 'upsert'
			})
		);
	if (customMeal) {
		return write(customMealFromArgs({ ...plan, actorUserId: ownerUserId, custom: customMeal }));
	}
	let recipe: RecipeAggregate;
	if (userRecipeId) {
		recipe = await requireRecipe(context.domain, ownerUserId, userRecipeId);
	} else {
		let candidate: RecipeImportedCandidate;
		if (url) {
			authorizeMcpRecipeImport(context.principal, householdId);
			await consumeRecipeImportLimit({
				limiter: context.limiter,
				workosUserId: ownerUserId,
				householdId,
				mcpKeyId: context.principal.keyId
			});
			candidate = await context.fetchRecipeCandidate(url);
		} else {
			candidate = candidateFromToolRecipe(recipeInput!);
		}
		const unsaved = createRecipeAggregate({ ownerUserId, candidate });
		// The collection belongs to the person, so changing meals alone may not add to it (#227).
		if (!mayWriteRecipes(context)) return write(planRecipeCopy(unsaved, plan));
		recipe = await context.domain.writeUserRecipe({
			actorUserId: ownerUserId,
			aggregate: unsaved,
			conflictGroups: allRecipeConflictGroups,
			operation: 'upsert'
		});
	}
	await context.domain.ensureRecipeVersion(ownerUserId, recipe);
	return write(followRecipeAsMeal({ ...plan, recipe }));
};

export const tools: readonly ToolDefinition[] = [
	{
		name: 'list_user_households',
		description:
			'List households this MCP key can access, each with its id, name, locale, timezone, and members. Call this first when a tool asks for householdId, when the user mentions a specific household, or when they name a person. If only one household is returned, other tools can usually omit householdId. A member has a name, roleSlug (admin, member, or child), userId (pass it as plannedCookUserId), membershipId (for the member tools), and isKeyOwner, which is true for the person this agent works for. name is null when Maal knows no name for them: ask the user who that is. A member’s email address is never returned.',
		inputSchema: emptyInput,
		annotations: { readOnlyHint: true },
		handler: async (context) => {
			requireScope(context.principal, 'households:read');
			const readable = context.principal.effectiveHouseholds;
			const ids = readable.map(({ householdId }) => householdId);
			const names = new Map(
				readable.map(({ householdId, householdName }) => [householdId, householdName])
			);
			const households = await context.domain.listHouseholds(ids);
			return {
				households: await Promise.all(
					households.map(async (household) => ({
						...household,
						name: names.get(household.id) ?? household.name,
						members: await context.administration.listMembers(household.id)
					}))
				)
			};
		}
	},
	{
		name: 'list_user_recipes',
		description:
			'Search or page through the key owner’s saved recipes. Use query for title/source matching, limit/offset for pagination, and includeArchived only when the user asks for archived recipes. Defaults to 25 results and caps at 60. Returns a short form of each recipe: id, title, sourceSiteName, prep, cook, and total minutes, yield, hasPicture, and archived. Use get_user_recipe for the ingredients, instructions, and everything else. nextOffset is the offset of the next page, or null on the last one.',
		inputSchema: Schema.Struct({
			...optionalHouseholdInput,
			query: Schema.optional(Schema.String),
			limit: Schema.optional(Schema.Number),
			offset: Schema.optional(Schema.Number),
			includeArchived: Schema.optional(Schema.Boolean)
		}),
		annotations: { readOnlyHint: true },
		handler: async (context, args) => {
			resolveUserRecipeProof(context, args, 'recipes:read');
			const offset = boundedInt(args.offset, 0, 0, Number.MAX_SAFE_INTEGER);
			const limit = boundedInt(args.limit, 25, 1, 60);
			const query = text(args.query)?.toLocaleLowerCase();
			const recipes = (await context.domain.listUserRecipes(context.principal.ownerUserId)).filter(
				(recipe) =>
					(args.includeArchived === true || recipe.deletedAt === null) &&
					(!query ||
						recipe.title.toLocaleLowerCase().includes(query) ||
						recipe.sourceSiteName?.toLocaleLowerCase().includes(query))
			);
			return {
				limit,
				offset,
				nextOffset: recipes.length > offset + limit ? offset + limit : null,
				recipes: recipes.slice(offset, offset + limit).map(recipeSummary)
			};
		}
	},
	{
		name: 'get_user_recipe',
		description:
			'Fetch one saved recipe by recipeId, including ingredients, instructions, source metadata, times, and yield. Use after list_user_recipes when you need full details before editing or planning. An archived recipe has a deletedAt, and cannot be edited or planned.',
		inputSchema: Schema.Struct({ ...optionalHouseholdInput, recipeId: Schema.String }),
		annotations: { readOnlyHint: true },
		handler: async (context, args) => {
			resolveUserRecipeProof(context, args, 'recipes:read');
			// Also an archived one, because list_user_recipes can return those.
			const recipe = await context.domain.getUserRecipe(
				context.principal.ownerUserId,
				requiredText(args.recipeId, 'recipeId')
			);
			if (!recipe) throw toolError('not_found', 'Recipe not found.');
			return { recipe };
		}
	},
	{
		name: 'create_user_recipe',
		description:
			'Create a saved recipe in the key owner’s menu from structured recipe fields. Use when the user gives a recipe directly; for adding meals from URLs, prefer create_household_meal(s) with url so the meal is planned too.',
		inputSchema: Schema.Struct({ ...optionalHouseholdInput, recipe: createRecipeShape }),
		annotations: { readOnlyHint: false },
		handler: async (context, args) => {
			resolveUserRecipeProof(context, args, 'recipes:write');
			if (!isRecord(args.recipe)) throw toolError('invalid_input', 'Recipe is required.');
			const aggregate = createRecipeAggregate({
				ownerUserId: context.principal.ownerUserId,
				candidate: candidateFromToolRecipe(args.recipe)
			});
			return {
				recipe: await context.domain.writeUserRecipe({
					actorUserId: context.principal.ownerUserId,
					aggregate,
					conflictGroups: allRecipeConflictGroups,
					operation: 'upsert'
				})
			};
		}
	},
	{
		name: 'update_user_recipe',
		description:
			'Patch a saved recipe by recipeId. Omitted fields stay unchanged. Each change adds a recipe version: future meals that still follow the recipe show it, while past meals, checked-in meals, and edited meals keep the version they had.',
		inputSchema: Schema.Struct({
			...optionalHouseholdInput,
			recipeId: Schema.String,
			patch: recipeShape
		}),
		annotations: { readOnlyHint: false },
		handler: async (context, args) => {
			resolveUserRecipeProof(context, args, 'recipes:write');
			if (!isRecord(args.patch)) throw toolError('invalid_input', 'Recipe patch is required.');
			const current = await requireRecipe(
				context.domain,
				context.principal.ownerUserId,
				requiredText(args.recipeId, 'recipeId')
			);
			const conflictGroups = recipePatchConflictGroups(args.patch);
			if (conflictGroups.length === 0) return { recipe: current };
			const recipe = await context.domain.writeUserRecipe({
				actorUserId: context.principal.ownerUserId,
				aggregate: patchRecipe(current, args.patch),
				conflictGroups,
				operation: 'upsert'
			});
			return { recipe };
		}
	},
	{
		name: 'delete_user_recipe',
		description:
			'Archive a saved recipe by recipeId. Use only when the user clearly wants the recipe removed from their menu; this is reversible in app data but should be treated as destructive.',
		inputSchema: Schema.Struct({ ...optionalHouseholdInput, recipeId: Schema.String }),
		annotations: { readOnlyHint: false, destructiveHint: true },
		handler: async (context, args) => {
			resolveUserRecipeProof(context, args, 'recipes:write');
			const recipe = await requireRecipe(
				context.domain,
				context.principal.ownerUserId,
				requiredText(args.recipeId, 'recipeId')
			);
			const deletedAt = new Date().toISOString() as `${string}Z`;
			await context.domain.writeUserRecipe({
				actorUserId: context.principal.ownerUserId,
				aggregate: { ...recipe, deletedAt, updatedAt: deletedAt },
				conflictGroups: ['deletion'],
				operation: 'delete'
			});
			return { deleted: true, recipeId: recipe.id };
		}
	},
	{
		name: 'list_household_plan',
		description:
			'List planned meals for a household date range, plus floating meals unless includeFloating=false. Defaults to today through 14 days out, clamps ranges to 62 days, and supports limit/offset pagination: 60 meals unless you pass a limit, at most 100. Returns a short form of each meal: id, title, date, time, status, plannedCookUserId (a userId from list_user_households), plannedYield, and hasPicture. Use get_household_meal for the ingredients, instructions, and everything else. nextOffset is the offset of the next page, or null on the last one.',
		inputSchema: Schema.Struct({
			...optionalHouseholdInput,
			startDate: Schema.optional(Schema.String),
			endDate: Schema.optional(Schema.String),
			includeFloating: Schema.optional(Schema.Boolean),
			limit: Schema.optional(Schema.Number),
			offset: Schema.optional(Schema.Number)
		}),
		annotations: { readOnlyHint: true },
		handler: async (context, args) => {
			const household = resolveHousehold(context, args, 'meals:read', 'meals:read');
			const range = dateRange(args);
			const offset = boundedInt(args.offset, 0, 0, Number.MAX_SAFE_INTEGER);
			const limit = boundedInt(args.limit, 60, 1, 100);
			const meals = (await context.domain.listHouseholdMeals(household.householdId))
				.filter(
					(meal) =>
						meal.deletedAt === null &&
						(meal.date === null
							? args.includeFloating !== false
							: meal.date >= range.startDate && meal.date <= range.endDate)
				)
				.toSorted((left, right) =>
					`${left.date ?? ''}\u0000${left.time ?? ''}\u0000${left.sortOrder ?? 0}`.localeCompare(
						`${right.date ?? ''}\u0000${right.time ?? ''}\u0000${right.sortOrder ?? 0}`
					)
				);
			return {
				...range,
				limit,
				offset,
				nextOffset: meals.length > offset + limit ? offset + limit : null,
				meals: meals.slice(offset, offset + limit).map(mealSummary)
			};
		}
	},
	{
		name: 'create_household_meal',
		description:
			'Plan one household meal. Use userRecipeId for an existing saved recipe, url to import a JSON-LD recipe from a web page, recipe for a fully specified recipe object, or customMeal for an ad-hoc meal. url and recipe also save the recipe in the key owner’s menu when this agent may change recipes; otherwise only the meal holds it. Omit date for a floating meal.',
		inputSchema: Schema.Struct({
			...optionalHouseholdInput,
			...mealFields
		}),
		annotations: { readOnlyHint: false },
		handler: async (context, args) => {
			const household = resolveHousehold(context, args, 'meals:write', 'meals:write');
			return { meal: await createMeal(context, household.householdId, args) };
		}
	},
	{
		name: 'create_household_meals',
		description:
			'Plan up to 50 household meals in one call. Each item accepts userRecipeId, url, recipe, or customMeal. Valid meals are created even when other items fail; errors identify the item index, meal label, URL, and import/create reason so you can retry only failures.',
		inputSchema: Schema.Struct({
			...optionalHouseholdInput,
			meals: Schema.Array(uncheckedMeal)
		}),
		annotations: { readOnlyHint: false },
		handler: async (context, args) => {
			const household = resolveHousehold(context, args, 'meals:write', 'meals:write');
			if (!Array.isArray(args.meals) || args.meals.length < 1 || args.meals.length > 50) {
				throw toolError('invalid_input', 'Pass between 1 and 50 meals.');
			}
			const created = [];
			const errors = [];
			for (const [index, value] of args.meals.entries()) {
				if (!isRecord(value)) {
					errors.push({ index, code: 'invalid_input', message: 'Meal must be an object.' });
					continue;
				}
				try {
					const meal = decodeToolInput(mealShape, value);
					created.push(await createMeal(context, household.householdId, meal));
				} catch (cause) {
					errors.push({
						index,
						meal: mealFailureLabel(value, index),
						url: text(value.url),
						code: text(value.url) ? 'import_or_create_failed' : 'create_failed',
						message: asToolError(cause).message
					});
				}
			}
			return { created, errors };
		}
	},
	{
		name: 'get_household_meal',
		description:
			'Fetch one planned or floating meal by mealId, including its recipe details, schedule fields, and followsRecipe: true with recipeVersionId while it still shows a version of its recipe. Use before editing when you need the current meal-specific state.',
		inputSchema: Schema.Struct({ ...optionalHouseholdInput, mealId: Schema.String }),
		annotations: { readOnlyHint: true },
		handler: async (context, args) => {
			const household = resolveHousehold(context, args, 'meals:read', 'meals:read');
			return {
				meal: await requireMeal(
					context.domain,
					household.householdId,
					requiredText(args.mealId, 'mealId')
				)
			};
		}
	},
	{
		name: 'update_household_meal',
		description:
			'Patch one planned or floating meal by mealId. Use for date/time changes, cook assignment, servings, status, or ad-hoc meal text. Omitted fields stay unchanged; set date/time to null to make the meal floating or unscheduled.',
		inputSchema: Schema.Struct({
			...optionalHouseholdInput,
			mealId: Schema.String,
			patch: mealPatchShape
		}),
		annotations: { readOnlyHint: false },
		handler: async (context, args) => {
			const household = resolveHousehold(context, args, 'meals:write', 'meals:write');
			if (!isRecord(args.patch)) throw toolError('invalid_input', 'Meal patch is required.');
			const meal = await requireMeal(
				context.domain,
				household.householdId,
				requiredText(args.mealId, 'mealId')
			);
			const conflictGroups = mealPatchConflictGroups(args.patch);
			if (conflictGroups.length === 0) return { meal };
			// An edit of the meal's recipe fields copies a recipe-following meal first (spec §5.3).
			const editsContent = conflictGroups.some((group) =>
				(MEAL_CONTENT_GROUPS as readonly string[]).includes(group)
			);
			const base = editsContent
				? await copyMealBeforeEdit({
						domain: context.domain,
						actorUserId: context.principal.ownerUserId,
						householdId: household.householdId,
						meal
					})
				: meal;
			return {
				meal: written(
					await context.domain.writeHouseholdMeal({
						actorUserId: context.principal.ownerUserId,
						householdId: household.householdId,
						aggregate: patchMeal(base, args.patch),
						conflictGroups,
						operation: 'upsert'
					})
				)
			};
		}
	},
	{
		name: 'delete_household_meal',
		description:
			'Delete one planned or floating household meal by mealId. Use only when the user clearly wants that meal removed from the plan.',
		inputSchema: Schema.Struct({ ...optionalHouseholdInput, mealId: Schema.String }),
		annotations: { readOnlyHint: false, destructiveHint: true },
		handler: async (context, args) => {
			const household = resolveHousehold(context, args, 'meals:write', 'meals:write');
			const meal = await requireMeal(
				context.domain,
				household.householdId,
				requiredText(args.mealId, 'mealId')
			);
			const deletedAt = new Date().toISOString() as `${string}Z`;
			await context.domain.writeHouseholdMeal({
				actorUserId: context.principal.ownerUserId,
				householdId: household.householdId,
				aggregate: { ...meal, deletedAt, updatedAt: deletedAt },
				conflictGroups: ['deletion'],
				operation: 'delete'
			});
			return { deleted: true, mealId: meal.id };
		}
	},
	{
		name: 'create_meal_check_in',
		description:
			'Create or update the key owner’s personal check-in for a meal. Use after a meal is cooked or skipped to record repeat/neutral/avoid feedback, optional reason, cooked status, and cookTimeMinutes when the key owner was the planned cook. An update keeps the reason and time you omit; set one to null to clear it.',
		inputSchema: Schema.Struct({
			...optionalHouseholdInput,
			mealId: Schema.String,
			verdict: Schema.Literal('repeat', 'neutral', 'avoid'),
			cooked: Schema.optional(Schema.Boolean),
			cookTime: Schema.optional(Schema.NullOr(Schema.Number)),
			cookTimeMinutes: Schema.optional(Schema.NullOr(Schema.Number)),
			reason: Schema.optional(Schema.NullOr(Schema.String))
		}),
		annotations: { readOnlyHint: false },
		handler: async (context, args) => {
			const household = resolveHousehold(context, args, 'check_ins:write', 'meals:write');
			const mealId = requiredText(args.mealId, 'mealId');
			const meal = await requireMeal(context.domain, household.householdId, mealId);
			const existing = await context.domain.getMealCheckIn(
				household.householdId,
				mealId,
				context.principal.ownerUserId
			);
			const cooked = args.cooked !== false;
			// Only the planned cook can report how long cooking took, as in the check-in dialog.
			const reportsCookTime = cooked && meal.plannedCookUserId === context.principal.ownerUserId;
			const given = args.cookTimeMinutes === undefined ? args.cookTime : args.cookTimeMinutes;
			// What a second check-in leaves out keeps what the person said before. Null clears it.
			const rawCookTime = given === undefined ? existing?.cookTimeMinutes : given;
			const cookTime = reportsCookTime
				? (optionalNumber(rawCookTime, 'cookTimeMinutes') ?? null)
				: null;
			const reason = args.reason === undefined ? (existing?.reason ?? null) : text(args.reason);
			const checkIn = await context.domain.writeMealCheckIn({
				actorUserId: context.principal.ownerUserId,
				householdId: household.householdId,
				aggregate: makeCheckIn({
					existing,
					mealId,
					reporterUserId: context.principal.ownerUserId,
					verdict: args.verdict === 'repeat' || args.verdict === 'avoid' ? args.verdict : 'neutral',
					cookTimeMinutes: cookTime === null ? null : Math.max(1, Math.round(cookTime)),
					reason,
					recipeVersionId: meal.recipeVersionId
				})
			});
			const status = cooked ? 'cooked' : 'skipped';
			const updatedMeal = written(
				await context.domain.writeHouseholdMeal({
					actorUserId: context.principal.ownerUserId,
					householdId: household.householdId,
					aggregate: { ...meal, status },
					conflictGroups: ['status'],
					operation: 'upsert'
				})
			);
			return { checkIn, meal: updatedMeal };
		}
	},
	{
		name: 'list_meal_check_ins',
		description:
			'List active household meal check-ins, optionally narrowed to one meal. Returns each check-in’s id, mealId, reporterUserId (a userId from list_user_households), verdict, cookTimeMinutes, reason, and createdAt.',
		inputSchema: Schema.Struct({
			...optionalHouseholdInput,
			mealId: Schema.optional(Schema.String)
		}),
		annotations: { readOnlyHint: true },
		handler: async (context, args) => {
			const household = resolveHousehold(context, args, 'check_ins:read', 'meals:read');
			const mealId = text(args.mealId);
			return {
				checkIns: (
					await context.domain.listMealCheckIns(household.householdId, ...(mealId ? [mealId] : []))
				).map(checkInSummary)
			};
		}
	},
	{
		name: 'get_food_profile',
		description:
			'Read the key owner’s active food preferences, custom foods and units, aliases, and display overrides. For a food that a household keeps to itself, foodName is its name when this agent can access that household or the household no longer exists, and null otherwise. User-owned profile data is available through any granted paid household.',
		inputSchema: Schema.Struct({ ...optionalHouseholdInput }),
		annotations: { readOnlyHint: true },
		handler: async (context, args) => {
			resolveUserDataProof(context, args, 'food_profile:read', 'recipes:read');
			const { ownerUserId } = context.principal;
			return {
				profile: await context.domain.getUserFoodProfile(ownerUserId, householdIdsOf(context))
			};
		}
	},
	{
		name: 'search_foods',
		description:
			'Find foods by name in any language Maal speaks: English, Dutch, German, Swedish, Danish, Norwegian, Spanish, French, Italian, or Portuguese. Use this to get the foodId for set_food_preference. Returns the best fits first, 10 unless you pass a limit, at most 25, and total says how many there are. Each food has a foodId, name (what the app calls it for this household), and matchedName with matchedLocale (the name that fits the query, and its language). A word can mean another food in another language, so check matchedLocale. Foods a household added are included only for households this agent can access; pass householdId to look in one household.',
		inputSchema: Schema.Struct({
			...optionalHouseholdInput,
			query: foodQuery,
			limit: Schema.optional(Schema.Number)
		}),
		annotations: { readOnlyHint: true },
		handler: async (context, args) => {
			const proof = resolveUserDataProof(context, args, 'food_profile:read', 'recipes:read');
			const foods = await context.domain.searchFoods({
				query: requiredText(args.query, 'query'),
				ownerUserId: context.principal.ownerUserId,
				householdIds: text(args.householdId)
					? [proof.householdId]
					: householdIdsOf(context, 'recipes:read'),
				shownInHouseholdId: proof.householdId
			});
			return { total: foods.length, foods: foods.slice(0, boundedInt(args.limit, 10, 1, 25)) };
		}
	},
	{
		name: 'set_food_preference',
		description:
			'Create or update the key owner’s preference for one canonical or custom food. Get its foodId from search_foods. Use favourite, like, dislike, or disallowed and optionally record a short reason.',
		inputSchema: Schema.Struct({
			...optionalHouseholdInput,
			foodId: Schema.String,
			preference: Schema.Literal('favourite', 'like', 'dislike', 'disallowed'),
			reason: Schema.optional(Schema.NullOr(Schema.String))
		}),
		annotations: { readOnlyHint: false },
		handler: async (context, args) => {
			resolveUserDataProof(context, args, 'food_profile:write', 'recipes:write');
			const foodId = requiredText(args.foodId, 'foodId');
			const householdIds = householdIdsOf(context);
			const profile = await context.domain.getUserFoodProfile(
				context.principal.ownerUserId,
				householdIds
			);
			const existing = profile.userFoodPreferences.find((row) => row.foodId === foodId);
			const now = new Date().toISOString() as `${string}Z`;
			const preference = await context.domain.writeUserFoodPreference({
				actorUserId: context.principal.ownerUserId,
				householdIds,
				aggregate: {
					id: existing?.id ?? uuidv7(),
					workosUserId: context.principal.ownerUserId,
					foodId,
					preference:
						args.preference === 'favourite' ||
						args.preference === 'dislike' ||
						args.preference === 'disallowed'
							? args.preference
							: 'like',
					reason: args.reason === undefined ? (existing?.reason ?? null) : text(args.reason),
					schemaVersion: 1,
					revision: existing?.revision ?? 0,
					createdAt: existing?.createdAt ?? now,
					updatedAt: now,
					deletedAt: null,
					conflictClocks: existing?.conflictClocks ?? {}
				}
			});
			return { preference };
		}
	},
	{
		name: 'create_household_invite',
		description:
			'Create a Maal invite code for a household member or child. The returned plaintext code is shown once; share it with the intended person.',
		inputSchema: Schema.Struct({
			...optionalHouseholdInput,
			roleSlug: Schema.Literal('member', 'child'),
			expiresInDays: Schema.Literal(1, 7, 30),
			maxUses: Schema.optional(Schema.NullOr(Schema.Number))
		}),
		annotations: { readOnlyHint: false },
		handler: async (context, args) => {
			const household = resolveHousehold(context, args, 'households:write', 'households:write');
			const maxUses = args.maxUses === null ? null : boundedInt(args.maxUses, 1, 1, 100);
			return context.administration.createInvite({
				householdId: household.householdId,
				roleSlug: args.roleSlug === 'child' ? 'child' : 'member',
				expiresInDays:
					args.expiresInDays === 1 || args.expiresInDays === 30 ? args.expiresInDays : 7,
				maxUses
			});
		}
	},
	{
		name: 'revoke_household_invite',
		description: 'Revoke an unused or partially used Maal household invite immediately.',
		inputSchema: Schema.Struct({ ...optionalHouseholdInput, inviteId: Schema.String }),
		annotations: { readOnlyHint: false, destructiveHint: true },
		handler: async (context, args) => {
			const household = resolveHousehold(context, args, 'households:write', 'households:write');
			return {
				invite: await context.administration.revokeInvite(
					household.householdId,
					requiredText(args.inviteId, 'inviteId')
				)
			};
		}
	},
	{
		name: 'update_household_member_role',
		description:
			'Change a household member between admin, member, and child. Billing-owner and last-admin protections still apply.',
		inputSchema: Schema.Struct({
			...optionalHouseholdInput,
			membershipId: Schema.String,
			roleSlug: Schema.Literal('admin', 'member', 'child')
		}),
		annotations: { readOnlyHint: false },
		handler: async (context, args) => {
			const household = resolveHousehold(context, args, 'households:write', 'households:write');
			return {
				membership: await context.administration.updateMemberRole(
					household.householdId,
					requiredText(args.membershipId, 'membershipId'),
					args.roleSlug === 'admin' || args.roleSlug === 'child' ? args.roleSlug : 'member'
				)
			};
		}
	},
	{
		name: 'remove_household_member',
		description:
			'Remove a household member. Current billing-owner, last-admin, and directory-managed protections still apply.',
		inputSchema: Schema.Struct({ ...optionalHouseholdInput, membershipId: Schema.String }),
		annotations: { readOnlyHint: false, destructiveHint: true },
		handler: async (context, args) => {
			const household = resolveHousehold(context, args, 'households:write', 'households:write');
			const membershipId = requiredText(args.membershipId, 'membershipId');
			await context.administration.removeMember(household.householdId, membershipId);
			return { householdId: household.householdId, membershipId, removed: true };
		}
	}
];
