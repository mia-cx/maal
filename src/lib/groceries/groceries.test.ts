import { describe, expect, test } from 'vitest';

import { keepPlaces, noPlaces } from './places.js';
import { currentRange } from './range.js';

describe('the days of the list', () => {
	/** A Tuesday. */
	const today = '2026-12-29';
	const cases: readonly [name: string, chosen: unknown, expected: [string, string]][] = [
		['start at today until the week ends', undefined, [today, '2027-01-03']],
		['stay as chosen', { start: '2027-01-04', end: '2027-01-10' }, ['2027-01-04', '2027-01-10']],
		[
			'begin today once the first day has passed',
			{ start: '2026-12-27', end: '2027-01-01' },
			[today, '2027-01-01']
		],
		['go on for one day at a time', { start: '2026-12-28', end: '2026-12-28' }, [today, today]],
		[
			'go on for ten days at a time',
			{ start: '2026-12-10', end: '2026-12-19' },
			[today, '2027-01-07']
		],
		[
			'start over when what is stored makes no sense',
			{ start: 'soon', end: 4 },
			[today, '2027-01-03']
		]
	];
	test.each(cases)('%s', (_name, chosen, [start, end]) => {
		expect(currentRange(chosen, today, 1)).toEqual({ start, end });
	});
	test('end on Saturday where the week starts on Sunday', () => {
		expect(currentRange(null, today, 0).end).toBe('2027-01-02');
		expect(currentRange(null, '2027-01-03', 1).end).toBe('2027-01-03');
	});
});

test('rows keep their place while someone looks at the list', () => {
	const opened = keepPlaces(noPlaces, [
		{ key: 'apples', status: 'list' },
		{ key: 'bread', status: 'question' },
		{ key: 'rice', status: 'home' }
	]);
	expect(opened).toEqual({ list: ['apples', 'bread'], bought: [], home: ['rice'], removed: [] });

	// Ticked, answered, put on the list, and added by a housemate.
	const later = keepPlaces(opened, [
		{ key: 'apples', status: 'bought' },
		{ key: 'aubergine', status: 'list' },
		{ key: 'bread', status: 'home' },
		{ key: 'rice', status: 'list' }
	]);
	expect(later).toEqual({
		list: ['apples', 'bread', 'aubergine', 'rice'],
		bought: [],
		home: ['rice'],
		removed: []
	});
});
