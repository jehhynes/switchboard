Volant Code icon set

Colors: cobalt #3B6CF6. The tile uses a subtle top-to-bottom gradient from #4C7BF9 to #2F5EEA. White V. Dark ink #101828.

Which drawing is used at which size
  16 to 44 px      Pixel-fitted drawings: the tile fills the square, and the brace points are drawn on the pixel grid.
                   16 px also uses a slightly bolder V.
  48 px and up     The tile with medium brace points.
  iPhone, Android  Full bleed: the color fills the system's shape, with no points.

svg/volant-code-icon.svg            The main icon: gradient tile with brace points. Use at 48 px and above.
svg/volant-code-icon-flat.svg       The same icon in flat cobalt, without the gradient.
svg/pixel-fitted/*.svg              One drawing each for 16, 20, 24, 30, 32, 36, 40 and 44 px. Render each only at its own size.
svg/volant-code-icon-small.svg      A scalable small icon without points, for small sizes that have no pixel-fitted drawing.
svg/volant-code-icon-fullbleed.svg  Square, no rounding and no points. The source for iPhone and Android.
svg/volant-code-icon-dark.svg       The tile in dark ink for one-color use.
svg/volant-code-mark-*.svg          The V alone in cobalt, dark and white, for use beside the wordmark.
png/icon-*.png                      16 to 1024 px on a transparent background.
png/icon-fullbleed-*.png            Full bleed at 180, 192, 512 and 1024 px.
favicon.ico                         16, 32 and 48 px in one file.

Installed web app (pwa/)

pwa/manifest.webmanifest            Starter manifest listing every icon. Check name, start_url, theme_color and background_color before use.
pwa/head-snippet.html               The link tags for the page head: favicons, Apple touch icons and the manifest.
pwa/favicon.ico                     Browser tab icon with 16, 32 and 48 px.
pwa/volant-code.ico                 Windows icon file with 16, 20, 24, 32, 40, 48, 64 and 256 px.
pwa/icons/icon-*.png                Transparent icons, purpose "any", for Windows, macOS, Linux and ChromeOS.
pwa/icons/maskable-*.png            Full bleed at 192 and 512 px for Android, which crops them to the launcher shape.
pwa/icons/apple-touch-icon-*.png    Full bleed, no transparency, at 180, 167, 152 and 120 px for iPhone and iPad home screens.

Not included: Windows wide and large Start tiles, and iOS launch (splash) screens.
