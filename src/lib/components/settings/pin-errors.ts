import {
	ProfilePinFormatInvalid,
	ProfilePinInvalid,
	ProfilePinRequired
} from '$lib/client/local/profiles.js';
import * as m from '$lib/paraglide/messages.js';

/** Why a PIN could not be set, changed or removed, for the person who tried. */
export const pinChangeErrorMessage = (cause: unknown): string => {
	if (cause instanceof ProfilePinFormatInvalid)
		return 'Use four to eight numbers for the profile PIN.';
	if (cause instanceof ProfilePinRequired) return 'Enter the current PIN.';
	if (cause instanceof ProfilePinInvalid) return 'The current PIN did not match.';
	return m.notice_change_not_saved();
};
