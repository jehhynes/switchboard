# Volant Code icons

The Volant Code icon is a rounded cobalt tile with a white V and a brace point at the middle of each side. The tile's gradient runs from #4C7BF9 at the top to #2F5EEA at the bottom; the flat colour is #3B6CF6 and the dark ink #101828.

[generate.mjs](generate.mjs) draws the tile with brace points for each size and writes the files it makes; `node assets/brand/generate.mjs` runs it, with Chrome. Each size is drawn for itself, not scaled from another:

- Up to 48 px the tile sits 1 px from every edge, with its edges on whole pixels. Each point shows as 1 px past the tile, drawn longer than that so the visible part is wide enough to read, and taller from 40 px. 16 px uses a bolder V.
- Above 48 px the space around the tile grows to 3 of 64 units by 128 px, a whole number of pixels at each size, and the square's edge clips about 2.4 to 3.5 of each point's 5.5 units.

| File | Made by | Used by |
|---|---|---|
| `pwa/icons/icon-<size>.png`, 16, 32, 48, 72, 96, 128, 144, 192, 256 and 512 px, transparent | generate.mjs | The page's manifest (purpose `any`) and head; the page header and connection screen (16, 32, 48, 96 and 144); both extensions (16, 32, 48 and 128); the Linux app launcher (256) |
| `pwa/favicon.ico`, 16, 32 and 48 px | generate.mjs | The page's tab icon |
| `pwa/volant-code.ico`, 16, 20, 24, 32, 40, 48, 64 and 256 px | generate.mjs | The Windows app shortcut, copied into the Chrome extension as `volant.ico` |
| `pwa/manifest.webmanifest` | generate.mjs writes its icon list | Copied into the page's own manifest |
| `svg/volant-code-icon.svg`, `-flat` and `-dark` | generate.mjs | The drawing at large sizes, in gradient, flat cobalt and dark ink |
| `pwa/icons/maskable-192.png` and `-512` | As delivered | Android, which crops them to its launcher shape (purpose `maskable`) |
| `pwa/icons/apple-touch-icon-180.png` and `-152` | As delivered | iPhone and iPad home screens; opaque, since iOS fills transparency with black |
| `svg/volant-code-icon-fullbleed.svg` | As delivered | The source of the maskable and Apple touch icons: the square tile with no points |
| `svg/volant-code-icon-small.svg` | As delivered | A scalable tile with no points |
| `svg/volant-code-mark-cobalt.svg`, `-dark` and `-white` | As delivered | The V alone |
| `pwa/head-snippet.html` | By hand | The head's icon links, as `packages/web/src/pwa/index.html` has them |

The page serves `pwa/favicon.ico` as `/page/favicon.ico` and each `pwa/icons/*.png` as `/page/icons/<name>.png` (`packages/web/assets.mjs`). To add a size, add it to the lists at the top of generate.mjs and run it.
