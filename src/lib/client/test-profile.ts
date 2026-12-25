/**
 * Three people who never signed in, for looking at every screen in a local build: Alice manages a
 * filled household, Noor can only read it, and Bob has an empty one. `test-profile.svelte` decides
 * which builds contain this file. Recipes and meals are saved by the app's own commands, so they
 * stay valid when a schema changes.
 */
import { uuidv7 } from 'uuidv7';

import type { MaalDatabase } from '$lib/client/local/database.js';
import { updateHouseholdAppliances } from '$lib/client/local/households.js';
import {
	activeHouseholdKey,
	removeProfileFromDevice,
	switchActiveProfile
} from '$lib/client/local/profiles.js';
import {
	planRecipeAsMeal,
	saveMealCheckIn,
	type MealCommandContext
} from '$lib/client/meals/commands.js';
import {
	createRecipeFromEditor,
	deleteRecipe,
	type RecipeEditorPatch
} from '$lib/client/recipes/commands.js';
import { saveHouseholdDisplayOverrides } from '$lib/client/taxonomy/display-overrides.js';
import { addDays, dateKey, startOfWeek } from '$lib/components/dashboard/schedule-date.js';
import {
	demoRecipes,
	sampleDish,
	type DishName
} from '$lib/components/marketing/home/sample-week.js';
import type { UtcInstant } from '$lib/domain/contracts/primitives.js';
import {
	householdPermissionValues,
	type HouseholdPermission,
	type HouseholdRole
} from '$lib/domain/household/contracts.js';
import type { MealVerdict } from '$lib/domain/meals/schema.js';

const KITCHEN = 'org_test_profile_kitchen';
const EMPTY_HOUSEHOLD = 'org_test_profile_empty';
const LOCALE = 'en-NL';

interface TestPerson {
	readonly profileId: string;
	readonly workosUserId: string;
	readonly displayName: string;
	/** The profile menu shows it below the name, so it says what the person is for. */
	readonly email: string;
	readonly householdId: string;
	readonly roleSlug: HouseholdRole;
	readonly permissions: readonly HouseholdPermission[];
}
const alice: TestPerson = {
	profileId: '01990c69-7f00-7000-8000-0000000000a1',
	workosUserId: 'user_test_profile_alice',
	displayName: 'Alice de Vries',
	email: 'manager@maal.test',
	householdId: KITCHEN,
	roleSlug: 'admin',
	permissions: householdPermissionValues
};
const noor: TestPerson = {
	profileId: '01990c69-7f00-7000-8000-0000000000a2',
	workosUserId: 'user_test_profile_noor',
	displayName: 'Noor de Vries',
	email: 'read-only@maal.test',
	householdId: KITCHEN,
	roleSlug: 'child',
	permissions: ['recipes:read', 'meals:read']
};
const bob: TestPerson = {
	profileId: '01990c69-7f00-7000-8000-0000000000a3',
	workosUserId: 'user_test_profile_bob',
	displayName: 'Bob Jansen',
	email: 'empty@maal.test',
	householdId: EMPTY_HOUSEHOLD,
	roleSlug: 'admin',
	permissions: householdPermissionValues
};
/** Alice comes last: removing her while Noor still has the kitchen would leave her recipes' versions behind. */
const people = [noor, bob, alice];

/** Not the shape of a real slot ID, so the app never asks the server whether these people are signed in. */
const slotId = ({ profileId }: TestPerson): string => `test-profile:${profileId}`;
const instant = (date: Date): UtcInstant => date.toISOString() as UtcInstant;

/** What the homepage's dishes don't show: a very long name, a temperature, a photo that is gone, and archived recipes. */
const extraRecipes: readonly (Partial<RecipeEditorPatch> & {
	title: string;
	archivedDaysAgo?: number;
})[] = [
	{
		title:
			'Slow roasted aubergine with pomegranate, tahini yoghurt, and the good olive oil from the market',
		description: 'Long but lazy. Put it in and forget about it until the kitchen smells of it.',
		imageUrl: 'maal-icon:roast',
		sourceUrl: 'https://example.test/roast',
		sourceSiteName: 'The Unreasonably Long Cookery Journal of Utrecht',
		sourceAuthorName: 'Wilhelmina van der Heijden',
		prepTimeMinutes: 15,
		cookTimeMinutes: 75,
		ingredients: [
			{ id: null, amount: '2', unit: '', item: 'aubergines' },
			{ id: null, amount: '200', unit: 'g', item: 'yoghurt' },
			{ id: null, amount: '3', unit: 'tbsp', item: 'olive oil' }
		],
		instructions: [
			{ id: null, position: 1, text: 'Heat the oven to 200 °C and halve the aubergines.' },
			{ id: null, position: 2, text: 'Roast for an hour, then turn the oven down to 160 °C.' },
			{ id: null, position: 3, text: 'Spoon over the yoghurt and the pomegranate.' }
		]
	},
	{ title: 'Pancakes', imageUrl: '/photo-that-is-gone.webp', cookTimeMinutes: 20 },
	{ title: 'Beetroot risotto', cookTimeMinutes: 40, archivedDaysAgo: 2 },
	{ title: 'Lentil bolognese', imageUrl: 'maal-icon:pasta', archivedDaysAgo: 27 }
];

