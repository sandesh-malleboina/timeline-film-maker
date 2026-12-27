# Timeline film maker

Turns a Google Maps Timeline export into a short travel video, entirely in the browser.

**Open it:** https://sandesh-malleboina.github.io/timeline-film-maker/

- Add `Timeline.json` from your phone (Android or iPhone export) or older Google Takeout location files. The file is read on your device and never uploaded; the page has no server.
- Pick the dates, or one of the trips it finds.
- Hide home, work or any area you tap on the map. Rename or drop town names.
- Choose a map style, a shape (9:16, 4:5 or square) and a length, then make an MP4 with the browser's own encoder.

Google keeps Timeline on the phone, not in the account, so there is no sign-in that could read it. Exporting the file is the only way.

## Folders

| Folder | Contents |
|---|---|
| `docs/` | The site: `index.html`, `app.js`, and two data files (`map.json`, `places.json`). Served by GitHub Pages. |
| `tools/build_data.py` | Rebuilds the two data files from Natural Earth and GeoNames. |
| `test/` | A local test server and a small Chrome driver used to test the page end to end. |
| `ps5-renderer/make_video.py` | The first version: a Python script that renders the same kind of film on a PC, with a darkened satellite background (Sentinel-2 cloudless by EOX). |

## Credits

Map shapes: Natural Earth (public domain). Place names: GeoNames (CC BY 4.0). MP4 writing: mp4-muxer (MIT).
