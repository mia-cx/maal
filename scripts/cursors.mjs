// Run node scripts/cursors.mjs to redraw the homepage pointer and its in-between frames.
import { mkdirSync, writeFileSync } from 'node:fs';

// Trace the back of the hand clockwise from the left cuff. The arrow's wings fold
// into the thumb and knuckles. The tip becomes the index finger.
const poses = {
	arrow: [
		'M9 21Q8 19 7.1 17.1Q6.7 16.3 6 16.9L3.4 19.3Q2 20.5 2.1 18.7',
		'L2.9 2.9Q2.95 2 3 2Q3.4 2 4.1 2.5L6 3.8',
		'L7 4.4Q8 5.1 9 5.8Q10 6.5 11 7.2L12 7.9',
		'L13 8.6Q14 9.3 15 10Q16 10.7 17 11.3L17.3 11.5',
		'L17.3 11.5Q18.5 12.3 17 12.6Q15 13 13.3 13.3L13.3 13.3',
		'Q12.3 13.5 12.8 14.5L14.6 18.2Z',
		'M9 21L14.6 18.2L16.35 21.7Q16.8 22.6 15.9 23.05L12.1 24.95Q11.2 25.4 10.75 24.5Z'
	],
	point: [
		'M9 22Q7 20 3 15Q1 12 4 11L4 11Q5 10.8 7 13',
		'L7 4Q7 2 9 2Q11 2 11 4L11 12',
		'L11 10Q11 8 13 8Q15 8 15 10L15 12',
		'L15 11Q15 9 17 9Q19 9 19 11L19 13',
		'L19 12Q19 10 21 10Q23 10 23 12L23 15',
		'Q23 19 20 22L20 22Z',
		'M9 22L20 22L20 25Q20 26 19 26L10 26Q9 26 9 25Z'
	],
	grab: [
		'M9 22Q6 20 2.5 14Q1 11 4 10L4 10Q5 10 7.5 13',
		'L6.2 6Q6 4 8 3.8Q10 3.6 10.2 5.6L11 10',
		'L11 3.6Q11 1.6 13 1.6Q15 1.6 15 3.6L15 10',
		'L15.6 5Q15.8 3 17.8 3.2Q19.8 3.4 19.6 5.4L19 11',
		'L20 8Q20.6 6 22.6 6.6Q24.6 7.2 24 9.2L23 15',
		'Q23 19 20 22L20 22Z',
		'M9 22L20 22L20 25Q20 26 19 26L10 26Q9 26 9 25Z'
	],
	grip: [
		'M9 22Q3 18 4.5 13Q5 11 7 11L7 11Q7 14 7 15',
		'L7 10Q7 8 9 8Q11 8 11 10L11 12',
		'L11 9Q11 7 13 7Q15 7 15 9L15 12',
		'L15 10Q15 8 17 8Q19 8 19 10L19 13',
		'L19 11Q19 9 21 9Q23 9 23 11L23 15',
		'Q23 19 20 22L20 22Z',
		'M9 22L20 22L20 25Q20 26 19 26L10 26Q9 26 9 25Z'
	]
};

function draw(name, paths) {
	const d = paths.slice(0, -1).join('');
	const body = `<path fill="white" d="${d}"/><path fill="#fe7156" d="${paths.at(-1)}"/>`;
	for (const scale of [1, 2]) {
		const size = 28 * scale;
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 28 28" stroke="#26221f" stroke-width="2" stroke-linejoin="round">${body}</svg>`;
		writeFileSync(`static/cursors/${name}${scale === 2 ? '@2x' : ''}.svg`, svg);
	}
}

mkdirSync('static/cursors', { recursive: true });
for (const [name, pose] of Object.entries(poses)) draw(name, pose);
for (const [from, to] of [
	['arrow', 'point'],
	['arrow', 'grab'],
	['grab', 'grip']
]) {
	for (const [i, t] of [0.3, 0.7, 1.055].entries()) {
		const paths = poses[from].map((path, index) => {
			const numbers = /[\d.]+/g;
			const end = poses[to][index].match(numbers).map(Number);
			let j = 0;
			return path.replace(numbers, (x) =>
				String(Math.round((Number(x) * (1 - t) + end[j++] * t) * 10) / 10)
			);
		});
		draw(to + (i + 1), paths);
	}
}
