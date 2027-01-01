# Direction

## Purpose

Maal is a local-first meal planner and recipe library for households. Planning on one device is free and
complete. A household subscription adds sync, collaboration, and MCP access.

## Heading

1. **Early access on maal.is**, the first release. Sign-up is closed behind a waitlist, and people who are in invite
   new people themselves. Some get everything for free through a grant in WorkOS, and plans and checkout work for
   the others. The
   [release checklist](https://github.com/mia-cx/maal/issues/219) has what is left.
2. **Unit conversion people can rely on.** Every amount shows in the units and names a person or household
   prefers, in their language. This is a key feature, not a convenience.
3. **A look with character.** Every meal is a plate with its own picture, and the homepage shows the real
   planner at work ([#164](https://github.com/mia-cx/maal/issues/164)).
4. **Community corrections**, right after the first release: anyone can correct or add foods, units, names,
   and conversions.
5. **From plan to groceries**, built next to the first release and shipped after it, in this order: cooking
   once and eating for days, the pantry and grocery list, sending the list to a store's app, and comparing
   prices. The [planning map](https://github.com/mia-cx/maal/issues/206) tracks the open decisions.

## Current state

- `main` deploys to [staging.maal.is](https://staging.maal.is). Production has had no release.
- The database tables start from one clean version, for D1 and for the device.
- The catalog ships 488 foods with weights, and every unit, named in all 10 languages. About 60% of the
  ingredient lines in test recipes find their food ([corrections](https://github.com/mia-cx/maal/issues/229)).
- The whole app has the new look described in [DESIGN.md](DESIGN.md), and speaks 10 languages. Only the legal
  pages are English only.
- On staging, errors go to Sentry in the EU. Production needs the steps in the
  [release checklist](https://github.com/mia-cx/maal/issues/219) first.

## Decisions

- **Foods, units, names, and weights are one global catalog.** People and households only store which of them
  they prefer. A contribution works at once for its submitter and their households while it is in review.
  Sharing is the default, and people can keep a new entry to their own household instead.
- **A meal's picture is the person's choice:** a drawing from the set in the app, an image link, or an
  upload. Maal never picks a drawing by itself. The set is Fluent Emoji (Flat), because pictures must come
  from people or be of that quality.
- **The homepage speaks to executive dysfunction first**, and shows the week calendar first. Other audiences take
  turns in the headline.
- **Cooking times come from the household.** The plan counts back from dinner with the time its own check-ins
  report, and uses the recipe's time only until there is one.
- **Saving is instant and never waits for anything**, not even for the food names on a new device.
- **Everything loads fast**, also on a slow computer. Speed goes before the first release, not after it.
- **Maal runs on a $200 Chromebook.** It may be slower there, but it never freezes the rest of the machine.
- **AI may seed the catalog in bulk.** Each row records whether it came from AI, a reference database, or the
  community.
- **Recipes and meals keep normalized tables** instead of JSON columns, so they can be indexed and counted.
- **One damaged record never hides the rest.** The app skips it, shows everything else, and says so.
- **Error reports hold no personal data, and no error messages.** A message can repeat an allergy or an email
  address, so Sentry only gets the type of error and the place in our code.
- **What someone can't eat outlives the household that named the food.** The preference carries the name itself.
- **A plan belongs to the household**, and has a page of its own with the plan picker, then checkout. Settings
  show no prices, and the sidebar sells nothing.
- **A paid setting stays in its normal place.** Without a plan it is greyed out, with "Requires a paid plan" over
  it and a link to the plan page.
- **Every plan starts with the same 30-day trial**, once per person and once per household. Switching between weekly,
  monthly and yearly never makes it longer.
- **No refunds for unused time.** A cancelled plan runs until the paid period ends, and a switch starts then. The only
  exception is the legal 14-day right to change your mind. After getting money back twice, a new plan needs an email
  to support.
- **Connecting your own AI assistant through MCP is the main reason to pay**, before sync and sharing. Whatever describes
  the plan names it first.
- **Stripe sends every email about payments.** Maal sends none of its own. What the law wants people to keep is at the
  bottom of the invoice.
- **Maal remembers which foods someone can't have, never why.**
- **The legal pages come in all ten languages.**
- **People can delete their own account in v1.**
- **After the first release, migrations only go forward.**
- **Sending a list to a store and comparing prices are free for everyone.** One index serves everybody, and
  brands and stores pay for reach.
- **Albert Heijn, Jumbo, PLUS, Lidl, ALDI and Picnic come first**, for lists and for prices, then every other Dutch
  store that can be connected.
- **Maal collects prices itself and never pays for them.** Filled baskets go through Food Influencers United
  ([research](docs/research/store-connections.md)).
- **Maal never asks for someone's store login.**
- **A sponsored default works like a browser's default search engine.** It is there at the start, always
  labelled "Gesponsord door [brand]", one switch turns them all off, and any preference replaces it for good: cheapest, best value, fairtrade, vegan, gluten
  free, or one brand of peanut butter. Only deleting all preferences brings it back.
- **The grocery list covers the days someone picks**, any range from today on. It follows the plan, and takes what is
  already at home into account.
- **Maal asks about food at home only when the answer changes the list**, and keeps what is left of a pack as an amount,
  with recipes that use it.
- **The pantry asks for little:** have it, running low, or out, with amounts only where someone wants them.
  Counted pantries fail in every app that tries them
  ([research](docs/research/pantry-lists-and-meal-prep.md)).

The [specification](docs/architecture/local-first-rewrite-spec.md) holds the details, and
[CONTEXT.md](CONTEXT.md) the terms.
