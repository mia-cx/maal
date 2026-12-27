# Open questions for Mia

Each one is removed when it is answered.

## 1. May I run the full signed-in test on staging?

It makes its own test accounts, households and test subscriptions on staging, in the WorkOS staging project and in Stripe
test mode. It checks billing, sync and MCP with them and removes only what it made. No real money, and your own staging
account stays as it is. It last ran on 19 November. I run it once the
[updated version](https://github.com/mia-cx/maal/issues/324) is ready.

Answer "yes" or "no".

## 2. Pantry, groceries, stores and prices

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
