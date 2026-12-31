/** A WorkOS that lives in memory and answers over `fetch`, so tests also run the real library. */

interface StandInUser {
	readonly id: string;
	readonly email: string;
	readonly firstName: string | null;
	readonly createdAt: string;
}

interface StandInInvitation {
	readonly id: string;
	readonly token: string;
	readonly email: string;
	readonly inviterUserId: string | null;
	readonly expiresAt: number;
	state: 'pending' | 'accepted' | 'revoked';
	acceptedUserId: string | null;
}

const asUser = (user: StandInUser) => ({
	object: 'user',
	id: user.id,
	email: user.email,
	first_name: user.firstName,
	last_name: null,
	email_verified: true,
	profile_picture_url: null,
	last_sign_in_at: null,
	created_at: user.createdAt,
	updated_at: user.createdAt,
	external_id: null,
	metadata: {}
});

const page = (data: readonly unknown[]) =>
	Response.json({ object: 'list', data, list_metadata: { before: null, after: null } });
const missing = () =>
	Response.json({ code: 'entity_not_found', message: 'Missing' }, { status: 404 });
const refusal = (code: string) => Response.json({ code, message: code }, { status: 400 });

export const createWorkOSStandIn = () => {
	const users: StandInUser[] = [];
	const invitations: StandInInvitation[] = [];
	const memberships: { householdId: string; userId: string; role: string }[] = [];
	const codes = new Map<string, string>();
	const faults = { down: false };

	const addUser = (id: string, email: string, firstName: string | null): StandInUser => {
		const user = { id, email, firstName, createdAt: new Date().toISOString() };
		users.push(user);
		return user;
	};
	const stateOf = (invitation: StandInInvitation) =>
		invitation.state === 'pending' && invitation.expiresAt <= Date.now()
			? 'expired'
			: invitation.state;
	const asInvitation = (invitation: StandInInvitation) => ({
		object: 'invitation',
		id: invitation.id,
		email: invitation.email,
		state: stateOf(invitation),
		accepted_at: null,
		revoked_at: null,
		expires_at: new Date(invitation.expiresAt).toISOString(),
		organization_id: null,
		inviter_user_id: invitation.inviterUserId,
		accepted_user_id: invitation.acceptedUserId,
		role_slug: null,
		token: invitation.token,
		accept_invitation_url: `https://maal.test/invite/accept?invitation_token=${invitation.token}`,
		created_at: new Date().toISOString(),
		updated_at: new Date().toISOString()
	});
	const asMembership = ({ householdId, userId, role }: (typeof memberships)[number]) => ({
		object: 'organization_membership',
		id: `membership_${householdId}_${userId}`,
		organization_id: householdId,
		organization_name: householdId,
		user_id: userId,
		status: 'active',
		role: { slug: role },
		directory_managed: false,
		created_at: '2026-01-01T00:00:00.000Z',
		updated_at: '2026-01-01T00:00:00.000Z'
	});

	const invite = (body: Record<string, unknown>): Response => {
		const email = String(body.email).toLowerCase();
		if (email.endsWith('@no-mail.test')) return refusal('invalid_email');
		if (invitations.some((one) => one.email === email && stateOf(one) === 'pending')) {
			return refusal('email_already_invited');
		}
		if (users.some((user) => user.email === email)) return refusal('user_already_exists');
		if (!(Number(body.expires_in_days) >= 1)) return refusal('expires_in_days_too_short');
		const number = invitations.length + 1;
		const invitation: StandInInvitation = {
			id: `invitation_${number}`,
			token: `token_${number}`,
			email,
			inviterUserId: (body.inviter_user_id as string | undefined) ?? null,
			expiresAt: Date.now() + Number(body.expires_in_days) * 86_400_000,
			state: 'pending',
			acceptedUserId: null
		};
		invitations.push(invitation);
		return Response.json(asInvitation(invitation), { status: 201 });
	};

	const answer = (method: string, url: URL, body: Record<string, unknown>): Response => {
		if (faults.down) return Response.json({ message: 'Down' }, { status: 500 });
		const [scope, kind, id, action] = url.pathname.slice(1).split('/');
		if (scope === 'user_management' && kind === 'invitations') {
			if (method === 'POST' && !id) return invite(body);
			if (!id) {
				const email = url.searchParams.get('email');
				return page(invitations.filter((one) => one.email === email).map(asInvitation));
			}
			const found = invitations.find((one) =>
				id === 'by_token' ? one.token === action : one.id === id
			);
			if (!found) return missing();
			if (action === 'revoke') {
				if (stateOf(found) !== 'pending') return refusal('invite_not_pending');
				found.state = 'revoked';
			}
			return Response.json(asInvitation(found));
		}
		if (scope === 'user_management' && kind === 'users') {
			const user = users.find((one) => one.id === id);
			return user ? Response.json(asUser(user)) : missing();
		}
		if (scope === 'user_management' && kind === 'authenticate') {
			const user = users.find((one) => one.id === codes.get(String(body.code)));
			if (!user) return missing();
			const claims = btoa(JSON.stringify({ sid: `session_${user.id}` }));
			return Response.json({
				user: asUser(user),
				access_token: `header.${claims}.signature`,
				refresh_token: 'refresh'
			});
		}
		if (scope === 'user_management' && kind === 'organization_memberships') {
			if (method === 'POST') {
				const membership = {
					householdId: String(body.organization_id),
					userId: String(body.user_id),
					role: String(body.role_slug)
				};
				memberships.push(membership);
				return Response.json(asMembership(membership), { status: 201 });
			}
			const householdId = url.searchParams.get('organization_id');
			const userId = url.searchParams.get('user_id');
			return page(
				memberships
					.filter((one) => !householdId || one.householdId === householdId)
					.filter((one) => !userId || one.userId === userId)
					.map(asMembership)
			);
		}
		if (scope === 'organizations') {
			return Response.json({ object: 'organization', id: kind, name: kind, domains: [] });
		}
		if (scope === 'authorization') {
			return Response.json({ slug: url.pathname.split('/').at(-1), permissions: [] });
		}
		return missing();
	};

	return {
		users,
		invitations,
		memberships,
		faults,
		addUser,
		/** What the hosted page does when someone signs up with an invitation. Returns the code. */
		signUp(token: string, id: string, email: string, firstName: string | null = id): string {
			const invitation = invitations.find((one) => one.token === token);
			if (!invitation || stateOf(invitation) !== 'pending') throw new Error('Sign-up is closed.');
			addUser(id, email, firstName);
			return this.signIn(id, token);
		},
		/** The same for someone with an account, who may come with an invitation too. */
		signIn(id: string, token?: string): string {
			const invitation = invitations.find((one) => one.token === token);
			if (invitation) Object.assign(invitation, { state: 'accepted', acceptedUserId: id });
			codes.set(`code_${id}`, id);
			return `code_${id}`;
		},
		fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
			const request = new Request(input, init);
			const text = await request.text();
			return answer(
				request.method,
				new URL(request.url),
				text ? (JSON.parse(text) as Record<string, unknown>) : {}
			);
		}
	};
};
