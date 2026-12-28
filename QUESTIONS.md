# Open questions for Mia

Each one is removed when it is answered.

## 1. May I run the full signed-in test on staging?

It makes its own test accounts, households and test subscriptions on staging, in the WorkOS staging project and in Stripe
test mode. It checks billing, sync and MCP with them, then removes what it made. No real money. It last ran on
19 November; the [updated version](https://github.com/mia-cx/maal/pull/328) is ready.

It removes one more thing: households on staging that someone deleted more than 30 days ago. The nightly clean-up does
that anyway. Your own account and households stay as they are.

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

## 3. May people switch between weekly, monthly and yearly during their trial?

Creating a household starts the monthly trial by itself. The app has no way to change that to yearly. Stripe's own page
only allows it when you turn plan switching on there, and by default that ends the trial.

I would build a switch in Maal's Plan section that keeps the remaining free days. Say yes or no.

## 4. May I look at the 8 package vulnerabilities before the release?

GitHub reports 8 known vulnerabilities in packages Maal uses, 2 of them high. Nobody has checked yet whether they affect
Maal. I would check each one, update what is needed, and put it on staging. Say yes or no.
