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
		<svg class="dinner" viewBox="-50 -50 100 100">
			<circle class="china" r="46" />
			<image href={photo} x="-42" y="-42" width="84" height="84" class="photo" />
		</svg>
		<WordmarkLogo class="word" />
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
		margin-top: 2rem;
		border-radius: 999px;
		background: #fff;
		padding-inline: 2rem;
		color: var(--brand-salmon);
		font-size: 1.125rem;
		font-weight: 700;
	}
	/* The wordmark is 1795 by 551. The bowl of its M is centred at 18.1% and holds a plate 20.6% wide. */
	.mark {
		container-type: inline-size;
		position: relative;
		width: min(100% - 2.5rem, 84rem, 125svh);
		margin-top: auto;
		padding-top: 12svh;
		margin-bottom: -0.3vw;
	}
	.mark :global(.word) {
		display: block;
		width: 100%;
	}
	.dinner {
		position: absolute;
		z-index: 1;
		bottom: calc(61.5cqw * 0.307);
		left: 7.8%;
		width: 20.6%;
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
