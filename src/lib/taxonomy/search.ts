/** How the app finds a food, unit, or other option by its name. The lists people pick from use it, and so do agents. */
import { normalizedAlias } from './aliases.js';

/** A name, or what someone typed, in the form that `fit` compares. */
export const searchable = (text: string): string => normalizedAlias(text.replace(/[_/-]+/g, ' '));

/** How well one name fits what someone typed, or 0 when it does not. */
export const fit = (name: string, typed: string): number => {
	if (name === typed) return 4;
	if (name.startsWith(typed)) return 3;
	if (name.includes(` ${typed}`)) return 2;
	return typed.split(' ').every((word) => name.includes(word)) ? 1 : 0;
};
