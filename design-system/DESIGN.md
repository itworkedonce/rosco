# Design System Rules

These rules govern all design artifacts and components in `design-system/` for both human authors and AI agents.

## 1. Pure HTML5 & CSS Custom Properties Only

- Author standalone HTML5 documents in `design-system/artifacts/` using `<name>.html`, `<name>.web.html`, `<name>.slides.html`, or `<name>.spec.html`.
- Style exclusively with standard CSS and CSS custom properties (`var(--token)`).
- Never introduce `.astro` frontmatter, JSX compilers, template loops, `{{...}}` interpolation, `data-bind`, `data-loop`, or proprietary schemas.

## 2. Design Tokens Required

- Reference tokens from `design-system/tokens.css` for all components and non-`scratchpad` artifacts.
- Do not hardcode hex/rgb colors or raw pixel spacing in components or governed artifacts.

## 3. Sibling Keyed `.data.yaml` & Leaf-Only `data-field` Bindings

- Optional sibling keyed YAML data files (`<name>.data.yaml`) pair with `data-field="dot.path"` attributes across projections (`.web.html`, `.slides.html`, `.spec.html`).
- **No numeric array path segments:** Paths such as `plans.0.price` are forbidden; always use stable map keys such as `plans.pro.price`.
- **Leaf-only text protection:** Text-bound `data-field` elements must be leaf elements with no child HTML tags. Non-leaf text write-backs are refused (`disposition: "REFUSED"`).
- **Tag-aware bindings:** Updates write `src` on `<img>`, `href` on `<a>`, and `textContent` on leaf text elements.
- **Graceful fallback:** If `<name>.data.yaml` is missing or deleted, preserve the inline HTML fallback content and emit a non-fatal warning.

## 4. Layout Modes

- Default to CSS Flex or Grid (`flow` mode).
- Use `position: absolute` (`pinned` mode) only for floating badges or callouts.

## 5. Flat Reusable Components

- Reusable components live in `design-system/components/<tag-name>.html`.
- Author components with native HTML5 `<slot>` elements and flat CSS `@scope` rules—never `shadowrootmode` or Shadow DOM.
