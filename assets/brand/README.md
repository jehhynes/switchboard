# Volant Code icons

This folder is the Volant Code icon set as delivered, kept whole: [README.txt](README.txt) says which drawing is for which size. Use each file as it is; the PNGs at 16 to 44 px are pixel-fitted drawings, not scaled copies, and the Apple touch and maskable icons are the full-bleed tile, with no points.

| Used by | Files |
|---|---|
| Web page (`packages/web/assets.mjs`) | `pwa/favicon.ico` as `/page/favicon.ico`, every `pwa/icons/*.png` as `/page/icons/<name>.png`, and the icon list of `pwa/manifest.webmanifest` in the page's own manifest |
| Chrome and Firefox extensions (`extensions/chrome/esbuild.mjs`, `extensions/firefox/build.mjs`) | `png/icon-16.png`, `-32`, `-48`, `-128` and `-256`, and `pwa/volant-code.ico` as `volant.ico` |

To change an icon, replace the set's files here with the new export.
