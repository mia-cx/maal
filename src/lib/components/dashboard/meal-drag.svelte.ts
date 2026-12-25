import { dropTargetFromPointer } from './schedule-dnd';
import type { Meal, MealDropTarget } from './schedule-types';

const maxTiltDegrees = 12;
const tiltPerPixel = 0.9;
const tiltRestMs = 90;

/**
 * One meal being carried by the pointer. While a finger holds the meal, a second finger can scroll
 * the area under it. Bind `move`, `stop` and `startSecondaryScroll` to the window.
 */
export class MealDrag {
	meal = $state<Meal | null>(null);
	target = $state<MealDropTarget | null>(null);
	x = $state(0);
	y = $state(0);
	/** Degrees the plate leans while it moves sideways. */
	tilt = $state(0);
	landedMealId = $state<string | null>(null);

	#meals: () => readonly Meal[];
	#ondrop: (meal: Meal, target: MealDropTarget) => void;
	#pointerId: number | null = null;
	#tiltTimeout: ReturnType<typeof setTimeout> | undefined;
	#scrollPointerId: number | null = null;
	#scrollElement: HTMLElement | null = null;
	#scrollX = 0;
	#scrollY = 0;

	constructor(meals: () => readonly Meal[], ondrop: (meal: Meal, target: MealDropTarget) => void) {
		this.#meals = meals;
		this.#ondrop = ondrop;
	}

	start = (meal: Meal, event: PointerEvent) => {
		if (this.meal) return;
		this.meal = meal;
		this.landedMealId = null;
		this.#pointerId = event.pointerId;
		this.x = event.clientX;
		this.y = event.clientY;
		this.target = dropTargetFromPointer(event, meal, this.#meals());
	};

	move = (event: PointerEvent) => {
		if (this.#scrollUnderFinger(event)) return;
		if (!this.meal || this.#pointerId !== event.pointerId) return;
		const lean = (event.clientX - this.x) * tiltPerPixel;
		this.tilt = Math.max(-maxTiltDegrees, Math.min(maxTiltDegrees, lean));
		clearTimeout(this.#tiltTimeout);
		this.#tiltTimeout = setTimeout(() => (this.tilt = 0), tiltRestMs);
		this.x = event.clientX;
		this.y = event.clientY;
		this.target = dropTargetFromPointer(event, this.meal, this.#meals());
	};

	stop = (event: PointerEvent) => {
		if (this.#scrollPointerId === event.pointerId) {
			this.#endSecondaryScroll();
			return;
		}
		if (!this.meal || this.#pointerId !== event.pointerId) return;
		const { meal, target } = this;
		this.meal = null;
		this.target = null;
		this.tilt = 0;
		this.#pointerId = null;
		this.#endSecondaryScroll();
		if (!target) return;
		this.landedMealId = meal.id;
		this.#ondrop(meal, target);
	};

	startSecondaryScroll = (event: PointerEvent) => {
		if (!this.meal || event.pointerType !== 'touch' || event.pointerId === this.#pointerId) return;
		if (this.#scrollPointerId !== null || !(event.target instanceof Element)) return;
		const element = event.target.closest<HTMLElement>('[data-drag-secondary-scroll]');
		if (!element) return;
		this.#scrollPointerId = event.pointerId;
		this.#scrollElement = element;
		this.#scrollX = event.clientX;
		this.#scrollY = event.clientY;
	};

	#scrollUnderFinger = (event: PointerEvent): boolean => {
		if (this.#scrollPointerId !== event.pointerId || !this.#scrollElement) return false;
		this.#scrollElement.scrollLeft -= event.clientX - this.#scrollX;
		this.#scrollElement.scrollTop -= event.clientY - this.#scrollY;
		this.#scrollX = event.clientX;
		this.#scrollY = event.clientY;
		event.preventDefault();
		return true;
	};

	#endSecondaryScroll = () => {
		this.#scrollPointerId = null;
		this.#scrollElement = null;
	};
}
