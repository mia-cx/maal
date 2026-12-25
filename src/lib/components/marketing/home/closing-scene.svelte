<script lang="ts">
	import { resolve } from '$app/paths';
	import photo from '$lib/assets/demo-photos/pasta.webp';
	import wordmark from '$lib/assets/Maal.svg';
	import * as m from '$lib/paraglide/messages';
</script>

<!--
	The M in the wordmark is a bowl, so dinner drops into it. The bowl is a circle at (331.3, 14.9) with a
	radius of 189.3. The plate shares its centre and is 12 smaller. Both are in one drawing, because
	separate elements snap to whole pixels on their own and drift apart.
-->
<section class="closing">
	<a class="button on-salmon" href={resolve('/plan')} data-sveltekit-reload>{m.landing_open()}</a>
	<svg class="mark" viewBox="0 0 1795 551" aria-hidden="true">
		<mask id="wordmark" style="mask-type: alpha">
			<image href={wordmark} width="1795" height="551" />
		</mask>
		<clipPath id="dinner"><circle r="161" /></clipPath>
		<rect width="1795" height="551" fill="#fff" mask="url(#wordmark)" />
		<g transform="translate(331.3 14.9)">
			<g class="plate">
				<circle class="china" r="177.3" />
				<!-- A little larger than the circle and moved right, because the pasta leans left in the photo. -->
				<image href={photo} x="-163" y="-168" width="336" height="336" clip-path="url(#dinner)" />
			</g>
		</g>
	</svg>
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
		display: block;
		width: min(100% - 2.5rem, 84rem, 125svh);
		margin-top: auto;
		margin-bottom: -0.3vw;
		overflow: visible;
	}
	.china {
		fill: var(--plate);
	}
	@media (prefers-reduced-motion: no-preference) {
		@supports (animation-timeline: view()) {
			.closing {
				view-timeline: --closing block;
			}
			.plate {
				animation: drop-in linear both;
				animation-timeline: --closing;
				animation-range: entry 15% entry 100%;
			}
		}
	}
	/* In the drawing's own units, around the centre of the bowl. */
	@keyframes drop-in {
		from {
			transform: translate(530px, -920px) rotate(220deg);
			animation-timing-function: ease-in;
		}
		78% {
			transform: none;
			animation-timing-function: ease-out;
		}
		88% {
			transform: translateY(-32px) rotate(-9deg);
			animation-timing-function: ease-in;
		}
		to {
			transform: none;
		}
	}
</style>
