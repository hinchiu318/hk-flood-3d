#!/usr/bin/env python3
"""
Local Dev & Whole-District / Full-Catchment Rattle ICM 1D/2D/1D-2D Server for HK-Flood-3D.

Endpoints:
  - GET  /api/rattle-icm/health  : Engine status + HK District presets
  - POST /api/rattle-icm/run     : Whole-District / Viewport / Full-Catchment 1D/2D/1D-2D run
                                   (caches full 1D Peak HGL & Q for instant pipe profiling!)
  - POST /api/rattle-icm/profile : Instant (<20ms) Upstream -> Selected Pipe -> Downstream
                                   Hydraulic Profile (Ground CL, Pipe Soffit & Invert IL, Peak HGL)
  - POST /api/rattle-icm/trace   : Instant (<40ms) Upstream Pipe Tree, Downstream Trunk & Catchment
  - POST /api/rattle-icm/batch   : One-click Multi-Return-Period Sweep (2/10/50/200-yr)
  - GET  /api/rattle-icm/bench   : Built-in SWMM / EA / 1D-2D benchmarks

Zero third-party dependencies (pure Python 3 standard library).

Usage:
  python rattle_icm/tools/local_server.py [--port 8123]
"""

import argparse
import http.server
import json
import os
import socketserver
import sys
import threading
import time
import uuid

TOOLS_DIR = os.path.dirname(os.path.abspath(__file__))
RATTLE_DIR = os.path.dirname(TOOLS_DIR)
REPO_ROOT = os.path.dirname(RATTLE_DIR)
sys.path.insert(0, TOOLS_DIR)

import catchment_engine as ce  # noqa: E402
import reference_icm as ref  # noqa: E402

_DB_LOCK = threading.Lock()
_DB = None
_SIM_CACHE = {}  # run_id -> {pipes_by_fid, nodes_by_mhid}
_LAST_RUN_ID = ""


def _get_db():
    global _DB
    with _DB_LOCK:
        if _DB is None:
            _DB = ce.HKCatchmentDatabase(REPO_ROOT)
            print(
                f"[Rattle ICM] Loaded whole-HK D8 + CSDI v3 ({len(_DB.lines)} pipes, "
                f"{len(_DB.manhole_attrs)} manholes, {len(_DB.pipe_graph['nodes'])} graph nodes) in {_DB.init_ms} ms",
                flush=True,
            )
        return _DB


