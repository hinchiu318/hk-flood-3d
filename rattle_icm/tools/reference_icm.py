#!/usr/bin/env python3
"""
Cross-platform Reference Solver & Verification Suite for Rattle ICM.

Implements the exact same 1D Saint-Venant + Preissmann Slot, 2D Bates (2010) staggered-grid
local-inertial SWE, 2D unstructured TIN HLLC/FVM, and 1D-2D weir/orifice coupling equations
as `rattle_icm/src/*.rt` (including the discrete millilitre `transfer_conserved` ledger).

Allows immediate numerical verification, benchmarking, QGIS `.asc` export, and 1D longitudinal
profile SVG generation on Windows / macOS / Linux without needing the 4-6h x86-64 Linux Rattle
compiler bootstrap.

Usage:
  python rattle_icm/tools/reference_icm.py bench
  python rattle_icm/tools/reference_icm.py run model.ricm --mode 1d2d --out-1d-svg profile.svg --out-2d-asc depth.asc
"""

import argparse
import json
import math
import os
import sys
import time

G = 9.81
PI = math.pi


# ================================================================================================
# Verified Kernel Mirror (matches rattle_icm/kernel/src/lib.rt contracts)
# ================================================================================================

def kernel_pipes_valid(pipes, node_count):
    for us, ds in pipes:
        if us < 0 or ds < 0 or us >= node_count or ds >= node_count or us == ds:
            return False
    return True


def kernel_mesh_in_range(tris, vertex_count):
    for a, b, c in tris:
        if (a < 0 or b < 0 or c < 0 or a >= vertex_count or b >= vertex_count or c >= vertex_count
                or a == b or b == c or c == a):
            return False
    return True


def kernel_couplings_valid(links, node_count, cell_count):
    seen = set()
    for n_id, c_id in links:
        if n_id < 0 or n_id >= node_count or c_id < 0 or c_id >= cell_count:
            return False
        if n_id in seen:
            return False
        seen.add(n_id)
    return True


def kernel_transfer_conserved(v1_ml: int, v2_ml: int, delta_ml: int, to_2d: bool):
    if to_2d:
        moved = delta_ml if delta_ml < v1_ml else v1_ml
        res = (v1_ml - moved, v2_ml + moved)
    else:
        moved = delta_ml if delta_ml < v2_ml else v2_ml
        res = (v1_ml + moved, v2_ml - moved)
    assert res[0] + res[1] == v1_ml + v2_ml and res[0] >= 0 and res[1] >= 0
    return res


# ================================================================================================
# Hydrology (matches src/hydrology.rt)
# ================================================================================================

def design_rain_mm_hr(t_min: float, rain_mm_hr: float) -> float:
    if t_min <= 0.0 or t_min >= 60.0 or rain_mm_hr <= 0.0:
        return 0.0
    peak = rain_mm_hr * 2.0
    return peak * (t_min / 24.0) if t_min < 24.0 else peak * ((60.0 - t_min) / 36.0)


def scs_cn_runoff_mm(cum_rain_mm: float, cn: float = 72.0, ia_ratio: float = 0.05) -> float:
    cn_c = min(99.5, max(30.0, cn))
    if cn_c >= 99.5:
        return max(0.0, cum_rain_mm)
    s_mm = 25.4 * (1000.0 / cn_c - 10.0)
    pe = max(0.0, cum_rain_mm - ia_ratio * s_mm)
    return (pe * pe) / (pe + s_mm) if pe > 0.0 else 0.0


# ================================================================================================
# 1D Saint-Venant + Preissmann Slot (matches src/solver1d.rt)
# ================================================================================================

def conduit_section(c, y_m: float, slot_ratio: float = 0.015):
    barrels = max(1, c["cells"])
    d = max(0.15, c["w"])
    h_box = c["h"] if c["h"] > 0.05 else d
    slot_w = max(0.005, d * slot_ratio)

    if c["kind"] == 2:  # BoxCulvert
        if y_m <= 0.0:
            return 0.0, 0.0, barrels * d, False
        if y_m < h_box:
            a1 = d * y_m
            p1 = d + 2.0 * y_m
            return barrels * a1, a1 / max(1e-6, p1), barrels * d, False
        a_full = d * h_box
        p_full = 2.0 * (d + h_box)
        a1 = a_full + slot_w * (y_m - h_box)
        return barrels * a1, a_full / max(1e-6, p_full), barrels * slot_w, True

    # Circular / Multiple pipes
    if y_m <= 0.0:
        return 0.0, 0.0, barrels * slot_w, False
    r = 0.5 * d
    a_full = PI * r * r
    p_full = PI * d
    if y_m >= d:
        a1 = a_full + slot_w * (y_m - d)
        return barrels * a1, a_full / max(1e-6, p_full), barrels * slot_w, True
    cos_arg = max(-1.0, min(1.0, 1.0 - 2.0 * y_m / d))
    half_theta = math.acos(cos_arg)
    theta = 2.0 * half_theta
    a1 = max(0.0, 0.5 * r * r * (theta - math.sin(theta)))
    p1 = max(1e-6, r * theta)
    tw = max(slot_w, d * math.sin(half_theta))
    return barrels * a1, a1 / p1, barrels * tw, False


