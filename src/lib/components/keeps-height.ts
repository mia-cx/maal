/**
 * Never lets an element get shorter while it is on screen, so what stands below it stays where it is
 * when its content is replaced by something smaller. A new width starts over.
 */
export const keepsHeight = (element: HTMLElement): (() => void) => {
	let width = 0;
	const observer = new ResizeObserver(() => {
		if (element.offsetWidth !== width) {
			width = element.offsetWidth;
			element.style.minHeight = '';
		}
		element.style.minHeight = `${element.getBoundingClientRect().height}px`;
	});
	observer.observe(element);
	return () => observer.disconnect();
};
