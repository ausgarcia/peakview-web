# PeakView

See everything that was visible from a hike, a set of hikes, or all of them, on 3D terrain. Runs in the browser and as an Android app.

- **Import** GPX, TCX, FIT, KML, KMZ and GeoJSON, gzipped files, and whole Strava or Garmin export zips.
- **Haze** sets how far you can see, from 1 to 300 km. Hidden or more distant terrain is shaded dark.
- **Save image** exports the current view as a PNG up to 4096 px.

Routes stay on the device. The viewshed is calculated there, with Earth curvature and refraction, from points along each route. Trees and buildings are not in the terrain data, so they never block a view.

## Develop

```sh
npm install
npm run dev
npm test
```

## Android

Needs JDK 21 and Android SDK platform 37.

```sh
npm run android:sync
cd android && ./gradlew assembleRelease
```

Set `PEAKVIEW_KEYSTORE` (path) and `PEAKVIEW_KEYSTORE_PASSWORD` to sign the release. The key alias is `peakview`.

## Data

Imagery © Esri, Maxar, Earthstar Geographics. Terrain © [Mapterhorn](https://mapterhorn.com/attribution). The sample trail is © OpenStreetMap contributors.

## License

© 2026 Austin Garcia. All rights reserved. The source is public but not open source; see [LICENSE](LICENSE).