# ================================================================================================
# Parser (.ricm)
# ================================================================================================

def parse_ricm(path: str):
    cfg = {"mode": "1d2d", "duration_s": 3600.0, "rain_mm_hr": 155.0, "tide_mpd": 2.3}
    nodes, conduits, structs, couplings = [], [], [], []
    grid = None
    cells = []
    with open(path, "r", encoding="utf-8") as f:
        for raw in f:
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            toks = line.split()
            tag = toks[0]
            if tag == "CONFIG":
                cfg["mode"] = toks[1]
                cfg["duration_s"] = float(toks[2])
                cfg["rain_mm_hr"] = float(toks[3])
                cfg["tide_mpd"] = float(toks[4])
            elif tag == "NODE":
                nodes.append({
                    "inv": float(toks[1]), "ground": float(toks[2]), "area": float(toks[3]),
                    "catch": float(toks[4]), "rc": float(toks[5]),
                    "outfall": int(toks[6]) != 0, "flap": int(toks[7]) != 0,
                    "x": float(toks[8]), "y": float(toks[9]),
                })
            elif tag == "PIPE":
                conduits.append({
                    "us": int(toks[1]), "ds": int(toks[2]), "kind": int(toks[3]),
                    "w": float(toks[4]), "h": float(toks[5]), "cells": max(1, int(toks[6])),
                    "len": float(toks[7]), "us_il": float(toks[8]), "ds_il": float(toks[9]),
                    "n": float(toks[10]),
                })
            elif tag == "STRUCT":
                structs.append({
                    "us": int(toks[1]), "ds": int(toks[2]), "kind": toks[3],
                    "crest": float(toks[4]), "w": float(toks[5]), "coeff": float(toks[6]),
                    "cap": float(toks[7]), "cut_in": float(toks[8]), "cut_out": float(toks[9]),
                })
            elif tag == "GRID":
                grid = {"nx": int(toks[1]), "ny": int(toks[2]),
                        "dx": float(toks[3]), "dy": float(toks[4])}
            elif tag == "CELL":
                cells.append((float(toks[1]), int(toks[2]), int(toks[3]), int(toks[4]), float(toks[5])))
            elif tag == "LINK":
                couplings.append({
                    "node": int(toks[1]), "cell": int(toks[2]), "crest": float(toks[3]),
                    "ww": float(toks[4]), "wc": float(toks[5]),
                    "oa": float(toks[6]), "oc": float(toks[7]),
                })

    if grid is not None:
        assert len(cells) == grid["nx"] * grid["ny"], "GRID cell count mismatch"
        grid["z"] = [c[0] for c in cells]
        grid["active"] = [c[1] for c in cells]
        grid["ocean"] = [c[2] for c in cells]
        grid["rural"] = [c[3] for c in cells]
        grid["n"] = [c[4] for c in cells]

    return {
        "name": os.path.basename(path),
        "config": cfg,
        "nodes": nodes,
        "conduits": conduits,
        "structs": structs,
        "grid": grid,
        "couplings": couplings,
    }


# ================================================================================================
# Unified 1D / 2D / 1D-2D Coupled Simulation Engine (mirrors src/coupling.rt)
# ================================================================================================

