# Maal local-first rewrite specification

Status: implementation-driving v1 specification

Prototype authority: `main` at `74a12ec38f6c297d1a6adbf596234c45212bac11`

Prototype UI authority: the same commit's product routes, components, design tokens, and interaction modules

Decision record: [`../wayfinder/local-first-rewrite/map.md`](../wayfinder/local-first-rewrite/map.md)

## 1. Product and system boundary

Maal is a complete local meal-planning application. Recipes, meals, focused check-ins, taxonomy, preferences,
multiple real local profiles, and file import/export work without a subscription. One household-level **Maal**
plan adds every server-backed feature: D1 synchronization, cross-device household collaboration, MCP, and
future remote compute or integrations.

V1 includes profiles, recipes, meals, households, custom invite codes, import/export, focused check-ins,
uploaded pictures, the implemented taxonomy and preferences, billing, sync, MCP, and PWA behavior. It excludes
groceries, pantry, anonymous profiles, passkeys, external grocery integrations, bring-your-own storage,
alternate identity providers, prototype-data migration, and marketing work.

Portable file import/export is free and local. Importing a recipe from a remote URL is an existing core Maal
feature, not a future grocery integration; because fetching and parsing arbitrary sites requires Maal's Worker,
it is rate-limited and included in the one paid Maal plan.

The locked stack is SvelteKit, Effect Schema, Dexie/IndexedDB, Cloudflare Workers, D1/Drizzle, WorkOS, Stripe,
the Agents SDK stateless MCP handler, Vitest, and Playwright.

### 1.1 Preserve the finished product UI

This is a data-architecture rewrite, not a product redesign. Every in-scope product surface already implemented
at the prototype authority commit is carried forward with the same information architecture, visual system,
responsive layouts, copy, accessibility behavior, and interactions. Implementers replace server-backed stores
and route data at their seams with Dexie commands and live queries; they do not recreate or reinterpret the UI.

In particular, the dashboard slice reuses `src/lib/interaction/scroll-sdk.ts`, the complete
`src/lib/components/dashboard/*schedule*` family, its drag/drop and keyboard interactions, the calendar and
range-calendar primitives, and their existing tests. Calendar modes, continuous scrolling, retargetable
animation, prepend-position preservation, fast-scroll overlays, meal-pool behavior, and responsive views are
release behavior. Equivalent-looking replacements do not satisfy this requirement.

## 2. Runtime architecture

```mermaid
flowchart LR
    UI[Svelte UI] -->|live query| DX[(one device Dexie)]
    UI -->|typed local command| CMD[client domain adapter]
    CMD -->|one transaction| DX
    CMD -->|same transaction| OB[Dexie outbox]
    OB --> SC[foreground sync coordinator]
    SC -->|paid scopes only| W[Cloudflare Worker]
    W --> D1[(D1)]
    D1 -->|ordered changes| SC
    SC -->|decoded transaction| DX
    SW[service worker] -->|shell and static assets only| UI
```

- Dexie is the only domain source observed by authenticated UI. HTTP results are decoded and committed to
  Dexie before they become visible.
- A client command validates with Effect Schema and atomically writes the aggregate, conflict clock, and
  outbox mutation. Network availability never decides whether a local command succeeds.
- The foreground, profile-scoped coordinator is the v1 correctness path. The service worker is not a fake
  local server and is not between the UI and Dexie.
- The service worker owns application-shell caching, offline navigation, and coordinated updates. Optional
  background sync may later call the same coordinator protocol, but correctness cannot depend on it.
- The Worker authenticates every remote operation, authorizes current WorkOS membership and Maal capability,
  then touches D1. No browser connects to D1 directly.
- Routine free content use performs no Worker or D1 requests. Explicit authentication, billing, and custom
  household-invite administration are permitted remote actions for free users.

### 2.1 Cloudflare resource identity

Cloudflare resource names describe the environment and never include an application or schema version:

| Environment | Worker         | D1             | R2                    |
| ----------- | -------------- | -------------- | --------------------- |
| Local       | `maal-local`   | `maal-local`   | `maal-local-ugc`      |
| Staging     | `maal-staging` | `maal-staging` | `maal-staging-ugc`    |
| Production  | `maal`         | `maal-prod`    | `maal-production-ugc` |

The buckets hold user-generated content: anything people upload, each kind under its own prefix. Recipe photos
are under `pictures/`, and profile images, banners or files can follow. A deploy fails while its R2 bucket does
not exist. The buckets have no public address: only the Worker reads them.

The tracked Wrangler configuration retains the existing staging and production D1 IDs. Future application and
schema versions migrate these databases in place through the committed forward-only migration chain. They do
not create a replacement D1, copy all records to a release-named database, or rename the production Worker.
The `maal-v2:<environment>` Dexie name and versioned service-worker cache names are browser-local schema/cache
names. They do not identify Cloudflare resources.

## 3. Shared contract conventions

Effect Schema is authoritative at Dexie, D1 mapping, HTTP, import/export, service-worker message, WorkOS,
Stripe, and MCP boundaries. Writers emit the current version; readers support every non-destructively retained
version. Network envelopes support the current and previous protocol version during rollout.

| Contract          | Rule                                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------------------- |
| `DomainId`        | Client-generated UUIDv7. WorkOS user, organization, and membership IDs remain WorkOS IDs.                     |
| `UtcInstant`      | RFC 3339 UTC instant ending in `Z`. Reconciliation never uses a timezone-local timestamp.                     |
| `LocalDate`       | `YYYY-MM-DD`, interpreted in the household timezone.                                                          |
| `LocalTime`       | `HH:mm` or `HH:mm:ss`, interpreted in the household timezone.                                                 |
| `Locale`          | BCP 47 string.                                                                                                |
| `TimeZone`        | IANA timezone identifier.                                                                                     |
| `Confidence`      | Real number in inclusive range `[0, 1]`.                                                                      |
| `Position`        | Non-negative integer, unique within the owning ordered collection.                                            |
| Optional pair     | Composite unit IDs are both null or both non-null.                                                            |
| Mutable aggregate | `schemaVersion`, `revision`, `createdAt`, `updatedAt`, nullable `deletedAt`, and per-conflict-group clocks.   |
| Conflict clock    | `{ occurredAt, originDeviceId, mutationId }`; `occurredAt` is when the domain edit happened, not upload time. |

Every local and remote error is a tagged Effect error. Payload contents, recipes, PINs, tokens, raw MCP keys,
and mutation bodies must never be logged.

## 4. Identity, profiles, and households

### 4.1 Real users and device-local profiles

A local profile belongs to one real WorkOS user. One browser installation uses one shared database; records
retain user and household ownership fields. Switching profiles changes `uiState.activeProfileId` only and
does not sign another person out.

Each authenticated profile has a random 128-bit auth-slot ID and a distinct path-scoped, host-only,
`Secure; HttpOnly; SameSite=Lax` sealed WorkOS session cookie at `/api/auth-slots/<slot>/`. Dexie stores the
slot ID and safe status projection, never access tokens, refresh tokens, sealed sessions, or cookie keys.
V1 supports eight authenticated slots; signed-out offline profiles do not count.

Hosted AuthKit is tested first for adding a second user without replacing the first session. If it fails,
Maal hosts the login UI and uses documented WorkOS password, Magic Auth, OAuth, and SSO APIs. Both paths produce
the same auth-slot interface. Passkeys are deferred.

A profile PIN is a casual UI gate, not encryption. It never suspends background synchronization for that
profile. A forgotten PIN requires online WorkOS reauthentication. Session expiry marks the profile
`reauthRequired` but leaves all local data usable.

### 4.2 WorkOS authority and cached permissions

