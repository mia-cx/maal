import { afterEach, expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

import ReferralSection from '$lib/components/settings/referral-section.svelte';
import InvitePage from '../../src/routes/invite/[code]/+page.svelte';
import '../../src/routes/layout.css';

afterEach(() => vi.unstubAllGlobals());

const slot = { authSlotId: 'a'.repeat(32) };
const link = (code: string) => `${location.origin}/invite/${code}`;

test('the settings show the link and who joined, and nothing moves when they arrive', async () => {
	const answer = Promise.withResolvers<Response>();
	vi.stubGlobal('fetch', () => answer.promise);
	const screen = await render(ReferralSection, { slot });
	const copy = screen.getByRole('button', { name: /Copy/ });
	await expect.element(copy).toBeDisabled();
	const height = screen.container.getBoundingClientRect().height;

	answer.resolve(
		Response.json({ code: 'ABCDEFGH2345', joined: ['Bram de Vries', null], waiting: 1 })
	);

	await expect
		.element(screen.getByLabelText('Your invite link').first())
		.toHaveValue(link('ABCDEFGH2345'));
	await expect.element(copy).toBeEnabled();
	const people = screen.getByRole('list', { name: 'People you invited' });
	expect(
		people
			.getByRole('listitem')
			.elements()
			.map((item) => item.textContent?.trim())
	).toEqual(['BD Bram de Vries', 'Joined', 'Waiting']);
	await expect.element(screen.getByText('2 places left')).toBeVisible();
	expect(screen.container.getBoundingClientRect().height).toBe(height);
});

test('a new link replaces the old one after one question', async () => {
	vi.stubGlobal('fetch', async (_address: string, { method }: RequestInit) =>
		Response.json({
			code: method === 'POST' ? 'NEWNEWNEW222' : 'QLDQLDQLD222',
			joined: [],
			waiting: 0
		})
	);
	const screen = await render(ReferralSection, { slot });
	await screen.getByRole('button', { name: 'Make a new link' }).click();
	const dialog = screen.getByRole('dialog', { name: 'Make a new invite link?' });
	await dialog.getByRole('button', { name: 'Make a new link' }).click();

	await expect.element(dialog).not.toBeInTheDocument();
	await expect
		.element(screen.getByLabelText('Your invite link').first())
		.toHaveValue(link('NEWNEWNEW222'));
});

const personal = { inviterName: 'Anna', open: true, household: false, signInHref: '/auth/login' };
const openPage = (data: Partial<typeof personal>, form: unknown = null) =>
	render(InvitePage, {
		data: { ...personal, ...data },
		form,
		params: { code: 'ABCDEFGH2345' }
	} as never);

test('the invite page asks for an address, and also takes people who have an account', async () => {
	const screen = await openPage({});
	await expect
		.element(screen.getByRole('heading', { name: 'Anna invites you to Maal' }))
		.toBeVisible();
	await expect.element(screen.getByLabelText('Your email address')).toHaveAttribute('required');
	await expect
		.element(screen.getByRole('link', { name: 'Sign in' }))
		.toHaveAttribute('href', '/auth/login');
});

test('the invite page keeps showing where the email went when that took the last place', async () => {
	const screen = await openPage(
		{ open: false },
		{ email: 'bram@example.test', asked: true, days: 1 }
	);
	await expect.element(screen.getByRole('heading', { name: 'Check your email' })).toBeVisible();
	await expect.element(screen.getByText(/bram@example\.test/)).toBeVisible();
	await expect.element(screen.getByText(/It works for 1 day\./)).toBeVisible();
	expect(screen.getByRole('textbox').elements()).toEqual([]);
});

test('a full link says so and asks nothing', async () => {
	const screen = await openPage({ open: false, household: true, signInHref: '/household?join=X' });
	await expect
		.element(screen.getByRole('heading', { name: 'This invite link has no places left' }))
		.toBeVisible();
	expect(screen.getByRole('textbox').elements()).toEqual([]);
	await expect
		.element(screen.getByRole('link', { name: 'Sign in' }))
		.toHaveAttribute('href', '/household?join=X');
});
