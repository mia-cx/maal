import { Schema } from 'effect';
import { uuidv7 } from 'uuidv7';

import { householdAccessTables, type LocalCommand } from '$lib/client/local/commands.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import { decodeRows } from '$lib/client/local/decode-rows.js';
import {
	planMealCommand,
	recipeProvenanceDetachCommands,
	type MealCommandContext,
	type PlanMealOptions
} from '$lib/client/meals/commands.js';
import { LocalDecodeError } from '$lib/domain/contracts/errors.js';
import {
	DomainIdSchema,
	UtcInstantSchema,
	type UtcInstant
} from '$lib/domain/contracts/primitives.js';
import { CURRENT_SCHEMA_VERSION } from '$lib/domain/contracts/versions.js';
import { copyRecipeIntoMeal } from '$lib/domain/meals/recipe-following.js';
import { RecipeFollowingMealSchema, type MealAggregate } from '$lib/domain/meals/schema.js';
import {
	RECIPE_CONFLICT_GROUPS,
	RecipeAggregateSchema,
	RecipeImportedCandidateSchema,
	StoredRecipeSchema,
	isRecipeAggregate,
	type RecipeAggregate,
	type RecipeImportedCandidate,
	type RecipeIngredient,
	type RecipeInstruction,
	type RecipePurgeTombstone,
	type StoredRecipe
} from '$lib/domain/recipes/schema.js';

import { loadUnitCatalog } from '$lib/client/taxonomy/effective-preferences.js';
import {
	createRecipeReader,
	type RecipeCatalog,
	type RecipeReader
} from '$lib/recipes/source-normalization.js';

import { executeRecipeCommands, removePurgedRecipeVersions } from './versions.js';

const NullableStringSchema = Schema.NullOr(Schema.String);
const NullableNonNegativeIntSchema = Schema.NullOr(Schema.NonNegativeInt);
const NullableFiniteNumberSchema = Schema.NullOr(
	Schema.Number.pipe(Schema.filter(Number.isFinite))
);

export const RecipeIngredientEditSchema = Schema.Struct({
	id: Schema.NullOr(DomainIdSchema),
	amount: Schema.String,
	unit: Schema.String,
	item: Schema.String,
	/** The unit and food someone picked from the catalog. Without one, the words decide. */
	unitId: Schema.optional(Schema.String),
	foodId: Schema.optional(Schema.String)
});
export type RecipeIngredientEdit = typeof RecipeIngredientEditSchema.Type;

export const RecipeInstructionEditSchema = Schema.Struct({
	id: Schema.NullOr(DomainIdSchema),
	position: Schema.Int.pipe(Schema.greaterThan(0)),
	text: Schema.String
});
export type RecipeInstructionEdit = typeof RecipeInstructionEditSchema.Type;

export const RecipeEditorPatchSchema = Schema.Struct({
	title: Schema.String.pipe(Schema.minLength(1)),
	description: NullableStringSchema,
	/** Left out, an update keeps the picture that is stored. */
	imageUrl: Schema.optional(NullableStringSchema),
	sourceUrl: NullableStringSchema,
	sourceSiteName: NullableStringSchema,
	sourceAuthorName: NullableStringSchema,
	sourcePublisherName: NullableStringSchema,
	sourceIsBasedOnUrl: NullableStringSchema,
	prepTimeMinutes: NullableNonNegativeIntSchema,
	cookTimeMinutes: NullableNonNegativeIntSchema,
	yield: NullableFiniteNumberSchema,
	ingredients: Schema.Array(RecipeIngredientEditSchema),
	instructions: Schema.Array(RecipeInstructionEditSchema)
});
export type RecipeEditorPatch = typeof RecipeEditorPatchSchema.Type;

const RecipeMutationPayloadSchema = Schema.Struct({
	recipeId: DomainIdSchema,
	conflictGroups: Schema.Array(Schema.String),
	patch: Schema.Unknown
});

