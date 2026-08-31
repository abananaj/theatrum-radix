# SPEC-005: Sass-lite `@mixin` / `@extend` for Lightning CSS

## 1. Problem Statement

WP Rig dropped Sass because modern CSS covers variables, partials, nesting, custom-media
and math. The project's own docs concede the remaining gap: **`@mixin` and
`@extend`/`@inherit` have no native CSS equivalent.** This theme compiles CSS with Lightning
CSS `bundleAsync` (`build-css.js`), which exposes a **Visitor API + `customAtRules`** — the
sanctioned way to add build-time at-rules. Nothing in the repo uses it yet.

Goal: an **opt-in** "Sass-lite" layer providing `@mixin` / `@include` (parameters via CSS
custom properties) and a **true selector-grouping `@extend`** (no duplicated declarations;
extended rule keeps its cascade position), implemented as a Lightning CSS AST transform — not
text preprocessing — across theme, editor **and block** CSS, behind a `config/config.json`
flag (default off).

## 2. Authoring model

```css
/* assets/css/src/_mixins.css  — injected into every compiled file when the flag is on */
@mixin button-reset {
  appearance: none;
  border: 0;
  background: none;
  font: inherit;
  cursor: pointer;
}
@mixin focus-ring {
  outline: var(--focus-ring-width, 2px) solid var(--focus-ring-color, currentColor);
  outline-offset: var(--focus-ring-offset, 2px);
}

/* assets/css/src/_placeholders.css */
@placeholder card-surface {
  border-radius: var(--radius-base, 0.5rem);
  background: var(--color-surface, #fff);
  box-shadow: var(--shadow-1, 0 1px 3px rgb(0 0 0 / 12%));
}
```

```css
.cta {
  --focus-ring-color: var(--color-accent);
  @include button-reset;
  &:focus-visible { @include focus-ring; }
}

.post-card { @extend %card-surface; }   /* grouped, not copied */
.widget    { @extend %card-surface; }
```

> **As built:** `@extend .real-class` is **not** supported — it throws with a message
> pointing at `%placeholder`. See §7.

Rules for authors (documented in the styles skill):
- `@include` splices the mixin **body** (declarations + nested rules/`@media`; `&` resolves against the call site) at that point.
- Parameters are custom properties — `var(--name, fallback)` gives native defaults.
- `@extend %name` / `@extend name` → an `@placeholder name` block; `@extend .klass` → a real rule whose selector is exactly one class.
- **v1 out of scope** (must error or be documented): `@extend` inside `@media`/`@supports`, `@extend` of compound/descendant selectors, `!optional`, comma-lists in the `@extend` prelude, guaranteed transitive `@extend`.

## 3. Implementation

### 3.1 New module `scripts/lib/css-sass-lite.js` (side-effect free)

Exports:
- `SASS_LITE_AT_RULES` — `customAtRules` descriptor. `mixin`/`placeholder`: `{ prelude:'<custom-ident>', body:'style-block' }`. `include`: `{ prelude:'<custom-ident>' }`. `extend`: `{ prelude:'*' }` (raw token-list — `<custom-ident>` throws on `%`, verified).
- `needsSassLite(css)` — `/@(?:mixin|include|placeholder|extend)\b/` test.
- `parseExtendPrelude(prelude)` → `{ kind:'placeholder'|'class', name }`; throws on unsupported shapes.
- `expandMixin(name, mixins, stack)` — recursively resolves nested `@include`; throws on cycle / undefined mixin.
- `createCollectVisitor()` → `{ visitor, registries:{ mixins, placeholders, extends }, used() }` (Pass A).
- `createApplyVisitor(registries)` → Pass B visitor.
- `bundleAsyncWithSassLite(options)` — drop-in for `bundleAsync`: Pass A (collect, `minify:false`, output discarded) → if nothing used, plain `bundleAsync(options)`; else Pass B `bundleAsync` with the apply visitor.

