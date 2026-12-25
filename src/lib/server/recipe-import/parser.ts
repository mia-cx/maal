import { Schema } from 'effect';
import { uuidv7 } from 'uuidv7';

import {
	RecipeImportedCandidateSchema,
	type RecipeImportedCandidate
} from '$lib/domain/recipes/schema.js';
import { createRecipeReader, SHIPPED_CATALOG } from '$lib/recipes/source-normalization.js';
import { languageTag } from '$lib/taxonomy/reading.js';

import { fetchRecipePage } from './fetch.js';

type JsonObject = Record<string, unknown>;

export class RecipeImportParseError extends Error {
	readonly _tag = 'RecipeImportParseError';
	constructor(readonly code: 'recipe_not_found' | 'candidate_invalid') {
		super(code);
	}
}

const record = (value: unknown): value is JsonObject =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const clean = (value: string): string =>
	value
		.replace(/<[^>]*>/g, ' ')
		.replaceAll('&nbsp;', ' ')
		.replaceAll('&amp;', '&')
		.replaceAll('&quot;', '"')
		.replaceAll('&#39;', "'")
		.replace(/&deg;|&#0*176;|&#x0*b0;/gi, '°')
		.replace(/\s+/g, ' ')
		.trim();

const text = (value: unknown): string | null =>
	typeof value === 'string' && clean(value) ? clean(value) : null;

const values = (value: unknown): unknown[] =>
	Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];

const firstText = (...candidates: unknown[]): string | null => {
	for (const candidate of candidates) {
		if (Array.isArray(candidate)) {
			const nested = firstText(...candidate);
			if (nested) return nested;
		} else if (record(candidate)) {
			const nested = firstText(candidate.name, candidate.url, candidate['@id']);
			if (nested) return nested;
		} else {
			const found = text(candidate);
			if (found) return found;
		}
	}
	return null;
};

const isRecipe = (value: unknown): boolean =>
	values(value)
		.map((item) => String(item).toLowerCase())
		.some((item) => ['recipe', 'schema:recipe', 'https://schema.org/recipe'].includes(item));

const flatten = (value: unknown): JsonObject[] => {
	if (Array.isArray(value)) return value.flatMap(flatten);
	if (!record(value)) return [];
	return [value, ...flatten(value['@graph'])];
};

