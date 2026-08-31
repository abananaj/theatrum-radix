---
description: Guide to managing CSS styles, partials, and builds in WP Rig.
globs: assets/css/src/**/*.css, build-css.js
---

# WP Rig Styles & CSS

This guide describes how to work with CSS in WP Rig.

## Configuration & Features

Before writing or modifying CSS, you **MUST** reference the `config/config.json`.

*   **CSS Preloading:** Check `dev.styles.preload` for files automatically injected into every compiled CSS file (e.g., `_custom-media.css`). Avoid redundant `@import` statements for these files.

## CSS Structure

Source files are in `assets/css/src/` and processed by `build-css.js`.
All CSS files are built into `assets/css/` if they are not prefixed with a `_`.


## Common Style Tasks

### Change the header styles

1. Edit `assets/css/src/_header.css`
2. Run `npm run dev` to rebuild and watch
3. Header styles are imported via `global.css`

### Add a new CSS partial

1. Create `assets/css/src/_yourfile.css`
2. Import it in the relevant css file (ex. `assets/css/src/global.css`) with `@import "_yourfile.css";`
3. Run `npm run dev` to rebuild if dev server is not already running

## Visual Verification (Ralph Loop)

For visual changes, use Playwright to ensure regressions are avoided:

1.  **Baseline**: Run `npm run test:e2e:screenshot -- SCREENSHOT_NAME="before-change.png"` before editing styles.
2.  **Edit**: Apply your CSS changes.
3.  **Verify**: Run `npm run test:e2e:screenshot -- SCREENSHOT_NAME="after-change.png"` and compare the results in `tests/e2e/specs/screenshot.spec.ts-snapshots/`.
4.  **Component Focus**: Use `SCREENSHOT_SELECTOR` to capture only the element you're styling (e.g., `.site-header`).

## The Two-Tier Visual Feedback Loop (Measurement-First)

To prevent excessive prompt token inflation and speed up layout fixes, avoid blindly capturing full-page screenshots. Follow this highly optimized, two-tier visual loop:

1.  **Tier 1: Semantic Measurement (Fast & Token-Cheap)**
    Use the inspect utility to retrieve exact bounding dimensions, spacing, margins, and computed styles of one or more elements:
    ```bash
    npm run inspect -- --url "/my-page" --selector ".my-component"
    ```
    You can inspect **multiple selectors simultaneously** as a batch by passing them as a comma-separated list:
    ```bash
    npm run inspect -- --url "/" --selector ".site-header, .site-footer"
    ```
    You can perform **responsive breakpoint batch-inspections** across multiple viewports (e.g. `mobile` [375px], `tablet` [768px], `desktop` [1200px], or custom dimensions like `400` or `375x667`) simultaneously:
    ```bash
    npm run inspect -- --selector ".site-header" --viewport "mobile, desktop"
    ```
    This resizes the viewport, triggers media query reflows, and returns properties keyed by viewport size.
    
    *Layout Observations & Overlap Auditing:*
    The returned JSON includes a `layoutObservations` list that automatically flags potential container boundary overflows and element overlaps. **Always verify these observations carefully.** Overlapping elements (e.g., via absolute positioning, negative margins, overlapping grid cells) or container overflows (e.g., full-width elements or wide blocks) are often highly intentional parts of modern layouts. Do not assume an observation indicates a layout failure unless it contradicts design specifications.

2.  **Tier 2: Aesthetic Verification (Visual Fallback)**
    Only take screenshots when visual rendering issues cannot be expressed by layout properties (e.g., text overlapping, background image misalignment, custom rendering/z-indexing bugs, or color choices):
    ```bash
    npm run inspect -- --url "/my-page" --selector ".my-component" --screenshot
    ```
    If multiple viewports or selectors are requested with `--screenshot`, individual cropped screenshots will be generated for each permutation (e.g., `inspect_site-header_mobile.png`, `inspect_site-header_desktop.png`), allowing direct local responsive design reviews.
    
    These are saved locally under `artifacts/inspect/` for local developer review—do not print raw image binary context back into your agent prompt. Temporary inspect artifacts are automatically cleaned up when compiling the production theme via `npm run bundle`.

## Methodical Implementation Workflow

To manage the cognitive overhead of WP Rig's distributed CSS architecture, follow this step-by-step approach:

1.  **Drafting**: Create a single new CSS file in `assets/css/src/` (e.g., `assets/css/src/_temp-feature.css`).
2.  **Inclusion**: Temporarily `@import` this file at the end of `global.css` (or the relevant main entry point).
3.  **Iteration**: Implement all styles for the feature in this one file.
4.  **Verification**: Use the **Visual Verification** process above to confirm the styles work as expected.
5.  **Refactoring**: Once final, distribute the styles from the temporary file into the appropriate existing partials (e.g., `_header.css`, `_navigation.css`, etc.) or create a permanent new partial if justified.
6.  **Cleanup**: Delete the temporary file and remove its `@import` statement.

## Lightning CSS & Custom Media Queries
WP Rig compiles CSS with **Lightning CSS** (`build-css.js`), not Sass or PostCSS. We use CSS Custom Properties (`var(--variable)`) and Custom Media Queries (`@media (--query-name)`). **Never write hardcoded pixel media queries like `@media (min-width: 768px)`.**

Available Custom Media Queries (defined in `_custom-media.css`):
- `@media (--narrow-menu-query)`: max-width 37.5em
- `@media (--wide-menu-query)`: min-width 37.5em
- `@media (--medium-query)`: min-width 40em
- `@media (--content-query)`: min-width 48em
- `@media (--sidebar-query)`: min-width 60em
- `@media (--tablet-menu-query)`: max-width 55em
- `@media (--desktop-menu-query)`: min-width 55em