Maal has its own WorkOS project, with its own staging and production environments. It stays out of the shared
mia.cx directory that Vesta and other mia.cx products sign in through
([vesta ADR 0001](https://github.com/vesta-cx/vesta/blob/main/docs/adr/0001-shared-mia-cx-identity.md)).
Maal's organizations are households with family roles, so its users, organizations, roles, and unprefixed
permission strings never mix with a workspace product's tenants. Every Maal Worker uses keys from Maal's
project only, and staging uses Maal's staging environment.

WorkOS is authoritative for users, organizations, memberships, roles, and permissions. D1 and Dexie contain
verified projections. Offline commands enforce the last verified projection. If a profile was removed while
offline, the next remote denial stops sync, quarantines its outbox for that household, and detaches the local
snapshot.

Preserve the prototype roles `admin`, `member`, and `child` and permission strings including
`households:write`, `recipes:read`, `recipes:write`, `meals:read`, and `meals:write`, with legacy permission
mapping only during migration. Server authorization uses permissions, not a trusted client role slug.

Changing a household's meals, check-ins, and the foods and units it keeps takes `meals:write`; everything else
in it takes `households:write`. The Worker and the device decide by the same function. A device refuses the
command and hides its controls. When the Worker refuses a push because the role changed meanwhile, the device
fetches the Worker's version with a bootstrap, drops those changes with a notice (§8.6), takes that permission
off its membership projection, and keeps syncing. A record the Worker lacks goes only when a refused change
created it: one restored from a backup stays.

Personal data needs no household permission, on the device or at the Worker. An active membership of any
household with a plan or grant lets a person sync their own recipes, preferences, and submitted foods and
units, whatever their role there. Without a plan or grant, nothing syncs.

### 4.3 Sign-out, removal, membership loss, and deletion

- **Switch profile:** local UI state only.
- **Sign out:** revoke exactly that auth slot and keep the offline profile/data.
- **Remove from this device:** confirm, offer export, revoke the slot, remove private recipes/preferences and
  all pending mutations owned by that profile. Shared household aggregates remain if another local member can
  access them. The versions of a removed recipe that a remaining household's live recipe-following meal
  follows stay (§5.2), so the meal keeps showing them, offline and in free use too. Names, email addresses and
  picture links of people stay only when a remaining profile shares a household with them, or a meal or
  check-in there names them.
- **Member leaves or is revoked:** the household's recipe-following meals of the leaver's recipes become
  meal copies of the version each shows, so a household only ever follows its current members' recipes.
  The Worker writes the copies in the same D1 batch that ends the membership, guarded so that a household
  write committing in between makes it read again, and household sync sends them to the remaining
  members. An edit the leaver made offline before leaving but uploaded after does not reach the copies.
  The batch also shares the pictures the copies show, so the remaining members keep seeing them, also when the
  leaver's device uploads one only later (§7.6).
  A departure ends one exact membership. The batch writes nothing unless that membership is still the one it
  read and the household is still there, no live meal there follows the leaver's recipes any more, and every
  copy is whole. Someone who joined again has a new membership, which an older departure leaves alone. A
  member refresh changes nobody who joined or left after it asked WorkOS for the list.
  A departure never waits for content. The copy shows, in this order, the version the meal resolves to without
  the check-ins whose version D1 lacks, the newest version there is, or the recipe itself. When D1 has none of
  these, the meal keeps its place in the plan without a recipe, with the last title it had itself, or “Meal”.
  An answer from WorkOS can arrive after the membership changed. Every write to a membership raises its
  `revision`. The Worker reads the stored ones before it asks WorkOS, and leaves alone what changed since. An
  answer with a new membership ID means that the person left and joined again, so the stored membership ends
  first, with its copies. Someone can also be removed outside Maal, in WorkOS itself. Before the Worker takes a
  sync push or backfill, or runs an MCP tool that writes, it ends every stored membership of that person that a complete WorkOS answer leaves
  out, so nothing they send reaches that household. When WorkOS doesn't answer, the request fails and nothing
  ends.
  The device follows the same rule when it refreshes a profile in the background: a household, plan, grant, or
  scheduled account deletion that changed on the device since it asked is newer than the answer, and stays.
- **Membership revoked on this device:** retain a read-only detached snapshot. It can be exported or
  explicitly forked with new IDs; it never uploads under the former household identity. When a local
  profile's membership ends, the device copies that household's meals of the profile's recipes, locally
  only. Once no local profile is an active member, the household is a detached snapshot and every one of
  its recipe-following meals becomes a meal copy of the version it shows, so it never changes with its
  recipes. A fork's check-ins on meal copies pin nothing.
  While another local profile is an active member, the live household stays with that member, and the removed
  person gets a frozen, local-only copy under new IDs: meals, check-ins, appliances, settings, and preferences,
  plus the foods, units, and names in review these use. Those catalog copies have no submitter, so they never
  sync. A recipe-following meal that cannot become a copy, because its version is missing or damaged, keeps
  following in the frozen copy when the recipe is the removed person's own, and is left out otherwise. The same
  happens to a snapshot from before, once a member signs in on the device. When the person becomes a member
  again, their frozen copy is deleted and they see the live household.
- **Delete household:** end every open Maal plan Stripe has for it first, also one that was just bought and
  that D1 doesn't know yet, then enter 30-day recoverable
  deletion. Unused time is not paid back, unless the payer could still withdraw (§7.3). A checkout that
  completes after that is ended and paid back when its webhook arrives. Remote access stops immediately.
  Recovery does not recreate a subscription. Final purge removes household content and the WorkOS organization while retaining only required financial/idempotency audit identifiers. Recipes,
  other households' meals, and preferences that name its foods or units stay as they are (§5.5), and so does
  one that a device changed or made before. A recipe that was saved from the household forgets that with an
  ordinary server change, so its devices hear of it. When that can't be written, only its row forgets it. A
  purge deletes a limited number of rows a night, and goes on the next night.
- **Delete account:** someone who pays for a household cancels or transfers billing first, and the only admin
  of other members appoints another. The account then enters 30-day recoverable deletion. Only its
  `account_deletion_requests` row changes, so a restore brings back everything. Every authenticated route
  except restore and sign-out refuses the account, and so does MCP. A device that syncs or signs in gets
  `account_deletion_pending` with the deadline, stops syncing, and says why. An admin being deleted doesn't
  count as a household's remaining admin, and can't receive billing. A member being deleted still counts as
  someone who needs one, because they can restore their account. The request holds the membership lock of each
  household, so two admins can't each count on the other to stay.
  The nightly purge claims the row at the deadline and then, each step safe to repeat, deletes the person's
  Stripe customers and WorkOS user, leaves their households, deletes their own rows, and ends with one batch
  that deletes the `users` row and the request. Leaving copies meals as when a member leaves, deletes the
  person's check-ins, and replaces the household's change log with a new floor, because changes other
  members have not pulled name the person. Every device of that household then bootstraps. A household left
  without members goes to the household purge. Their catalog rows in review go too, unless another person's
  record or a remaining household uses them. Rows that stay lose their submitter. Afterwards only
  `billing_audit_events` that say who paid, and `household_deletion_requests` with a canceled subscription,
  still hold the user ID, until 7 years after the year they were made (§7.3).
  A cancelled plan that other members still use runs until its paid period ends. Until then its Stripe
  customer stays, without the name, email, address, phone, payment methods or user ID. The nightly maintenance
  deletes it once Stripe ended the plan. No checkout uses that customer again.

## 5. Domain aggregate schemas

The following fields are the v1 Effect-domain fields. D1 uses snake case; Dexie and wire contracts use camel
case. Prototype fields are preserved unless this document explicitly changes them.

### 5.1 User and household

`UserProfile`: `workosUserId`, `locale`, nullable `timezone`, `createdAt`, `updatedAt`. Prototype trial columns
move to dedicated trial claims.

`Household`: `householdId` (WorkOS organization ID), `locale`, nullable `timezone`, `weekStartsOn` (0, Sunday,
to 6), `defaultPlannedYield`, nullable `preferredDinnerTime`, `stalenessThresholdMinutes`, nullable `createdByUserId`,
`createdAt`, `updatedAt`. `stalenessThresholdMinutes` is an integer from 1 to 10,080 and defaults to 180
(3 hours); §8.5 defines what it governs. A household record or envelope without the field decodes to the
default.

`HouseholdAppliance`: `id`, `householdId`, `appliance`, `available`, nullable `notes`, `createdAt`, `updatedAt`.
Appliance is one of `oven`, `stovetop`, `microwave`, `air_fryer`, `slow_cooker`, `rice_cooker`, `blender`,
`food_processor`, or `grill`; `(householdId, appliance)` is unique.

`HouseholdInvite`: `id`, `householdId`, `codeHash`, nullable `createdByUserId`, `roleSlug`, nullable `maxUses`,
`usesCount`, `expiresAt`, nullable `revokedAt`, `createdAt`. Raw 12-character codes are shown/shared but never
stored. Defaults are role `member`, seven days, optional 1–100 uses; expiry choices are 1, 7, and 30 days.
Consumption and WorkOS membership creation are a serialized, compensating operation.

### 5.2 Recipe

`Recipe` header fields:

- identity: `id`, `ownerUserId`, nullable `savedFromHouseholdId`;
- presentation: `title`, nullable `description`, nullable `imageUrl`;
- timing/yield: nullable `prepTimeMinutes`, `cookTimeMinutes`, `totalTimeMinutes`, numeric `yield`,
  `sourceYieldText`, and `sourceClaimedMinutes`;
- provenance: nullable `sourceDatePublished`, `sourceDateModified`, `sourceLanguage`, `sourceUrl`,
  `sourceSiteName`, `sourceAuthorName`, `sourcePublisherName`, `sourceIsBasedOnUrl`, `sourceHtmlHash`,
  `sourceRatingValue`, `sourceRatingCount`, `sourceReviewCount`; required `sourceImportedAt`;
- quality: nullable `parseConfidence`, `ingredientConfidence`, `instructionConfidence`,
  `nutritionConfidence`;
- user state: nullable `userNotes`, `deletedAt`; plus common revision/timestamps and conflict clocks.

Recipe conflict groups are `header`, `ingredients`, `instructions`, `appliances`, `classifications`, `media`,
`nutrition`, and `deletion`. Each complete sidecar collection is replaced atomically.

`RecipeIngredient`: `id`, `lineIndex`, `originalText`, nullable `sourceAmountText`, `sourceUnitLabel`;
required `sourceFoodLabel`; nullable `foodId`, `quantity`, `quantityMax`, `unitId`, `baseUnitId`; `optional`,
`confidence`, `createdAt`. The source fields keep the recipe's own words. `quantity` is the amount in
`unitId`, never converted, and `quantityMax` ends a range ("2–3 cups"), so it needs a smaller `quantity`.
`(recipeId, lineIndex)` is unique, and `unitId` and its family `baseUnitId` are paired. Deleting a food or
unit nulls the references and keeps the source text.

`RecipeInstruction`: `id`, `stepIndex`, nullable `sectionName`, `text`, nullable `durationMinutes`, nullable
`confidence`, `createdAt`, `updatedAt`. `(recipeId, stepIndex)` is unique.

`InstructionEvent`: `id`, `kind`, nullable `appliance`, required `sourceText`, nullable `value`, `unitId`,
`baseValue`, `baseUnitId`, required `confidence`, `createdAt`. Kinds are `temperature`, `duration`, `appliance`,
and `action`. Appliance events require only `appliance`; temperature/duration require value and both unit
pairs; action requires none of those payload fields.

`ApplianceRequirement`: `id`, `appliance`, `required`, `source`, `confidence`, nullable `notes`, `createdAt`,
`updatedAt`. Source is `schema_org`, `instruction_heuristic`, or `user`; appliance is unique within the recipe.

`Classification`: `id`, `kind`, `value`, `normalizedValue`, nullable `schemaOrgValue`, `locale`, `confidence`,
`createdAt`. Kind is `category`, `cuisine`, `keyword`, or `diet`; `(kind, normalizedValue, locale)` is unique
within the recipe.

`Media`: `id`, `kind`, `position`, nullable `url`, `contentUrl`, `embedUrl`, `thumbnailUrl`, `name`, `caption`,
`createdAt`. Kind is `image` or `video`; at least one URL form is required. Media rows hold URLs only.

**Picture.** `imageUrl` holds the one picture a recipe or meal shows, as one of three kinds:

- `maal-icon:<id>`: a drawing from Maal's own set, which ships with the app;
- `maal-image:<id>`: an upload;
- anything else: a link to a picture on another website.

It syncs in the `header` group like any other field, and a meal copy takes it along. A drawing, link, or upload
that can't be shown leaves the design for recipes without a picture.

An upload is a UUIDv7 and a file, and it never changes: a new photo gets a new ID. In place of random bits, the
ID holds a hash of the owner's user ID and the file, so it names one file of one person. The device draws the photo
again before it stores it, with a longest side of at most 1,600 px, as WebP at quality 80. Safari can't write
WebP, so it stores a JPEG at the same quality. Drawing it again removes the location and every other piece of
metadata, and the device, the archive reader, and the Worker all refuse a file that has any. A file the browser
can't read as an image is refused, and a full device fails like any other local command (§6). Saving a recipe
never waits for its photo: the photo follows as a change of the picture alone, unless the picture was chosen
again or changed since. Until then `meta` keeps the chosen file, and the next start goes on with it.

`NutritionFact`: `id`, `nutrient`, `schemaOrgProperty`, `originalText`, nullable `amount`, `unitId`,
`baseAmount`, `baseUnitId`, required `locale`, `confidence`, `createdAt`, `updatedAt`. Nutrient is `calories`,
`carbohydrate`, `cholesterol`, `fat`, `fiber`, `protein`, `saturated_fat`, `serving_size`, `sodium`, `sugar`,
`trans_fat`, `unsaturated_fat`, or `other`. `(recipeId, schemaOrgProperty)` is unique and units are paired.

Deleted recipe content is recoverable for 30 days. Restore clears the tombstone through a new mutation.
Permanent deletion or expiry purges content and retains a minimal sync tombstone for one year. A recent edit
from another device also brings a deleted recipe back (§8.5).
When a device empties its bin after the 30 days, the Worker purges the recipe only when nobody used it since
it went in: it is in D1's bin since that same moment, or D1 never heard of the bin and has had no change since.
One that was restored, moved to the bin again later, or changed meanwhile stays, and comes back on that device.

Deleting or purging a recipe changes no meal. Its recipe-following meals keep showing its versions, so no
meal loses its content.

**Recipe versions.** `RecipeVersion`: `id`, `recipeId`, `ownerUserId`, `effectiveAt`, nullable `recipe`, and
the common fields, with `deletedAt` always null. `recipe` is the complete recipe aggregate as of the version;
null marks a deletion. A version is immutable: nothing changes it after it is written, and it syncs
insert-only in its owner's user audience, so versions never conflict.

- **When.** The owner's device adds a content version in the same transaction as each recipe change that
  changes what a meal shows: create, edit, URL or archive import, and imported-candidate update. Deleting a
  live recipe, to the bin or straight to purge, adds a deletion marker. Restore, purge from the bin, and other
  changes add nothing. A recipe stored before versions existed gets its first version, effective at its
  `updatedAt`, when its owner plans it.
- **Effective time.** `effectiveAt` is the change's `occurredAt`: when the owner made the change, on the
  device they used. It is written once and syncs with the version, so every device resolves a meal from the
  same stored instant, whatever its own clock says. It is event time, not arrival time (§8.2): an edit made
  offline at noon applies to that evening's dinner even when it syncs the next day. The Worker's commit time
  would date that edit a day late, and would change when the version synced. A device with a wrong clock
  misdates only its own versions, as it already misdates its conflict clocks.
- **The newest version matches the recipe.** Concurrent edits from two of the owner's devices merge by
  conflict group (§8.2), so the merged recipe can differ from every version a device wrote. With each
  recipe commit, the Worker compares the recipe's content with its newest content version. When they
  differ, it adds a version of the recipe, effective at the later of its commit time and one millisecond
  after that newest version, in the same D1 batch as the recipe. The batch commits only while no version
  of the recipe was written since the comparison, so a lost response or a retry never leaves the recipe
  without its version. A recipe change from an MCP tool, which sends no version, is versioned by the
  Worker the same way (§7.4), and so is a recipe that comes back from the bin or a purge, when its newest
  version is another one or gone (§8.5).
- **A refused edit leaves no version.** A content version goes by its recipe's tombstone, like the edit it
  belongs to (§8.5). When the Worker refuses it, or a fresh snapshot says that D1 has it no more, the device
  removes it too, without a notice of its own. It waits with that while a meal D1 never had follows the recipe,
  or an unsent check-in names the version, because those can still need it (§8.7).

**Versions are kept while their recipe exists.** The transaction that purges a recipe also deletes its
versions, but only while no meal follows it or names it as provenance. A version that a check-in pins stays
too, but only that one. In D1 that check runs inside
the purge's own batch, so a meal or check-in that commits first keeps what it needs. The nightly maintenance
deletes the versions of a purged recipe in the same way once its last meal is gone, and those a
device uploaded after the purge. A version from the past day waits, because an edit that brings the recipe
back can follow it (§8.5). A device runs the same
check in its purge transaction over the versions it holds, but keeps a version that has not uploaded yet,
such as the purge's own deletion marker, and uploads it: meals on other devices can keep the recipe's
versions in D1, and only the Worker decides which it deletes. Nothing syncs a version's deletion.

### 5.3 Meal

A meal is either **recipe-following** or a **meal copy**. Planning a recipe creates a recipe-following meal;
a custom meal is a meal copy from the start.

Both kinds share these fields:

- `id`, `householdId`, nullable `sourceRecipeId`;
- nullable household-local `date`, `time`, `sortOrder`, `plannedCookUserId`, integer `plannedYield`;
- `status`: exactly `planned`, `cooked`, or `skipped`;
- common revision/timestamps, `deletedAt`, and conflict clocks.

A **recipe-following meal** adds `followsRecipe: true` and requires `sourceRecipeId`. It stores no recipe
content, and nothing writes to it when its date passes or its recipe changes: every reader shows the
version of its recipe that it resolves to. This keeps an unedited plan small on every device and in D1.

**Resolution.** A recipe-following meal resolves to one version of its recipe, from synced data only:

1. A live check-in on the meal that pins a version (§5.4) decides it: the pin of the earliest such
   check-in, by `createdAt` and then ID.
2. Otherwise the candidates are the recipe's content versions that took effect before the first deletion
   marker effective after the meal's `createdAt`. A meal planned before a deletion therefore never follows
   edits made after the recipe is restored from the bin.
3. A dated meal resolves to the newest candidate that took effect before its date ends in the household
   timezone (UTC when the household has none); an undated meal resolves to the newest candidate. Newest is
   the greatest `effectiveAt`, then the greatest ID.
4. When no candidate took effect by then, the meal resolves to the earliest candidate.

A future meal therefore shows the latest version, and a past meal the version in effect on its date.
Freezing is a read rule with no device clock in it: the meal's date, the household timezone, the versions,
and the pins are synced data, so every device resolves a meal to the same version. A meal whose version is
not on the device yet is left out of every view until it arrives; this happens only while sync catches up.

Planning a deleted or purged recipe is not allowed.

A **meal copy** holds its own content and never changes with a recipe:

- `title`, nullable `description`, `imageUrl`, numeric `yield`;
- the recipe timing, source provenance, rating/count, claimed-minutes, four confidence, and notes fields;
- all seven recipe sidecar families, including appliance requirements, with the exact recipe-sidecar fields
  and meal ownership.

On a meal copy, `sourceRecipeId` is provenance only: recipe statistics count the meal, and the meal sheet
treats it as a recipe meal. Purging the source recipe nulls it. D1 and the device each do that themselves, and
no device sends it, because it is not an edit of the meal. A meal-copy write that still names a
purged recipe, such as an offline edit or a revival (§8.5), stores null provenance.

**Copy on write.** A recipe-following meal becomes a meal copy, once and for good, on the first edit of a
recipe field of the meal: title, description, times, ingredients including a substitution, instructions, or
any other content. The copy holds the version the meal resolves to, and the edit applies to it. Schedule,
servings, cook, status, and check-ins are meal fields; they never copy.

A copy is deterministic. Its content comes from the version, and each sidecar row ID is derived from the
meal ID and the recipe row ID, so two devices that copy the same version write identical meals. A device
reading a recipe-following meal derives the same IDs, so the meal keeps its row IDs when it is copied.

A copy is its own mutation: it writes the `source` group, which holds `followsRecipe`, and every content
group, and nothing else. An edit in the same gesture follows as a second mutation that owns only its own
group. The Worker applies a copy only while D1 holds the meal as recipe-following; a copy that reaches a
meal copy changes no content, so the first copy wins and the edits that followed each copy still apply. A
mutation that also writes the meal's own groups, such as an archive's Replace (§9), is a full replacement.

Pushing a meal's changes back to its recipe is a separate, explicit event that the person triggers. It
writes the meal's content to the recipe as an ordinary recipe edit, which adds a version; the meal stays a
meal copy. No other event changes a recipe from a meal. V1 has no UI for it.

Postpone changes date/time and keeps status `planned`; it is not a fourth status.

Meal conflict groups are `header`, `schedule`, `status`, `source`, the content groups `ingredients`,
`instructions`, `appliances`, `classifications`, `media`, and `nutrition`, and `deletion`. `header` is
also a content group. Meal deletion has no recovery UI: content is removed after local/remote
acknowledgement and a one-year minimal tombstone remains. A recent edit from another device still brings
the meal back (§8.5).

### 5.4 Focused check-in

`MealCheckIn`: `id`, `reporterUserId`, nullable `mealId`, nullable positive `cookTimeMinutes`, required
`verdict`, nullable `reason`, nullable `recipeVersionId`, `createdAt`, `updatedAt`, `revision`, nullable
`deletedAt`, and conflict clock.
Verdict is exactly `repeat`, `neutral`, or `avoid`; `(mealId, reporterUserId)` is unique. No rating, review
title, multi-question review, or stored `cooked` flag is added. Meal deletion nulls the meal reference and
retains the reporter's historical response. Each side does that itself, and no device sends the check-in for it.
The Worker refuses a check-in without a meal when that check-in was deleted.

**The household's own time.** `cookTimeMinutes` is how long cooking took, without preparing. For each recipe, the
median of the last five that the household reported says how long it takes them, so one odd check-in changes
little. `ownCookTimes` (`src/lib/domain/meals/own-cook-time.ts`) is the only place with this rule. It is worked
out on the device and never stored, so the recipe keeps its own time. My Menu shows it, and the plan uses it for
the start time, the ring and the minutes of every meal that follows its recipe. A meal copy (§5.3) with a time of
its own keeps that. The start time counts back only the cooking; the preparation time stands beside it.

A check-in on a recipe-following meal pins the version the meal resolves to as it is checked in:
`recipeVersionId` records it, and is null on a meal copy. The check-in is the person's own explicit write,
and nothing else pins. From then on the meal resolves to that version (§5.3), whatever later happens to its
date or its recipe, so history shows what was cooked. A check-in record or envelope without the field
decodes to null. The Worker keeps a pin only when it names a version of the recipe the meal has as the check-in
is stored. One that was already stored also stays once its meal is gone or its recipe is purged. While the
version has not reached D1, the check-in gets no receipt and the device sends it again later; the rest of the
push or backfill goes on. A version that D1 refused or purged never comes, so the check-in is stored without it.

### 5.5 Catalog and preferences

The **catalog** is one global set of foods, units, their aliases, and food weights. People and households store
preferences for which catalog rows they see. A household can also keep a row to itself, outside the global set.

Every catalog row carries the common fields and:

- `status`: `in_review` or `in_production`;
- `source`: `ai`, `reference`, or `community`;
- nullable `submittedByUserId`, which account deletion nulls;
- nullable `householdId`, set on a row that a household keeps to itself. Such a row is `in_review` and
  `community`, has no submitter and no `correctsId`, and nobody reviews it. Deleting the household deletes it;
- nullable `correctsId`: the row a correction changes. A correction is always `in_review`; approving it
  updates the corrected row in place, so ingredients and preferences keep their references.

The catalog stores are:

- `foods`: nullable paired `defaultMeasureUnitId` and `defaultMeasureBaseUnitId`, and nullable `mergedIntoId`,
  which names the food that replaces a duplicate.
- `foodAliases`: `foodId`, `alias`, nullable `pluralAlias`, `locale`, nullable `sourceDomain`,
  `defaultForLocale`, and nullable paired default-measure IDs. In production, a food has one default per
  locale; a domain alias cannot be the default.
- `foodWeights`: `foodId`, `unitId`, `grams`: what one unit of the food weighs, so volume and pieces convert
  to weight.
- `units`: `baseUnitId`, `toBaseFactor`, `toBaseOffset`. Conversion is
  `base = value * toBaseFactor + toBaseOffset`.
- `unitAliases`: `unitId`, `baseUnitId`, `alias`, nullable `pluralAlias`, `locale`, nullable `sourceDomain`, and
  `defaultForLocale`. In production, a unit family has one default per locale; a domain alias cannot be the
  default.

**Who sees a row.** Rows in production are seed data that ships with the PWA and is mirrored in D1. A row in
review is visible to the person who submitted it and to the members of their households, at once and
offline. A row that corrects another is not offered as a choice of its own. A row a household keeps is visible
to its active members, and only while they look at that household. A recipe that uses one shows its own words
in every other household.

**Who changes a row.** A device writes only rows its own user submitted, and only while they are
`in_review` and `community`. Any active member changes what their household keeps. The Worker rejects any other
catalog write with `catalog_row_not_editable`, so pushing can never approve a row or change someone else's. A
row about a food or unit that a household keeps must be kept by that household too.

**Adding a row.** The recipe editor and the household settings offer to add a name the catalog lacks. It is
shared for review unless the person keeps it in the household. A new unit asks how much one of it is; without
an answer it is its own family and never converts.

**IDs without a row.** Recipes, meals, and preferences name foods, units, and aliases without a foreign key.
D1 and every device store the ID as it is, known or not, unless nothing can have it (§8.6). Where the row isn't
there, the line shows its own words. When the row arrives later, the link works from then on. An ID never tells
a name: that comes only from a row the reader receives.

Preferences are personal or household records:

- `UserFoodPreference`: `id`, `workosUserId`, `foodId`, optional `foodName` and `foodHouseholdId`, `preference`;
  one per user/food. Preference is `favourite`, `like`, `dislike`, or `disallowed`. Maal never records why,
  because that can be health information. Older apps and archives can still send a `reason`: it is dropped, and
  sync answers carry an empty one, because older apps refuse a preference without it. For a food
  that a household keeps to itself, `foodName` holds its name and `foodHouseholdId` that household, so what
  someone can't eat stays known once they leave or the household is deleted. Only that person ever receives
  them. The Worker fills them in when an active member saves the preference, and keeps them when a device sends
  none. A device sends them for a change made offline, only for a household that person is in. An agent gets
  the name only for a household it can access, or one that was purged, never for one that D1 doesn't know.
- User/household food display preference: `id`, owner, `foodId`, `locale`, nullable `preferredFoodAliasId`,
  nullable paired preferred-measure IDs; unique owner/food/locale.
- User/household unit display preference: `id`, owner, `baseUnitId`, `locale`, `preferredUnitId`, nullable
  `preferredUnitAliasId`; unique owner/locale/unit. Several rows in one family list the units the owner
  uses, such as grams and kilograms.

**Showing amounts.** A family's units come from the user, else the household, else the region of the household's
locale. One chosen unit also brings the units that go with it, such as grams with kilograms; several are the
complete list. An amount already in a listed unit stays as the recipe has it, and spoons stay spoons.
Otherwise it moves to the listed unit it reads best in, rounded as a cook writes it. A volume moves to weight
when the food has a weight and the reader weighs rather than uses cups, except when the food's default unit is
a metric volume, which marks a liquid. Without a weight it stays in its family. Nothing converted is stored.

**Reading amounts.** An imported line is read in the recipe's `sourceLanguage`: what its data or page declares,
else the language whose unit names fit the most lines. A name or number that could mean two things, such as
"1.500 g" in an unknown language, stays unread. The device reads lines again that the Worker found no food or
unit in, because it also knows the household's names in review.

Display resolution is `user > household > catalog default` and is derived at query time. Round-trip tests
must prove Dexie -> mutation -> D1 -> Dexie preserves every catalog and preference field.

## 6. One shared Dexie database

Database name: `maal-v2:<environment>`. `maal-v1` databases belong to pre-launch staging builds; the app never
opens or deletes them.

Every index serves a query or a uniqueness rule. `DATABASE_STORES` in `src/lib/client/local/database.ts` is the
exact list; an index is added together with the query that needs it.

| Store                  | Primary fields and indexes                                                                                                                                                   |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `meta`                 | `&key`; schema/contract/app versions, installation `deviceId`, seed version, migration/recovery state.                                                                       |
| `profiles`             | `&profileId`, unique `workosUserId`, display identity, locale/timezone, PIN salt/verifier, lock policy, `lastUsedAt`, auth state. Index `workosUserId,lastUsedAt,authState`. |
| `authSlots`            | `&authSlotId`, unique `profileId`, `workosUserId`, `sessionState`, last refresh/verification and retry fields. No credentials.                                               |
| `households`           | `&householdId`; complete household plus lifecycle projection.                                                                                                                |
| `memberships`          | `&membershipId`; compound unique `[householdId+workosUserId]`; index `[workosUserId+status]`.                                                                                |
| `householdInvites`     | Safe remote summary only; raw code exists only at creation/share time. Index `householdId`.                                                                                  |
| `householdAppliances`  | `&id`; unique `[householdId+appliance]`.                                                                                                                                     |
| `recipes`              | Complete recipe aggregate; indexes `ownerUserId,*searchTokens,imageUrl`.                                                                                                     |
| `recipeVersions`       | `&id`; indexes `recipeId,recipe.imageUrl`. Immutable versions of local profiles' recipes and versions shared with a household (§5.2, §8.7).                                  |
| `meals`                | Recipe-following meal or meal copy; indexes `householdId,[householdId+date],sourceRecipeId,deletedAt,imageUrl`.                                                              |
| `mealCheckIns`         | Complete check-in; unique `[mealId+reporterUserId]`; index `mealId`.                                                                                                         |
| `pictures`             | `&id`; index `uploadUserId`. The file of an uploaded picture (§5.2) and whose upload to the server is still to come (§8.9).                                                  |
| catalog, preferences   | One store for each catalog table and preference in §5.5.                                                                                                                     |
| `foodNames`            | `&language`; the food names that ship with the app, one record per language. `foodAliases` holds only the names people add. `client/taxonomy/alias-names.ts` reads both.     |
| `unitNames`            | `&language`; the same for units and `unitAliases`.                                                                                                                           |
| `billingCapabilities`  | `&householdId`; status, grace/deadline, subscriber, price, period end, `validUntil`, source and stale state.                                                                 |
| `mcpKeySummaries`      | `&id`; owner, label, preset, grant mode, scopes, selected household IDs, expiry/revocation/last-use. Never raw key/hash.                                                     |
| `outbox`               | `&mutationId`; indexes `[authSlotId+status+occurredAt]`, `[scopeKind+scopeId+status]`, `aggregateId`. Rejected rows keep `rejectionCode` and `rejectionSeenAt`.              |
| `reinstatements`       | `&[entityKind+entityId]`; `reinstatedAt`. A deleted record that a recent edit brought back, until this device opens it (§8.5).                                               |
| `syncScopes`           | unique `[scopeKind+scopeId]`; cursor, bootstrap generation/floor, state, lease owner/expiry, last success/error.                                                             |
| `backfillCheckpoints`  | unique `[scopeKind+scopeId+entityKind]`; priority boundary, last aggregate ID, counts, state.                                                                                |
| `uiState`              | `&key`; active profile, active household per profile, routes, calendar view, scroll/drag/dialog state only.                                                                  |
| `remoteProjectionMeta` | `&key`; last WorkOS/Stripe/settings refresh and decode version.                                                                                                              |

Every aggregate is a versioned Effect envelope. Conflict clocks live inside the aggregate record; child rows
are arrays with stable IDs. Commands that affect a household record and user-owned recipe in one gesture use
one Dexie transaction across every involved store and outbox row.

A picture is deleted from the device once no recipe, recipe version, meal, or waiting edit there names it. One
added in the last day stays, because its recipe may still be open in the editor. Removing a profile deletes the
pictures only that profile used at once.

Quota failure aborts the transaction and never evicts domain data. Migration failure opens recovery, exports
every decodable record, and never resets without confirmation. Migrations are forward-only and
non-destructive; `versionchange` closes old tabs. Rollback ships forward-compatible code.

A stored recipe, recipe version, meal, or check-in that fails to decode never stops the rest. Lists leave it
out and say how many they left out, with a link to recovery; an export says how many records it is missing.
Retention, uploads, backfill, and bootstrap manifests skip the record and leave it unchanged, so a later app
version can still read and upload it. A check-in on a damaged meal the server never had waits for that meal.
While a damaged version or check-in could change which version a meal resolves to, nothing stores that
version: an edit or check-in refuses, leaving a household keeps the meal recipe-following, and a fork or an
export leaves the copy out and counts it.

## 7. Normalized D1 schema

### 7.1 Prototype domain tables

D1 retains the prototype's normalized domain table families and every field/constraint in §5:

- `users`, `households`, `household_appliances`, `household_invites`,
  `household_membership_mutation_locks`, plus `household_memberships` projection;
- `recipes` and seven `recipe_*` sidecar tables;
- `meals` and seven `meal_*` sidecar tables; nullable `source_recipe_id` replaces the old many-row provenance
  join because implemented commands used one source. `followed_recipe_id` marks a recipe-following meal and
  names its recipe without a foreign key, so the reference survives the purge that nulls
  `source_recipe_id`. Such a meal has a null `title`, null content columns, and no sidecar rows; every other
  meal has a title;
- `recipe_versions`: `id` PK, `owner_user_id`, `recipe_id` without a foreign key, `effective_at`, nullable
  JSON `recipe`, and the common columns. A version is an immutable snapshot of an aggregate already
  validated as a recipe and always read whole, so one JSON column holds it. Only its `imageUrl` is indexed,
  to find the versions that show an uploaded picture (§7.6);
- `meal_check_ins`, with nullable `recipe_version_id`;
- the catalog tables `foods`, `food_aliases`, `food_weights`, `units`, and `unit_aliases`, and the preference
  and display-override tables from §5.5.

All syncable parents gain `revision`, nullable `deleted_at`, and common timestamps. Normalized sidecars cascade
with parents. Recipe purge sets meal-copy provenance null; recipe-following meals keep `followed_recipe_id`
and the versions they need (§5.2). Meal deletion sets check-in meal IDs null. Confidence,
positive-time, paired-null, discriminated instruction-event, unique-position, unique-preference, and taxonomy
conditional-default constraints are enforced in both Effect and SQLite.

### 7.2 Identity and membership projection

`household_memberships`: `membership_id` PK, `household_id`, `workos_user_id`, `role_slug`, encoded permissions,
`status`, `directory_managed`, `workos_created_at`, `last_verified_at`, `updated_at`; unique household/user.

`household_membership_mutation_locks`: prototype fields `household_id`, `owner_token`, `expires_at`, timestamps.
It remains because WorkOS membership mutations and D1 invite-use compensation must serialize.

### 7.3 Billing and deletion

- `billing_subscriptions`: household PK, Stripe customer/subscription/price IDs, nullable subscriber, Stripe
  status, current period end, cancel-at-period-end, nullable `scheduled_price_id` and `withdrawal_until`,
  `interruption_started_at`, nullable `grace_until`, timestamps.
- `billing_trial_claims`: `id`, unique `workos_user_id`, unique `household_id`, state
  (`reserved|started|rollback_pending`), Stripe customer/subscription IDs, reserved/started/updated timestamps.
- `stripe_events`: Stripe event ID PK, type, state, attempts, received/processed timestamps, safe error code.
- `household_deletion_requests`: household PK, requester, state, Stripe cancellation ID, refunded minor-unit
  amount/currency, requested/recoverable-until/purged timestamps, safe error code.
- `account_deletion_requests`: user PK without a foreign key, state (`recoverable|purging`), requested and
  recoverable-until timestamps. The row exists only while the account is being deleted (§4.3).
- `billing_audit_events`: immutable idempotency/legal facts only; never recipe or meal content. A withdrawal is
  one row when it is submitted, one when it is settled, and one when a payment that was on its way went back.
  A double payment is one row when it is found, one when its plan ended, and one with what went back. Every
  subscription that was a household's plan has one row too.

The nightly maintenance ends what these tables keep (`src/lib/server/maintenance/billing-records.ts`). Dutch
tax law asks for 7 years after the year a record was made.

- `billing_trial_claims`: once the account is deleted, the claim's own ID takes the place of the user ID. The
  household's claim stays as long as the household. A claim goes when neither exists any more.
- `billing_audit_events`: withdrawals, billing transfers, and double payments keep the user ID for the 7
  years. All other rows lose it when the account is deleted. After the 7 years a row is deleted, except the
  withdrawals and transfers that still count for the refund limit: those stay while the household or someone
  who paid there exists, without the ID of anyone whose account is gone.
- `household_deletion_requests`: the user ID is cleared after the 7 years, or with the account when no plan was
  canceled. The amount and Stripe IDs are cleared after the 7 years too, unless the deletion never finished
  and can still be tried again. The household ID and the state stay (§5.5).
- `stripe_events`: names nobody. A row is deleted after the 7 years.

The billing owner changes the plan on the plan page, and the Worker stores Stripe's answer in D1 at once:

- **Switch in a trial:** the new price counts at once. `trial_end` is sent along unchanged, so the trial never
  gets longer.
- **Switch after the trial:** a Stripe subscription schedule starts the new price when the paid period ends,
  with a new billing date and no proration. Choosing the running plan releases the schedule.
- **Cancel:** the plan runs until the paid period ends, and until then it can be undone. Cancelling releases a
  planned switch for good. A plan whose payment failed ends at once.
- **Withdraw:** the billing owner can withdraw until 20 days after a subscription's first payment for a price
  (`src/lib/domain/billing/withdrawal.ts`). A renewal doesn't start a new period, a switch does. Before the
  first payment there is no end. Withdrawing ends the plan and refunds in full every payment for that
  subscription since the period started, never one for another subscription of the same customer.
  The statement is stored first, the nightly maintenance finishes what stopped halfway, and a payment that
  lands later is refunded too. The only other refund is for a double payment, below. It needs no role or
  membership, and works while the account is being deleted. For a payer who isn't an active manager, the button is
  under Account in the settings. The settings only ask the Worker about it when the session answer said
  `paysForPlan` or this device stores a plan the person pays for, so free use makes no request.
- **Invoices after a transfer:** the Stripe customer stays, so its invoices can name an earlier payer. Stripe
  copies the subscription's metadata onto each invoice when it is finalized, which says who paid it. When any
  names someone else, the portal opens without invoice history and Maal lists the person's own.
- **After two refunds:** checkout and trials refuse a new plan with `refunded_twice`, for the person in any
  household and for the household whoever pays. Withdrawals that paid money back count from when they are
  submitted, also those from deleting a household, and also for someone who paid and then handed the plan
  over. A withdrawal before anything was paid doesn't count, unless a payment that was on its way went back.
  Only starting is refused: a running plan can be switched, cancelled and withdrawn from as always, and a
  checkout page from before the second refund can still be paid, which gives a normal plan. Support forgives
  refunds up to a day with `maal_refunds_forgiven` on the WorkOS user. The Worker reads it live, like a plan
  grant.

A household is paid for once:

- **One payment page:** `households.checkout_session_id` names Stripe's newest payment page (a Checkout
  Session) for the household. The same person with the same price and language gets that page again while it is open.
  Anyone else, or another price, ends it first (`checkout.sessions.expire`) and gets a new one. The Worker
  gives out an address only after D1 names its page, with a compare-and-swap on the page from before. So of
  two requests at the same moment, one page stays. If someone already paid on the page, checkout refuses with
  `already_subscribed`, also before the webhook. Starting a trial and deleting the household end the page too.
  Stripe ends a page by itself [after 24 hours](https://docs.stripe.com/api/checkout/sessions/create), and only
  [an open one can be ended](https://docs.stripe.com/api/checkout/sessions/expire), which also
  [ends the subscription of a payment that isn't finished](https://docs.stripe.com/billing/subscriptions/overview).
  Stripe doesn't say what happens to a payment that is being made at that moment, hence the next rule.
- **One customer per person:** Stripe's page shows the email and card of its customer, so another person never
  gets the customer of whoever paid before.
- **Double payment:** when an event names a subscription that runs, while the household's plan in D1 is another
  one that also runs in Stripe, the new one ends at once and everything paid for it goes back. The plan in D1
  stays as it is. That needs proof of all of this: both run, both are for the product in `STRIPE_PRODUCT_ID`,
  the household's plan isn't about to end, and the new one never was a household's plan. Everything is read
  again right before the decision is stored, and D1 only stores it while it still shows the same plan. When a
  proof is missing, nothing ends and nothing is refunded. A stored decision
  (`double-payment:<subscription>` in `billing_audit_events`) is final. Every later event about that
  subscription ends and refunds it again, which changes nothing the second time, and the nightly maintenance
  finishes what stopped halfway. It isn't a withdrawal and never counts towards the two refunds.
- **Not a double payment:** a switch, a trial that is paid, and a transfer keep the same subscription. A plan
  that Stripe ended gives way to a new one, also when D1 hasn't heard of that end. So does one that is
  `incomplete`, which is a first payment that nobody finished. Stripe is asked each time, never only D1.
- **A plan is only replaced as it was compared:** the write names the replaced plan and the status D1 had then.
  When a first payment is finished in between, the write changes nothing and the Worker compares again. The
  event is only done once the paid subscription has its place.
- **Other products:** a subscription for another product never becomes the household's plan, and nothing ends
  or refunds it, also not when the household is deleted or purged. While `STRIPE_PRODUCT_ID` is missing, no
  plan is ended, and the webhook, the deletion and the nightly maintenance fail.
- **Former plans:** every write to `billing_subscriptions` also stores a `plan:<subscription>` row in
  `billing_audit_events`, in the same transaction. Slow news about a former plan changes nothing, and that plan
  never comes back.
- **Every paid plan gets a place:** a running subscription becomes the household's plan or is a double payment.
  When another event takes the place in between, the Worker compares again, up to three times. After that the
  webhook fails, so Stripe sends the event again.
- **What the payer sees:** the status answer has `paidBack` for the person whose payment goes back, while the
  household still has the plan it had then. Coming back from Stripe, they stay on the plan page and read it.

This needs no Stripe events besides the ones in `docs/operations/staging-cutover.md`.

One Stripe Product is named `Maal`; weekly, monthly, and yearly Prices all grant the same plan. Direct Stripe
webhooks and the D1 projection are canonical. A WorkOS entitlement named `maal` may mirror this state if the
staging proof succeeds, but it is an optimization and never a correctness dependency.

WorkOS metadata can grant the plan without Stripe, on an organization for every member of that household or on
a user for that person only (`src/lib/domain/billing/grants.ts` lists the values). The Worker reads it live on
every request and never stores it in D1. The device keeps a grant on the person's `authSlots` row, apart from
the household's `billingCapabilities`, so profiles in one household never share a personal grant and a grant
never hides who pays. It has no expiry there: a refused request removes it. A household being deleted gets no
grant.

The billing owner cannot leave an active household without transfer or cancellation. `active` and `trialing`
enable remote service. `past_due` or intentional pause starts one continuous 30-day grace window, reset only
after a successfully paid period. Other statuses disable remote service.

### 7.4 MCP

`mcp_keys`: `id`, `owner_user_id`, unique SHA-256 `key_hash`, `label`, nullable preset, `grant_mode`
(`all|selected`), encoded scopes, created/expires/revoked/last-used timestamps. Presets and exact scopes are:

- `read_only_planner`: `households:read`, `recipes:read`, `meals:read`;
- `meal_planner`: the above plus `meals:write`, `check_ins:write`;
- `full_access`: all prototype scopes, including household, recipe, meal, check-in, and food-profile read/write.

`mcp_key_households`: `(key_id, household_id)` PK for selected mode. `all` dynamically means every current and
future household that also passes membership, role, and active-plan checks.

An agent connects with a key someone pastes, or by signing in with OAuth. A sign-in makes a **connection**: an
`mcp_keys` row with an `oauth_client_id`, always for selected households, whose `key_hash` matches no key. So
one check decides for both at every request: revoked, expired, account deletion, live WorkOS membership, role,
and plan. Maal issues the tokens itself, and WorkOS only signs the person in.
[How MCP clients sign in](../research/mcp-client-auth.md) says what each client needs and why.

- **Sending a key:** in any header but `Cookie`, as the whole value, with or without `Bearer ` before it. A key or
  token in `Authorization` wins. Two different keys in other headers are refused, and so is a key in the address
  or the body. An access token works only as `Authorization: Bearer`. `wrangler.jsonc`
  turns invocation logs off: they keep every header, and
  [hide a value only when the header's name looks secret](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#fetch-request-data).
- **Addresses:** the `401` of `/mcp` names `/.well-known/oauth-protected-resource/mcp`, which leads to
  `/.well-known/oauth-authorization-server`, `/authorize`, `/token`, `/register`, and `/revoke`. The Worker
  answers all but `/authorize` before SvelteKit, which refuses form posts without an `Origin` header.
- **Clients:** a client ID is the web address of the client's own description, or a row in `mcp_oauth_clients`
  from `/register` or from the settings. The description is read only from a public `https` host, without
  redirects, within 5 seconds and 10 KB. Redirect addresses must match exactly, except the port on the
  person's own computer.
- **Own clients:** someone who may create keys can create up to 8 clients in the settings, each with a name and
  1 to 20 redirect addresses. Such a client has an `owner_user_id` and always a secret, shown once. Only its
  owner sees it or deletes it; to anyone else its ID doesn't exist. Other people can sign in through it, because
  one app can serve a whole team. Deleting it, or purging the owner's account, ends every connection made
  through it.
- **Consent:** the person always signs in again, because a local profile may be locked with a PIN. The page
  names the client, its website when that vouches for the name, and where the person goes next. There are two
  levels, and the page names everything each includes: read-only gives every `:read` scope, and full access
  gives every scope. Read-only is always preselected, and a household only when there is just one. Full access
  is offered only to a client that names no scopes or a known `:write` scope. The request and the sign-in live
  10 minutes in sealed cookies of that browser. A request takes one answer, claimed in `mcp_oauth_answers`
  together with the connection, so a second submit changes nothing.
- **Tokens:** `mcp_oauth_tokens` holds SHA-256 hashes only. A code works once, within 10 minutes, with PKCE
  S256. An access token works for 1 hour, only at the `/mcp` address that issued it. A refresh token is
  replaced at every use and lives 90 days. For 1 minute after its first use it returns the same replacement
  again, for clients that renew twice at once or lost the answer. The replacement is an HMAC of the used token,
  so a retry needs no readable copy in D1. Any later use, or a second use of a code, ends the connection.
- **Scripts:** the client credentials grant takes the client ID `maal-mcp-key` and an MCP key as the secret,
  and returns that key as the token.
- **Limits:** 20 requests a minute per network to `/authorize` and `/register`, and 300 to `/token` and
  `/revoke`, because one chat app renews for many people from a few addresses.
- **Cleanup:** the nightly job deletes ended connections, spent tokens after 7 days, registrations that never
  connected after 7 days, and other registrations 90 days after their last use. It never deletes a client with
  an owner.

User-recipe MCP tools require their recipe scope plus membership in at least one household with active/grace
Maal service. Household tools additionally require the specific target household to pass the grant,
membership, role, and plan intersection.

The Worker uses Agents SDK v0.20+ `createMcpHandler(factory)` from `agents/mcp/server` with an SDK v2 server,
Streamable HTTP `/mcp`, and a fresh server per request. There is no `McpAgent`, protocol Durable Object, SSE,
or protocol session state. Tools call the same D1 domain commands as HTTP/sync adapters.

Meal tools return a recipe-following meal with the content of the version it resolves to and
`followsRecipe: true`, and a meal copy with `followsRecipe: false`. Planning a saved recipe creates a
recipe-following meal, after giving the recipe its first version if it has none. A tool check-in pins like
any check-in (§5.4), and a tool edit to a meal's recipe fields copies first (§5.3). A tool sends no version
of its own, so the Worker versions each tool recipe change from the recipe it committed: a content version
when the newest one differs from it, or a deletion marker when the change deleted it. The version takes
effect at the later of the request time and one millisecond after the recipe's latest version, and commits
only while the recipe head and the recipe's versions are what it read. After a race it reads again, and
it adds nothing once a later commit changed the content, which versions its own. Overlapping tool writes
therefore always leave the newest version matching the recipe.

Planning a meal from a link or a written recipe also saves that recipe in the person's collection, but only
with `recipes:write`. Without it the meal is a meal copy with no source recipe, and the collection stays as it
was. A tool refuses input it can't use, including a field it doesn't have, and names each field to correct.

**Lists are short.** An assistant remembers every answer, so `list_user_recipes`, `list_household_plan`, and
`list_meal_check_ins` return only what someone needs to choose from the list. `get_user_recipe` and
`get_household_meal` return the whole recipe or meal. A month with 60 meals fits in one answer of at most
10,000 tokens.

**Members.** `list_user_households` also returns who is in each household: name, role, user ID, membership ID,
and whether it is the person the agent works for. It takes `households:read` and lists only who WorkOS and D1
both hold as active, so a removal counts at once. An agent never gets an email address. The app shows one for a
member without a name, and there the agent gets `name: null` and asks who that is.

**Food search.** `search_foods` finds a food by a name in any of the 10 languages, with the matching rule of the
app's own food list. It takes `food_profile:read` and `recipes:read`. It finds what is in production and the
rows in review that the person may pick (§5.5), but only from households the agent can access. With a
`householdId` it looks in that household alone.

Every recipe and meal in a tool result says `hasPicture`. A tool never gets the address or the bytes of an
upload, only `imageUrl: null`, and it can't set one. It can set and read links and drawings.

### 7.5 Synchronization

- `sync_changes`: autoincrement `seq` PK; unique `mutation_id`; `actor_user_id`, `origin_device_id`, audience
  kind/ID, entity kind/ID, conflict group, operation, resulting revision, original `occurred_at`, D1
  `received_at`, Effect-versioned payload, nullable tombstone expiry. The payload marks an upsert that
  brought back a tombstoned entity as `reinstated` (§8.5). A household audience also holds pull-only
  `recipeVersion` changes, which share a recipe's versions with the household (§8.7), and pull-only catalog
  changes (§8.8).
- `sync_entity_versions`: PK `(audience_kind,audience_id,entity_kind,entity_id,conflict_group)`; revision,
  last sequence, winning occurred-at/device/mutation tuple.
- `sync_devices`: PK `(device_id,workos_user_id)`; display name, created/last-seen times, last app/protocol version.
- `sync_scope_state`: PK audience; bootstrap generation, earliest retained sequence, latest sequence, updated time.
- `sync_tombstones`: audience/entity PK; deletion sequence/time, expiry, and previous-server-ack marker only.

The normalized write, entity-version update, accepted idempotency row, and `sync_changes` append occur in one
D1 transaction. D1 sequence—not request/client time—wins routine live conflicts.

### 7.6 Uploaded pictures

- `pictures`: `id` PK, nullable `owner_user_id`, `uploaded_at`, nullable `deleting_since`. R2 holds the file and
  its type under `pictures/<id>`, which names no person. Deleting the owner's `users` row sets the owner to null.
- `household_pictures`: PK `(household_id, picture_id, owner_user_id)`; the pictures shared with a household for
  the content of its own meals. Deleting the owner's `users` row sets the owner to null here too.

An upload is accepted only when its ID matches the sender and the file (§5.2). So a stored picture never changes
or changes hands, and sending it again is harmless.

**Sharing.** Only a picture's owner shares it with a household. The batch that stores a meal with content of its
own shares the meal's picture when its owner puts it there, or when a meal there already follows their recipe
with that picture. A change that leaves the picture as it was shares nothing, whoever makes it. A departure
shares the leaver's pictures that its copies show (§4.3). A meal can arrive before its picture, so such a row
names who claims to be the owner, and the upload removes the rows that name anyone else. The nightly job removes
a row once no meal in the household names its picture.

**Who may see one.** The Worker decides on every request, and naming a picture never gives access to it:

- its owner, whatever their role in a household (§4.2);
- a current member of a household whose live meal shows it: in its own content, when the picture is shared with
  that household, or through a version of a recipe it follows, when the picture's owner owns that recipe and is
  an active member there.

Both need the Maal plan. Everyone else gets the same `404` as for a picture that does not exist.

**Limits.** 3 MiB for each picture and 1,000 pictures for each person. The Worker checks that the file is a WebP
or JPEG without metadata, to its last byte, and that its headers give at most 1,600 px for each side.

**Deletion.** The last step of the nightly job deletes every picture whose last upload is more than 7 days ago
and that no recipe or version of its owner and no meal of a household it is shared with uses. It looks at what the
other purges left, so deleting a recipe for good, an account, or a household needs no picture step of its own. One
statement finds these pictures and sets `deleting_since`, so a use that commits at the same time either keeps its
picture or comes after the deletion. Then the job deletes the file and last the row, so an interrupted run finds
the picture again. An upload in between gets a `423`, and the device sends it again later. The 7 days cover an
upload whose recipe has not synced yet.

## 8. Sync protocol

### 8.1 Envelopes

All endpoints use a versioned Effect envelope and the selected auth-slot URL.

- `POST /api/auth-slots/:slot/sync/push`: device, audience, base cursor, ordered typed mutations; returns one
  accepted/duplicate/rejected receipt per mutation and committed through-sequence.
- `GET|POST /api/auth-slots/:slot/sync/pull`: audience, after cursor, limit; returns ordered changes,
  through-sequence, retained floor, bootstrap generation, and `hasMore`.
- `POST /api/auth-slots/:slot/sync/bootstrap`: audience and local snapshot manifest; returns authoritative
  complete aggregates plus reconciliation instructions and floor/generation. A manifest holds at most 5,000
  entries. A device with more sends the rest in requests of their own before the first page, and uses only their
  instructions. Its cursor starts at the lowest sequence of all the answers.
- `POST /api/auth-slots/:slot/sync/backfill`: resumable complete aggregate snapshots and checkpoint; returns
  accepted winners/losers and committed changes.

The Worker unseals the slot, trusts only its WorkOS subject, checks current membership and plan before reading
domain D1 tables, and rejects owner/audience mismatch. Mutation IDs make retries idempotent.

**Whose a stored row is, is what D1 says**, not what a pushed record names. A person writes only rows they own,
a household only its own, a check-in only its reporter, and a recipe or meal only its own ingredients, steps,
and other parts. A recipe also stays its owner's while a version of it remains. Every write names the owner in
its SQL, and the batch commits only while no row it writes belongs to someone else. Otherwise nothing changes,
no change is recorded, and the mutation gets a rejected receipt: `recipe_not_owned`,
`catalog_row_not_editable`, or `record_not_owned`. The rest of the push goes on. `owned-rows.ts` holds the
rule for live pushes, backfill, and MCP tools alike. A recipe, version, or meal that gives two of its parts of
one kind the same ID is rejected as `part_id_repeated`, because D1 can hold only one of them.

### 8.2 Ordering and reconciliation

- Routine live mutations resolve latest-wins by committed D1 sequence within their named conflict group.
- Some records have a unique key besides their ID: a check-in its meal and reporter, an appliance its
  household and kind, a preference its owner, food or unit, and locale. Two devices that make one while apart
  give it two IDs. The first ID in D1 stays. The server merges the other into it once, with the event times of
  both: the later one wins, also against a deletion, whatever the staleness threshold says. The receipt names
  the stored ID in `storedEntityId`, and an older record is rejected as `historical_loser`. The sync
  descriptors name the keys.
- Until it has that receipt, a device keeps its own ID, time, and content in the outbox. Its store shows the
  later of the two under the server's ID.
- For a check-in and for a meal's status, the latest event time always wins, whatever order they arrive in. A
  check-in sets its meal's status with its own time, as a change of its own, so the two agree without waiting
  for each other. A time in the future counts as when the change arrived, so a clock that runs ahead blocks
  nobody. All changes in a request arrive at once, and a check-in and its status count as arrived with the
  first of the two. A device gives such a change a later time than the one it replaces, and deletes a meal at a
  later time than every change it has of it.
- When a pull has already brought a change and what came after it, a late receipt for that change shows the
  pulled record.
- A recipe version is only ever inserted. The same version from another device gets a `duplicate` receipt.
- Bootstrap/backfill compare the original UTC event `occurredAt`. If contenders differ by more than the
  staleness threshold (§8.5), later event time wins regardless of upload order. Within the threshold, D1
  commit order resolves possible skew.
- Request arrival time is never substituted for original event time. Household timezones never order changes.
- Server changes apply to Dexie in sequence in one transaction and advance the cursor only after decoding and
  committing all included records.
- Pull before push on resubscription; reapply pending local intent, push, then pull through the accepted seq.

### 8.3 Cost, scheduling, and backfill

Local capability defaults to remote-disabled. Free profiles do not poll. Opening a signed-in profile re-reads
its slot once in the background, so household, role, and plan changes arrive without a new sign-in; a late
answer never changes which profile is open. Checkout or explicit plan refresh may
contact the Worker. Paid/stale profiles perform one reachability/status refresh at initial load, then sync
responses maintain capability state; the Worker still checks every request.

The paid URL-import endpoint fetches and parses a recipe, returns a versioned candidate, and never hydrates UI
directly. The client confirms the candidate through the normal local recipe command, which writes Dexie and
the outbox. Portable archive import never calls this endpoint.

Interactive outbox mutations run first. Historical current-state backfill sends at most 25 aggregates and
256 KiB once per 30 seconds while foregrounded and online, pauses for `Save-Data`, and persists every
checkpoint. Priority is upcoming/recent meals and referenced recipes, then older meals, recipes, and focused
check-ins. A profile's recipe versions backfill before its recipes, so the Worker holds a recipe's versions
when it compares the recipe with its newest one (§5.2). A household record that gets no receipt waits until the
others have gone. It never reconstructs edit history Maal did not store.

Ordinary changes remain 90 days; tombstones remain one year. A cursor below the retained floor receives
`bootstrap_required`. A server-acknowledged local ID absent from the authoritative snapshot is deleted, not
reintroduced; a never-acknowledged local record remains eligible for backfill.

The nightly cleanup works in batches until nothing is left, for at most 5 minutes, and goes on the next night.
It first deletes every change from before a deletion of its record, also when the record came back since, and
every change with a recipe version that is gone (§5.2). The deletion itself stays, so a device that was offline
still learns about it, and the floor doesn't move. A step that fails doesn't hold up the others. A purged recipe or meal leaves only its marker in that deletion, and a deleted check-in loses its
answers. A device that was offline can still send a purged recipe to the bin. That keeps it purged.

### 8.4 Old-client support

This section is design only. Nothing here is built until a production deployment exists.
`CURRENT_PROTOCOL_VERSION = 1` and `CURRENT_SCHEMA_VERSION = 1` in `src/lib/domain/contracts/versions.ts` are
the only versions today.

- **Version stamps.** Every request and response envelope carries `protocolVersion`, and every mutation and
  aggregate carries `schemaVersion` (`src/lib/sync/contracts.ts`, `src/lib/domain/contracts/primitives.ts`).
  `sync_changes` stores the versioned payload and `sync_devices` records each device's last app and protocol
  version (§7.5).
- **Upgrade on arrival.** The `sync_changes` row keeps each incoming event as-is: its original payload and
  `schemaVersion`, never rewritten. A pure upcaster derives a current-schema copy, which is what updates the
  normalized tables and what pulls serve. Replaying history runs the same upcasters over the stored rows.
- **Migration paths.** A major version upgrades one major step at a time, because each breaking change carries
  its own risk and its own tests. Within one major version, steps squash into one direct path, for example
  1.1.3 straight to 1.5.1.
- **Envelope window.** During a rollout the Worker accepts the current and the previous protocol version (§3).
- **Order of operations.** An outdated client flushes its outbox first, so local changes are never trapped
  behind an app update. Once every mutation is acknowledged, the server answers with an update-required
  signal, and the client installs the new version through the PWA update coordinator (§10).
- **Outside the window.** A client whose protocol the Worker no longer accepts, for example one that stayed
  offline across two upgrades, cannot flush. The Worker refuses its envelope with update-required and
  acknowledges nothing, so the client updates with its outbox intact. The new version upcasts the pending
  mutations with the same pure upcasters before it sends them, so they are never dropped.
- **Version check.** The client checks for a new version periodically. When an update is required to keep
  syncing, it either reloads or tells the user "Maal has to update to continue syncing to the cloud".
- **Dexie.** Local schema changes follow the forward-only, non-destructive migration policy in §6 and §10.

### 8.5 Recent edits beat deletions

A recent edit beats a deletion. When an upsert reaches an entity with an active tombstone, the Worker
compares the edit's age with the audience's staleness threshold:

- **Edit age** is the D1 `received_at` of the upsert minus its `occurredAt`, floored at zero. `occurredAt` is
  when the person made the edit, the same instant the conflict clock already records; `received_at` is the
  Worker's clock, the only time a client cannot set. Their difference is how long the edit sat on a device
  before it reached D1, which is exactly what makes an edit stale. Deletion time is not compared: an edit
  made just before a concurrent deletion is still that person's current intent.
- **Threshold** is the household's `stalenessThresholdMinutes` for household audiences. User audiences
  (recipes, submitted catalog rows, and personal preferences) have no household and use the 180-minute default.
- **Within the threshold** the edit wins and the entity comes back. The Worker commits the upsert, clears the
  tombstone, and marks the change `reinstated`. A recipe's revival also takes the edit's `deletion` group, so
  `deletedAt` is null again. A purged entity comes back with the edit's complete aggregate.
- **Beyond the threshold** the deletion stands and the upsert is rejected with `tombstoned_entity`.
- Restoring a recipe from the bin (a live upsert of only the `deletion` group with `deletedAt` null) is always
  accepted while its tombstone is active, whatever its age, and is not marked `reinstated`.

The Worker reads the entity head before it looks for the tombstone, so a deletion that commits in between
moves the head, fails the guarded write, and the retry decides against that deletion.

What a device does by itself, such as emptying the bin or detaching meals from a purged recipe, is never sent as
a person's edit. It would look recent, however long the device was away.

The same threshold is the backfill skew window in §8.2, so one household setting decides when a change is
too old to count as current.

A bootstrap page marks a live entity `reinstated` while a retained change revived it and no deletion
followed. A device that applies a `reinstated` upsert while its own copy is absent or deleted records the
entity in `reinstatements`, through a pull or through a bootstrap of a scope it synced before. The entity
then appears exactly as if another member had just created it, plus a **Reinstated** badge on its recipe or
meal card. Opening the recipe or meal on that device clears the badge.

### 8.6 Rejected writes reach the person

Sync is otherwise invisible, so every write that truly fails must say so. A rejected outbox row (a server
receipt, an isolated request failure, or an oversized backfill record) restores the authoritative copy and
stays in the outbox with its `rejectionCode`. While a row for the active auth slot has no
`rejectionSeenAt`, the app shell shows a notice that names the affected record and why the change was not
saved. It shows the three oldest and counts the rest. Dismissing it sets `rejectionSeenAt` on the rows it
showed, so the next ones take their place. The notice is a live query over Dexie, so it appears in every
open tab and disappears from all of them together.

One record never holds up another. When D1 can't store a record, the Worker rejects that one and goes on with
the next:

- `reference_missing`: a check-in names a meal that D1 doesn't have, or a catalog row names another row it
  doesn't have, such as a name for an unknown food. The answer is the same when another household has it. The
  Worker doesn't remember this one, because what is missing can still arrive. The device sends the record
  twelve times, with pauses that double, which takes a bit over an hour. Then the rejection counts, with a
  notice. A new edit starts again. A check-in doesn't count its tries while the device still has to send the
  meal, because that can wait for its recipe as long as it takes.
- `record_not_storable`: it breaks another rule of the schema, so D1 will never take it. So does a recipe or
  meal with a damaged food or unit ID: one that is not random and did not ship with the app either. An import
  drops such an ID, and the line keeps its own words.

A request that is refused for one malformed record is halved until that record stands alone, in a push and in a
backfill. Every other failure, such as an outage, fails the whole request, and the device retries all of it.

A record's changes always go together, and an edit that waited until after a deletion stays part of the
deleted record.

A backfill can wait long, so the device looks at the record again before it sends one. What someone changed
here since goes with its own change, and the backfill brings the other conflict groups as they are now. It is
dropped when nothing is left, or when the record was deleted since, here or elsewhere. A change from another
device never replaces it: the server compares the two.

An agent can only note a food it can see, or one that already has a preference.

### 8.7 Recipe versions shared with a household

Recipes and their versions are private to their owner and sync in the owner's user audience. A household
also receives, read-only, every version of a recipe that one of its live recipe-following meals follows, so
every member resolves the meal to the same version. It never receives the recipe itself, so another
member's recipe never appears in a member's menu.

This shares nothing new. Planning already showed the household the full recipe, and a meal copy kept it.
Following keeps that view current, and only for recipes a member chose to plan there. A household stops
receiving new versions once no recipe-following meal there follows the recipe.

- **Only current members' recipes.** A household follows only the recipes of its current members, so it
  receives every version of each recipe it follows, and only current members' versions are shared. When
  a member leaves, the household's meals of their recipes become meal copies (§4.3), and their later edits
  stay private. Every reader therefore resolves a meal among all the versions of its recipe it holds: a
  device, a Worker read such as an MCP tool, and an export. A Worker read takes the versions of a
  recipe only while a live meal of the household follows it, checked in the statement that reads
  them, so a departure between its meal read and its version read leaves the leaver's versions out.
- **Who may follow.** A meal may start following a recipe only while the recipe's owner is an active
  member of the household, and only when the writer owns the recipe or the household already receives it,
  because a live recipe-following meal there follows it. Anyone else can see the recipe only through a
  meal copy they write themselves, so following it would share what they never saw. The Worker checks
  every write that makes a meal follow a recipe it did not follow in D1, live or backfill, before it
  stores or shares anything, and rejects the rest with `recipe_not_shared`. The write commits only while
  the owner is still a member, so it never lands after the departure that copied the household's meals.
  The rejection carries no recipe content, and the device shows the §8.6 notice.
- **Who may version.** The Worker rejects a version of a recipe that D1 holds, or holds versions of, under
  another owner, with `recipe_not_owned`, and one whose content is not that recipe. Otherwise a member could
  version another member's followed recipe and change what the household's meals show. A device never
  rewrites or deletes a version: a push of an existing version ID, or a deletion of one, is rejected as
  `recipe_version_immutable`.
- **Wire.** Household pulls and bootstrap pages carry `recipeVersion` changes with the complete version.
  They are pull-only: a household push of a `recipeVersion` is malformed.
- **Order.** User and household scopes sync independently, so a meal can reach D1 before its recipe's
  versions. A meal that starts following a recipe D1 holds no version of gets no receipt, so the device sends it
  again after its recipe sync, and the rest of the request goes through. One that starts following a
  purged recipe is rejected as `tombstoned_entity`. When D1 never had that meal, its device turns it into a
  meal copy of the version it shows and sends that, with its check-in, so neither is lost. A meal that
  already follows a recipe keeps syncing after the recipe is deleted or purged.
- **Fan-out.** The D1 transaction that commits a version also appends it to every household that holds a
  live recipe-following meal of its recipe and that its owner belongs to. It commits only while those are
  still exactly the households that receive it. A meal that starts
  following a recipe its household did not follow yet appends every version of the recipe, and commits
  only while no version of the recipe was written since it read them. Each bootstrap page carries the
  versions of the recipes its recipe-following meals follow.
- **Device apply.** A device stores shared versions in `recipeVersions` beside its own profiles' versions.
  A version is immutable, so storing one that is already there changes nothing.
- **Free use.** Without sync, every profile on a device shares one Dexie database, so recipe-following
  meals resolve locally with no Worker or D1 request.

### 8.8 Catalog rows shared with a household

A person's catalog rows in review (§5.5) sync in their own user audience. Each of their households also
receives them, read-only, so a meal shows the same food to every member.

- **Fan-out.** The D1 transaction that commits a submitted row also appends it to every household its
  submitter is an active member of. The transaction that records a new membership appends everything the
  joining person has in review.
- **Bootstrap.** The first page of a household bootstrap carries every row its active members have in review.
  It also carries what the household keeps after a submitter leaves: the foods and units in review that its
  meal copies use, with their submitter's own names and weights, and the names its preferences point at.
  Anyone else's name for the same food or unit stays private to their households. The member who asks also
  gets the rows that their own recipes and preferences use, which nobody else receives. The page also lists the
  household's active members, and the device ends the membership of anyone missing from it.
- **On the device.** Several people can share one device, so the picker and exports check too: someone's rows
  show only to people who are active members of a household with them now. A detached member (§4.3) shares
  nothing new in either direction. Both sides keep the rows their retained records use.
- **Wire.** Household pulls and bootstrap pages carry shared catalog rows. They are pull-only: a household push
  of a row without its `householdId` is malformed.
- **Rows a household keeps.** They sync in the household's own audience under the same entity kinds, like its
  meals: any member pushes them, and they stay when the person who added them leaves. They never enter a user
  audience, another household's bootstrap, or the rows a joining person brings.
- **Order.** User and household scopes sync independently, so a recipe or meal can reach D1 before a food or
  unit it uses. It is stored with the ID all the same (§5.5). Only a row about another row waits (§8.6).
- **Device apply.** A device stores shared rows beside its own. It keeps its own copy when that is newer or
  has not uploaded yet.

### 8.9 Uploaded pictures

A picture travels beside the sync protocol, because its bytes don't fit an envelope. `PUT` and `GET
/api/auth-slots/:slot/pictures/:id` send and fetch one file.

- **Upload.** A device sends a picture once a recipe or meal there shows it and its person has the plan. Someone
  without the plan keeps their pictures on the device, and they upload when a plan starts.
- **Download.** A device fetches the pictures that its recipes, versions, and meals name and it does not have,
  newest first, so they show offline and go into a backup.
- **Order.** A recipe can arrive before its picture. The device tries again after 30 seconds, then after twice as
  long each time, up to an hour, and at once when it comes online.
- **Cost.** Transfers start on a local change, never on a poll, and without the plan there are none. One tab runs
  them at a time, and the others wait to take over.

## 9. Import and export

V1 portable archives are unencrypted ZIP files with:

- `manifest.json`: format/contract version, creation UTC time, exporter user ID, app version, content counts;
- `users.json`: safe display attribution only;
- `households.json`, `recipes.json`, `meals.json`, `check-ins.json` containing complete visible aggregates;
- `taxonomy.json` containing the visible catalog rows in review (rows in production ship with the app), and
  `preferences.json`;
- `recipe-versions.json` holding the versions of the exported recipes;
- `deleted-recipes.json` and `detached-households.json` when visible;
- `picture-<id>.webp` or `.jpg` for each uploaded picture the archived records show.

Pictures go in newest first until the archive reaches its size limit, and the export says how many did not fit
or are not on the device yet. Records that become the importer's own get copies of other people's
pictures under IDs of the importer's, because a picture has one owner. An import also brings a picture that a
record already on the device shows and the device does not have. Such a picture stays its owner's, and from
someone else's archive only a file that matches its ID counts.

The active user may export everything they can see, including complete accessible household snapshots and
recoverable deleted recipes. `meals.json` holds both meal kinds. A recipe-following meal stays a reference
only when the archive holds its recipe and the version it resolves to: the exporter's own recipe, live or
deleted but not purged, in a household the exporter still belongs to. Every other recipe-following meal is
exported as a meal copy of the version it resolves to on the exporting device, because the archive holds
only the exporter's unpurged recipes. A fork holds no recipes, so each of its meals is a meal copy. A recovery archive resolves its
meals the same way, before it leaves out other members' versions. Only a check-in on a meal exported as
recipe-following keeps its pin, which names a version in the archive; every other check-in's pin is cleared,
because its meal holds its own content. Import requires each recipe-following meal's recipe and each pinned
version to resolve among the imported or local records. Versions import insert-only: a version already on the
device stays as it is. A recipe kept local brings none of its archived versions, so its meals keep showing the
local recipe, and a check-in pinned to one of those versions pins nothing. A catalog row already on the
device stays as it is, and another person's row comes in as the importer's own submission, because only its
submitter can sync it. An import never reveals more than the archive holds. A
restored record points at a local row only when everything in review that the row brings along comes from
the importer or from someone in every household of the importer. A local record that still equals the
archived one stays untouched. Otherwise the archived row comes in under a new ID and the local one stays as it is. Credentials, PIN verifiers, billing capability,
sync clocks/cursors/outbox, leases, and MCP secrets are excluded. URL media/provenance is included;
third-party bytes are not fetched.

What a household keeps to itself is in the archive only when the archive holds that household. After the
exporter left, only the rows their retained records use are. It restores into the same household, or into the
local copy that takes its place. Any other link to a row the archive does not hold is cleared, so the line
restores with its own words.

Empty restore preserves IDs. Merge no-ops identical IDs and asks `keep local`, `replace`, or `import as copy`
for divergent collisions, with a bulk choice. Copy remaps the complete reference graph. An importing user owns
copied user recipes, and a recipe imported as a copy brings copies of its versions, with pins and
recipe-following meals remapped to them. Archived household identity restores only for a current WorkOS member; otherwise records
become a new local household with preserved display attribution and new IDs. Files never grant membership or
silently win by timestamp.

## 10. PWA and service worker

- Precache the versioned application shell and immutable build assets; use cache-first only for hashed assets.
- Navigation uses network-first with cached shell fallback. Never cache auth, billing, invite, sync, import, or
  MCP responses.
- Install downloads in the background. Activation waits until commands/transactions finish and all tabs agree
  to reload. A critical update may force reload only after local commits complete.
- `versionchange` closes old Dexie connections. One installation never runs two application/schema writers.
- Offline reopen boots from cached shell and Dexie without checking authentication or billing.
- Photos on other websites that someone has seen stay available offline, on that device only. The service worker
  asks the website for a readable copy first. Without permission to read it, the browser hides the response and
  counts far more than its size: Chromium 149 counted 8.9 MB for a 300 KB photo, against 0.3 MB for a readable
  one. The cache holds at most 250 MB and 5% of the browser's quota, counts 10 MB for each hidden photo, and
  drops its oldest photos first. A device without space left drops all of them to make room for recipes. A
  readable copy older than a day still shows at once, and the service worker then fetches it again. A hidden one
  only shows offline and is never replaced, because a hidden response can be an error page. A proxy through
  the Worker would avoid the difference, but free use never calls it.
- The service worker does not own domain state in v1. Later background sync must acquire the same Dexie
  per-auth-slot lease as the page and pass the identical protocol test suite.
- The planner has one address for every language, so one cached shell serves them all. Its language is the
  choice made on this device (`localStorage`, set by the homepage or Settings), else the active profile's
  locale, else the browser's. A translated address such as `/nl/plan` redirects to `/plan` and counts as a
  choice; offline, the service worker does the same redirect. Only the homepage has an address per language.
- Pages the server draws for a person, such as Connect, can't read that choice and follow `Accept-Language`.
- A household's locale is separate: it decides the names of foods and units, not the interface.

## 11. Required proof and release gates

These are implementation proofs, not unresolved product decisions:

1. WorkOS staging: retain Alice and Bob independently; targeted refresh/revocation; Hosted AuthKit add-profile
   or custom-UI fallback; sealed cookies below 4,096 bytes on Chrome, Firefox, Safari, iOS, and Android.
2. Stripe test mode plus WorkOS staging: one Product/multiple Prices, weekly/monthly/yearly checkout, one trial
   per user and household, webhook disorder/idempotency, billing transfer, 30-day grace, a switch in a trial and
   one that starts after a paid period, cancellation, withdrawal with a full cash refund, deletion without a
   refund after that, and deletion recovery.
3. Sync model tests: live D1 ordering, staleness-threshold backfill window, month-old stale upload, edit revival
   within and rejection beyond the threshold, visible rejection feedback, idempotent retries,
   lapse/resubscription, expired cursor bootstrap, tombstone expiry, revoked membership, two-profile device,
   recipe versions shared with a household, two devices resolving a meal to the same version, and a purge
   keeping the versions of a recipe a meal or check-in references.
4. Schema round trips: every prototype field and constraint, especially taxonomy aliases/conversions,
   instruction-event discriminants, confidence ranges, source fidelity, and import copy reference remapping.
5. PWA browser tests: first install, offline reopen, multi-tab update, quota abort, migration recovery, and no
   routine Worker/D1 requests for free content use.
6. MCP: stateless 2026-07-28 discovery and legacy stateless compatibility, every preset/scope, plan/membership
   revocation on next request, and parity with HTTP domain commands.
7. UI preservation: every in-scope prototype route is present; prototype interaction/unit tests are retained;
   screenshot and browser comparisons cover phone and desktop calendar modes, the custom scroll SDK, drag/drop,
   keyboard planning, recipes, profiles, household settings, preferences, billing, and focused check-ins.

## 12. Implementation frontier

Implement vertical slices in this dependency order:

1. shared Effect primitives and exact aggregate schemas;
2. shared single-device Dexie, live queries, commands, outbox, profiles, and recovery;
3. recipes/taxonomy, then meals/check-ins and the real dashboard entirely offline;
4. WorkOS auth slots, organizations, cached permissions, and custom D1 invite administration;
5. normalized D1 mappings and push/pull/bootstrap/backfill protocol;
6. Stripe billing, trials, grace, transfer, switching, withdrawal, and deletion saga;
7. stateless MCP over the same server domain commands;
8. PWA update/offline hardening, import/export, full browser matrices, and cutover gates.

No implementation slice may introduce HTTP-hydrated dashboard state, per-user Dexie databases, service-worker
domain authority, client-timestamp ordering for routine live sync, D1 content traffic for free routine use, or
a second paid tier. No slice may redesign or substitute an in-scope prototype UI without an explicit later
product decision.

### 12.1 Future scope (not planned for v1)

- **WebSocket push.** Replace foreground polling with server push of new sequences.
- **Device-only data for MCP.** Use Cloudflare Tunnels so MCP can read data that exists only on a device and
  was never synced to D1.
- **Recipe version collection.** V1 keeps every version (§5.2). Revisit with a simple, safe rule if storage
  matters.
- **Change history for product analysis.** Keep ordinary changes beyond 90 days to study how people plan and
  cook. This conflicts with the 90-day retention rule in §8.3, so it needs a privacy decision before any
  design work.
