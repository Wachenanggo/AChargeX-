# AChargeX design-system audit

> Remaining work from this audit is AX-QA-002 (formerly AX-UI-002) in [TASK.md](../../TASK.md).

**Audited:** 2026-12-19  
**Branch:** `migration/cloudflare`  
**Status:** Initial source audit complete; overlay focus behavior improved; broader form, table and page-level accessibility verification remains open.

## Foundations

The current design system is implemented primarily in `apps/web/tailwind.config.js`, `apps/web/src/styles/index.css`, and `apps/web/src/ui/index.tsx`.

### Typography

- Inter weights 400–800 are loaded globally.
- JetBrains Mono 500/700 is loaded for numeric/technical values.
- Shared utility `.eyebrow` standardizes compact uppercase metadata.
- `.num` enables tabular numerals for prices, energy and identifiers.
- Many page headings and text sizes remain Tailwind literals rather than semantic typography tokens.

### Color tokens

| Family | Tokens | Use |
|---|---|---|
| Go / Network | `ax-green`, `ax-green-text`, `ax-green-deep`, `ax-mint`, `ax-mint-strong` | Brand/action/success |
| Go surfaces | `ax-bg`, `ax-card`, `ax-surface`, `ax-border`, `ax-muted` | Light app surfaces |
| Go status | `ax-busy`, `ax-busy-bg`, `ax-deal`, `ax-deal-bg`, `ax-reserved`, `ax-reserved-bg` | Status and offer states |
| Brand dark | `ax-navy`, `ax-navy-deep`, `ax-navy-card`, `ax-navy-line`, `ax-navy-sub` | Brand and dark surfaces |
| Control | `ctl-bg`, `ctl-panel`, `ctl-raised`, `ctl-line`, `ctl-text`, `ctl-sub` | Dark CSMS workspace |

Colors are defined in `apps/web/tailwind.config.js`. Some components still use one-off hex values for hover/disabled states and alert colors; consolidate only after checking rendered contrast and existing screenshots.

### Layout tokens

- Breakpoints: `sm=640`, `md=768`, `lg=1024`, `xl=1280`.
- Shared safe-area variables: `--safe-top`, `--safe-bottom`.
- Shared bottom navigation height: `--nav-h`.
- Card radius: 20px; card, sheet, float and FAB shadows are defined in Tailwind.
- `.scroll-x`, `.pb-nav`, and `.pt-safe` cover common horizontal-scroll, bottom-inset and safe-top patterns.
- Reduced-motion preferences are respected globally.

## Existing shared primitives

`apps/web/src/ui/index.tsx` currently exports:

- Brand: `Logo` (wordmark); app icon in `apps/web/public/images/app-icon.svg`
- Actions: `Button`, `ButtonLink`, `IconButton`
- Containers and filters: `Card`, `Chip`
- Fields: `Input`, `Select`
- Status and feedback: `StatusBadge`, `DemoBadge`, `Pill`, `Notice`
- Loading/empty states: `Skeleton`, `Spinner`, `EmptyState`
- Overlays: `Sheet`, `ConfirmDialog`
- Data/display: `Segmented`, `Stat`, `SectionTitle`

Control has a separate dark-workspace primitive set in `apps/web/src/control/ui.tsx`: `Panel`, `Kpi`, `Dot`, `CtlBadge`, `CtlButton`, and `PageHead`. This separate set is justified by the dark CSMS visual language, but shared interaction behavior and accessibility should remain consistent.

## Confirmed strengths

1. Brand, typography, light/dark palette and common component primitives already exist; a second parallel design system is not needed.
2. Mobile safe-area handling and reduced-motion behavior are global.
3. Go, Network and Control each have purpose-built navigation and surface styles.
4. Reusable feedback, empty, loading, field and dialog primitives exist.

## Gaps to resolve before marking AX-UI-002 done

