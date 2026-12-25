# Open questions for Mia

Each one is removed when it is answered.

## 1. Shall I make the food list load much faster, before the first release?

On a very slow computer it takes about 7 seconds the first time before you can pick a food. You can already type and tap
meanwhile. The wait comes back with every update of the food list. Storing the names together with each food should make it
much shorter. It is a bigger change and delays the release, and after the release it is harder. I would do it
([issue](https://github.com/mia-cx/maal/issues/240)). Answer "yes" or "later".

## 2. May I turn on two GitHub rules?

- `main` only accepts a pull request when all tests passed. GitHub now allows a merge with failing tests.
- Only `main` can use the secrets for staging, such as the Cloudflare and Sentry keys. Now any branch in the repo can.

Answer "yes" for both, or name one.

## 3. Pantry, groceries, stores and prices

The plan is in the [planning map](https://github.com/mia-cx/maal/issues/206). Say yes or no to each:

- **Grocery list:** from today to the end of the planned week, worked out again when the plan changes, plus what you add
  yourself. What you bought stays tied to its meal.
- **Pantry against recipes:** one question per food, only when it matters: "You have rice. This week needs 900 g.
  Enough?"
- **Food waste:** when you buy more than your meals need, keep the rest as "150 ml cream left" and suggest recipes from
  your menu that use it.
- **Stores:** start with a Share list button and links into the store's own search. I draft emails to Food Influencers
  United and Picnic for you to send.
- **Prices:** start with "On offer this week" for food you already plan to buy, plus the prices you pay yourself.
- **Label:** "Advertentie · betaald door [brand]" instead of "sponsored default", with one switch to turn paid defaults
  off.
