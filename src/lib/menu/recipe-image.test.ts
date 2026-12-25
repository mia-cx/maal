import { existsSync } from 'node:fs';
import { expect, it } from 'vitest';
import { drawings, recipeImageSrc } from './recipe-image';

it('leaves links alone and turns every library drawing into a file that exists', () => {
	expect(recipeImageSrc('https://example.test/soup.jpg')).toBe('https://example.test/soup.jpg');
	for (const { image } of drawings) {
		expect(existsSync(`static${recipeImageSrc(image)}`), image).toBe(true);
	}
});

it('has no picture for a drawing this version does not know', () => {
	expect(recipeImageSrc('maal-icon:toString')).toBeUndefined();
	expect(recipeImageSrc('maal-icon:from-a-newer-version')).toBeUndefined();
	expect(recipeImageSrc(null)).toBeUndefined();
});
