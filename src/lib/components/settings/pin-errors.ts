import {
	ProfilePinFormatInvalid,
	ProfilePinInvalid,
	ProfilePinRequired
} from '$lib/client/local/profiles.js';
import * as m from '$lib/paraglide/messages.js';

/** Why a PIN could not be set, changed or removed, for the person who tried. */
export const pinChangeErrorMessage = (cause: unknown): string => {
	if (cause instanceof ProfilePinFormatInvalid) return m.profile_pin_format();
	if (cause instanceof ProfilePinRequired) return m.profile_pin_current_needed();
	if (cause instanceof ProfilePinInvalid) return m.profile_pin_current_wrong();
	return m.notice_change_not_saved();
};
