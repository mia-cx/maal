<script lang="ts">
	import MealPlate from '$lib/components/dashboard/meal-plate.svelte';
	import { sampleDish, type DishName } from './sample-week';

	const added: [day: string, dish: DishName][] = [
		['Mon', 'noodles'],
		['Tue', 'tacos'],
		['Thu', 'salmon']
	];
</script>

<section class="agent">
	<div class="copy">
		<h2>Or hand it to your agent</h2>
		<p>
			A household subscription lets you create an MCP key. You choose what your agent can read and
			change.
		</p>
	</div>
	<div class="chat">
		<p class="ask">We're out on Wednesday. Plan three quick dinners from my recipes.</p>
		<div class="served">
			{#each added as [day, dish] (day)}
				{@const { title, image, cookTimeMinutes } = sampleDish(dish)}
				<div class="served-meal">
					<MealPlate {title} {image} cookMinutes={cookTimeMinutes} class="w-full" />
					<strong>{day}</strong>
					{title}
				</div>
			{/each}
		</div>
	</div>
</section>

<style>
	.agent {
		display: grid;
		width: min(100% - 2.5rem, 84rem);
		gap: 3rem clamp(2rem, 7vw, 7rem);
		margin-inline: auto;
		padding-block: clamp(7rem, 18svh, 12rem);
	}
	.copy p {
		max-width: 32rem;
		margin-top: 1.5rem;
	}
	.ask {
		width: fit-content;
		max-width: 26rem;
		margin-left: auto;
		border-radius: 1.75rem 1.75rem 0.4rem;
		background: var(--brand-salmon);
		padding: 1rem 1.4rem;
		color: #fff;
		font-size: 1.125rem;
		font-weight: 600;
		line-height: 1.4;
	}
	.served {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: clamp(0.75rem, 2vw, 1.5rem);
		margin-top: 3rem;
	}
	.served-meal {
		font-family: var(--font-display);
		font-weight: 500;
		line-height: 1.25;
	}
	.served-meal strong {
		display: block;
		margin-top: 0.75rem;
		color: var(--brand-salmon);
	}
	@media (min-width: 60rem) {
		.agent {
			grid-template-columns: 1fr 1fr;
		}
		.copy {
			position: sticky;
			top: 30svh;
			align-self: start;
		}
	}
	@media (prefers-reduced-motion: no-preference) {
		@supports (animation-timeline: view()) {
			.ask,
			.served-meal {
				animation: arrive linear both;
				animation-timeline: view();
				animation-range: entry 20% cover 32%;
			}
			.served-meal {
				animation-name: serve;
			}
			.served-meal:nth-child(2) {
				animation-range: entry 45% cover 38%;
			}
			.served-meal:nth-child(3) {
				animation-range: entry 70% cover 44%;
			}
		}
	}
	@keyframes arrive {
		from {
			opacity: 0;
			transform: translateY(3rem);
		}
	}
	@keyframes serve {
		from {
			opacity: 0;
			transform: translateY(5rem) rotate(-24deg) scale(1.15);
		}
	}
</style>
