import { createRawSnippet, hydrate, mount, unmount, type Component } from 'svelte';
import { render } from 'svelte/server';

import { nextTask } from '$lib/next-task.js';

/** The sections start one after the other, each in its own task, so the page answers in between. */
let started: Promise<unknown> = Promise.resolve();

let sectionCount = 0;

/** Resolves once every section on the page answers to clicks. */
export const sectionsStarted = (): Promise<unknown> => started;

/**
 * A part of the homepage below the first screen. The server's HTML shows it from the first paint, and
 * its code loads and starts after the rest of the page. A `still` section has nothing to press and
 * never changes, so the server's HTML is all of it and its code stays on the server.
 *
 * Without the server's HTML, such as after a link from another page, it needs its code to show
 * anything. Then wait for `load` before you `show` it, or the page grows while someone looks at it.
 */
export const section = <Props extends Record<string, unknown>>(
	get: () => Promise<{ default: Component<Props> }>,
	{ still = false }: { still?: boolean } = {}
) => {
	// The server draws each section by itself, and would number the IDs in each from 1.
	const idPrefix = `section-${(sectionCount += 1)}`;
	let Content: Component<Props> | undefined;
	const load = async (): Promise<void> => {
		Content ??= (await get()).default;
	};

	const show = createRawSnippet<[Props]>((props) => ({
		render: () => {
			const html =
				import.meta.env.SSR && Content ? render(Content, { props: props(), idPrefix }).body : '';
			return `<div style="display:contents">${html}</div>`;
		},
		setup: (target) => {
			const hasHtml = target.hasChildNodes();
			if (hasHtml && still) return;
			let content: Record<string, unknown> | undefined;
			let gone = false;
			const start = () => {
				if (gone || !Content) return;
				content = (hasHtml ? hydrate : mount)(Content, { target, props: props() });
			};
			if (Content && !hasHtml) start();
			else {
				const starting = started.then(load).then(nextTask).then(start);
				// One section that can't load doesn't stop the next. Its own error is still reported.
				started = starting.catch(() => {});
			}
			return () => {
				gone = true;
				if (content) void unmount(content);
			};
		}
	}));

	return { load, show };
};
