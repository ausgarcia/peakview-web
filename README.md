<p align="center">
  <img src="docs/store/feature-graphic.png" alt="PeakView — See every peak and valley visible from your hikes" width="100%" />
</p>

<p align="center">
  <img src="public/icon-512.png" alt="PeakView" width="72" />
</p>

<h1 align="center">PeakView</h1>

<p align="center">
  See everything that was visible from a hike, a set of hikes, or all of them, on 3D terrain — in the browser or on Android.
</p>

<p align="center">
  <a href="https://ausgarcia.github.io/peakview-web/">Live Web App</a> ·
  <a href="https://github.com/ausgarcia/peakview-web/releases">Releases (Prerelease v0.1.3)</a> ·
  <a href="LICENSE">License</a>
</p>

## Google Play Store Showcase

<p align="center">
  <img src="docs/store/phone-1.png" alt="3D terrain viewshed along Mount Si Trail" width="210" />
  <img src="docs/store/phone-2.png" alt="Haze and hidden-terrain shading controls" width="210" />
  <img src="docs/store/phone-3.png" alt="Top-down line-of-sight viewshed analysis" width="210" />
  <img src="docs/store/phone-4.png" alt="On-device GPS route import summary and time estimate" width="210" />
</p>

## Desktop View

<p align="center">
  <img src="docs/screenshots/desktop.png" alt="PeakView desktop view showing 3D terrain and viewshed for Mount Si Trail" width="90%" />
</p>

## Release Status

PeakView does not have a stable release yet; all current builds (`v0.1.0` through `v0.1.3`) are Android test prereleases available on the [Releases](https://github.com/ausgarcia/peakview-web/releases) page, and the web app is deployed from `main` to [GitHub Pages](https://ausgarcia.github.io/peakview-web/).

### Features in Prerelease (`v0.1.3`)

- **On-device 3D viewshed calculation**: Computes line-of-sight visibility from points along each route with Earth curvature and refraction using Web Workers and IndexedDB. Routes stay on your device, and visible terrain renders at every zoom level up to the full globe. Trees and buildings are not in the terrain data, so they never block a view.
- **Multi-format GPS & export import**: Imports GPX, TCX, FIT, KML, KMZ, and GeoJSON files, gzipped files, and whole Strava or Garmin export `.zip` archives (including nested zips), plus a built-in Mount Si sample trail.
- **Import summary & time estimate**: Before adding hikes, displays a review dialog with route count, total distance, date range, duplicate/skipped file counts, and an estimated calculation time calibrated to your device.
- **Haze & shading controls**: Adjust visibility range from 1 to 300 km (thick smoke to crystal clear), tune shading darkness on hidden terrain (20%–100%), and switch between miles and kilometres.
- **Hike library & queue controls**: View the combined viewshed for all hikes, a filtered subset, or a single hike; filter by name, year, or activity; and pause or resume background calculations (screen wake lock is held only while actively calculating).
- **Robust track handling**: Handles routes crossing the 180° meridian, avoids false duplicates when hikes share a date and endpoints along different paths, and serializes concurrent imports.
- **High-resolution PNG export**: Exports the current 3D or top-down view as a PNG (up to 4096 px on desktop, 3072 px on mobile) with a title and visibility summary, plus native Android sharing.
- **Responsive web & Android app**: Desktop sidebar and collapsible mobile bottom sheet with Android Back button handling, packaged via Capacitor for Android 10+.

## Tech Stack

- **Frontend & 3D Map**: TypeScript, Vite, MapLibre GL
- **Viewshed Engine & Storage**: Web Workers, IndexedDB
- **Route Parsing**: `@garmin/fitsdk`, `fflate`
- **Mobile**: Capacitor (Android 10+)
- **Testing**: Vitest, Playwright

## Getting Started

### Web Development

```sh
npm install
npm run dev
```

Other scripts:

```sh
npm run build   # Type-check and build production bundle
npm run preview # Preview production build locally
npm test        # Run unit tests with Vitest
```

### Android Build

Requires JDK 21 and Android SDK platform 37.

```sh
npm run android:sync
cd android && ./gradlew assembleRelease
```

Set `PEAKVIEW_KEYSTORE` (path) and `PEAKVIEW_KEYSTORE_PASSWORD` to sign the release. The key alias is `peakview`.

## Data

Imagery © Esri, Maxar, Earthstar Geographics. Terrain © [Mapterhorn](https://mapterhorn.com/attribution). The sample trail is © OpenStreetMap contributors.

## License

© 2026 Austin Garcia. All rights reserved. The source is public but not open source; see [LICENSE](LICENSE).
