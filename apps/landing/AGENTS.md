# Astro landing (apps/landing)

Astro 7, static build. The design is approved: `design/README.md`; the reference page is `design/landing/index.html`, and where a mockup disagrees with it, the reference wins.

- Values (colors, fonts, sizes) come only from `design/tokens.css`, primitives from `design/kit.css`; `src/layouts/Base.astro` imports both as they are, never a copy.
- Fonts are local through `@fontsource` (Cyrillic + Latin subsets), no Google Fonts.
- Texts that state facts about the product change only together with the bot's behaviour (the list is in `design/README.md`).
- `astro check` runs on TypeScript 6 from this package: `@astrojs/check` 0.9 does not support the root TypeScript 7 yet.

## Code

- Static output only: no SSR adapter, UI framework or CSS framework. Client code is plain TypeScript in Astro `<script>`; no `is:inline`.
- The page reads and its links work without JavaScript; only the mascot needs it.
- Astro 7 strips whitespace like JSX: write `{" "}` where a space between inline elements falls on a line break.
- Import images, never put them in `public/` (favicon and the social preview image excepted). Mascot order and frame counts come from `design/mascot/manifest.json`.

## Languages

- English at `/` (the default locale), Russian at `/ru/`: the same components, texts in one typed dictionary. A text changes in both languages in the same commit.
- Each page has its own `lang`, title, description, canonical and `hreflang` links.

## Done when

- `pnpm check` and `pnpm build:landing` pass; neither sees the layout.
- `pnpm lighthouse:landing` passes (thresholds in `lighthouserc.json`). Run it at the end of a stage with nothing heavy running beside it: load distorts the performance score.
- Both languages are compared in a browser with the reference at 1440 and 390 px, including `prefers-reduced-motion`. The reference is in Russian only: in English check that nothing overflows.
- The mascot weight stays within the budget in `design/README.md`.
