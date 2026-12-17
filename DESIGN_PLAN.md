# PunchList Pro: Frontend Design Plan

Review date: 2026-12-17. Based on the live app with your real account at desktop (1440), tablet (1024) and phone (375) sizes, plus a scan of all 13 CSS files and 30 components.

**Who it's for.** Facility admins, general contractors and trade subcontractors at UMBC who walk buildings with a tablet, drop pins on drawings, and close items out.

**The main job.** Find the drawing, mark the defect, and get it fixed and signed off.

**What follows from that:** the tablet blueprint viewer is the product, and every other screen supports it.

---

## Part A: What I found

### A1. Overall impression
The app is clean and calm, with a consistent warm palette. But it reads as a generic SaaS kit rather than a construction tool:
- Identical rounded cards with soft shadows.
- An icon chip in the corner of every stat card.
- Monospace labels and `A · B · C` text strings everywhere.
- Warm off-white paper with an amber accent.

None of it is wrong. None of it looks like it came from a job site. The most specific asset you have, your real drawings with pins on them, is visually the quietest thing on screen.

### A2. Measured inconsistency

| Measure | Now | Target |
|---|---|---|
| Inline `style={{…}}` blocks in JSX | **641** (Team 138, Viewer 130, Settings 106) | under 40 (dynamic values only) |
| Hard-coded hex colors | **636 in CSS + 356 in JSX**, 97 unique | 0 outside the token file |
| Distinct font sizes | **30** (including 9.5, 10.5, 11.5, 12.5, 13.5, 14.5 px) | 7-step scale |
| Distinct box-shadows | **61** | 3 elevation levels |
| Distinct border-radius values | **29** | 4 |
| z-index values | **17** (2 … 1000) | 6 named layers |
| `!important` | 31 | 0 |
| Breakpoints | 480 / 640 / 768 / 820 / 900 / 1180 | 3 (600 / 1024 / 1280) |
| Largest components | BlueprintViewer 2,000 lines, App 1,816, Team 1,618 | split by responsibility |

### A3. Critique (design-critique framework)

**Usability**

| Finding | Severity | Recommendation |
|---|---|---|
| Pins scale with zoom: 18×26 px on a tablet, about 8 px on a phone. Nearby pins overlap. (B9 in the improvement plan.) | 🔴 Critical | Keep pins a constant size on screen, with a 44 px tap target and clustering (D2). |
| On a phone, the dashboard shows four stacked stat cards (about two screens) before the first punch item. | 🔴 Critical | Put the list first; compress the stats into one strip (D3). |
| The "Trades on Sheet" panel covers the sheet-ID badge, and the breadcrumb covers the drawing's title block. (B12.) | 🟡 Moderate | Move overlays to the edges and reserve space when fitting the sheet (D2). |
| The desktop rail shows icons only at 1440 px, though there is plenty of room for labels. | 🟡 Moderate | Show labels at 1280 px and up; icons only below that. |
| The "Synced" badge is a demo toggle ("Click to cycle offline sync state"). | 🟡 Moderate | Show the real sync state from the offline queue. Make it read-only. |
| The Team list shows empty avatar circles for 3 of 4 people. | 🟡 Moderate | Show initials on a tint taken from the role. |
| The Critical / Overdue card shows "0" with a full orange bar labelled "4 high priority". | 🟡 Moderate | One number per idea. Use a neutral bar at zero. |
| Documents shows "Blueprint Sheet" in the **Size** column, and raw file-style names. | 🟢 Minor | Show the real size; name sheets as `A-101 Engineering, Ground Floor`. |
| Settings shows 8 stock-photo "role avatars" and a "SOC 2 Type II Certified" badge. | 🟢 Minor | Remove the gallery (upload or initials only). Remove the unverified badge. |

**Visual hierarchy**
- **Dashboard:** the eye lands first on four equal stat cards, then the orange "Open Blueprint" button. It should land on *what needs doing*: the punch list and the items waiting for your approval.
- **Viewer:** the eye lands on the black breadcrumb chip and the floating panels, not on the pins.
- **Landing page:** the hero headline is a large grey block of three centred lines, with a mock drawing under it. The drawing is the best thing on the page but sits below the fold.