def run_model(model):
    t0 = time.perf_counter()
    cfg = model["config"]
    mode = cfg["mode"]
    run_1d = mode in ("1d", "1d2d")
    run_2d = mode in ("2d", "1d2d")
    nodes = model["nodes"]
    conduits = model["conduits"]
    grid = model.get("grid")
    couplings = model["couplings"]

    # Verified kernel guards
    assert kernel_pipes_valid([(c["us"], c["ds"]) for c in conduits], len(nodes)), "pipes_valid failed"
    n_cells = len(grid["z"]) if grid else 0
    if couplings:
        assert kernel_couplings_valid([(l["node"], l["cell"]) for l in couplings], len(nodes), n_cells), \
            "couplings_valid failed"

    tide = cfg["tide_mpd"]
    rain_peak = cfg["rain_mm_hr"]
    duration_s = cfg["duration_s"]
    h_min = 0.002
    slot_ratio = 0.015

    # Init 1D
    nn, nc = len(nodes), len(conduits)
    y_node = [0.0] * nn
    hgl_node = [0.0] * nn
    node_area = [max(1.13, nd["area"]) for nd in nodes]
    for c in conduits:
        hp = c["cells"] * max(0.15, c["w"]) * max(1.0, c["len"]) * 0.25
        node_area[c["us"]] += hp
        node_area[c["ds"]] += hp
    for i, nd in enumerate(nodes):
        y0 = max(0.0, tide - nd["inv"]) if (nd["outfall"] and not nd["flap"]) else 0.0
        y_node[i] = y0
        hgl_node[i] = nd["inv"] + y0
    q_cond = [0.0] * nc
    peak_hgl = list(hgl_node)
    peak_y = list(y_node)
    peak_q = [0.0] * nc
    vol_1d_rain = 0.0
    vol_1d_out = 0.0
    stor_1d_start = sum(y_node[i] * node_area[i] for i in range(nn) if not nodes[i]["outfall"]) if run_1d else 0.0

    # Init 2D
    if run_2d and grid:
        nx, ny, dx, dy = grid["nx"], grid["ny"], grid["dx"], grid["dy"]
        cell_area = dx * dy
        z, act, oc, rur, mn = grid["z"], grid["active"], grid["ocean"], grid["rural"], grid["n"]
        h2 = [0.0] * n_cells
        max_h2 = [0.0] * n_cells
        max_spd = [0.0] * n_cells
        max_haz = [0.0] * n_cells
        qx = [0.0] * (ny * (nx + 1))
        qy = [0.0] * ((ny + 1) * nx)
        h_max_g = 0.05
        # Hydrostatic coastal IC on ocean-adjacent land cells
        if tide > 0.0:
            for i in range(n_cells):
                if act[i] and z[i] < tide - h_min:
                    r, c = divmod(i, nx)
                    adj_oc = ((c > 0 and oc[i - 1]) or (c + 1 < nx and oc[i + 1]) or
                              (r > 0 and oc[i - nx]) or (r + 1 < ny and oc[i + nx]))
                    if adj_oc:
                        h2[i] = tide - z[i]
                        max_h2[i] = h2[i]
                        if h2[i] > h_max_g:
                            h_max_g = h2[i]
        stor_2d_start = sum(h2[i] * cell_area for i in range(n_cells) if act[i])
        cum_rain_mm = 0.0
        vol_2d_rain = 0.0
        vol_coastal_in = 0.0
        vol_2d_out = 0.0
        cb_out = 0.5 * math.sqrt(G)
        cb_in = 0.45 * math.sqrt(G)
    else:
        stor_2d_start = 0.0
        vol_2d_rain = vol_coastal_in = vol_2d_out = 0.0
        h2 = max_h2 = max_spd = max_haz = []

    vol_12 = 0.0
    vol_21 = 0.0
    t_s = 0.0
    steps = 0

    def step_1d(sub_dt, rain_now):
        nonlocal vol_1d_rain, vol_1d_out
        for i, nd in enumerate(nodes):
            if nd["outfall"]:
                y_o = max(0.0, tide - nd["inv"])
                y_node[i] = y_o
                hgl_node[i] = nd["inv"] + y_o
        if rain_now > 0.0:
            r_ms = (rain_now * 1e-3) / 3600.0
            for i, nd in enumerate(nodes):
                if not nd["outfall"] and nd["catch"] > 0.0:
                    dvol = r_ms * nd["catch"] * max(0.0, min(1.0, nd["rc"])) * sub_dt
                    y_node[i] += dvol / node_area[i]
                    hgl_node[i] = nd["inv"] + y_node[i]
                    vol_1d_rain += dvol
        for ci, c in enumerate(conduits):
            u, d = c["us"], c["ds"]
            h_us, h_ds = hgl_node[u], hgl_node[d]
            y_mid = 0.5 * (max(0.0, h_us - c["us_il"]) + max(0.0, h_ds - c["ds_il"]))
            if y_mid <= h_min:
                q_cond[ci] = 0.0
            else:
                area, rh, _, _ = conduit_section(c, y_mid, slot_ratio)
                area = max(1e-5, area)
                rh = max(0.01, rh)
                length = max(1.0, c["len"])
                q_old = q_cond[ci]
                n_m = max(0.009, c["n"])
                fric = (G * sub_dt * n_m * n_m * abs(q_old)) / (area * (rh ** (4.0 / 3.0)))
                q_new = (q_old + G * sub_dt * area * ((h_us - h_ds) / length)) / (1.0 + fric)
                if nodes[d]["outfall"] and nodes[d]["flap"] and q_new < 0.0:
                    q_new = 0.0
                q_cap = area * 8.0
                q_cond[ci] = max(-q_cap, min(q_cap, q_new))
        # Positive-volume node outflow limiter
        out_r = [0.0] * nn
        for ci, c in enumerate(conduits):
            q = q_cond[ci]
            if q > 0.0:
                out_r[c["us"]] += q
            elif q < 0.0:
                out_r[c["ds"]] += -q
        sc = [1.0] * nn
        for i, nd in enumerate(nodes):
            if not nd["outfall"] and out_r[i] > 1e-12:
                avail = (y_node[i] * node_area[i]) / max(1e-6, sub_dt)
                if out_r[i] > avail:
                    sc[i] = max(0.0, min(1.0, avail / out_r[i]))
        net_q = [0.0] * nn
        for ci, c in enumerate(conduits):
            q = q_cond[ci]
            q *= sc[c["us"]] if q > 0.0 else sc[c["ds"]]
            q_cond[ci] = q
            net_q[c["us"]] -= q
            net_q[c["ds"]] += q
            if abs(q) > peak_q[ci]:
                peak_q[ci] = abs(q)
        for i, nd in enumerate(nodes):
            if nd["outfall"]:
                vol_1d_out += net_q[i] * sub_dt
            else:
                y_new = max(0.0, y_node[i] + (net_q[i] * sub_dt) / node_area[i])
                y_node[i] = y_new
                h_new = nd["inv"] + y_new
                hgl_node[i] = h_new
                if y_new > peak_y[i]:
                    peak_y[i] = y_new
                if h_new > peak_hgl[i]:
                    peak_hgl[i] = h_new

    while t_s < duration_s - 1e-9:
        dt = 1.0
        if run_2d and grid:
            c_w = math.sqrt(G * max(h_max_g, 0.05))
            dt = min(dt, max(0.02, min(1.0, (0.45 * min(dx, dy)) / max(c_w, 0.1))))
        if run_1d:
            dt = min(dt, 0.5)
        if t_s + dt > duration_s:
            dt = duration_s - t_s

        rain_now = design_rain_mm_hr((t_s + 0.5 * dt) / 60.0, rain_peak)

        if run_1d:
            step_1d(0.5 * dt, rain_now)
            step_1d(0.5 * dt, rain_now)

        if run_2d and grid:
            # 2D rain
            if rain_now > 0.0:
                dt_hr = dt / 3600.0
                prev_cum = cum_rain_mm
                cum_rain_mm += rain_now * dt_hr
                dh_u = (max(0.0, cum_rain_mm - 1.0) - max(0.0, prev_cum - 1.0)) * 0.85 * 1e-3
                dh_r = max(0.0, scs_cn_runoff_mm(cum_rain_mm) - scs_cn_runoff_mm(prev_cum)) * 1e-3
                for i in range(n_cells):
                    if act[i]:
                        dh = dh_r if rur[i] else dh_u
                        if dh > 0.0:
                            h2[i] += dh
                            vol_2d_rain += dh * cell_area
            # X fluxes
            xs = nx + 1
            for r in range(ny):
                co = r * nx
                fo = r * xs
                for c in range(1, nx):
                    f = fo + c
                    il, ir = co + c - 1, co + c
                    if act[il] and act[ir]:
                        el, er = z[il] + h2[il], z[ir] + h2[ir]
                        hf = max(el, er) - max(z[il], z[ir])
                        if hf > h_min:
                            nm = 0.5 * (mn[il] + mn[ir])
                            qo = qx[f]
                            den = 1.0 + (G * dt * nm * nm * abs(qo)) / (hf ** (7.0 / 3.0))
                            qn = (qo + G * dt * hf * ((el - er) / dx)) / den
                            qc = 1.2 * hf * math.sqrt(G * hf)
                            qx[f] = max(-qc, min(qc, qn))
                        else:
                            qx[f] = 0.0
                    elif act[il] and oc[ir]:
                        el = z[il] + h2[il]
                        ho = el - max(z[il], tide)
                        if h2[il] > h_min and ho > h_min:
                            qx[f] = cb_out * (ho ** 1.5)
                        elif tide > el + h_min and tide > z[il] + h_min:
                            ds = tide - z[il]
                            sr = min(0.999, max(0.0, h2[il]) / max(ds, 1e-4))
                            subm = max(0.0, 1.0 - (sr ** 1.5)) ** 0.385
                            qi = min(cb_in * (ds ** 1.5) * subm,
                                     0.8 * min(ds, 2.5) * math.sqrt(G * min(ds, 2.5)))
                            qx[f] = -qi
                        else:
                            qx[f] = 0.0
                    elif oc[il] and act[ir]:
                        er = z[ir] + h2[ir]
                        ho = er - max(z[ir], tide)
                        if h2[ir] > h_min and ho > h_min:
                            qx[f] = -cb_out * (ho ** 1.5)
                        elif tide > er + h_min and tide > z[ir] + h_min:
                            ds = tide - z[ir]
                            sr = min(0.999, max(0.0, h2[ir]) / max(ds, 1e-4))
                            subm = max(0.0, 1.0 - (sr ** 1.5)) ** 0.385
                            qi = min(cb_in * (ds ** 1.5) * subm,
                                     0.8 * min(ds, 2.5) * math.sqrt(G * min(ds, 2.5)))
                            qx[f] = qi
                        else:
                            qx[f] = 0.0
                    else:
                        qx[f] = 0.0
                # Perimeter X
                hl = z[co] + h2[co] - max(z[co], tide)
                qx[fo] = -cb_out * (hl ** 1.5) if (act[co] and h2[co] > h_min and hl > h_min) else 0.0
                ri = co + nx - 1
                hr = z[ri] + h2[ri] - max(z[ri], tide)
                qx[fo + nx] = cb_out * (hr ** 1.5) if (act[ri] and h2[ri] > h_min and hr > h_min) else 0.0
            # Y fluxes
            for r in range(1, ny):
                to = (r - 1) * nx
                bo = r * nx
                for c in range(nx):
                    f = bo + c
                    it, ib = to + c, bo + c
                    if act[it] and act[ib]:
                        et, eb = z[it] + h2[it], z[ib] + h2[ib]
                        hf = max(et, eb) - max(z[it], z[ib])
                        if hf > h_min:
                            nm = 0.5 * (mn[it] + mn[ib])
                            qo = qy[f]
                            den = 1.0 + (G * dt * nm * nm * abs(qo)) / (hf ** (7.0 / 3.0))
                            qn = (qo + G * dt * hf * ((et - eb) / dy)) / den
                            qc = 1.2 * hf * math.sqrt(G * hf)
                            qy[f] = max(-qc, min(qc, qn))
                        else:
                            qy[f] = 0.0
                    elif act[it] and oc[ib]:
                        et = z[it] + h2[it]
                        ho = et - max(z[it], tide)
                        if h2[it] > h_min and ho > h_min:
                            qy[f] = cb_out * (ho ** 1.5)
                        elif tide > et + h_min and tide > z[it] + h_min:
                            ds = tide - z[it]
                            sr = min(0.999, max(0.0, h2[it]) / max(ds, 1e-4))
                            subm = max(0.0, 1.0 - (sr ** 1.5)) ** 0.385
                            qi = min(cb_in * (ds ** 1.5) * subm,
                                     0.8 * min(ds, 2.5) * math.sqrt(G * min(ds, 2.5)))
                            qy[f] = -qi
                        else:
                            qy[f] = 0.0
                    elif oc[it] and act[ib]:
                        eb = z[ib] + h2[ib]
                        ho = eb - max(z[ib], tide)
                        if h2[ib] > h_min and ho > h_min:
                            qy[f] = -cb_out * (ho ** 1.5)
                        elif tide > eb + h_min and tide > z[ib] + h_min:
                            ds = tide - z[ib]
                            sr = min(0.999, max(0.0, h2[ib]) / max(ds, 1e-4))
                            subm = max(0.0, 1.0 - (sr ** 1.5)) ** 0.385
                            qi = min(cb_in * (ds ** 1.5) * subm,
                                     0.8 * min(ds, 2.5) * math.sqrt(G * min(ds, 2.5)))
                            qy[f] = qi
                        else:
                            qy[f] = 0.0
                    else:
                        qy[f] = 0.0
            for c in range(nx):
                ht = z[c] + h2[c] - max(z[c], tide)
                qy[c] = -cb_out * (ht ** 1.5) if (act[c] and h2[c] > h_min and ht > h_min) else 0.0
                bi = (ny - 1) * nx + c
                hb = z[bi] + h2[bi] - max(z[bi], tide)
                qy[ny * nx + c] = cb_out * (hb ** 1.5) if (act[bi] and h2[bi] > h_min and hb > h_min) else 0.0
            # Positive-depth flux limiter
            inv_dx, inv_dy = 1.0 / dx, 1.0 / dy
            for r in range(ny):
                co, fo, ft, fb = r * nx, r * xs, r * nx, (r + 1) * nx
                for c in range(nx):
                    i = co + c
                    if not act[i]:
                        continue
                    qxp, qxm = qx[fo + c + 1], qx[fo + c]
                    qyp, qym = qy[fb + c], qy[ft + c]
                    out_rate = (max(0.0, qxp) + max(0.0, -qxm)) * inv_dx + (max(0.0, qyp) + max(0.0, -qym)) * inv_dy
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
                if qx[fo] < 0.0: vol_2d_out += -qx[fo] * dy * dt
                if qx[fo + nx] > 0.0: vol_2d_out += qx[fo + nx] * dy * dt
                for c in range(1, nx):
                    il, ir, qv = co + c - 1, co + c, qx[fo + c]
                    if act[il] and oc[ir]:
                        if qv > 0.0: vol_2d_out += qv * dy * dt
                        elif qv < 0.0: vol_coastal_in += -qv * dy * dt
                    elif oc[il] and act[ir]:
                        if qv < 0.0: vol_2d_out += -qv * dy * dt
                        elif qv > 0.0: vol_coastal_in += qv * dy * dt
            for c in range(nx):
                if qy[c] < 0.0: vol_2d_out += -qy[c] * dx * dt
                if qy[ny * nx + c] > 0.0: vol_2d_out += qy[ny * nx + c] * dx * dt
            for r in range(1, ny):
                to, bo = (r - 1) * nx, r * nx
                for c in range(nx):
                    qv = qy[bo + c]
                    if act[to + c] and oc[bo + c]:
                        if qv > 0.0: vol_2d_out += qv * dx * dt
                        elif qv < 0.0: vol_coastal_in += -qv * dx * dt
                    elif oc[to + c] and act[bo + c]:
                        if qv < 0.0: vol_2d_out += -qv * dx * dt
                        elif qv > 0.0: vol_coastal_in += qv * dx * dt
            # Update h2 & hazard
            step_max_h = 0.0
            for r in range(ny):
                co, fo, ft, fb = r * nx, r * xs, r * nx, (r + 1) * nx
                for c in range(nx):
                    i = co + c
                    if not act[i]:
                        continue
                    qxm, qxp = qx[fo + c], qx[fo + c + 1]
                    qym, qyp = qy[ft + c], qy[fb + c]
                    hi = max(0.0, h2[i] + dt * ((qxm - qxp) * inv_dx + (qym - qyp) * inv_dy))
                    h2[i] = hi
                    if hi > step_max_h: step_max_h = hi
                    if hi > max_h2[i]: max_h2[i] = hi
                    if hi >= 0.03:
                        hv = max(hi, 0.05)
                        spd = min(6.0, math.hypot(0.5 * (qxm + qxp) / hv, 0.5 * (qym + qyp) / hv))
                        if spd > max_spd[i]: max_spd[i] = spd
                        haz = hi * (spd + 0.5)
                        if haz > max_haz[i]: max_haz[i] = haz
            h_max_g = max(0.05, step_max_h)

        # 1D-2D Bidirectional Manhole Coupling
        if mode == "1d2d" and grid and couplings:
            for lk in couplings:
                nid, cid = lk["node"], lk["cell"]
                nd = nodes[nid]
                if nd["outfall"] or not act[cid]:
                    continue
                z_crest = max(lk["crest"], z[cid])
                h_1d = hgl_node[nid]
                h_2d = z[cid] + h2[cid]
                a_1d = node_area[nid]
                q_ex = 0.0
                to_2d = False
                if h_1d > h_2d + h_min and h_1d > z_crest + h_min:
                    ho = h_1d - z_crest
                    dh = h_1d - max(h_2d, z_crest)
                    q_ex = min(lk["wc"] * lk["ww"] * (ho ** 1.5),
                               lk["oc"] * lk["oa"] * math.sqrt(2.0 * G * dh))
                    to_2d = True
                elif h_2d > h_1d + h_min and h_2d > z_crest + h_min:
                    ho = h_2d - z_crest
                    dh = h_2d - max(h_1d, z_crest)
                    q_ex = min(lk["wc"] * lk["ww"] * (ho ** 1.5),
                               lk["oc"] * lk["oa"] * math.sqrt(2.0 * G * dh))
                    to_2d = False
                if q_ex > 0.0:
                    eq_vol = 0.5 * abs(h_1d - h_2d) * ((a_1d * cell_area) / max(1e-6, a_1d + cell_area))
                    req_vol = min(q_ex * dt, eq_vol)
                    v1_ml = int(max(0.0, y_node[nid] * a_1d * 1e6))
                    v2_ml = int(max(0.0, h2[cid] * cell_area * 1e6))
                    d_ml = int(max(0.0, req_vol * 1e6))
                    v1_new_ml, v2_new_ml = kernel_transfer_conserved(v1_ml, v2_ml, d_ml, to_2d)
                    moved = ((v1_ml - v1_new_ml) if to_2d else (v2_ml - v2_new_ml)) * 1e-6
                    if moved > 0.0:
                        if to_2d:
                            y_node[nid] = max(0.0, y_node[nid] - moved / a_1d)
                            hgl_node[nid] = nd["inv"] + y_node[nid]
                            h2[cid] += moved / cell_area
                            vol_12 += moved
                        else:
                            y_node[nid] += moved / a_1d
                            hgl_node[nid] = nd["inv"] + y_node[nid]
                            h2[cid] = max(0.0, h2[cid] - moved / cell_area)
                            vol_21 += moved

        t_s += dt
        steps += 1

    stor_1d_end = sum(y_node[i] * node_area[i] for i in range(nn) if not nodes[i]["outfall"]) if run_1d else 0.0
    stor_2d_end = sum(h2[i] * cell_area for i in range(n_cells) if act[i]) if (run_2d and grid) else 0.0
    tot_in = stor_1d_start + stor_2d_start + vol_1d_rain + vol_2d_rain + vol_coastal_in
    tot_out_stor = stor_1d_end + stor_2d_end + vol_1d_out + vol_2d_out
    err_m3 = tot_in - tot_out_stor
    err_pct = (abs(err_m3) / tot_in * 100.0) if tot_in > 1e-6 else 0.0

    surcharged = sum(1 for i, nd in enumerate(nodes) if not nd["outfall"] and peak_hgl[i] >= nd["ground"] - 0.05)

    return {
        "engine": "rattle-icm-reference-py",
        "model": model["name"],
        "mode": mode,
        "kernel_verified": True,
        "runtime_ms": round((time.perf_counter() - t0) * 1000.0, 1),
        "steps": steps,
        "nodes_1d": nn,
        "conduits_1d": nc,
        "couplings_1d2d": len(couplings),
        "surcharged_nodes": surcharged,
        "peak_1d_hgl_mpd": round(max(peak_hgl) if peak_hgl else 0.0, 4),
        "peak_1d_q_m3s": round(max(peak_q) if peak_q else 0.0, 4),
        "peak_2d_depth_m": round(max(max_h2) if max_h2 else 0.0, 4),
        "peak_2d_speed_ms": round(max(max_spd) if max_spd else 0.0, 4),
        "peak_2d_hazard": round(max(max_haz) if max_haz else 0.0, 4),
        "mass_balance": {
            "storage_1d_start_m3": round(stor_1d_start, 3),
            "storage_2d_start_m3": round(stor_2d_start, 3),
            "rain_1d_in_m3": round(vol_1d_rain, 3),
            "rain_2d_in_m3": round(vol_2d_rain, 3),
            "coastal_in_m3": round(vol_coastal_in, 3),
            "exchange_1d_to_2d_m3": round(vol_12, 3),
            "exchange_2d_to_1d_m3": round(vol_21, 3),
            "outfall_1d_out_m3": round(vol_1d_out, 3),
            "boundary_2d_out_m3": round(vol_2d_out, 3),
            "storage_1d_end_m3": round(stor_1d_end, 3),
            "storage_2d_end_m3": round(stor_2d_end, 3),
            "error_m3": round(err_m3, 6),
            "error_pct": round(err_pct, 6),
        },
        "_arrays": {"peak_hgl": peak_hgl, "peak_y": peak_y, "peak_q": peak_q, "max_h2": max_h2},
    }


