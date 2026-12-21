# GuitarPal

Tom's personal songbook for live gigs: charts, band and status tags, set lists. Runs on iPad and iPhone as a home-screen web app.

- **Offline first.** The app files are cached by a service worker, and every song, chart and picture is stored on the device (IndexedDB). Nothing needs WiFi at a venue.
- **No charts in this repo.** The song library lives on the device. Back it up from Settings to a JSON file (save it to Dropbox), and load it on another device with Restore.
- **Plain files.** `index.html`, `style.css`, `app.js`, `sw.js`. No build step. Bump `VERSION` in `sw.js` on each release.

## Chart format

Type a chart like a chord sheet. A line starting with `#` is a section name. Lines that are all chords (bars `|` and `x2` allowed) are highlighted and transpose with the +/- buttons. Everything else shows as written, in a fixed-width font so chords stay over the words.

## Live controls

- Swipe left/right or the big buttons at the bottom: next/previous song in the set.
- Bluetooth page-turner pedals: Left/Right arrows change songs, PageUp/PageDown scroll.
- Tap any chord on a Board or Notes chart (or the Shapes button) for small voicings: triads and 3 or 4 string shapes, 3 frets or less. Tap a shape to star it; the next chord sorts nearest to that spot on the neck. Shapes are computed in `chords.js`.
- A-/A+ text size, -1/2 / +1/2 transpose (remembered per song).
- The screen stays on while a chart is open.
