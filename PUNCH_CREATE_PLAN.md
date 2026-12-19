# Punch creation, zoom and layout plan

Fixes for five reported problems, and one creation flow that works the same from everywhere. Each phase is its own pull request, in this order. Line numbers are from `main` at `16f2f66`.

| # | Problem reported | Cause found | Phase |
|---|---|---|---|
| 1 | Lists don't scroll | Dashboard's scroll container lets its cards shrink (below) | P1 |
| 2 | "+" (new punch) disappears on small screens | It lives only in the side rail, which is hidden below 820px | P2 |
| 3 | Icons need updating | Generic icons (`Plus`, `Layers`) that don't say what they do | P2 |
| 4 | Location picker and viewer zoom by themselves and run away | Five separate zoom bugs (below) | P3 |
| 5 | The two ways of creating a punch item behave differently | Three entry points, three coordinate systems | P4 |
| 6 | Creation form looks dated | ~960 lines of inline styles outside the design system | P5 |

## Status
- **P1-P3 built** on `feat/punch-p1-p3`. Checked with 191 unit tests and 35 Playwright checks in Chrome (12 new: scrolling at three widths, the mobile button, wheel bursts, zoom limits, clicks off the drawing, the form's picker).
- Changed from the plan while building:
  - The mobile button shows on Dashboard, Documents and Photos. Blueprints already has "New punch here" in its toolbar, where a floating button would cover the zoom controls.
  - There is no Blueprints item in the navigation; the map icon went on the building and sheet selector in the top bar.
  - A window resize keeps the zoom and only re-applies the limits; the view refits when a different sheet is shown or with the Fit button.
  - The table header does not stick: a table that scrolls sideways can't also stick to the page. Column titles scroll with the page.
  - The pin drawer's body could not scroll either (a flex child without `min-height: 0`); fixed with P1.
  - The form's picker now lays the drawing out at the sheet's own size, so it measures pins the same way as the viewer. This is the coordinate fix planned for P4, done early because P3 needed it. Pins saved from the picker before this change may sit slightly off on sheets whose shape differs from the picker box.
- **P1-P3 merged** (PR #12).
- **P4-P5 built** on `feat/punch-p4-p5`, not committed yet. Checked with 198 unit tests (7 new for the form) and 42 Playwright checks (7 new: both flows give the same x/y, phone steps, wheel bursts in the form, a full save with its toast, screenshots of the form at 375, 1024 and 1440px, axe).
- Changed from the plan while building P4-P5:
  - The form's map is `viewer/SheetPicker.jsx`, a compact viewer that shares the zoom engine, the coordinate maths and the trade colours with the full viewer, not the full viewer component itself. The full viewer still draws its own surface; sharing that too is a later refactor.
  - The sheet's other items show in the form as plain trade-coloured markers, not numbered pins: dimmed numbered pins failed contrast and were focusable buttons inside a hidden layer.
  - "Pick the spot in the full-screen viewer" is gone; "Full screen" now enlarges the drawing inside the form, so nothing has to be carried across pages.
  - The photo goes through `api.createPin`, which already compressed and uploaded a photo given with the pin. If it doesn't upload, the toast says so and offers to open the item.
  - On screens up to 820px the dashboard's New punch button is hidden; the floating button does the same job there.
  - Open question 2 is settled as recommended: from a button, the form starts on the sheet last viewed, with building and floor above it.
  - Field error text stays at the kit's 12px (`ui-field__error`); changing it would change every form.


---

## What's wrong today

### 1. Scrolling
- `.dashboard-container` (`Dashboard.css:6`) is a flex column with `overflow-y: auto`, but its children may shrink. A card with `overflow: hidden` gets squeezed to the window height and clips the list, so there's nothing left to scroll. The shared `.page-container` already guards against this (`theme.css:1022`, `> * { flex-shrink: 0 }`); the dashboard doesn't use it.
- The punch table is a second scroll box inside the page (`.dashboard-table-scroll`, `max-height: 640px`). On a phone the inner box catches the swipe, so the page seems stuck; on a short laptop window the 640px box is taller than the space left.
- Settings and the viewer's side drawer need the same check; Documents, Team and Photos use `.page-container` and are expected to be fine.

### 2 and 3. The "+" button and icons
- The only new-punch button is `.rail__compose` in the desktop rail (`AppShell.jsx:873`). Below 820px the rail is hidden and the bottom tab bar (`AppShell.jsx:945`) has no create action, so phones and narrow windows can't start a punch item except from the viewer's tool.
- It uses `Plus`, the same icon as "add member" and "upload". Blueprints use `Layers`.

### 4. Zoom running away
The location picker (`NewPunchModal.jsx:241-330`) and the viewer (`BlueprintViewer.jsx:306-385`) copy the same code, and share these bugs:

| Bug | Where | Effect |
|---|---|---|
| Wheel handler is React's `onWheel`, which is **passive** | picker `:266`, viewer `:372, :709` | `preventDefault()` is ignored: the page or modal scrolls **and** the drawing zooms |
| Every wheel event zooms by a fixed 15-18%, whatever its size | picker `:266`, viewer `:377` | A trackpad sends 30-60 small events per swipe, plus momentum after the fingers lift: one swipe goes from 100% to 500%, and it keeps zooming after you stop |
| `setPan` is called inside the `setZoom` updater | picker `:248`, viewer `:335` | Updaters must be pure. In development (StrictMode) the pan is applied twice; with fast events pan and zoom drift apart and the drawing slides away from the cursor |
| An 80ms CSS transition on every transform | picker `:722`, viewer `:741` | Each new wheel event measures a box that is still animating, so the zoom point jumps |
| The viewer refits whenever the sheet **object** changes, not the sheet | viewer `:324` | Socket updates (`App.jsx:420, :734`) replace `activeSheet` with a new object, so the view snaps back to "fit" while you're zoomed in |
| Pan has no limits | both | The drawing can be dragged or zoomed completely off screen with no way back except Reset |

### 5. Two ways of creating, three behaviours
| Entry point | What happens | Problem |
|---|---|---|
| Rail "New punch" (`App.jsx:1559`) | Modal, no location | Fine: you pick on the small map |
| Dashboard (`App.jsx:1575`) | No button: `Dashboard` never uses the `onNewPunch` it is given | The handler it is given pre-sets a made-up location (50%, 50%, "D-3"); wiring it up as is would save pins in the middle of the sheet |
| Viewer: Drop pin tool, then click (`BlueprintViewer.jsx:508`) | Modal with the clicked point | Coordinates aren't clamped: a click just outside the drawing gives 101% and the save fails with 422 **after** the form is filled |
| Modal: "Pick on full viewer" (`App.jsx:1793`) | Goes to the viewer with the drop tool, then back to the modal | Works, but you leave the form and come back to it |

The modal's small map measures clicks against its 250px box, but the drawing inside is letterboxed (`object-fit: contain`). The viewer measures against the sheet itself. **The same spot on the drawing gives different percentages** in the two flows, so a pin placed in the modal lands somewhere else in the viewer.

---

## P1. Scrolling (small)
1. `.dashboard-container`: `min-height: 0` and `> * { flex-shrink: 0 }`, as `.page-container` does. Better: make the dashboard use `.page-container` and keep only its own spacing.
2. Remove the inner `max-height: 640px` scroll box on the punch table. The page scrolls; the table header sticks (`position: sticky`) so column titles stay visible. Wide tables keep horizontal scroll only.
3. Check every scroll area at 375, 1024 and 1440px with a long list: Dashboard, Documents, Team, Photos, Settings, the pin details drawer, the quick search results and the modal bodies.
4. Add a Playwright check per page: with 60 stubbed items, the last row can be scrolled into view and the bottom tab bar doesn't cover it.

## P2. New punch everywhere, clearer icons (small)
1. **Phones and narrow windows (<820px):** a round "New punch" button above the bottom tab bar, bottom right, 56px, clear of the safe area. Hidden on pages where it makes no sense (Settings) and while a dialog is open. Same permission rule as today (`canDropPins`).
2. **Viewer:** the drop-pin tool button gets the same icon and the label "New punch here", so it reads as the same action.
3. **Icons** (lucide, already installed):

   | Use | Now | New |
   |---|---|---|
   | New punch (rail, mobile button, viewer tool) | `Plus` | `MapPinPlus` |
   | Blueprints | `Layers` | `Map` |
   | Punch list / dashboard | `LayoutDashboard` | `ListChecks` |
   | Photos, Documents, Team, Settings | unchanged | unchanged |

   One mapping in `AppShell.jsx` so the rail, tab bar and quick search use the same icon for the same thing.
4. Tests: the mobile button is visible and opens the creation flow at 375px; it isn't rendered for roles without `dropPins`.

## P3. One zoom engine for the viewer and the picker (medium)
New hook `src/hooks/usePanZoom.js`, used by both, replacing the two copies:
1. **One state value** `{ zoom, x, y }` changed by one pure function `zoomAt(view, factor, point)`. No setter inside another setter.
2. **Native wheel listener** added with `{ passive: false }` on the drawing only, so the page never scrolls while you zoom the drawing.
3. **Proportional wheel zoom:** `factor = exp(-deltaY * 0.0015)` (deltaY normalised for line and page modes), each event capped at ±20%. A trackpad pinch (`ctrlKey` wheel) uses a stronger rate. Momentum events then add up to a small, smooth change instead of a runaway.
4. **One update per frame:** wheel and pointer events are collected and applied in `requestAnimationFrame`. No CSS transition while a gesture is running; buttons and keys still animate.
5. **Limits:** zoom between "fit" ÷ 2 and 8× the fit scale; pan clamped so at least 80px of the drawing stays on screen.
6. **Refit only when it should:** when the sheet **id** changes or the container is resized (ResizeObserver), never when the same sheet is re-sent by a socket update.
7. **Pinch on touch screens** moves into the hook too, using the same limits.
8. **Shared coordinate helper** `screenToSheetPct(point, view, sheetBox)` returns percentages of the drawing itself, clamped to 0-100, or `null` when the point is off the drawing. Used for clicks, the cursor read-out and pin placement in both components.
9. Tests (Vitest): a burst of 60 small wheel events changes zoom by less than 2×; zoom and pan stay within limits; zooming in and back out returns to the same point; a socket update with the same sheet id keeps the zoom; `screenToSheetPct` is right with letterboxing.

## P4. One creation flow (medium)
1. **One entry function** in `App.jsx`: `startPunch({ sheetId, location, source })`. The rail button, the mobile button, the dashboard button (new), the viewer's drop tool and the modal's "pick on full viewer" all call it. No other code opens the modal.
2. **No invented locations.** Remove the unused 50%, 50%, "D-3" handler and give the dashboard a real "New punch" button through `startPunch`. Without a location the modal opens on the location step.
3. **Same coordinates everywhere.** Location is always a percentage of the drawing (P3's helper). A point placed in the modal shows in exactly the same spot in the viewer, and the reverse.
4. **The modal's map is the viewer** in a compact mode (same component, same zoom engine, pins of the sheet visible but dimmed), not a second copy. "Open full screen" expands it in place instead of leaving the form, so the draft never has to be carried across pages.
5. **From the viewer**, the modal opens with the location filled and shown as a small preview with "Move pin". From anywhere else it starts at "Choose location". Both end on the same details step and the same save call.
6. **Clicks outside the drawing** don't open the form; a short message says "Click on the drawing to place the pin".
7. Saving keeps today's API call (`handleAddNewPunch`), so no backend change.
8. Tests: the same click on the same sheet gives identical `x_pct`/`y_pct` through both flows; starting without a location can't save until one is chosen; a draft survives opening full screen and coming back.

## P5. Creation form redesign (medium)
Uses the D0-D7 design system (tokens in `theme.css`, `ui/` components, `Dialog` with the focus trap), and moves the ~960 lines of inline styles into `NewPunchModal.css`.
1. **Layout.**
   - Desktop (≥1024px): two panes. Drawing on the left (about 60%), details on the right. The location is always visible while filling in the form.
   - Tablet and phone: full-height sheet with two steps, "Location" then "Details", and a sticky footer with Back and "Create punch item".
2. **Location step:** building and floor selectors, sheet name, the drawing with zoom buttons, the placed pin in the trade's colour, and the grid reference (for example "C-4") next to it.
3. **Details step,** in the order people fill it in on site: title, trade (chips with the trade colours), priority (four segmented options), room, assignee, due date, description, photo.
4. **Validation** next to each field, in plain words ("Add a title", "Place the pin on the drawing"); the create button says what's missing instead of being silently disabled.
5. **States:** saving keeps the dialog open with a progress label; a failed save keeps everything entered and says why; offline saves say "Saved on this device, will sync". Toast after success: "Punch item #12 created" with "View on drawing".
6. Accessibility: keyboard placement of the pin (arrow keys move it 1%, Shift+arrow 5%), labels on every control, 44px touch targets, respects reduced motion.
7. Playwright screenshots of both steps at 375, 1024 and 1440px join the D7 baselines; axe passes.

---

## Order and size
| Phase | Branch | Depends on | Rough size |
|---|---|---|---|
| P1 Scrolling | `fix/scroll` | none | 0.5 day |
| P2 Button and icons | `feat/new-punch-everywhere` | none | 0.5 day |
| P3 Zoom engine | `fix/pan-zoom` | none | 1.5 days |
| P4 One creation flow | `feat/one-punch-flow` | P3 | 1.5 days |
| P5 Form redesign | `design/new-punch-form` | P4 | 2 days |

P1, P2 and P3 don't touch the same files and can run side by side. P4 and P5 follow in order.

## How each phase is checked
- Unit tests (Vitest) and the full frontend suite; backend untouched.
- Playwright screenshots at 375, 1024 and 1440px, plus axe.
- In the browser pane with stubbed data: scroll every page, create a punch item both ways and compare the stored coordinates, and zoom with mouse wheel, trackpad-sized wheel bursts and keyboard.
- After each deploy: Vercel runtime errors for the pin routes stay at zero.

## Open questions
1. Should the mobile "New punch" button show on every page, or only Dashboard and Blueprints? Recommendation: Dashboard, Blueprints, Photos.
2. When creating from the dashboard, should the location step start on the sheet last viewed, or ask for building and floor first? Recommendation: last viewed sheet, with the selectors right above it.
3. Is a pin without a location ever allowed (a general note for a floor)? Today the API requires a sheet and position; the plan keeps that.
