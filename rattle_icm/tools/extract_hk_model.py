#!/usr/bin/env python3
"""
Extract a coupled 1D/2D Rattle ICM open model (.ricm) directly from HK-Flood-3D's
official open datasets:
  - data/stormwater_pipes.json  (CSDI / DSD GeoInfo Map stormwater pipes & manholes)
  - data/hk_lidar_flood.png     (LandsD 5m LiDAR DTM, LOD1 ~35m RGBA-encoded)
  - data/lidar_lod_meta.json    (Geographic bounds & datum metadata)

Zero third-party dependencies (pure Python 3 standard library).

Examples:
  python rattle_icm/tools/extract_hk_model.py --preset wong_tai_sin --out /tmp/wts.ricm
  python rattle_icm/tools/extract_hk_model.py --preset chai_wan --rain 155 --tide 2.3 --out /tmp/cw.ricm
  python rattle_icm/tools/extract_hk_model.py --bbox 114.186,22.337,114.200,22.346 --out /tmp/custom.ricm
"""

import argparse
import json
import math
import os
import struct
import zlib

# Hong Kong documented rainstorm & coastal hotspots (west, south, east, north)
HK_PRESETS = {
    "wong_tai_sin": {
        "label": "Wong Tai Sin / Lung Cheung Road (2023 Black Rainstorm Hotspot)",
        "bbox": (114.188, 22.337, 114.200, 22.346),
        "rain_mm_hr": 158.1,
        "tide_mpd": 2.3,
    },
    "chai_wan": {
        "label": "Chai Wan / Wan Tsui Road (2023 Black Rainstorm Hotspot)",
        "bbox": (114.231, 22.260, 114.244, 22.269),
        "rain_mm_hr": 158.1,
        "tide_mpd": 2.4,
    },
    "tai_o": {
        "label": "Tai O (Coastal Storm Surge & Tide-Locking Hotspot)",
        "bbox": (113.857, 22.248, 113.870, 22.258),
        "rain_mm_hr": 134.0,
        "tide_mpd": 3.4,
    },
    "central": {
        "label": "Central / Sheung Wan (Dense Urban Stormwater Network)",
        "bbox": (114.150, 22.279, 114.163, 22.288),
        "rain_mm_hr": 155.0,
        "tide_mpd": 2.3,
    },
}


def dsd_material_manning_n(mat: str) -> float:
    m = (mat or "").strip()
    if m in ("PVC", "uPVC", "HDPE", "Polyethylene", "Polypropylene",
             "High Density Polyethylene", "GRP"):
        return 0.011
    if m in ("Ductile Iron", "Cast Iron", "Mild Steel", "Steel",
             "STAINLESS STEEL", "GMS"):
        return 0.012
    if m in ("Brick", "Masonry", "Stone"):
        return 0.017
    return 0.013


def decode_png_rgba(path: str):
    """Pure-stdlib RGBA/RGB 8-bit non-interlaced PNG decoder (handles all 5 PNG filters)."""
    with open(path, "rb") as f:
        data = f.read()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError(f"Not a PNG file: {path}")

    pos = 8
    w = h = bit_depth = color_type = 0
    idat_chunks = []
    while pos < len(data):
        length, ctype = struct.unpack(">I4s", data[pos:pos + 8])
        chunk = data[pos + 8:pos + 8 + length]
        pos += 12 + length
        if ctype == b"IHDR":
            w, h, bit_depth, color_type, comp, filt, interlace = struct.unpack(">IIBBBBB", chunk)
            if bit_depth != 8 or interlace != 0 or color_type not in (2, 6):
                raise ValueError(f"Unsupported PNG format (depth={bit_depth}, type={color_type})")
        elif ctype == b"IDAT":
            idat_chunks.append(chunk)
        elif ctype == b"IEND":
            break

    bpp = 4 if color_type == 6 else 3
    stride = w * bpp
    raw = zlib.decompress(b"".join(idat_chunks))
    out = bytearray(h * stride)
    in_pos = 0
    for y in range(h):
        ftype = raw[in_pos]
        in_pos += 1
        row_off = y * stride
        prev_off = (y - 1) * stride
        for x in range(stride):
            val = raw[in_pos + x]
            a = out[row_off + x - bpp] if x >= bpp else 0
            b = out[prev_off + x] if y > 0 else 0
            c = out[prev_off + x - bpp] if (y > 0 and x >= bpp) else 0
            if ftype == 0:
                recon = val
            elif ftype == 1:
                recon = (val + a) & 0xFF
            elif ftype == 2:
                recon = (val + b) & 0xFF
            elif ftype == 3:
                recon = (val + ((a + b) >> 1)) & 0xFF
            elif ftype == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                recon = (val + pr) & 0xFF
            else:
                raise ValueError(f"Unknown PNG filter {ftype}")
            out[row_off + x] = recon
        in_pos += stride
    return w, h, bpp, out