const RecipeDeletePayloadSchema = Schema.Struct({
	recipeId: DomainIdSchema,
	deletedAt: UtcInstantSchema,
	permanent: Schema.Boolean,
	reason: Schema.NullOr(Schema.Literal('permanent_delete', 'recovery_expired'))
});

export interface RecipeCommandContext {
	authSlotId: string;
	ownerUserId: string;
	originDeviceId: string;
	occurredAt?: UtcInstant;
}

const decode = <A, I>(schema: Schema.Schema<A, I>, value: unknown, operation: string): A => {
	try {
		return Schema.decodeUnknownSync(schema)(value);
	} catch {
		throw new LocalDecodeError({ operation, message: 'Recipe data did not match its contract.' });
	}
};

const commandTime = (context: Pick<RecipeCommandContext, 'occurredAt'>): UtcInstant =>
	decode(
		UtcInstantSchema,
		context.occurredAt ?? new Date().toISOString(),
		'decode recipe mutation time'
	);

const requireOwnedRecipe = (
	record: unknown,
	ownerUserId: string,
	operation: string
): RecipeAggregate => {
	const stored = decode(StoredRecipeSchema, record, operation);
	if (!isRecipeAggregate(stored) || stored.ownerUserId !== ownerUserId) {
		throw new LocalDecodeError({
			operation,
			message: 'The recipe is not available to this profile.'
		});
	}
	return stored;
};

export const recipeSearchTokens = (recipe: {
	title: string;
	description: string | null;
	sourceSiteName: string | null;
	sourceAuthorName: string | null;
	ingredients: readonly { sourceFoodLabel: string; originalText: string }[];
	classifications: readonly { value: string; normalizedValue: string }[];
}): string[] => {
	const normalized = [
		recipe.title,
		recipe.description,
		recipe.sourceSiteName,
		recipe.sourceAuthorName,
		...recipe.ingredients.flatMap(({ sourceFoodLabel, originalText }) => [
			sourceFoodLabel,
			originalText
		]),
		...recipe.classifications.flatMap(({ value, normalizedValue }) => [value, normalizedValue])
	]
		.filter((value): value is string => Boolean(value))
		.flatMap((value) =>
			value
				.normalize('NFKD')
				.replace(/[\u0300-\u036f]/g, '')
				.toLocaleLowerCase()
				.split(/[^\p{L}\p{N}]+/u)
				.filter(Boolean)
		);
	return [...new Set(normalized)];
};

const reconcileIngredients = (
	current: readonly RecipeIngredient[],
	edits: readonly RecipeIngredientEdit[],
	occurredAt: UtcInstant,
	reader: RecipeReader,
	catalog: RecipeCatalog
): RecipeIngredient[] => {
	const byId = new Map(current.map((ingredient) => [ingredient.id, ingredient]));
	const units = new Map(catalog.units.map((unit) => [unit.id, unit]));
	const foodIds = new Set(catalog.foods.map(({ id }) => id));
	return edits
		.filter(({ item }) => item.trim().length > 0)
		.map((edit, lineIndex) => {
			const existing = edit.id === null ? undefined : byId.get(edit.id);
			const amount = edit.amount.trim();
			const unit = edit.unit.trim();
			const item = edit.item.trim();
			const pickedUnit = units.get(edit.unitId ?? '');
			const pickedFoodId = edit.foodId && foodIds.has(edit.foodId) ? edit.foodId : null;
			// An untouched line keeps its stored source text and normalization.
			if (
				existing &&
				existing.sourceAmountText === (amount || null) &&
				existing.sourceUnitLabel === (unit || null) &&
				existing.sourceFoodLabel === item &&
				(!pickedUnit || pickedUnit.id === existing.unitId) &&
				(!pickedFoodId || pickedFoodId === existing.foodId)
			) {
				return existing.lineIndex === lineIndex ? existing : { ...existing, lineIndex };
			}
			const read = reader.readParts({ amount, unit, item });
			// What someone picked wins, then the link of words that did not change, then the words. The
			// words alone can miss: a picked name can be in another language than the recipe.
			const sameUnit = existing?.unitId && existing.sourceUnitLabel === (unit || null);
			const { unitId, baseUnitId } = pickedUnit
				? { unitId: pickedUnit.id, baseUnitId: pickedUnit.baseUnitId }
				: sameUnit
					? existing
					: read;
			return {
				id: existing?.id ?? uuidv7(),
				lineIndex,
				...read,
				unitId,
				baseUnitId,
				foodId:
					pickedFoodId ??
					(existing?.sourceFoodLabel === item ? existing.foodId : null) ??
					read.foodId,
				optional: existing?.optional ?? false,
				confidence: 1,
				createdAt: existing?.createdAt ?? occurredAt
			};
		});
};

