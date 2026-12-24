# A seat at the kitchen table

Maal gives each meal a place at the table, even when nobody knows which night it belongs to. The pool comes first in every view. The same illustrated meal moves between the pool and the calendar.

## Planner

Lexend gives dates the weight of the wordmark. Nunito Sans keeps the open shapes of those letters at small sizes. Inter remains the default in the rest of the app. A hand-drawn ring marks today, with the date inside on the page background.

Fine rules separate days. Only movable meals get a coloured surface. Pizza, greens, noodles, toast and a covered pot each have a light and dark fill in the shared stylesheet. A meal's title picks its drawing, and a recipe photo takes its place when available. The small bars show cooking effort. Small month cells use the drawing alone. Open a meal to read its full title.

The kitchen cat sits beside the plan. It moves to the empty calendar until someone adds a meal. The blank space still accepts drops and double clicks.

## Homepage

The headline keeps a fixed space for all eleven endings. Salmon on white has a contrast ratio of 2.72 to 1, so a salmon stroke underlines dark lettering in light mode. Dark mode uses salmon lettering directly.

The dishes gather as the introduction scrolls away. Toast spreads out as the recipe comes into view. A clock hand follows the scroll behind the check-in. CSS view timelines keep these scenes reversible, with static layouts for reduced motion.

The examples use the planner's day columns, meal pool, ingredient list, meal cards and check-in dialog. Their state lives in the page. A reload restores the samples. Household prices come from the billing service.

In a local headless Chromium run at 1440 × 960, 180 animation frames during a scripted scroll took 2.88 seconds. Three frame intervals exceeded 19 ms. Device performance will vary.
