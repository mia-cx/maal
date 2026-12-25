# Pantry, grocery lists and cooking once for several days

Research date: 2026-12-25

## Answer

- **Don't count the pantry.** Counts go wrong after one unlogged snack. Plan to Eat built a pantry, removed it, and
  published why. Keep two facts per food instead: "we usually have this" and "it's running out".
- **Work the list out from the plan every time it opens**, and store only what people did: got it, added it, removed it.
  Copying ingredients onto a list is what makes other apps' lists wrong after a plan changes.
- **Remember what was bought per meal and food, with the amount.** Moving, scaling or dropping a meal after shopping then
  corrects the list without anyone touching it.
- **Cook once: one meal is cooked, later days eat portions of it.** Only the cooked meal puts food on the list.
- **Say "eat by Tuesday, or freeze".** Dutch advice for leftovers is 2 days in the fridge; US advice is 3 to 4.
- **First blocker:** Maal's catalog has no foods yet, and nothing can be added up until ingredients point at foods.

Each finding is **confirmed** (primary source or source code), **reported** (secondary source) or **unknown**. Unmarked
findings with a link to an app's own help, terms or code are confirmed. App Store reviews are single opinions.

## 1. Pantry

### What each app tracks

| App                                                                                                                                                             | Tracks                                                                                                                                               | Goes in                                         | Goes out                                | Upkeep asked                                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Paprika](https://www.paprikaapp.com/help/v3/ios/)                                                                                                              | In stock or not, quantity, purchase and expiry date, aisle                                                                                           | By hand, or "Move to Pantry" from the list      | By hand                                 | Medium. Pantry items start unticked when a recipe goes on the list. The guide describes no subtracting                                                                                      |
| [AnyList](https://help.anylist.com/articles/favorites/)                                                                                                         | No pantry in its [feature list](https://www.anylist.com/features). Favourites, to add again quickly                                                  | Mark a favourite                                | Not needed                              | Low                                                                                                                                                                                         |
| [Plan to Eat](https://learn.plantoeat.com/help/a-digital-pantry-inventory-does-it-really-help)                                                                  | Pantry removed. A [Staples List](https://learn.plantoeat.com/help/use-the-staples-list-for-frequently-purchased-items) and a freezer of cooked meals | Copy staples to the list                        | Tick off what you have                  | Low                                                                                                                                                                                         |
| [Mealime](https://www.mealime.com/closing)                                                                                                                      | Shut down on 21 October 2026                                                                                                                         | –                                               | –                                       | –                                                                                                                                                                                           |
| Samsung Food                                                                                                                                                    | Food List with use-by dates                                                                                                                          | By hand; from ticked groceries in the paid plan | By hand; after cooking in the paid plan | High when free. No expiry alerts. [Reported](https://www.pantrypersona.com/blog/best-samsung-food-alternatives-2026) by a competitor quoting Samsung's help, which blocks automated reading |
| [Cooklist](https://apps.apple.com/us/app/cooklist-pantry-meals-recipes/id1352600944)                                                                            | Products, age, expiry                                                                                                                                | Store loyalty cards, barcode, video scan        | Asks after each meal                    | Medium. Depends on shops being supported                                                                                                                                                    |
| [Grocy](https://github.com/grocy/grocy/blob/6f3a1f6dd1ed5e1822a057600373c3e2d530cc7e/services/StockService.php)                                                 | Amounts, places, dates, opened, price, minimum stock                                                                                                 | Book each purchase                              | Book each use, or "consume recipe"      | Very high                                                                                                                                                                                   |
| [KitchenOwl](https://github.com/TomBursch/kitchenowl/issues/10)                                                                                                 | Nothing. Requested since 2022, still open                                                                                                            | –                                               | –                                       | None                                                                                                                                                                                        |
| [Mealie](https://github.com/mealie-recipes/mealie/blob/25fc084bf42a068d36fde0b90eaa0164f30d0467/mealie/services/household_services/shopping_lists.py#L558-L565) | "On hand", yes or no, per household                                                                                                                  | Switch on the food                              | Switch on the food                      | Low, but it goes stale silently                                                                                                                                                             |
| [Tandoor](https://github.com/TandoorRecipes/recipes/blob/2b5fd97ec41b9c28e516fa8283a4133e488fdca9/cookbook/models.py#L1359-L1424)                               | "On hand", plus newer entries with amount, place, freezer and expiry                                                                                 | By hand; ticking the list can set "on hand"     | By hand; unticking clears it            | Low to high                                                                                                                                                                                 |
| [NoWaste](https://www.nowasteapp.com/)                                                                                                                          | Items per fridge, freezer and pantry, with dates                                                                                                     | Barcode, photo, receipt, by hand                | Mark eaten or wasted                    | High                                                                                                                                                                                        |
| [Bring!](https://www.getbring.com/en/home)                                                                                                                      | No pantry found on its site                                                                                                                          | –                                               | –                                       | None                                                                                                                                                                                        |

### Where people give up

- **Plan to Eat removed its pantry** because it "caused confusion, incorrect shopping lists, multiple trips to the grocery
  store". Its reasons: "Removing items from someone's shopping list without them knowing about it is never a good idea",
  the two stocks can never stay in sync, and "The same work has to be done either way".
  ([help article](https://learn.plantoeat.com/help/a-digital-pantry-inventory-does-it-really-help))
- **One lapse breaks a count.** An XDA reviewer dropped Grocy after a week: "All it takes is one rushed weeknight dinner or
  a midnight snack, and my inventory is completely out of whack."
  ([review](https://www.xda-developers.com/grocy-seemed-like-a-great-self-hosted-tool-until-i-used-it-for-a-week/))
- **Even list lovers stop.** A Galaxus editor gave up after a week. Onions were the wall: a net has no fixed number or
  weight, so the app never knew how many were left.
  ([article](https://www.galaxus.de/en/page/how-i-want-to-digitise-the-contents-of-my-fridge-and-fail-to-do-so-39565))
- **Putting shopping away is the second wall.** A NoWaste reviewer says adding items "takes WAY too long" and that "This
  friction will cause many potential users to give up". ([reviews](https://apps.apple.com/us/app/nowaste-food-inventory-list/id926211004?see-all=reviews))
- **Automatic import moves the work instead of removing it.** Cooklist reviewers with ADHD praise it, but others report late
  receipts, duplicates, and prompts after each meal about items that weren't in the recipe.
  ([reviews](https://apps.apple.com/us/app/cooklist-pantry-meals-recipes/id1352600944))
- **People still ask for it.** Mealie's pantry request has [37 votes](https://github.com/mealie-recipes/mealie/discussions/2448).
  A yes/no flag answered part of it. Wanting a pantry and keeping one up are different things.

**Unknown:** no source gave measured drop-out rates for pantry apps. The evidence is one vendor's experience, two press
reviews and store reviews.

## 2. Lists from a plan

### How the open source apps add things up

| Rule                 | Mealie                                                                                                                                                                                         | Tandoor                                                                                                                                                                              | KitchenOwl                                                                                                                                                                                    | Grocy                                                             |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Same food, same unit | Adds                                                                                                                                                                                           | Keeps separate rows, adds them on screen                                                                                                                                             | Adds                                                                                                                                                                                          | Adds, in the product's stock unit                                 |
| Different units      | [Adds if both units have a standard size](https://github.com/mealie-recipes/mealie/blob/25fc084bf42a068d36fde0b90eaa0164f30d0467/mealie/services/household_services/shopping_lists.py#L56-L82) | [Shows both amounts on one line](https://github.com/TandoorRecipes/recipes/blob/2b5fd97ec41b9c28e516fa8283a4133e488fdca9/vue3/src/components/display/ShoppingLineItem.vue#L143-L183) | [Adds mg/g/kg and ml/l; other units only when the word matches](https://github.com/TomBursch/kitchenowl/blob/fce44b6e7200100d0258f46e1ac7ca2c2a059160/backend/app/util/description_merger.py) | Converts per product, if someone entered the factor               |
| Staples              | Skips "on hand" foods                                                                                                                                                                          | Skips "on hand" foods if set; can ignore a food for good                                                                                                                             | None                                                                                                                                                                                          | Needed minus stock                                                |
| Plan to list         | A button copies a day or the plan                                                                                                                                                              | Per meal, or automatically when planned                                                                                                                                              | Copies recipe items                                                                                                                                                                           | Adds what is missing                                              |
| Plan changes later   | List doesn't follow                                                                                                                                                                            | Changing servings rescales the meal's rows                                                                                                                                           | List doesn't follow                                                                                                                                                                           | [List doesn't follow](https://github.com/grocy/grocy/issues/1737) |
| Aisles               | Labels, own order                                                                                                                                                                              | Categories, ordered per shop                                                                                                                                                         | Categories                                                                                                                                                                                    | Product groups                                                    |
| Offline              | Queue on the device                                                                                                                                                                            | Queue of ticks only                                                                                                                                                                  | Queue on the device                                                                                                                                                                           | Not checked                                                       |

Four mistakes in these apps to avoid:

1. **Guessing across weight and volume.** Mealie [reads ounces as fluid ounces](https://github.com/mealie-recipes/mealie/blob/25fc084bf42a068d36fde0b90eaa0164f30d0467/mealie/services/parser_services/parser_utils/unit_utils.py#L45-L61)
   next to a volume, so 1 cup plus 4 oz of onion becomes 1.5 cups. An open issue reports
   [wrong totals that depend on ingredient order](https://github.com/mealie-recipes/mealie/issues/9567).
2. **"1 onion" and "1 piece onion" as two lines.** Mealie [closed this as intended](https://github.com/mealie-recipes/mealie/issues/9014).
3. **Forgetting what was bought.** Tandoor's [servings change](https://github.com/TandoorRecipes/recipes/blob/2b5fd97ec41b9c28e516fa8283a4133e488fdca9/cookbook/helper/shopping_helper.py#L161-L178)
   rescales ticked rows too. A bought row grows and stays ticked, so the extra is never bought. Deleting the planned meal
   deletes its rows, bought ones included.
4. **Subtracting twice.** Grocy counts "needed minus stock minus already on the list" per recipe, so a second recipe with
   the same food [adds nothing](https://github.com/grocy/grocy/issues/840) unless a setting is changed. Tandoor's maintainer
   [declined to subtract stock](https://github.com/TandoorRecipes/recipes/discussions/4796) for this reason: a correct
   version needs reservations per meal.

### How the closed apps behave

| App                                                                                              | Adding up                                                                                          | Several weeks                   | Plan changed after shopping                                                                                                                                                 | Manual items               |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| [Plan to Eat](https://learn.plantoeat.com/help/manually-merge-ingredients-on-your-shopping-list) | Title and unit must match. Scales cups and spoons. Shows "4" and "6 pounds" of potatoes separately | Any date range                  | List follows the plan. An [edited item stops following](https://learn.plantoeat.com/help/items-are-on-my-shopping-list-from-previous-shopping-trips) and stays until ticked | Stay until ticked or reset |
| [Eat This Much](https://www.eatthismuch.com/how-to/)                                             | One list from the plan                                                                             | One week; two with a workaround | List syncs when opened. An edited or deleted item stops following until a reset                                                                                             | Allowed                    |
| [Paprika](https://www.paprikaapp.com/help/v3/ios/)                                               | "2 eggs" and "3 eggs" become 5; tap to see the parts                                               | Whatever you add                | Ingredients are copied; remove a recipe by hand                                                                                                                             | Allowed                    |
| [AnyList](https://help.anylist.com/articles/meal-planning-calendar-add-recipe-ingredients/)      | Combines similar ingredients                                                                       | Pick the dates                  | Ingredients are added by hand from the plan                                                                                                                                 | Allowed                    |
| Samsung Food                                                                                     | Adds up shared ingredients (reported)                                                              | A week at a time (reported)     | Unknown                                                                                                                                                                     | Allowed                    |

Unknown: Paprika's and AnyList's rules for mixed units.

**Package sizes.** Nobody solves this well. AnyList has a [package size field](https://help.anylist.com/articles/add-item-package-size/)
you fill in. Eat This Much [admits](https://www.eatthismuch.com/how-to/) its pantry is only accurate if you correct each
amount to the pack you bought. Show the amount needed and let the shopper choose the pack.

**Two people shopping.** Offline is where trust breaks:

- KitchenOwl: [ticked items come back](https://github.com/TomBursch/kitchenowl/issues/1262) and
  [offline additions are lost](https://github.com/TomBursch/kitchenowl/issues/1253). Both are open, because a refresh
  replaces the list before queued changes are sent.
- Tandoor: a user with no signal in the supermarket [loses ticks](https://github.com/TandoorRecipes/recipes/issues/4939) and
  can't tell whose change won.
- Mealie: the device [clears its whole queue](https://github.com/mealie-recipes/mealie/blob/25fc084bf42a068d36fde0b90eaa0164f30d0467/frontend/app/composables/shopping-list-page/sub-composables/use-shopping-list-item-actions.ts)
  when the server's list changed more than five minutes after the queue began. One shopper's offline ticks can vanish
  because someone at home edited the list.

Maal already writes to the device first and reapplies pending changes after a pull, which avoids all three.

## 3. Cooking once, eating for days

| App                                                                                                                                             | How a batch is modelled                                                                                         | Grocery list                                                    | Changing portions or skipping                                                                                                          |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| [Eat This Much](https://www.eatthismuch.com/how-to/)                                                                                            | A pattern: this meal type makes leftovers, these eat them, for so many days                                     | One list from the plan; how leftovers count isn't stated        | Refreshing the original refreshes all linked leftovers                                                                                 |
| [Plan to Eat: leftover](https://learn.plantoeat.com/help/app-planning-leftovers)                                                                | "Plan as Leftover" makes a marked copy on another day                                                           | Not stated                                                      | Not stated                                                                                                                             |
| [Plan to Eat: freezer](https://learn.plantoeat.com/help/freezer-cooking)                                                                        | A stock of frozen meals with servings and date; planning one adds a defrost note the day before                 | "Frozen meals do not add any ingredients to your shopping list" | Edit the number in the freezer                                                                                                         |
| [AnyList](https://help.anylist.com/articles/meal-plan-leftovers/)                                                                               | An entry with a Leftovers badge, on a date or in a queue                                                        | Not stated                                                      | Not stated                                                                                                                             |
| [MealPrepPro](https://apps.apple.com/us/app/mealpreppro-planner-recipes/id1249805978?see-all=reviews)                                           | One recipe with "Quantities are for 1 person for 4 days" and "Days this week"                                   | Whole batch                                                     | A reviewer working four days in a row found the batch cut off at the weekend                                                           |
| [Tandoor](https://github.com/TandoorRecipes/recipes/blob/2b5fd97ec41b9c28e516fa8283a4133e488fdca9/cookbook/models.py#L1268-L1280)               | One entry with a start and end date and one servings number                                                     | Once, for the entry                                             | No gaps between days, so Monday, Wednesday and Friday need [three entries](https://github.com/TandoorRecipes/recipes/discussions/3480) |
| [Mealie](https://github.com/mealie-recipes/mealie/blob/25fc084bf42a068d36fde0b90eaa0164f30d0467/mealie/db/models/household/mealplan.py#L55-L78) | A note reading "leftovers". [Requested as a feature](https://github.com/mealie-recipes/mealie/discussions/9324) | Notes add nothing                                               | By hand                                                                                                                                |
| [Grocy](https://github.com/grocy/grocy/blob/6f3a1f6dd1ed5e1822a057600373c3e2d530cc7e/services/RecipesService.php#L80-L132)                      | Cooking puts a product in stock, which can be planned later                                                     | Stock covers it                                                 | Exact, but every step must be booked                                                                                                   |
| [Prepear](https://www.prepear.com/learn-to-meal-plan/)                                                                                          | Its sample week has a "Leftovers" day                                                                           | Unknown (help site blocks automated reading)                    | Unknown                                                                                                                                |
| [Paprika](https://www.paprikaapp.com/help/v3/ios/)                                                                                              | Nothing in its guide                                                                                            | –                                                               | –                                                                                                                                      |

What this shows:

- **The weak spot is the link.** A note or a copy doesn't know which cook it came from, so nothing updates when the cook
  moves or shrinks. Eat This Much links them; most don't.
- **A date range is too stiff.** People skip days.
- **None of the sources explains cooking time or nutrition on later days.** The sensible reading: nutrition is per portion
  eaten that day, and cooking time counts once, on the day of cooking.
- **The benefit is real for Maal's people.** A MealPrepPro reviewer with severe depression writes "if something is too hard,
  I can't do it", and praises choosing how often to cook. Another with ADHD praises one tap for a week and a list.
  ([reviews](https://apps.apple.com/us/app/mealpreppro-planner-recipes/id1249805978?see-all=reviews))

## 4. How long food keeps

| Source                                                                                                                                                                                                                                                                          | Cooked leftovers, fridge                | Freezer                                        | Reuse                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ---------------------------------------------- | ------------------------- |
| [Voedingscentrum, leftovers](https://www.voedingscentrum.nl/nl/thema/kopen-koken-bewaren/eten-bewaren/hoe-lang-kan-ik-bewaren/kliekje.aspx) and [chilli](https://www.voedingscentrum.nl/nl/thema/kopen-koken-bewaren/eten-bewaren/hoe-lang-kan-ik-bewaren/chili-con-carne.aspx) | 2 days                                  | 3 months, then quality may drop                | Written permission needed |
| [USDA FSIS page](https://www.fsis.usda.gov/food-safety/safe-food-handling-and-preparation/food-safety-basics/leftovers-and-food-safety)                                                                                                                                         | 3 to 4 days                             | 3 to 4 months for quality; "safe indefinitely" | See below                 |
| [USDA FoodKeeper data](https://www.fsis.usda.gov/shared/data/EN/foodkeeper.json)                                                                                                                                                                                                | 3 to 4 days (leftovers; soup and stews) | 2 to 3 months with meat                        | See below                 |
| UK Food Standards Agency (reported)                                                                                                                                                                                                                                             | 48 hours; cooked rice 24 hours          | –                                              | Not checked               |

Both the Dutch and US pages say to refrigerate leftovers within 2 hours.

**FoodKeeper.** The file I downloaded has 661 products in 25 categories; 647 have at least one storage time. It is offered
in English, Spanish and Portuguese, not Dutch.

- Its newest version entry is number 128, dated 09-06-2018, although the catalog says it was updated in January 2025.
- It disagrees with its own agency's page on freezing (2 to 3 months against 3 to 4), and gives cooked rice 4 to 6 days,
  far beyond the reported UK advice.
- **Licence:** the current [data.gov record](https://catalog.data.gov/dataset/fsis-foodkeeper-data) has access level
  "public" and no licence field. A [mirror](https://data.amerigeoss.org/dataset/fsis-foodkeeper-data1) links CC0 (reported; the site did not respond when checked).
  USDA's policy says "Most information presented on the USDA Web site is considered public domain information" and asks for
  credit. ([policy](https://www.usda.gov/about-usda/policies-and-links), read 2026-12-25)

**Voedingscentrum.** Its storage guide covers "meer dan 2.000 producten"
([page](https://www.voedingscentrum.nl/nl/veilig-eten-voedselinfectie-voorkomen/veilig-bewaren.aspx)). I found no open data
or API. Its [terms](https://www.voedingscentrum.nl/nl/service/over-ons/privacy/over-de-site.aspx) (read 2026-12-25) say: "Het
is daarmee niet toegestaan zonder schriftelijke toestemming vooraf software, informatie, teksten, recepten, beeldmateriaal
et cetera openbaar te maken, te verveelvoudigen en/of te bewerken anders dan voor persoonlijk en niet-commercieel gebruik."
Quoting is allowed with the source named.

For a lawyer: may a commercial app state "2 days" with a link as a fact or a quote, and does copying many entries touch
database rights?

**Phrasing it safely**

- Give an action and a day: "Eat by Tuesday, or freeze". Name and link the source where the advice is explained.
- Never say "safe until", "still good" or "expired". The app doesn't know how the food was cooled.
- Use the strictest general rule, 2 days, for every cooked meal. It is one number, needs no dataset, and is within the Dutch,
  US and reported UK advice, except for rice. Rice needs its own check before Maal states a time for it.
- Offer freezing on the day of cooking, not on the last day.

## 5. What Maal's data can do

### Already there

- A meal has an optional date and its own servings (`plannedYield`), so an undated portion is possible.
- An ingredient has a food, an amount, the end of a range, a unit and an "optional" flag, and always keeps its original text.
- Units convert within a family. Food weights bridge pieces, volume and weight. The unmerged `feat/ingredient-conversion`
  branch already does that bridging for display.
- `derivedId` gives two offline devices the same ID for the same thing.
- Changes save on the device first, and conflict groups settle separately (spec §8.2).

### What is missing

| Need           | Batch with portions                                                                                                                                                      | Pantry                                          | Shared list                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- | ---------------------------------------------------- |
| Link           | A portion must name the meal it was cooked in                                                                                                                            | –                                               | "Got it" must name the meal and food                 |
| Amounts        | Portions cooked and portions eaten that day are one field today                                                                                                          | None, if stock isn't counted                    | Amount bought                                        |
| State          | "Eaten" differs from "cooked". Recipe statistics count every `cooked` meal, so portions would inflate them                                                               | "Usually have" and "running out", per household | Got, added by hand, removed                          |
| Place and date | Fridge or freezer, and the day frozen                                                                                                                                    | –                                               | Date range of the list                               |
| Food facts     | –                                                                                                                                                                        | A default "staple" hint                         | Aisle; foods to match on, since the catalog has none |
| Recipe version | A portion must show the version that was cooked. Today a meal resolves by its own date, so a recipe edited on Tuesday would change Thursday's portion of Sunday's chilli | –                                               | –                                                    |
| Missing yield  | A recipe without a yield can't be scaled to six portions                                                                                                                 | –                                               | Same                                                 |

### Options

**Batch**

| Option                                             | Good                                            | Bad                                                           |
| -------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------- |
| A plain meal called "Leftovers"                    | Works today                                     | No link; nothing follows                                      |
| One meal with a list of days                       | One thing to move                               | Two people moving different days offline overwrite each other |
| A date range                                       | Simple                                          | No gaps                                                       |
| **One record per portion day, linked to the cook** | Days move separately; the list ignores portions | Portions can add up to more than was cooked                   |

**Pantry**

| Option                        | Upkeep                         | Offline                                                                                   |
| ----------------------------- | ------------------------------ | ----------------------------------------------------------------------------------------- |
| Nothing                       | None, but oil is on every list | Nothing to clash                                                                          |
| **Staple plus "running out"** | A tap when something runs low  | Worst case is one spare bottle                                                            |
| Counted stock                 | Every purchase, meal and snack | Two people each using 200 g both write a new total; the last one wins and one use is lost |

**List**

| Option                                            | Good                    | Bad                                                                |
| ------------------------------------------------- | ----------------------- | ------------------------------------------------------------------ |
| Copy ingredients to a stored list                 | Simple to tick          | Wrong as soon as the plan changes; two devices can create it twice |
| **Work it out from the plan; store only actions** | Always follows the plan | "Got it" needs an amount and a meal                                |

### Where offline sync makes it hard

- **Both tick the same item.** With an ID derived from the meal and food, both ticks land on one record and agree. If each
  tick made its own record, the amount would count twice. No app can stop two people without signal from both buying it.
- **One ticks, the other unticks.** Maal keeps the change that reaches the server last, not the one tapped last. A phone that
  reconnects late can undo a newer correction. For a list this is a small, visible mistake.
- **Different amounts for one item.** The last to arrive wins, so the smaller amount can replace the larger. The list then
  asks for a little too much, which is the safer mistake.
- **One ticks while the other drops the meal.** The tick must survive on its own, so the food shows as bought without a meal.
- **More portions planned than cooked.** Each edit is valid alone. Show "1 portion too many"; don't reject either edit.
- **Merged foods.** When two catalog foods become one, earlier ticks must count for the food that remains.
- **Sharing needs the paid plan.** A free profile gets the same list on one device only.

## 6. Recommendation

### Rules

1. **The list covers now until a day you pick**, by default the end of the planned week. It is worked out from meals not yet
   cooked or skipped. Portions add nothing.
2. **Add up only what is certain:** the same food, in one family of units or through a known food weight. Otherwise keep one
   line with both amounts: "potatoes: 4 + 1 kg". Treat "1 onion" and "1 piece onion" as the same. Buy the top of a range.
   Round up at the end, never per recipe. Tapping a line shows the meals behind it.
3. **Staples stay visible** in a closed section, "Probably at home". One tap moves one to the list. Nothing disappears
   silently, which was Plan to Eat's lesson.
4. **"Running out" is one tap** from a recipe, a meal or the list. It puts the food on the list without an amount. Ticking it
   clears it.
5. **Ticking records the amount for each meal it was for.** Needed minus got is what remains.
6. **Cooking for later is one question:** "How many portions?" The extra portions go on the next days, and can be dragged,
   frozen or left undated.
7. **A skipped portion asks for nothing.** It becomes undated and shows the day it was cooked, until someone freezes or
   removes it.
8. **No stock, no expiry dates, no "what did you use?" prompts.**

Upkeep per week: tick while shopping, plus a tap when something runs low.

### One week, two people

The chilli recipe serves 4: 500 g mince, 2 cans of beans, 2 cans of tomatoes, 2 onions, 3 garlic cloves, 2 tbsp chilli
powder, 1 tbsp olive oil. Olive oil and chilli powder are staples. On Friday someone tapped "running out" on olive oil.

| Day | Plan                                                     | From    | On the list     | Cooking |
| --- | -------------------------------------------------------- | ------- | --------------- | ------- |
| Sun | Chilli, cook 6 portions, eat 2                           | Fresh   | Recipe × 1.5    | Full    |
| Mon | 1 portion                                                | Fridge  | Nothing         | Reheat  |
| Tue | 1 portion, last fridge day                               | Fridge  | Nothing         | Reheat  |
| Wed | Tomato pasta for 2, and "Take chilli out of the freezer" | Fresh   | Its ingredients | Full    |
| Thu | 1 portion                                                | Freezer | Nothing         | Reheat  |
| Fri | Omelette for 2, and "Take chilli out of the freezer"     | Fresh   | Its ingredients | Full    |
| Sat | 1 portion                                                | Freezer | Nothing         | Reheat  |

Two of the four later portions go into the freezer on Sunday, because Thursday and Saturday fall outside the 2 days. Someone
planning that spread shouldn't have to know the rule: the app marks both "freezer".

| List on Saturday                  | Chilli × 1.5 | Pasta  | Omelette | Buy                         |
| --------------------------------- | ------------ | ------ | -------- | --------------------------- |
| Mince                             | 750 g        | –      | –        | 750 g                       |
| Beans, cans                       | 3            | –      | –        | 3                           |
| Tomatoes, cans                    | 3            | 1      | –        | 4                           |
| Onions                            | 3            | 1      | 1        | 5                           |
| Garlic, cloves                    | 4.5          | 2      | –        | 7 (6.5 rounded up)          |
| Pasta                             | –            | 200 g  | –        | 200 g                       |
| Eggs                              | –            | –      | 4        | 4                           |
| Olive oil                         | 1.5 tbsp     | 1 tbsp | 1 tbsp   | Running out: buy, no amount |
| _Probably at home:_ chilli powder | 3 tbsp       | –      | –        | Only if tapped              |

If each portion counted as a cooked meal, the list would hold 10 servings of chilli: 1,250 g of mince instead of 750 g.

**When the week changes**

- **Two guests on Sunday, after shopping.** The cook goes from 6 to 8 portions, so mince needs 1,000 g and 750 g is bought.
  The list shows 250 g mince, 1 can of beans, 1 can of tomatoes, 1 onion and 1 garlic clove (8 needed,
  7 bought).
- **Tuesday's portion is skipped.** The list doesn't change. That day the portion says "Eat by Tuesday, or freeze";
  after it, only "Cooked Sunday", until someone freezes or removes it.
- **Wednesday's pasta moves to next week.** What was bought for it moves along, so next week's list doesn't ask again.
- **The chilli is never cooked.** Its portions lose their source and leave the plan with it, after one confirmation. The mince
  shows as bought without a meal, so someone can use or freeze it.
- **Both shop on Saturday without signal and tick onions.** Both ticks land on the same record. The list says 5, not 10. There
  may still be 10 onions in the kitchen.

### Order of work

1. Foods in the catalog, matched to ingredients.
2. The list from the plan, with ticks per meal and food, and manual items.
3. Staples and "running out".
4. Cooked portions on later days, then the freezer.
5. Aisles, once foods have a category. Package sizes only with store integrations.

### Decisions for the owner

| Decision                                     | Recommendation                                                                                             |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Count pantry stock?                          | No. Staples and "running out" only                                                                         |
| May the app hide food it thinks you have?    | No. Show it under "Probably at home"                                                                       |
| Which storage rule?                          | 2 days for every cooked meal, everywhere, with a link. No dataset. Leave rice without a time until checked |
| Contact Voedingscentrum?                     | Yes, before quoting its advice in a paid product                                                           |
| Do portions count as "cooked" in statistics? | No. One cook, one count, one check-in                                                                      |