const reconcileInstructions = (
	current: readonly RecipeInstruction[],
	edits: readonly RecipeInstructionEdit[],
	occurredAt: UtcInstant
): RecipeInstruction[] => {
	const byId = new Map(current.map((instruction) => [instruction.id, instruction]));
	return edits
		.filter(({ text }) => text.trim().length > 0)
		.toSorted((left, right) => left.position - right.position)
		.map((edit, stepIndex) => {
			const existing = edit.id === null ? undefined : byId.get(edit.id);
			const text = edit.text.trim();
			if (existing && existing.stepIndex === stepIndex && existing.text === text) return existing;
			return {
				id: existing?.id ?? uuidv7(),
				stepIndex,
				sectionName: existing?.sectionName ?? null,
				text,
				durationMinutes: existing?.durationMinutes ?? null,
				confidence: existing?.confidence ?? 1,
				createdAt: existing?.createdAt ?? occurredAt,
				updatedAt: occurredAt
			};
		});
};

/**
 * Builds the ingredient, instruction, and instruction-event sidecars for an editor save. Edited
 * lines are parsed again; untouched lines and the events of unchanged instruction text are kept.
 */
export const reconcileRecipeLines = (
	current: Pick<
		RecipeImportedCandidate,
		'ingredients' | 'instructions' | 'instructionEvents' | 'sourceLanguage'
	>,
	patch: Pick<RecipeEditorPatch, 'ingredients' | 'instructions'>,
	occurredAt: UtcInstant,
	catalog: RecipeCatalog
): Pick<RecipeImportedCandidate, 'ingredients' | 'instructions' | 'instructionEvents'> => {
	const instructions = reconcileInstructions(current.instructions, patch.instructions, occurredAt);
	const previousText = new Map(current.instructions.map(({ id, text }) => [id, text]));
	const reader = createRecipeReader(catalog, {
		language: current.sourceLanguage,
		lines: patch.ingredients.map(({ amount, unit, item }) => `${amount} ${unit} ${item}`)
	});
	return {
		ingredients: reconcileIngredients(
			current.ingredients,
			patch.ingredients,
			occurredAt,
			reader,
			catalog
		),
		instructions,
		instructionEvents: instructions.flatMap((instruction) =>
			previousText.get(instruction.id) === instruction.text
				? current.instructionEvents.filter(
						({ recipeInstructionId }) => recipeInstructionId === instruction.id
					)
				: reader.readTemperatures(instruction, occurredAt)
		)
	};
};

