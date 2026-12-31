import { error, redirect } from '@sveltejs/kit';

import { createAuthSlotId } from '$lib/auth-slots';
import * as m from '$lib/paraglide/messages';
import { authSlotAdapterFor, startAuthFlow } from '$lib/server/auth-slots/index.js';
import { arriveByInvitation } from '$lib/server/referrals/invitations.js';

import { inviteServices, orUnavailable } from '../environment.server.js';
import type { PageServerLoad } from './$types';

/**
 * Where the link in every WorkOS invitation email leads, also from the waitlist and the dashboard. It
 * is the "User invitation URL" of the WorkOS application. Opening it uses nothing up, because mail
 * programs open links too.
 */
export const load: PageServerLoad = async (event) => {
	const services = await inviteServices(event);
	const token = event.url.searchParams.get('invitation_token') ?? '';
	const arrival = await orUnavailable(arriveByInvitation(services, token));
	if (arrival.kind === 'ended') error(404, m.invite_link_ended());
	if (arrival.kind === 'signIn') redirect(303, '/auth/login');
	const location = await startAuthFlow(
		event,
		{ adapter: authSlotAdapterFor(event.platform?.env), secret: services.secret },
		{
			authSlotId: createAuthSlotId(),
			purpose: 'add-profile',
			expectedUserId: null,
			returnTo: arrival.returnTo,
			...(arrival.referralId === null ? {} : { referralId: arrival.referralId })
		},
		{ invitationToken: token }
	);
	redirect(303, location, { external: true });
};
