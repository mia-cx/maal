<script lang="ts">
	let {
		kind
	}: {
		kind:
			| 'pizza'
			| 'greens'
			| 'toast'
			| 'noodles'
			| 'pot'
			| 'burger'
			| 'pancakes'
			| 'sushi'
			| 'taco'
			| 'dumplings'
			| 'cake';
	} = $props();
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
	{:else if kind === 'burger'}
		<path d="M19 54q-1 22 17 22 25 3 48 0 15-1 16-21Z" fill="#efb15c" />
		<path d="M22 48c-13 1-13 16 3 16q45 3 72-1c14-2 12-17-1-18Z" fill="#965237" />
		<path d="M17 43q18 5 41 2l16 14q15-9 28-14L82 39Z" fill="#ffce53" />
		<path
			d="M21 36q-18 10-6 14 6 3 14-4 9 10 18 2 6 7 15 0 11 8 20-2 9 7 15 2 16 6 6-12Z"
			fill="#83b861"
		/>
		<path d="M21 33q-4 11 6 10l67-2q8-1 4-11Z" fill="#e87954" />
		<path d="M17 31Q25 6 59 7q37-2 44 24 3 6-8 6-45 3-74 0-7-1-4-6Z" fill="#f3b859" />
		<path d="m33 26 3-2m10-6 4-1m6 11 3-2m10-10 3 2m10 8 3 1" stroke="#fff4c4" />
	{:else if kind === 'pancakes'}
		<ellipse cx="60" cy="61" rx="54" ry="15" />
		<path d="M17 62q35 16 86-1" fill="none" stroke="#5486aa" />
		{#each [0, -11, -22] as y (y)}
			<g transform="translate(0 {y})">
				<path d="M21 49c-2-15 76-16 78-2l-1 10c-3 15-78 14-78 0Z" fill="#f6c577" />
				<ellipse cx="60" cy="48" rx="39" ry="12" fill="#de8f4c" />
			</g>
		{/each}
		<path
			d="M33 25Q59 13 83 23q10 6-3 11l-1 13q-4 7-8 1V36L53 38l-1 16q-5 8-9 0V35q-22-5-10-10Z"
			fill="#c87336"
		/>
		<path d="M47 22l16-7 11 5v6l-16 6-11-4Z" fill="#ffe676" />
		<path d="m48 23 10 4 15-6" fill="none" stroke-width="2" />
		<path d="M30 9q-5 4-1 9m60-13q5 4 1 9" fill="none" />
	{:else if kind === 'sushi'}
		<path d="M47 48 94 6M51 51l57-32" stroke-width="3.6" fill="none" />
		<path d="M10 55Q13 38 60 39q48 0 50 16-3 20-49 21Q14 75 10 55Z" />
		<path d="M18 57q12 11 42 11t41-12" fill="none" stroke="#5486aa" />
		{#each [[45, 28], [80, 31], [55, 47]] as [x, y] (x)}
			<g transform="translate({x} {y})">
				<path d="M-17 1v13c0 12 33 12 34 0V0Z" fill="#385650" />
				<ellipse cy="0" rx="17" ry="10" />
				<ellipse rx="8" ry="5" fill="#f2885d" stroke-width="2.2" />
				<path d="m-11 13 1 4" stroke="#8eb79c" stroke-width="2" />
			</g>
		{/each}
	{:else if kind === 'taco'}
		<path d="M12 61C14 31 30 9 57 11q32 2 44 46l-76 9Z" fill="#f4b352" />
		<path
			d="M12 61Q1 50 13 44 9 32 23 33q-3-15 12-12 6-15 17-3 6-11 18 1 17-7 15 10 16-1 13 14 15 5 6 17Z"
			fill="#91bd63"
		/>
		<path d="M15 61q-3-17 12-17 2-17 18-12 6-13 18-4 16-5 21 9l-3 27Z" fill="#955537" />
		<path d="m20 39 5-9 10 6-5 8Zm22-13 6-8 8 8-7 8Z" fill="#e87954" />
		<path d="M12 59q9 1 14 8C32 19 92 3 108 60q3 10-7 11l-68 5Q15 77 12 59Z" fill="#ffdb76" />
		<path d="m43 57 4-4m7 12 2-1m12-23 5-1m15 6 3 2m1 12 1 1m-21-5 2-1" stroke="#d3864f" />
	{:else if kind === 'dumplings'}
		<path d="M10 50q11-17 52-14 40-2 48 16-4 23-51 23Q13 74 10 50Z" />
		<path d="M18 54q11 14 44 14t40-14" stroke="#5486aa" fill="none" />
		{#each [[56, 22], [38, 40], [79, 40]] as [x, y] (x)}
			<g transform="translate({x} {y})">
				<path d="M-21 7Q-12 4-9-5q3-6 8-2 6-6 10 1l8 9q10 9-5 13-27 5-33-4Z" fill="#ffdf96" />
				<path d="M-11 0q1 7 6 8m3-14 2 12m6-10Q5 3 9 6" fill="none" stroke-width="2.2" />
			</g>
		{/each}
		<path d="M31 22q-5-6 2-12m46 12q-5-6 1-11" fill="none" />
	{:else if kind === 'cake'}
		<path d="M14 39 80 20q17 8 21 19l-1 30-85 6Z" fill="#f6c577" />
		<path d="m15 56 86-6-1 8-85 6Z" fill="#e87954" />
		<path
			d="M14 37 78 15q18 4 23 20l-1 9q-7 7-12-1-6 8-13 2-8 7-15 0-9 7-16 1-9 6-13 1-10 6-17 0Z"
		/>
		<path d="M14 38q44 1 86-4" fill="none" stroke-width="2" />
		<path d="M56 14q9-8 16 0c14-3 11 16-4 17-12 0-18-11-12-17Z" fill="#e87954" />
		<path d="M69 13Q69 3 83 5" fill="none" />
		<path d="M62 17q-3 1-2 4" stroke="white" fill="none" />
	{:else}
		<path d="M36 29C25 20 44 19 37 9M58 25C47 13 66 12 59 3m19 25c-8-8 8-12 3-19" fill="none" />
		<path d="M24 50C7 44 6 61 24 61m72-11c18-8 20 10 1 11" fill="none" stroke-width="5" />
		<path d="M21 43q37-9 77-1l-4 22Q92 77 60 77T25 66Z" fill="#ffce72" />
		<path d="M20 46C9 42 29 31 56 31q31-2 45 11 4 6-11 6-31 4-70-2Z" />
		<path d="M51 31c-10-12 25-12 16 0Z" fill="#27231f" />
		<path d="M32 56l2 8q1 3 6 4m6 1 4 1" stroke="white" stroke-width="4" fill="none" />
	{/if}
</svg>
