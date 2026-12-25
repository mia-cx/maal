import { SvelteMap } from 'svelte/reactivity';

/** Where a letter's drawn shape has its middle, from where its text starts, in units of its font size. */
export type LetterCentre = { readonly x: number; readonly y: number };

/** Large, so that a whole pixel is a small part of the letter. */
const measuredSize = 1000;
const font = `700 ${measuredSize}px Lexend, sans-serif`;
const centres = new SvelteMap<string, LetterCentre>();
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- plates ask in an effect, which a reactive set would run again
const asked = new Set<string>();

/** Accents rise above the letter they belong to, so only the letter itself is centred. */
const withoutAccents = (letter: string): string =>
	letter.normalize('NFD').replace(/\p{M}+/gu, '') || letter;

/** The middle of a letter, once it was measured. */
export const letterCentre = (letter: string): LetterCentre | undefined => centres.get(letter);

/** Measures a letter's own shape, once for every plate that shows it. */
export const measureLetter = async (letter: string): Promise<void> => {
	if (!letter || asked.has(letter)) return;
	asked.add(letter);
	await document.fonts.load(font, letter);
	const context = document.createElement('canvas').getContext('2d');
	if (!context) return;
	context.font = font;
	const box = context.measureText(withoutAccents(letter));
	centres.set(letter, {
		x: (box.actualBoundingBoxRight - box.actualBoundingBoxLeft) / 2 / measuredSize,
		y: (box.actualBoundingBoxDescent - box.actualBoundingBoxAscent) / 2 / measuredSize
	});
};
