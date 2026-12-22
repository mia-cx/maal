# Open questions

## 1. Can the staging database be wiped so PR #188 can merge?

[PR #188](https://github.com/mia-cx/maal/pull/188) replaces the old migrations with one clean starting point, which only applies to an empty database. Merging to `main` deploys to staging, so staging has to be wiped first.

- **What goes:** every recipe, meal and household synced to staging. Exports made on staging before the wipe can't be imported afterwards.
- **What happens on a yes:** save a restore point, wipe staging, merge, then check that staging works. Production isn't touched.

Answers:

- "wipe staging": nothing there needs keeping.
- Name the recipes to keep, and they are saved before the wipe.
- "not yet": the PR stays open, and the work that builds on it (#183 to #186) waits.

## 2. Can `vole --here --yes` run on Hephaestus?

It cleans up finished worktrees. The disk is almost full, with about 10 GB of 387 GB left, and builds and tests fail once it runs out.

Answers:

- "run vole"
- "no": the worktrees stay, and space has to come from somewhere else.
