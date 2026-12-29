/**
 * Brings someone to this element when the address names it. The browser does that by itself only for
 * what is on the page at once, and a screen in the app first reads this device. It takes the focus
 * too, so the keyboard and a screen reader go on from here.
 */
export const arriveHere = (element: HTMLElement): void => {
	if (!element.id || window.location.hash !== `#${element.id}`) return;
	element.tabIndex = -1;
	// Nothing to press here, so no frame around it. The next control gets one as usual.
	element.style.outline = 'none';
	element.scrollIntoView({ block: 'center' });
	element.focus({ preventScroll: true });
};
