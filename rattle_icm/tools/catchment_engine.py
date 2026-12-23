#!/usr/bin/env python3
"""
Full-Catchment Rattle ICM Engineering Backend (DSD SDM IDF + Whole-HK D8 Watershed Tracer
+ Official v3 DSD Manhole/Pipe 1D/2D Coupled Solver + Long Section + Hydrographs + Batch Sweeps).

Zero third-party dependencies (pure Python 3 standard library).
"""

import json
import math
import os
import time
from collections import deque

import extract_hk_model as ext
import reference_icm as ref

G = 9.81
PI = math.pi

# Official HK DSD Stormwater Drainage Manual (5th Ed.) Table 2a — HKO HQ IDF Constants
# Intensity i (mm/hr) = a / (D_min + b)^c
SDM_IDF_TABLE_2A = {
    2:    (460.0, 12.16, 0.453),
    5:    (536.0, 10.67, 0.440),
    10:   (596.0, 10.22, 0.436),
    20:   (656.0, 9.97,  0.434),
    50:   (738.0, 9.82,  0.433),
    100:  (804.0, 9.80,  0.433),
    200:  (873.0, 9.83,  0.434),
    500:  (969.0, 9.95,  0.436),
}

# Major Hong Kong Drainage Districts for Whole-District 2D Flood Map + 1D Network Runs
# (west, south, east, north) in WGS84
HK_DISTRICTS = {
    "wong_tai_sin":  {"name_tc": "黃大仙 / 鑽石山", "name_en": "Wong Tai Sin / Diamond Hill", "bbox": (114.180, 22.332, 114.208, 22.352)},
    "chai_wan":      {"name_tc": "柴灣 / 小西灣",   "name_en": "Chai Wan / Siu Sai Wan",      "bbox": (114.228, 22.256, 114.254, 22.275)},
    "kowloon_city":  {"name_tc": "九龍城 / 啟德",   "name_en": "Kowloon City / Kai Tak",      "bbox": (114.182, 22.316, 114.208, 22.336)},
    "sham_shui_po":  {"name_tc": "深水埗 / 長沙灣", "name_en": "Sham Shui Po / Cheung Sha Wan","bbox": (114.146, 22.326, 114.172, 22.345)},
    "mong_kok":      {"name_tc": "旺角 / 油麻地",   "name_en": "Mong Kok / Yau Ma Tei",       "bbox": (114.158, 22.306, 114.182, 22.326)},
    "central":       {"name_tc": "中環 / 上環",     "name_en": "Central / Sheung Wan",        "bbox": (114.144, 22.274, 114.169, 22.290)},
    "wan_chai":      {"name_tc": "灣仔 / 跑馬地",   "name_en": "Wan Chai / Happy Valley",     "bbox": (114.168, 22.266, 114.194, 22.284)},
    "tsuen_wan":     {"name_tc": "荃灣 / 葵涌",     "name_en": "Tsuen Wan / Kwai Chung",      "bbox": (114.104, 22.362, 114.132, 22.382)},
    "sha_tin":       {"name_tc": "沙田 / 城門河",   "name_en": "Sha Tin / Shing Mun River",   "bbox": (114.182, 22.372, 114.212, 22.394)},
    "tai_po":        {"name_tc": "大埔 / 林村河",   "name_en": "Tai Po / Lam Tsuen River",    "bbox": (114.155, 22.440, 114.184, 22.462)},
    "yuen_long":     {"name_tc": "元朗市中心",      "name_en": "Yuen Long Town",              "bbox": (114.016, 22.435, 114.046, 22.456)},
    "tai_o":         {"name_tc": "大澳",            "name_en": "Tai O",                       "bbox": (113.854, 22.246, 113.876, 22.262)},
}

# Same impounded reservoirs & HK drainage tunnels as js/mini_icm_worker.js
RESERVOIR_BOXES = [
    (22.454, 22.502, 114.228, 114.274),
    (22.356, 22.392, 114.325, 114.376),
    (22.226, 22.250, 113.884, 113.904),
    (22.376, 22.405, 114.018, 114.055),
    (22.376, 22.398, 114.139, 114.160),
    (22.349, 22.368, 114.142, 114.156),
    (22.238, 22.256, 114.205, 114.225),
    (22.250, 22.264, 114.158, 114.170),
    (22.495, 22.513, 114.185, 114.202),
]

INTERCEPTOR_LINES = [
    [(22.273, 114.193), (22.266, 114.183), (22.273, 114.172), (22.276, 114.158), (22.281, 114.145), (22.279, 114.134), (22.269, 114.131)],
    [(22.345, 114.171), (22.345, 114.160), (22.343, 114.150), (22.342, 114.142)],
    [(22.382, 114.138), (22.383, 114.126), (22.381, 114.113), (22.378, 114.101), (22.373, 114.094)],
    [(22.268, 114.198), (22.265, 114.212), (22.257, 114.218)],
    [(22.393, 114.135), (22.392, 114.146)],
    [(22.394, 114.000), (22.387, 114.012)],
]

DY_LUT = (-1, 1, 0, 0, -1, -1, 1, 1)
DX_LUT = (0, 0, -1, 1, -1, 1, -1, 1)
DIST_LUT = (1.0, 1.0, 1.0, 1.0, 1.4142135, 1.4142135, 1.4142135, 1.4142135)


def sdm_idf_intensity_mm_hr(return_period: int, duration_min: float, climate_uplift_pct: float = 0.0,
                            custom_1hr_mm_hr: float = None) -> float:
    """Computes HK DSD SDM design mean intensity (mm/hr) for given Return Period & Duration."""
    d_min = max(5.0, float(duration_min))
    if custom_1hr_mm_hr is not None and custom_1hr_mm_hr > 0:
        # Scale standard 200-yr IDF curve shape to match user-specified 1-hr intensity
        a, b, c = SDM_IDF_TABLE_2A[200]
        i60 = a / ((60.0 + b) ** c)
        i_d = a / ((d_min + b) ** c)
        return custom_1hr_mm_hr * (i_d / i60)
    rp = int(return_period)
    if rp not in SDM_IDF_TABLE_2A:
        rp = min(SDM_IDF_TABLE_2A.keys(), key=lambda k: abs(k - rp))
    a, b, c = SDM_IDF_TABLE_2A[rp]
    base = a / ((d_min + b) ** c)
    return base * (1.0 + max(0.0, float(climate_uplift_pct)) / 100.0)


def build_chicago_hyetograph(return_period: int, duration_min: float, climate_uplift_pct: float = 0.0,
                             custom_1hr_mm_hr: float = None, peak_pos: float = 0.40, n_bins: int = 24):
    """
    Constructs a DSD SDM Chicago / Alternating-Block design hyetograph (mm/hr per bin)
    whose cumulative rainfall matches the IDF total depth across `duration_min`.
    """
    d_min = max(15.0, float(duration_min))
    dt_bin = d_min / n_bins
    # Compute cumulative depths at durations k * dt_bin
    cum_depths = [0.0]
    for k in range(1, n_bins + 1):
        dk = k * dt_bin
        ik = sdm_idf_intensity_mm_hr(return_period, dk, climate_uplift_pct, custom_1hr_mm_hr)
        cum_depths.append(ik * (dk / 60.0))
    # Incremental block depths (descending)
    blocks = [max(0.0, cum_depths[k] - cum_depths[k - 1]) for k in range(1, n_bins + 1)]
    blocks.sort(reverse=True)
    # Place alternately around peak_pos
    peak_idx = max(0, min(n_bins - 1, int(round(peak_pos * n_bins))))
    ordered = [0.0] * n_bins
    ordered[peak_idx] = blocks[0]
    left = peak_idx - 1
    right = peak_idx + 1
    for idx in range(1, n_bins):
        if (idx % 2 == 1 and left >= 0) or right >= n_bins:
            ordered[left] = blocks[idx]
            left -= 1
        else:
            ordered[right] = blocks[idx]
            right += 1
    # Convert block depths (mm) to intensity (mm/hr)
    intensities = [b / (dt_bin / 60.0) for b in ordered]
    total_mm = sum(ordered)
    mean_mm_hr = total_mm / (d_min / 60.0)
    peak_mm_hr = max(intensities) if intensities else 0.0
    return {
        "duration_min": d_min,
        "dt_bin_min": dt_bin,
        "intensities_mm_hr": intensities,
        "total_rain_mm": round(total_mm, 1),
        "mean_intensity_mm_hr": round(mean_mm_hr, 1),
        "peak_intensity_mm_hr": round(peak_mm_hr, 1),
    }


def eval_hyetograph_mm_hr(hyeto, t_min: float) -> float:
    if t_min < 0.0 or t_min >= hyeto["duration_min"]:
        return 0.0
    idx = int(t_min / hyeto["dt_bin_min"])
    arr = hyeto["intensities_mm_hr"]
    if 0 <= idx < len(arr):
        return arr[idx]
    return 0.0


