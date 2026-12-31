import { Either, JSONSchema, ParseResult, Schema } from 'effect';

import { LocalDateSchema, LocalTimeSchema } from '$lib/domain/contracts/primitives.js';
import { MealStatusSchema } from '$lib/domain/meals/schema.js';

import { toolError } from './results.js';

export type ToolInputSchema = Schema.Schema.AnyNoContext;

/** Replaces Effect's own words with what an agent has to send instead. */
const say = (message: string) => ({ message: () => ({ message, override: true }) });
const nullable = <A, I>(schema: Schema.Schema<A, I>) => Schema.optional(Schema.NullOr(schema));

// `Schema.Int` would put a `$ref` in the tool list, which not every client resolves.
const wholeNumber = Schema.Number.pipe(Schema.int());
const date = LocalDateSchema.annotations(say('Use a date such as 2026-12-31.'));
const time = LocalTimeSchema.annotations(say('Use a 24-hour time such as 18:30.'));
const minutes = wholeNumber
	.pipe(Schema.greaterThanOrEqualTo(0))
	.annotations(say('Use a whole number of minutes.'));
const servings = wholeNumber
	.pipe(Schema.greaterThan(0))
	.annotations(say('Use a whole number of servings, 1 or more.'));

/** A search compares every food name with these words, so their number has a limit. */
export const foodQuery = Schema.String.pipe(Schema.maxLength(100)).annotations(
	say('Use the name of one food, at most 100 characters.')
);

export const optionalHouseholdInput = { householdId: Schema.optional(Schema.String) };
const stringArray = Schema.Array(Schema.String);

const recipeFields = {
	title: Schema.optional(Schema.String),
	description: nullable(Schema.String),
	image: nullable(Schema.String),
	imageUrl: nullable(Schema.String),
	sourceUrl: nullable(Schema.String),
	sourceSiteName: nullable(Schema.String),
	sourceAuthorName: nullable(Schema.String),
	sourcePublisherName: nullable(Schema.String),
	sourceIsBasedOnUrl: nullable(Schema.String),
	prepTimeMinutes: nullable(minutes),
	cookTimeMinutes: nullable(minutes),
	yield: nullable(Schema.Number),
	ingredients: Schema.optional(stringArray),
	instructions: Schema.optional(stringArray),
	userNotes: nullable(Schema.String)
};

export const recipeShape = Schema.Struct(recipeFields);
export const createRecipeShape = Schema.Struct({ ...recipeFields, title: Schema.String });
export const emptyInput = Schema.Struct({});

export const mealFields = {
	userRecipeId: nullable(Schema.String),
	url: nullable(Schema.String),
	recipe: nullable(createRecipeShape),
	customMeal: nullable(recipeShape),
	date: nullable(date),
	time: nullable(time),
	plannedCookUserId: nullable(Schema.String),
	servingsPlanned: nullable(servings)
};
export const mealShape = Schema.Struct(mealFields);

/** Lists the fields of a meal but accepts anything, so one wrong meal doesn't refuse its batch. */
export const uncheckedMeal = Schema.Unknown.annotations({
	// Only the outermost schema names its dialect.
	jsonSchema: { ...JSONSchema.make(mealShape), $schema: undefined }
});

export const mealPatchShape = Schema.Struct({
	date: nullable(date),
	time: nullable(time),
	sortOrder: nullable(wholeNumber.pipe(Schema.greaterThanOrEqualTo(0))),
	plannedCookUserId: nullable(Schema.String),
	servingsPlanned: nullable(servings),
	plannedYield: nullable(servings),
	status: Schema.optional(
		MealStatusSchema.annotations(say(`Use ${MealStatusSchema.literals.join(', ')}.`))
	),
	title: Schema.optional(Schema.String),
	description: nullable(Schema.String),
	cookTimeMinutes: nullable(minutes),
	ingredients: Schema.optional(stringArray),
	instructions: Schema.optional(stringArray)
});

/**
 * Checks what an agent sent and names each field that is wrong, so it can correct itself. A field
 * the tool doesn't have is wrong too: leaving it out would answer "done" to a change nobody made.
 */
export const decodeToolInput = (
	schema: ToolInputSchema,
	value: unknown
): Record<string, unknown> => {
	const decoded = Schema.decodeUnknownEither(schema, { onExcessProperty: 'error', errors: 'all' })(
		value
	);
	if (Either.isRight(decoded)) return decoded.right as Record<string, unknown>;
	const problems = new Map<string, string>();
	for (const { path, message } of ParseResult.ArrayFormatter.formatErrorSync(decoded.left)) {
		// What was sent stays out of the answer, and so does that leaving the field out would work.
		const problem = message.replace(/, actual [\s\S]*$/, '');
		if (problem === 'Expected null' || problem === 'Expected undefined') continue;
		const field = path.join('.') || 'arguments';
		const earlier = problems.get(field);
		// Each option of a choice is a problem of its own.
		problems.set(field, earlier ? `${earlier} or ${problem.replace(/^Expected /, '')}` : problem);
	}
	throw toolError(
		'invalid_input',
		[...problems].map(([field, problem]) => `${field}: ${problem}`).join('\n')
	);
};