**Consistency**

| Element | Problem | Fix |
|---|---|---|
| Type | Manrope plus JetBrains Mono for IDs, dates and labels; 30 sizes | One family with a width axis and tabular figures; 7 sizes |
| Color | Amber is the brand color, the Electrical trade color and the "in progress" status at once | Separate brand, trade and status color sets |
| Text joining | `Engineering Building · Ground Floor` and `0 GC · 0 Admin` throughout | A real line break or a short label |
| Casing | "CREATED" next to "Punch Assigned"; "NATHAN" next to "Muhammad" | Sentence case for events; names as entered |
| Buttons | 3 sizes and 4 corner radii in the dashboard header alone | One button component with 3 sizes |

**Accessibility**
- **Contrast failures** (WCAG AA needs 4.5:1 for normal text):
  - White text on the main amber button (`#D97706`): **3.19:1**.
  - Amber text on white: **3.19:1**.
  - Amber on light amber: **2.86:1**.
  - "Resolved" chip: **3.00:1**.
  - "Open" chip: **3.57:1**.
- **Touch targets:** pins and several icon buttons are under 44 px. Seven `pointer: coarse` media rules exist, but the targets aren't consistent.
- **Small text:** 128 rules set 9.5–11.5 px text, too small for gloved field use outdoors.
- **What's already right:** 24 `:focus-visible` rules exist, 7 files respect reduced motion, and every `<img>` has an `alt`.

### A4. What works well (keep)
- **Real drawings rendered sharply.** The pdf.js output at 4K is excellent.
- **The landing page's live mock sheet with pins.** It's the right idea for the hero.
- **The building and level picker.** It's fast, searchable and keyboard-driven.
- **Bottom tab bar on phones**, with clear icons and labels.
- **A trade color system already exists.** It just needs to be separated from the brand and status colors.

---

## Part B: Design direction, "Field Set"

### B1. Concept
The app should feel like **a clean drawing set carried by someone in a hi-vis vest**:
- Drawing-set conventions: title blocks, condensed sheet lettering, redline markup.
- Field-gear conventions: high-visibility orange with dark text, big gloved-finger targets, readable in sunlight.

**Where the boldness goes: the pins.** They become redline markup callouts on the drawing, which is how architects and inspectors actually mark defects. Everything around the drawing stays quiet and grey so the drawing and the redlines win.

### B2. Color tokens (5 core and 3 functional)

| Token | Hex | Role |
|---|---|---|
| `--vellum` | `#F2F4F3` | App background: a cool, slightly green-grey tracing-paper tone. This deliberately moves away from warm cream. |
| `--sheet` | `#FFFFFF` | Surfaces, and the drawing itself |
| `--graphite` | `#22282B` | Text, rail, borders at 100%, 60% and 14% |
| `--hivis` | `#FF6A13` | Primary action fill **with graphite text** (contrast 5.2:1). Used for at most one button per screen. |
| `--redline` | `#C4122F` | Pins, markup, critical priority (6.0:1 on white; white numbers on it are also 6.0:1) |
| `--blueline` | `#1D5FA6` | Links, selection, focus ring (6.5:1) |
| `--go` | `#17703A` | Resolved / approved (6.2:1) |
| `--hold` | `#8A5A00` | Waiting / in review (5.9:1) |

**Rules:**
- Trade colors stay as a separate set of 8, used only on pin heads and trade badges. Each gets a dark text variant at 4.5:1 or better.
- Status chips use a light tint background with dark text (every pair at 4.5:1 or better), plus an icon, so color is never the only signal.
- Orange means "act". It is never used for decoration, charts or trades.

### B3. Type
- **Family:** *Archivo* (variable: width 62–125, weight 100–900), self-hosted with `@fontsource-variable/archivo` so it works offline in the field and makes no request to Google Fonts.
  - **Condensed width (wdth 75), semibold:** sheet numbers, pin numbers, page titles, and table headers. This echoes title-block lettering.
  - **Normal width:** all body text and controls.
  - **Tabular figures** (`font-variant-numeric: tabular-nums`) for IDs, dates and counts. This **replaces JetBrains Mono**.