const recipeWriteCommand = (
	context: RecipeCommandContext,
	recipeId: string,
	conflictGroups: readonly string[],
	payload: unknown,
	update: (current: unknown | undefined) => unknown,
	operation: 'upsert' | 'delete' = 'upsert'
): LocalCommand => ({
	authSlotId: context.authSlotId,
	scopeKind: 'user',
	scopeId: context.ownerUserId,
	entityKind: 'recipe',
	aggregateId: recipeId,
	conflictGroup: conflictGroups.length === 1 ? conflictGroups[0]! : 'aggregate',
	operation,
	originDeviceId: context.originDeviceId,
	occurredAt: commandTime(context),
	payload,
	payloadSchema: operation === 'delete' ? RecipeDeletePayloadSchema : RecipeMutationPayloadSchema,
	writes: [
		{
			store: 'recipes',
			aggregateId: recipeId,
			identity: { id: recipeId, ownerUserId: context.ownerUserId },
			conflictGroups,
			schema: StoredRecipeSchema,
			update
		}
	]
});

/** Commits one recipe write of this device, with the version it adds (spec §5.2). */
const executeRecipeCommand = async (
	database: MaalDatabase,
	...args: Parameters<typeof recipeWriteCommand>
) => (await executeRecipeCommands(database, [recipeWriteCommand(...args)]))[0]!;

/** A freshly planned recipe-following meal, shown with the recipe it was planned from. */
const plannedMeal = (aggregate: unknown, recipe: RecipeAggregate): MealAggregate =>
	copyRecipeIntoMeal(decode(RecipeFollowingMealSchema, aggregate, 'decode planned meal'), recipe);

const createRecipeCommand = (
	context: RecipeCommandContext,
	patchInput: RecipeEditorPatch,
	recipeId: string,
	catalog: RecipeCatalog
): { recipe: RecipeAggregate; command: LocalCommand } => {
	const occurredAt = commandTime(context);
	const patch = decode(RecipeEditorPatchSchema, patchInput, 'decode recipe editor patch');
	const lines = reconcileRecipeLines(
		{ ingredients: [], instructions: [], instructionEvents: [], sourceLanguage: null },
		patch,
		occurredAt,
		catalog
	);
	const candidateWithoutSearch = {
		schemaVersion: CURRENT_SCHEMA_VERSION,
		revision: 1,
		createdAt: occurredAt,
		updatedAt: occurredAt,
		deletedAt: null,
		conflictClocks: {},
		id: decode(DomainIdSchema, recipeId, 'decode recipe ID'),
		ownerUserId: context.ownerUserId,
		savedFromHouseholdId: null,
		title: patch.title.trim(),
		description: patch.description,
		imageUrl: patch.imageUrl ?? null,
		prepTimeMinutes: patch.prepTimeMinutes,
		cookTimeMinutes: patch.cookTimeMinutes,
		totalTimeMinutes: null,
		yield: patch.yield,
		sourceYieldText: null,
		sourceClaimedMinutes: null,
		sourceDatePublished: null,
		sourceDateModified: null,
		sourceLanguage: null,
		sourceUrl: patch.sourceUrl,
		sourceSiteName: patch.sourceSiteName,
		sourceAuthorName: patch.sourceAuthorName,
		sourcePublisherName: patch.sourcePublisherName,
		sourceIsBasedOnUrl: patch.sourceIsBasedOnUrl,
		sourceImportedAt: occurredAt,
		sourceHtmlHash: null,
		sourceRatingValue: null,
		sourceRatingCount: null,
		sourceReviewCount: null,
		parseConfidence: null,
		ingredientConfidence: null,
		instructionConfidence: null,
		nutritionConfidence: null,
		userNotes: null,
		...lines,
		applianceRequirements: [],
		classifications: [],
		media: [],
		nutritionFacts: [],
		searchTokens: []
	} satisfies RecipeAggregate;
	const candidate: RecipeAggregate = {
		...candidateWithoutSearch,
		searchTokens: recipeSearchTokens(candidateWithoutSearch)
	};
	const command = recipeWriteCommand(
		{ ...context, occurredAt },
		candidate.id,
		RECIPE_CONFLICT_GROUPS,
		{ recipeId: candidate.id, conflictGroups: [...RECIPE_CONFLICT_GROUPS], patch },
		(current) => {
			if (current !== undefined) {
				throw new LocalDecodeError({
					operation: 'create recipe',
					message: 'A recipe with this ID already exists.'
				});
			}
			return candidate;
		}
	);
	return { recipe: candidate, command };
};

