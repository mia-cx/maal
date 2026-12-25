import { readFile } from 'node:fs/promises';

import { describe, expect, test } from 'vitest';

describe('local release automation', () => {
	test('pull requests run every check of `pnpm validate`, and the last job waits for them all', async () => {
		const [workflow, packageSource] = await Promise.all([
			readFile('.github/workflows/ci.yml', 'utf8'),
			readFile('package.json', 'utf8')
		]);
		const { scripts } = JSON.parse(packageSource) as { scripts: { validate: string } };
		const run = [...workflow.matchAll(/^ +- run: (pnpm \S+)/gm)].map(([, command]) => command);
		expect(run).toEqual(
			expect.arrayContaining([
				...scripts.validate.split(' && '),
				'pnpm test:d1-schema',
				'pnpm test:release'
			])
		);

		const jobs = [...workflow.slice(workflow.indexOf('\njobs:')).matchAll(/^ {2}(\w+):$/gm)].map(
			([, job]) => job
		);
		const awaited = workflow.match(/^ {4}needs: \[(.+)\]$/m)?.[1]?.split(', ') ?? [];
		expect([...awaited, 'validate'].toSorted()).toEqual(jobs.toSorted());
	});

	test('keeps the cookie security override in pnpm workspace configuration and lockfile', async () => {
		const [workspace, lockfile, packageSource] = await Promise.all([
			readFile('pnpm-workspace.yaml', 'utf8'),
			readFile('pnpm-lock.yaml', 'utf8'),
			readFile('package.json', 'utf8')
		]);
		const packageJson = JSON.parse(packageSource) as { pnpm?: unknown };

		expect(workspace).toMatch(/(?:^|\n)overrides:\n {2}'cookie@<0\.7\.0': 0\.7\.2(?:\n|$)/);
		expect(lockfile).toMatch(/(?:^|\n)overrides:\n {2}cookie@<0\.7\.0: 0\.7\.2(?:\n|$)/);
		expect(packageJson.pnpm).toBeUndefined();
	});
});
