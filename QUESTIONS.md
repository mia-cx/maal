# Open questions for Mia

Each one is removed when it is answered.

## 1. Can Opus's design go into the app?

The homepage runs at <http://hephaestus.netbird.mia.cx:4371/> on your NetBird network. "Go" means: the new look goes into
the app, the homepage is translated into all 10 languages, and My Menu and settings get the same style. I'd use it as it
is, plus Astra's cat on empty weeks. Until you say so, the redesign stays on its own branch.

## 2. Can I turn the free trial on in Stripe?

Trial length now comes from Stripe instead of the code. The monthly price needs a default trial there, or new households
start without one. I'd set 30 days, the length the code used, on the monthly price in both the test and the live Stripe
account. Live only matters once people can subscribe. Say "both", "test only", or a different length.

## 3. Can I delete two old caches from `/tmp`?

`/tmp` lives in memory and holds 13 GB. `/tmp/.pnpm-store` (3.5 GB) and `/tmp/node-compile-cache` (1.6 GB) are from
14 December and get rebuilt when something needs them. Freeing that memory lets more agents run at once.
