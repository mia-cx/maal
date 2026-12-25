/**
 * Shows an element that just appeared, such as what went wrong after pressing a button. It only
 * scrolls when the element is not in view yet, as with large text on a phone.
 */
export const intoView = (element: HTMLElement): void => {
	element.style.scrollMargin = '1rem';
	element.scrollIntoView({ block: 'nearest' });
};
