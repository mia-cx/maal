/**
 * Fits every dish drawing to the round plate it is shown on. Run it after adding a drawing:
 *
 *   node scripts/fit-dishes.mjs
 *
 * The drawings were made for a square. Here each one gets a canvas of its own: the middle of its
 * smallest enclosing circle lands in the middle of the plate, and every drawing looks equally large.
 * One whose weight sits clearly to one side moves a little back toward it. Only the canvas changes,
 * never the drawing, so running it twice gives the same files.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

import { chromium } from '@playwright/test';

const folder = new URL('../static/dishes/', import.meta.url);
/** The canvas is twice as wide as high, because a meal's page shows it as a wide picture. */
const aspect = 2;
/** How large a drawing looks, as a share of the plate. The rest is rim. */
const share = 0.75;
/** No enclosing circle comes nearer to the edge than this share of the plate. */
const largest = 0.8;
/** How much the painted area counts toward how large a drawing looks. A thin fork adds little of it. */
const areaWeight = 0.35;
/** Makes the area of a well filled circle count as much as the circle itself. */
const areaScale = 1.2;
/** How far off its circle's middle a drawing's weight may sit, as a share of that circle. */
const tolerance = 0.06;
/** How much of the rest is corrected. */
const correction = 0.55;
/** Pixels per unit while measuring. */
const scale = 20;
/** A square around every drawing, in its own units. */
const field = { x: -8, y: -8, size: 48 };

/** Runs in the page: the drawing's smallest enclosing circle and its centre of mass, in pixels. */
const measure = async ([source, size]) => {
	const image = new Image();
	image.src = `data:image/svg+xml,${encodeURIComponent(source)}`;
	await image.decode();
	const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
	const context = canvas.getContext('2d');
	context.drawImage(image, 0, 0, size, size);
	const { data } = context.getImageData(0, 0, size, size);
	const edge = [];
	let mass = 0;
	let massX = 0;
	let massY = 0;
	for (let y = 0; y < size; y += 1) {
		let first = -1;
		let last = -1;
		for (let x = 0; x < size; x += 1) {
			if (data[(y * size + x) * 4 + 3] < 128) continue;
			if (first < 0) first = x;
			last = x;
			mass += 1;
			massX += x;
			massY += y;
		}
		if (first >= 0) edge.push([first, y], [last, y]);
	}
	// Walks toward the farthest point in ever smaller steps, which ends in the smallest circle.
	let [x, y] = [massX / mass, massY / mass];
	const farthest = () =>
		edge.reduce((far, point) =>
			Math.hypot(point[0] - x, point[1] - y) > Math.hypot(far[0] - x, far[1] - y) ? point : far
		);
	for (let step = 1; step <= 20_000; step += 1) {
		const [farX, farY] = farthest();
		x += (farX - x) / (step + 1);
		y += (farY - y) / (step + 1);
	}
	const [farX, farY] = farthest();
	return {
		x,
		y,
		radius: Math.hypot(farX - x, farY - y),
		mass,
		massX: massX / mass,
		massY: massY / mass
	};
};

const round = (value) => Number(value.toFixed(2));
const browser = await chromium.launch();
const page = await browser.newPage();
for (const file of readdirSync(folder).filter((name) => name.endsWith('.svg'))) {
	const url = new URL(file, folder);
	const [, drawing] = /<path fill="#fff" d="M[^"]*z"\/>(.*)<\/svg>\s*$/s.exec(
		readFileSync(url, 'utf8')
	);
	const size = field.size * scale;
	const bare = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" fill="none" viewBox="${field.x} ${field.y} ${field.size} ${field.size}">${drawing}</svg>`;
	const found = await page.evaluate(measure, [bare, size]);
	const radius = found.radius / scale;
	const toMass = [found.massX - found.x, found.massY - found.y].map((value) => value / scale);
	const offset = Math.hypot(...toMass) / radius;
	const nudge = offset > tolerance ? correction * (1 - tolerance / offset) : 0;
	const x = found.x / scale + field.x + toMass[0] * nudge;
	const y = found.y / scale + field.y + toMass[1] * nudge;
	const areaRadius = (areaScale * Math.sqrt(found.mass / Math.PI)) / scale;
	const looks = radius * (1 - areaWeight) + areaRadius * areaWeight;
	const height = round(Math.max((2 * looks) / share, (2 * radius) / largest));
	const width = round(height * aspect);
	const [left, top] = [round(x - width / 2), round(y - height / 2)];
	writeFileSync(
		url,
		`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400" fill="none" viewBox="${left} ${top} ${width} ${height}"><path fill="#fff" d="M${left} ${top}h${width}v${height}h-${width}z"/>${drawing}</svg>\n`
	);
	console.log(
		file.padEnd(16),
		`fills ${Math.round(((2 * radius) / height) * 100)}%`,
		`weight off by ${Math.round(offset * 100)}%`,
		nudge ? `moved ${Math.round(nudge * offset * 100)}% toward it` : ''
	);
}
await browser.close();