class HKCatchmentDatabase:
    """In-memory whole-HK LiDAR D8 watershed graph + official v3 CSDI pipes & manholes."""

    def __init__(self, repo_root: str):
        self.repo_root = repo_root
        t0 = time.perf_counter()
        meta_path = os.path.join(repo_root, "data", "lidar_lod_meta.json")
        lidar_path = os.path.join(repo_root, "data", "hk_lidar_flood.png")
        pipes_path = os.path.join(repo_root, "data", "stormwater_pipes.json")

        with open(meta_path, "r", encoding="utf-8") as f:
            meta = json.load(f)
        self.hk_bounds = meta["bounds"]  # [west, south, east, north]
        self.lw, self.lh, self.lbpp, self.lbuf = ext.decode_png_rgba(lidar_path)

        with open(pipes_path, "r", encoding="utf-8") as f:
            pdata = json.load(f)
        self.materials = pdata.get("materials", [""])
        self.lines = pdata.get("lines", [])
        self.line_attrs = pdata.get("line_attrs", [])
        self.manholes = pdata.get("manholes", [])
        self.manhole_attrs = pdata.get("manhole_attrs", [])

        # Spatial hash of all CSDI lines and official v3 manholes for <15ms catchment extraction
        self.grid_step = 0.005  # ~500m buckets
        self.pipe_buckets = {}
        for idx, line in enumerate(self.lines):
            if len(line) < 5:
                continue
            bx = int(math.floor(line[1] / self.grid_step))
            by = int(math.floor(line[2] / self.grid_step))
            self.pipe_buckets.setdefault((bx, by), []).append(idx)

        self.mh_buckets = {}
        n_mh = len(self.manholes) // 2
        for i in range(n_mh):
            lon = self.manholes[i * 2]
            lat = self.manholes[i * 2 + 1]
            bx = int(math.floor(lon / self.grid_step))
            by = int(math.floor(lat / self.grid_step))
            self.mh_buckets.setdefault((bx, by), []).append(i)

        # Build whole-HK 70m D8 watershed graph (2x downsampled from 1800x1300 LOD1 -> 900x650)
        # Fast (<0.8s init), smooth, and traces full Hong Kong watersheds accurately!
        self._build_d8(stride_factor=2)
        # Build whole-HK directed 1D stormwater network graph for instant <25ms upstream/downstream tracing
        self._build_hk_pipe_graph()
        self.init_ms = round((time.perf_counter() - t0) * 1000.0, 1)

    def _build_hk_pipe_graph(self):
        """Builds a territory-wide directed 1D stormwater pipe adjacency graph (~125k conduits)."""
        snap_deg = 0.00009  # ~9.5 m snapping tolerance
        node_map = {}  # (ix, iy) -> g_nid
        g_nodes = []   # {lon, lat, mh_id, cl, il, z_g}
        g_out = []     # list of list of (pipe_idx, ds_gnid)
        g_in = []      # list of list of (pipe_idx, us_gnid)
        fid_to_idx = {}

        # Index official v3 manholes onto the same snap grid
        mh_snap = {}
        has_mh_attrs = len(self.manhole_attrs) == (len(self.manholes) // 2)
        n_mh = len(self.manholes) // 2
        for mi in range(n_mh):
            lon = self.manholes[mi * 2]
            lat = self.manholes[mi * 2 + 1]
            key = (int(round(lon / snap_deg)), int(round(lat / snap_deg)))
            if key not in mh_snap:
                if has_mh_attrs:
                    a = self.manhole_attrs[mi]
                    mh_snap[key] = (a[3] or f"SMH-{mi + 1:05d}", a[0], a[1], lon, lat)
                else:
                    mh_snap[key] = (f"SMH-{mi + 1:05d}", None, None, lon, lat)

        def get_gnid(lon, lat):
            key = (int(round(lon / snap_deg)), int(round(lat / snap_deg)))
            nid = node_map.get(key)
            if nid is not None:
                return nid
            nid = len(g_nodes)
            node_map[key] = nid
            om = mh_snap.get(key)
            zg, _ = ext.sample_lidar(self.lbuf, self.lw, self.lh, self.lbpp, self.hk_bounds, lon, lat)
            if om:
                g_nodes.append({"lon": om[3], "lat": om[4], "mh_id": om[0], "cl": om[1], "il": om[2], "z_g": zg})
            else:
                g_nodes.append({"lon": lon, "lat": lat, "mh_id": f"N-{nid + 1:05d}", "cl": None, "il": None, "z_g": zg})
            g_out.append([])
            g_in.append([])
            return nid

        pipe_ends = [None] * len(self.lines)
        for idx, line in enumerate(self.lines):
            if len(line) < 5:
                continue
            attr = self.line_attrs[idx]
            fid = attr[7] if len(attr) > 7 else ""
            if fid:
                fid_to_idx[fid] = idx
            lon0, lat0 = line[1], line[2]
            lon1, lat1 = line[-2], line[-1]
            u = get_gnid(lon0, lat0)
            d = get_gnid(lon1, lat1)
            if u == d:
                continue
            us_il, ds_il = attr[3], attr[4]
            # Orient downhill using official inverts when available, else LiDAR elevation
            zu = us_il if us_il is not None else g_nodes[u]["z_g"]
            zd = ds_il if ds_il is not None else g_nodes[d]["z_g"]
            if zd > zu + 0.05:
                u, d = d, u
            pipe_ends[idx] = (u, d)
            g_out[u].append((idx, d))
            g_in[d].append((idx, u))

        self.pipe_graph = {
            "nodes": g_nodes,
            "out": g_out,
            "in": g_in,
            "pipe_ends": pipe_ends,
            "fid_to_idx": fid_to_idx,
            "snap_deg": snap_deg,
            "node_map": node_map,
        }

    def trace_icm_selection(
        self,
        lat: float,
        lng: float,
        fid: str = "",
        direction: str = "both",
        return_period: int = 50,
        duration_min: float = 60.0,
        climate_uplift_pct: float = 0.0,
        tide_mpd: float = 2.3,
    ):
        """
        Instant (<50ms) InfoWorks ICM-style topological trace from any clicked pipe or manhole:
          - Traces Upstream Connected DSD Pipe Tree (all upstream branches)
          - Traces Downstream Trunk Path to Outfall
          - Traces Upstream LiDAR D8 Surface Catchment Polygon
          - Computes instant Catchment Runoff vs Selected Pipe Capacity bottleneck check,
            pre-simulation 1D Longitudinal Section, and Catchment Flood Risk Summary.
        """
        t0 = time.perf_counter()
        pg = self.pipe_graph
        g_nodes, g_out, g_in, pipe_ends = pg["nodes"], pg["out"], pg["in"], pg["pipe_ends"]

        # 1. Resolve clicked pipe or nearest graph node
        seed_pipe_idx = pg["fid_to_idx"].get(fid) if fid else None
        seed_u = seed_d = None
        if seed_pipe_idx is not None and pipe_ends[seed_pipe_idx] is not None:
            seed_u, seed_d = pipe_ends[seed_pipe_idx]
        else:
            # Find nearest pipe within ~35m in spatial buckets
            bx, by = int(math.floor(lng / self.grid_step)), int(math.floor(lat / self.grid_step))
            best_d2 = 1e18
            best_pi = None
            for dx_b in (-1, 0, 1):
                for dy_b in (-1, 0, 1):
                    for li in self.pipe_buckets.get((bx + dx_b, by + dy_b), ()):
                        if pipe_ends[li] is None:
                            continue
                        line = self.lines[li]
                        mx = 0.5 * (line[1] + line[-2])
                        my = 0.5 * (line[2] + line[-1])
                        d2 = (mx - lng) ** 2 + (my - lat) ** 2
                        if d2 < best_d2:
                            best_d2 = d2
                            best_pi = li
            if best_pi is not None and best_d2 < (0.0005 ** 2):
                seed_pipe_idx = best_pi
                seed_u, seed_d = pipe_ends[best_pi]

        # 2. Trace Upstream Pipe Tree (BFS along g_in)
        up_pipes = []
        up_nodes = set()
        if seed_u is not None and direction in ("upstream", "both", "catchment"):
            q = deque([seed_u])
            up_nodes.add(seed_u)
            seen_p = set()
            if seed_pipe_idx is not None:
                up_pipes.append(seed_pipe_idx)
                seen_p.add(seed_pipe_idx)
            while q and len(up_pipes) < 600:
                cur = q.popleft()
                for pi, u_nb in g_in[cur]:
                    if pi not in seen_p:
                        seen_p.add(pi)
                        up_pipes.append(pi)
                    if u_nb not in up_nodes:
                        up_nodes.add(u_nb)
                        q.append(u_nb)

        # 3. Trace Downstream Trunk Path to Outfall (greedy largest-pipe downhill walk along g_out)
        dn_pipes = []
        dn_nodes = []
        if seed_d is not None and direction in ("downstream", "both", "catchment"):
            if seed_u is not None:
                dn_nodes.append(seed_u)
            if seed_pipe_idx is not None:
                dn_pipes.append(seed_pipe_idx)
            dn_nodes.append(seed_d)
            seen_dn = {seed_u, seed_d}
            cur = seed_d
            for _ in range(120):
                cands = [(self.line_attrs[pi][0] or 300, pi, d_nb) for pi, d_nb in g_out[cur] if d_nb not in seen_dn]
                if not cands:
                    break
                cands.sort(reverse=True)
                _, best_pi, best_dn = cands[0]
                dn_pipes.append(best_pi)
                dn_nodes.append(best_dn)
                seen_dn.add(best_dn)
                cur = best_dn

        # 4. Trace Upstream Surface Catchment (D8 watershed)
        catch_lat = g_nodes[seed_u]["lat"] if seed_u is not None else lat
        catch_lng = g_nodes[seed_u]["lon"] if seed_u is not None else lng
        try:
            trace = self.trace_full_catchment(catch_lat, catch_lng)
        except Exception:
            trace = {
                "bounds": (lng - 0.004, lat - 0.004, lng + 0.004, lat + 0.004),
                "area_km2": 0.0, "area_ha": 0.0, "outfall": [lng, lat],
                "catchmentGeoJSON": {"type": "FeatureCollection", "features": []},
                "flowPathCoords": [],
            }

        # Analyze terrain inside traced catchment (urban/rural split, mean slope, low-lying area < tide)
        d8 = self.d8
        bw, bs, be, bn = trace["bounds"]
        west, south, east, north = self.hk_bounds
        w, h = d8["w"], d8["h"]
        x0 = max(0, int(((bw - west) / (east - west)) * (w - 1)))
        x1 = min(w - 1, int(math.ceil(((be - west) / (east - west)) * (w - 1))))
        y0 = max(0, int(((north - bn) / (north - south)) * (h - 1)))
        y1 = min(h - 1, int(math.ceil(((north - bs) / (north - south)) * (h - 1))))
        land_cnt = rural_cnt = low_tide_cnt = flat_pond_cnt = 0
        z_min_c, z_max_c = 999.0, -999.0
        for yy in range(y0, y1 + 1):
            ro = yy * w
            for xx in range(x0, x1 + 1):
                ii = ro + xx
                if not d8["valid"][ii]:
                    continue
                ev = d8["elev"][ii]
                land_cnt += 1
                if ev < z_min_c: z_min_c = ev
                if ev > z_max_c: z_max_c = ev
                if ev >= 25.0: rural_cnt += 1
                if ev <= tide_mpd + 0.5: low_tide_cnt += 1
                if ev < 12.0: flat_pond_cnt += 1
        urban_pct = round(((land_cnt - rural_cnt) / max(1, land_cnt)) * 100.0, 1)
        area_ha = max(0.2, trace["area_ha"])
        mean_slope = max(0.005, (max(0.0, z_max_c - z_min_c)) / max(150.0, math.sqrt(area_ha * 1e4)))
        tc_min = max(5.0, min(90.0, (0.14465 * max(80.0, math.sqrt(area_ha * 1e4))) /
                               ((mean_slope * 100.0) ** 0.2 * (area_ha * 1e4) ** 0.1)))

        # DSD SDM Design Runoff (Rational Method screening: Q = C * i * A / 360)
        eff_dur = max(tc_min, float(duration_min))
        i_design = sdm_idf_intensity_mm_hr(return_period, eff_dur, climate_uplift_pct)
        runoff_c = 0.85 * (urban_pct / 100.0) + 0.45 * (1.0 - urban_pct / 100.0)
        q_catchment_m3s = (runoff_c * i_design * area_ha) / 360.0

        # Compute selected pipe Manning full-bore capacity & upstream network metrics
        def pipe_q_full(li):
            attr = self.line_attrs[li]
            kind = self.lines[li][0]
            w_m = max(0.15, (attr[0] or 450) / 1000.0)
            h_m = (attr[1] / 1000.0) if (attr[1] and attr[1] > 0) else w_m
            cells = max(1, int(attr[2] or 1))
            us_il, ds_il, len_m = attr[3], attr[4], max(1.0, float(attr[5] or 20.0))
            slope = ((us_il - ds_il) / len_m) if (us_il is not None and ds_il is not None and us_il > ds_il) else 0.005
            slope = max(0.0005, min(0.25, slope))
            mat_name = self.materials[attr[6]] if (0 <= attr[6] < len(self.materials)) else ""
            n_m = ext.dsd_material_manning_n(mat_name)
            c_d = {"kind": kind, "w": w_m, "h": h_m, "cells": cells}
            af, rh, _, _ = ref.conduit_section(c_d, h_m if kind == 2 else w_m)
            return (af / n_m) * (max(0.01, rh) ** (2.0 / 3.0)) * math.sqrt(slope)

        sel_pipe_q = pipe_q_full(seed_pipe_idx) if seed_pipe_idx is not None else 0.0
        sel_pipe_fid = self.line_attrs[seed_pipe_idx][7] if seed_pipe_idx is not None else ""
        sel_pipe_w = self.line_attrs[seed_pipe_idx][0] if seed_pipe_idx is not None else 0

        def make_pipe_fc(idx_list, role):
            feats = []
            for li in idx_list:
                line = self.lines[li]
                attr = self.line_attrs[li]
                coords = [[line[k], line[k + 1]] for k in range(1, len(line) - 1, 2)]
                feats.append({
                    "type": "Feature",
                    "properties": {
                        "role": role,
                        "fid": attr[7],
                        "kind": line[0],
                        "w_mm": attr[0],
                        "h_mm": attr[1],
                        "us_il": attr[3],
                        "ds_il": attr[4],
                        "len_m": attr[5],
                        "q_full": round(pipe_q_full(li), 2),
                    },
                    "geometry": {"type": "LineString", "coordinates": coords},
                })
            return {"type": "FeatureCollection", "features": feats}

        # Build pre-simulation 1D Longitudinal Section along downstream trunk (or upstream->seed->downstream)
        trunk_nids = list(dn_nodes)
        trunk_pidxs = list(dn_pipes)
        long_sec = []
        ch = 0.0
        for idx_n, gnid in enumerate(trunk_nids[:25]):
            gn = g_nodes[gnid]
            pi = trunk_pidxs[idx_n] if idx_n < len(trunk_pidxs) else (trunk_pidxs[-1] if trunk_pidxs else None)
            attr = self.line_attrs[pi] if pi is not None else None
            ground = gn["cl"] if gn["cl"] is not None else gn["z_g"]
            inv = gn["il"]
            if inv is None and attr is not None:
                inv = attr[3] if idx_n < len(trunk_pidxs) else attr[4]
            if inv is None:
                inv = ground - 2.0
            ph = ((attr[1] or attr[0] or 600) / 1000.0) if attr else 0.6
            long_sec.append({
                "chainage_m": round(ch, 1),
                "mh_id": gn["mh_id"],
                "ground_mpd": round(ground, 2),
                "invert_mpd": round(inv, 2),
                "soffit_mpd": round(min(ground, inv + ph), 2),
                "peak_hgl_mpd": round(inv, 2),  # pre-sim baseline; replaced by Peak HGL after Rattle ICM run
                "surcharged": False,
                "pipe_fid": attr[7] if attr else "",
                "pipe_w_mm": attr[0] if attr else 0,
            })
            if idx_n < len(trunk_pidxs):
                ch += max(5.0, float(self.line_attrs[trunk_pidxs[idx_n]][5] or 25.0))

        all_node_ids = set(up_nodes) | set(dn_nodes)
        node_feats = []
        min_inv_net = 999.0
        for gnid in list(all_node_ids)[:500]:
            gn = g_nodes[gnid]
            if gn["il"] is not None and gn["il"] < min_inv_net:
                min_inv_net = gn["il"]
            node_feats.append({
                "type": "Feature",
                "properties": {
                    "mh_id": gn["mh_id"],
                    "cl": gn["cl"],
                    "il": gn["il"],
                    "ground": round(gn["cl"] if gn["cl"] is not None else gn["z_g"], 2),
                    "role": "downstream" if gnid in dn_nodes else "upstream",
                },
                "geometry": {"type": "Point", "coordinates": [gn["lon"], gn["lat"]]},
            })

        total_up_len_m = sum(max(1.0, float(self.line_attrs[li][5] or 20.0)) for li in up_pipes)
        total_dn_len_m = sum(max(1.0, float(self.line_attrs[li][5] or 20.0)) for li in dn_pipes)
        cap_ratio_pct = round((q_catchment_m3s / sel_pipe_q) * 100.0, 1) if sel_pipe_q > 0.01 else None

        return {
            "trace_ms": round((time.perf_counter() - t0) * 1000.0, 1),
            "direction": direction,
            "seed": {
                "lat": round(catch_lat, 5),
                "lng": round(catch_lng, 5),
                "fid": sel_pipe_fid,
                "w_mm": sel_pipe_w,
                "q_full_m3s": round(sel_pipe_q, 2),
            },
            "network": {
                "upstream_pipes_count": len(up_pipes),
                "upstream_length_m": round(total_up_len_m, 1),
                "downstream_pipes_count": len(dn_pipes),
                "downstream_length_m": round(total_dn_len_m, 1),
                "traced_manholes_count": len(all_node_ids),
                "min_invert_mpd": round(min_inv_net, 2) if min_inv_net < 900 else None,
            },
            "catchment": {
                "area_km2": trace["area_km2"],
                "area_ha": trace["area_ha"],
                "urban_pct": urban_pct,
                "mean_slope_pct": round(mean_slope * 100.0, 2),
                "tc_min": round(tc_min, 1),
                "elev_min_mpd": round(z_min_c, 1) if z_min_c < 900 else 0.0,
                "elev_max_mpd": round(z_max_c, 1) if z_max_c > -900 else 0.0,
                "low_tide_area_ha": round(low_tide_cnt * d8["cell_area"] / 1e4, 2),
                "flat_urban_area_ha": round(flat_pond_cnt * d8["cell_area"] / 1e4, 2),
                "design_rain_mm_hr": round(i_design, 1),
                "design_runoff_m3s": round(q_catchment_m3s, 2),
                "capacity_demand_pct": cap_ratio_pct,
                "outfall": trace["outfall"],
                "catchmentGeoJSON": trace["catchmentGeoJSON"],
            },
            "upstreamPipesGeoJSON": make_pipe_fc(up_pipes, "upstream"),
            "downstreamPipesGeoJSON": make_pipe_fc(dn_pipes, "downstream"),
            "tracedNodesGeoJSON": {"type": "FeatureCollection", "features": node_feats},
            "longSectionStatic": long_sec,
        }

    def build_upstream_hydraulic_profile(
        self,
        lat: float,
        lng: float,
        fid: str = "",
        include_downstream: bool = True,
        branch_idx: int = 0,
        sim_cache: dict = None,
        return_period: int = 50,
        duration_min: float = 60.0,
        climate_uplift_pct: float = 0.0,
        tide_mpd: float = 2.3,
    ):
        """
        InfoWorks ICM-style Upstream -> Selected Pipe -> Downstream Hydraulic Profile Builder.

        Walks the longest connected upstream branch(es) from headwater manholes down through
        the selected pipe (and optionally downstream to the outfall). Uses actual simulated
        Peak HGL & Peak Q from `sim_cache` (when a District/Catchment Rattle ICM run is active),
        or computes an instant Manning + backwater HGL screening profile when unsimulated.
        """
        t0 = time.perf_counter()
        pg = self.pipe_graph
        g_nodes, g_out, g_in, pipe_ends = pg["nodes"], pg["out"], pg["in"], pg["pipe_ends"]

        # 1. Resolve clicked pipe
        seed_pi = pg["fid_to_idx"].get(fid) if fid else None
        if seed_pi is None or pipe_ends[seed_pi] is None:
            bx, by = int(math.floor(lng / self.grid_step)), int(math.floor(lat / self.grid_step))
            best_d2, best_pi = 1e18, None
            for dxb in (-1, 0, 1):
                for dyb in (-1, 0, 1):
                    for li in self.pipe_buckets.get((bx + dxb, by + dyb), ()):
                        if pipe_ends[li] is None:
                            continue
                        line = self.lines[li]
                        mx, my = 0.5 * (line[1] + line[-2]), 0.5 * (line[2] + line[-1])
                        d2 = (mx - lng) ** 2 + (my - lat) ** 2
                        if d2 < best_d2:
                            best_d2, best_pi = d2, li
            if best_pi is not None and best_d2 < (0.0008 ** 2):
                seed_pi = best_pi
        if seed_pi is None or pipe_ends[seed_pi] is None:
            raise ValueError("No CSDI stormwater conduit found near clicked location.")

        seed_u, seed_d = pipe_ends[seed_pi]
        sel_fid = self.line_attrs[seed_pi][7] or f"PIPE-{seed_pi}"

        # 2. Discover ALL upstream connected pipes & compute longest upstream paths via DFS/BFS
        up_tree_pipes = [seed_pi]
        up_seen_p = {seed_pi}
        # Map node -> (dist_pipes, total_len_m, parent_pipe, child_node) for finding deepest headwaters
        dist_len = {seed_u: 0.0}
        down_link = {}  # u_node -> (pipe_idx, d_node) heading toward seed_u
        q = deque([seed_u])
        while q and len(up_tree_pipes) < 600:
            cur = q.popleft()
            cur_d = dist_len[cur]
            for pi, u_nb in g_in[cur]:
                if pi not in up_seen_p:
                    up_seen_p.add(pi)
                    up_tree_pipes.append(pi)
                plen = max(5.0, float(self.line_attrs[pi][5] or 25.0))
                nd = cur_d + plen
                if u_nb not in dist_len:
                    dist_len[u_nb] = nd
                    down_link[u_nb] = (pi, cur)
                    q.append(u_nb)

        # Identify distinct upstream headwater leaves (nodes with no further upstream in dist_len)
        has_child_up = set()
        for u_n, (_, d_n) in down_link.items():
            has_child_up.add(d_n)
        leaves = [n for n in dist_len if n not in has_child_up and n != seed_u]
        leaves.sort(key=lambda n: dist_len[n], reverse=True)

        # Build up to 3 top upstream branches (each as headwater -> ... -> seed_u)
        branches = []
        for lf in leaves[:3]:
            b_nodes = [lf]
            b_pipes = []
            cur = lf
            guard = 0
            while cur != seed_u and cur in down_link and guard < 60:
                pi, nxt = down_link[cur]
                b_pipes.append(pi)
                b_nodes.append(nxt)
                cur = nxt
                guard += 1
            if cur == seed_u:
                branches.append({
                    "head_mh": g_nodes[lf]["mh_id"],
                    "pipes_count": len(b_pipes),
                    "length_m": round(dist_len[lf], 1),
                    "nodes": b_nodes,
                    "pipes": b_pipes,
                })
        if not branches:
            branches.append({
                "head_mh": g_nodes[seed_u]["mh_id"],
                "pipes_count": 0,
                "length_m": 0.0,
                "nodes": [seed_u],
                "pipes": [],
            })

        b_sel = branches[min(max(0, int(branch_idx)), len(branches) - 1)]
        prof_nodes = list(b_sel["nodes"])
        prof_pipes = list(b_sel["pipes"])
        # Append the selected pipe itself (seed_u -> seed_d)
        selected_pipe_pos = len(prof_pipes)
        prof_pipes.append(seed_pi)
        prof_nodes.append(seed_d)

        # Optionally continue downstream from seed_d to outfall (up to 12 pipes)
        dn_pipes_only = []
        if include_downstream:
            seen_dn = set(prof_nodes)
            cur = seed_d
            for _ in range(12):
                cands = [(self.line_attrs[pi][0] or 300, pi, d_nb) for pi, d_nb in g_out[cur] if d_nb not in seen_dn]
                if not cands:
                    break
                cands.sort(reverse=True)
                _, best_pi, best_dn = cands[0]
                prof_pipes.append(best_pi)
                prof_nodes.append(best_dn)
                dn_pipes_only.append(best_pi)
                seen_dn.add(best_dn)
                cur = best_dn

        # 3. Extract simulated HGL/Q from sim_cache if available, else compute screening HGL
        sim_pipes = (sim_cache or {}).get("pipes_by_fid", {})
        sim_nodes_mh = (sim_cache or {}).get("nodes_by_mhid", {})
        is_simulated = bool(sim_pipes and (sel_fid in sim_pipes or any(self.line_attrs[pi][7] in sim_pipes for pi in prof_pipes)))

        i_rain = sdm_idf_intensity_mm_hr(return_period, duration_min, climate_uplift_pct)

        def pipe_props_and_qfull(li):
            attr = self.line_attrs[li]
            kind = self.lines[li][0]
            w_mm = int(attr[0] or 450)
            h_mm = int(attr[1] or w_mm)
            w_m = max(0.15, w_mm / 1000.0)
            h_m = max(0.15, h_mm / 1000.0)
            cells = max(1, int(attr[2] or 1))
            us_il, ds_il = attr[3], attr[4]
            len_m = max(5.0, float(attr[5] or 25.0))
            slope = ((us_il - ds_il) / len_m) if (us_il is not None and ds_il is not None and us_il > ds_il) else 0.005
            slope = max(0.0005, min(0.25, slope))
            mat_name = self.materials[attr[6]] if (0 <= attr[6] < len(self.materials)) else ""
            n_m = ext.dsd_material_manning_n(mat_name)
            c_d = {"kind": kind, "w": w_m, "h": h_m, "cells": cells}
            af, rh, _, _ = ref.conduit_section(c_d, h_m if kind == 2 else w_m)
            qf = (af / n_m) * (max(0.01, rh) ** (2.0 / 3.0)) * math.sqrt(slope)
            return w_mm, h_mm, h_m if kind == 2 else w_m, len_m, slope, qf, us_il, ds_il, attr[7] or f"PIPE-{li}"

        # Build profile points with smooth invert fallback & HGL
        profile = []
        ch = 0.0
        n_pts = len(prof_nodes)
        for idx_n, gnid in enumerate(prof_nodes):
            gn = g_nodes[gnid]
            mh_id = gn["mh_id"]
            # Outgoing pipe (or incoming pipe for terminal node)
            pi = prof_pipes[idx_n] if idx_n < len(prof_pipes) else prof_pipes[-1]
            w_mm, h_mm, ph_m, len_m, slope, qf, us_il, ds_il, pfid = pipe_props_and_qfull(pi)

            ground = gn["cl"] if gn["cl"] is not None else gn["z_g"]
            inv = gn["il"]
            if inv is None:
                inv = us_il if (idx_n < len(prof_pipes) and us_il is not None) else (
                    ds_il if (idx_n >= len(prof_pipes) and ds_il is not None) else (ground - max(1.8, ph_m + 1.0))
                )
            inv = min(inv, ground - 0.35)
            soffit = min(ground, inv + ph_m)

            # Check simulated cache
            s_node = sim_nodes_mh.get(mh_id)
            s_pipe = sim_pipes.get(pfid)
            if s_node:
                hgl = float(s_node["hgl"])
                ground = float(s_node["ground"])
                inv = float(s_node["inv"])
                soffit = min(ground, inv + ph_m)
                sur = bool(s_node["surcharged"])
            else:
                # Screening backwater/normal-depth HGL estimate scaled by return-period rain intensity
                load_factor = min(1.35, (i_rain / 110.0) * (0.45 + 0.55 * (idx_n + 1) / max(1, n_pts)))
                est_y = ph_m * load_factor
                hgl = max(inv + est_y, tide_mpd if idx_n == n_pts - 1 else inv)
                sur = hgl >= ground - 0.05

            if s_pipe:
                pq = float(s_pipe["peak_q"])
                qf_use = float(s_pipe["q_full"])
                util = float(s_pipe["util_pct"])
                sur_st = int(s_pipe["sur_state"])
            else:
                pq = round(qf * min(1.35, (i_rain / 110.0) * (0.45 + 0.55 * (idx_n + 1) / max(1, n_pts))), 3)
                qf_use = round(qf, 2)
                util = round((pq / max(0.01, qf)) * 100.0, 1)
                sur_st = 2 if sur else (1 if util >= 95.0 else 0)

            role = "selected" if (idx_n == selected_pipe_pos or idx_n == selected_pipe_pos + 1) else (
                "upstream" if idx_n < selected_pipe_pos else "downstream"
            )
            profile.append({
                "chainage_m": round(ch, 1),
                "mh_id": mh_id,
                "lon": round(gn["lon"], 5),
                "lat": round(gn["lat"], 5),
                "ground_mpd": round(ground, 2),
                "invert_mpd": round(inv, 2),
                "soffit_mpd": round(soffit, 2),
                "peak_hgl_mpd": round(hgl, 2),
                "depth_m": round(max(0.0, hgl - inv), 2),
                "freeboard_m": round(ground - hgl, 2),
                "surcharged": sur,
                "role": role,
                "is_selected_pipe": (idx_n == selected_pipe_pos),
                "pipe_fid": pfid if idx_n < len(prof_pipes) else "",
                "pipe_w_mm": w_mm if idx_n < len(prof_pipes) else 0,
                "pipe_h_mm": h_mm if idx_n < len(prof_pipes) else 0,
                "pipe_len_m": round(len_m, 1) if idx_n < len(prof_pipes) else 0.0,
                "slope_pct": round(slope * 100.0, 2) if idx_n < len(prof_pipes) else 0.0,
                "peak_q": round(pq, 3),
                "q_full": round(qf_use, 2),
                "util_pct": round(util, 1),
                "sur_state": sur_st,
            })
            if idx_n < len(prof_pipes):
                ch += len_m

        def _fc(idx_list, role_tag):
            feats = []
            for li in idx_list:
                line = self.lines[li]
                attr = self.line_attrs[li]
                coords = [[line[k], line[k + 1]] for k in range(1, len(line) - 1, 2)]
                feats.append({
                    "type": "Feature",
                    "properties": {"role": role_tag, "fid": attr[7], "w_mm": attr[0]},
                    "geometry": {"type": "LineString", "coordinates": coords},
                })
            return {"type": "FeatureCollection", "features": feats}

        return {
            "profile_ms": round((time.perf_counter() - t0) * 1000.0, 1),
            "selected_fid": sel_fid,
            "selected_pipe_pos": selected_pipe_pos,
            "is_simulated": is_simulated,
            "return_period": return_period,
            "duration_min": duration_min,
            "total_length_m": round(ch, 1),
            "upstream_pipes_total": len(up_tree_pipes),
            "profile": profile,
            "branches": [
                {"idx": i, "head_mh": b["head_mh"], "pipes_count": b["pipes_count"], "length_m": b["length_m"]}
                for i, b in enumerate(branches)
            ],
            "active_branch_idx": min(max(0, int(branch_idx)), len(branches) - 1),
            "branchPipesGeoJSON": _fc(prof_pipes, "profile_branch"),
            "upstreamPipesGeoJSON": _fc(up_tree_pipes, "upstream"),
            "downstreamPipesGeoJSON": _fc(dn_pipes_only, "downstream"),
        }

    def _build_d8(self, stride_factor: int = 2):
        west, south, east, north = self.hk_bounds
        w = self.lw // stride_factor
        h = self.lh // stride_factor
        n = w * h
        elev = [0.0] * n
        valid = bytearray(n)
        bpp = self.lbpp
        lbuf = self.lbuf
        lw = self.lw

        for y in range(h):
            sy = y * stride_factor
            row_l = sy * lw
            row_d = y * w
            for x in range(w):
                sx = x * stride_factor
                off = (row_l + sx) * bpp
                r, g, b = lbuf[off], lbuf[off + 1], lbuf[off + 2]
                ev = (r * 256 + g) * 0.02 - 20.0
                elev[row_d + x] = ev
                if b > 0:
                    valid[row_d + x] = 1

        # Mask freshwater reservoirs
        for lat0, lat1, lng0, lng1 in RESERVOIR_BOXES:
            x0 = max(0, int(((lng0 - west) / (east - west)) * (w - 1)))
            x1 = min(w - 1, int(math.ceil(((lng1 - west) / (east - west)) * (w - 1))))
            y0 = max(0, int(((north - lat1) / (north - south)) * (h - 1)))
            y1 = min(h - 1, int(math.ceil(((north - lat0) / (north - south)) * (h - 1))))
            for y in range(y0, y1 + 1):
                ro = y * w
                for x in range(x0, x1 + 1):
                    if elev[ro + x] < 140.0:
                        valid[ro + x] = 0

        # Smooth hydrologically (3x3 box average) to prevent micro-pits
        z_hydro = [-80.0] * n
        for y in range(h):
            ym = max(0, y - 1)
            yp = min(h - 1, y + 1)
            for x in range(w):
                i = y * w + x
                if not valid[i]:
                    continue
                xm = max(0, x - 1)
                xp = min(w - 1, x + 1)
                s = (elev[ym * w + xm] + elev[ym * w + x] + elev[ym * w + xp]
                     + elev[y * w + xm] + elev[i] * 2.0 + elev[y * w + xp]
                     + elev[yp * w + xm] + elev[yp * w + x] + elev[yp * w + xp]) / 10.0
                z_hydro[i] = s

        # Rasterize uphill HK drainage tunnels & catchwaters (>= 45 mPD)
        intercept = bytearray(n)
        for poly in INTERCEPTOR_LINES:
            for s in range(len(poly) - 1):
                la0, ln0 = poly[s]
                la1, ln1 = poly[s + 1]
                x0 = ((ln0 - west) / (east - west)) * (w - 1)
                y0 = ((north - la0) / (north - south)) * (h - 1)
                x1 = ((ln1 - west) / (east - west)) * (w - 1)
                y1 = ((north - la1) / (north - south)) * (h - 1)
                steps = max(1, int(math.ceil(math.hypot(x1 - x0, y1 - y0) * 2.0)))
                for k in range(steps + 1):
                    t = k / steps
                    cx = int(round(x0 + (x1 - x0) * t))
                    cy = int(round(y0 + (y1 - y0) * t))
                    for ox, oy in ((0, 0), (-1, 0), (1, 0), (0, -1), (0, 1)):
                        px, py = cx + ox, cy + oy
                        if 0 <= px < w and 0 <= py < h:
                            pi = py * w + px
                            if valid[pi] and elev[pi] >= 45.0:
                                intercept[pi] = 1

        # Steepest-descent D8 receiver & upstream adjacency lists
        rec = [-1] * n
        up_adj = [[] for _ in range(n)]
        for y in range(h):
            ro = y * w
            for x in range(w):
                idx = ro + x
                if not valid[idx] or intercept[idx]:
                    continue
                zc = z_hydro[idx]
                best_drop = 0.0
                best_r = -1
                for d in range(8):
                    nx = x + DX_LUT[d]
                    ny = y + DY_LUT[d]
                    if 0 <= nx < w and 0 <= ny < h:
                        ni = ny * w + nx
                        drop = (zc - z_hydro[ni]) / DIST_LUT[d]
                        if drop > best_drop:
                            best_drop = drop
                            best_r = ni
                if best_r >= 0:
                    rec[idx] = best_r
                    up_adj[best_r].append(idx)

        mid_lat = math.radians(0.5 * (south + north))
        dx_m = ((east - west) * 111320.0 * math.cos(mid_lat)) / (w - 1)
        dy_m = ((north - south) * 110740.0) / (h - 1)
        self.d8 = {
            "w": w, "h": h, "dx_m": dx_m, "dy_m": dy_m, "cell_area": dx_m * dy_m,
            "elev": elev, "z_hydro": z_hydro, "valid": valid, "rec": rec, "up_adj": up_adj,
        }

    def trace_full_catchment(self, lat: float, lng: float):
        """Traces the FULL upstream LiDAR watershed + downstream path to outfall."""
        d8 = self.d8
        w, h = d8["w"], d8["h"]
        west, south, east, north = self.hk_bounds
        cx0 = min(w - 1, max(0, int(round(((lng - west) / (east - west)) * (w - 1)))))
        cy0 = min(h - 1, max(0, int(round(((north - lat) / (north - south)) * (h - 1)))))
        seed = cy0 * w + cx0
        if not d8["valid"][seed]:
            raise ValueError("Selected coordinate is in the ocean or a freshwater reservoir.")

        # 1. Downstream walk from seed to outfall (max 400 steps)
        down_path = [seed]
        seen_down = {seed}
        cur = seed
        outfall_idx = seed
        for _ in range(400):
            nxt = d8["rec"][cur]
            if nxt < 0 or nxt in seen_down:
                break
            down_path.append(nxt)
            seen_down.add(nxt)
            outfall_idx = nxt
            if not d8["valid"][nxt]:
                break
            cur = nxt

        # 2. Upstream BFS from seed (plus a small 2-cell pour-point radius so road/channel clicks
        # capture the full valley catchment cleanly)
        up_set = set()
        q = deque()
        for dy in range(-1, 2):
            for dx in range(-1, 2):
                px, py = cx0 + dx, cy0 + dy
                if 0 <= px < w and 0 <= py < h:
                    pi = py * w + px
                    if d8["valid"][pi] and pi not in up_set:
                        up_set.add(pi)
                        q.append(pi)
        max_up_cells = 1800  # ~8.5 km2 max interactive catchment
        while q and len(up_set) < max_up_cells:
            u = q.popleft()
            for nb in d8["up_adj"][u]:
                if nb not in up_set:
                    up_set.add(nb)
                    q.append(nb)

        # Include downstream corridor cells (buffered by 1 cell) so full trunk to outfall is covered
        domain_cells = set(up_set)
        for p in down_path[:25]:
            px, py = p % w, p // w
            for dy in range(-1, 2):
                for dx in range(-1, 2):
                    nx, ny = px + dx, py + dy
                    if 0 <= nx < w and 0 <= ny < h:
                        domain_cells.add(ny * w + nx)

        # Compute geographic bounding box with sensible min/max extent
        xs = [c % w for c in domain_cells]
        ys = [c // w for c in domain_cells]
        min_x, max_x = max(0, min(xs) - 1), min(w - 1, max(xs) + 1)
        min_y, max_y = max(0, min(ys) - 1), min(h - 1, max(ys) + 1)

        def px_to_lng(x): return west + (x / (w - 1)) * (east - west)
        def py_to_lat(y): return north - (y / (h - 1)) * (north - south)

        b_w = px_to_lng(min_x)
        b_e = px_to_lng(max_x)
        b_n = py_to_lat(min_y)
        b_s = py_to_lat(max_y)

        # Ensure at least ~600m x 600m for dense flat urban areas & cap at ~3.2km x 3.2km
        m_lng = 111320.0 * math.cos(math.radians(lat))
        m_lat = 110740.0
        min_span_lng = 600.0 / m_lng
        min_span_lat = 600.0 / m_lat
        max_span_lng = 3200.0 / m_lng
        max_span_lat = 3200.0 / m_lat
        if (b_e - b_w) < min_span_lng:
            mid = 0.5 * (b_w + b_e)
            b_w, b_e = max(west, mid - 0.5 * min_span_lng), min(east, mid + 0.5 * min_span_lng)
        if (b_n - b_s) < min_span_lat:
            mid = 0.5 * (b_s + b_n)
            b_s, b_n = max(south, mid - 0.5 * min_span_lat), min(north, mid + 0.5 * min_span_lat)
        if (b_e - b_w) > max_span_lng:
            b_w, b_e = max(west, lng - 0.5 * max_span_lng), min(east, lng + 0.5 * max_span_lng)
        if (b_n - b_s) > max_span_lat:
            b_s, b_n = max(south, lat - 0.5 * max_span_lat), min(north, lat + 0.5 * max_span_lat)

        # Build crisp catchment polygon (convex hull / boundary ring of traced watershed cells)
        hull_pts = _convex_hull([(px_to_lng(c % w), py_to_lat(c // w)) for c in up_set])
        if len(hull_pts) >= 3:
            hull_pts.append(hull_pts[0])
            catch_geo = {
                "type": "FeatureCollection",
                "features": [{
                    "type": "Feature",
                    "properties": {"area_km2": round(len(up_set) * d8["cell_area"] / 1e6, 3)},
                    "geometry": {"type": "Polygon", "coordinates": [hull_pts]},
                }],
            }
        else:
            catch_geo = {
                "type": "FeatureCollection",
                "features": [{
                    "type": "Feature",
                    "properties": {"area_km2": round(len(up_set) * d8["cell_area"] / 1e6, 3)},
                    "geometry": {"type": "Polygon", "coordinates": [[[b_w, b_s], [b_e, b_s], [b_e, b_n], [b_w, b_n], [b_w, b_s]]]},
                }],
            }

        flow_coords = [[round(px_to_lng(c % w), 5), round(py_to_lat(c // w), 5)] for c in down_path]
        return {
            "bounds": (b_w, b_s, b_e, b_n),
            "area_km2": round(len(up_set) * d8["cell_area"] / 1e6, 3),
            "area_ha": round(len(up_set) * d8["cell_area"] / 1e4, 1),
            "outfall": [round(px_to_lng(outfall_idx % w), 5), round(py_to_lat(outfall_idx // w), 5)],
            "catchmentGeoJSON": catch_geo,
            "flowPathCoords": flow_coords,
        }

    def build_catchment_model(
        self,
        lat: float,
        lng: float,
        mode: str = "1d2d",
        nx: int = 38,
        ny: int = 38,
        max_pipes: int = 580,
        scope: str = "district",
        custom_bbox=None,
        district_key: str = "",
    ):
        """
        Extracts a complete 1D+2D model using real CSDI v3 manholes & pipes across:
          - scope='district': Whole HK district (~2.4km x 2.0km around lat/lng or named HK_DISTRICTS preset)
          - scope='viewport': Exact current map viewport bbox [west, south, east, north]
          - scope='catchment': Full D8 upstream watershed -> outfall
        """
        hk_w, hk_s, hk_e, hk_n = self.hk_bounds
        scope_label = ""
        if district_key and district_key in HK_DISTRICTS:
            d_info = HK_DISTRICTS[district_key]
            west, south, east, north = d_info["bbox"]
            lat = 0.5 * (south + north)
            lng = 0.5 * (west + east)
            scope_label = d_info["name_tc"]
            m_lng = 111320.0 * math.cos(math.radians(lat))
            area_km2 = round(((east - west) * m_lng * (north - south) * 110740.0) / 1e6, 2)
            trace = {
                "bounds": (west, south, east, north),
                "area_km2": area_km2,
                "area_ha": round(area_km2 * 100.0, 1),
                "outfall": [lng, lat],
                "scope": "district",
                "scope_label": scope_label,
                "catchmentGeoJSON": {
                    "type": "FeatureCollection",
                    "features": [{
                        "type": "Feature",
                        "properties": {"area_km2": area_km2, "label": scope_label},
                        "geometry": {"type": "Polygon", "coordinates": [[[west, south], [east, south], [east, north], [west, north], [west, south]]]},
                    }],
                },
                "flowPathCoords": [],
            }
        elif scope == "viewport" and custom_bbox and len(custom_bbox) == 4:
            west, south, east, north = [float(v) for v in custom_bbox]
            lat = 0.5 * (south + north)
            lng = 0.5 * (west + east)
            m_lng = 111320.0 * math.cos(math.radians(lat))
            m_lat = 110740.0
            # Clamp viewport span between 0.7 km and 4.2 km so 2D cells stay ~20-100m
            max_dlng, max_dlat = 4200.0 / m_lng, 4200.0 / m_lat
            min_dlng, min_dlat = 700.0 / m_lng, 700.0 / m_lat
            if (east - west) > max_dlng:
                west, east = lng - 0.5 * max_dlng, lng + 0.5 * max_dlng
            elif (east - west) < min_dlng:
                west, east = lng - 0.5 * min_dlng, lng + 0.5 * min_dlng
            if (north - south) > max_dlat:
                south, north = lat - 0.5 * max_dlat, lat + 0.5 * max_dlat
            elif (north - south) < min_dlat:
                south, north = lat - 0.5 * min_dlat, lat + 0.5 * min_dlat
            west, east = max(hk_w, west), min(hk_e, east)
            south, north = max(hk_s, south), min(hk_n, north)
            area_km2 = round(((east - west) * m_lng * (north - south) * m_lat) / 1e6, 2)
            trace = {
                "bounds": (west, south, east, north),
                "area_km2": area_km2,
                "area_ha": round(area_km2 * 100.0, 1),
                "outfall": [lng, lat],
                "scope": "viewport",
                "scope_label": "目前地圖範圍",
                "catchmentGeoJSON": {
                    "type": "FeatureCollection",
                    "features": [{
                        "type": "Feature",
                        "properties": {"area_km2": area_km2},
                        "geometry": {"type": "Polygon", "coordinates": [[[west, south], [east, south], [east, north], [west, north], [west, south]]]},
                    }],
                },
                "flowPathCoords": [],
            }
        elif scope == "district":
            # Whole-district 2.4km x 2.0km study box centered on clicked location
            m_lng = 111320.0 * math.cos(math.radians(lat))
            m_lat = 110740.0
            west = max(hk_w, lng - 1200.0 / m_lng)
            east = min(hk_e, lng + 1200.0 / m_lng)
            south = max(hk_s, lat - 1000.0 / m_lat)
            north = min(hk_n, lat + 1000.0 / m_lat)
            area_km2 = round(((east - west) * m_lng * (north - south) * m_lat) / 1e6, 2)
            trace = {
                "bounds": (west, south, east, north),
                "area_km2": area_km2,
                "area_ha": round(area_km2 * 100.0, 1),
                "outfall": [lng, lat],
                "scope": "district",
                "scope_label": "整區範圍 (~2.4×2.0km)",
                "catchmentGeoJSON": {
                    "type": "FeatureCollection",
                    "features": [{
                        "type": "Feature",
                        "properties": {"area_km2": area_km2},
                        "geometry": {"type": "Polygon", "coordinates": [[[west, south], [east, south], [east, north], [west, north], [west, south]]]},
                    }],
                },
                "flowPathCoords": [],
            }
        else:
            trace = self.trace_full_catchment(lat, lng)
            trace["scope"] = "catchment"
            trace["scope_label"] = "上游集水區至海口"
        west, south, east, north = trace["bounds"]
        mid_lat = 0.5 * (south + north)
        m_lng = 111320.0 * math.cos(math.radians(mid_lat))
        m_lat = 110740.0
        width_m = max(150.0, (east - west) * m_lng)
        height_m = max(150.0, (north - south) * m_lat)
        dx = width_m / nx
        dy = height_m / ny

        # 1. Sample 2D LiDAR DEM across full catchment bbox
        z_arr, act_arr, oc_arr, rur_arr, mn_arr = [], [], [], [], []
        for r in range(ny):
            c_lat = north - ((r + 0.5) / ny) * (north - south)
            for c in range(nx):
                c_lng = west + ((c + 0.5) / nx) * (east - west)
                zv, is_land = ext.sample_lidar(self.lbuf, self.lw, self.lh, self.lbpp, self.hk_bounds, c_lng, c_lat)
                z_arr.append(zv)
                act_arr.append(1 if is_land else 0)
                oc_arr.append(0 if is_land else 1)
                rur = 1 if (is_land and zv >= 25.0) else 0
                rur_arr.append(rur)
                mn_arr.append(0.070 if rur else 0.025)

        # 2. Gather official CSDI v3 manholes inside bbox for snapping
        bx0, bx1 = int(math.floor(west / self.grid_step)) - 1, int(math.floor(east / self.grid_step)) + 1
        by0, by1 = int(math.floor(south / self.grid_step)) - 1, int(math.floor(north / self.grid_step)) + 1

        official_mhs = {}  # (grid_snap_x, grid_snap_y) -> {fid, cl, il, lon, lat}
        snap_m = 10.0
        has_mh_attrs = len(self.manhole_attrs) == (len(self.manholes) // 2)
        for bx in range(bx0, bx1 + 1):
            for by in range(by0, by1 + 1):
                for mi in self.mh_buckets.get((bx, by), ()):
                    lon = self.manholes[mi * 2]
                    lat_v = self.manholes[mi * 2 + 1]
                    if west <= lon <= east and south <= lat_v <= north:
                        xm = (lon - west) * m_lng
                        ym = (north - lat_v) * m_lat
                        key = (int(round(xm / snap_m)), int(round(ym / snap_m)))
                        if key not in official_mhs:
                            cl = il = None
                            fid = f"SMH-{mi + 1:05d}"
                            if has_mh_attrs:
                                a = self.manhole_attrs[mi]
                                cl, il = a[0], a[1]
                                if a[3]:
                                    fid = a[3]
                            official_mhs[key] = {"fid": fid, "cl": cl, "il": il, "lon": lon, "lat": lat_v}

        # 3. Gather CSDI stormwater conduits inside full catchment bbox
        raw_pipes = []
        for bx in range(bx0, bx1 + 1):
            for by in range(by0, by1 + 1):
                for li in self.pipe_buckets.get((bx, by), ()):
                    line = self.lines[li]
                    lon0, lat0 = line[1], line[2]
                    lon1, lat1 = line[-2], line[-1]
                    if not (west <= lon0 <= east and south <= lat0 <= north and
                            west <= lon1 <= east and south <= lat1 <= north):
                        continue
                    attr = self.line_attrs[li]
                    w_mm, h_mm, n_cells, us_il, ds_il, len_m, mat_id, feat_id = attr
                    kind = line[0]
                    eff_w = w_mm if w_mm > 0 else 450
                    if eff_w < 300 and kind == 0:
                        continue
                    x0 = (lon0 - west) * m_lng
                    y0 = (north - lat0) * m_lat
                    x1 = (lon1 - west) * m_lng
                    y1 = (north - lat1) * m_lat
                    length = float(len_m) if (len_m and len_m > 1.0) else max(5.0, math.hypot(x1 - x0, y1 - y0))
                    mat_name = self.materials[mat_id] if (0 <= mat_id < len(self.materials)) else ""
                    raw_pipes.append({
                        "kind": kind, "fid": feat_id or f"PIPE-{li}",
                        "lon0": lon0, "lat0": lat0, "x0": x0, "y0": y0,
                        "lon1": lon1, "lat1": lat1, "x1": x1, "y1": y1,
                        "w_m": eff_w / 1000.0,
                        "h_m": (h_mm / 1000.0) if h_mm > 0 else (eff_w / 1000.0),
                        "cells": max(1, int(n_cells or 1)),
                        "us_il": us_il, "ds_il": ds_il, "len_m": length,
                        "n": ext.dsd_material_manning_n(mat_name),
                    })

        # Keep largest trunk & main branch conduits across the entire catchment
        raw_pipes.sort(key=lambda p: (p["kind"], p["w_m"] * p["cells"]), reverse=True)
        raw_pipes = raw_pipes[:max_pipes]

        buckets = {}
        nodes_meta = []

        def get_node(lon, lat_v, x_m, y_m, il_hint):
            key = (int(round(x_m / snap_m)), int(round(y_m / snap_m)))
            if key in buckets:
                nid = buckets[key]
                if il_hint is not None:
                    nodes_meta[nid]["il_samples"].append(il_hint)
                return nid
            zg, is_land = ext.sample_lidar(self.lbuf, self.lw, self.lh, self.lbpp, self.hk_bounds, lon, lat_v)
            omh = official_mhs.get(key)
            mh_id = omh["fid"] if omh else f"J-{len(nodes_meta) + 1:04d}"
            cl_off = omh["cl"] if omh else None
            il_off = omh["il"] if omh else None
            ground = cl_off if (cl_off is not None) else (zg if is_land else max(zg, 0.5))
            nid = len(nodes_meta)
            buckets[key] = nid
            samples = []
            if il_off is not None:
                samples.append(il_off)
            if il_hint is not None:
                samples.append(il_hint)
            nodes_meta.append({
                "mh_id": mh_id, "cl_off": cl_off, "il_off": il_off,
                "lon": lon, "lat": lat_v, "x": x_m, "y": y_m,
                "ground": ground, "il_samples": samples,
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
            # Compute Manning full-bore capacity Q_full for utilization %
            slope = max(0.001, (u_z - d_z) / max(1.0, p["len_m"]))
            c_dict = {
                "us": u, "ds": d, "kind": p["kind"],
                "w": p["w_m"], "h": p["h_m"], "cells": p["cells"],
                "len": p["len_m"], "us_il": u_z, "ds_il": d_z, "n": p["n"],
            }
            full_y = p["h_m"] if p["kind"] == 2 else p["w_m"]
            a_full, rh_full, _, _ = ref.conduit_section(c_dict, full_y)
            q_full = (a_full / max(0.009, p["n"])) * (max(0.01, rh_full) ** (2.0 / 3.0)) * math.sqrt(slope)
            c_dict["q_full"] = max(0.01, q_full)
            c_dict["a_full"] = max(0.01, a_full)
            conduits.append(c_dict)
            conduit_meta.append(p)

        non_out = sum(1 for nm in nodes_meta if not (nm["out_deg"] == 0 and nm["in_deg"] > 0))
        catch_per_node = (width_m * height_m * 0.45 / max(1, non_out)) if mode == "1d" else 0.0
        nodes = []
        for nm in nodes_meta:
            inv = min(nm["il_samples"]) if nm["il_samples"] else (nm["ground"] - 2.0)
            inv = min(inv, nm["ground"] - 0.5)
            is_out = (nm["out_deg"] == 0 and nm["in_deg"] > 0)
            nodes.append({
                "inv": inv, "ground": nm["ground"], "area": 1.6,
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

        # Find target 1D manhole nearest clicked point & trace main trunk path for Long Section
        target_nid = 0
        if nodes_meta:
            best_d = 1e18
            for i, nm in enumerate(nodes_meta):
                d = (nm["lon"] - lng) ** 2 + (nm["lat"] - lat) ** 2
                if d < best_d:
                    best_d = d
                    target_nid = i

        trunk_nodes, trunk_pipes = _trace_main_trunk(nodes, conduits, target_nid)

        return {
            "trace": trace,
            "lat": lat, "lng": lng,
            "bounds": [west, south, east, north],
            "nx": nx, "ny": ny, "dx": dx, "dy": dy,
            "z": z_arr, "active": act_arr, "ocean": oc_arr, "rural": rur_arr, "n": mn_arr,
            "nodes": nodes, "nodes_meta": nodes_meta,
            "conduits": conduits, "conduit_meta": conduit_meta,
            "couplings": couplings,
            "target_nid": target_nid,
            "trunk_nodes": trunk_nodes,
            "trunk_pipes": trunk_pipes,
        }


def run_catchment_simulation(
    built,
    mode: str = "1d2d",
    return_period: int = 50,
    duration_min: float = 60.0,
    climate_uplift_pct: float = 0.0,
    custom_1hr_mm_hr: float = None,
    tide_mpd: float = 2.3,
    include_frames: bool = True,
):
    """
    Runs a full-catchment Rattle ICM 1D / 2D / 1D-2D simulation with DSD SDM Chicago storm,
    returning full ICM diagnostics: 2D frames (depth/speed/hazard), 1D conduit utilization &
    surcharge state, Long Section profile, Hydrographs, and exact mass balance.
    """
    t0 = time.perf_counter()
    hyeto = build_chicago_hyetograph(return_period, duration_min, climate_uplift_pct, custom_1hr_mm_hr)
    # Cap interactive simulation clock to 90 min (longer durations like 4h/24h use peak 90-min window
    # centered on storm peak while preserving exact IDF peak intensities for fast web responsiveness)
    storm_s = min(5400.0, max(900.0, float(duration_min) * 60.0))
    recession_s = min(1200.0, storm_s * 0.25)
    total_s = storm_s + recession_s
    # Adapt effective hyetograph sampling window if duration_min > 90
    hyeto_offset_min = max(0.0, hyeto["duration_min"] * 0.40 - (storm_s / 60.0) * 0.40)

    nodes = built["nodes"]
    nodes_meta = built["nodes_meta"]
    conduits = built["conduits"]
    conduit_meta = built["conduit_meta"]
    couplings = built["couplings"]
    nx, ny, dx, dy = built["nx"], built["ny"], built["dx"], built["dy"]
    z, act, oc, rur, mn = built["z"], built["active"], built["ocean"], built["rural"], built["n"]
    n_cells = nx * ny
    cell_area = dx * dy

    run_1d = mode in ("1d", "1d2d") and len(nodes) > 0
    run_2d = mode in ("2d", "1d2d")
    h_min = 0.002
    slot_ratio = 0.015

    # Verified kernel topology guards
    assert ref.kernel_pipes_valid([(c["us"], c["ds"]) for c in conduits], len(nodes))
    if couplings:
        assert ref.kernel_couplings_valid([(l["node"], l["cell"]) for l in couplings], len(nodes), n_cells)

    # Init 1D state
    nn, nc = len(nodes), len(conduits)
    y_node = [0.0] * nn
    hgl_node = [0.0] * nn
    node_area = [max(1.13, nd["area"]) for nd in nodes]
    for c in conduits:
        hp = c["cells"] * max(0.15, c["w"]) * max(1.0, c["len"]) * 0.25
        node_area[c["us"]] += hp
        node_area[c["ds"]] += hp
    for i, nd in enumerate(nodes):
        y0 = max(0.0, tide_mpd - nd["inv"]) if (nd["outfall"] and not nd["flap"]) else 0.0
        y_node[i] = y0
        hgl_node[i] = nd["inv"] + y0
    q_cond = [0.0] * nc
    peak_hgl = list(hgl_node)
    peak_y = list(y_node)
    peak_q = [0.0] * nc
    peak_v_cond = [0.0] * nc
    node_flood_vol = [0.0] * nn
    vol_1d_rain = 0.0
    vol_1d_out = 0.0
    stor_1d_start = sum(y_node[i] * node_area[i] for i in range(nn) if not nodes[i]["outfall"]) if run_1d else 0.0

    # Init 2D state
    h2 = [0.0] * n_cells
    max_h2 = [0.0] * n_cells
    max_spd = [0.0] * n_cells
    max_haz = [0.0] * n_cells
    qx = [0.0] * (ny * (nx + 1))
    qy = [0.0] * ((ny + 1) * nx)
    h_max_g = 0.05
    if run_2d and tide_mpd > 0.0:
        for i in range(n_cells):
            if act[i] and z[i] < tide_mpd - h_min:
                r, c = divmod(i, nx)
                if ((c > 0 and oc[i - 1]) or (c + 1 < nx and oc[i + 1]) or
                        (r > 0 and oc[i - nx]) or (r + 1 < ny and oc[i + nx])):
                    h2[i] = tide_mpd - z[i]
                    max_h2[i] = h2[i]
                    if h2[i] > h_max_g:
                        h_max_g = h2[i]
    stor_2d_start = sum(h2[i] * cell_area for i in range(n_cells) if act[i]) if run_2d else 0.0
    cum_rain_mm = 0.0
    vol_2d_rain = 0.0
    vol_coastal_in = 0.0
    vol_2d_out = 0.0
    vol_12 = 0.0
    vol_21 = 0.0
    cb_out = 0.5 * math.sqrt(G)
    cb_in = 0.45 * math.sqrt(G)
    inv_dx, inv_dy = 1.0 / dx, 1.0 / dy

    # Pre-allocate hydrograph & animation frame sampling (12 frames across total_s)
    n_frames = 12
    frame_interval_s = total_s / n_frames
    next_frame_t = frame_interval_s
    frames_depth_cm = []
    frame_times_min = []

    h_times_min = []
    h_rain_mm_hr = []
    h_node_hgl = []
    h_pipe_q = []
    h_outfall_q = []

    target_nid = built["target_nid"]
    target_pipe_idx = built["trunk_pipes"][0] if built["trunk_pipes"] else (0 if nc > 0 else -1)
    sample_interval_s = total_s / 30.0
    next_sample_t = 0.0

    # Precompute pipe arrays for tighter Python loop
    c_us = [c["us"] for c in conduits]
    c_ds = [c["ds"] for c in conduits]
    c_us_il = [c["us_il"] for c in conduits]
    c_ds_il = [c["ds_il"] for c in conduits]
    c_len = [max(1.0, c["len"]) for c in conduits]
    c_n2 = [max(0.009, c["n"]) ** 2 for c in conduits]
    c_a_full = [c["a_full"] for c in conduits]
    nd_out = [nd["outfall"] for nd in nodes]
    nd_flap = [nd["flap"] for nd in nodes]
    nd_inv = [nd["inv"] for nd in nodes]
    nd_catch = [nd["catch"] * nd["rc"] for nd in nodes]

    t_s = 0.0
    steps = 0
    dt_cap_1d = 1.5 if include_frames else 2.0

    while t_s < total_s - 1e-9:
        dt = 2.0
        if run_2d:
            c_w = math.sqrt(G * max(h_max_g, 0.05))
            dt = min(dt, max(0.05, min(2.0, (0.45 * min(dx, dy)) / max(c_w, 0.1))))
        if run_1d:
            dt = min(dt, dt_cap_1d)
        if t_s + dt > total_s:
            dt = total_s - t_s

        t_mid_min = (t_s + 0.5 * dt) / 60.0
        rain_now = eval_hyetograph_mm_hr(hyeto, t_mid_min + hyeto_offset_min) if t_s < storm_s else 0.0

        # 1. Step 1D Pipe Network (2 substeps for sharp Preissmann slot celerity)
        outfall_q_now = 0.0
        if run_1d:
            sub_dt = 0.5 * dt
            for _sub in range(2):
                for i in range(nn):
                    if nd_out[i]:
                        yo = tide_mpd - nd_inv[i]
                        y_node[i] = yo if yo > 0.0 else 0.0
                        hgl_node[i] = nd_inv[i] + y_node[i]
                if rain_now > 0.0 and mode == "1d":
                    r_ms = (rain_now * 1e-3) / 3600.0
                    for i in range(nn):
                        if not nd_out[i] and nd_catch[i] > 0.0:
                            dv = r_ms * nd_catch[i] * sub_dt
                            y_node[i] += dv / node_area[i]
                            hgl_node[i] = nd_inv[i] + y_node[i]
                            vol_1d_rain += dv
                for ci in range(nc):
                    u, d = c_us[ci], c_ds[ci]
                    hu, hd = hgl_node[u], hgl_node[d]
                    yu = hu - c_us_il[ci]
                    yd = hd - c_ds_il[ci]
                    ym = 0.5 * ((yu if yu > 0.0 else 0.0) + (yd if yd > 0.0 else 0.0))
                    if ym <= h_min:
                        q_cond[ci] = 0.0
                    else:
                        area, rh, _, _ = ref.conduit_section(conduits[ci], ym, slot_ratio)
                        area = area if area > 1e-5 else 1e-5
                        rh = rh if rh > 0.01 else 0.01
                        qo = q_cond[ci]
                        fric = (G * sub_dt * c_n2[ci] * abs(qo)) / (area * (rh ** 1.3333333))
                        qn = (qo + G * sub_dt * area * ((hu - hd) / c_len[ci])) / (1.0 + fric)
                        if nd_out[d] and nd_flap[d] and qn < 0.0:
                            qn = 0.0
                        qc = area * 8.0
                        if qn > qc: qn = qc
                        elif qn < -qc: qn = -qc
                        q_cond[ci] = qn
                out_r = [0.0] * nn
                for ci in range(nc):
                    q = q_cond[ci]
                    if q > 0.0: out_r[c_us[ci]] += q
                    elif q < 0.0: out_r[c_ds[ci]] -= q
                sc = [1.0] * nn
                for i in range(nn):
                    if not nd_out[i] and out_r[i] > 1e-12:
                        avail = (y_node[i] * node_area[i]) / sub_dt
                        if out_r[i] > avail:
                            sc[i] = avail / out_r[i]
                net_q = [0.0] * nn
                for ci in range(nc):
                    q = q_cond[ci]
                    q *= sc[c_us[ci]] if q > 0.0 else sc[c_ds[ci]]
                    q_cond[ci] = q
                    net_q[c_us[ci]] -= q
                    net_q[c_ds[ci]] += q
                    aq = abs(q)
                    if aq > peak_q[ci]:
                        peak_q[ci] = aq
                        v_est = aq / c_a_full[ci]
                        if v_est > peak_v_cond[ci]:
                            peak_v_cond[ci] = v_est
                out_step = 0.0
                for i in range(nn):
                    if nd_out[i]:
                        vol_1d_out += net_q[i] * sub_dt
                        out_step += max(0.0, net_q[i])
                    else:
                        yn = y_node[i] + (net_q[i] * sub_dt) / node_area[i]
                        if yn < 0.0: yn = 0.0
                        y_node[i] = yn
                        hn = nd_inv[i] + yn
                        hgl_node[i] = hn
                        if yn > peak_y[i]: peak_y[i] = yn
                        if hn > peak_hgl[i]: peak_hgl[i] = hn
                outfall_q_now = out_step

        # 2. Step 2D Overland SWE (Bates 2010 local-inertial + positive-depth limiter)
        if run_2d:
            if rain_now > 0.0:
                dt_hr = dt / 3600.0
                prev_cum = cum_rain_mm
                cum_rain_mm += rain_now * dt_hr
                dh_u = (max(0.0, cum_rain_mm - 1.0) - max(0.0, prev_cum - 1.0)) * 0.85 * 1e-3
                dh_r = max(0.0, ref.scs_cn_runoff_mm(cum_rain_mm) - ref.scs_cn_runoff_mm(prev_cum)) * 1e-3
                for i in range(n_cells):
                    if act[i]:
                        dh = dh_r if rur[i] else dh_u
                        if dh > 0.0:
                            h2[i] += dh
                            vol_2d_rain += dh * cell_area
            xs = nx + 1
            for r in range(ny):
                co, fo = r * nx, r * xs
                for c in range(1, nx):
                    f = fo + c
                    il, ir = co + c - 1, co + c
                    if act[il] and act[ir]:
                        el, er = z[il] + h2[il], z[ir] + h2[ir]
                        hf = (el if el > er else er) - (z[il] if z[il] > z[ir] else z[ir])
                        if hf > h_min:
                            nm = 0.5 * (mn[il] + mn[ir])
                            qo = qx[f]
                            den = 1.0 + (G * dt * nm * nm * abs(qo)) / (hf ** 2.3333333)
                            qn = (qo + G * dt * hf * ((el - er) * inv_dx)) / den
                            qc = 1.2 * hf * math.sqrt(G * hf)
                            qx[f] = qc if qn > qc else (-qc if qn < -qc else qn)
                        else:
                            qx[f] = 0.0
                    elif act[il] and oc[ir]:
                        el = z[il] + h2[il]
                        ho = el - (z[il] if z[il] > tide_mpd else tide_mpd)
                        if h2[il] > h_min and ho > h_min:
                            qx[f] = cb_out * (ho ** 1.5)
                        elif tide_mpd > el + h_min and tide_mpd > z[il] + h_min:
                            ds = tide_mpd - z[il]
                            sr = min(0.999, max(0.0, h2[il]) / max(ds, 1e-4))
                            subm = max(0.0, 1.0 - (sr ** 1.5)) ** 0.385
                            qx[f] = -min(cb_in * (ds ** 1.5) * subm, 0.8 * min(ds, 2.5) * math.sqrt(G * min(ds, 2.5)))
                        else:
                            qx[f] = 0.0
                    elif oc[il] and act[ir]:
                        er = z[ir] + h2[ir]
                        ho = er - (z[ir] if z[ir] > tide_mpd else tide_mpd)
                        if h2[ir] > h_min and ho > h_min:
                            qx[f] = -cb_out * (ho ** 1.5)
                        elif tide_mpd > er + h_min and tide_mpd > z[ir] + h_min:
                            ds = tide_mpd - z[ir]
                            sr = min(0.999, max(0.0, h2[ir]) / max(ds, 1e-4))
                            subm = max(0.0, 1.0 - (sr ** 1.5)) ** 0.385
                            qx[f] = min(cb_in * (ds ** 1.5) * subm, 0.8 * min(ds, 2.5) * math.sqrt(G * min(ds, 2.5)))
                        else:
                            qx[f] = 0.0
                    else:
                        qx[f] = 0.0
                hl = z[co] + h2[co] - max(z[co], tide_mpd)
                qx[fo] = -cb_out * (hl ** 1.5) if (act[co] and h2[co] > h_min and hl > h_min) else 0.0
                ri = co + nx - 1
                hr = z[ri] + h2[ri] - max(z[ri], tide_mpd)
                qx[fo + nx] = cb_out * (hr ** 1.5) if (act[ri] and h2[ri] > h_min and hr > h_min) else 0.0
            for r in range(1, ny):
                to, bo = (r - 1) * nx, r * nx
                for c in range(nx):
                    f = bo + c
                    it, ib = to + c, bo + c
                    if act[it] and act[ib]:
                        et, eb = z[it] + h2[it], z[ib] + h2[ib]
                        hf = (et if et > eb else eb) - (z[it] if z[it] > z[ib] else z[ib])
                        if hf > h_min:
                            nm = 0.5 * (mn[it] + mn[ib])
                            qo = qy[f]
                            den = 1.0 + (G * dt * nm * nm * abs(qo)) / (hf ** 2.3333333)
                            qn = (qo + G * dt * hf * ((et - eb) * inv_dy)) / den
                            qc = 1.2 * hf * math.sqrt(G * hf)
                            qy[f] = qc if qn > qc else (-qc if qn < -qc else qn)
                        else:
                            qy[f] = 0.0
                    elif act[it] and oc[ib]:
                        et = z[it] + h2[it]
                        ho = et - max(z[it], tide_mpd)
                        if h2[it] > h_min and ho > h_min:
                            qy[f] = cb_out * (ho ** 1.5)
                        elif tide_mpd > et + h_min and tide_mpd > z[it] + h_min:
                            ds = tide_mpd - z[it]
                            sr = min(0.999, max(0.0, h2[it]) / max(ds, 1e-4))
                            subm = max(0.0, 1.0 - (sr ** 1.5)) ** 0.385
                            qy[f] = -min(cb_in * (ds ** 1.5) * subm, 0.8 * min(ds, 2.5) * math.sqrt(G * min(ds, 2.5)))
                        else:
                            qy[f] = 0.0
                    elif oc[it] and act[ib]:
                        eb = z[ib] + h2[ib]
                        ho = eb - max(z[ib], tide_mpd)
                        if h2[ib] > h_min and ho > h_min:
                            qy[f] = -cb_out * (ho ** 1.5)
                        elif tide_mpd > eb + h_min and tide_mpd > z[ib] + h_min:
                            ds = tide_mpd - z[ib]
                            sr = min(0.999, max(0.0, h2[ib]) / max(ds, 1e-4))
                            subm = max(0.0, 1.0 - (sr ** 1.5)) ** 0.385
                            qy[f] = min(cb_in * (ds ** 1.5) * subm, 0.8 * min(ds, 2.5) * math.sqrt(G * min(ds, 2.5)))
                        else:
                            qy[f] = 0.0
                    else:
                        qy[f] = 0.0
            for c in range(nx):
                ht = z[c] + h2[c] - max(z[c], tide_mpd)
                qy[c] = -cb_out * (ht ** 1.5) if (act[c] and h2[c] > h_min and ht > h_min) else 0.0
                bi = (ny - 1) * nx + c
                hb = z[bi] + h2[bi] - max(z[bi], tide_mpd)
                qy[ny * nx + c] = cb_out * (hb ** 1.5) if (act[bi] and h2[bi] > h_min and hb > h_min) else 0.0
            # Positive-depth flux limiter
            for r in range(ny):
                co, fo, ft, fb = r * nx, r * xs, r * nx, (r + 1) * nx
                for c in range(nx):
                    i = co + c
                    if not act[i]:
                        continue
                    qxp, qxm = qx[fo + c + 1], qx[fo + c]
                    qyp, qym = qy[fb + c], qy[ft + c]
                    out_rate = ((qxp if qxp > 0.0 else 0.0) + (-qxm if qxm < 0.0 else 0.0)) * inv_dx + \
                               ((qyp if qyp > 0.0 else 0.0) + (-qym if qym < 0.0 else 0.0)) * inv_dy
                    max_rate = h2[i] / dt
                    if out_rate > max_rate and out_rate > 1e-12:
                        s = max_rate / out_rate
                        if qxp > 0.0: qx[fo + c + 1] *= s
                        if qxm < 0.0: qx[fo + c] *= s
                        if qyp > 0.0: qy[fb + c] *= s
                        if qym < 0.0: qy[ft + c] *= s
            # Boundary accounting
            for r in range(ny):
                fo, co = r * xs, r * nx
                if qx[fo] < 0.0: vol_2d_out -= qx[fo] * dy * dt
                if qx[fo + nx] > 0.0: vol_2d_out += qx[fo + nx] * dy * dt
                for c in range(1, nx):
                    il, ir, qv = co + c - 1, co + c, qx[fo + c]
                    if act[il] and oc[ir]:
                        if qv > 0.0: vol_2d_out += qv * dy * dt
                        elif qv < 0.0: vol_coastal_in -= qv * dy * dt
                    elif oc[il] and act[ir]:
                        if qv < 0.0: vol_2d_out -= qv * dy * dt
                        elif qv > 0.0: vol_coastal_in += qv * dy * dt
            for c in range(nx):
                if qy[c] < 0.0: vol_2d_out -= qy[c] * dx * dt
                if qy[ny * nx + c] > 0.0: vol_2d_out += qy[ny * nx + c] * dx * dt
            for r in range(1, ny):
                to, bo = (r - 1) * nx, r * nx
                for c in range(nx):
                    qv = qy[bo + c]
                    if act[to + c] and oc[bo + c]:
                        if qv > 0.0: vol_2d_out += qv * dx * dt
                        elif qv < 0.0: vol_coastal_in -= qv * dx * dt
                    elif oc[to + c] and act[bo + c]:
                        if qv < 0.0: vol_2d_out -= qv * dx * dt
                        elif qv > 0.0: vol_coastal_in += qv * dx * dt
            step_max_h = 0.0
            for r in range(ny):
                co, fo, ft, fb = r * nx, r * xs, r * nx, (r + 1) * nx
                for c in range(nx):
                    i = co + c
                    if not act[i]:
                        continue
                    qxm, qxp = qx[fo + c], qx[fo + c + 1]
                    qym, qyp = qy[ft + c], qy[fb + c]
                    hi = h2[i] + dt * ((qxm - qxp) * inv_dx + (qym - qyp) * inv_dy)
                    if hi < 0.0: hi = 0.0
                    h2[i] = hi
                    if hi > step_max_h: step_max_h = hi
                    if hi > max_h2[i]: max_h2[i] = hi
                    if hi >= 0.03:
                        hv = hi if hi > 0.05 else 0.05
                        spd = math.hypot(0.5 * (qxm + qxp) / hv, 0.5 * (qym + qyp) / hv)
                        if spd > 6.0: spd = 6.0
                        if spd > max_spd[i]: max_spd[i] = spd
                        haz = hi * (spd + 0.5)
                        if haz > max_haz[i]: max_haz[i] = haz
            h_max_g = step_max_h if step_max_h > 0.05 else 0.05

        # 3. 1D-2D Bidirectional Manhole Coupling (verified discrete millilitre transfer)
        if mode == "1d2d" and couplings:
            for lk in couplings:
                nid, cid = lk["node"], lk["cell"]
                if nd_out[nid] or not act[cid]:
                    continue
                zc = lk["crest"] if lk["crest"] > z[cid] else z[cid]
                h1 = hgl_node[nid]
                h2e = z[cid] + h2[cid]
                a1 = node_area[nid]
                q_ex = 0.0
                to_2d = False
                if h1 > h2e + h_min and h1 > zc + h_min:
                    ho = h1 - zc
                    dh = h1 - (h2e if h2e > zc else zc)
                    q_ex = min(lk["wc"] * lk["ww"] * (ho ** 1.5),
                               lk["oc"] * lk["oa"] * math.sqrt(2.0 * G * dh))
                    to_2d = True
                elif h2e > h1 + h_min and h2e > zc + h_min:
                    ho = h2e - zc
                    dh = h2e - (h1 if h1 > zc else zc)
                    q_ex = min(lk["wc"] * lk["ww"] * (ho ** 1.5),
                               lk["oc"] * lk["oa"] * math.sqrt(2.0 * G * dh))
                    to_2d = False
                if q_ex > 0.0:
                    eq_v = 0.5 * abs(h1 - h2e) * ((a1 * cell_area) / (a1 + cell_area))
                    req_v = q_ex * dt
                    if req_v > eq_v: req_v = eq_v
                    v1_ml = int(max(0.0, y_node[nid] * a1 * 1e6))
                    v2_ml = int(max(0.0, h2[cid] * cell_area * 1e6))
                    d_ml = int(max(0.0, req_v * 1e6))
                    v1n, v2n = ref.kernel_transfer_conserved(v1_ml, v2_ml, d_ml, to_2d)
                    moved = ((v1_ml - v1n) if to_2d else (v2_ml - v2n)) * 1e-6
                    if moved > 0.0:
                        if to_2d:
                            y_node[nid] = max(0.0, y_node[nid] - moved / a1)
                            hgl_node[nid] = nd_inv[nid] + y_node[nid]
                            h2[cid] += moved / cell_area
                            vol_12 += moved
                            node_flood_vol[nid] += moved
                        else:
                            y_node[nid] += moved / a1
                            hgl_node[nid] = nd_inv[nid] + y_node[nid]
                            h2[cid] = max(0.0, h2[cid] - moved / cell_area)
                            vol_21 += moved

        t_s += dt
        steps += 1

        # Record hydrograph point
        if t_s >= next_sample_t - 1e-6:
            h_times_min.append(round(t_s / 60.0, 1))
            h_rain_mm_hr.append(round(rain_now, 1))
            h_node_hgl.append(round(hgl_node[target_nid], 3) if nn > 0 else 0.0)
            h_pipe_q.append(round(abs(q_cond[target_pipe_idx]), 3) if target_pipe_idx >= 0 else 0.0)
            h_outfall_q.append(round(outfall_q_now, 3))
            next_sample_t += sample_interval_s

        # Record 2D animation frame
        if include_frames and run_2d and t_s >= next_frame_t - 1e-6 and len(frames_depth_cm) < n_frames:
            frames_depth_cm.append([min(255, int(round(v * 100.0))) for v in h2])
            frame_times_min.append(int(round(t_s / 60.0)))
            next_frame_t += frame_interval_s

    # Finalize Mass Balance & DEFRA Risk
    stor_1d_end = sum(y_node[i] * node_area[i] for i in range(nn) if not nd_out[i]) if run_1d else 0.0
    stor_2d_end = sum(h2[i] * cell_area for i in range(n_cells) if act[i]) if run_2d else 0.0
    tot_in = stor_1d_start + stor_2d_start + vol_1d_rain + vol_2d_rain + vol_coastal_in
    tot_out_stor = stor_1d_end + stor_2d_end + vol_1d_out + vol_2d_out
    err_m3 = tot_in - tot_out_stor
    err_pct = (abs(err_m3) / tot_in * 100.0) if tot_in > 1e-6 else 0.0

    risk_frame = [0] * n_cells
    flooded_area_m2 = 0.0
    high_risk_area_m2 = 0.0
    for i in range(n_cells):
        if act[i] and max_h2[i] >= 0.15:
            flooded_area_m2 += cell_area
            hz = max_haz[i]
            if hz < 0.75:
                risk_frame[i] = 1
            elif hz < 1.25:
                risk_frame[i] = 2
            elif hz < 2.0:
                risk_frame[i] = 3
                high_risk_area_m2 += cell_area
            else:
                risk_frame[i] = 4
                high_risk_area_m2 += cell_area

    surcharged_cnt = 0
    node_feats = []
    for i in range(nn):
        nd = nodes[i]
        nm = nodes_meta[i]
        hgl = peak_hgl[i]
        fb = nd["ground"] - hgl
        sur = (not nd["outfall"]) and (fb <= 0.05)
        if sur:
            surcharged_cnt += 1
        node_feats.append({
            "type": "Feature",
            "properties": {
                "nid": i,
                "mh_id": nm["mh_id"],
                "cl_off": nm["cl_off"],
                "il_off": nm["il_off"],
                "inv": round(nd["inv"], 2),
                "ground": round(nd["ground"], 2),
                "hgl": round(hgl, 2),
                "depth": round(peak_y[i], 2),
                "freeboard": round(fb, 2),
                "flood_vol": round(node_flood_vol[i], 1),
                "surcharged": 1 if sur else 0,
                "outfall": 1 if nd["outfall"] else 0,
            },
            "geometry": {"type": "Point", "coordinates": [round(nm["lon"], 5), round(nm["lat"], 5)]},
        })

    max_util_pct = 0.0
    pipe_feats = []
    for ci, c in enumerate(conduits):
        u_nm, d_nm = nodes_meta[c["us"]], nodes_meta[c["ds"]]
        pq = peak_q[ci]
        util = min(250.0, (pq / c["q_full"]) * 100.0)
        if util > max_util_pct:
            max_util_pct = util
        soffit_u = c["us_il"] + (c["h"] if c["kind"] == 2 else c["w"])
        sur_state = 2 if (peak_hgl[c["us"]] >= nodes[c["us"]]["ground"] - 0.05) else (
            1 if (peak_hgl[c["us"]] > soffit_u or util >= 95.0) else 0
        )
        pipe_feats.append({
            "type": "Feature",
            "properties": {
                "fid": conduit_meta[ci]["fid"],
                "kind": c["kind"],
                "w_mm": int(round(c["w"] * 1000)),
                "h_mm": int(round(c["h"] * 1000)),
                "q_full": round(c["q_full"], 2),
                "peak_q": round(pq, 3),
                "util_pct": round(util, 1),
                "peak_v": round(peak_v_cond[ci], 2),
                "sur_state": sur_state,  # 0=Free, 1=Pressurized, 2=Flooded
            },
            "geometry": {
                "type": "LineString",
                "coordinates": [
                    [round(u_nm["lon"], 5), round(u_nm["lat"], 5)],
                    [round(d_nm["lon"], 5), round(d_nm["lat"], 5)],
                ],
            },
        })

    # Build 1D Long Section profile along main traced trunk
    long_section = []
    chainage = 0.0
    for idx_t, nid in enumerate(built["trunk_nodes"]):
        nd = nodes[nid]
        nm = nodes_meta[nid]
        p_idx = built["trunk_pipes"][idx_t] if idx_t < len(built["trunk_pipes"]) else (
            built["trunk_pipes"][-1] if built["trunk_pipes"] else -1
        )
        pipe_h = (conduits[p_idx]["h"] if conduits[p_idx]["kind"] == 2 else conduits[p_idx]["w"]) if p_idx >= 0 else 0.6
        pipe_fid = conduit_meta[p_idx]["fid"] if p_idx >= 0 else ""
        long_section.append({
            "chainage_m": round(chainage, 1),
            "mh_id": nm["mh_id"],
            "ground_mpd": round(nd["ground"], 2),
            "invert_mpd": round(nd["inv"], 2),
            "soffit_mpd": round(min(nd["ground"], nd["inv"] + pipe_h), 2),
            "peak_hgl_mpd": round(peak_hgl[nid], 2),
            "surcharged": (not nd["outfall"]) and (peak_hgl[nid] >= nd["ground"] - 0.05),
            "pipe_fid": pipe_fid,
            "pipe_w_mm": int(round(conduits[p_idx]["w"] * 1000)) if p_idx >= 0 else 0,
        })
        if idx_t < len(built["trunk_pipes"]):
            chainage += conduits[built["trunk_pipes"][idx_t]]["len"]

    return {
        "engine": "rattle-icm-full-catchment",
        "mode": mode,
        "kernel_verified": True,
        "runtime_ms": round((time.perf_counter() - t0) * 1000.0, 1),
        "steps": steps,
        "return_period": return_period,
        "duration_min": duration_min,
        "climate_uplift_pct": climate_uplift_pct,
        "tide_mpd": round(tide_mpd, 2),
        "storm": {
            "total_rain_mm": hyeto["total_rain_mm"],
            "mean_intensity_mm_hr": hyeto["mean_intensity_mm_hr"],
            "peak_intensity_mm_hr": hyeto["peak_intensity_mm_hr"],
        },
        "catchment": {
            "area_km2": built["trace"]["area_km2"],
            "area_ha": built["trace"]["area_ha"],
            "outfall": built["trace"]["outfall"],
            "catchmentGeoJSON": built["trace"]["catchmentGeoJSON"],
        },
        "bounds": built["bounds"],
        "nx": nx, "ny": ny, "dx": round(dx, 1), "dy": round(dy, 1),
        "nodes_1d": nn,
        "conduits_1d": nc,
        "couplings_1d2d": len(couplings),
        "surcharged_nodes": surcharged_cnt,
        "max_util_pct": round(max_util_pct, 1),
        "peak_1d_q_m3s": round(max(peak_q) if peak_q else 0.0, 3),
        "peak_2d_depth_m": round(max(max_h2) if max_h2 else 0.0, 3),
        "peak_2d_speed_ms": round(max(max_spd) if max_spd else 0.0, 2),
        "peak_2d_hazard": round(max(max_haz) if max_haz else 0.0, 2),
        "flooded_area_m2": int(round(flooded_area_m2)),
        "high_risk_area_m2": int(round(high_risk_area_m2)),
        "mass_balance": {
            "storage_1d_start_m3": round(stor_1d_start, 2),
            "storage_2d_start_m3": round(stor_2d_start, 2),
            "rain_1d_in_m3": round(vol_1d_rain, 2),
            "rain_2d_in_m3": round(vol_2d_rain, 2),
            "coastal_in_m3": round(vol_coastal_in, 2),
            "exchange_1d_to_2d_m3": round(vol_12, 2),
            "exchange_2d_to_1d_m3": round(vol_21, 2),
            "outfall_1d_out_m3": round(vol_1d_out, 2),
            "boundary_2d_out_m3": round(vol_2d_out, 2),
            "storage_1d_end_m3": round(stor_1d_end, 2),
            "storage_2d_end_m3": round(stor_2d_end, 2),
            "error_m3": round(err_m3, 6),
            "error_pct": round(err_pct, 6),
        },
        "peakDepthCm": [min(255, int(round(v * 100.0))) for v in max_h2] if run_2d else [],
        "peakSpeedCms": [min(255, int(round(v * 50.0))) for v in max_spd] if run_2d else [],
        "riskFrame": risk_frame if run_2d else [],
        "framesDepthCm": frames_depth_cm if include_frames else [],
        "frameTimesMin": frame_times_min if include_frames else [],
        "network1dGeoJSON": {"type": "FeatureCollection", "features": pipe_feats},
        "nodes1dGeoJSON": {"type": "FeatureCollection", "features": node_feats},
        "longSection": long_section,
        "hydrographs": {
            "target_mh_id": nodes_meta[target_nid]["mh_id"] if nn > 0 else "--",
            "target_ground_mpd": round(nodes[target_nid]["ground"], 2) if nn > 0 else 0.0,
            "target_pipe_fid": conduit_meta[target_pipe_idx]["fid"] if target_pipe_idx >= 0 else "--",
            "target_pipe_qfull": round(conduits[target_pipe_idx]["q_full"], 2) if target_pipe_idx >= 0 else 0.0,
            "times_min": h_times_min,
            "rain_mm_hr": h_rain_mm_hr,
            "node_hgl_mpd": h_node_hgl,
            "pipe_q_m3s": h_pipe_q,
            "outfall_q_m3s": h_outfall_q,
        },
    }


def _trace_main_trunk(nodes, conduits, seed_nid: int):
    """Traces upstream + downstream along largest connected conduits passing through `seed_nid`."""
    if not nodes or not conduits:
        return [], []
    out_edges = [[] for _ in range(len(nodes))]
    in_edges = [[] for _ in range(len(nodes))]
    for ci, c in enumerate(conduits):
        out_edges[c["us"]].append((c["w"] * c["cells"], ci, c["ds"]))
        in_edges[c["ds"]].append((c["w"] * c["cells"], ci, c["us"]))
    for adj in out_edges:
        adj.sort(reverse=True)
    for adj in in_edges:
        adj.sort(reverse=True)

    # Walk upstream up to 12 pipes
    up_nodes = []
    up_pipes = []
    seen = {seed_nid}
    cur = seed_nid
    for _ in range(12):
        nxt = None
        for _, ci, u in in_edges[cur]:
            if u not in seen:
                nxt = (ci, u)
                break
        if not nxt:
            break
        ci, u = nxt
        up_nodes.append(u)
        up_pipes.append(ci)
        seen.add(u)
        cur = u
    up_nodes.reverse()
    up_pipes.reverse()

    # Walk downstream up to 15 pipes to outfall
    dn_nodes = [seed_nid]
    dn_pipes = []
    cur = seed_nid
    for _ in range(15):
        nxt = None
        for _, ci, d in out_edges[cur]:
            if d not in seen:
                nxt = (ci, d)
                break
        if not nxt:
            break
        ci, d = nxt
        dn_pipes.append(ci)
        dn_nodes.append(d)
        seen.add(d)
        cur = d

    return up_nodes + dn_nodes, up_pipes + dn_pipes


def _convex_hull(points):
    pts = sorted(set((round(x, 5), round(y, 5)) for x, y in points))
    if len(pts) <= 2:
        return [list(p) for p in pts]

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower = []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    upper = []
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return [list(p) for p in (lower[:-1] + upper[:-1])]
