/** What one rem is for someone who left the browser's text size alone. */
export const usualTextSize = 16;

/** How much larger someone made the text in their browser: 2 at 200%. For sizes kept in pixels. */
export const textScale = (): number =>
	parseFloat(getComputedStyle(document.documentElement).fontSize) / usualTextSize || 1;
