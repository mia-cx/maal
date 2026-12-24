# Direction

## Purpose

Maal is a local-first meal planner and recipe library for households. Planning on one device is free and
complete. A household subscription adds sync, collaboration, and MCP access.

## Heading

1. **First release on maal.is.** The open work is the
   [v1 milestone](https://github.com/mia-cx/maal/milestones).
2. **Unit conversion people can rely on.** Every amount shows in the units and names a person or household
   prefers, in their language. This is a key feature, not a convenience.
3. **Community corrections**, right after the first release: anyone can correct or add foods, units, names,
   and conversions.

## Current state

- `main` deploys to [staging.maal.is](https://staging.maal.is). Production has had no release.
- The database tables start from one clean version, for D1 and for the device.
- The catalog ships units and their names. It has no foods yet.

## Decisions

- **Foods, units, names, and weights are one global catalog.** People and households only store which of them
  they prefer. A contribution works at once for its submitter and their households while it is in review.
- **AI may seed the catalog in bulk.** Each row records whether it came from AI, a reference database, or the
  community.
- **Recipes and meals keep normalized tables** instead of JSON columns, so they can be indexed and counted.
- **One damaged record never hides the rest.** The app skips it, shows everything else, and says so.
- **People can delete their own account in v1.**
- **After the first release, migrations only go forward.**

The [specification](docs/architecture/local-first-rewrite-spec.md) holds the details, and
[CONTEXT.md](CONTEXT.md) the terms.