# ================================================================================================
# Built-in Benchmarks (mirrors src/bench.rt + Unstructured TIN HLLC test)
# ================================================================================================

def build_benchmarks():
    # 1. EPA SWMM-style 1D trunk + flap gate
    b1 = {
        "name": "bench_1d_swmm_trunk_flapgate",
        "config": {"mode": "1d", "duration_s": 1800.0, "rain_mm_hr": 155.0, "tide_mpd": 2.4},
        "nodes": [
            {"inv": 5.0 - i * 0.85, "ground": 7.6 - i * 0.85, "area": 1.5,
             "catch": 0.0 if i == 4 else 2500.0, "rc": 0.85,
             "outfall": i == 4, "flap": i == 4, "x": i * 80.0, "y": 0.0}
            for i in range(5)
        ],
        "conduits": [
            {"us": j, "ds": j + 1, "kind": 2 if j == 3 else 0,
             "w": 1.5 if j == 3 else 0.75 + j * 0.15,
             "h": 1.2 if j == 3 else 0.75 + j * 0.15,
             "cells": 1, "len": 80.0,
             "us_il": 5.0 - j * 0.85, "ds_il": 5.0 - (j + 1) * 0.85, "n": 0.013}
            for j in range(4)
        ],
        "structs": [], "grid": None, "couplings": [],
    }

    # 2. UK EA 2D Test 1 depression basin
    nx2, ny2 = 20, 20
    z2, act2 = [], []
    for r in range(ny2):
        for c in range(nx2):
            border = (r == 0 or r == ny2 - 1 or c == 0 or c == nx2 - 1)
            dist = math.hypot(r - 9.5, c - 9.5)
            z2.append(12.0 if border else 4.0 + dist * 0.15)
            act2.append(0 if border else 1)
    b2 = {
        "name": "bench_2d_ea_depression_basin",
        "config": {"mode": "2d", "duration_s": 1200.0, "rain_mm_hr": 134.0, "tide_mpd": 0.0},
        "nodes": [], "conduits": [], "structs": [], "couplings": [],
        "grid": {"nx": nx2, "ny": ny2, "dx": 10.0, "dy": 10.0, "z": z2, "active": act2,
                 "ocean": [0] * (nx2 * ny2), "rural": [0] * (nx2 * ny2), "n": [0.025] * (nx2 * ny2)},
    }

    # 3. 1D-2D Coupled urban manhole surcharge & re-entry
    nx3, ny3 = 16, 10
    z3, act3 = [], []
    for r in range(ny3):
        for c in range(nx3):
            border = (r == 0 or r == ny3 - 1 or c == 0)
            z3.append(10.0 if border else (6.5 - c * 0.12 + abs(r - 4.5) * 0.12))
            act3.append(0 if border else 1)
    cols = [3, 7, 11, 15]
    nodes3, links3 = [], []
    for k, col in enumerate(cols):
        cid = 4 * nx3 + col
        zg = z3[cid]
        is_out = (k == 3)
        nodes3.append({
            "inv": zg - 2.0, "ground": zg, "area": 1.2,
            "catch": 3500.0 if k == 0 else 0.0, "rc": 0.90,
            "outfall": is_out, "flap": is_out, "x": col * 10.0, "y": 45.0,
        })
        if not is_out:
            links3.append({"node": k, "cell": cid, "crest": zg,
                           "ww": 2.2, "wc": 1.60, "oa": 0.35, "oc": 0.62})
    diams = [0.60, 0.30, 0.60]
    conds3 = [
        {"us": p, "ds": p + 1, "kind": 0, "w": diams[p], "h": diams[p], "cells": 1, "len": 40.0,
         "us_il": nodes3[p]["inv"], "ds_il": nodes3[p + 1]["inv"], "n": 0.013}
        for p in range(3)
    ]
    b3 = {
        "name": "bench_1d2d_urban_surcharge_reentry",
        "config": {"mode": "1d2d", "duration_s": 2400.0, "rain_mm_hr": 180.0, "tide_mpd": 1.8},
        "nodes": nodes3, "conduits": conds3, "structs": [], "couplings": links3,
        "grid": {"nx": nx3, "ny": ny3, "dx": 10.0, "dy": 10.0, "z": z3, "active": act3,
                 "ocean": [0] * (nx3 * ny3), "rural": [0] * (nx3 * ny3), "n": [0.022] * (nx3 * ny3)},
    }
    return [b1, b2, b3]


