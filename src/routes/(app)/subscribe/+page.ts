import { redirect } from '@sveltejs/kit';

/** A short address for links from outside the app. A plan lives with its household. */
export const load = () => redirect(307, '/household#plan');
