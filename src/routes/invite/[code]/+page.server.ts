import { error, fail, type RequestEvent } from '@sveltejs/kit';

import * as m from '$lib/paraglide/messages';
import { getLocale } from '$lib/paraglide/runtime';
import { atLeast } from '$lib/server/referrals/at-least.js';
import { requestInvitation } from '$lib/server/referrals/invitations.js';
import { findInviteLink, hasPlace } from '$lib/server/referrals/links.js';

import { inviteServices, orUnavailable } from '../environment.server.js';
import type { Actions, PageServerLoad } from './$types';

/** The longest address that email allows. */
const MAX_EMAIL_LENGTH = 254;

const openLink = async (event: RequestEvent<{ code: string }>) => {
	const services = await inviteServices(event);
	const link = await findInviteLink(services.database, event.params.code, services.now);
	if (!link) error(404, m.invite_link_ended());
	return { services, link };
};

export const load: PageServerLoad = async (event) => {
	const { services, link } = await openLink(event);
	const [inviterName, open] = await Promise.all([
		// The page still works without the name.
		services.identity.publicName(link.inviterUserId).catch(() => null),
		hasPlace(services.database, link)
	]);
	return {
		inviterName,
		open,
		household: link.householdInviteId !== null,
		signInHref: link.householdInviteId === null ? '/auth/login' : `/household?join=${link.code}`
	};
};

export const actions: Actions = {
	default: async (event) => {
		const { services, link } = await openLink(event);
		const typed = (await event.request.formData()).get('email');
		const email = typeof typed === 'string' ? typed.trim() : '';
		if (email.length > MAX_EMAIL_LENGTH || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
			return fail(400, { email, problem: m.invite_check_address() });
		}
		const answer = await orUnavailable(
			atLeast(requestInvitation(services, { link, email, locale: getLocale() }))
		);
		if (answer === 'full') return fail(409, { email, full: true });
		if (answer === 'refused') return fail(400, { email, problem: m.invite_check_address() });
		return { email, asked: true, days: link.invitationDays };
	}
};
