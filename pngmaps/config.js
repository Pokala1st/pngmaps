// PNG Maps settings. Edit this file to change data sources.
window.PNGMAPS_CONFIG = {
  center: [147.0, -6.3],          // [longitude, latitude]
  zoom: 5,
  maxBounds: [[138.5, -13.5], [159.5, 1.0]],

  // Your own tiles (made by pipeline/build_tiles.sh). If this file is missing,
  // the app falls back to the raster basemap below so you can still test.
  pmtilesUrl: 'data/png.pmtiles',

  // TEST-ONLY basemap. OpenStreetMap's public tile servers are not for heavy
  // production use. Replace with your own PMTiles before real users arrive.
  rasterFallback: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  rasterAttribution: '© OpenStreetMap contributors',

  // Fonts for map labels in vector mode. Host your own for offline use.
  glyphs: 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf',

  // Search index (made by pipeline/build_places.py, or the small starter list).
  placesUrl: 'data/places.json',

  // Routing. This public OSRM demo server is TEST-ONLY (car routes).
  // Self-host OSRM (see pipeline/ROUTING.md) and put your URL here.
  routingUrl: 'https://router.project-osrm.org/route/v1/driving',

  // Accounts and live locations (Supabase free tier). The key below is a public
  // "publishable" key: it is safe in the app because database rules protect the data.
  supabaseUrl: 'https://omqtzarwmwyqtwssyyvl.supabase.co',
  supabaseKey: 'sb_publishable_UXKSdo-SKaBn2c8llimy_w_fkpuaqW4'
};