const editorPatch = ({
	title,
	...known
}: Partial<RecipeEditorPatch> & { title: string }): RecipeEditorPatch => ({
	title,
	description: null,
	imageUrl: null,
	sourceUrl: null,
	sourceSiteName: null,
	sourceAuthorName: null,
	sourcePublisherName: null,
	sourceIsBasedOnUrl: null,
	prepTimeMinutes: null,
	cookTimeMinutes: null,
	yield: 4,
	ingredients: [],
	instructions: [],
	...known
});

const homepageRecipe = (name: DishName): RecipeEditorPatch => {
	const dish = sampleDish(name);
	return editorPatch({
		title: dish.title,
		description: dish.description || null,
		imageUrl: dish.image ?? null,
		prepTimeMinutes: dish.prepTimeMinutes,
		cookTimeMinutes: dish.cookTimeMinutes,
		ingredients: dish.ingredients.map(({ quantity, sourceUnitLabel, sourceFoodLabel }) => ({
			id: null,
			amount: String(quantity ?? ''),
			unit: sourceUnitLabel ?? '',
			item: sourceFoodLabel
		})),
		instructions: (dish.instructions ?? []).map((text, index) => ({
			id: null,
			position: index + 1,
			text
		}))
	});
};

/** Days count from this week's Monday. A day that has passed gets the verdict as its check-in. */
const plan: readonly (readonly [
	day: number,
	dish: DishName,
	time: string | null,
	verdict: MealVerdict
])[] = [
	[-6, 'curry', '18:30', 'neutral'],
	[-4, 'pizza', null, 'repeat'],
	[-3, 'eggs', '18:30', 'avoid'],
	[0, 'pasta', '18:30', 'repeat'],
	[1, 'bowls', '19:00', 'neutral'],
	[1, 'salad', null, 'repeat'],
	[2, 'noodles', '18:30', 'repeat'],
	[3, 'salmon', '18:30', 'neutral'],
	[4, 'tacos', '19:00', 'repeat'],
	[5, 'roast', '18:30', 'repeat'],
	[5, 'pizza', null, 'neutral'],
	[7, 'soup', '18:30', 'repeat'],
	[8, 'curry', '18:30', 'repeat'],
	[10, 'burgers', '19:00', 'repeat'],
	[12, 'pasta', '18:30', 'repeat']
];
const withoutDay: readonly DishName[] = ['soup', 'curry', 'roast', 'burgers'];

const addPeople = (database: MaalDatabase, now: Date): Promise<void> => {
	const joined = instant(addDays(now, -60));
	const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
	const households = [
		{ householdId: KITCHEN, name: 'Canal kitchen', createdByUserId: alice.workosUserId },
		{ householdId: EMPTY_HOUSEHOLD, name: 'Empty kitchen', createdByUserId: bob.workosUserId }
	];
	return database.transaction(
		'rw',
		[
			database.profiles,
			database.authSlots,
			database.households,
			database.memberships,
			database.householdInvites,
			database.uiState
		],
		async () => {
			await database.households.bulkAdd(
				households.map((household) => ({
					...household,
					schemaVersion: 1,
					revision: 1,
					createdAt: joined,
					updatedAt: joined,
					deletedAt: null,
					conflictClocks: {},
					locale: LOCALE,
					timezone,
					weekStartsOn: 1,
					defaultPlannedYield: 4,
					preferredDinnerTime: '18:30',
					stalenessThresholdMinutes: 180,
					deletionState: 'active',
					localOnly: false
				}))
			);
			await database.householdInvites.add({
				id: uuidv7(),
				householdId: KITCHEN,
				createdByUserId: alice.workosUserId,
				roleSlug: 'member',
				maxUses: null,
				usesCount: 0,
				expiresAt: instant(addDays(now, 7)),
				revokedAt: null,
				createdAt: instant(now)
			});
			for (const person of people) {
				const { profileId, workosUserId, displayName, email, householdId } = person;
				await database.profiles.add({
					profileId,
					workosUserId,
					displayName,
					email,
					profilePictureUrl: null,
					locale: LOCALE,
					timezone,
					pinSalt: null,
					pinVerifier: null,
					lockPolicy: 'none',
					lastUsedAt: joined,
					authState: 'authenticated'
				});
				await database.authSlots.add({
					authSlotId: slotId(person),
					profileId,
					workosUserId,
					sessionState: 'authenticated',
					lastRefreshedAt: joined,
					lastVerifiedAt: joined,
					nextRetryAt: null,
					retryCount: 0
				});
				await database.memberships.add({
					membershipId: `membership_${workosUserId}`,
					householdId,
					workosUserId,
					roleSlug: person.roleSlug,
					permissions: person.permissions,
					status: 'active',
					directoryManaged: false,
					workosCreatedAt: joined,
					lastVerifiedAt: joined,
					updatedAt: joined,
					detachedAt: null,
					denialCode: null,
					source: 'workos'
				});
				await database.uiState.put({ key: activeHouseholdKey(profileId), value: householdId });
			}
		}
	);
};

