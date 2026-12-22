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

Output: data/stormwater_pipes.json (v3), a compact array format:
  {"version": 3,
   "lines":         [[kind, lon, lat, lon, lat, ...], ...],   kind 0=pipe, 1=multiple pipes, 2=box culvert
   "line_attrs":    [[w_mm, h_mm, cells, us_il, ds_il, len_m, mat_id, feat_id], ...],
   "materials":     ["", "Concrete", "PVC", ...],
   "manholes":      [lon, lat, lon, lat, ...],
   "manhole_attrs": [[cl, il, mat_id, feat_id], ...]}
Coordinates are rounded to 5 decimals (~1 m), keeping the file compact while
enabling click-to-inspect official CSDI pipe & manhole IDs, cover/invert levels (mPD),
Manning full-bore capacity (m3/s), live tide-locking status, and Rattle ICM 1D/2D runs.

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


def _parse_int_pos(val):
    if val is None:
        return 0
    try:
        v = float(val)
        return int(round(v)) if v > 0 else 0
    except (TypeError, ValueError):
        return 0


def _parse_il(val):
    if val is None:
        return None
    try:
        v = float(val)
        if -20.0 <= v <= 900.0:
            return round(v, 2)
        return None
    except (TypeError, ValueError):
        return None


def _parse_len(props):
    for k in ("CMPU_LEN", "SHAPE_Length"):
        val = props.get(k)
        if val is None:
            continue
        try:
            v = float(val)
            if v > 0:
                return round(v, 1)
        except (TypeError, ValueError):
            pass
    return 0


def main():
    lines, line_attrs, counts = [], [], {}
    materials = [""]
    mat_index = {"": 0}
    attr_stats = {"with_w": 0, "with_us": 0, "with_ds": 0}

    for kind, ds_id, tn in LINE_LAYERS:
        feats = fetch_all(ds_id, tn)
        counts[tn] = len(feats)
        for f in feats:
            g = f.get("geometry")
            if not g:
                continue
            p = f.get("properties") or {}
            w_mm = _parse_int_pos(p.get("WIDTH"))
            h_mm = _parse_int_pos(p.get("HEIGHT"))
            cells = max(1, _parse_int_pos(p.get("CELL_NUM")) or 1)
            us_il = _parse_il(p.get("US_IL"))
            ds_il = _parse_il(p.get("DS_IL"))
            len_m = _parse_len(p)
            mat_raw = (p.get("MATERIAL") or "").strip()
            if mat_raw.lower() in ("unspecified", "unknown", "n/a", "nil"):
                mat_raw = ""
            if mat_raw not in mat_index:
                mat_index[mat_raw] = len(materials)
                materials.append(mat_raw)
            mat_id = mat_index[mat_raw]
            feat_id = (p.get("FEAT_NUM") or "").strip()
            attr = [w_mm, h_mm, cells, us_il, ds_il, len_m, mat_id, feat_id]

            parts = g["coordinates"] if g["type"] == "MultiLineString" else [g["coordinates"]]
            for part in parts:
                flat = [kind]
                prev = None
                for x, y in part:
                    pt = (round(x, PREC), round(y, PREC))
                    if pt != prev:
                        flat.extend(pt)
                        prev = pt
                if len(flat) >= 5:
                    lines.append(flat)
                    line_attrs.append(attr)
                    if w_mm > 0:
                        attr_stats["with_w"] += 1
                    if us_il is not None:
                        attr_stats["with_us"] += 1
                    if ds_il is not None:
                        attr_stats["with_ds"] += 1

    assert len(lines) == len(line_attrs), f"Mismatch lines ({len(lines)}) vs line_attrs ({len(line_attrs)})"

    mh = fetch_all(*MANHOLE)
    counts[MANHOLE[1]] = len(mh)
    manholes = []
    manhole_attrs = []
    mh_stats = {"with_cl": 0, "with_il": 0, "with_fid": 0}
    for f in mh:
        g = f.get("geometry")
        if g and g["type"] == "Point":
            p = f.get("properties") or {}
            cl = _parse_il(p.get("CL"))
            il = _parse_il(p.get("IL"))
            mat_raw = (p.get("MATERIAL") or "").strip()
            if mat_raw.lower() in ("unspecified", "unknown", "n/a", "nil"):
                mat_raw = ""
            if mat_raw not in mat_index:
                mat_index[mat_raw] = len(materials)
                materials.append(mat_raw)
            mat_id = mat_index[mat_raw]
            feat_id = (p.get("FEAT_NUM") or "").strip()
            manholes.extend([round(g["coordinates"][0], PREC), round(g["coordinates"][1], PREC)])
            manhole_attrs.append([cl, il, mat_id, feat_id])
            if cl is not None:
                mh_stats["with_cl"] += 1
            if il is not None:
                mh_stats["with_il"] += 1
            if feat_id:
                mh_stats["with_fid"] += 1

    assert len(manholes) // 2 == len(manhole_attrs)

    out = {
        "version": 3,
        "source": "Drainage Services Department - Drainage Records (CSDI Portal), stormwater layers only",
        "source_url": "https://data.gov.hk/en-data/dataset/hk-dsd-dsd_psi_1-drainage-record",
        "retrieved": datetime.date.today().isoformat(),
        "crs": "EPSG:4326",
        "precision_decimals": PREC,
        "line_kinds": {"0": "Pipe (Stormwater)", "1": "Multiple Pipes (Stormwater)", "2": "Box Culvert / Tunnel Path (Stormwater)"},
        "attr_schema": ["w_mm", "h_mm", "cells", "us_il", "ds_il", "len_m", "mat_id", "feat_id"],
        "manhole_attr_schema": ["cl", "il", "mat_id", "feat_id"],
        "materials": materials,
        "feature_counts": counts,
        "attr_stats": attr_stats,
        "manhole_attr_stats": mh_stats,
        "lines": lines,
        "line_attrs": line_attrs,
        "manholes": manholes,
        "manhole_attrs": manhole_attrs,
    }
    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump(out, fh, separators=(",", ":"))
    print(counts, "line parts:", len(lines), "attrs:", len(line_attrs), "manholes:", len(manholes) // 2)
    print("attr_stats:", attr_stats, "materials:", materials)
    print(OUT, os.path.getsize(OUT), f"bytes ({os.path.getsize(OUT)/1024/1024:.2f} MB)")


if __name__ == "__main__":
    main()
