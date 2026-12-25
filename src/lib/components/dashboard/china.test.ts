import { expect, it } from 'vitest';
import { chinaFor } from './china';

it('gives a title the same china every time', () => {
	expect(chinaFor("Grandma's thing")).toEqual(chinaFor("Grandma's thing"));
});

it('uses the first letter or number as the monogram, in any script', () => {
	expect(chinaFor('“Éclair” night').monogram).toBe('É');
	expect(chinaFor('5 minute eggs').monogram).toBe('5');
	expect(chinaFor('🍕').monogram).toBe('');
});
