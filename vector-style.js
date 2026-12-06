// Map style for tiles made by Planetiler (OpenMapTiles schema).
window.buildVectorStyle = function (cfg, pmtilesHref) {
  const src = 'omt';
  const font = ['Open Sans Semibold'];
  const name = ['coalesce', ['get', 'name:latin'], ['get', 'name']];
  const road = (id, classes, color, w) => ({
    id, type: 'line', source: src, 'source-layer': 'transportation',
    filter: ['all', ['==', ['geometry-type'], 'LineString'], ['in', ['get', 'class'], ['literal', classes]]],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': color, 'line-width': ['interpolate', ['exponential', 1.4], ['zoom'], 5, w[0], 12, w[1], 18, w[2]] }
  });
  return {
    version: 8,
    glyphs: cfg.glyphs,
    sources: { [src]: { type: 'vector', url: 'pmtiles://' + pmtilesHref, attribution: '© OpenStreetMap contributors' } },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#f3f0e8' } },
      { id: 'landcover', type: 'fill', source: src, 'source-layer': 'landcover',
        paint: { 'fill-color': ['match', ['get', 'class'], 'wood', '#cfe3bf', 'grass', '#dcebc9', 'farmland', '#ecebcf', 'wetland', '#d6e8dc', 'sand', '#f3e8c8', '#e4ecd5'] } },
      { id: 'landuse', type: 'fill', source: src, 'source-layer': 'landuse',
        paint: { 'fill-color': ['match', ['get', 'class'], 'residential', '#ebe7de', 'cemetery', '#d3e3c6', 'industrial', '#e4e1e6', 'hospital', '#f4dede', 'school', '#f0e8d6', '#ece8de'], 'fill-opacity': 0.8 } },
      { id: 'water', type: 'fill', source: src, 'source-layer': 'water', paint: { 'fill-color': '#a9d3f0' } },
      { id: 'waterway', type: 'line', source: src, 'source-layer': 'waterway',
        paint: { 'line-color': '#a9d3f0', 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.5, 14, 2] } },
      { id: 'building', type: 'fill', source: src, 'source-layer': 'building', minzoom: 14,
        paint: { 'fill-color': '#ddd7ca', 'fill-outline-color': '#c9c2b2' } },
      road('road-track', ['track', 'path'], '#c9b79a', [0.3, 0.8, 2]),
      road('road-minor', ['minor', 'service'], '#ffffff', [0.3, 1.2, 8]),
      road('road-tertiary', ['tertiary'], '#ffffff', [0.5, 2, 12]),
      road('road-secondary', ['secondary'], '#fde7a8', [0.8, 2.6, 14]),
      road('road-primary', ['primary', 'trunk'], '#f9c76a', [1, 3, 16]),
      road('road-motorway', ['motorway'], '#f2a65a', [1.2, 3.4, 18]),
      { id: 'boundary', type: 'line', source: src, 'source-layer': 'boundary',
        filter: ['<=', ['get', 'admin_level'], 4],
        paint: { 'line-color': '#9b8fb0', 'line-width': 1, 'line-dasharray': [3, 2] } },
      { id: 'road-name', type: 'symbol', source: src, 'source-layer': 'transportation_name', minzoom: 13,
        layout: { 'symbol-placement': 'line', 'text-field': name, 'text-font': font, 'text-size': 11 },
        paint: { 'text-color': '#555', 'text-halo-color': '#fff', 'text-halo-width': 1.5 } },
      { id: 'water-name', type: 'symbol', source: src, 'source-layer': 'water_name',
        layout: { 'text-field': name, 'text-font': font, 'text-size': 12, 'text-letter-spacing': 0.1 },
        paint: { 'text-color': '#4a7fa8', 'text-halo-color': '#fff', 'text-halo-width': 1 } },
      { id: 'place-small', type: 'symbol', source: src, 'source-layer': 'place', minzoom: 9,
        filter: ['in', ['get', 'class'], ['literal', ['village', 'suburb', 'hamlet', 'neighbourhood', 'isolated_dwelling']]],
        layout: { 'text-field': name, 'text-font': font, 'text-size': 12 },
        paint: { 'text-color': '#444', 'text-halo-color': '#fff', 'text-halo-width': 1.4 } },
      { id: 'place-big', type: 'symbol', source: src, 'source-layer': 'place',
        filter: ['in', ['get', 'class'], ['literal', ['city', 'town', 'state', 'country', 'island']]],
        layout: { 'text-field': name, 'text-font': font, 'text-size': ['interpolate', ['linear'], ['zoom'], 4, 12, 10, 17] },
        paint: { 'text-color': '#222', 'text-halo-color': '#fff', 'text-halo-width': 1.6 } }
    ]
  };
};