export const createRecipeFromEditor = async (
	database: MaalDatabase,
	context: RecipeCommandContext,
	patchInput: RecipeEditorPatch,
	recipeId = uuidv7()
): Promise<RecipeAggregate> => {
	const catalog = await loadUnitCatalog(database, context.ownerUserId, patchInput.ingredients);
	const { command } = createRecipeCommand(context, patchInput, recipeId, catalog);
	const [result] = await executeRecipeCommands(database, [command]);
	return decode(RecipeAggregateSchema, result!.aggregates[0], 'decode created recipe');
};

/**
 * The plan route's "new recipe" gesture: creates the reporter's recipe and plans it as a household meal
 * in one transaction, so a failure leaves neither behind.
 */
export const createRecipeAndPlanMeal = async (
	database: MaalDatabase,
	context: MealCommandContext,
	patchInput: RecipeEditorPatch,
	options: PlanMealOptions = {}
): Promise<{ recipe: RecipeAggregate; meal: MealAggregate }> => {
	const occurredAt = commandTime(context);
	const { recipe, command } = createRecipeCommand(
		{
			authSlotId: context.authSlotId,
			ownerUserId: context.reporterUserId,
			originDeviceId: context.originDeviceId,
			occurredAt
		},
		patchInput,
		uuidv7(),
		await loadUnitCatalog(database, context.reporterUserId, patchInput.ingredients)
	);
	const [created, planned] = await executeRecipeCommands(database, [
		command,
		planMealCommand({ ...context, occurredAt }, recipe, options)
	]);
	const createdRecipe = decode(
		RecipeAggregateSchema,
		created!.aggregates[0],
		'decode created recipe'
	);
	return { recipe: createdRecipe, meal: plannedMeal(planned!.aggregates[0], createdRecipe) };
};

export const updateRecipeFromEditor = async (
	database: MaalDatabase,
	context: RecipeCommandContext,
	recipeId: string,
	patchInput: RecipeEditorPatch
): Promise<RecipeAggregate> => {
	const occurredAt = commandTime(context);
	const patch = decode(RecipeEditorPatchSchema, patchInput, 'decode recipe editor patch');
	const catalog = await loadUnitCatalog(database, context.ownerUserId, patch.ingredients);
	const result = await executeRecipeCommand(
		database,
		{ ...context, occurredAt },
		recipeId,
		['header', 'ingredients', 'instructions'],
		{ recipeId, conflictGroups: ['header', 'ingredients', 'instructions'], patch },
		(current) => {
			const recipe = requireOwnedRecipe(current, context.ownerUserId, 'update recipe');
			const nextWithoutSearch = {
				...recipe,
				title: patch.title.trim(),
				description: patch.description,
				imageUrl: patch.imageUrl === undefined ? recipe.imageUrl : patch.imageUrl,
				sourceUrl: patch.sourceUrl,
				sourceSiteName: patch.sourceSiteName,
				sourceAuthorName: patch.sourceAuthorName,
				sourcePublisherName: patch.sourcePublisherName,
				sourceIsBasedOnUrl: patch.sourceIsBasedOnUrl,
				prepTimeMinutes: patch.prepTimeMinutes,
				cookTimeMinutes: patch.cookTimeMinutes,
				yield: patch.yield,
				...reconcileRecipeLines(recipe, patch, occurredAt, catalog),
				searchTokens: []
			} satisfies RecipeAggregate;
			return {
				...nextWithoutSearch,
				searchTokens: recipeSearchTokens(nextWithoutSearch)
			};
		}
	);
	return decode(RecipeAggregateSchema, result.aggregates[0], 'decode updated recipe');
};

/**
 * Changes only a recipe's picture, while `if` holds for the recipe as it is stored then. Otherwise,
 * or once the recipe is gone, nothing changes.
 */
