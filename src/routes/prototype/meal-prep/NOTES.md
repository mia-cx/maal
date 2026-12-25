# Prototype: cook once, eat for days

Throwaway. It answers [#211](https://github.com/mia-cx/maal/issues/211) with sample data in memory. The rules are pure functions in `batches.ts`; the rest is a shell around the real calendar.

## What is built

- A cooking session holds how many portions it makes. Portions sit on days. What sits nowhere waits on the tray, and that number is always worked out, never stored.
- Ring = cooking time, so portions have no ring. Pot = cooks for more days. Box = ready to eat.
- When there are too few portions, the tray gives first, then the last day. Every change that touches another day says so and can be undone.
- Portions more than `rules.fridgeDays` (2, unconfirmed) after cooking come from the freezer, and the day before says to take them out.

## Open questions

1. **Moving the cooking day past a portion.** Built: that portion goes back to the tray. Other answer: all later days shift by the same number of days.
2. **Too few portions.** Built: the last day loses them. Other answer: keep the day and mark it short.
3. **Skipping the cooking.** Built: later days open up and the whole batch waits on the tray. Other answer: ask for a new cooking day straight away.
4. **A portion day nobody checks in on.** Built: it stays where it was, says when it was cooked, and counts as gone. Other answer: it goes back to the tray by itself.
5. **How far "Fill free days" looks.** Built: 7 days, using the freezer. Other answer: only the days the fridge allows.
6. **Fridge days.** Built: 2, as one value.
7. **Eating more on a later day than there is.** Built: it takes from the last day, and stops when nothing is left. Other answer: offer to cook more.
