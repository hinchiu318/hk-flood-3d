"""
Build the compact stormwater drainage reference overlay from official DSD
Drainage Records published on the CSDI Portal (same records shown as
"Drainage Pipes and Manholes" on LandsD GeoInfo Map).

Source layers (OGC WFS, GeoJSON, EPSG:4326):
  Pipe (Stormwater)                      dsd_rcd_1629267205232_85526
  Multiple Pipes (Stormwater)            dsd_rcd_1629267205231_39480
  Box Culvert / Tunnel Path (Stormwater) dsd_rcd_1629267205231_73963
  Manhole (Stormwater)                   dsd_rcd_1629267205232_64331

Sewage and combined layers are deliberately NOT included.

Output: data/stormwater_pipes.json, a compact array format:
  {"lines":    [[kind, lon, lat, lon, lat, ...], ...],   kind 0=pipe, 1=multiple pipes, 2=box culvert
   "manholes": [lon, lat, lon, lat, ...]}
Coordinates are rounded to 5 decimals (~1 m), which is ample for a
visual reference overlay and keeps the file small.

Usage: python3 scripts/build_stormwater_pipes.py
"""
import datetime
import json
import os
import urllib.request

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(BASE_DIR, "data", "stormwater_pipes.json")
WFS = "https://portal.csdi.gov.hk/server/services/common/{id}/MapServer/WFSServer"
PAGE = 10000  # CSDI WFS CountDefault
PREC = 5

LINE_LAYERS = [
    (0, "dsd_rcd_1629267205232_85526", "Pipe_Stormwater"),
    (1, "dsd_rcd_1629267205231_39480", "Multiple_Pipes_Stormwater"),
    (2, "dsd_rcd_1629267205231_73963", "Box_Culvert_Tunnel_Path_Stormwater"),
]
MANHOLE = ("dsd_rcd_1629267205232_64331", "Manhole_Stormwater")


def get_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "HK-Flood-3D-Public-Map/1.0"})
    with urllib.request.urlopen(req, timeout=120) as resp:
        return json.loads(resp.read().decode("utf-8"))


def fetch_all(ds_id, type_name):
    feats, start = [], 0
    while True:
        url = (
            WFS.format(id=ds_id)
            + "?service=WFS&version=2.0.0&request=GetFeature"
            + f"&typeNames=csdi:{type_name}&outputFormat=GeoJSON&srsName=EPSG:4326"
            + f"&count={PAGE}&startIndex={start}"
        )
        page = get_json(url).get("features", [])
        feats.extend(page)
        if len(page) < PAGE:
            break
        start += PAGE
    ids = {f["properties"].get("GmlID") for f in feats}
    if len(ids) != len(feats):
        raise RuntimeError(f"{type_name}: duplicate/missing ids ({len(ids)} unique of {len(feats)})")
    return feats


def main():
    lines, counts = [], {}
    for kind, ds_id, tn in LINE_LAYERS:
        feats = fetch_all(ds_id, tn)
        counts[tn] = len(feats)
        for f in feats:
            g = f.get("geometry")
            if not g:
                continue
            gtype = g.get("type")
            if gtype == "LineString":
                parts = [g["coordinates"]]
            elif gtype == "MultiLineString":
                parts = g["coordinates"]
            else:
                continue
            for part in parts:
                flat = [kind]
                prev = None
                for coord in part:
                    x, y = coord[0], coord[1]
                    p = (round(x, PREC), round(y, PREC))
                    if p != prev:
                        flat.extend(p)
                        prev = p
                if len(flat) >= 5:
                    lines.append(flat)

    mh = fetch_all(*MANHOLE)
    counts[MANHOLE[1]] = len(mh)
    manholes = []
    for f in mh:
        g = f.get("geometry")
        if not g:
            continue
        gtype = g.get("type")
        if gtype == "Point":
            pts = [g["coordinates"]]
        elif gtype == "MultiPoint":
            pts = g["coordinates"]
        else:
            continue
        for coord in pts:
            manholes.extend([round(coord[0], PREC), round(coord[1], PREC)])

    out = {
        "source": "Drainage Services Department - Drainage Records (CSDI Portal), stormwater layers only",
        "source_url": "https://data.gov.hk/en-data/dataset/hk-dsd-dsd_psi_1-drainage-record",
        "retrieved": datetime.date.today().isoformat(),
        "crs": "EPSG:4326",
        "precision_decimals": PREC,
        "line_kinds": {"0": "Pipe (Stormwater)", "1": "Multiple Pipes (Stormwater)", "2": "Box Culvert / Tunnel Path (Stormwater)"},
        "feature_counts": counts,
        "lines": lines,
        "manholes": manholes,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    tmp_out = OUT + ".tmp"
    with open(tmp_out, "w", encoding="utf-8") as fh:
        json.dump(out, fh, separators=(",", ":"))
    os.replace(tmp_out, OUT)
    print(counts, "line parts:", len(lines), "manholes:", len(manholes) // 2)
    print(OUT, os.path.getsize(OUT), "bytes")


if __name__ == "__main__":
    main()