- **Scale** (a 1.2 ratio from 15 px, the base for field readability): 12 · 13 · 15 · 18 · 22 · 27 · 32 px. Nothing below 12 px.
- Sentence case everywhere. No tracked all-caps labels, and no extra label lines above headings.
- Line length: 72 characters or fewer for prose (Settings help text, empty states, Terms and Privacy).

### B4. Space, shape, depth
- **Space:** a 4 px base: 4 · 8 · 12 · 16 · 24 · 32 · 48 · 64.
- **Radius:** 4 for chips and inputs, 8 for buttons and rows, 12 for panels and dialogs, full for avatars and pins. Hierarchy shows in radius: the more it floats, the rounder it is.
- **Elevation, 3 levels only:**
  - *flat*: a 1 px border at graphite 14%.
  - *raised*: floating panels over the drawing.
  - *overlay*: dialogs and sheets.

  Most cards lose their shadow and use a border.
- **z-index layers:** `base 0`, `drawing-ui 10`, `rail 20`, `popover 30`, `sheet 40`, `toast 50`.
- **Breakpoints, 3:** `600` (phone → tablet), `1024` (tablet → desktop), `1280` (wide: rail labels, side panels).

### B5. Layout concepts

**Blueprint viewer, tablet landscape (the signature screen)**
```
┌─────────────────────────────────────────────────────────────┐
│ ≡  Engineering Bldg ▾  Ground ▾        ⟳ 2 waiting  (SA)     │  slim bar, 56px
├───┬─────────────────────────────────────────────────────┬───┤
│ ⌂ │                                                     │ ⊕ │
│ ▤ │            DRAWING (fills the space)                │ − │  zoom column,
│ ▣ │        ◯103 ─── leader         ◯104                 │ ⤢ │  edge-docked
│ ☺ │                 (3)  ← cluster                      │ ▦ │  layers
│ ⚙ │                                                     │   │
│   │ ┌──────────────┐                    ┌─────────────┐ │   │
│   │ │ A-101  Rev 1 │ ← title block chip │ EL 1  AR 2 ▾│ │   │  legend collapses
│   │ └──────────────┘                    └─────────────┘ │   │  to a chip
├───┴─────────────────────────────────────────────────────┴───┤
│              [  ● Drop pin  ]   ← one hi-vis action          │
└─────────────────────────────────────────────────────────────┘
```
- **Pins** are redline circles (32 px on screen at any zoom, 44 px tap area) with the item number in condensed figures. The selected pin gets a leader line to a callout card. Closed items become hollow grey rings.
- **The drop-pin button** is the single orange element on the screen.

**Dashboard: list first**
```
Desktop ≥1024                                   Phone <600
┌──────────────────────────────┬─────────────┐  ┌──────────────────┐
│ Field dashboard   UMBC Campus │             │  │ Field dashboard  │
│ ▕Open 4▕Critical 0▕Review 0▕Closed 0▕       │  │ ▕4▕0▕0▕0▕ strip  │
├──────────────────────────────┤ Needs you   │  ├──────────────────┤
│ #101  Testing        High  Open│  2 approvals│  │ #101 Testing     │
│ EL    Engineering, Ground      │ ─────────── │  │ EL  High · Open  │
│ #104  Showcase check …         │ Activity    │  │ #104 Showcase …  │
│ …                              │  …          │  │ …                │
└──────────────────────────────┴─────────────┘  └──────────────────┘
```
- The four stat cards become **one status strip**. Each segment is a filter button for the list below, so the numbers do something.
- **"Needs you"** (approvals for your role) moves above Activity. It's the only thing that can go orange.
- Left aligned throughout. Centred text only in empty states.

**Landing page**
- The hero shows **the live interactive sheet itself** at full width, with real-looking pins you can tap, plus a short left-aligned headline next to it.
- Copy states what the product does in a sentence ("Mark defects on the drawing. Track every fix to sign-off.").
- No one-colored-word headlines ("Smarter **Punch**, Stronger **Buildings**").

