<script lang="ts">
	import MealPlate from '$lib/components/dashboard/meal-plate.svelte';
	import * as m from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';
	import { demoWeek, sampleDish, type DishName } from './sample-week';

	const [monday, tuesday, , thursday] = demoWeek as [Date, Date, Date, Date];
	const added: [day: Date, dish: DishName][] = [
		[monday, 'noodles'],
		[tuesday, 'tacos'],
		[thursday, 'salmon']
	];
	const weekday = new Intl.DateTimeFormat(getLocale(), { weekday: 'short' });
</script>

<section class="agent">
	<div class="copy">
		<h2>{m.landing_agent_title()}</h2>
		<p>{m.landing_agent_body()}</p>
	</div>
	<div class="chat">
		<p class="ask">{m.landing_agent_ask()}</p>
		<div class="served">
			{#each added as [day, dish] (dish)}
				{@const { title, image, cookTimeMinutes } = sampleDish(dish)}
				<div class="served-meal">
					<MealPlate {title} {image} cookMinutes={cookTimeMinutes} class="w-full" />
					<strong>{weekday.format(day)}</strong>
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
