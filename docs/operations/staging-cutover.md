# Staging cutover and release proof

Status: the stable callback contract (#83) is in the candidate. `src/routes/api/auth/callback/+server.ts` is
the single WorkOS callback for every slot. The staging candidate is release-ready only after the live proof
passes. Native Safari and Android retained-slot evidence is tracked separately in #70.

This runbook updates the existing `maal-staging` Worker and D1 database, connects WorkOS staging and a Stripe
test sandbox, runs disposable release proofs, and removes every proof fixture. The staging origin is
`https://staging.maal.is`; `<staging-origin>` below means that host. It never requires a real user,
live Stripe object, or production provider key.

## Safety contract

- Run commands from a clean checkout of the candidate commit. Never substitute the production hostname,
  production D1 name, a WorkOS production key, or a Stripe live key.
- Every Wrangler command uses the committed `wrangler.jsonc` with `--env staging`. It already holds the
  staging Worker, D1 binding, and ID, so there is no private copy.
- Keep the operator environment, raw provider output, fixture ledger, and proof evidence outside Git. The
  harness rejects the production hostnames (`maal.mia.cx`, `maal.is`, `www.maal.is`), any Stripe key other
  than `sk_test_`, any WorkOS key other than `sk_test_`, a missing `CLOUDFLARE_ACCOUNT_ID`, and a
  `wrangler.jsonc` that differs from the candidate commit.
- Use a fresh private fixture-ledger path for every run. The runtime creates it once with mode `0600` and only
  removes it after WorkOS, Stripe, and D1 report zero remaining fixtures.
- The output evidence is allowlisted. It contains pass/fail facts, counts, UTC times, and a non-secret
  deployment label—never cookies, sessions, tokens, passwords, emails, provider IDs, database IDs, or raw
  provider errors.
- `proof:staging live` creates and removes disposable objects. The rewrite-launch D1 reset is a separate,
  destructive operator action. `preflight`, `contracts`, build, dry-run deploy, migration list, D1 info,
  export, and read-only queries do not mutate remote state.

## Stable WorkOS callback contract

The candidate must ask WorkOS to redirect every profile login to this one registered URI:

```text
https://<staging-origin>/api/auth/callback
```

The slot stays in authenticated, tamper-resistant flow state and must never appear in the redirect URI. WorkOS
requires the authorization request's redirect URI to match a configured redirect URI; its wildcard support
does not make arbitrary path segments configurable. Source:
[WorkOS Get authorization URL — Redirect URI and Wildcards](https://workos.com/docs/reference/authkit/authentication/get-authorization-url).
The hosted and deployed proofs assert the exact URI and fail if `auth-slots` or a slot appears in its path.

## 1. Inspect D1

Authenticate Wrangler with the `mia.cx` Cloudflare account. Wrangler sees several accounts and
`wrangler.jsonc` names none, so non-interactive commands need the account in the environment. Take the
`mia.cx` account ID from `wrangler whoami`. Then inspect the existing staging database before any mutation.
Do not create another database:

```sh
pnpm exec wrangler whoami
export CLOUDFLARE_ACCOUNT_ID=<mia.cx-account-id>
pnpm exec wrangler d1 info maal-staging --config wrangler.jsonc --env staging
```

Keep the raw command output in the private change record. Do not attach its account or database ID to public
evidence. The committed `wrangler.jsonc` must keep these contracts:

- Worker/environment name: `maal-staging`
- custom domain route: `staging.maal.is` only, matching `MAAL_STAGING_BASE_URL`; deploy attaches it in the
  active `maal.is` zone
- D1 binding/name: `DB` / `maal-staging`
- R2 binding/bucket: `UGC` / `maal-staging-ugc`, which must exist before the deploy and stays without
  public access
- migration directory: `drizzle`
- rate-limit bindings: `RECIPE_URL_RATE_LIMIT`, `MCP_CONNECT_RATE_LIMIT`, `MCP_TOKEN_RATE_LIMIT`
- cron: `17 3 * * *` (03:17 UTC)
- assets directory: `.svelte-kit/cloudflare`
- observability enabled, logs at `1` without invocation logs, traces at `0.01`. Invocation logs would keep an MCP
  key sent in a header with an unusual name. The Worker's Metrics page shows the request and error rates.
- staging-only non-secret var: `MAAL_PROOF_TELEMETRY=staging-only` (omit it from production)

Confirm the config matches the candidate commit and inspect the resolved staging configuration without
publishing it:

```sh
git diff --quiet HEAD -- wrangler.jsonc
pnpm exec wrangler deploy --dry-run --config wrangler.jsonc --env staging
```

Run the local schema contract. Inspect unapplied remote migrations. Export the current schema and record the
current Time Travel bookmark in the private change record. The export and generated reset file must use fresh,
absolute paths outside the repository:

```sh
pnpm test:d1-schema
pnpm exec wrangler d1 migrations list maal-staging --remote --config wrangler.jsonc --env staging
pnpm exec wrangler d1 time-travel info maal-staging --config wrangler.jsonc --env staging
pnpm exec wrangler d1 export maal-staging --remote --config wrangler.jsonc --env staging --no-data --output=/absolute/private/path/maal-staging-before-rewrite.sql
node scripts/generate-d1-reset-sql.mjs maal-staging /absolute/private/path/maal-staging-before-rewrite.sql /absolute/private/path/maal-staging-reset.sql
```

Review both private SQL files. The generated file must drop every exported trigger, view, application table,
and `d1_migrations`, while leaving `sqlite_*` and `_cf_*` internal objects alone. Tables drop children first:
each table drops before every table it references, because D1 fails on a child whose parent is already gone.
`pnpm exec vitest run tests/unit/d1-reset-rehearsal-d1.spec.ts` executes the generator's output against the
prototype schemas locally. Stop staging traffic and Stripe
webhook delivery before the reset. Then require the operator to type the database-specific phrase exactly:

```sh
printf '%s\n' 'Type exactly: RESET maal-staging FOR REWRITE LAUNCH'
read -r MAAL_RESET_CONFIRMATION
test "$MAAL_RESET_CONFIRMATION" = 'RESET maal-staging FOR REWRITE LAUNCH' || { unset MAAL_RESET_CONFIRMATION; printf '%s\n' 'Reset cancelled.' >&2; exit 1; }
unset MAAL_RESET_CONFIRMATION
```

Do not continue if that check exits nonzero. Execute the reviewed reset file only after the bookmark, export,
traffic pause, and confirmation are recorded:

```sh
pnpm exec wrangler d1 execute maal-staging --remote --config wrangler.jsonc --env staging --file=/absolute/private/path/maal-staging-reset.sql
pnpm exec wrangler d1 execute maal-staging --remote --config wrangler.jsonc --env staging --command "SELECT COUNT(*) AS application_objects FROM sqlite_schema WHERE type IN ('table', 'view', 'trigger') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'" --json
```

`application_objects` must equal `0`. A missing table, stale `d1_migrations` row, or any other nonzero result
blocks the launch. Apply the fresh migration chain only to that verified empty database:

```sh
pnpm exec wrangler d1 migrations apply maal-staging --remote --config wrangler.jsonc --env staging
pnpm exec wrangler d1 migrations list maal-staging --remote --config wrangler.jsonc --env staging
pnpm exec wrangler d1 execute maal-staging --remote --config wrangler.jsonc --env staging --command "SELECT name FROM d1_migrations ORDER BY id; SELECT (SELECT COUNT(*) FROM units) AS units, (SELECT COUNT(*) FROM unit_aliases) AS unit_aliases, (SELECT COUNT(*) FROM foods) AS foods, (SELECT COUNT(*) FROM food_aliases) AS food_aliases, (SELECT COUNT(*) FROM food_weights) AS food_weights" --json
```

The migration list must be empty afterward. `d1_migrations` must list exactly the `.sql` files in `drizzle/`,
in order, starting with `0000_rewrite_baseline.sql`. The seed counts must be `51` units, `1324`
unit aliases, `488` foods, `12890` food aliases, and `615` food weights. Do not attach raw D1 output
to a public issue because it can contain infrastructure metadata. D1 records applied files in
`d1_migrations`. See [D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/),
[D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/), and
[D1 foreign keys](https://developers.cloudflare.com/d1/sql-api/foreign-keys/).

This destructive reset happens once for the rewrite launch. Every later schema version uses generated,
forward-only migrations against `maal-staging` in place. Never reset it for a routine release, create a
versioned replacement D1, or copy the complete database for an application version.

## 2. Configure WorkOS staging

In the WorkOS **staging** environment:

1. Select the Maal web application and retain its staging Client ID/API key.
2. Configure the staging origin as the application/homepage origin.
3. Register exactly `https://<staging-origin>/api/auth/callback` and make it the default redirect. Do not
   register per-slot callbacks.
4. Confirm the `admin`, `member`, and `child` organization roles exist. The staging proof creator uses `admin`,
   which must have all ten Maal permissions: `households`, `recipes`, `meals`, `check_ins`, and `food_profile`,
   each with `read` and `write`. The proof's second person uses `member`, which must have `recipes` and `meals`,
   each with `read` and `write`. Verify the rest of the member/child mapping against the product role policy.
5. Confirm hosted AuthKit password login is enabled. Passkeys are not a v1 gate.
6. Confirm multi-factor authentication is required. The proof gives each disposable person an authenticator, and
   fails when a password alone signs them in.

### Invitations while sign-up is closed

People let others in with an invite link, which sends a WorkOS invitation by email. Set this in the staging and
in the production environment:

| Dashboard page                          | Setting                | Staging                                 | Production                      |
| --------------------------------------- | ---------------------- | --------------------------------------- | ------------------------------- |
| Applications → the Maal app → Redirects | User invitation URL    | `https://staging.maal.is/invite/accept` | `https://maal.is/invite/accept` |
| Authentication → Features               | Waitlist               | On                                      | On                              |
| Authentication                          | Sign-up                | Off (the waitlist already overrules it) | Off                             |
| Emails → Configuration                  | User invitation emails | On, sent by WorkOS                      | On, sent by WorkOS              |

The invitation URL matters for every invitation, also one from the waitlist or the dashboard. By default it leads
to the WorkOS sign-up page, which returns people without the cookie that Maal's callback asks for. WorkOS sends
100 invitation emails per 24 hours in staging, and in production until billing is set up.

### Plans without a subscription

To give someone the Maal plan without a subscription, add metadata in the WorkOS dashboard, on the
organization (every member of that household) or on the user (that person only):

| Where        | Key          | Value                         | Covers                                   |
| ------------ | ------------ | ----------------------------- | ---------------------------------------- |
| Organization | `maal_grant` | `beta`                        | Every member of that household           |
| User         | `maal_grant` | `beta`                        | That person, in every household          |
| User         | `maal_grant` | `household:<organization ID>` | That person, in the named household only |

`free`, `lifetime`, `employee`, and `reward` work like `beta`. A grant has no end date: remove the metadata to end
it, and the next request to the Worker stops remote service. A new grant reaches a device the next time the
profile opens there, or when the plan page (`/subscribe`) opens. A grant does not cancel or change a Stripe
subscription.

After two refunds within the period to withdraw, a person or household can't start a new plan, and the plan page
asks them to email support. To let someone through, set `maal_refunds_forgiven` on the user who will pay, with
today's date in UTC, such as `2026-12-31`. Refunds up to and including that day then no longer stop them, in any
household. Later ones count again, so nothing has to be removed. A date in the future does nothing until that day.
Ask them to open the plan page again.

WorkOS staging and production have separate keys, users, organizations, redirects, webhooks, and branding;
none are promoted automatically. See [WorkOS environments](https://workos.com/docs/authkit/environments).

## 3. Configure the Stripe test catalog and webhook

In a Stripe sandbox/test mode, create one active Product named `Maal`. Create exactly three active,
per-unit, licensed recurring Prices on it, using the desired currency and amounts:

| Interval | Lookup key        |
| -------- | ----------------- |
| week     | `maal_weekly_v1`  |
| month    | `maal_monthly_v1` |
| year     | `maal_yearly_v1`  |

All three prices grant the same Maal capability. Every trial lasts 30 days at every price
(`MAAL_TRIAL_DAYS`), and a trial set on a Stripe price changes nothing. Maal starts a trial of the monthly
price at onboarding. A household that can still start one is offered it at every price, and paid Checkout
opens only after that.

Create a coupon and promotion code in the Stripe Dashboard for special offers. For a free first year
on the yearly plan, create a 100%-off coupon with duration **Once**, then share its promotion code
with instructions to select the yearly plan in Checkout. Codes apply to new Checkout subscriptions, so
a new household uses one after its trial. A discount stays on a subscription when someone switches plans.

D1's Stripe webhook projection is canonical; do not make a WorkOS entitlement a v1 correctness dependency.
Stripe documents multiple prices and stable lookup keys in
[Manage products and prices](https://docs.stripe.com/products-prices/manage-prices).

Create one **test-mode** webhook endpoint at:

```text
https://<staging-origin>/api/billing/webhook
```

Subscribe only to the events below.

### Stripe webhook events

The staging and production endpoints both subscribe to exactly the events the Worker handles
(`supportedEventTypes` in `src/lib/server/billing/webhook.ts`):

```text
checkout.session.completed
customer.subscription.created
customer.subscription.updated
customer.subscription.deleted
invoice.paid
invoice.payment_succeeded
invoice.payment_failed
refund.failed
```

`refund.failed` means that a refund did not reach the customer and Stripe gave the money back to Maal. It
sends a `RefundFailedError` report. Pay that person another way, because the same refund fails again. See
[Failed refunds](https://docs.stripe.com/refunds#failed-refunds).

### Stripe customer portal

People switch, cancel and withdraw in Maal. The portal is only for payment methods and invoices, so it must
not offer changes that follow other rules. Set this on the default configuration, in the sandbox and in live
mode, under **Settings → Billing → Customer portal**:

| Setting                              | API field                       | Value |
| ------------------------------------ | ------------------------------- | ----- |
| Payment methods                      | `payment_method_update.enabled` | on    |
| Invoice history                      | `invoice_history.enabled`       | on    |
| Cancel subscriptions                 | `subscription_cancel.enabled`   | off   |
| Switch plans, quantities, promotions | `subscription_update.enabled`   | off   |
| Pause subscriptions                  | `subscription_pause.enabled`    | off   |

The fields are those of the
[portal configuration](https://docs.stripe.com/api/customer_portal/configurations/object).

A customer stays the same when someone else takes over the billing. When its invoices name another payer, Maal
opens the portal with a second configuration, without invoice history, and lists the person's own invoices
itself. Maal makes that configuration the first time it needs it, with `maal: without_invoices` in its metadata.
Leave it as it is.

### Check in the sandbox

1. Start a subscription from the plan page in German. Stripe's page is in German, the line about renewal, the
   terms and the right to withdraw is right above the button, its link opens the terms, and the button says
   that you pay ("Zahlen" or alike), not "Abonnieren".
2. Pay, hand the billing over to a second manager, and sign in as them. "Payment and invoices" opens Stripe's
   page at once, without any invoice, and without the name, email, address and phone of the first payer.
3. Let the plan renew with a [test clock](https://docs.stripe.com/billing/testing/test-clocks). "Payment and
   invoices" now lists only the renewal in Maal, and "Payment details" opens Stripe's page.
4. Look up both invoices with the API. `parent.subscription_details.metadata.workosUserId` names the first payer
   on the first one, and the second payer on the renewal.
5. As the first payer of another household, "Payment and invoices" still shows every invoice at Stripe.
6. Add a card during a trial. Write down what Stripe's page says about the price and the date.

### Stripe emails

Under **Settings → Billing → Subscriptions and emails** and **Settings → Customer emails**, turn on the emails
for successful payments, refunds and canceled subscriptions. Maal sends no email itself, and someone who
withdraws has a right to a confirmation they can keep. The app lets them save one, and these emails come on top.

Retain the staging endpoint's test `whsec_` secret. Stripe can duplicate events and does not guarantee
delivery order; the D1 projection uses event IDs for idempotency and event creation time to reject stale
projections. See
[Stripe webhooks](https://docs.stripe.com/webhooks?lang=node) and
[Stripe Billing testing](https://docs.stripe.com/billing/testing).

## 4. Install Worker secrets and deploy

Generate independent high-entropy values for `WORKOS_COOKIE_PASSWORD` (at least 32 characters) and
`BILLING_MAINTENANCE_SECRET`. Put the following values into the staging Worker interactively; never add them
to `vars` or paste them into a command line:

```text
WORKOS_API_KEY
WORKOS_CLIENT_ID
WORKOS_COOKIE_PASSWORD
STRIPE_SECRET_KEY
STRIPE_WEBHOOK_SECRET
STRIPE_PRODUCT_ID
BILLING_MAINTENANCE_SECRET
```

Changing `WORKOS_COOKIE_PASSWORD` later signs everyone out, so do that only on purpose.

Repeat this command for each name, supplying the value only at Wrangler's prompt:

```sh
pnpm exec wrangler secret put <NAME> --config wrangler.jsonc --env staging
```

Build first, dry-run the exact artifact, then deploy the staging environment:

```sh
pnpm build
pnpm exec wrangler deploy --dry-run --config wrangler.jsonc --env staging
pnpm exec wrangler deploy --config wrangler.jsonc --env staging
pnpm exec wrangler deployments list --config wrangler.jsonc --env staging
```

Record the candidate commit, deployment label, active Worker version, D1 Time Travel bookmark, WorkOS mode
(`staging`), and Stripe mode (`test`) in the private change record. Never record their IDs in GitHub.

## 5. Observe the candidate

Cloudflare Cron Triggers run in UTC and can take up to 15 minutes to propagate. The deployed configuration
must show `17 3 * * *`; do not create a second dashboard-managed trigger. See
[Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/).

Open a JSON log tail during smoke/proof traffic:

```sh
pnpm exec wrangler tail --format json --config wrangler.jsonc --env staging
```

Expected maintenance records are `maintenance_completed` with non-negative counts. Any
`maintenance_failed`, uncaught exception, webhook signature error, D1 error, WorkOS error, or sustained 5xx
rate blocks the cutover. Check Workers Logs and traces for the proof window, D1 query/error telemetry, Stripe
webhook deliveries/retries, and WorkOS API errors. Do not copy request headers, cookies, raw webhook bodies,
or provider objects into evidence. Wrangler configuration is the source of truth for observability and
triggers; see [Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/).

For the free-use gate, the staging-only Worker probe marks every traced response with whether its D1 binding
was opened. It also logs a `staging_proof_request` event to Workers Logs carrying only the deployment label
(`proofLabel`), the run label (`proofRun`), the route class (`auth`, `billing`, `admin`, or `content`), and
that boolean. The run starts with a canary `GET /api/auth-slots/<random>/`, which the probe must mark as not
opening D1. A disabled probe therefore fails the run instead of looking like one that never reached the Worker.
The browser requires the response marker on every same-origin API/MCP call. Only explicit
billing-status and household-admin calls may open D1; auth and content routes must not, and any content API
call fails even if it did not open D1. `proof:staging live` then checks the same rule in Workers Logs (see
step 6). Production must not define `MAAL_PROOF_TELEMETRY`.

## 6. Run the guarded proof

Load the following values from a private mode-`0600` operator environment outside the repository. The proof
needs the same staging/test provider values to create and verify disposable fixtures. Do not echo the file or
run with shell tracing enabled.

```text
MAAL_STAGING_PROOF_CONFIRM=create-and-remove-disposable-staging-fixtures
MAAL_STAGING_BASE_URL=https://staging.maal.is
MAAL_STAGING_DEPLOYMENT_LABEL=<non-secret-candidate-label>
MAAL_STAGING_DATABASE_NAME=maal-staging
CLOUDFLARE_ACCOUNT_ID=<mia.cx-account-id>
MAAL_STAGING_FIXTURE_FILE=/absolute/private/path/maal-staging-fixtures.json
MAAL_STAGING_EVIDENCE_FILE=/absolute/private/path/maal-staging-evidence.json
WORKOS_API_KEY=<WorkOS-staging-key>
WORKOS_CLIENT_ID=<WorkOS-staging-client>
WORKOS_COOKIE_PASSWORD=<staging-cookie-key>
STRIPE_SECRET_KEY=<Stripe-test-key>
STRIPE_WEBHOOK_SECRET=<Stripe-test-endpoint-secret>
STRIPE_PRODUCT_ID=<Stripe-test-Maal-product>
BILLING_MAINTENANCE_SECRET=<staging-maintenance-secret>
```

Run in order:

```sh
pnpm proof:staging preflight
pnpm proof:staging contracts
pnpm proof:staging live
```

The live command asserts the exact stable callback before creating fixtures and fails closed while attempting
provider cleanup. Do not waive or hand-edit the result. When a check fails, the command names the step and the
check. Errors from WorkOS, Stripe, and Cloudflare show only their type.

The runtime step creates two people in one household and deletes both again. It needs, besides the settings
above:

- a Wrangler login, or a `CLOUDFLARE_API_TOKEN`, that may change D1 and R2. The proof uploads one picture, and
  clean-up deletes its file;
- Chromium, for the sign-in of the assistants;
- the public descriptions of Claude on `claude.ai`, which the Worker reads.

It connects two assistants that sign in, on the official MCP client. One registers itself, as ChatGPT can, gets
read-only access, is refused a write, and disconnects itself. The other uses Claude Code's own description,
gets full access, writes a meal, renews its access, and is disconnected in Settings. For the Claude apps it only
checks that the Worker accepts their description, because they return to `claude.ai`. This takes 4 of the 20
connection requests a minute that one network gets.

The purge step calls the same maintenance route as the nightly job. It also purges any other household on
staging whose 30 days are over, as the next night would.

The free-use step tags its requests with a fresh run label, then queries the Workers Observability telemetry
API ([Run a query](https://developers.cloudflare.com/api/resources/workers/subresources/observability/subresources/telemetry/methods/query/))
for that run's `staging_proof_request` events. It polls for up to three minutes while Workers Logs ingests
the run, and fails when the log holds fewer events than the browser saw traced responses or when any auth
or content event opened D1. The query authenticates with `CLOUDFLARE_API_TOKEN` when it is set, otherwise
with the Wrangler login. That login needs Workers Observability access, which `pnpm exec wrangler login`
requests from Wrangler 4.113 on; a token needs the Workers Observability permission. The command checks this
access before it creates any fixture. The evidence records only counts under `gates.freeUseLogs`: events
seen, D1 opens on content, auth, and billing/admin routes, and poll attempts. It never records log lines.

The deployed auth-slot step runs all five `playwright.auth-slots.config.ts` projects, two of them on WebKit.
On a host that cannot launch WebKit, run `pnpm proof:staging live --skip-webkit` instead. It skips only the
WebKit projects and records them in the evidence under `gates.retainedSlots.deployedRoute`
(`skippedProjects`, `skipReason`). None of these projects counts toward #70's native matrix.

The gates prove:

- direct WorkOS, hosted AuthKit, and deployed retained-slot behavior using existing auth proofs;
- one Product/three Prices, trial, cash refund, WorkOS organization metadata, and provider cleanup using the
  existing billing-service proof;
- switching plans in a trial and after it, cancelling and undoing that, and a withdrawal that pays everything back;
- deployed duplicate/out-of-order webhooks, the trial of a new household, paid sync/D1 convergence, lapse
  denial, a plan granted from WorkOS and its end, resubscribe recovery, read-only MCP denial, stateless MCP
  discovery/write, key revocation on the next request, household deletion/recovery, retention purge, and
  zero-remnant cleanup;
- sync between two devices of one person and between two members of a household: a change each way, two edits at
  once, a deletion, and a picture that a member sees only once the household plans its recipe;
- assistants that sign in: discovery, both ways to identify a client, sign-in, consent, tokens, a read and a
  write, a refused write, renewal, and an end from either side;
- a local-only recipe created offline and reopened online while every same-origin API/MCP call is checked
  against an explicit auth/billing/admin allowlist, and Workers Logs shows no D1 open on any auth or content
  route for that run;
- focused unit contracts plus the complete D1 migration/schema contract.

MCP uses the stateless `2026-07-28` request model and `server/discover`; the current protocol removes transport
sessions and makes each HTTP request self-contained. See the
[MCP 2026-07-28 release](https://blog.modelcontextprotocol.io/posts/2026-07-28/).

## 7. Cleanup and evidence

Successful proof output must report all booleans true and all remnant counts zero. Confirm separately:

- the disposable WorkOS users and organization no longer resolve;
- the disposable Stripe customer is deleted, its subscriptions are canceled, Checkout sessions are expired,
  disposable catalog objects are inactive/detached, and the immutable successful test refund remains only as
  the provider's financial audit artifact;
- D1 has no row tied to the private fixture IDs, in any table;
- R2 has no file of a proof picture.

The harness performs and verifies those checks. `scripts/lib/staging-fixture-rows.mjs` lists the rows it deletes,
each by an ID or name the run made. A test fails when a new table is missing there. If it reports an interrupted cleanup, keep the private ledger
and rerun:

```sh
pnpm proof:staging:cleanup
```

Do not delete the ledger manually until cleanup passes. If provider cleanup cannot be completed, stop the
cutover and give the private ledger—not its contents—to an authorized operator. Store only the sanitized
evidence file with the release record. Remove the private operator environment, fixture ledger, and raw logs
when the staging investigation is over.

## 8. Rollback-forward

Prefer a new compatible Worker deployment and a forward-only corrective D1 migration. Never edit or delete an
already-applied migration. If only Worker code is bad and the schema remains backward-compatible, immediately
activate the previous version:

```sh
pnpm exec wrangler rollback --config wrangler.jsonc --env staging
```

Then fix forward, rebuild, dry-run, deploy, and rerun all gates. Cloudflare notes that Worker rollback creates
a new active deployment immediately; see [Wrangler Worker commands](https://developers.cloudflare.com/workers/wrangler/commands/workers/).

D1 Time Travel restore is destructive, overwrites the database, and cancels in-flight queries. Use it only
after stopping staging traffic and Stripe webhook delivery, recording the current bookmark, and confirming a
forward migration cannot recover the data. Restore the pre-migration bookmark interactively, deploy code
compatible with that restored schema, resume provider delivery, and rerun the migration and complete proof.
The restore command returns a bookmark that can undo the restore; retain both in the private incident record.

## 9. Production handoff

Production keeps separate provider objects from staging and uses the existing `maal` Worker and `maal-prod` D1:

1. Obtain a fully passing sanitized staging proof.
2. Set `CLOUDFLARE_ACCOUNT_ID` and confirm `wrangler.jsonc` matches the candidate commit and its
   `--env production` resolves Worker `maal`, D1 `maal-prod`, and the existing R2 bucket
   `maal-production-ugc` without public access. Keep raw resource IDs only in the private operations record.
3. Stop production traffic, scheduled work, and Stripe webhook delivery. Inspect the database, capture its
   Time Travel bookmark, export its schema, and generate the private reset file:

   ```sh
   pnpm exec wrangler d1 info maal-prod --config wrangler.jsonc --env production
   pnpm exec wrangler d1 migrations list maal-prod --remote --config wrangler.jsonc --env production
   pnpm exec wrangler d1 time-travel info maal-prod --config wrangler.jsonc --env production
   pnpm exec wrangler d1 export maal-prod --remote --config wrangler.jsonc --env production --no-data --output=/absolute/private/path/maal-prod-before-rewrite.sql
   node scripts/generate-d1-reset-sql.mjs maal-prod /absolute/private/path/maal-prod-before-rewrite.sql /absolute/private/path/maal-prod-reset.sql
   ```

   Review both SQL files and record the bookmark. Require the production-specific confirmation before the
   one-time rewrite reset:

   ```sh
   printf '%s\n' 'Type exactly: RESET maal-prod FOR REWRITE LAUNCH'
   read -r MAAL_RESET_CONFIRMATION
   test "$MAAL_RESET_CONFIRMATION" = 'RESET maal-prod FOR REWRITE LAUNCH' || { unset MAAL_RESET_CONFIRMATION; printf '%s\n' 'Reset cancelled.' >&2; exit 1; }
   unset MAAL_RESET_CONFIRMATION
   pnpm exec wrangler d1 execute maal-prod --remote --config wrangler.jsonc --env production --file=/absolute/private/path/maal-prod-reset.sql
   pnpm exec wrangler d1 execute maal-prod --remote --config wrangler.jsonc --env production --command "SELECT COUNT(*) AS application_objects FROM sqlite_schema WHERE type IN ('table', 'view', 'trigger') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'" --json
   ```

   Stop if the explicit confirmation fails or `application_objects` is not `0`. Apply and verify the fresh
   chain only after the empty check:

   ```sh
   pnpm exec wrangler d1 migrations apply maal-prod --remote --config wrangler.jsonc --env production
   pnpm exec wrangler d1 migrations list maal-prod --remote --config wrangler.jsonc --env production
   pnpm exec wrangler d1 execute maal-prod --remote --config wrangler.jsonc --env production --command "SELECT name FROM d1_migrations ORDER BY id; SELECT (SELECT COUNT(*) FROM units) AS units, (SELECT COUNT(*) FROM unit_aliases) AS unit_aliases, (SELECT COUNT(*) FROM foods) AS foods, (SELECT COUNT(*) FROM food_aliases) AS food_aliases, (SELECT COUNT(*) FROM food_weights) AS food_weights" --json
   ```

4. Confirm the WorkOS application redirects, roles/permissions, branding, production API key, and Client ID.
5. Confirm one live Stripe `Maal` Product, its three live Prices with the exact lookup keys, and a live webhook
   endpoint subscribed only to the [Stripe webhook events](#stripe-webhook-events). Keep its independent live
   signing secret.
6. Generate independent production cookie and maintenance secrets. Never reuse staging values.
7. Build, dry-run, deploy, observe, and run non-mutating smoke checks. The staging harness intentionally refuses
   production provider keys and must not be weakened or pointed at production.
8. Attach the sanitized staging evidence and the #70 native-browser evidence to the release decision. Keep
   infrastructure IDs and provider object IDs only in the private operations record.

The reset is exclusive to the rewrite launch. Future production versions inspect, bookmark, and apply
forward-only generated migrations against the same `maal-prod`. They never reset routine releases, create a
replacement D1, or create a versioned production Worker.

Cut over traffic only when every staging gate passes, cleanup is verified, scheduled maintenance is
observable, and an operator has rehearsed rollback-forward.