**Pass A (`createCollectVisitor`)**
- `Rule.custom.mixin` → store `rule.body.value`, return `[]`. `Rule.custom.include` → `[]`. `Rule.custom.placeholder` → store `rule.body.value`, return `[]`.
- `Rule.style` → scan `rule.value.rules` for `{type:'custom',value:{name:'extend'}}`; for each, `parseExtendPrelude`, push a **clone of every `rule.value.selectors` entry** into `registries.extends[key]` (`key` = `%name` or `.name`); strip those nodes; return the rule if changed.

**Pass B (`createApplyVisitor`)**
- Up front: every `%name` key in `extends` must have a matching placeholder — else throw with the list of defined placeholders.
- `Rule.custom.mixin` → `[]`. `Rule.custom.include` → `clone(expandMixin(name, mixins))`.
- `Rule.custom.placeholder` → if unextended, `[]`. Else synthesize and return one `style` node: `selectors` = deduped collected extenders; `declarations` = concatenated `nested-declarations`; `rules` = the body's nested rule nodes; `loc` = `rule.loc`.
- `Rule.style` → strip residual `@extend` nodes from `rule.value.rules`; if the rule's selector is exactly one class and `extends['.'+name]` exists, set `selectors` to the deduped union (only mark changed when the length actually grows — prevents a re-visit loop).
- Returned mixin bodies and selector arrays are `structuredClone`d to avoid aliasing.

### 3.2 `build-css.js` wiring

- `import { bundleAsyncWithSassLite } from './scripts/lib/css-sass-lite.js';`
- `const sassLite = themeConfig?.dev?.styles?.transforms?.sassLite === true;`
- Build a `bundleOptions` object (current inline `bundleAsync({...})` args), then:
  `const result = sassLite ? await bundleAsyncWithSassLite(bundleOptions) : await bundleAsync(bundleOptions);`
- **Definitions injection** (so mixins/placeholders are in scope everywhere incl. blocks, which skip preload injection): mirror the existing preload machinery — concat `dev.styles.transforms.definitions` (default `["_mixins.css","_placeholders.css"]`, resolved against `paths.styles.srcDir`) into `DEFS_SNIPPET`; serve it as `virtual:sass-lite.css`; in `resolver.read` inject `@import "virtual:sass-lite.css";` (idempotent) whenever `sassLite`, independent of the `injectPreload` flag. Generalise `ensureVirtualImportInserted` → `ensureNamedImportInserted(css, id)`, keep the old export as a thin wrapper.

### 3.3 Config — `config/config.default.json` + `config/config.json`

Add under `dev.styles`:
```jsonc
"transforms": { "sassLite": false, "definitions": ["_mixins.css", "_placeholders.css"] }
```
Default file keeps `false`; this theme's `config/config.json` sets `"sassLite": true`.

### 3.4 New source partials
`assets/css/src/_mixins.css`, `assets/css/src/_placeholders.css` — starter content from §2, `_`-prefixed (never compiled standalone), pulled in only via the injected virtual import.

### 3.5 Lint / editor
- `.stylelintrc`: add `mixin`, `include`, `placeholder`, `extend` to `rules.at-rule-no-unknown[1].ignoreAtRules`.
- `.vscode/settings.json`: `"css.lint.unknownAtRules": "ignore"` (+ note for JetBrains).

### 3.6 Docs
- `.ai/skills/styles/SKILL.md` — new "Sass-lite (`@mixin` / `@extend`)" section; fix the stale "WP Rig uses **PostCSS**" line to Lightning CSS.
- `.rig-config.json` — `cssProcessor.tool` `"postcss"` → `"lightningcss"`.

## 4. Verification