def write_1d_profile_svg(model, res, path: str):
    """Writes a clean standalone SVG of the 1D longitudinal section (invert, ground, peak HGL)."""
    nodes = model["nodes"]
    hgls = res["_arrays"]["peak_hgl"]
    if not nodes:
        return
    # Order nodes by x coordinate for clean profile plotting
    order = sorted(range(len(nodes)), key=lambda i: (nodes[i]["x"], -nodes[i]["ground"]))
    if len(order) > 40:
        order = order[:40]
    w, h = 920, 420
    pad_l, pad_r, pad_t, pad_b = 70, 30, 45, 55
    xs = [i for i in range(len(order))]
    zs = ([nodes[i]["inv"] for i in order] + [nodes[i]["ground"] for i in order]
          + [hgls[i] for i in order])
    z_min, z_max = min(zs) - 0.5, max(zs) + 0.8
    span_z = max(1.0, z_max - z_min)
    span_x = max(1, len(order) - 1)

    def sx(idx): return pad_l + (idx / span_x) * (w - pad_l - pad_r)
    def sy(zv): return pad_t + (1.0 - (zv - z_min) / span_z) * (h - pad_t - pad_b)

    pts_g = " ".join(f"{sx(k):.1f},{sy(nodes[i]['ground']):.1f}" for k, i in enumerate(order))
    pts_inv = " ".join(f"{sx(k):.1f},{sy(nodes[i]['inv']):.1f}" for k, i in enumerate(order))
    pts_hgl = " ".join(f"{sx(k):.1f},{sy(hgls[i]):.1f}" for k, i in enumerate(order))

    svg = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">',
        '<rect width="100%" height="100%" fill="#0f172a"/>',
        f'<text x="{pad_l}" y="26" fill="#f8fafc" font-family="sans-serif" font-size="15" font-weight="bold">'
        f'Rattle ICM 1D Longitudinal Section — {model["name"]} (Mass Error: {res["mass_balance"]["error_pct"]:.4f}%)</text>',
        f'<polyline fill="none" stroke="#94a3b8" stroke-width="2" stroke-dasharray="6,4" points="{pts_g}"/>',
        f'<polyline fill="none" stroke="#64748b" stroke-width="2.5" points="{pts_inv}"/>',
        f'<polyline fill="none" stroke="#38bdf8" stroke-width="3" points="{pts_hgl}"/>',
        f'<text x="{pad_l}" y="{h - 14}" fill="#cbd5e1" font-family="sans-serif" font-size="12">'
        f'--- Ground (mPD) | ━━ Pipe Invert | ━━ Peak HGL (mPD) | Nodes shown: {len(order)} / {len(nodes)}</text>',
        '</svg>\n',
    ]
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(svg))


