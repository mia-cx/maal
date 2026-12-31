<script lang="ts">
	import { parseDate, type DateValue } from '@internationalized/date';
	import { RangeCalendar } from 'bits-ui';
	import CalendarDaysIcon from '@lucide/svelte/icons/calendar-days';

	import type { GroceryRange } from '$lib/client/groceries/queries.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as Calendar from '$lib/components/ui/calendar/index.js';
	import * as Popover from '$lib/components/ui/popover/index.js';
	import { rangeText } from '$lib/groceries/wording.js';
	import * as m from '$lib/paraglide/messages.js';
	import { getLocale } from '$lib/paraglide/runtime.js';

	/** The first and last day the list is for. Any days from today on. */
	let {
		range,
		today,
		weekStartsOn,
		onchange,
		class: className
	}: {
		range: GroceryRange;
		today: string;
		/** 0 is Sunday. */
		weekStartsOn: number;
		onchange: (range: GroceryRange) => void;
		class?: string;
	} = $props();

	let open = $state(false);
	/** What the calendar shows: the chosen days, or only the first one until the last is chosen. */
	let picked = $state<{ start: DateValue | undefined; end: DateValue | undefined }>();

	const show = (next: boolean) => {
		if (next) picked = { start: parseDate(range.start), end: parseDate(range.end) };
		open = next;
	};
	const pick = (next: typeof picked) => {
		picked = next;
		if (!next?.start || !next.end) return;
		onchange({ start: next.start.toString(), end: next.end.toString() });
		open = false;
	};
	const text = $derived(rangeText(range, today));
</script>

<Popover.Root bind:open={() => open, show}>
	<Popover.Trigger>
		{#snippet child({ props })}
			<Button
				{...props}
				variant="secondary"
				class={['justify-start', className]}
				aria-label={`${m.grocery_days()}: ${text}`}
			>
				<CalendarDaysIcon />
				{text}
			</Button>
		{/snippet}
	</Popover.Trigger>
	<Popover.Content class="w-auto p-0" align="end">
		<RangeCalendar.Root
			bind:value={() => picked, pick}
			minValue={parseDate(today)}
			weekStartsOn={weekStartsOn as 0 | 1 | 2 | 3 | 4 | 5 | 6}
			fixedWeeks
			disableDaysOutsideMonth={false}
			weekdayFormat="short"
			locale={getLocale()}
			calendarLabel={m.grocery_days()}
			class="p-3 [--cell-size:min(2.75rem,calc((100vw-2.5rem)/7))]"
		>
			{#snippet children({ months, weekdays })}
				<Calendar.Months>
					<Calendar.Nav>
						<Calendar.PrevButton />
						<Calendar.NextButton />
					</Calendar.Nav>
					{#each months as month (month)}
						<Calendar.Month>
							<Calendar.Header>
								<RangeCalendar.Heading class="font-display text-[0.9375rem] font-bold" />
							</Calendar.Header>
							<Calendar.Grid>
								<Calendar.GridHead>
									<Calendar.GridRow class="select-none">
										{#each weekdays as weekday, index (index)}
											<Calendar.HeadCell>{weekday.slice(0, 3)}</Calendar.HeadCell>
										{/each}
									</Calendar.GridRow>
								</Calendar.GridHead>
								<Calendar.GridBody>
									{#each month.weeks as week (week)}
										<Calendar.GridRow class="mt-0.5 w-full">
											{#each week as date (date)}
												<!-- The days in between lie on one band, from the first day to the last. -->
												<RangeCalendar.Cell
													{date}
													month={month.value}
													class="relative size-(--cell-size) p-0 text-center text-sm focus-within:z-20 has-data-selected:bg-field has-data-range-end:rounded-r-full has-data-range-start:rounded-l-full has-data-selection-end:rounded-r-full has-data-selection-start:rounded-l-full"
												>
													<RangeCalendar.Day
														class="flex size-(--cell-size) items-center justify-center rounded-full p-0 leading-none font-medium whitespace-nowrap tabular-nums select-none not-data-selected:hover:bg-field data-disabled:pointer-events-none data-disabled:opacity-50 data-outside-month:text-muted-foreground data-selection-end:bg-foreground data-selection-end:text-background data-selection-start:bg-foreground data-selection-start:text-background [&[data-today]:not([data-selected])]:bg-brand [&[data-today]:not([data-selected])]:text-white"
													/>
												</RangeCalendar.Cell>
											{/each}
										</Calendar.GridRow>
									{/each}
								</Calendar.GridBody>
							</Calendar.Grid>
						</Calendar.Month>
					{/each}
				</Calendar.Months>
			{/snippet}
		</RangeCalendar.Root>
	</Popover.Content>
</Popover.Root>
