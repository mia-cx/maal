# Open questions for Mia

Each one is removed when it is answered.

## 1. May I replace two keys on staging?

The signed-in test needs the maintenance password and Stripe's test signing key. Nobody can read the current ones back.
After a yes I make new ones, and ask you for a Cloudflare token that can read staging's logs. Everything else in that test
passes already.

Answer "yes" or "no".

## 2. Should the grocery list and pantry be in the first release?

They are built ([pull request](https://github.com/mia-cx/maal/pull/354)). The direction so far puts them after the first
release. Everything on staging goes into the release, so I keep them off staging until you choose.

Answer "first release" or "after".

## 3. Do you agree with these three rules for stores?

From the [store research](docs/research/store-connections.md):

- Maal never asks for someone's store login.
- No paid brands in a basket without the "Gesponsord door [merk]" label.
- We pay for regular prices (about €49 a month) only once the free offers prove useful.

Answer "yes", or say which one to change.

## 4. What happens when someone keeps withdrawing to use Maal for free?

The bedenktijd gives all money back, and every new plan starts a new one. So someone can pay weekly, withdraw before the
period ends, and start again. The smallest stop: after a second withdrawal, a new plan needs an email to support. The
right itself stays. A lawyer has to confirm that Maal may refuse a new plan.

Answer "yes, after the second", or "leave it for now".
