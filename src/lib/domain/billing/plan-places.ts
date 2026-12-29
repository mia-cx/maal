/** The places in the app that need a plan. Once it runs, someone goes back to the one they came from. */
const addresses = {
	sync: '/household#sync',
	invites: '/household#invites',
	mcp: '/plan?settings=mcp',
	/** The link field of a new recipe, which the menu opens again. */
	recipe: '/menu',
	/** The search for a meal to add, which the meal plan opens again. */
	meal: '/plan'
} as const;

export type PlanPlace = keyof typeof addresses;

/** The place with this name. Any other text is Cloud sync, so a link can't send someone elsewhere. */
export const planPlace = (name: string | null | undefined): PlanPlace =>
	name && Object.hasOwn(addresses, name) ? (name as PlanPlace) : 'sync';

export const planPlaceAddress = (place: PlanPlace) => addresses[place];