1. **Semantic typography scale:** define a small set of named heading/body/label styles and migrate only repeated patterns; avoid a large token taxonomy.
2. **Semantic state contract:** standardize available/busy/offline/reserved/fault and success/warning/error presentation across Go, Network and Control. Do not use color alone to communicate status.
3. **Form consistency:** audit label, hint, error, disabled, required and focus behavior for Input/Select and any page-local fields.
4. **Overlay accessibility:** `Sheet` now moves focus into the dialog, traps Tab/Shift+Tab, restores focus to the invoking element on close, retains Escape dismissal and exposes its visible heading through `aria-labelledby`. `ConfirmDialog` inherits this behavior. Still verify with keyboard and screen readers in a real browser; background inertness and nested-overlay behavior remain open.
5. **Responsive tables:** Control tables use intentional minimum widths and horizontal scrolling; verify that the most important actions/columns remain discoverable on small screens.
6. **One-off styles:** identify repeated arbitrary hex values, radii and spacing before promoting them to tokens.
7. **Visual regression baseline:** capture and inspect Home, Find, Station Details, Charge Setup, Live Session, Network onboarding/management and Control at 320/390/768/1024/1440px plus iPad portrait/landscape.

## Recommended implementation order

1. Capture the baseline screenshots before visual changes.
2. Fix accessibility and functional inconsistencies in existing primitives.
3. Add only the semantic tokens proven necessary by repeated patterns.
4. Migrate page-local duplicates to shared primitives.
5. Re-run typecheck, unit/Worker tests, build, browser E2E and viewport screenshots.

## Changes made

- `apps/web/src/ui/index.tsx`: strengthened the shared `Sheet` overlay with focus entry, keyboard focus containment, focus restoration, and a heading-based accessible name. This also improves `ConfirmDialog`, which is built on `Sheet`.
- `Segmented` now implements roving tab focus and arrow/Home/End keyboard navigation while keeping the selected value controlled by its parent.
- Shared `Select` now accepts a caller-supplied stable `id` (or generates one), associates its visible label correctly, and supports the same hint/error description and `aria-invalid` contract as `Input`.
- Control and Network data tables now mark column headers with `scope="col"`; the Control connector-status dot exposes a screen-reader label so status is not conveyed by color alone.
- No brand, layout, or color-token changes were made. Existing screenshot evidence is retained as the visual baseline.

## Remaining verification

- Run the full CI suite after the overlay change.
- Verify keyboard-only operation and screen-reader announcements in a real browser; automated screenshot checks do not establish WCAG conformance.
- Add focused component tests for the Sheet focus lifecycle and Segmented keyboard behavior.
- Continue auditing page-local forms, responsive data tables, icon-only controls and status announcements before closing AX-UI-002.


### Additional accessibility pass (2026-12-19)
- Corrected the shared Sheet/ConfirmDialog accessible name to reference the visible dialog heading with `aria-labelledby` (rather than duplicating its text in `aria-label`). This keeps the announced name tied to the actual heading.
- Password-reset email now has native required/email semantics, email autocomplete and an email-optimized input mode. The sign-in and sign-up screens retain their existing custom validation behavior.
- Remaining verification is explicitly manual: keyboard + screen-reader testing, modal background inertness/nested overlays, color contrast/focus-visible review, and end-to-end form/status announcement checks. Source-level semantics do not establish WCAG conformance.

### Measured accessibility pass (2026-12-23, AX-QA-002)

`scripts/a11y.mjs` measures the running app with axe-core (WCAG 2.1 A and AA) and a keyboard. It replaces source review as evidence.

- **Focus colour:** `--focus` in `index.css`. Green `#007A55` on light surfaces, brand green on dark ones. Fields use `.field-focus`.
- **Dialogs:** `Sheet` renders outside `#root` and makes everything behind it inert. Only the top dialog takes keys.
- **`RadioGroup`:** arrow keys, Home and End for every group of `role="radio"` buttons. `Segmented` uses it.
- **`TableScroll`:** use it for every table that scrolls sideways. It has a name and takes keyboard focus.
- **`LoadError`:** use it next to every list. A failed request must not look like "none".
- **One `main` per page:** layouts provide it; `App.tsx` provides it for full-screen pages.

Still open: a person must try a screen reader (AX-QA-003). Automated checks do not prove conformance.
