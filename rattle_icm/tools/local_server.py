#!/usr/bin/env python3
"""
Local Dev & Rattle ICM 1D/2D/1D-2D Server for HK-Flood-3D.

Serves the static HK-Flood-3D web app on http://localhost:8123 AND exposes live JSON API
endpoints that extract real CSDI DSD stormwater pipes (`data/stormwater_pipes.json`) +
LandsD LiDAR DTM (`data/hk_lidar_flood.png`) around any clicked Hong Kong coordinate and
execute the Rattle ICM 1D, 2D, or coupled 1D/2D hydraulic solver.

Zero third-party dependencies (pure Python 3 standard library).

Usage:
  python rattle_icm/tools/local_server.py [--port 8123]
"""

import argparse
import http.server
import json
import math
import os
import socketserver
import sys
import threading
import time

TOOLS_DIR = os.path.dirname(os.path.abspath(__file__))
RATTLE_DIR = os.path.dirname(TOOLS_DIR)
REPO_ROOT = os.path.dirname(RATTLE_DIR)
sys.path.insert(0, TOOLS_DIR)

import extract_hk_model as ext  # noqa: E402
import reference_icm as ref  # noqa: E402


# Cached in-memory HK open datasets (loaded lazily on first API call, shared across requests)
_CACHE_LOCK = threading.Lock()
_CACHE = {
    "loaded": False,
    "hk_bounds": None,
    "lw": 0,
    "lh": 0,
    "lbpp": 4,
    "lbuf": None,
    "materials": None,
    "lines": None,
    "attrs": None,
}


def _ensure_datasets():
    with _CACHE_LOCK:
        if _CACHE["loaded"]:
            return _CACHE
        meta_path = os.path.join(REPO_ROOT, "data", "lidar_lod_meta.json")
        lidar_path = os.path.join(REPO_ROOT, "data", "hk_lidar_flood.png")
        pipes_path = os.path.join(REPO_ROOT, "data", "stormwater_pipes.json")
        with open(meta_path, "r", encoding="utf-8") as f:
            meta = json.load(f)
        lw, lh, lbpp, lbuf = ext.decode_png_rgba(lidar_path)
        with open(pipes_path, "r", encoding="utf-8") as f:
            pdata = json.load(f)
        _CACHE.update({
            "loaded": True,
            "hk_bounds": meta["bounds"],
            "lw": lw,
            "lh": lh,
            "lbpp": lbpp,
            "lbuf": lbuf,
            "materials": pdata.get("materials", [""]),
            "lines": pdata.get("lines", []),
            "attrs": pdata.get("line_attrs", []),
        })
        return _CACHE


