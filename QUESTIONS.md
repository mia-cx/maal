# Open questions for Mia

Each one is removed when it is answered.

## 1. May I create two storage buckets for recipe photos?

Uploaded photos that sync are stored in Cloudflare R2. It needs two private buckets: `maal-staging-images` and
`maal-images` (production). A deploy fails without them, so photo uploads wait for this. R2 is free up to 10 GB. Answer
"yes" for both, or "staging only".

## 2. Pantry, groceries, stores and prices: questions 6 to 11

They are in the chat, and the plan is in the [planning map](https://github.com/mia-cx/maal/issues/206). In short:

- **Q6 Grocery list:** from today to the end of the planned week, worked out again when the plan changes, plus what you add
  yourself. What you bought stays tied to its meal.
- **Q7 Pantry against recipes:** one question per food, only when it matters: "You have rice. This week needs 900 g.
  Enough?"
- **Q8 Food waste:** when you buy more than your meals need, keep the rest as "150 ml cream left" and suggest recipes from
  your menu that use it.
- **Q9 Stores:** start with a Share list button and links into the store's own search. I draft emails to Food Influencers
  United and Picnic for you to send.
- **Q10 Prices:** start with "On offer this week" for food you already plan to buy, plus the prices you pay yourself.
- **Q11 Label:** "Advertentie · betaald door [brand]" instead of "sponsored default", with one switch to turn paid defaults
  off.

## 3. Does the homepage with the playing cat go to staging?

The cat swats at the pointer, and the homepage has its own hand and arrow pointers. The
[pull request](https://github.com/mia-cx/maal/pull/232) is finished. Answer "ship it", or say what still looks off. I have
not seen it in Safari on a Mac.

## 4. Homepage: the week first?

The order would become: week board, a week that goes off plan, cooking timer, check-in, servings, month, offline, connecting
an AI assistant, prices. The timer now comes first. Answer "yes", or give your order.

## 5. May I turn on two GitHub rules?

- `main` only accepts a pull request when all tests passed. GitHub now allows a merge with failing tests.
- Only `main` can use the secrets for staging, such as the Cloudflare and Sentry keys. Now any branch in the repo can.

Answer "yes" for both, or name one.

## 6. May a script put finished translations into the 10 language files?

Your rule is that files are edited with the edit tools, never with a script. The planner has about 500 texts in 10
languages. A script would only copy translations an agent already wrote into `messages/*.json`. Answer "yes", or the rule
stays as it is.
