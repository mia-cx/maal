import { uuidv7 } from 'uuidv7';

import { newPictureId, pictureAddress } from '../../src/lib/domain/pictures.ts';

import { assert } from './staging-cutover-proof.mjs';

/** One white pixel, as a WebP without metadata. */
const PICTURE = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
const RECIPE_GROUPS = [
	'header',
	'ingredients',
	'instructions',
	'appliances',
	'classifications',
	'media',
	'nutrition',
	'deletion'
];
const MEAL_GROUPS = ['header', 'schedule', 'status', 'source', ...RECIPE_GROUPS.slice(1)];

const bookkeeping = (now) => ({
	schemaVersion: 1,
	revision: 0,
	createdAt: now,
	updatedAt: now,
	deletedAt: null,
	conflictClocks: {}
});

const ingredient = (originalText, lineIndex, now) => ({
	id: uuidv7(),
	lineIndex,
	originalText,
	sourceAmountText: null,
	sourceUnitLabel: null,
	sourceFoodLabel: originalText,
	foodId: null,
	quantity: null,
	quantityMax: null,
	unitId: null,
	baseUnitId: null,
	optional: false,
	confidence: 1,
	createdAt: now
});

const newRecipe = ({ ownerUserId, title, imageUrl, now }) => ({
	...bookkeeping(now),
	id: uuidv7(),
	ownerUserId,
	savedFromHouseholdId: null,
	title,
	description: null,
	imageUrl,
	prepTimeMinutes: null,
	cookTimeMinutes: 20,
	totalTimeMinutes: null,
	yield: 2,
	sourceYieldText: null,
	sourceClaimedMinutes: null,
	sourceDatePublished: null,
	sourceDateModified: null,
	sourceLanguage: null,
	sourceUrl: null,
	sourceSiteName: null,
	sourceAuthorName: null,
	sourcePublisherName: null,
	sourceIsBasedOnUrl: null,
	sourceImportedAt: now,
	sourceHtmlHash: null,
	sourceRatingValue: null,
	sourceRatingCount: null,
	sourceReviewCount: null,
	parseConfidence: null,
	ingredientConfidence: null,
	instructionConfidence: null,
	nutritionConfidence: null,
	userNotes: null,
	searchTokens: [],
	ingredients: [ingredient('water', 0, now)],
	instructions: [],
	instructionEvents: [],
	applianceRequirements: [],
	classifications: [],
	media: [],
	nutritionFacts: []
});

const newVersion = (recipe, now) => ({
	...bookkeeping(now),
	id: uuidv7(),
	recipeId: recipe.id,
	ownerUserId: recipe.ownerUserId,
	effectiveAt: now,
	recipe
});

const newFollowingMeal = ({ recipe, householdId, date, now }) => ({
	...bookkeeping(now),
	id: uuidv7(),
	householdId,
	sourceRecipeId: recipe.id,
	followsRecipe: true,
	date,
	time: null,
	sortOrder: null,
	plannedCookUserId: null,
	plannedYield: 2,
	status: 'planned'
});

