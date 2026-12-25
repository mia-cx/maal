# Design

**The week is a table, and every meal is a plate on it.** The wordmark suggests it: its M is a bowl and its a's are plates.

## The plate

`meal-plate.svelte` draws every meal, in the planner and on the homepage.

- **Ring:** a kitchen timer. A full turn is one hour of cooking. The second hour winds over the first as a thicker line.
- **Picture:** `recipeImageSrc` in `recipe-image.ts` turns a recipe's `imageUrl` into a photo or a library drawing (`maal-icon:<id>`). Someone always picked the drawing. Maal never guesses one from the title.
- **China:** a rim pattern and a monogram, both chosen from the title. It lies under every picture, so a missing, broken or offline picture leaves a finished plate.
- **States:** eaten leaves crumbs and cutlery, with a heart for "Worth repeating". Skipped turns grey. An empty day is a laid place.

## The tray

Meals without a day wait on a salmon tray at the bottom of every view, in reach of a thumb.

## Color

- Salmon `#fe7156` touches only white or near-white, and near-black in dark mode. Text on salmon is white. Salmon is never darkened.
- Salmon marks today, cooking time, the tray, and the main action. Everything else is neutral.
- Tokens are in `src/routes/layout.css`: `--plate*` for china, `--place-setting`, `--ticket` for meals on the tray, and `--lane` for today.

## Type

Lexend (`--font-display`) for headings, dates and meal names, because it was drawn for easier reading. Inter for everything else.

## Shape and depth

Round: plates, tickets and buttons. Days are open columns without boxes, and a line only separates weeks. Shadows belong to a plate being carried.

## Motion

- A dropped plate tips and settles. A carried plate leans with the pointer.
- Homepage scenes use CSS scroll timelines and no script. Plates that travel really roll: the turn matches the distance over their circumference.
- With reduced motion, or without scroll timelines, every scene is an ordinary section with all its content.

## Homepage demos

The demos use the planner's own components with `sample-week.ts`, in memory. They never open IndexedDB. `schedule-context.ts` gives them their own Thursday and lets a swipe scroll the page.
