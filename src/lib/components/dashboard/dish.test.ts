import { expect, it } from 'vitest';
import { dishFor } from './dish';

it('draws the dish a title names before the ingredients it mentions', () => {
	expect(dishFor('Tomato soup with grilled cheese toast')).toBe('soup');
	expect(dishFor('Miso noodles with egg')).toBe('noodles');
	expect(dishFor('Ginger chicken rice bowls')).toBe('bowl');
});

it('gives an unknown title the same drawing every time', () => {
	expect(dishFor("Grandma's thing")).toBe(dishFor("Grandma's thing"));
});
