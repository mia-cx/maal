# Maal Design System

## Point of view

Maal is a kitchen board, not a corporate spreadsheet. Weekly planning breaks down when an interface looks like an ERP grid packed with tiny borders and gray boxes. Maal pairs bright daylight-ceramic light surfaces and cast-iron dark surfaces with tactile, pick-up-and-place meal cards and a single warm focal accent (`#fe7156`).

## Color tokens

Defined in `src/routes/layout.css` and shared by `/plan` and `/`:

- **Brand salmon (`--brand-salmon`)**: `#fe7156`. Used strictly in two pairings: `#fe7156` on white/near-white (light) or near-black (dark), and pure `#ffffff` on `#fe7156`. Never dark text on salmon, and never a darkened salmon.
- **Light surfaces**:
  - `--background`: `oklch(0.996 0.002 60)` (daylight ceramic white)
  - `--surface-subtle` / `--sidebar`: `oklch(0.968 0.004 65)` (soft porcelain wash for the sidebar and undated meal pool rail)
  - `--surface-weekend`: `oklch(0.982 0.003 65)` (subtle weekend column rhythm)
  - `--card`: `oklch(1 0 0)` (lifted draggable meal cards only — never nested)
  - `--foreground`: `oklch(0.18 0.008 45)` (deep charcoal ink)
  - `--muted-foreground`: `oklch(0.46 0.012 50)` (readable warm slate, >6:1 contrast on white)
- **Dark surfaces**:
  - `--background`: `oklch(0.15 0.005 40)` (near-black cast iron)
  - `--surface-subtle` / `--sidebar`: `oklch(0.185 0.006 42)`
  - `--surface-weekend`: `oklch(0.168 0.005 42)`
  - `--card`: `oklch(0.22 0.007 42)`
  - `--foreground`: `oklch(0.97 0.004 60)`
  - `--muted-foreground`: `oklch(0.71 0.012 52)`
- **Mental-load indicators** (always paired with familiarity text and time metadata):
  - `--meal-load-low`: herb green (`oklch(0.60 0.14 152)` / dark `oklch(0.73 0.14 152)`)
  - `--meal-load-medium`: sky cobalt (`oklch(0.58 0.14 238)` / dark `oklch(0.74 0.13 238)`)
  - `--meal-load-high`: plum violet (`oklch(0.56 0.16 292)` / dark `oklch(0.75 0.15 292)`)

## Typography

- **Display, headings, calendar numerals**: `Lexend` (weights 500, 600, 700). Open counters and generous spacing reduce visual crowding for ADHD readers while giving dates and headlines a distinct geometric warmth.
- **UI copy, ingredients, tabular times**: `Inter Variable` with `tabular-nums` for all times, durations, dates, and ingredient quantities.

## Shape, density, and elevation

- Content sits on one flat surface; elevation appears only for draggable meal cards, floating controls, and dialogs. No nested cards.
- Meal cards use `rounded-xl` (`12px`), a 3px inset vertical load capsule on the left edge, generous internal padding, and a crisp hairline ring.
- Multi-day columns use a `156px` minimum column width so seven full days breathe cleanly at `1440px` and two full days fit comfortably at `390px`.

## Motion tokens

Aligned to `transitions-polish`:

- Durations: `--duration-stagger: 40ms`, `--duration-micro: 80ms`, `--duration-quick: 150ms`, `--duration-fast: 250ms`, `--duration-medium: 350ms`, `--duration-slow: 400ms`, `--duration-very-slow: 500ms`.
- Easings: `--ease-smooth-out: cubic-bezier(0.22, 1, 0.36, 1)`, `--ease-in-out: ease-in-out`, `--ease-out: ease-out`, `--ease-bounce: cubic-bezier(0.34, 1.36, 0.64, 1)`.
- Scroll scenes on `/` animate only GPU-composited `transform` and `opacity` via CSS scroll-driven timelines (`animation-timeline`) with a lightweight scroll-progress custom property (`--p`) for pinned scenes, collapsing cleanly under `prefers-reduced-motion: reduce` and without JavaScript.