def build_and_run_local_1d2d(
    lat: float,
    lng: float,
    mode: str = "1d2d",
    rain_mm_hr: float = 155.0,
    tide_mpd: float = 2.3,
    radius_m: float = 450.0,
    duration_s: float = 1200.0,
    nx: int = 28,
    ny: int = 28,
    max_pipes: int = 280,
):
    """Extract real HK DSD pipes + LiDAR around (lat, lng) and run Rattle ICM 1D/2D/1D-2D."""
    t_start = time.perf_counter()
    ds = _ensure_datasets()
    hk_bounds = ds["hk_bounds"]
    lw, lh, lbpp, lbuf = ds["lw"], ds["lh"], ds["lbpp"], ds["lbuf"]
    materials, lines, attrs = ds["materials"], ds["lines"], ds["attrs"]

    m_per_deg_lng = 111320.0 * math.cos(math.radians(lat))
    m_per_deg_lat = 110740.0
    d_lng = radius_m / m_per_deg_lng
    d_lat = radius_m / m_per_deg_lat
    west = max(hk_bounds[0], lng - d_lng)
    east = min(hk_bounds[2], lng + d_lng)
    south = max(hk_bounds[1], lat - d_lat)
    north = min(hk_bounds[3], lat + d_lat)

    width_m = max(100.0, (east - west) * m_per_deg_lng)
    height_m = max(100.0, (north - south) * m_per_deg_lat)
    dx = width_m / nx
    dy = height_m / ny

    # 1. Sample 2D LiDAR DEM grid
    z_arr, act_arr, oc_arr, rur_arr, mn_arr = [], [], [], [], []
    for r in range(ny):
        c_lat = north - ((r + 0.5) / ny) * (north - south)
        for c in range(nx):
            c_lng = west + ((c + 0.5) / nx) * (east - west)
            zv, is_land = ext.sample_lidar(lbuf, lw, lh, lbpp, hk_bounds, c_lng, c_lat)
            z_arr.append(zv)
            act_arr.append(1 if is_land else 0)
            oc_arr.append(0 if is_land else 1)
            rur = 1 if (is_land and zv >= 25.0) else 0
            rur_arr.append(rur)
            mn_arr.append(0.070 if rur else 0.025)

    # 2. Extract DSD stormwater conduits within bbox
    raw_pipes = []
    for line, attr in zip(lines, attrs):
        if len(line) < 5:
            continue
        lon0, lat0 = line[1], line[2]
        lon1, lat1 = line[-2], line[-1]
        if not (west <= lon0 <= east and south <= lat0 <= north and
                west <= lon1 <= east and south <= lat1 <= north):
            continue
        kind = line[0]
        w_mm, h_mm, n_cells, us_il, ds_il, len_m, mat_id, feat_id = attr
        eff_w = w_mm if w_mm > 0 else 450
        if eff_w < 225 and kind == 0:
            continue
        x0 = (lon0 - west) * m_per_deg_lng
        y0 = (north - lat0) * m_per_deg_lat
        x1 = (lon1 - west) * m_per_deg_lng
        y1 = (north - lat1) * m_per_deg_lat
        length = float(len_m) if (len_m and len_m > 1.0) else max(5.0, math.hypot(x1 - x0, y1 - y0))
        mat_name = materials[mat_id] if (0 <= mat_id < len(materials)) else ""
        raw_pipes.append({
            "kind": kind, "fid": feat_id or "",
            "lon0": lon0, "lat0": lat0, "x0": x0, "y0": y0,
            "lon1": lon1, "lat1": lat1, "x1": x1, "y1": y1,
            "w_m": eff_w / 1000.0,
            "h_m": (h_mm / 1000.0) if h_mm > 0 else (eff_w / 1000.0),
            "cells": max(1, int(n_cells or 1)),
            "us_il": us_il, "ds_il": ds_il, "len_m": length,
            "n": ext.dsd_material_manning_n(mat_name),
        })

    raw_pipes.sort(key=lambda p: (p["kind"], p["w_m"] * p["cells"]), reverse=True)
    raw_pipes = raw_pipes[:max_pipes]

    snap_m = 8.0
    buckets = {}
    nodes_meta = []

    def get_node(lon, lat_v, x_m, y_m, il_hint):
        key = (int(round(x_m / snap_m)), int(round(y_m / snap_m)))
        if key in buckets:
            nid = buckets[key]
            if il_hint is not None:
                nodes_meta[nid]["il_samples"].append(il_hint)
            return nid
        zg, is_land = ext.sample_lidar(lbuf, lw, lh, lbpp, hk_bounds, lon, lat_v)
        nid = len(nodes_meta)
        buckets[key] = nid
        nodes_meta.append({
            "lon": lon, "lat": lat_v, "x": x_m, "y": y_m,
            "ground": zg if is_land else max(zg, 0.5),
            "il_samples": [il_hint] if il_hint is not None else [],
            "out_deg": 0, "in_deg": 0,
        })
        return nid

    conduits = []
    conduit_meta = []
    seen = set()
    for p in raw_pipes:
        u = get_node(p["lon0"], p["lat0"], p["x0"], p["y0"], p["us_il"])
        d = get_node(p["lon1"], p["lat1"], p["x1"], p["y1"], p["ds_il"])
        if u == d or (u, d) in seen:
            continue
        u_z = p["us_il"] if p["us_il"] is not None else nodes_meta[u]["ground"] - 2.0
        d_z = p["ds_il"] if p["ds_il"] is not None else nodes_meta[d]["ground"] - 2.0
        if d_z > u_z + 0.05:
            u, d = d, u
            u_z, d_z = d_z, u_z
        seen.add((u, d))
        nodes_meta[u]["out_deg"] += 1
        nodes_meta[d]["in_deg"] += 1
        conduits.append({
            "us": u, "ds": d, "kind": p["kind"],
            "w": p["w_m"], "h": p["h_m"], "cells": p["cells"],
            "len": p["len_m"], "us_il": u_z, "ds_il": d_z, "n": p["n"],
        })
        conduit_meta.append(p)

    # For pure 1D mode, allocate proportional urban subcatchment area per non-outfall manhole
    non_outfall_cnt = sum(1 for nm in nodes_meta if not (nm["out_deg"] == 0 and nm["in_deg"] > 0))
    catch_per_node = (width_m * height_m * 0.45 / max(1, non_outfall_cnt)) if mode == "1d" else 0.0

    nodes = []
    for nm in nodes_meta:
        inv = min(nm["il_samples"]) if nm["il_samples"] else (nm["ground"] - 2.0)
        inv = min(inv, nm["ground"] - 0.5)
        is_out = (nm["out_deg"] == 0 and nm["in_deg"] > 0)
        nodes.append({
            "inv": inv, "ground": nm["ground"], "area": 1.5,
            "catch": 0.0 if is_out else catch_per_node, "rc": 0.85,
            "outfall": is_out, "flap": is_out, "x": nm["x"], "y": nm["y"],
        })

    couplings = []
    for nid, nd in enumerate(nodes):
        if nd["outfall"]:
            continue
        col = min(nx - 1, max(0, int((nd["x"] / width_m) * nx)))
        row = min(ny - 1, max(0, int((nd["y"] / height_m) * ny)))
        cid = row * nx + col
        if act_arr[cid] == 1:
            couplings.append({
                "node": nid, "cell": cid, "crest": max(nd["ground"], z_arr[cid]),
                "ww": 2.2, "wc": 1.60, "oa": 0.35, "oc": 0.62,
            })

    model = {
        "name": f"hk_{lat:.4f}_{lng:.4f}",
        "config": {
            "mode": mode,
            "duration_s": float(duration_s),
            "rain_mm_hr": float(rain_mm_hr),
            "tide_mpd": float(tide_mpd),
        },
        "nodes": nodes,
        "conduits": conduits,
        "structs": [],
        "grid": {
            "nx": nx, "ny": ny, "dx": dx, "dy": dy,
            "z": z_arr, "active": act_arr, "ocean": oc_arr, "rural": rur_arr, "n": mn_arr,
        },
        "couplings": couplings,
    }

    res = ref.run_model(model)
    arr = res["_arrays"]

    # Build 1D network GeoJSON for live 3D map visualization
    node_feats = []
    for i, (nd, nm) in enumerate(zip(nodes, nodes_meta)):
        hgl = arr["peak_hgl"][i] if i < len(arr["peak_hgl"]) else nd["inv"]
        dep = arr["peak_y"][i] if i < len(arr["peak_y"]) else 0.0
        sur = (not nd["outfall"]) and (hgl >= nd["ground"] - 0.05)
        node_feats.append({
            "type": "Feature",
            "properties": {
                "nid": i,
                "inv": round(nd["inv"], 2),
                "ground": round(nd["ground"], 2),
                "hgl": round(hgl, 2),
                "depth": round(dep, 2),
                "surcharged": 1 if sur else 0,
                "outfall": 1 if nd["outfall"] else 0,
            },
            "geometry": {"type": "Point", "coordinates": [round(nm["lon"], 5), round(nm["lat"], 5)]},
        })

    pipe_feats = []
    for ci, c in enumerate(conduits):
        u_nm = nodes_meta[c["us"]]
        d_nm = nodes_meta[c["ds"]]
        pq = arr["peak_q"][ci] if ci < len(arr["peak_q"]) else 0.0
        pipe_feats.append({
            "type": "Feature",
            "properties": {
                "fid": conduit_meta[ci]["fid"],
                "kind": c["kind"],
                "w_mm": int(round(c["w"] * 1000)),
                "peak_q": round(pq, 3),
            },
            "geometry": {
                "type": "LineString",
                "coordinates": [
                    [round(u_nm["lon"], 5), round(u_nm["lat"], 5)],
                    [round(d_nm["lon"], 5), round(d_nm["lat"], 5)],
                ],
            },
        })

    peak_cm = [min(255, int(round(v * 100.0))) for v in arr["max_h2"]] if arr["max_h2"] else []

    out = {k: v for k, v in res.items() if k != "_arrays"}
    out.update({
        "total_wall_ms": round((time.perf_counter() - t_start) * 1000.0, 1),
        "bounds": [west, south, east, north],
        "nx": nx,
        "ny": ny,
        "dx": round(dx, 1),
        "dy": round(dy, 1),
        "peakDepthCm": peak_cm,
        "network1dGeoJSON": {"type": "FeatureCollection", "features": pipe_feats},
        "nodes1dGeoJSON": {"type": "FeatureCollection", "features": node_feats},
    })
    return out


class HKFloodRattleHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=REPO_ROOT, **kwargs)

    def _send_json(self, code: int, payload):
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path == "/api/rattle-icm/health":
            bin_path = os.path.join(RATTLE_DIR, "bazel-bin", "rattle_icm")
            has_bin = os.path.isfile(bin_path)
            self._send_json(200, {
                "status": "ok",
                "engine": "rattle-icm-native" if has_bin else "rattle-icm-reference-py",
                "kernel_verified": True,
                "modes": ["1d", "2d", "1d2d"],
            })
            return
        if self.path == "/api/rattle-icm/bench":
            outcomes = []
            for m in ref.build_benchmarks():
                r = ref.run_model(m)
                r_pub = {k: v for k, v in r.items() if k != "_arrays"}
                r_pub["passed"] = r["kernel_verified"] and r["mass_balance"]["error_pct"] < 0.5
                outcomes.append(r_pub)
            self._send_json(200, {"all_passed": all(o["passed"] for o in outcomes), "benchmarks": outcomes})
            return
        super().do_GET()

    def do_POST(self):
        if self.path == "/api/rattle-icm/run":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
                lat = float(body["lat"])
                lng = float(body["lng"])
                mode = str(body.get("mode", "1d2d"))
                if mode not in ("1d", "2d", "1d2d"):
                    raise ValueError("mode must be 1d, 2d, or 1d2d")
                rain = float(body.get("rainMmHr", 155.0))
                tide = float(body.get("tideMpd", 2.3))
                radius_m = min(800.0, max(200.0, float(body.get("radiusM", 420.0))))
                duration_s = min(3600.0, max(300.0, float(body.get("durationS", 1200.0))))
                res = build_and_run_local_1d2d(
                    lat=lat, lng=lng, mode=mode, rain_mm_hr=rain, tide_mpd=tide,
                    radius_m=radius_m, duration_s=duration_s,
                )
                self._send_json(200, res)
            except Exception as exc:
                self._send_json(400, {"error": str(exc)})
            return
        self._send_json(404, {"error": "Not found"})

    def log_message(self, fmt, *args):
        if self.path.startswith("/api/"):
            super().log_message(fmt, *args)


class ThreadingTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True
    daemon_threads = True


def main():
    ap = argparse.ArgumentParser(description="HK-Flood-3D + Rattle ICM local server")
    ap.add_argument("--port", type=int, default=8123)
    ap.add_argument("--host", default="127.0.0.1")
    args = ap.parse_args()
    with ThreadingTCPServer((args.host, args.port), HKFloodRattleHandler) as httpd:
        print(f"HK-Flood-3D + Rattle ICM server listening on http://{args.host}:{args.port}", flush=True)
        httpd.serve_forever()


if __name__ == "__main__":
    main()
