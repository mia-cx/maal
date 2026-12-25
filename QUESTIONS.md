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
