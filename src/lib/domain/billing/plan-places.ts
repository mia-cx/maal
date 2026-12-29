/** The places in the app that need a plan. Once it runs, someone goes back to the one they came from. */
const addresses = {
	sync: 'household#sync',
	invites: 'household#invites',
	mcp: 'plan?settings=mcp',
	/** A recipe in the editor. The menu opens it again, with what was typed (`unfinished.ts`). */
	recipe: 'menu',
	/** The search for a meal to add, which the meal plan opens again the same way. */
	meal: 'plan'
} as const;

export type PlanPlace = keyof typeof addresses;

/** The place with this name. Any other text is Cloud sync, so a link can't send someone elsewhere. */
export const planPlace = (name: string | null | undefined): PlanPlace =>
	name && Object.hasOwn(addresses, name) ? (name as PlanPlace) : 'sync';

/** Without the slash in front, which `resolve` adds. */
export const planPlaceAddress = (place: PlanPlace) => addresses[place];