def sample_lidar(rgba, w, h, bpp, hk_bounds, lng, lat):
    hk_w, hk_s, hk_e, hk_n = hk_bounds
    px = min(w - 1, max(0, int(round(((lng - hk_w) / (hk_e - hk_w)) * (w - 1)))))
    py = min(h - 1, max(0, int(round(((hk_n - lat) / (hk_n - hk_s)) * (h - 1)))))
    off = (py * w + px) * bpp
    r, g, b = rgba[off], rgba[off + 1], rgba[off + 2]
    elev = (r * 256 + g) * 0.02 - 20.0
    is_land = b > 0
    return elev, is_land


def extract_hk_ricm(
    repo_root: str,
    bbox,
    out_path: str,
    mode: str = "1d2d",
    nx: int = 36,
    ny: int = 30,
    duration_s: float = 3600.0,
    rain_mm_hr: float = 155.0,
    tide_mpd: float = 2.3,
    snap_m: float = 8.0,
    max_pipes: int = 600,
    min_diam_mm: int = 300,
):
    west, south, east, north = bbox
    mid_lat = 0.5 * (south + north)
    m_per_deg_lng = 111320.0 * math.cos(math.radians(mid_lat))
    m_per_deg_lat = 110740.0
    width_m = max(100.0, (east - west) * m_per_deg_lng)
    height_m = max(100.0, (north - south) * m_per_deg_lat)
    dx = width_m / nx
    dy = height_m / ny

    meta_path = os.path.join(repo_root, "data", "lidar_lod_meta.json")
    lidar_path = os.path.join(repo_root, "data", "hk_lidar_flood.png")
    pipes_path = os.path.join(repo_root, "data", "stormwater_pipes.json")

    with open(meta_path, "r", encoding="utf-8") as f:
        meta = json.load(f)
    hk_bounds = meta["bounds"]
    lw, lh, lbpp, lbuf = decode_png_rgba(lidar_path)

    # 1. Build 2D structured DEM grid
    cells = []
    for r in range(ny):
        lat = north - ((r + 0.5) / ny) * (north - south)
        for c in range(nx):
            lng = west + ((c + 0.5) / nx) * (east - west)
            z, is_land = sample_lidar(lbuf, lw, lh, lbpp, hk_bounds, lng, lat)
            is_ocean = 0 if is_land else 1
            active = 1 if is_land else 0
            is_rural = 1 if (is_land and z >= 25.0) else 0
            manning_n = 0.070 if is_rural else 0.025
            cells.append((z, active, is_ocean, is_rural, manning_n))

    # 2. Extract real DSD stormwater pipes inside bbox
    with open(pipes_path, "r", encoding="utf-8") as f:
        pdata = json.load(f)
    materials = pdata.get("materials", [""])
    lines = pdata["lines"]
    attrs = pdata["line_attrs"]

    raw_pipes = []
    for line, attr in zip(lines, attrs):
        if len(line) < 5:
            continue
        kind = line[0]
        lon0, lat0 = line[1], line[2]
        lon1, lat1 = line[-2], line[-1]
        if not (west <= lon0 <= east and south <= lat0 <= north and
                west <= lon1 <= east and south <= lat1 <= north):
            continue
        w_mm, h_mm, n_cells, us_il, ds_il, len_m, mat_id, feat_id = attr
        eff_w = w_mm if w_mm > 0 else 450
        if eff_w < min_diam_mm and kind == 0:
            continue
        x0 = (lon0 - west) * m_per_deg_lng
        y0 = (north - lat0) * m_per_deg_lat
        x1 = (lon1 - west) * m_per_deg_lng
        y1 = (north - lat1) * m_per_deg_lat
        geom_len = math.hypot(x1 - x0, y1 - y0)
        length = float(len_m) if (len_m and len_m > 1.0) else max(5.0, geom_len)
        mat_name = materials[mat_id] if (0 <= mat_id < len(materials)) else ""
        raw_pipes.append({
            "kind": kind,
            "lon0": lon0, "lat0": lat0, "x0": x0, "y0": y0,
            "lon1": lon1, "lat1": lat1, "x1": x1, "y1": y1,
            "w_m": eff_w / 1000.0,
            "h_m": (h_mm / 1000.0) if h_mm > 0 else (eff_w / 1000.0),
            "cells": max(1, int(n_cells or 1)),
            "us_il": us_il,
            "ds_il": ds_il,
            "len_m": length,
            "manning_n": dsd_material_manning_n(mat_name),
        })

    # Prioritize larger trunk pipes & culverts if district exceeds max_pipes
    raw_pipes.sort(key=lambda p: (p["kind"], p["w_m"] * p["cells"]), reverse=True)
    raw_pipes = raw_pipes[:max_pipes]

    # Snap pipe endpoints into unique 1D manhole nodes (spatial grid hash)
    node_buckets = {}
    nodes = []

    def get_or_create_node(lon, lat, x_m, y_m, il_hint):
        key = (int(round(x_m / snap_m)), int(round(y_m / snap_m)))
        if key in node_buckets:
            nid = node_buckets[key]
            if il_hint is not None:
                nodes[nid]["il_samples"].append(il_hint)
            return nid
        z_g, is_land = sample_lidar(lbuf, lw, lh, lbpp, hk_bounds, lon, lat)
        nid = len(nodes)
        node_buckets[key] = nid
        nodes.append({
            "x_m": x_m, "y_m": y_m, "lon": lon, "lat": lat,
            "ground": z_g if is_land else max(z_g, 0.5),
            "is_land": is_land,
            "il_samples": [il_hint] if il_hint is not None else [],
            "out_deg": 0, "in_deg": 0,
        })
        return nid

    conduits = []
    seen_pairs = set()
    for p in raw_pipes:
        u = get_or_create_node(p["lon0"], p["lat0"], p["x0"], p["y0"], p["us_il"])
        d = get_or_create_node(p["lon1"], p["lat1"], p["x1"], p["y1"], p["ds_il"])
        if u == d or (u, d) in seen_pairs:
            continue
        # Orient conduit downhill if invert levels or ground elevation show reverse digitization
        u_z = p["us_il"] if p["us_il"] is not None else nodes[u]["ground"] - 2.0
        d_z = p["ds_il"] if p["ds_il"] is not None else nodes[d]["ground"] - 2.0
        if d_z > u_z + 0.05:
            u, d = d, u
            u_z, d_z = d_z, u_z
        seen_pairs.add((u, d))
        nodes[u]["out_deg"] += 1
        nodes[d]["in_deg"] += 1
        conduits.append({
            "us": u, "ds": d,
            "kind": p["kind"],
            "w_m": p["w_m"], "h_m": p["h_m"], "cells": p["cells"],
            "len_m": p["len_m"],
            "us_il": u_z, "ds_il": d_z,
            "n": p["manning_n"],
        })

    # Finalize node inverts, mark terminal downstream nodes as tidal/free outfalls
    for nd in nodes:
        if nd["il_samples"]:
            inv = min(nd["il_samples"])
        else:
            inv = nd["ground"] - 2.0
        nd["invert"] = min(inv, nd["ground"] - 0.5)
        nd["is_outfall"] = (nd["out_deg"] == 0 and nd["in_deg"] > 0)
        nd["flap_gate"] = nd["is_outfall"]

    # Build unique 1D-2D couplings (one link per non-outfall active-land manhole)
    couplings = []
    for nid, nd in enumerate(nodes):
        if nd["is_outfall"]:
            continue
        col = min(nx - 1, max(0, int((nd["x_m"] / width_m) * nx)))
        row = min(ny - 1, max(0, int((nd["y_m"] / height_m) * ny)))
        cid = row * nx + col
        if cells[cid][1] == 1:  # active land cell
            crest = max(nd["ground"], cells[cid][0])
            couplings.append((nid, cid, crest, 2.2, 1.60, 0.35, 0.62))

    # Kernel-equivalent topology verification before writing
    assert all(0 <= c["us"] < len(nodes) and 0 <= c["ds"] < len(nodes) and c["us"] != c["ds"]
               for c in conduits), "pipes_valid invariant violated"
    assert len({lk[0] for lk in couplings}) == len(couplings), "couplings_valid Nodup violated"
    assert all(0 <= lk[0] < len(nodes) and 0 <= lk[1] < len(cells)
               for lk in couplings), "couplings_in_range violated"

    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with open(out_path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("# Rattle ICM Open Model (.ricm) extracted from HK-Flood-3D CSDI DSD + LandsD LiDAR\n")
        fh.write(f"# BBOX: west={west:.5f} south={south:.5f} east={east:.5f} north={north:.5f}\n")
        fh.write(f"CONFIG {mode} {duration_s:.1f} {rain_mm_hr:.2f} {tide_mpd:.2f}\n")
        for nd in nodes:
            fh.write(
                f"NODE {nd['invert']:.3f} {nd['ground']:.3f} 1.50 0.0 0.85 "
                f"{1 if nd['is_outfall'] else 0} {1 if nd['flap_gate'] else 0} "
                f"{nd['x_m']:.2f} {nd['y_m']:.2f}\n"
            )
        for c in conduits:
            fh.write(
                f"PIPE {c['us']} {c['ds']} {c['kind']} {c['w_m']:.3f} {c['h_m']:.3f} "
                f"{c['cells']} {c['len_m']:.2f} {c['us_il']:.3f} {c['ds_il']:.3f} {c['n']:.4f}\n"
            )
        fh.write(f"GRID {nx} {ny} {dx:.3f} {dy:.3f}\n")
        for z, act, oc, rur, mn in cells:
            fh.write(f"CELL {z:.3f} {act} {oc} {rur} {mn:.4f}\n")
        for nid, cid, crest, ww, wc, oa, oc in couplings:
            fh.write(f"LINK {nid} {cid} {crest:.3f} {ww:.2f} {wc:.2f} {oa:.3f} {oc:.2f}\n")

    return {
        "out_path": out_path,
        "bbox": bbox,
        "grid": f"{nx}x{ny} ({dx:.1f}m x {dy:.1f}m)",
        "nodes_1d": len(nodes),
        "outfalls_1d": sum(1 for n in nodes if n["is_outfall"]),
        "conduits_1d": len(conduits),
        "couplings_1d2d": len(couplings),
    }


def main():
    ap = argparse.ArgumentParser(description="Extract HK 1D/2D .ricm model from HK-Flood-3D data")
    ap.add_argument("--preset", choices=sorted(HK_PRESETS.keys()), default="wong_tai_sin")
    ap.add_argument("--bbox", help="Custom west,south,east,north (WGS84)")
    ap.add_argument("--mode", choices=["1d", "2d", "1d2d"], default="1d2d")
    ap.add_argument("--nx", type=int, default=36)
    ap.add_argument("--ny", type=int, default=30)
    ap.add_argument("--duration", type=float, default=3600.0)
    ap.add_argument("--rain", type=float, default=None)
    ap.add_argument("--tide", type=float, default=None)
    ap.add_argument("--max-pipes", type=int, default=500)
    ap.add_argument("--min-diam-mm", type=int, default=300)
    ap.add_argument("--out", required=True, help="Output .ricm file path")
    args = ap.parse_args()

    repo_root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    preset = HK_PRESETS[args.preset]
    bbox = tuple(float(x) for x in args.bbox.split(",")) if args.bbox else preset["bbox"]
    rain = args.rain if args.rain is not None else preset["rain_mm_hr"]
    tide = args.tide if args.tide is not None else preset["tide_mpd"]

    summary = extract_hk_ricm(
        repo_root=repo_root,
        bbox=bbox,
        out_path=args.out,
        mode=args.mode,
        nx=args.nx,
        ny=args.ny,
        duration_s=args.duration,
        rain_mm_hr=rain,
        tide_mpd=tide,
        max_pipes=args.max_pipes,
        min_diam_mm=args.min_diam_mm,
    )
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
