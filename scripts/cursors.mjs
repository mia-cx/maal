// Run node scripts/cursors.mjs to redraw the homepage pointer and its in-between frames.
import { mkdirSync, writeFileSync } from 'node:fs';

// Trace the back of the hand clockwise from the left cuff. The arrow's wings fold
// into the thumb and knuckles. The tip becomes the index finger.
// Draw circular corners on the resting pointer. Only the tween needs a
// quadratic segment for each knuckle.
const arrow =
	'M9.17 21.27L7.37 17.67A.85 .85 0 0 0 5.97 17.48L4.44 19.2A1.45 1.45 0 0 1 1.91 18.19L2.36 2.99A1.15 1.15 0 0 1 4.18 2.09L16.6 10.84A1.45 1.45 0 0 1 15.9 13.47L13.6 13.67A.85 .85 0 0 0 12.91 14.9L14.72 18.5Z';
const cuff =
	'M9.5 22L19.5 22L19.5 24.65A1.35 1.35 0 0 1 18.15 26L10.85 26A1.35 1.35 0 0 1 9.5 24.65Z';
// The two middle fingers unfold from single points on the straight edge.
// Keep the intermediate anchors out of the finished arrow.
const fold = (x, y) => {
	const p = `${x} ${y}`;
	return `L${p}Q${p} ${p}Q${p} ${p}L${p}`;
};
const poses = {
	arrow: [
		'M9.17 21.27L8.5 19.93Q7.9 18.7 7.37 17.67Q6.8 16.6 5.97 17.48L4.44 19.2Q1.8 22 1.91 18.19',
		'L2.36 2.99Q2.4 2.2 3 2Q3.6 1.7 4.18 2.09L6.6 3.8',
		fold(10.3, 6.4),
		fold(14, 9),
		'L16.6 10.84Q20 13.1 15.9 13.47Q14.7 13.6 13.6 13.67L13.6 13.67',
		'Q12.3 13.8 12.91 14.9L14.72 18.5Z',
		'M9.17 21.27L14.72 18.5L15.9 20.87A1.35 1.35 0 0 1 15.3 22.68L12.16 24.25A1.35 1.35 0 0 1 10.35 23.64Z'
	],
	point: [
		'M9.5 22L9.5 20Q7 20 3 15Q1 12 4 11L4 11Q5 10.8 7 13',
		'L7 4Q7 2 9 2Q11 2 11 4L11 12',
		'L11 10Q11 8 13 8Q15 8 15 10L15 12',
		'L15 11Q15 9 17 9Q19 9 19 11L19 13',
		'L19 12Q19 10 21 10Q23 10 23 12L23 15',
		'Q23 18 19.5 20L19.5 22Z',
		cuff
	],
	grab: [
		'M9.5 22L9.5 20Q6 20 2.5 14Q1 11 4 10L4 10Q5 10 7.5 13',
		'L6.2 6Q6 4 8 3.8Q10 3.6 10.2 5.6L11 10',
		'L11 3.6Q11 1.6 13 1.6Q15 1.6 15 3.6L15 10',
		'L15.6 5Q15.8 3 17.8 3.2Q19.8 3.4 19.6 5.4L19 11',
		'L20 8Q20.6 6 22.6 6.6Q24.6 7.2 24 9.2L23 15',
		'Q23 18 19.5 20L19.5 22Z',
		cuff
	],
	grip: [
		'M9.5 22L9.5 20Q3 18 4.5 13Q5 11 7 11L7 11Q7 14 7 15',
		'L7 10Q7 8 9 8Q11 8 11 10L11 12',
		'L11 9Q11 7 13 7Q15 7 15 9L15 12',
		'L15 10Q15 8 17 8Q19 8 19 10L19 13',
		'L19 11Q19 9 21 9Q23 9 23 11L23 15',
		'Q23 18 19.5 20L19.5 22Z',
		cuff
	]
};

function draw(name, paths) {
	const d = name === 'arrow' ? arrow : paths.slice(0, -1).join('');
	const body = `<path fill="white" stroke-linejoin="round" d="${d}"/><path fill="#fe7156" d="${paths.at(-1)}"/>`;
	for (const scale of [1, 2]) {
		const size = 28 * scale;
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 28 28" stroke="#26221f" stroke-width="2">${body}</svg>`;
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
