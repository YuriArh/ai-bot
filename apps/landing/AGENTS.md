# Astro landing (apps/landing)

Astro 7, static build. The design is approved: `design/README.md`; the reference page is `design/landing/index.html`, and where a mockup disagrees with it, the reference wins.

- Values (colors, fonts, sizes) come only from `design/tokens.css`, primitives from `design/kit.css`; `src/layouts/Base.astro` imports both as they are, never a copy.
- Fonts are local through `@fontsource` (Cyrillic + Latin subsets), no Google Fonts.
- Texts that state facts about the product change only together with the bot's behaviour (the list is in `design/README.md`).
- `astro check` runs on TypeScript 6 from this package: `@astrojs/check` 0.9 does not support the root TypeScript 7 yet.