export const replaceRecipePicture = async (
	database: MaalDatabase,
	context: RecipeCommandContext,
	recipeId: string,
	imageUrl: string,
	condition: { readonly if: (current: RecipeAggregate) => boolean }
): Promise<void> => {
	let skipped = false;
	try {
		await executeRecipeCommand(
			database,
			context,
			recipeId,
			['header'],
			{ recipeId, conflictGroups: ['header'], patch: { imageUrl } },
			(current) => {
				const stored = current as StoredRecipe | undefined;
				skipped = !stored || !isRecipeAggregate(stored) || !condition.if(stored);
				if (!skipped) {
					const operation = 'replace recipe picture';
					return { ...requireOwnedRecipe(current, context.ownerUserId, operation), imageUrl };
				}
				throw new LocalDecodeError({
					operation: 'replace recipe picture',
					message: 'The recipe has another picture now.'
				});
			}
		);
	} catch (error) {
		if (!skipped) throw error;
	}
};

const importedCandidateCommand = (
	context: RecipeCommandContext,
	candidateInput: RecipeImportedCandidate,
	recipeId: string
): { recipe: RecipeAggregate; command: LocalCommand } => {
	const occurredAt = commandTime(context);
	const candidate = decode(
		RecipeImportedCandidateSchema,
		candidateInput,
		'decode imported recipe candidate'
	);
	const aggregateWithoutSearch = {
		...candidate,
		schemaVersion: CURRENT_SCHEMA_VERSION,
		revision: 1,
		createdAt: occurredAt,
		updatedAt: occurredAt,
		deletedAt: null,
		conflictClocks: {},
		id: decode(DomainIdSchema, recipeId, 'decode recipe ID'),
		ownerUserId: context.ownerUserId,
		searchTokens: []
	} satisfies RecipeAggregate;
	const aggregate: RecipeAggregate = {
		...aggregateWithoutSearch,
		searchTokens: recipeSearchTokens(aggregateWithoutSearch)
	};
	const command = recipeWriteCommand(
		{ ...context, occurredAt },
		aggregate.id,
		RECIPE_CONFLICT_GROUPS,
		{ recipeId: aggregate.id, conflictGroups: [...RECIPE_CONFLICT_GROUPS], patch: candidate },
		(current) => {
			if (current !== undefined) {
				throw new LocalDecodeError({
					operation: 'commit imported recipe',
					message: 'A recipe with this ID already exists.'
				});
			}
			return aggregate;
		}
	);
	return { recipe: aggregate, command };
};

export const commitImportedRecipeCandidate = async (
	database: MaalDatabase,
	context: RecipeCommandContext,
	candidateInput: RecipeImportedCandidate,
	recipeId = uuidv7()
): Promise<RecipeAggregate> => {
	const { command } = importedCandidateCommand(context, candidateInput, recipeId);
	const [result] = await executeRecipeCommands(database, [command]);
	return decode(RecipeAggregateSchema, result!.aggregates[0], 'decode imported recipe');
};

export const updateRecipeFromImportedCandidate = async (
	database: MaalDatabase,
	context: RecipeCommandContext,
	recipeId: string,
	candidateInput: RecipeImportedCandidate
): Promise<RecipeAggregate> => {
	const candidate = decode(
		RecipeImportedCandidateSchema,
		candidateInput,
		'decode imported recipe candidate'
	);
	const conflictGroups = RECIPE_CONFLICT_GROUPS.filter((group) => group !== 'deletion');
	const result = await executeRecipeCommand(
		database,
		{ ...context, occurredAt: commandTime(context) },
		recipeId,
		conflictGroups,
		{ recipeId, conflictGroups, patch: candidate },
		(current) => ({
			...requireOwnedRecipe(current, context.ownerUserId, 'update imported recipe'),
			...candidate,
			searchTokens: recipeSearchTokens(candidate)
		})
	);
	return decode(RecipeAggregateSchema, result.aggregates[0], 'decode updated imported recipe');
};

