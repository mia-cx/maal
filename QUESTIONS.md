# Open questions for Mia

Each one is removed when it is answered.

## 1. May I set up the last three things production misses?

- The private photo storage `maal-production-ugc` on Cloudflare, in Western Europe like staging's. Without it the release
  fails.
- Sentry's two settings in GitHub, so production sends error reports.
- In WorkOS, the address `https://maal.is/invite/accept`, where the link in an invitation email leads. Referrals and
  the waitlist need it.

All three are new. Nothing that exists changes, and nothing goes live.

Answer "yes" or "no".

## 2. After how many days away should someone have to sign in again?

WorkOS signs people out after 2 days without opening Maal, on staging and production. Someone who plans once a week then
signs in every time. I recommend 90 days, on both.

Answer "90", or another number.

## 3. May your phone number be in the terms?

The law asks for a phone number when you sell online. The terms now have the business name, address, KvK and VAT number,
but I left the phone number out, because you didn't mention it. It would be public.

Answer "yes", another number, or "no".

## 4. May I make a key that can only read Cloudflare's logs?

The last check of the staging test reads staging's logs, to prove that free use never touches the server. My Cloudflare
login can't read logs. I would make the key in your account, for reading logs only.

Answer "yes" or "no".