### B6. Review against the brief (what I changed from my first draft)
1. **First draft:** keep the warm cream background with a richer amber. **Changed:** that is the most common generated look and matches your current one. The cool vellum ground comes from tracing paper, and it makes the redline pins and orange action stand out more.
2. **First draft:** keep JetBrains Mono for IDs. **Changed:** monospace data labels are a stock tell. Archivo Condensed with tabular figures gives the same aligned columns while reading like sheet lettering.
3. **First draft:** a big-number hero stat row on the dashboard. **Changed:** a field user opens the dashboard to act, not to admire counts, so the list comes first and the stats became filters.
4. **First draft:** numbered "01 / 02 / 03" steps on the landing page. **Kept only** for "How it works", because that content really is a sequence (upload → pin → fix → sign off).

---

## Part C: Implementation plan

Each phase ships on its own. Phases D0–D1 are groundwork; D2 is where users see the biggest change.

### D0. Foundations (tokens and guardrails), about 1–2 days
1. Rewrite `styles/theme.css` as the single token source: B2–B4, with old names aliased to new ones so nothing breaks in one step.
2. Fonts:
   - Add `@fontsource-variable/archivo`.
   - Remove the Google Fonts `<link>` for Manrope and JetBrains Mono from `index.html`.
   - Preload the Latin subset.
3. Contrast:
   - Swap the primary buttons to hi-vis with graphite text.
   - Re-tint the status chips.
   - Add a unit test that checks every text/background token pair against WCAG AA.
4. Guardrails:
   - Add `stylelint` with `color-no-hex` (allowed in `theme.css` only), `declaration-no-important`, and a fixed z-index list.
   - Add an ESLint rule warning on `style={{` with literal colors.
5. One `breakpoints.css` with 3 custom media queries; delete the other 6 breakpoints as pages migrate.

### D1. Component primitives, about 3–4 days
Create `src/ui/` with small, styled components and remove inline styles as each is adopted:
- `Button` (primary / secondary / ghost / danger; sm / md / lg; lg = 48 px for field use), `IconButton` (always with `aria-label`, 44 px minimum).
- `StatusChip` (status → icon + label + tint), `PriorityChip`, `TradeBadge`.
- `Avatar` (photo or initials; tint from role).
- `Field`, `Select`, `Search` (one input style).
- `DataTable` (sticky condensed header, tabular figures, row → card layout under 600 px).
- `Panel`, `Sheet` (bottom sheet on phone, side panel on desktop), `Dialog`, `Toast`, `EmptyState`.
- `StatusStrip` (the dashboard filter strip).

**Order of migration** (most inline styles first): TeamPage → BlueprintViewer chrome → SettingsPage → NewPunchModal → Dashboard. Target: 641 → under 40 inline styles.

### D2. Blueprint viewer: the signature, about 4–5 days (includes B9, B12, B8)
1. **Constant-size pins:** move the pin layer out of the zoomed transform into a screen-space overlay positioned with `sheetToScreen(x_pct, y_pct)`.
2. **Redline callout style:** number in the head, trade color as a ring, hollow when closed. A leader line runs from the selected pin to its card.
3. **Clustering** for pins under 28 px apart: a count bubble that zooms in on tap.
4. **Overlay layout:**
   - The legend collapses into a chip at the bottom right.
   - The breadcrumb becomes the slim top bar.
   - Fit-to-sheet reserves that space, so the title block is never covered.
   - The sheet-ID badge becomes a "title block chip" (sheet number in condensed type, plus revision).
5. **Touch:**
   - Pinch-zoom and double-tap to zoom.
   - Remember each sheet's zoom and position.
   - Fit-to-width on open.
   - Optional "darken lines" for thin CAD linework.
6. **One motion moment:** dropping a pin.
   - The pin falls in about 180 ms and a redline circle draws itself around it.
   - Nothing else in the viewer animates on its own.
   - Reduced motion turns this into a simple fade.
7. **Accessibility:**
   - Each pin gets `aria-label="Item 103, Architectural, High, Open"`.
   - Arrow keys move between pins; Enter opens one.
   - The visible focus ring is blueline.