/**
 * The plan route's "import from URL" gesture: commits the reporter's recipe and plans it as a
 * household meal in one transaction, so a planning failure leaves no recipe behind.
 */
export const commitImportedCandidateAndPlanMeal = async (
	database: MaalDatabase,
	context: MealCommandContext,
	candidateInput: RecipeImportedCandidate,
	options: PlanMealOptions = {}
): Promise<{ recipe: RecipeAggregate; meal: MealAggregate }> => {
	const occurredAt = commandTime(context);
	const { recipe, command } = importedCandidateCommand(
		{
			authSlotId: context.authSlotId,
			ownerUserId: context.reporterUserId,
			originDeviceId: context.originDeviceId,
			occurredAt
		},
		candidateInput,
		uuidv7()
	);
	const [created, planned] = await executeRecipeCommands(database, [
		command,
		planMealCommand({ ...context, occurredAt }, recipe, options)
	]);
	const importedRecipe = decode(
		RecipeAggregateSchema,
		created!.aggregates[0],
		'decode imported recipe'
	);
	return { recipe: importedRecipe, meal: plannedMeal(planned!.aggregates[0], importedRecipe) };
};

export const deleteRecipe = async (
	database: MaalDatabase,
	context: RecipeCommandContext,
	recipeId: string
): Promise<RecipeAggregate> => {
	const deletedAt = commandTime(context);
	const result = await executeRecipeCommand(
		database,
		{ ...context, occurredAt: deletedAt },
		recipeId,
		['deletion'],
		{ recipeId, deletedAt, permanent: false, reason: null },
		(current) => ({
			...requireOwnedRecipe(current, context.ownerUserId, 'delete recipe'),
			deletedAt
		}),
		'delete'
	);
	return decode(RecipeAggregateSchema, result.aggregates[0], 'decode deleted recipe');
};

export const restoreRecipe = async (
	database: MaalDatabase,
	context: RecipeCommandContext,
	recipeId: string
): Promise<RecipeAggregate> => {
	const occurredAt = commandTime(context);
	const result = await executeRecipeCommand(
		database,
		{ ...context, occurredAt },
		recipeId,
		['deletion'],
		{ recipeId, conflictGroups: ['deletion'], patch: { deletedAt: null } },
		(current) => ({
			...requireOwnedRecipe(current, context.ownerUserId, 'restore recipe'),
			deletedAt: null
		})
	);
	return decode(RecipeAggregateSchema, result.aggregates[0], 'decode restored recipe');
};

const purgeStores = (database: MaalDatabase) => [
	database.recipes,
	database.recipeVersions,
	...householdAccessTables(database),
	database.meals,
	database.mealCheckIns,
	database.outbox
];

const purgeRecipe = async (
	database: MaalDatabase,
	context: RecipeCommandContext,
	recipeId: string,
	reason: 'permanent_delete' | 'recovery_expired'
): Promise<RecipePurgeTombstone> => {
	const purgedAt = commandTime(context);
	const retainUntil = new Date(Date.parse(purgedAt) + 365 * 86_400_000).toISOString() as UtcInstant;
	const purge = recipeWriteCommand(
		{ ...context, occurredAt: purgedAt },
		recipeId,
		['deletion'],
		{ recipeId, deletedAt: purgedAt, permanent: true, reason },
		(current) => {
			const recipe = requireOwnedRecipe(current, context.ownerUserId, 'permanently delete recipe');
			return {
				id: recipe.id,
				ownerUserId: recipe.ownerUserId,
				schemaVersion: recipe.schemaVersion,
				revision: recipe.revision,
				createdAt: recipe.createdAt,
				updatedAt: purgedAt,
				deletedAt: recipe.deletedAt ?? purgedAt,
				conflictClocks: recipe.conflictClocks,
				purgedAt,
				retainUntil,
				purgeReason: reason,
				searchTokens: []
			};
		},
		'delete'
	);
	// The recoverable delete keeps meal-copy provenance so a restore brings the history back; only
	// the purge severs it, together with the content, in the same transaction. Recipe-following
	// meals keep their recipe and its versions (spec §5.2).
	const detach = await recipeProvenanceDetachCommands(
		database,
		{
			authSlotId: context.authSlotId,
			reporterUserId: context.ownerUserId,
			originDeviceId: context.originDeviceId,
			occurredAt: purgedAt
		},
		recipeId
	);
	const [result] = await database.transaction('rw', purgeStores(database), async () => {
		const results = await executeRecipeCommands(database, [purge, ...detach]);
		await removePurgedRecipeVersions(database, recipeId);
		return results;
	});
	return decode(
		StoredRecipeSchema,
		result!.aggregates[0],
		'decode recipe tombstone'
	) as RecipePurgeTombstone;
};

