<script lang="ts">
	import photo from '$lib/assets/demo-photos/shakshuka.webp';

	const minutes = Array.from({ length: 60 }, (_, index) => index);
</script>

<!-- The clock face counts back from dinner, then turns into the ring every plate wears. -->
<section class="timer">
	<div class="stage">
		<h2>When do I start cooking?</h2>
		<ol>
			<li>Dinner is at 18:30.</li>
			<li>Shakshuka cooks for 25 minutes.</li>
			<li>So you start at 18:05. Maal counts back for you.</li>
			<li>Every plate wears its cooking time around the rim. A full ring is an hour.</li>
		</ol>
		<svg class="dial" viewBox="-134 -122 268 252" aria-hidden="true">
			<g class="marks">
				{#each minutes as minute (minute)}
					<line
						y1="-112"
						y2={minute % 5 ? -108 : -103}
						class:major={minute % 5 === 0}
						transform="rotate({minute * 6})"
					/>
				{/each}
				<text y="126">18:30</text>
				<text x="70" y="-111">18:05</text>
			</g>
			<circle class="track" r="92" />
			<g class="turning">
				<circle
					class="arc"
					r="92"
					pathLength="60"
					stroke-dasharray="25 60"
					transform="rotate(90) scale(1 -1)"
				/>
			</g>
			<circle class="shade" cy="4" r="78" />
			<circle class="china" r="78" />
			<image href={photo} x="-72" y="-72" width="144" height="144" class="photo" />
		</svg>
	</div>
</section>

<style>
	.stage {
		display: grid;
		width: min(100% - 2.5rem, 84rem);
		min-height: 100svh;
		align-content: center;
		align-items: center;
		gap: 1.5rem clamp(2rem, 6vw, 6rem);
		margin-inline: auto;
		padding-block: 6rem;
	}
	ol {
		display: grid;
		gap: 1rem;
		font-family: var(--font-display);
		font-size: clamp(1.25rem, 2.1vw, 1.9rem);
		font-weight: 500;
		line-height: 1.3;
	}
	.dial {
		width: min(100%, 86svh);
		justify-self: center;
		overflow: visible;
	}
	.marks line {
		stroke: var(--place-setting);
		stroke-width: 1;
		stroke-linecap: round;
	}
	.marks .major {
		stroke: var(--foreground);
		stroke-width: 1.6;
	}
	.marks text {
		fill: var(--foreground);
		font: 700 9px var(--font-display);
		text-anchor: middle;
		dominant-baseline: middle;
	}
	.track,
	.arc {
		fill: none;
		stroke-width: 9;
	}
	.track {
		stroke: var(--plate-track);
	}
	.arc {
		stroke: var(--brand-salmon);
		stroke-linecap: round;
	}
	.shade {
		fill: var(--plate-shade);
	}
	.china {
		fill: var(--plate);
		stroke: var(--plate-edge);
	}
	.photo {
		clip-path: circle(50%);
	}
	@media (min-width: 52rem) {
		.stage {
			grid-template-columns: 1fr minmax(0, 1.1fr);
			grid-template-rows: auto auto;
		}
		h2 {
			align-self: end;
		}
		ol {
			align-self: start;
		}
		.dial {
			grid-row: 1 / 3;
			grid-column: 2;
		}
	}
	@media (prefers-reduced-motion: no-preference) {
		@supports (animation-timeline: view()) {
			.timer {
				view-timeline: --timer block;
				height: 380svh;
			}
			.stage {
				position: sticky;
				top: 0;
				height: 100svh;
				padding-block: 5rem 2rem;
			}
			ol {
				display: grid;
			}
			/* One step at a time, all in the same spot, so nothing moves around them. */
			li {
				grid-area: 1 / 1;
				animation: step linear both;
				animation-timeline: --timer;
			}
			li:nth-child(1) {
				animation-name: first-step;
				animation-range: contain 0% contain 24%;
			}
			li:nth-child(2) {
				animation-range: contain 22% contain 50%;
			}
			li:nth-child(3) {
				animation-range: contain 48% contain 74%;
			}
			li:nth-child(4) {
				animation-name: last-step;
				animation-range: contain 72% contain 84%;
			}
			.arc {
				animation: count-back linear both;
				animation-timeline: --timer;
				animation-range: contain 20% contain 54%;
			}
			.turning {
				animation: turn-up linear both;
				animation-timeline: --timer;
				animation-range: contain 74% contain 92%;
			}
			.marks {
				animation: fade linear both;
				animation-timeline: --timer;
				animation-range: contain 74% contain 86%;
			}
		}
	}
	@keyframes first-step {
		80% {
			opacity: 1;
			transform: none;
		}
		to {
			opacity: 0;
			transform: translateY(-1.5rem);
		}
	}
	@keyframes step {
		from {
			opacity: 0;
			transform: translateY(1.5rem);
		}
		18%,
		84% {
			opacity: 1;
			transform: none;
		}
		to {
			opacity: 0;
			transform: translateY(-1.5rem);
		}
	}
	@keyframes last-step {
		from {
			opacity: 0;
			transform: translateY(1.5rem);
		}
	}
	/* The arc starts at half past and winds back to five past. */
	@keyframes count-back {
		from {
			stroke-dasharray: 0.01 60;
		}
	}
	@keyframes turn-up {
		to {
			transform: rotate(-30deg);
		}
	}
	@keyframes fade {
		to {
			opacity: 0;
		}
	}
</style>