### D3. Dashboard and lists, about 2–3 days
- Status strip in place of the 4 stat cards. Tapping a segment filters the list, and the result is reflected in the URL.
- A "Needs you" panel showing approvals for the current role. An empty state says what to do next.
- Shared `DataTable` for the Dashboard, Documents and Team lists. On phones, each row becomes a 2-line card: number and title, then trade, priority and status.
- Recent activity:
  - Group admin events (account suspended or reactivated) apart from field events.
  - Use sentence case.
  - Use relative times ("10 min ago") with the exact time on hover or long-press.

### D4. Page passes, about 3 days
- **Documents:**
  - Real file sizes.
  - Friendly sheet names: `A-101 Engineering, Ground Floor`, with the filename secondary.
  - The type icon reflects PDF versus image.
- **Team:** initials avatars, a role legend that doubles as the filter, and confirmation dialogs for suspend and delete.
- **Settings:**
  - Remove the stock role-avatar gallery and the SOC 2 badge.
  - Group the sections as Profile, Project, Notifications, Offline and Permissions.
  - Show the real sync state.
- **Photos:** a tight thumbnail grid, a before/after pair view for "Completion" photos, and pinch-zoom in the lightbox.
- **App bar:** the real offline-queue badge ("2 waiting to sync"), rail labels at 1280 px and up, and an account menu with sign out.

### D5. Public pages, about 2 days
- **Landing:**
  - The live sheet becomes the hero, with a left-aligned headline and one hi-vis call to action ("Sign in").
  - "Try the demo" appears only when the server's demo mode is on (the API now reports it).
  - "How it works" keeps its four numbered steps.
- **Login:**
  - A single column on phones.
  - Remove the "Smarter Punch, Stronger Buildings" accent-word headline.
  - Error text says what to do ("Email or password doesn't match. Check both and try again.").
  - The forgot-password link gets a real message area instead of `alert()`.
- **Privacy and Terms:** 72-character line length and the new type scale.

### D6. Copy, motion and accessibility pass, about 2 days
- **Copy:**
  - Sentence case.
  - One name per action across a flow ("Drop pin" → toast "Pin dropped").
  - No stock description text (B11).
  - Empty states that invite action.
  - Errors that say how to fix the problem.
- **Motion:**
  - Remove the per-card hover lifts and the staggered entrance animations (13 keyframes → 3: pin drop, sheet/dialog open, toast).
  - Keep `prefers-reduced-motion` on all three.
- **Accessibility:**
  - Every icon-only button gets an `aria-label` (72 of 162 have one today).
  - 44 px targets under `pointer: coarse`.
  - Focus is trapped in dialogs and returned on close.
  - Live region for toasts and sync state.
  - 15 px minimum body text.

### D7. Quality checks, ongoing
- Playwright screenshot tests for Dashboard, Viewer, Documents, Team, Login and Landing at 375, 1024 and 1440 px.
- `vitest-axe` checks on each page component; the build fails on serious issues.
- Lighthouse on Login and Dashboard: Accessibility at least 95 and Performance at least 90 on a mid-range tablet profile.
- Before/after screenshots attached to each phase's PR.

### Summary

| Phase | Outcome | Effort |
|---|---|---|
| D0 Foundations | Tokens, Archivo, AA contrast, lint guardrails | 1–2 days |
| D1 Primitives | `src/ui/` kit; inline styles 641 → under 40 | 3–4 days |
| D2 Viewer | Constant-size redline pins, clustering, clear overlays, pin-drop moment | 4–5 days |
| D3 Dashboard | List first, status strip filters, responsive tables | 2–3 days |
| D4 Pages | Documents, Team, Settings, Photos, app bar | 3 days |
| D5 Public | Landing hero = live sheet, login rewrite | 2 days |
| D6 Polish | Copy, motion, accessibility | 2 days |
| D7 QA | Screenshot, axe and Lighthouse checks | ongoing |

About 17–21 working days in total. D0 + D1 + D2 alone deliver the largest visible improvement, on the screen your field teams use most.

**Suggested order:** finish Phase 1 deployment (security) first, then D0 → D2, then D1 for the remaining pages in parallel with D3.
