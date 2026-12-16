# Strength Log

A workout + TRT tracker that runs entirely in the browser and installs on an iPhone like an app.

## Put it online (GitHub Pages)

1. On GitHub, open this repo → **Settings** → **Pages**.
2. Under **Build and deployment**, set Source to **Deploy from a branch**, pick the branch (`main`) and the **/ (root)** folder, then **Save**.
3. After a minute or two the page shows the address, something like
   `https://<your-username>.github.io/3814387120373n/`.

## Add it to your iPhone

1. Open that address in **Safari**.
2. Tap **Share** → **Add to Home Screen** → **Add**.
3. Open it from the home-screen icon. It runs full screen and works without a connection.

## Good to know

- Your logs are stored **on the phone**, inside the home-screen app. They are separate from
  what you see in a normal Safari tab, and they are not synced anywhere. Use
  **More → Export training log** now and then to save a backup to Files.
- Deleting the home-screen icon deletes its data. Export first.
- After you change `index.html`, bump `VERSION` in `sw.js` so phones pick up the new copy.
  Open the app once while online, then close and reopen it.

## Files

- `index.html` – the app (formerly `strength log/setbook.html`).
- `manifest.webmanifest`, `icons/` – name and icon for the home screen.
- `sw.js` – offline support.
- `strength log/` – the older version (`index.html`, `index.fixed.html`), `trt-logic.js` and the Google Stitch design mockups.
