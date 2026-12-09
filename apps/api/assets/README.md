# API assets

Files the API reads at runtime (paths are relative to `apps/api`, the working directory locally,
in tests and in the Docker image).

- `fonts/Inter-*.ttf`: Inter 4.1 (SIL Open Font License, `fonts/OFL-Inter.txt`), converted from the
  `inter-ui` web fonts to TTF, because pdfkit cannot subset WOFF2. Used by invoice PDFs (has ₹).
- `brand/adspherio-logo@2x.png`: copy of `assets/brand/adspherio-logo-email@2x.png` for invoice PDFs
  (PDFs cannot embed SVG). Re-copy after `pnpm brand:export-email-logo`.
