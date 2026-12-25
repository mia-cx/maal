// With Chromium on port 9223 and ffmpeg installed, run node scripts/social.mjs [local homepage URL].
import { execFileSync } from 'node:child_process';
import { chromium } from '@playwright/test';

const browser = await chromium.connectOverCDP('http://127.0.0.1:9223');
const context = browser.contexts()[0];
const opening = context.waitForEvent('page');
const session = await browser.newBrowserCDPSession();
await session.send('Target.createTarget', { url: 'about:blank', background: true });
const page = await opening;
try {
	const tab = await context.newCDPSession(page);
	await tab.send('Emulation.setFocusEmulationEnabled', { enabled: true });
	await page.setViewportSize({ width: 1200, height: 630 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await page.goto(process.argv[2] ?? 'http://localhost:5173');
	await page.waitForSelector('.phrase .line svg');
	await page.addStyleTag({
		content: `
			html:has(.home) { overflow: hidden !important }
			.home header { inset: 68px auto auto 70px; padding: 0; width: auto; box-shadow: none }
			header .wordmark-logo { width: 180px; height: auto }
			.home header nav, .hero a, .hero .choice label, .hero .sparkles { display: none }
			.home .hero { --plate-size: 198px; --seat-width: 225px; --cat-size: 325px; padding: 0 }
			.hero .invitation { position: absolute; top: 155px; left: 67px; padding: 0; text-align: left }
			.hero h1 { font-size: 71px }
			.hero .slot { margin-left: 0 }
			.hero .slot input:checked + .choice { grid-template-columns: max-content }
			.hero .phrase { font-size: 1em }
			.hero .table { margin-top: 390px; height: 240px }
			.hero .table .cat { left: 985px }
			.hero .dish { top: 18%; opacity: clamp(0, 3 - abs(var(--offset)), 1) }
		`
	});
	await page.evaluate(() => document.fonts.ready);
	const args = '-loglevel error -y -i pipe:0 -compression_level 9 -pred none static/social.png';
	execFileSync('ffmpeg', args.split(' '), { input: await page.screenshot() });
} finally {
	await page.close();
	await browser.close();
}