const fillKitchen = async (database: MaalDatabase, now: Date): Promise<void> => {
	const originDeviceId = (await database.meta.get('deviceId'))?.value;
	if (typeof originDeviceId !== 'string') throw new TypeError('This device has no ID yet.');
	const saved = instant(addDays(now, -30));
	const context: MealCommandContext = {
		authSlotId: slotId(alice),
		householdId: KITCHEN,
		reporterUserId: alice.workosUserId,
		originDeviceId,
		occurredAt: saved
	};
	const cook = { ...context, ownerUserId: alice.workosUserId };

	await updateHouseholdAppliances(database, {
		profileId: alice.profileId,
		householdId: KITCHEN,
		appliances: (['oven', 'stovetop', 'blender'] as const).map((appliance) => ({
			id: uuidv7(),
			appliance,
			available: true,
			notes: appliance === 'oven' ? 'Runs a little hot.' : null
		}))
	});
	await saveHouseholdDisplayOverrides(
		{ database, authSlotId: context.authSlotId, originDeviceId },
		{ workosUserId: alice.workosUserId, householdId: KITCHEN, locale: LOCALE },
		{
			preferredMassUnit: 'g',
			preferredVolumeUnit: 'ml',
			preferredTemperatureUnit: '°C',
			unitOverrides: [],
			ingredientOverrides: []
		}
	);

	const recipeIds = new Map<string, string>();
	for (const { id } of demoRecipes()) {
		const recipe = await createRecipeFromEditor(database, cook, homepageRecipe(id as DishName));
		recipeIds.set(id, recipe.id);
	}
	for (const { archivedDaysAgo, ...extra } of extraRecipes) {
		const recipe = await createRecipeFromEditor(database, cook, editorPatch(extra));
		if (archivedDaysAgo === undefined) continue;
		const occurredAt = instant(addDays(now, -archivedDaysAgo));
		await deleteRecipe(database, { ...cook, occurredAt }, recipe.id);
	}

	const today = dateKey(now);
	const yesterday = dateKey(addDays(now, -1));
	const monday = startOfWeek(now);
	for (const [index, [offset, dish, time, verdict]] of plan.entries()) {
		const day = addDays(monday, offset);
		const date = dateKey(day);
		const meal = await planRecipeAsMeal(database, context, recipeIds.get(dish)!, {
			date,
			time,
			sortOrder: index,
			plannedCookUserId: (index % 2 ? noor : alice).workosUserId,
			plannedYield: 4
		});
		// Yesterday's meals still wait for their check-in.
		if (date >= today || date === yesterday) continue;
		await saveMealCheckIn(database, { ...context, occurredAt: instant(addDays(day, 1)) }, meal.id, {
			status: verdict === 'avoid' ? 'skipped' : 'cooked',
			verdict,
			cookTimeMinutes: verdict === 'repeat' ? 25 : null,
			reason: verdict === 'repeat' ? 'Doubled the garlic.' : null
		});
	}
	for (const [sortOrder, dish] of withoutDay.entries()) {
		await planRecipeAsMeal(database, context, recipeIds.get(dish)!, { sortOrder, plannedYield: 4 });
	}
};

/** Whether the test people are on this device. */
export const hasTestProfiles = async (database: MaalDatabase): Promise<boolean> =>
	(await database.profiles.get(alice.profileId)) !== undefined;

/** Opens Alice. When the test people are not here yet, it first adds them, planned around today. */
export const openTestProfile = async (database: MaalDatabase, now = new Date()): Promise<void> => {
	if (await hasTestProfiles(database)) {
		await switchActiveProfile(database, alice.profileId);
		return;
	}
	try {
		await addPeople(database, now);
		await fillKitchen(database, now);
		await switchActiveProfile(database, alice.profileId);
	} catch (cause) {
		await removeTestProfiles(database);
		throw cause;
	}
};

/** Removes the test people with everything of theirs. Other profiles keep theirs. */
export const removeTestProfiles = async (database: MaalDatabase): Promise<void> => {
	for (const { profileId } of people) {
		if (await database.profiles.get(profileId)) await removeProfileFromDevice(database, profileId);
		await database.uiState.filter(({ key }) => key.includes(profileId)).delete();
	}
};
