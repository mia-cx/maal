/** The rim patterns a plate can wear when its meal has no photo. */
export const chinaPatterns = ['bands', 'dots', 'petals', 'checks', 'rays', 'leaves'] as const;
export type ChinaPattern = (typeof chinaPatterns)[number];
export type China = {
	pattern: ChinaPattern;
	/** Salmon with a white pattern, rather than white with a salmon one. */
	glazed: boolean;
	monogram: string;
};

/** Every title has its own plate: the same title always gets the same china. */
export const chinaFor = (title: string): China => {
	let hash = 0;
	for (const character of title) hash = (hash * 31 + character.codePointAt(0)!) >>> 0;
	const firstCharacter = title.match(/[\p{L}\p{N}]\p{M}*/u)?.[0] ?? '';
	return {
		pattern: chinaPatterns[hash % chinaPatterns.length]!,
		glazed: Math.floor(hash / chinaPatterns.length) % 3 === 0,
		monogram: firstCharacter.toLocaleUpperCase()
	};
};