/** A signed-in device: it pushes what the person did there, and shows what it last pulled. */
const createDevice = (slotJson, signedIn, audience) => {
	const deviceId = uuidv7();
	const shown = new Map();
	let cursor = 0;
	const request = (operation, body) =>
		slotJson(signedIn.slotId, signedIn.session, `sync/${operation}`, {
			method: 'POST',
			body: { protocolVersion: 1, deviceId, audience, ...body }
		});
	return {
		/** A device sends a version with every change of a recipe, because meals show versions. */
		async pushRecipe(recipe, conflictGroups) {
			await this.push('recipe', recipe, conflictGroups);
			const version = newVersion(recipe, new Date().toISOString());
			await this.push('recipeVersion', version, ['row']);
		},
		async push(entityKind, aggregate, conflictGroups, operation = 'upsert') {
			const occurredAt = new Date().toISOString();
			const { receipts } = await request('push', {
				baseCursor: cursor,
				mutations: [
					{
						schemaVersion: 1,
						mutationId: uuidv7(),
						originDeviceId: deviceId,
						entityKind,
						entityId: aggregate.id,
						conflictGroups,
						operation,
						occurredAt,
						aggregate: {
							...aggregate,
							updatedAt: occurredAt,
							...(operation === 'delete' ? { deletedAt: occurredAt } : {})
						}
					}
				]
			});
			assert(
				receipts[0]?.status === 'accepted',
				`A device could not ${operation} a ${entityKind} (${receipts[0]?.errorCode}).`
			);
		},
		async pull() {
			for (let more = true; more;) {
				const page = await request('pull', { after: cursor, limit: 100 });
				for (const change of page.changes) shown.set(change.entityId, change);
				cursor = page.throughSequence;
				more = page.hasMore;
			}
		},
		/** The record as this device shows it, or undefined once it is deleted. */
		show(id) {
			const change = shown.get(id);
			return change?.operation === 'delete' ? undefined : change?.aggregate;
		},
		wasTold: (id) => shown.has(id),
		/** Whether this device received a version of the recipe with this title. */
		hasVersion: (recipeId, title) =>
			[...shown.values()].some(
				({ aggregate }) => aggregate?.recipeId === recipeId && aggregate.recipe?.title === title
			)
	};
};

/**
 * Two devices of one person: a recipe goes each way, two edits at once keep what each changed, two
 * edits of the same thing end the same on both, and a deletion arrives.
 */
const provePersonalSync = async ({ slotJson, phoneSession, laptopSession, recipe }) => {
	const audience = { kind: 'user', id: recipe.ownerUserId };
	const phone = createDevice(slotJson, phoneSession, audience);
	const laptop = createDevice(slotJson, laptopSession, audience);
	const both = () => Promise.all([phone.pull(), laptop.pull()]);
	const checks = {};

	await phone.pushRecipe(recipe, RECIPE_GROUPS);
	await laptop.pull();
	assert(laptop.show(recipe.id)?.title === recipe.title, 'A recipe did not reach the laptop.');
	await laptop.pushRecipe({ ...laptop.show(recipe.id), title: 'From the laptop' }, ['header']);
	await phone.pull();
	assert(phone.show(recipe.id)?.title === 'From the laptop', 'An edit did not reach the phone.');
	checks.recipeSyncedBothWaysBetweenDevices = true;

	const seen = phone.show(recipe.id);
	const now = new Date().toISOString();
	await phone.pushRecipe({ ...seen, ingredients: [ingredient('leek', 0, now)] }, ['ingredients']);
	await laptop.pushRecipe({ ...seen, title: 'Renamed meanwhile' }, ['header']);
	await both();
	for (const device of [phone, laptop]) {
		const merged = device.show(recipe.id);
		assert(
			merged?.title === 'Renamed meanwhile' && merged.ingredients[0]?.originalText === 'leek',
			'Two edits of different parts did not both survive.'
		);
	}
	checks.editsOfDifferentPartsBothKept = true;

	const contested = phone.show(recipe.id);
	await laptop.pushRecipe({ ...contested, title: 'Laptop title' }, ['header']);
	await phone.pushRecipe({ ...contested, title: 'Phone title' }, ['header']);
	await both();
	assert(
		phone.show(recipe.id)?.title === 'Phone title' &&
			laptop.show(recipe.id)?.title === 'Phone title',
		'Two edits of the same part did not end the same on both devices.'
	);
	checks.conflictEndedTheSameOnBothDevices = true;

	const discarded = { ...newRecipe({ ...recipe, now }), title: 'Deleted again', imageUrl: null };
	await phone.pushRecipe(discarded, RECIPE_GROUPS);
	await laptop.pull();
	assert(laptop.show(discarded.id), 'The second recipe did not reach the laptop.');
	await laptop.push('recipe', laptop.show(discarded.id), ['deletion'], 'delete');
	await phone.pull();
	assert(
		phone.wasTold(discarded.id) && !phone.show(discarded.id),
		'A deletion did not reach the phone.'
	);
	checks.deletionReachedTheOtherDevice = true;
	return checks;
};