1. `npm run test:scripts` — new `scripts/tests/css-sass-lite.test.js` cases pass (see §5).
2. Flag **off**: `npm run build:css` → `git diff --stat assets/css/*.min.css` empty.
3. Flag **on** + scratch entry using `@include`/`@extend %ph`/`@extend .klass` → inspect `.min.css`: mixin decls inlined, placeholder rendered once as a grouped selector, no duplicated declaration blocks. Delete scratch after.
4. Convert one real duplicated declaration block (e.g. button styling) to `@mixin`; `npm run inspect -- --url "/" --selector ".<component>"` before/after → computed styles identical.
5. Block CSS: convert a block's shared pattern to `@include`; confirm `assets/blocks/<slug>/build/style.css` contains the expansion.
6. `npm run lint:css` — no `at-rule-no-unknown` for the four at-rules.
7. `npm run ai:check`.

## 5. Test matrix (`scripts/tests/css-sass-lite.test.js`, jest ESM)

Unit (pure, no bundler): `parseExtendPrelude` (`%x`, `x`, `.x`, throws on `.a .b` / `a, b`);
`expandMixin` (flat, nested, cycle → throw, undefined → throw); `needsSassLite`.
Integration (`transform()` with `SASS_LITE_AT_RULES` + `createCollectVisitor`/`createApplyVisitor`):
`@mixin`+`@include` splice; custom-property param + `var()` fallback; nested `@include`;
`@placeholder`+`@extend %x` two consumers → one grouped rule, declarations not duplicated;
unextended `@placeholder` emits nothing; `@extend .klass` appends selectors in place;
`@extend %missing` → throw; re-visit stability (no infinite loop).

## 6. Risks

| Risk | Mitigation |
|---|---|
| Placeholder body contains nested rules (`&:hover`) | Passed through as the synthesized rule's `rules`; nesting resolves `&` against the grouped selector. Covered by a test. |
| Flag on ⇒ ~2× CSS build time | Pass A short-circuits to a single plain `bundleAsync` when no sass-lite syntax was seen; feature is opt-in and off by default. |
| `@extend` nested in `@media` | Documented unsupported (keep `@extend` at the top level of a rule). |
| Source maps point at the `@include` site, not the `@mixin` def | Accepted; documented. |

## 7. Implementation outcome (as built)

Delivered as specified except:

1. **`@extend .real-class` is not supported** — `recordExtends` throws
   `"@extend .foo is not supported — … @extend %foo instead."`. Appending an extender
   selector to a live class rule broke Lightning's `&` nesting resolution when the rule
   had nested rules (`.a,.b):focus …` malformed output) and interacted badly with
   unexpanded `@include` in the same rule. Placeholder `@extend` covers the real use
   case and matches Sass guidance. Revisit later with a global selector-rewrite pass.

2. **Lightning CSS 1.33.0 value round-trip bug, worked around.** Any `var()`/`env()`
   node handed back through a visitor serialises with `name.from: null` and (no
   fallback) `fallback: null`, which Lightning's own deserializer then rejects
   (`expected an object-like struct named Specifier` / `expected a sequence`).
   `scrubForReinjection()` deletes both keys on every re-injected fragment — output
   then matches a fresh parse exactly (`var(--x)` stays `var(--x)`, no trailing comma).

3. **Returning a rule from `Rule.style` requires sanitising its whole subtree.**
   `stripExtendNodes` removes `@extend` nodes; before the rule is returned,
   `expandIncludesDeep()` expands any `@include` still present (Lightning cannot
   re-serialise an unexpanded custom at-rule → `AtRuleBody` error) and
   `scrubForReinjection(rule.value)` normalises the author's own `var()` declarations.
   The collect pass is now strictly read-only (records extenders, never mutates).

4. **Extra stylelint rule.** `at-rule-empty-line-before` also needed
   `ignoreAtRules: [mixin, include, placeholder, extend]` (not just
   `at-rule-no-unknown`) so `@include` may follow a declaration without a blank line.

5. **`.vscode/settings.json`** added with `css/less/scss.lint.unknownAtRules: "ignore"`.

Tests: `scripts/tests/css-sass-lite.test.js` — 33 cases, all green. Existing
`build-css.test.js` unchanged and green. Flag off vs on produces byte-identical
output for the current theme CSS (verified).
