# Theme fixtures

Test-only assets for the second, deliberately different operator theme
(`tests/helpers/theme.ts`). Nothing here is shipped.

- `fixture-serif-400.woff2`, `fixture-serif-700.woff2`: Source Serif 4, Latin subset, weights 400
  and 700. Taken unmodified from the npm package `@fontsource/source-serif-4` version 5.3.1
  (`files/source-serif-4-latin-400-normal.woff2` and `...-700-normal.woff2`). Licence: SIL Open
  Font License 1.1.
- `logo-light.svg`, `logo-dark.svg`: hand-drawn marks for the invented company "Nordwind
  Logistik", one dark for light grounds and one white for dark grounds. They resemble no real
  company's logo. The wordmark names the generic `serif` family and a fixed `textLength`, so it
  fills the same width whichever serif a machine has installed: with a named face that was
  missing, the fallback ran wider than the viewBox and cropped the name to "Nordwind Logis".