export const permanentlyDeleteRecipe = (
	database: MaalDatabase,
	context: RecipeCommandContext,
	recipeId: string
): Promise<RecipePurgeTombstone> => purgeRecipe(database, context, recipeId, 'permanent_delete');

/** Purges recipes past recovery and drops expired tombstones. Damaged recipes stay as they are. */
export const runRecipeRetention = async (
	database: MaalDatabase,
	context: RecipeCommandContext,
	now: UtcInstant = commandTime(context),
	batchSize = 25
): Promise<{ purgedRecipeIds: string[]; expiredTombstoneIds: string[]; hasMore: boolean }> => {
	if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 100) {
		throw new TypeError('Recipe retention batch size must be between 1 and 100.');
	}
	const cutoff = Date.parse(now) - 30 * 86_400_000;
	const { decoded: stored } = decodeRows(
		StoredRecipeSchema,
		await database.recipes.where('ownerUserId').equals(context.ownerUserId).toArray()
	);
	const isPastRecovery = (record: StoredRecipe): boolean =>
		isRecipeAggregate(record) &&
		record.deletedAt !== null &&
		Date.parse(record.deletedAt) <= cutoff;
	const recoverableExpired = stored.filter(isPastRecovery).slice(0, batchSize);
	const purgedRecipeIds: string[] = [];
	for (const { id } of recoverableExpired) {
		await database.transaction('rw', purgeStores(database), async () => {
			// The recipe may have been restored since it was selected, for example in another tab.
			const { decoded } = decodeRows(StoredRecipeSchema, [await database.recipes.get(id)]);
			if (!decoded.some(isPastRecovery)) return;
			await purgeRecipe(database, { ...context, occurredAt: now }, id, 'recovery_expired');
			purgedRecipeIds.push(id);
		});
	}
	const acknowledgedDeletes = new Set(
		(
			await database.outbox
				.where('[scopeKind+scopeId+status]')
				.equals(['user', context.ownerUserId, 'acknowledged'])
				.toArray()
		)
			.filter(({ entityKind, operation }) => entityKind === 'recipe' && operation === 'delete')
			.map(({ aggregateId }) => aggregateId)
	);
	const expiredCandidates = stored
		.filter(
			(record): record is RecipePurgeTombstone =>
				!isRecipeAggregate(record) &&
				Date.parse(record.retainUntil) <= Date.parse(now) &&
				acknowledgedDeletes.has(record.id)
		)
		.map(({ id }) => id);
	const expiredTombstoneIds = expiredCandidates.slice(0, batchSize);
	if (expiredTombstoneIds.length > 0) await database.recipes.bulkDelete(expiredTombstoneIds);
	return {
		purgedRecipeIds,
		expiredTombstoneIds,
		hasMore:
			recoverableExpired.length === batchSize ||
			expiredCandidates.length > expiredTombstoneIds.length
	};
};
