<script lang="ts">
	import { resolve } from '$app/paths';
	import WordmarkLogo from '$lib/components/wordmark-logo.svelte';
	import photo from '$lib/assets/demo-photos/pasta.webp';
</script>

<!-- The M in the wordmark is a bowl, so dinner drops into it. -->
<section class="closing">
	<h2>What's for dinner?</h2>
	<a class="button on-salmon" href={resolve('/plan')} data-sveltekit-reload>Open the planner</a>
	<div class="mark" aria-hidden="true">
		<WordmarkLogo class="word" />
		<svg class="dinner" viewBox="-50 -50 100 100">
			<circle class="china" r="50" />
			<image href={photo} x="-45.5" y="-45.5" width="91" height="91" class="photo" />
		</svg>
	</div>
</section>

<style>
	.closing {
		display: flex;
		min-height: 100svh;
		flex-direction: column;
		align-items: center;
		overflow: clip;
		background: var(--brand-salmon);
		padding-top: clamp(6rem, 15svh, 9rem);
		color: #fff;
		text-align: center;
	}
	.button {
		display: inline-flex;
		min-height: 3.5rem;
		align-items: center;
		/* The plate sticks out above the letters, so it needs room below the button. */
		margin-block: 2rem max(14svh, 9rem);
		border-radius: 999px;
		background: #fff;
		padding-inline: 2rem;
		color: var(--brand-salmon);
		font-size: 1.125rem;
		font-weight: 700;
	}
	.mark {
		position: relative;
		width: min(100% - 2.5rem, 84rem, 125svh);
		margin-top: auto;
		margin-bottom: -0.3vw;
	}
	.mark :global(.word) {
		display: block;
		width: 100%;
	}
	/*
	 * In Maal.svg, 1795 by 551, the bowl of the M is a circle at (331.3, 14.9) with a radius of 189.3.
	 * The plate shares its centre and is 12 smaller, so the gap is the same all the way round.
	 */
	.dinner {
		position: absolute;
		top: calc((14.9 - 177.3) / 551 * 100%);
		left: calc((331.3 - 177.3) / 1795 * 100%);
		width: calc(354.6 / 1795 * 100%);
		overflow: visible;
	}
	.china {
		fill: var(--plate);
	}
	.photo {
		clip-path: circle(50%);
	}
	@media (prefers-reduced-motion: no-preference) {
		@supports (animation-timeline: view()) {
			.closing {
				view-timeline: --closing block;
			}
			.dinner {
				animation: drop-in linear both;
				animation-timeline: --closing;
				animation-range: entry 15% entry 100%;
			}
		}
	}
	@keyframes drop-in {
		from {
			transform: translate(150%, -260%) rotate(220deg);
			animation-timing-function: ease-in;
		}
		78% {
			transform: none;
			animation-timing-function: ease-out;
		}
		88% {
			transform: translateY(-9%) rotate(-9deg);
			animation-timing-function: ease-in;
		}
		to {
			transform: none;
		}
	}
</style>
