<script lang="ts">
	let { kind }: { kind: string } = $props();
</script>

<svg
	viewBox="0 0 120 88"
	aria-hidden="true"
	fill="#fffdf5"
	stroke="#26231f"
	stroke-linecap="round"
	stroke-linejoin="round"
	stroke-width="2.7"
>
	<ellipse cx="61" cy="76" rx="46" ry="4" fill="#292017" opacity=".12" stroke="none" />
	{#if kind === 'pizza'}
		<path fill="#ffdb76" d="M15 66 66 9Q93 16 107 52L19 73Q10 75 15 66Z" />
		<path
			fill="#efb15c"
			d="M62 15C53 13 61 2 70 5Q100 16 111 50C114 61 101 62 99 53Q85 22 62 15Z"
		/>
		<path d="M27 67 41 64V74Q45 80 48 73L49 62 56 60" fill="#ffdb76" />
		<path d="m67 9 6 3M85 19l10 11m8 13 2 5" stroke="#fff4c4" />
		<g fill="#e4774a"
			><circle cx="66" cy="30" r="10" /><circle cx="82" cy="49" r="8" /><circle
				cx="41"
				cy="55"
				r="7"
			/></g
		>
		<path fill="#82ae66" d="M52 48q8-11 16-3-8 10-16 3ZM84 29q12 2 9 12-11 0-9-12Z" />
	{:else if kind === 'greens'}
		<path
			d="M35 55C23 56 5 48 15 36Q5 16 27 21 29 9 43 18 46 2 57 13 70 2 75 18 91 8 90 23 115 18 105 38 116 44 97 55Z"
			fill="#99c468"
		/>
		<path d="M23 41Q34 25 52 43 50 16 67 25 80 17 81 39 85 29 100 37L74 57Z" fill="#5b9559" />
		<circle cx="40" cy="33" r="9" fill="#f3ae5c" /><circle cx="88" cy="40" r="9" fill="#e87954" />
		<path d="M51 48q13-20 22-10l-6 13" fill="#f6dd90" />
		<path d="M11 45q53 9 98 0-9 32-49 32-39 1-49-32Z" />
		<path d="M18 53q40 8 83-1M26 61l7 1m5 1q14 3 27 2" stroke="#45779a" />
	{:else if kind === 'toast'}
		<path
			fill="#d3864f"
			d="M23 37C-2 17 50 1 80 16c16 9 44 16 23 32L72 76q-8 5-18 0L17 60q-6-4 6-23Z"
		/>
		<path
			fill="#f6c577"
			d="M23 30C4 10 50 3 77 13c14 6 44 16 23 29L70 68q-7 5-16 1L16 53q-5-3 7-23Z"
		/>
		<path d="M33 35C25 26 40 14 53 19 70 12 92 25 85 34 96 53 68 46 63 55 54 63 20 52 33 35Z" />
		<ellipse fill="#ffbb36" cx="60" cy="34" rx="15" ry="11" transform="rotate(-12 60 34)" />
		<path d="M52 33q1-4 6-4" stroke="white" /><path
			d="M39 54l2 1m35-28 1 2M91 39l-2 1M71 51l2 2M35 29l2-1"
		/>
	{:else if kind === 'noodles'}
		<path d="M49 32 102 5m-51 26L114 15" stroke-width="4" />
		<path d="M46 33q18-17 37-3l11 22H32Z" fill="#ffda74" />
		<path
			d="M49 46q-4-10-1-16m8 16q-5-12-2-18m10 18q-6-12-4-20m11 17q-5-9-5-17m14 19q-6-12-6-16"
			fill="none"
			stroke-width="2"
		/>
		<path d="M14 48q-7-10 28-12v9Q100 32 106 48q-5 27-46 29-39-1-46-29Z" />
		<path d="M20 50Q28 40 40 46 48 40 55 48 63 41 71 48 91 37 100 49Q57 64 20 50Z" fill="#f2bc62" />
		<path d="M32 46q1-12-11-17-2 14 11 17-2-12 10-17 2 14-10 17Z" fill="#80b55e" />
		<path d="M25 59q28 12 69 0" fill="none" stroke="#5486aa" />
	{:else}
		<path d="M36 29C25 20 44 19 37 9M58 25C47 13 66 12 59 3m19 25c-8-8 8-12 3-19" fill="none" />
		<path d="M24 50C7 44 6 61 24 61m72-11c18-8 20 10 1 11" fill="none" stroke-width="5" />
		<path d="M21 43q37-9 77-1l-4 22Q92 77 60 77T25 66Z" fill="#ffce72" />
		<path d="M20 46C9 42 29 31 56 31q31-2 45 11 4 6-11 6-31 4-70-2Z" />
		<path d="M51 31c-10-12 25-12 16 0Z" fill="#27231f" />
		<path d="M32 56l2 8q1 3 6 4m6 1 4 1" stroke="white" stroke-width="4" fill="none" />
	{/if}
</svg>
