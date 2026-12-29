import Dexie from 'dexie';
import { expect, test } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { openMaalDatabase } from '$lib/client/local/database.js';
import { householdId, seedKitchen } from '../fixtures/kitchen-plan.js';
import InSidebar from '../fixtures/in-sidebar.svelte';
import '../../src/routes/layout.css';

test('a long household name takes no more room than the words that wait for it', async () => {
	await page.viewport(1280, 860);
	const database = await openMaalDatabase(`team-switcher-${crypto.randomUUID()}`);
	try {
		await render(InSidebar, { database });
		const waiting = page.getByRole('button', { name: 'No household' });
		await expect.element(waiting).toBeVisible();
		const reserved = waiting.element().getBoundingClientRect().height;

		const name = 'The van der Westerveldhuizen family on the Prinsengracht';
		await seedKitchen(database);
		await database.households.update(householdId, { name });
		const named = page.getByRole('button', { name });
		await expect.element(named).toBeVisible();
		expect(named.element().getBoundingClientRect().height).toBe(reserved);
	} finally {
		database.close();
		await Dexie.delete(database.name);
	}
});
