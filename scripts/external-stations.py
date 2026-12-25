#!/usr/bin/env python3
"""Rebuilds apps/web/src/go/external-stations.json from an Overture Maps release. Rules: docs/research/EXTERNAL_STATIONS.md.

Needs pyarrow and access to overturemaps-us-west-2.s3.us-west-2.amazonaws.com. About 1 minute.
Usage: python3 scripts/external-stations.py 2026-12-16.0
"""
import json, math, os, sys
import pyarrow.compute as pc
import pyarrow.dataset as ds
import pyarrow.fs as fs

RELEASE = sys.argv[1]
OUT = os.path.join(os.path.dirname(__file__), '..', 'apps/web/src/go/external-stations.json')
NOT_PUBLIC = {'osm-w303410261'}  # taxi company depot
NAMES = {'osm-w1446820338': 'MG Electric Park. Charge. Drive.'}
SOCKETS = {'socket:type2': 'Type2', 'socket:type2_cable': 'Type2', 'socket:type2_combo': 'CCS2', 'socket:chademo': 'CHAdeMO', 'socket:type1_combo': 'CCS1'}
REGIONS = {'PH-00': 'National Capital Region'}
KIND = {'n': 'node', 'w': 'way', 'r': 'relation'}

proxy = os.environ.get('HTTPS_PROXY')
opts = {'proxy_options': proxy} if proxy else {}
if os.environ.get('SSL_CERT_FILE'):
    opts['tls_ca_file_path'] = os.environ['SSL_CERT_FILE']
s3 = fs.S3FileSystem(anonymous=True, region='us-west-2', **opts)
b = lambda k: pc.field('bbox', k)
PH = (b('xmin') > 116.7) & (b('xmax') < 126.8) & (b('ymin') > 4.4) & (b('ymax') < 21.3)


def read(path, columns, flt):
    d = ds.dataset(f'overturemaps-us-west-2/release/{RELEASE}/{path}/', filesystem=s3, format='parquet')
    return d.to_table(columns=columns, filter=PH & flt).to_pylist()


def base(id_, name, r, source):
    return {'id': id_, 'name': name, 'lat': round(r['bbox']['ymin'], 5), 'lng': round(r['bbox']['xmin'], 5), 'source': source}


def metres(p, q):
    return math.hypot((p['lat'] - q['lat']) * 111320, (p['lng'] - q['lng']) * 111320 * math.cos(math.radians(p['lat'])))


out = []
for r in read('theme=base/type=infrastructure', ['names', 'source_tags', 'sources', 'bbox'], pc.field('class') == 'charging_station'):
    t, src = dict(r['source_tags'] or []), r['sources'][0]
    updated, who = str(src['update_time'] or '')[:10], t.get('operator') or t.get('brand')
    sockets = [k for k in SOCKETS if t.get(k, '0') not in ('0', 'no')]
    for_cars = t.get('motorcar') in ('yes', 'designated') or sockets or 'capacity:motorcar' in t or who
    if updated < '2022' or not for_cars or t.get('motorcar') == 'no' or 'eSakay' in str(t) or 'tourism' in t:
        continue
    rid = src['record_id'].split('@')[0]
    if f'osm-{rid}' in NOT_PUBLIC:
        continue
    name = NAMES.get(f'osm-{rid}') or (r['names'] or {}).get('primary') or (f'{who} charging station' if who else 'Charging station')
    s = {**base(f'osm-{rid}', name, r, 'osm'), 'updated': updated}
    if who:
        s['operator'] = who
    if sockets:
        # The count is kept only when OpenStreetMap gives a number ("yes" says nothing about how many).
        plugs = {}
        for k in sockets:
            plugs[SOCKETS[k]] = plugs.get(SOCKETS[k], 0) + (int(t[k]) if t[k].isdigit() else 0)
        s['connectors'] = [{'type': p, **({'quantity': n} if n else {})} for p, n in sorted(plugs.items())]
    points = t.get('capacity:motorcar') or t.get('capacity', '')
    if points.isdigit() and int(points):
        s['chargingPoints'] = int(points)
    if t.get('addr:street'):
        s['address'] = ' '.join(filter(None, [t.get('addr:housenumber'), t['addr:street']]))
    if t.get('opening_hours'):
        s['operatingHours'] = t['opening_hours']
    if t.get('access') == 'customers':
        s['access'] = 'customers'
    s['sourceUrl'] = f'https://www.openstreetmap.org/{KIND[rid[0]]}/{rid[1:]}'
    out.append(s)
for r in read('theme=places/type=place', ['id', 'names', 'sources', 'bbox', 'basic_category', 'addresses', 'operating_status', 'websites'], pc.field('basic_category') == 'ev_charging_station'):
    name = r['names']['primary'].replace(' Charging Station', '')
    s = {**base(f"ovt-{r['id']}", name, r, 'overture'), 'updated': str(r['sources'][0]['update_time'] or '')[:10]}
    where = (r['addresses'] or [{}])[0]
    for key, value in {'address': where.get('freeform'), 'city': where.get('locality'), 'region': REGIONS.get(where.get('region')), 'sourceUrl': (r['websites'] or [None])[0],
                       'status': {'open': 'active', 'temporarily_closed': 'inactive', 'permanently_closed': 'closed'}.get(r['operating_status'])}.items():
        if value:
            s[key] = value
    if not any(metres(s, p) < 150 and name.split()[0] in p['name'] for p in out):
        out.append(s)
# Open Charge Map is richer and newer: leave out our copy of a place it already lists. Within 50 m, or within 300 m with the same brand.
with open(os.path.join(os.path.dirname(OUT), 'openchargemap-stations.json')) as f:
    ocm = json.load(f)['stations']


def listed(s):
    brand = (s.get('operator') or s['name']).lower().split()[0]
    same = brand not in ('charging', 'ev')
    return any(metres(s, p) < (300 if same and brand in f"{p['name']} {p.get('operator', '')}".lower().split() else 50) for p in ocm)


found = len(out)
out = [s for s in out if not listed(s)]
print(found - len(out), 'left out: already in Open Charge Map')
out.sort(key=lambda s: s['id'])
with open(OUT, 'w') as f:
    json.dump({'release': RELEASE, 'stations': out}, f, indent=1, ensure_ascii=False)
    f.write('\n')
print(len(out), 'stations')