const jsonLd = (html: string): unknown[] => {
	const scripts = html.matchAll(
		/<script\b(?=[^>]*\btype=["'][^"']*application\/ld\+json[^"']*["'])[^>]*>([\s\S]*?)<\/script>/gi
	);
	const parsed: unknown[] = [];
	for (const match of scripts) {
		const source = match[1]
			?.replaceAll('<!--', '')
			.replaceAll('-->', '')
			.replaceAll('&quot;', '"')
			.trim();
		if (!source) continue;
		try {
			parsed.push(JSON.parse(source));
		} catch {
			// Ignore malformed unrelated JSON-LD blocks.
		}
	}
	return parsed;
};

const duration = (value: unknown): number | null => {
	const source = text(value);
	if (!source) return null;
	const match = /^PT(?:(\d+)H)?(?:(\d+)M)?$/i.exec(source);
	return match ? Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0) : null;
};

const number = (...candidates: unknown[]): number | null => {
	for (const candidate of candidates) {
		if (typeof candidate === 'number' && Number.isFinite(candidate)) return candidate;
		if (typeof candidate === 'string') {
			const match = /\d+(?:\.\d+)?/.exec(candidate);
			if (match) return Number(match[0]);
		}
	}
	return null;
};

/** What the page's relative addresses start from: its `<base href>`, or its own address. */
const baseAddress = (html: string, pageUrl: string): string => {
	// Leaves out each comment that ends. A `<!--` without an end can be text in a script. Splitting
	// reads a hostile page once, where a pattern would start over at every `<!--`.
	const visible = html
		.split('-->')
		.map((part, index, parts) => (index < parts.length - 1 ? part.split('<!--', 1)[0] : part))
		.join(' ');
	const tag = /<base\s(?:[^<>]*?\s)?href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(visible);
	const href = text(tag?.[1] ?? tag?.[2] ?? tag?.[3]);
	return href && URL.canParse(href, pageUrl) ? new URL(href, pageUrl).href : pageUrl;
};

/** A web address, written out or as a reference (`{ "@id": … }`). `_:photo` is only a label. */
const webAddress = (value: unknown, base: string): string | null => {
	const source = text(record(value) ? value['@id'] : value);
	if (!source || source.startsWith('_:') || !URL.canParse(source, base)) return null;
	const url = new URL(source, base);
	return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
};

const pixels = (value: unknown): number => number(record(value) ? value.value : value) ?? 0;

/**
 * The address of the largest picture in a schema.org `image` value, or of the first one when the page
 * gives no sizes. An `@id` can name a picture that the page's data describes elsewhere. Without that
 * description it is the picture's own address, unless it names a part of a page (`#photo`).
 */
const imageAddress = (
	image: unknown,
	nodes: readonly JsonObject[],
	base: string
): string | null => {
	const pictures = values(image).map((item) => {
		if (!record(item)) return { address: webAddress(item, base), area: 0 };
		const isDescribed = (node: JsonObject) =>
			[...values(node.url), ...values(node.contentUrl)].some(Boolean);
		const id = item['@id'] ? webAddress(item, base) : null;
		const described =
			isDescribed(item) || !item['@id']
				? undefined
				: nodes.find(
						(node) =>
							isDescribed(node) &&
							(node['@id'] === item['@id'] || (id !== null && webAddress(node, base) === id))
					);
		const picture = described ?? item;
		const address = [...values(picture.contentUrl), ...values(picture.url)]
			.map((value) => webAddress(value, base))
			.find((value) => value !== null);
		return {
			address: address ?? (id && !isDescribed(picture) && !new URL(id).hash ? id : null),
			area: pixels(picture.width) * pixels(picture.height)
		};
	});
	return pictures
		.filter(({ address }) => address !== null)
		.reduce<(typeof pictures)[number]>(
			(largest, picture) =>
				largest.address === null || picture.area > largest.area ? picture : largest,
			{ address: null, area: 0 }
		).address;
};

const instructions = (value: unknown): string[] => {
	if (typeof value === 'string') return clean(value) ? [clean(value)] : [];
	if (Array.isArray(value)) return value.flatMap(instructions);
	if (!record(value)) return [];
	if (String(value['@type']).toLowerCase().includes('howtosection')) {
		return instructions(value.itemListElement);
	}
	const found = firstText(value.text, value.name);
	return found ? [found] : [];
};

const sha256 = async (value: string): Promise<string> =>
	[...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))]
		.map((byte) => byte.toString(16).padStart(2, '0'))
		.join('');

