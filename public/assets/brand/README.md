# BidQuantum Brand Assets

This folder is the permanent home for official BidQuantum brand assets.

## Official logo

Place the official transparent PNG logo here with **exactly** this filename:

```
bidquantum-logo.png
```

The application references it at the public path:

```
/assets/brand/bidquantum-logo.png
```

Once the file is added, every logo instance in the app (navigation, auth
screens, footer, dashboards) will display it automatically — no code changes
needed. Until the file exists, the app renders a clean text-based
**BIDQUANTUM** wordmark fallback (with the Quantum Lime accent) instead of a
broken image.

## Requirements for the logo file

- Format: PNG with **transparent background**
- Colour-tuned for the Obsidian / Quantum Luxe palette (dark backgrounds)
- Any reasonable aspect ratio — the app uses `object-fit: contain` and never
  stretches or crops it
- Recommended: a wide/horizontal lockup for navigation use

## Favicon

`bidquantum-logo.png` is also wired as the browser favicon in
`public/index.html`. If a dedicated square favicon is preferred later, add it
here (e.g. `favicon.png`) and update the `<link rel="icon">` tag.

## Vector logo system (SVG)

The logo has been recreated as genuine SVG vector art traced from the PNG:

- `bidquantum-logo.svg` — complete static logo (wordmark + Quantum Q emblem)
- `bidquantum-logo-animated.svg` — self-contained animated intro (SMIL/CSS)
- `bidquantum-symbol.svg` — standalone orbital-Q emblem
- `bidquantum-favicon.svg` — simplified Q mark for browser favicon

`bidquantum-logo.png` remains as the raster fallback and is still referenced
by `<Logo>` if the SVG fails to load.
