# TideHere

The main page combines a seven-day tide planner with a globe. It is static and has no build step. From the repository root, serve it locally with

    python3 -m http.server 8090 --bind 127.0.0.1 --directory apps/tide

Open http://127.0.0.1:8090/ for the planner or http://127.0.0.1:8090/?view=globe for the globe. Run the offline interaction checks with Node 20 or newer.

    node scripts/tide-test-planner.cjs

## How the two views fit together

- `planner.js` renders upcoming tides, a draggable chart, seven local dates, sunrise and sunset, upcoming daylight lows, and a shareable text summary. It loads before `tide.js`. Each view uses the same place, forecast, units and height reference.
- With no saved place the planner features Atlantic City, NJ. The example coast uses the same live provider path as search results and is never saved automatically. A direct globe visit starts with the whole planet. The browser remembers up to three recent places. Set home pins a coast independently of recents. The footer can clear both.
- `tide.js` handles place selection, forecasts, astronomy and the interactive canvas. A NOAA station within 15 km takes priority. Elsewhere the app labels Open-Meteo results as model estimates. Heights between NOAA high and low predictions are interpolated. The chart is for planning only. Check official local tables and advice for navigation and safety.
- Explore globe loads the EOT20 field on demand. In Tides mode, color represents modeled tide relative to its mean. Day & night shows sunlight instead. The pin button toggles named coasts. The globe button resets zoom. Moon view follows the point under the Moon. Play advances one hour per second. A long press looks up a coast using BigDataCloud and previews the point before it is saved. Named ports include a time zone. A picked US point takes its zone from the nearest NOAA station's state; elsewhere Open-Meteo is asked, and times are marked UTC if it does not answer.
- `planner.css` and `atlas.css` style the planner and the globe respectively, alongside the original `tide.css`. The decorative lighthouse panorama in `shore.webp` is generated artwork. The forecast chart and globe are drawn in code.

## Sharing and fallback

- Share day puts a named coast and the local date in the URL fragment. The starter towns and globe ports resolve locally. Search results are looked up again by name and must match the original geocoder ID. The recipient keeps their own default coast. Device fixes and points picked by hand share text only.
- If NOAA fails for a starter station, the planner tries the existing static tide table. It checks the station ID and seven-day coverage before using any predictions. The packed heights are thousandths of a foot above MLLW. Rebuild the table pages on their normal schedule. Expired cache data is labeled and cannot be shared.
- The browser Back and Forward controls switch between the planner and the globe. A globe link can use `?view=globe`.

## Checks

The test script uses the real bundled astronomy, harmonics and coast data with simulated time, browser controls and upstream responses. Before shipping, check rendering at phone and desktop widths, touch and keyboard input, location permission, provider availability, share sheets, an offline return, and the time-zone label near a daylight-saving transition.

**Data shipped in `data/`:**
- `tide-field.bin` + `tide-field.json` — EOT20 ocean tide (Hart-Davis
  et al., 2021, DGFI-TUM; CC BY 4.0, <https://doi.org/10.17882/79489>)
  downsampled to 1°, eight constituents (M2 S2 N2 K2 K1 O1 P1 Q1),
  amplitude in mm (uint16) + Greenwich phase (uint8). Built once by
  `scripts/tide-prep-field.py`.
- `land-110m.json`, `land-50m.bin` — Natural Earth land (public domain),
  built by `scripts/tide-prep-coast.py`.
- `noaa-stations.json` — NOAA CO-OPS tide-prediction station index
  (id, name, lat, lon, type, state, reference), reduced from the public
  MDAPI.
- `lib/astronomy.js` — astronomy-engine (Don Cross, MIT).
  `lib/harmonics.js` — the harmonic prediction core (ours), gated against
  NOAA official predictions by `scripts/tide-test-harmonics.js`.

**Network and storage.** The app is static. A forecast may send a station ID to NOAA or coordinates to Open-Meteo for marine and weather data. Search uses Open-Meteo. A long press on the globe requests a place name from BigDataCloud. The map, astronomy and tide field use local assets. Forecast cache entries are separate from home and recent places. NOAA predictions are cached for 24 hours and marine forecasts for six hours. Telemetry has no configured endpoint.

**Place pages** (`tide-times/`, 2026-11-12): one page per NOAA tidal
water-level station, plus (2026-11-16, Batch A) 173 NOAA harmonic prediction
stations with no live gauge listed in `scripts/tide-extra-stations.json`;
built from NOAA data, and rebuilt every January:

    python scripts/tide-fetch-places.py 2028
    python scripts/tide-build-places.py 2028

Each page carries NOAA's official high and low predictions from just before
the build to the end of the year, and shows them first (2026-11-17): the
harmonic engine's own answer was wrong over a year at 177 of 408 stations.
`node scripts/tide-test-pages.js YEAR` checks every page carries exactly
NOAA's turns (`--engine` also reports the engine). A page shown after its
saved turns run out falls back to the engine, so rebuild before the year ends.

The generated `tide-times/<place>/` folders and `sitemap.xml` are output;
edit the script, not them. `tide-times/place.js` fills in the live week.
Under today's tides each page has a moon line - phase, % lit, moonrise and
moonset at the station, linking to `/moon/` - from `lib/astronomy.js`, loaded
only once the tide is drawn (2026-11-17, backlog item 4).
What could come next: `../../docs/tide-places-backlog.md`.

**Moon page** (`moon/`, 2026-11-16): *moon phase today* - the phase drawn
and named, % lit, the next full and new moon, then moonrise/moonset and
where the moon is now for your place (the globe's saved place, shared via
`localStorage`), the next eight phases, a month calendar, the spring/neap
link, and a short FAQ. All computed in the browser from `lib/astronomy.js`;
only the place search touches the network. Hand-written, not generated:
after changing `moon.css`, `moon.js` or `lib/astronomy.js`, run
`python scripts/tide-stamp.py` to refresh the `?v=` stamps. `?t=<ISO time>`
renders another moment, for checking.

**Hosting:** a Cloudflare Worker with static assets, no script —
`../../cloudflare/tide/wrangler.jsonc` serves this folder as it is.
See `../../cloudflare/README.md`.

**To remove:** delete `apps/tide/` and `cloudflare/tide/`, and delete the
`tide` Worker in the Cloudflare dashboard.
