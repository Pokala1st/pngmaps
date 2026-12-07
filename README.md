# PNG Maps

A free, installable map app for Papua New Guinea (works on PC and phone browsers).
Built on OpenStreetMap data, MapLibre and PMTiles. No paid services.

## Run it now (test mode)
```bash
python3 serve.py          # then open http://localhost:8080
```
Test mode uses the public OpenStreetMap basemap and a public routing demo, so you need internet.
(Use `serve.py`, not plain `python -m http.server`: PMTiles needs byte-range support.)

## Make it really yours (own tiles, no outside map server)
```bash
bash pipeline/build_tiles.sh     # makes data/png.pmtiles (needs Java 21+)
pip install osmium   # optional: lets the script also build the full search index
```
Refresh the page: the app detects `data/png.pmtiles` and switches to your own map.
For routing without the public demo server, see `pipeline/ROUTING.md`.

## Put it online for real users (free)
It is just static files. Upload the whole folder to Cloudflare Pages, GitHub Pages or Netlify (free tiers).
`png.pmtiles` may exceed a host's per-file limit, so serve it from Cloudflare R2 (free tier) and set
`pmtilesUrl` in `config.js` to that URL (enable CORS and range requests on the bucket).
Phones can then "Add to Home screen" / "Install app".

## Accounts and live locations
- Backend: a free Supabase project named `pngmaps` (database, logins, live updates, one admin function).
- Admins can edit any user (Manage users > Edit): name, username, phone, vehicle, notes (visible only to admins and that user), role and active status. A password is only set when creating a user or when you choose to type a new one; passwords can never be viewed. Safeguards: you cannot demote/disable/delete yourself or the last administrator.
- Nobody can self-register. An administrator creates every account in the app: 👤 menu > Manage users.
- First time only: open the app, tap "First-time setup (administrator)", enter the one-time setup code, and choose your admin username and password.
- Signed-in users can share their live location; everyone signed in can see who is sharing (👤 menu and map markers). Sharing is opt-in, shown clearly, and can be switched off any time (the location is then deleted).
- A phone browser can only send its location while the app is open and the screen is on (the app asks the phone to keep the screen awake while sharing). Continuous background tracking needs a native app.
- People not updated for 30 minutes disappear from the map.
- Live movement (admin): people glide smoothly between updates and leave a coloured trail; each shows Live / minutes ago / last seen. Tap a person (or 👤 > Track) to see status and speed, set a destination, and see the planned road, % done and ETA; the map can follow them. A safety refresh runs every 10 seconds if the live connection drops. Sharing phones also send a heartbeat every 30 s so a stopped person still shows Live.
- Route history: while sharing, a point is saved every 25 m moved (or each minute). The administrator can view any user's trips for a chosen day (Manage users > Routes), shown from A (start) to B (end). Users can see their own (👤 > My routes) and delete them. Users are told this in the consent screen. Nothing is deleted automatically yet.

## What works in v1
Login, admin user management, live location sharing, map, search (starter list of 27 PNG places until you build the full index), GPS location,
tap-to-drop-pin, car directions with step list, saved places (stored on the device), share link,
install to home screen, cached tiles and app files for weak signal.

## Not in v1 (next steps)
Cloud-synced saved places, groups (who can see whom), location history, walking/boat routes, full offline
map download (PMTiles file cache), live traffic, businesses/reviews, Play Store app (Google charges a one-time $25).

## Honest limits
OpenStreetMap coverage in PNG is incomplete: some roads and villages are missing, so routes can be wrong.
Improving OSM locally directly improves this app. Public OSM tile and routing servers are for testing only.

## Groups, password change, alerts, cleanup
- Groups: admins set a Group name on each user (Edit). Users only see people in their own group (and admins see everyone). Users with no group see only themselves.
- Everyone can change their own password (account panel > Change my password). Admin cannot view passwords; use Edit or New password to set one.
- Admin user list has a search box. Admin map shows banners when someone stops sharing or goes off the tracked route.
- Admin > Route history storage: clear route points older than 7/30/90 days (manual).