### ❌ Bad Example (Do NOT do this)
```css
/* Hardcoded pixels, nested too deep, high specificity, no CSS variables */
body .site-header .main-navigation ul li a {
    color: #c0392b;
}
@media (min-width: 768px) {
    .site-header { margin-top: 20px; }
}
```

### ✅ Good Example (DO this)
```css
/* Uses CSS variables, shallow nesting, custom media queries */
.site-header {
    margin-top: var(--spacing-base);

    @media (--medium-query) {
        margin-top: calc(var(--spacing-base) * 2);
    }
}

.main-navigation-link {
    color: var(--color-red);
}
```

## Sass-lite: `@mixin` / `@include` / `@placeholder` / `@extend`

Opt-in. Enabled here via `config/config.json` → `dev.styles.transforms.sassLite: true`.
Implemented as a Lightning CSS AST transform in `scripts/lib/css-sass-lite.js` (wired
into `build-css.js`). Definitions live in `assets/css/src/_mixins.css` and
`assets/css/src/_placeholders.css`, which the build injects into **every** compiled
file (theme, editor and blocks) as `virtual:sass-lite.css` — never `@import` them.

```css
/* define (in _mixins.css / _placeholders.css) */
@mixin focus-ring {
	outline: var(--focus-ring-width, 2px) solid var(--focus-ring-color, currentcolor);
}
@placeholder card-surface {
	border-radius: var(--radius-base, 0.5rem);
	background: var(--content-background-color, #fff);
}

/* use (anywhere) */
.card {
	@extend %card-surface;         /* grouped — declarations emitted once */
	@include focus-ring;           /* mixin body spliced in here */
}
.panel { @extend %card-surface; } /* .card and .panel share one grouped rule */
```

- **Parameters** are CSS custom properties. Set them on the calling rule; read them in
  the mixin body with `var(--name, fallback)` — the fallback is the default.
- **`@include`** splices the mixin body (declarations, nested rules, `@media`) at that
  point. `&` resolves against the call site. Nested `@include` inside a `@mixin` is
  supported; recursion is cycle-checked.
- **`@extend %name`** (or bare `@extend name`) merges every extending rule into one
  grouped selector, so shared declarations are written once and keep the placeholder's
  cascade position. An `@placeholder` nobody extends emits nothing.
- **Define before use.** Order is enforced by the injected `virtual:sass-lite.css`
  coming first; the collect pass also makes `@mixin` order-independent within a file.

### v1 limitations
- `@extend .real-class` is **not supported** (throws) — define an `@placeholder` and
  `@extend %that` instead. This mirrors Sass best practice and avoids brittle selector
  surgery.
- `@extend` targets one placeholder at a time — no comma lists, no compound/descendant
  targets.
- `@extend` inside `@media` / `@supports` is not special-cased; keep `@extend` at the
  top level of a rule.
- Turning the flag on roughly doubles CSS build time (a collect pass + an apply pass).
- Source maps for spliced mixin bodies point at the `@include` site.

## Conventions

- **CSS partials**: Source files in `assets/css/src/` should be prefixed with an underscore (e.g., `_header.css`) unless they are intended to be enqueued as standalone files (like `content.css`).
- **Sass-lite mixins/placeholders**: add new ones to `assets/css/src/_mixins.css` / `_placeholders.css`; give every mixin parameter a `var(--x, fallback)` default; prefer `%placeholder` + `@extend` for shared declaration sets and `@mixin` + `@include` for parameterised chunks.
- **Conditional styles**: Use `inc/Styles/Component.php` and the `wp_rig_css_files` filter to load styles only on pages that need them. For blocks, leverage enqueue_block_style() to load styles for specific blocks.
- **CSS variables**: Use CSS variables for theme colors, spacing, and other design tokens. Define them in `assets/css/src/_custom-properties.css` and use them throughout the theme. For block-based or universal themes, these should be defined in theme.json.
- **Media queries**: Use custom media queries to manage our responsive breakpoints and always reference these instead of statically writing media query values. Define them in `assets/css/src/_custom-media.css`. Our CSS build process adds these media queries to all CSS files.
- **CSS nesting**: Use CSS nesting to organize styles and avoid deep selectors. Nesting should be used sparingly and only when necessary. Avoid nesting more than 3 levels deep.
- **CSS specificity**: Avoid using high specificity selectors. Use BEM (Block Element Modifier) naming convention to keep selectors short and readable. Use utility classes sparingly and only when necessary. NEVER use !important and instead leverage specificity to override styles.
- **CSS comments**: Use comments to explain complex styles or decisions. Keep comments concise and relevant. Avoid commenting on obvious code.
- **CSS formatting**: Use consistent indentation and spacing. Follow the CSS style guide provided by the project. Avoid unnecessary whitespace and trailing commas.
- **CSS linting**: Use a CSS linter to catch common mistakes and enforce best practices. Configure the linter to match the project's style guide and run it as part of the build process. WP Rig comes with stylelint configured.
- **CSS animations**: Use CSS animations to enhance user experience and create smooth transitions. Keep animations short and avoid using them on elements that are frequently interacted with. Override animations with @prefers-reduced-motion media query to disable animations for users who prefer reduced motion.
- **CSS performance**: Keep header, navigation, global styles and other styles likely to be needed above the fold separate from other styles to improve page load performance. 100% of the CSS should be loaded asynchronously.
- **Source-Only Edits**: **NEVER** edit `.min.css` or `.map` files directly. These are managed by the build pipeline. Only edit files in `assets/css/src/`. Editing minified files will cause your changes to be overwritten by the next build and can break theme functionality.