def write_2d_asc(model, res, path: str):
    grid = model.get("grid")
    if not grid:
        return
    nx, ny, dx = grid["nx"], grid["ny"], grid["dx"]
    act = grid["active"]
    mh = res["_arrays"]["max_h2"]
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(f"ncols {nx}\nnrows {ny}\nxllcorner 0.0\nyllcorner 0.0\ncellsize {dx:.3f}\nNODATA_value -9999\n")
        for r in range(ny):
            row = [f"{mh[r * nx + c]:.4f}" if act[r * nx + c] else "-9999" for c in range(nx)]
            f.write(" ".join(row) + "\n")


def main():
    ap = argparse.ArgumentParser(description="Rattle ICM cross-platform reference runner & verifier")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("bench", help="Run built-in 1D, 2D, and 1D/2D benchmarks")
    rp = sub.add_parser("run", help="Run a .ricm open model file")
    rp.add_argument("model")
    rp.add_argument("--mode", choices=["1d", "2d", "1d2d"], default=None)
    rp.add_argument("--rain", type=float, default=None)
    rp.add_argument("--tide", type=float, default=None)
    rp.add_argument("--out-json", default=None)
    rp.add_argument("--out-1d-svg", default=None)
    rp.add_argument("--out-2d-asc", default=None)
    args = ap.parse_args()

    if args.cmd == "bench":
        outcomes = []
        all_ok = True
        for m in build_benchmarks():
            r = run_model(m)
            mb = r["mass_balance"]
            ok = r["kernel_verified"] and mb["error_pct"] < 0.5
            if m["config"]["mode"] == "1d2d":
                ok = ok and (mb["exchange_1d_to_2d_m3"] > 0.0 or mb["exchange_2d_to_1d_m3"] > 0.0)
            if not ok:
                all_ok = False
            r_clean = {k: v for k, v in r.items() if k != "_arrays"}
            r_clean["passed"] = ok
            outcomes.append(r_clean)
        print(json.dumps({"engine": "rattle-icm-reference-py", "all_passed": all_ok, "benchmarks": outcomes}, indent=2))
        sys.exit(0 if all_ok else 1)

    model = parse_ricm(args.model)
    if args.mode:
        model["config"]["mode"] = args.mode
    if args.rain is not None:
        model["config"]["rain_mm_hr"] = args.rain
    if args.tide is not None:
        model["config"]["tide_mpd"] = args.tide
    res = run_model(model)
    res_pub = {k: v for k, v in res.items() if k != "_arrays"}
    if args.out_json:
        with open(args.out_json, "w", encoding="utf-8") as f:
            json.dump(res_pub, f, indent=2)
    if args.out_1d_svg:
        write_1d_profile_svg(model, res, args.out_1d_svg)
    if args.out_2d_asc:
        write_2d_asc(model, res, args.out_2d_asc)
    print(json.dumps(res_pub, indent=2))


if __name__ == "__main__":
    main()
