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

Letters sit in the middle of their plate by their ink, not by their box: `dashboard/monogram.svelte.ts` measures each one. Library drawings do the same through their canvas. Run `node scripts/fit-dishes.mjs` after adding one to `static/dishes`.

## Shape and depth

Round: plates, tickets and buttons. Days are open columns without boxes, and a line only separates weeks. A shadow belongs to something that floats: a plate being carried, a menu, a dialog (`shadow-float`).

There are two corners. `rounded-control` is half a control's height, so a one-line control is a pill. `rounded-surface` is for what floats. Nothing puts a card in a card.

## Controls

- **Height:** 44 px. A 36 px control (`size="sm"`) stands in a row of text, and `touch-target` gives a finger its 44 px.
- **Fields:** filled with `--field`, without a border. The label stands above. A placeholder only names a field in a row that has no labels.
- **Main action:** salmon, once per screen or dialog. Everything else is `secondary` or `ghost`. Something already chosen is near-black. Deleting is soft red, and red text says what went wrong.
- **Focus:** one outline, from `layout.css`. No component adds its own.
- **Saving:** the button wakes up when something changed. The result stands beside the button that was pressed.

## Screens

- `PageHeader` opens every screen with the sidebar button, one large heading and the screen's actions.
- `SettingsGroup` holds one subject. Space separates groups, not lines or boxes. With enough room the heading stands beside its fields.
- `LockedSetting` wraps what needs a plan. It stays in its usual place, greyed out, under "Requires a paid plan" and one button to the plan page. Prices show only there.
- `EmptyPlace` is a laid place with one sentence and one thing to do. `SignInPlace` is the same for a screen that needs to know who is there.
- `FloatingBar` holds a few buttons about the ticked recipes, or Undo after archiving. What can be undone happens at once and offers Undo. A dialog asks first only when something would be lost for good.
- `NoticeStrip` says something about the screen, in the screen. `NoticeCard` says something about the app, in the corner.
- A menu or a panel in place comes before another dialog. A dialog keeps its size while its content changes, and a tall one fills a phone.
- The grocery list and pantry are rows with a line between them. What someone adds goes in a field at the bottom, in reach of a thumb.
- A row on the grocery list keeps its place and height while the list is open, also after a tick or an answer. The parts of the page are sorted again the next time.
- A button in a row says what it does ("Mark as low"). A state stands there only when it needs attention ("Running low"), and both take the same room.
- A row someone can only read is text (`SettingsFacts`), not a disabled field.
- Nothing explains what the screen already shows.

## Motion

- A dropped plate tips and settles. A carried plate leans with the pointer.
- Homepage scenes use CSS scroll timelines and no script. Plates that travel really roll: the turn matches the distance over their circumference.
- The header of the public pages lies flat at the top, and lifts off as a pill while the first screen scrolls away. The page blurs and fades out under it. `site-header.svelte` times its first frames and drops the blur on a computer that can't keep up.
- A menu grows from its button. A removed recipe, ingredient or step fades out before the rest closes the gap (`glide.ts`), and the focus goes to the next one.
- The recipes appear at once, without an entrance, because people open the menu every day.
- With reduced motion, or without scroll timelines, every scene is an ordinary section with all its content.

## Homepage demos

The demos use the planner's own components with `sample-week.ts`, in memory. They never open IndexedDB. `schedule-context.ts` gives them their own Thursday and lets a swipe scroll the page.
