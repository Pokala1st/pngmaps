#!/usr/bin/env python3
"""Make data/places.json (the search index) from an OpenStreetMap file.
Usage:  python3 pipeline/build_places.py papua-new-guinea-latest.osm.pbf
Needs:  pip install osmium
"""
import json, sys, os
import osmium

PLACE = {'city': 'City', 'town': 'Town', 'village': 'Village', 'suburb': 'Suburb', 'hamlet': 'Hamlet',
         'neighbourhood': 'Neighbourhood', 'island': 'Island', 'locality': 'Locality'}
AMENITY = {'hospital': 'Hospital', 'clinic': 'Clinic', 'school': 'School', 'university': 'University', 'college': 'College',
           'bank': 'Bank', 'atm': 'ATM', 'police': 'Police', 'fuel': 'Fuel station', 'marketplace': 'Market',
           'place_of_worship': 'Place of worship', 'restaurant': 'Restaurant', 'pharmacy': 'Pharmacy', 'bus_station': 'Bus station',
           'ferry_terminal': 'Ferry terminal', 'townhall': 'Town hall', 'post_office': 'Post office'}
TOURISM = {'hotel': 'Hotel', 'guest_house': 'Guest house', 'museum': 'Museum', 'attraction': 'Attraction', 'viewpoint': 'Viewpoint'}
AEROWAY = {'aerodrome': 'Airport', 'airstrip': 'Airstrip'}

class H(osmium.SimpleHandler):
    def __init__(self):
        super().__init__(); self.out = []
    def node(self, n):
        name = n.tags.get('name')
        if not name: return
        t = None
        for key, table in (('place', PLACE), ('amenity', AMENITY), ('tourism', TOURISM), ('aeroway', AEROWAY)):
            v = n.tags.get(key)
            if v in table: t = table[v]; break
        if not t or not n.location.valid(): return
        region = n.tags.get('addr:city') or n.tags.get('is_in:province') or ''
        self.out.append({'n': name, 't': t, 'r': region, 'lat': round(n.location.lat, 5), 'lon': round(n.location.lon, 5)})

if __name__ == '__main__':
    if len(sys.argv) < 2: sys.exit(__doc__)
    h = H(); h.apply_file(sys.argv[1])
    order = {'City': 0, 'Town': 1, 'Airport': 2, 'Village': 3, 'Suburb': 4}
    h.out.sort(key=lambda p: (order.get(p['t'], 9), p['n']))
    dest = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data', 'places.json')
    with open(dest, 'w', encoding='utf-8') as f: json.dump(h.out, f, ensure_ascii=False, separators=(',', ':'))
    print(f'Wrote {len(h.out)} places to {os.path.normpath(dest)}')
