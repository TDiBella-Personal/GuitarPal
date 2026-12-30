# GuitarPal

Tom's personal songbook for live gigs: charts, band and status tags, set lists. Runs on iPad and iPhone as a home-screen web app.

- **Offline first.** The app files are cached by a service worker, and every song, chart and picture is stored on the device (IndexedDB). Nothing needs WiFi at a venue.
- **No charts in this repo.** The song library lives on the device. Back it up from Settings to a JSON file (save it to Dropbox), and load it on another device with Restore.
- **Plain files.** `index.html`, `style.css`, `app.js`, `sw.js`. No build step. Bump `VERSION` in `sw.js` on each release.

## Chart format

Type a chart like a chord sheet. A line starting with `#` is a section name. Lines that are all chords (bars `|` and `x2` allowed) are highlighted and transpose with the +/- buttons. Everything else shows as written, in a fixed-width font so chords stay over the words.

## Practice marks

On a chart, tap **Work on** to mark the whole song or single sections, with an optional note. Marks are kept per band and work offline. With a sync key pasted in Settings, marks and status changes sync between devices through `marks.json` in a private repo; the newest change to each song wins. The **Practice** tab lists them for all bands, one band or one performance (set), followed by every other song by stage, with the count for each stage on top.

## Removing songs

**Remove songs** in the Library, or the button at the bottom of a chart, takes a song out of one band's lists on Tom's devices. Nothing is deleted: **Removed** at the bottom of the Library puts it back with its marks and status. A set that names the song keeps showing it. Whole sets are removed from the Sets tab, and a chart opened from a set has a button to take that song out of it; both can be put back from the Sets tab.

## Live controls

- Swipe left/right or the big buttons at the bottom: next/previous song in the set.
- Bluetooth page-turner pedals: Left/Right arrows change songs, PageUp/PageDown scroll.
- Tap any chord on a Board or Notes chart (or the Shapes button) for small voicings: triads and 3 or 4 string shapes, 3 frets or less. Tap a shape to star it; the next chord sorts nearest to that spot on the neck. Shapes are computed in `chords.js`.
- A-/A+ text size, -1/2 / +1/2 transpose (remembered per song).
- The screen stays on while a chart is open.

## Bands

A song is stored once and lists every band that plays it in `bands`. Anything that differs for one band (key, capo, tempo, status, notes, start, tone, board, parts) goes in `perBand: {"Rhino Down": {...}}`. The chart shows the version for the open set's band or the Library band filter, and a song in more than one band gets band chips on its chart.

## Learning tabs

`parts` adds extra tabs to a song (a solo map, a riff, a transcribed part): `[{id, name, blocks}]`. Block types: `head`, `text`, `neck` (fretboard map), `bars` (bar-by-bar chord map), `tab` (six-line tab). The format is documented above `renderPart` in `app.js`.