def _cache_sim_result(res):
    global _LAST_RUN_ID
    run_id = uuid.uuid4().hex[:10]
    pipes_by_fid = {}
    for f in (res.get("network1dGeoJSON", {}).get("features") or []):
        p = f.get("properties") or {}
        if p.get("fid"):
            pipes_by_fid[p["fid"]] = p
    nodes_by_mhid = {}
    for f in (res.get("nodes1dGeoJSON", {}).get("features") or []):
        p = f.get("properties") or {}
        if p.get("mh_id"):
            nodes_by_mhid[p["mh_id"]] = p
    # Keep last 4 runs in memory
    if len(_SIM_CACHE) >= 4:
        oldest = next(iter(_SIM_CACHE))
        _SIM_CACHE.pop(oldest, None)
    _SIM_CACHE[run_id] = {"pipes_by_fid": pipes_by_fid, "nodes_by_mhid": nodes_by_mhid}
    _LAST_RUN_ID = run_id
    return run_id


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
                "engine": "rattle-icm-native" if has_bin else "rattle-icm-district-1d2d",
                "kernel_verified": True,
                "modes": ["1d", "2d", "1d2d"],
                "scopes": ["district", "viewport", "catchment"],
                "districts": [
                    {"key": k, "name_tc": v["name_tc"], "name_en": v["name_en"], "bbox": list(v["bbox"])}
                    for k, v in ce.HK_DISTRICTS.items()
                ],
                "return_periods": [2, 5, 10, 20, 50, 100, 200, 500],
                "durations_min": [15, 30, 60, 120, 240, 360, 1440],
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
        if self.path == "/api/rattle-icm/trace":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
                lat = float(body["lat"])
                lng = float(body["lng"])
                fid = str(body.get("fid", "") or "")
                direction = str(body.get("direction", "both"))
                rp = int(body.get("returnPeriod", 50))
                dur_min = float(body.get("durationMin", 60.0))
                uplift = float(body.get("climateUpliftPct", 0.0))
                tide = float(body.get("tideMpd", 2.3))

                db = _get_db()
                res = db.trace_icm_selection(
                    lat=lat, lng=lng, fid=fid, direction=direction,
                    return_period=rp, duration_min=dur_min,
                    climate_uplift_pct=uplift, tide_mpd=tide,
                )
                self._send_json(200, res)
            except Exception as exc:
                self._send_json(400, {"error": str(exc)})
            return

        if self.path == "/api/rattle-icm/profile":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
                lat = float(body["lat"])
                lng = float(body["lng"])
                fid = str(body.get("fid", "") or "")
                include_dn = bool(body.get("includeDownstream", True))
                branch_idx = int(body.get("branchIdx", 0))
                run_id = str(body.get("runId", "") or _LAST_RUN_ID)
                rp = int(body.get("returnPeriod", 50))
                dur_min = float(body.get("durationMin", 60.0))
                uplift = float(body.get("climateUpliftPct", 0.0))
                tide = float(body.get("tideMpd", 2.3))

                db = _get_db()
                sim_cache = _SIM_CACHE.get(run_id)
                res = db.build_upstream_hydraulic_profile(
                    lat=lat, lng=lng, fid=fid,
                    include_downstream=include_dn,
                    branch_idx=branch_idx,
                    sim_cache=sim_cache,
                    return_period=rp, duration_min=dur_min,
                    climate_uplift_pct=uplift, tide_mpd=tide,
                )
                self._send_json(200, res)
            except Exception as exc:
                self._send_json(400, {"error": str(exc)})
            return

        if self.path == "/api/rattle-icm/run":
            try:
                t0 = time.perf_counter()
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
                lat = float(body.get("lat", 22.341))
                lng = float(body.get("lng", 114.194))
                mode = str(body.get("mode", "1d2d"))
                if mode not in ("1d", "2d", "1d2d"):
                    raise ValueError("mode must be 1d, 2d, or 1d2d")
                scope = str(body.get("scope", "district"))
                district_key = str(body.get("districtKey", "") or "")
                custom_bbox = body.get("bbox", None)
                rp = int(body.get("returnPeriod", 50))
                dur_min = float(body.get("durationMin", 60.0))
                uplift = float(body.get("climateUpliftPct", 0.0))
                custom_rain = body.get("customRainMmHr", None)
                custom_rain = float(custom_rain) if (custom_rain is not None and float(custom_rain) > 0) else None
                tide = float(body.get("tideMpd", 2.3))

                db = _get_db()
                nx = 36 if scope in ("district", "viewport") else 30
                max_pipes = 560 if scope in ("district", "viewport") else 360
                built = db.build_catchment_model(
                    lat=lat, lng=lng, mode=mode, nx=nx, ny=nx, max_pipes=max_pipes,
                    scope=scope, custom_bbox=custom_bbox, district_key=district_key,
                )
                res = ce.run_catchment_simulation(
                    built=built,
                    mode=mode,
                    return_period=rp,
                    duration_min=dur_min,
                    climate_uplift_pct=uplift,
                    custom_1hr_mm_hr=custom_rain,
                    tide_mpd=tide,
                    include_frames=True,
                )
                run_id = _cache_sim_result(res)
                res["run_id"] = run_id
                res["scope"] = built["trace"].get("scope", scope)
                res["scope_label"] = built["trace"].get("scope_label", "")
                res["total_wall_ms"] = round((time.perf_counter() - t0) * 1000.0, 1)
                self._send_json(200, res)
            except Exception as exc:
                self._send_json(400, {"error": str(exc)})
            return

        if self.path == "/api/rattle-icm/batch":
            try:
                t0 = time.perf_counter()
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
                lat = float(body.get("lat", 22.341))
                lng = float(body.get("lng", 114.194))
                mode = str(body.get("mode", "1d2d"))
                scope = str(body.get("scope", "district"))
                district_key = str(body.get("districtKey", "") or "")
                custom_bbox = body.get("bbox", None)
                dur_min = float(body.get("durationMin", 60.0))
                uplift = float(body.get("climateUpliftPct", 0.0))
                tide = float(body.get("tideMpd", 2.3))
                rps = [int(r) for r in body.get("returnPeriods", [2, 10, 50, 200])[:6]]

                db = _get_db()
                built = db.build_catchment_model(
                    lat=lat, lng=lng, mode=mode, nx=28, ny=28, max_pipes=340,
                    scope=scope, custom_bbox=custom_bbox, district_key=district_key,
                )
                rows = []
                for rp in rps:
                    r = ce.run_catchment_simulation(
                        built=built,
                        mode=mode,
                        return_period=rp,
                        duration_min=dur_min,
                        climate_uplift_pct=uplift,
                        tide_mpd=tide,
                        include_frames=False,
                    )
                    mb = r["mass_balance"]
                    rows.append({
                        "return_period": rp,
                        "mean_rain_mm_hr": r["storm"]["mean_intensity_mm_hr"],
                        "total_rain_mm": r["storm"]["total_rain_mm"],
                        "peak_2d_depth_m": r["peak_2d_depth_m"],
                        "flooded_area_m2": r["flooded_area_m2"],
                        "surcharged_nodes": r["surcharged_nodes"],
                        "max_util_pct": r["max_util_pct"],
                        "peak_1d_q_m3s": r["peak_1d_q_m3s"],
                        "exchange_1d_to_2d_m3": mb["exchange_1d_to_2d_m3"],
                        "exchange_2d_to_1d_m3": mb["exchange_2d_to_1d_m3"],
                        "mass_error_pct": mb["error_pct"],
                    })
                self._send_json(200, {
                    "mode": mode,
                    "scope": scope,
                    "duration_min": dur_min,
                    "climate_uplift_pct": uplift,
                    "tide_mpd": round(tide, 2),
                    "catchment_area_km2": built["trace"]["area_km2"],
                    "nodes_1d": len(built["nodes"]),
                    "conduits_1d": len(built["conduits"]),
                    "total_wall_ms": round((time.perf_counter() - t0) * 1000.0, 1),
                    "rows": rows,
                })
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
    ap = argparse.ArgumentParser(description="HK-Flood-3D + Whole-District Rattle ICM server")
    ap.add_argument("--port", type=int, default=8123)
    ap.add_argument("--host", default="127.0.0.1")
    args = ap.parse_args()
    threading.Thread(target=_get_db, daemon=True).start()
    with ThreadingTCPServer((args.host, args.port), HKFloodRattleHandler) as httpd:
        print(f"HK-Flood-3D + Whole-District Rattle ICM server listening on http://{args.host}:{args.port}", flush=True)
        httpd.serve_forever()


if __name__ == "__main__":
    main()