/** Two members of one household: a planned meal, its recipe and picture, a conflict, a deletion. */
const proveHouseholdSync = async ({
	slotJson,
	slotFetch,
	phoneSession,
	memberSession,
	householdId,
	recipe,
	pictureId,
	date,
	laterDate
}) => {
	const audience = { kind: 'household', id: householdId };
	const planner = createDevice(slotJson, phoneSession, audience);
	const member = createDevice(slotJson, memberSession, audience);
	const both = () => Promise.all([planner.pull(), member.pull()]);
	const memberReadsPicture = () =>
		slotFetch(memberSession.slotId, memberSession.session, `pictures/${pictureId}`);
	const checks = {};

	assert(
		(await memberReadsPicture()).status === 404,
		'A member saw a picture before the household showed it.'
	);
	const meal = newFollowingMeal({ recipe, householdId, date, now: new Date().toISOString() });
	await planner.push('meal', meal, MEAL_GROUPS);
	await member.pull();
	assert(member.show(meal.id)?.date === date, 'A planned meal did not reach the other member.');
	assert(
		member.hasVersion(recipe.id, 'Phone title'),
		'The other member did not receive the recipe of a planned meal.'
	);
	const picture = await memberReadsPicture();
	assert(
		picture.ok && PICTURE.equals(Buffer.from(await picture.arrayBuffer())),
		'The picture of a shared recipe did not reach the other member.'
	);
	checks.memberSeesPlannedMealAndPicture = true;

	await member.push('meal', { ...member.show(meal.id), date: laterDate }, ['schedule']);
	await planner.pull();
	assert(planner.show(meal.id)?.date === laterDate, 'A member’s change did not come back.');
	checks.mealSyncedBothWaysBetweenMembers = true;

	const contested = planner.show(meal.id);
	await member.push('meal', { ...contested, plannedYield: 3 }, ['schedule']);
	await planner.push('meal', { ...contested, plannedYield: 5 }, ['schedule']);
	await both();
	assert(
		planner.show(meal.id)?.plannedYield === 5 && member.show(meal.id)?.plannedYield === 5,
		'Two members’ changes did not end the same for both.'
	);
	checks.conflictEndedTheSameForBothMembers = true;

	await member.push('meal', member.show(meal.id), ['deletion'], 'delete');
	await planner.pull();
	assert(
		planner.wasTold(meal.id) && !planner.show(meal.id),
		'A member’s deletion did not reach the other member.'
	);
	checks.deletionReachedTheOtherMember = true;
	return checks;
};

/**
 * Proves sync between two devices of one person and between two members of a household. The recipe
 * has an uploaded picture, which only its owner sees until the household plans the recipe.
 */
export const proveSync = async (input) => {
	const { slotFetch, phoneSession, userId } = input;
	const pictureId = await newPictureId(userId, new Uint8Array(PICTURE).buffer);
	await input.onPicture(pictureId);
	const upload = await slotFetch(
		phoneSession.slotId,
		phoneSession.session,
		`pictures/${pictureId}`,
		{ method: 'PUT', headers: { 'content-type': 'image/webp' }, rawBody: PICTURE }
	);
	assert(upload.status === 204, `A picture could not be uploaded (${upload.status}).`);
	const recipe = newRecipe({
		ownerUserId: userId,
		title: 'From the phone',
		imageUrl: pictureAddress(pictureId),
		now: new Date().toISOString()
	});
	const personal = await provePersonalSync({ ...input, recipe });
	const household = await proveHouseholdSync({ ...input, recipe, pictureId });
	return { checks: { pictureUploaded: true, ...personal, ...household } };
};