/** The language of the recipe. Most recipe data leaves it out, so the page's own language counts too. */
const recipeLanguageTag = (declared: unknown, html: string): string | null =>
	languageTag(firstText(declared)) ??
	(record(declared) ? languageTag(text(declared.alternateName)) : null) ??
	languageTag(/<html\b[^>]*?\slang\s*=\s*["']?([\w-]+)/i.exec(html)?.[1] ?? null);

const siteName = (url: string): string => new URL(url).hostname.replace(/^www\./, '');

export const parseRecipeCandidate = async (input: {
	html: string;
	finalUrl: string;
	now?: `${string}Z`;
}): Promise<RecipeImportedCandidate> => {
	const nodes = jsonLd(input.html).flatMap(flatten);
	const recipe = nodes.find((node) => isRecipe(node['@type']));
	if (!recipe) throw new RecipeImportParseError('recipe_not_found');
	const now = input.now ?? (new Date().toISOString() as `${string}Z`);
	const ingredientLines = values(recipe.recipeIngredient)
		.map((value) => firstText(value))
		.filter((value): value is string => value !== null);
	const sourceLanguage = recipeLanguageTag(recipe.inLanguage, input.html);
	const reader = createRecipeReader(SHIPPED_CATALOG, {
		language: sourceLanguage,
		lines: ingredientLines
	});
	const instructionLines = instructions(recipe.recipeInstructions);
	const parsedInstructions = instructionLines.map((line, stepIndex) => ({
		id: uuidv7(),
		stepIndex,
		sectionName: null,
		text: line,
		durationMinutes: null,
		confidence: 1,
		createdAt: now,
		updatedAt: now
	}));
	const imageUrl = imageAddress(recipe.image, nodes, baseAddress(input.html, input.finalUrl));
	const categories = [
		...values(recipe.recipeCategory).map((value) => ['category', value] as const),
		...values(recipe.recipeCuisine).map((value) => ['cuisine', value] as const),
		...values(recipe.keywords)
			.flatMap((value) => (typeof value === 'string' ? value.split(',') : [value]))
			.map((value) => ['keyword', value] as const)
	];
	const candidate = {
		savedFromHouseholdId: null,
		title: firstText(recipe.name, recipe.headline) ?? 'Imported recipe',
		description: text(recipe.description),
		imageUrl,
		prepTimeMinutes: duration(recipe.prepTime),
		cookTimeMinutes: duration(recipe.cookTime),
		totalTimeMinutes: duration(recipe.totalTime),
		yield: number(recipe.recipeYield, recipe.yield),
		sourceYieldText: firstText(recipe.recipeYield),
		sourceClaimedMinutes: duration(recipe.cookTime) ?? duration(recipe.totalTime),
		sourceDatePublished: text(recipe.datePublished),
		sourceDateModified: text(recipe.dateModified),
		sourceLanguage,
		sourceUrl: input.finalUrl,
		sourceSiteName: siteName(input.finalUrl),
		sourceAuthorName: firstText(recipe.author),
		sourcePublisherName: firstText(recipe.publisher),
		sourceIsBasedOnUrl: firstText(recipe.isBasedOn, recipe.isBasedOnUrl),
		sourceImportedAt: now,
		sourceHtmlHash: await sha256(input.html),
		sourceRatingValue: record(recipe.aggregateRating)
			? number(recipe.aggregateRating.ratingValue)
			: null,
		sourceRatingCount: record(recipe.aggregateRating)
			? number(recipe.aggregateRating.ratingCount)
			: null,
		sourceReviewCount: record(recipe.aggregateRating)
			? number(recipe.aggregateRating.reviewCount)
			: null,
		parseConfidence: 1,
		ingredientConfidence: ingredientLines.length > 0 ? 1 : null,
		instructionConfidence: instructionLines.length > 0 ? 1 : null,
		nutritionConfidence: recipe.nutrition ? 1 : null,
		userNotes: null,
		ingredients: ingredientLines.map((line, lineIndex) => ({
			id: uuidv7(),
			lineIndex,
			...reader.readLine(line),
			optional: /\boptional\b/i.test(line),
			confidence: 1,
			createdAt: now
		})),
		instructions: parsedInstructions,
		instructionEvents: parsedInstructions.flatMap((instruction) =>
			reader.readTemperatures(instruction, now)
		),
		applianceRequirements: [],
		classifications: categories
			.map(([kind, value]) => [kind, firstText(value)] as const)
			.filter((entry): entry is readonly [(typeof entry)[0], string] => entry[1] !== null)
			.map(([kind, value]) => ({
				id: uuidv7(),
				kind,
				value,
				normalizedValue: value.toLocaleLowerCase(),
				schemaOrgValue: value,
				locale: 'en',
				confidence: 1,
				createdAt: now
			})),
		media: imageUrl
			? [
					{
						id: uuidv7(),
						kind: 'image' as const,
						position: 0,
						url: imageUrl,
						contentUrl: null,
						embedUrl: null,
						thumbnailUrl: null,
						name: null,
						caption: null,
						createdAt: now
					}
				]
			: [],
		nutritionFacts: []
	};
	try {
		return Schema.decodeUnknownSync(RecipeImportedCandidateSchema)(candidate);
	} catch {
		throw new RecipeImportParseError('candidate_invalid');
	}
};

export const fetchRecipeCandidate = async (
	url: string,
	options: Parameters<typeof fetchRecipePage>[1] = {}
): Promise<RecipeImportedCandidate> => parseRecipeCandidate(await fetchRecipePage(url, options));
