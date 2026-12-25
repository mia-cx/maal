// Run node scripts/cursors.mjs to redraw the homepage pointer and its in-between frames.
import { mkdirSync, writeFileSync } from 'node:fs';

// Trace the back of the hand clockwise from the left cuff. The arrow's wings fold
// into the thumb and knuckles. The tip becomes the index finger.
// Draw circular corners on the resting pointer. Only the tween needs a
// quadratic segment for each knuckle.
const arrow =
	'M9.8 22.6L8.34 19.61A1.45 1.45 0 0 0 5.96 19.3L5.39 19.94A2.1 2.1 0 0 1 1.73 18.47L2.18 3.28A1.48 1.48 0 0 1 4.51 2.11L16.94 10.86A2.1 2.1 0 0 1 15.91 14.67L15.06 14.75A1.45 1.45 0 0 0 13.89 16.84L15.4 19.8Z';
// The two middle fingers unfold from single points on the straight edge.
// Keep the intermediate anchors out of the finished arrow.
const fold = (x, y) => {
	const p = `${x} ${y}`;
	return `L${p}Q${p} ${p}Q${p} ${p}L${p}`;
};
const poses = {
	arrow: [
		'M9.8 22.6Q8.9 20.7 8 18.9Q7 17 5.8 18.8L5 20Q1.5 24.5 1.8 18.7',
		'L2.3 3.6Q2.4 2.3 3 2Q3.6 1.7 4.6 2.4L6.6 3.8',
		fold(10.3, 6.4),
		fold(14, 9),
		'L17 11.1Q21.7 14.4 16.2 14.4Q15.5 14.4 14.8 14.3L14.8 14.3',
		'Q12.6 14.2 13.6 16.2L15.4 19.8Z'
	],
	point: [
		'M9 22Q7 20 3 15Q1 12 4 11L4 11Q5 10.8 7 13',
		'L7 4Q7 2 9 2Q11 2 11 4L11 12',
		'L11 10Q11 8 13 8Q15 8 15 10L15 12',
		'L15 11Q15 9 17 9Q19 9 19 11L19 13',
		'L19 12Q19 10 21 10Q23 10 23 12L23 15',
		'Q23 19 20 22L20 22Z'
	],
	grab: [
		'M9 22Q6 20 2.5 14Q1 11 4 10L4 10Q5 10 7.5 13',
		'L6.2 6Q6 4 8 3.8Q10 3.6 10.2 5.6L11 10',
		'L11 3.6Q11 1.6 13 1.6Q15 1.6 15 3.6L15 10',
		'L15.6 5Q15.8 3 17.8 3.2Q19.8 3.4 19.6 5.4L19 11',
		'L20 8Q20.6 6 22.6 6.6Q24.6 7.2 24 9.2L23 15',
		'Q23 19 20 22L20 22Z'
	],
	grip: [
		'M9 22Q3 18 4.5 13Q5 11 7 11L7 11Q7 14 7 15',
		'L7 10Q7 8 9 8Q11 8 11 10L11 12',
		'L11 9Q11 7 13 7Q15 7 15 9L15 12',
		'L15 10Q15 8 17 8Q19 8 19 10L19 13',
		'L19 11Q19 9 21 9Q23 9 23 11L23 15',
		'Q23 19 20 22L20 22Z'
	]
};

function draw(name, paths, tilt = 0) {
	const d = name === 'arrow' ? arrow : paths.join('');
	const x = (8 + 1.2 * tilt).toFixed(1);
	const y = (21 - 1.1 * tilt).toFixed(1);
	const width = (13 - 5 * tilt).toFixed(1);
	const rotate = tilt ? ` transform="rotate(${Math.round(-265.65 * tilt) / 10} 13.2 22.4)"` : '';
	const body = `<path fill="white" d="${d}"/><rect fill="#fe7156" x="${x}" y="${y}" width="${width}" height="5" rx="2.4"${rotate}/>`;
	for (const scale of [1, 2]) {
		const size = 28 * scale;
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 28 28" stroke="#26221f" stroke-width="2" stroke-linejoin="round">${body}</svg>`;
		writeFileSync(`static/cursors/${name}${scale === 2 ? '@2x' : ''}.svg`, svg);
	}
}

mkdirSync('static/cursors', { recursive: true });
for (const [name, pose] of Object.entries(poses)) draw(name, pose, name === 'arrow' ? 1 : 0);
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
		draw(to + (i + 1), paths, from === 'arrow' ? 1 - t : 0);
	}
}
