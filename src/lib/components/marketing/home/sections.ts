import { section } from './section.js';

const still = { still: true };

export const demoBoard = section(() => import('./demo-board.svelte'));
export const checkInScene = section(() => import('./check-in-scene.svelte'));
export const servingsScene = section(() => import('./servings-scene.svelte'));
/** Nothing to press here either, but its plates centre their letters once the font is there. */
export const zoomOut = section(() => import('./zoom-out.svelte'));
export const crookedWeek = section(() => import('./crooked-week.svelte'), still);
export const timerScene = section(() => import('./timer-scene.svelte'), still);
export const agentScene = section(() => import('./agent-scene.svelte'), still);
export const closingScene = section(() => import('./closing-scene.svelte'), still);

/** Call it before the homepage shows. Where the server's HTML is there already, nothing has to wait. */
export const loadSections = async (): Promise<void> => {
	if (!import.meta.env.SSR && document.querySelector('.home')) return;
	const sections = [
		demoBoard,
		checkInScene,
		servingsScene,
		crookedWeek,
		timerScene,
		zoomOut,
		agentScene,
		closingScene
	];
	await Promise.all(sections.map(({ load }) => load()));
};
