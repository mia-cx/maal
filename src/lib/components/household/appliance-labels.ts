import type { Appliance } from '$lib/domain/household/appliances.js';
import * as m from '$lib/paraglide/messages.js';

export const applianceLabels: Readonly<Record<Appliance, () => string>> = {
	oven: m.appliance_oven,
	stovetop: m.appliance_stovetop,
	microwave: m.appliance_microwave,
	air_fryer: m.appliance_air_fryer,
	slow_cooker: m.appliance_slow_cooker,
	rice_cooker: m.appliance_rice_cooker,
	blender: m.appliance_blender,
	food_processor: m.appliance_food_processor,
	grill: m.appliance_grill
};
