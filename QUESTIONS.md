# Open questions for Mia

Each one is removed when it is answered.

## 1. May I replace two keys on staging?

The signed-in test needs the maintenance password and Stripe's test signing key. Nobody can read the current ones back,
so I would make new ones and install them on staging. Everything else in that test passes already.

Answer "yes" or "no".

## 2. May I change three settings in live Stripe?

Early access takes real payments, so live Stripe has to follow Maal's rules:

- The webhook also sends `refund.failed`, so a refund that didn't arrive gets noticed.
- The customer portal no longer offers canceling and switching. People do that in Maal.
- Stripe emails people about payments, refunds and canceled plans.

I change nothing else there. I need you to be signed in to Stripe in Chromium.

Answer "yes" or "no".

## 3. Which business sells Maal?

Someone who pays has to be able to see who they buy from. The terms need the business name, its address, the KvK number
and the VAT number. They become public on maal.is.

Answer with those four, or say where I can find them.

## 4. Do you agree with these three rules for stores?

From the [store research](docs/research/store-connections.md):

- Maal never asks for someone's store login.
- No paid brands in a basket without the "Gesponsord door [merk]" label.
- We pay for regular prices (about €49 a month) only once the free offers prove useful.

Answer "yes", or say which one to change.

## 5. What happens when someone keeps withdrawing to use Maal for free?

The bedenktijd gives all money back, and every new plan starts a new one. So someone can pay weekly, withdraw before the
period ends, and start again. The smallest stop: after a second withdrawal, a new plan needs an email to support. The
right itself stays. A lawyer has to confirm that Maal may refuse a new plan.

Answer "yes, after the second", or "leave it for now".
