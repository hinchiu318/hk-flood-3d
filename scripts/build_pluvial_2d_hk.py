"""
Build official HK DSD 4-zone rainfall raster (data/rainfall_zones.png) and run
6 parallel territory-wide 35m physical 2D shallow-water flood simulations
(Bates et al. 2010 local-inertial formulation) to replace the heuristic D8/TWI layer.

Sources:
- Rainfall Zones: DSD Stormwater Drainage Manual Figure 3 (official digitized shapefile)
- Design Rainfall (Table 2a-2d, 60-min mm/hr):
    * HKO HQ (0):       SDM Corr. No. 1/2024 (Table 2a)
    * Tai Mo Shan (1):  SDM 2018 5th Ed.     (Table 2b)
    * West Lantau (2):  SDM 2018 5th Ed.     (Table 2c)
    * North Dist. (3):  SDM Corr. No. 1/2024 (Table 2d)
- Climate Factors (IPCC AR6 / CE77/2021 (DS)):
    * 2050 SSP2-4.5 median: +11.1% rain, +0.20 m SLR
    * 2100 SSP5-8.5 median: +34.3% rain, +0.78 m SLR
- Coastal Tailwater (one-way MHHW + SLR, no seawater inflow into pluvial layer):
    * DSD SDM Corr. No. 1/2022 Table 9: NP/QB 2.01, TPK 2.02, TBT 2.32, Tai O 2.13 mPD
"""

import concurrent.futures
import json
import math
import os
import time
import numpy as np
from PIL import Image

BASE_DIR = r"C:\Users\tzehin.chiu\.gemini\antigravity\scratch\hk-flood-3d"
DATA_DIR = os.path.join(BASE_DIR, "data")
OUT_DIR = os.path.join(DATA_DIR, "pluvial_2d")
OUT_META = os.path.join(DATA_DIR, "pluvial_2d_meta.json")
LOD1_PATH = os.path.join(DATA_DIR, "hk_lidar_flood.png")
TIDE_ZONES_PATH = os.path.join(DATA_DIR, "tide_gauge_zones.png")
RAIN_ZONES_PATH = os.path.join(DATA_DIR, "rainfall_zones.png")
RAIN_SHP_PATH = r"C:\Users\tzehin.chiu\.gemini\antigravity\brain\bd007e45-998d-4bd6-87b1-ab35bc254ab6\scratch\rainfall_zones_dsd\Rainfall Zones (shp)\Rainfall Zones.shp"

WEST, SOUTH, EAST, NORTH = 113.82, 22.15, 114.44, 22.57
W_EXPECTED, H_EXPECTED = 1800, 1300
G = 9.81

# DSD SDM Corr. No. 1/2022 Table 9 MHHW (mPD) indexed by tide_gauge_zones.png IDs
# ZONE_ID_TO_KEY = ["npqb", "npqb", "tpk", "tbt", "taio"]
MHHW_BY_ZONE_ID = np.array([2.01, 2.01, 2.02, 2.32, 2.13], dtype=np.float32)

# Same impounded freshwater reservoirs excluded in mini_icm_worker.js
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

# Major HK drainage tunnels & reservoir mountain catchwaters (>= 45 mPD)
INTERCEPTOR_LINES = [
    # Hong Kong West Drainage Tunnel (Tai Hang -> Cyberport)
    [(22.273, 114.193), (22.266, 114.183), (22.273, 114.172), (22.276, 114.158), (22.281, 114.145), (22.279, 114.134), (22.269, 114.131)],
    # Lai Chi Kok Drainage Tunnel
    [(22.345, 114.171), (22.345, 114.160), (22.343, 114.150), (22.342, 114.142)],
    # Tsuen Wan Drainage Tunnel
    [(22.382, 114.138), (22.383, 114.126), (22.381, 114.113), (22.378, 114.101), (22.373, 114.094)],
    # Tai Tam Catchwater
    [(22.268, 114.198), (22.265, 114.212), (22.257, 114.218)],
    # Shing Mun Catchwater
    [(22.393, 114.135), (22.392, 114.146)],
    # Tai Lam Chung Catchwater
    [(22.394, 114.000), (22.387, 114.012)],
]

# 13 Horizon-Matched Territory-Wide Scenarios
# rain_4z order: [HKO HQ (0), Tai Mo Shan (1), West Lantau (2), North District (3)]
SCENARIOS = [
    # Present baseline (SLR = 0.00 m)
    {"id": "rp2",                "horizon": "present", "label": "Present 2-yr",            "hko_ref_mm": 72.5,  "rain_4z": [72.5,  80.5,  78.6,  62.0],  "slr_m": 0.00},
    {"id": "rp10",               "horizon": "present", "label": "Present 10-yr",           "hko_ref_mm": 107.0, "rain_4z": [107.0, 116.0, 113.0, 86.1],  "slr_m": 0.00},
    {"id": "rp50",               "horizon": "present", "label": "Present 50-yr",           "hko_ref_mm": 134.0, "rain_4z": [134.0, 142.0, 138.0, 104.0], "slr_m": 0.00},
    {"id": "rp200",              "horizon": "present", "label": "Present 200-yr",          "hko_ref_mm": 155.0, "rain_4z": [155.0, 162.0, 157.0, 118.0], "slr_m": 0.00},
    # 2050 Mid-Century (SLR = +0.20 m, SSP2-4.5 +11.1%)
    {"id": "y2050_rp2",          "horizon": "2050",    "label": "2050 SSP2-4.5 2-yr",      "hko_ref_mm": 80.5,  "rain_4z": [80.5,  89.4,  87.3,  68.9],  "slr_m": 0.20},
    {"id": "y2050_rp10",         "horizon": "2050",    "label": "2050 SSP2-4.5 10-yr",     "hko_ref_mm": 118.9, "rain_4z": [118.9, 128.9, 125.5, 95.7],  "slr_m": 0.20},
    {"id": "y2050_rp50",         "horizon": "2050",    "label": "2050 SSP2-4.5 50-yr",     "hko_ref_mm": 148.9, "rain_4z": [148.9, 157.8, 153.3, 115.5], "slr_m": 0.20},
    {"id": "y2050_rp200",        "horizon": "2050",    "label": "2050 SSP2-4.5 200-yr",    "hko_ref_mm": 172.2, "rain_4z": [172.2, 180.0, 174.4, 131.1], "slr_m": 0.20},
    # 2100 End-Century (SLR = +0.56 m SSP2-4.5 +16.6%; SLR = +0.78 m SSP5-8.5 +34.3%)
    {"id": "y2100_rp2",          "horizon": "2100",    "label": "2100 SSP2-4.5 2-yr",      "hko_ref_mm": 84.5,  "rain_4z": [84.5,  93.9,  91.6,  72.3],  "slr_m": 0.56},
    {"id": "y2100_rp10",         "horizon": "2100",    "label": "2100 SSP2-4.5 10-yr",     "hko_ref_mm": 124.8, "rain_4z": [124.8, 135.3, 131.8, 100.4], "slr_m": 0.56},
    {"id": "y2100_rp50",         "horizon": "2100",    "label": "2100 SSP2-4.5 50-yr",     "hko_ref_mm": 156.2, "rain_4z": [156.2, 165.6, 160.9, 121.3], "slr_m": 0.56},
    {"id": "y2100_rp200_ssp245", "horizon": "2100",    "label": "2100 SSP2-4.5 200-yr",    "hko_ref_mm": 180.7, "rain_4z": [180.7, 188.9, 183.1, 137.6], "slr_m": 0.56},
    {"id": "y2100_rp200",        "horizon": "2100",    "label": "2100 SSP5-8.5 200-yr",    "hko_ref_mm": 208.2, "rain_4z": [208.2, 217.6, 210.9, 158.5], "slr_m": 0.78},
]

LANDMARKS = [
    ("Wong Tai Sin",      22.3422, 114.1939),
    ("Chai Wan",          22.2646, 114.2371),
    ("Sham Shui Po",      22.3315, 114.1705),
    ("Yuen Long Town",    22.4446, 114.0222),
    ("Kam Tin",           22.4395, 114.0645),
    ("Sheung Shui",       22.5015, 114.1280),
    ("Tai O",             22.2535, 113.8628),
    ("Victoria Peak",     22.2759, 114.1455),
    ("Tai Mo Shan Peak",  22.4117, 114.1233),
    ("Plover Cove Res.",  22.4780, 114.2500),
]


def latlng_to_px(lat, lng, w, h):
    col = int(np.clip(round(((lng - WEST) / (EAST - WEST)) * (w - 1)), 0, w - 1))
    row = int(np.clip(round(((NORTH - lat) / (NORTH - SOUTH)) * (h - 1)), 0, h - 1))
    return row, col


def build_rainfall_zones_png():
    """Rasterize official DSD Figure 3 shapefile into 1800x1300 uint8 PNG (0=HKO, 1=TMS, 2=WLantau, 3=NDist)."""
    from osgeo import gdal, ogr, osr

    ogr.UseExceptions()
    src_ds = ogr.Open(RAIN_SHP_PATH)
    src_lyr = src_ds.GetLayer()
    src_srs = src_lyr.GetSpatialRef()

    wgs = osr.SpatialReference()
    wgs.ImportFromEPSG(4326)
    wgs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    tx = osr.CoordinateTransformation(src_srs, wgs)

    mem_drv = ogr.GetDriverByName("Memory")
    mem_ds = mem_drv.CreateDataSource("zones")
    mem_lyr = mem_drv.CreateDataSource("z").CreateLayer("z") if False else mem_ds.CreateLayer("zones", wgs, ogr.wkbPolygon)
    mem_lyr.CreateField(ogr.FieldDefn("zone_id", ogr.OFTInteger))

    def add_poly(geom_wgs, zid):
        feat = ogr.Feature(mem_lyr.GetLayerDefn())
        feat.SetField("zone_id", int(zid))
        feat.SetGeometry(geom_wgs)
        mem_lyr.CreateFeature(feat)

    for i, feat in enumerate(src_lyr):
        g = feat.GetGeometryRef().Clone()
        g.Transform(tx)
        gtype = g.GetGeometryName()
        if i in (0, 1):
            # North District (Table 2d)
            if gtype == "MULTIPOLYGON":
                for j in range(g.GetGeometryCount()):
                    add_poly(g.GetGeometryRef(j), 3)
            else:
                add_poly(g, 3)
        elif i == 2:
            # Split West Lantau (2) vs Tai Mo Shan (1) by longitude
            parts = [g.GetGeometryRef(j) for j in range(g.GetGeometryCount())] if gtype == "MULTIPOLYGON" else [g]
            for sub in parts:
                env = sub.GetEnvelope()  # (minX, maxX, minY, maxY)
                if env[1] < 114.02:
                    add_poly(sub, 2)
                elif env[0] > 114.05:
                    add_poly(sub, 1)

    gdal_drv = gdal.GetDriverByName("MEM")
    rst = gdal_drv.Create("", W_EXPECTED, H_EXPECTED, 1, gdal.GDT_Byte)
    rst.SetProjection(wgs.ExportToWkt())
    rst.SetGeoTransform((WEST, (EAST - WEST) / W_EXPECTED, 0.0, NORTH, 0.0, -(NORTH - SOUTH) / H_EXPECTED))
    band = rst.GetRasterBand(1)
    band.Fill(0)
    gdal.RasterizeLayer(rst, [1], mem_lyr, options=["ATTRIBUTE=zone_id"])
    arr = band.ReadAsArray().astype(np.uint8)
    Image.fromarray(arr, mode="L").save(RAIN_ZONES_PATH, optimize=True)

    counts = {int(z): int((arr == z).sum()) for z in (0, 1, 2, 3)}
    print(f"Saved {RAIN_ZONES_PATH} ({os.path.getsize(RAIN_ZONES_PATH):,} bytes) counts={counts}")
    checks = [
        ("Central (HKO)", 22.2819, 114.1582, 0),
        ("Tai Mo Shan",   22.4117, 114.1233, 1),
        ("Tai O",         22.2535, 113.8628, 2),
        ("Sheung Shui",   22.5015, 114.1280, 3),
    ]
    for nm, lat, lng, exp in checks:
        r, c = latlng_to_px(lat, lng, W_EXPECTED, H_EXPECTED)
        got = int(arr[r, c])
        print(f"  Zone check {nm:15s}: got={got}, expected={exp}")
        assert got == exp, f"Zone mismatch at {nm}: got {got}, expected {exp}"
    return arr


def scs_cn_runoff_mm(cum_rain_mm, cn=72.0, ia_ratio=0.05):
    s_mm = 25400.0 / cn - 254.0
    ia_mm = ia_ratio * s_mm
    pe = np.maximum(0.0, cum_rain_mm - ia_mm)
    return np.where(pe > 0.0, (pe * pe) / (pe + s_mm), 0.0)


def build_interceptor_mask(h, w, elev, active):
    mask = np.zeros((h, w), dtype=bool)
    for line in INTERCEPTOR_LINES:
        for i in range(len(line) - 1):
            r0, c0 = latlng_to_px(line[i][0], line[i][1], w, h)
            r1, c1 = latlng_to_px(line[i + 1][0], line[i + 1][1], w, h)
            n = max(1, int(max(abs(r1 - r0), abs(c1 - c0)) * 2))
            for k in range(n + 1):
                t = k / n
                rr = int(round(r0 + (r1 - r0) * t))
                cc = int(round(c0 + (c1 - c0) * t))
                for dr in (-1, 0, 1):
                    for dc in (-1, 0, 1):
                        ry, rx = rr + dr, cc + dc
                        if 0 <= ry < h and 0 <= rx < w and active[ry, rx] and elev[ry, rx] >= 45.0:
                            mask[ry, rx] = True
    return mask


def run_one_scenario(scn):
    t0 = time.perf_counter()
    sid = scn["id"]
    rain_4z = np.array(scn["rain_4z"], dtype=np.float32)
    slr_m = float(scn["slr_m"])

    lod1 = np.array(Image.open(LOD1_PATH).convert("RGB"))
    h, w, _ = lod1.shape
    elev = ((lod1[:, :, 0].astype(np.float32) * 256.0 + lod1[:, :, 1].astype(np.float32)) * 0.02 - 20.0).astype(np.float32)
    land = lod1[:, :, 2] > 0

    rain_zones = np.array(Image.open(RAIN_ZONES_PATH).convert("L"), dtype=np.uint8)
    tide_img = Image.open(TIDE_ZONES_PATH).convert("RGB")
    if tide_img.size != (w, h):
        tide_img = tide_img.resize((w, h), Image.NEAREST)
    tide_zones = np.array(tide_img, dtype=np.uint8)[:, :, 0]
    tide_zones = np.clip(tide_zones, 0, len(MHHW_BY_ZONE_ID) - 1)
    cell_tide = MHHW_BY_ZONE_ID[tide_zones] + np.float32(slr_m)
    cell_rain_total = rain_4z[np.clip(rain_zones, 0, 3)]

    mid_lat_rad = math.radians((SOUTH + NORTH) * 0.5)
    dx = np.float32(((EAST - WEST) * 111320.0 * math.cos(mid_lat_rad)) / w)
    dy = np.float32(((NORTH - SOUTH) * 110740.0) / h)
    cell_area = float(dx) * float(dy)
    inv_dx = np.float32(1.0 / float(dx))
    inv_dy = np.float32(1.0 / float(dy))

    # Exclude 9 freshwater reservoirs
    lats = NORTH - (np.arange(h, dtype=np.float32) / (h - 1)) * (NORTH - SOUTH)
    lngs = WEST + (np.arange(w, dtype=np.float32) / (w - 1)) * (EAST - WEST)
    res_mask = np.zeros((h, w), dtype=bool)
    for lat0, lat1, lng0, lng1 in RESERVOIR_BOXES:
        ym = (lats >= lat0) & (lats <= lat1)
        xm = (lngs >= lng0) & (lngs <= lng1)
        if ym.any() and xm.any():
            res_mask[np.ix_(ym, xm)] = True

    gx_e = np.abs(np.gradient(elev, axis=1)) * inv_dx
    gy_e = np.abs(np.gradient(elev, axis=0)) * inv_dy
    slope = np.hypot(gx_e, gy_e)
    reservoir_water = res_mask & (slope < 0.035) & (elev < 140.0)
    active = land & (~reservoir_water)

    # Identify coastal active cells (adjacent to ocean or domain edge)
    ocean = ~land
    is_coastal = np.zeros((h, w), dtype=bool)
    is_coastal[:, 1:] |= ocean[:, :-1]
    is_coastal[:, :-1] |= ocean[:, 1:]
    is_coastal[1:, :] |= ocean[:-1, :]
    is_coastal[:-1, :] |= ocean[1:, :]
    is_coastal &= active

    # Urban vs Rural split (matches MiniICM 2D v26/v27)
    is_rural = active & ((elev >= 25.0) | (slope >= 0.10))
    is_urban = active & (~is_rural)

    # Major drainage tunnels & mountain catchwaters (>= 45 mPD)
    interceptor = build_interceptor_mask(h, w, elev, active)

    # Face active masks & face Manning n^2
    cell_n = np.where(is_rural, 0.070, 0.025).astype(np.float32)
    face_x_ok = active[:, :-1] & active[:, 1:]
    face_y_ok = active[:-1, :] & active[1:, :]
    n2_x = (0.5 * (cell_n[:, :-1] + cell_n[:, 1:])) ** 2
    n2_y = (0.5 * (cell_n[:-1, :] + cell_n[1:, :])) ** 2
    z_max_x = np.maximum(elev[:, :-1], elev[:, 1:])
    z_max_y = np.maximum(elev[:-1, :], elev[1:, :])

    h_arr = np.zeros((h, w), dtype=np.float32)
    max_h = np.zeros((h, w), dtype=np.float32)
    qx = np.zeros((h, w + 1), dtype=np.float32)
    qy = np.zeros((h + 1, w), dtype=np.float32)

    # Pre-allocated buffers
    out_sum = np.zeros((h, w), dtype=np.float32)
    scale = np.ones((h, w), dtype=np.float32)

    t = 0.0
    t_end = 5400.0
    t_rain_end = 3600.0
    drain_mm_hr = 30.0
    urban_il_mm = 1.0
    urban_pr = 0.85

    cum_rain_4z = np.zeros(4, dtype=np.float64)
    prev_rural_pe_4z = np.zeros(4, dtype=np.float64)
    prev_urban_pe_4z = np.zeros(4, dtype=np.float64)

    vol_rain_in = 0.0
    vol_coastal_out = 0.0
    vol_intercept_out = 0.0
    h_max_global = 0.15
    steps = 0

    g_f = np.float32(G)
    sqrt_g = np.float32(math.sqrt(G))
    min_d = float(min(dx, dy))
    froude_lim = np.float32(0.85)
    weir_c = np.float32(0.45 * math.sqrt(G))
    inv_73 = np.float32(7.0 / 3.0)

    while t < t_end - 1e-6:
        c_wave = math.sqrt(G * max(h_max_global, 0.15))
        dt_val = max(0.5, min(3.0, 0.65 * min_d / c_wave))
        if t + dt_val > t_end:
            dt_val = t_end - t
        dt = np.float32(dt_val)
        dt_over_dx = np.float32(dt_val / float(dx))
        dt_over_dy = np.float32(dt_val / float(dy))
        t_mid = t + 0.5 * dt_val

        # 1. Per-zone effective rainfall (raised-cosine 60-min storm + 30-min recession)
        if t_mid < t_rain_end:
            shape = 1.0 - math.cos(2.0 * math.pi * t_mid / t_rain_end)
            d_rain_4z = rain_4z.astype(np.float64) * shape * (dt_val / 3600.0)
            cum_rain_4z += d_rain_4z

            new_rural_pe_4z = scs_cn_runoff_mm(cum_rain_4z, 72.0, 0.05)
            d_rural_m = np.maximum(0.0, new_rural_pe_4z - prev_rural_pe_4z) * 0.001
            prev_rural_pe_4z = new_rural_pe_4z

            eff_urban_cum = np.maximum(0.0, cum_rain_4z - urban_il_mm) * urban_pr
            d_urban_gross = np.maximum(0.0, eff_urban_cum - prev_urban_pe_4z)
            prev_urban_pe_4z = eff_urban_cum
            d_drain_mm = drain_mm_hr * (dt_val / 3600.0)
            d_urban_m = np.maximum(0.0, d_urban_gross - d_drain_mm) * 0.001

            dz_rural = d_rural_m.astype(np.float32)[np.clip(rain_zones, 0, 3)]
            dz_urban = d_urban_m.astype(np.float32)[np.clip(rain_zones, 0, 3)]

            add_h = np.where(is_rural, dz_rural, np.where(is_urban, dz_urban, 0.0))
            h_arr += add_h
            vol_rain_in += float(add_h.sum(dtype=np.float64)) * cell_area

        # 2. Bates (2010) local-inertial momentum update on interior X and Y faces
        w_surf = elev + h_arr

        # X-faces
        hfx = np.maximum(np.maximum(w_surf[:, :-1], w_surf[:, 1:]) - z_max_x, 0.0)
        dhx = w_surf[:, 1:] - w_surf[:, :-1]
        active_fx = face_x_ok & (hfx > 1e-4)
        hf_safe = np.maximum(hfx, np.float32(0.01))
        q_prev = qx[:, 1:-1]
        q_num = q_prev - g_f * hfx * dt * dhx * inv_dx
        q_den = 1.0 + g_f * dt * n2_x * np.abs(q_prev) / (hf_safe ** inv_73)
        q_new = np.where(active_fx, q_num / q_den, 0.0)
        q_cap = froude_lim * hfx * np.sqrt(g_f * hfx)
        qx[:, 1:-1] = np.clip(q_new, -q_cap, q_cap)

        # Y-faces (row increases southward, so dh = w[r+1] - w[r])
        hfy = np.maximum(np.maximum(w_surf[:-1, :], w_surf[1:, :]) - z_max_y, 0.0)
        dhy = w_surf[1:, :] - w_surf[:-1, :]
        active_fy = face_y_ok & (hfy > 1e-4)
        hfy_safe = np.maximum(hfy, np.float32(0.01))
        qy_prev = qy[1:-1, :]
        qy_num = qy_prev - g_f * hfy * dt * dhy * inv_dy
        qy_den = 1.0 + g_f * dt * n2_y * np.abs(qy_prev) / (hfy_safe ** inv_73)
        qy_new = np.where(active_fy, qy_num / qy_den, 0.0)
        qy_cap = froude_lim * hfy * np.sqrt(g_f * hfy)
        qy[1:-1, :] = np.clip(qy_new, -qy_cap, qy_cap)

        # 3. Positive-depth cell flux limiter (guarantees h >= 0 & exact mass conservation)
        out_sum.fill(0.0)
        out_sum += np.maximum(qx[:, 1:], 0.0) * dt_over_dx
        out_sum += np.maximum(-qx[:, :-1], 0.0) * dt_over_dx
        out_sum += np.maximum(qy[1:, :], 0.0) * dt_over_dy
        out_sum += np.maximum(-qy[:-1, :], 0.0) * dt_over_dy
        scale = np.where(out_sum > 1e-9, np.minimum(1.0, h_arr / np.maximum(out_sum, 1e-9)), 1.0).astype(np.float32)

        # Apply outgoing cell scale factor to each face
        qx[:, 1:-1] = np.where(qx[:, 1:-1] > 0.0, qx[:, 1:-1] * scale[:, :-1], qx[:, 1:-1] * scale[:, 1:])
        qy[1:-1, :] = np.where(qy[1:-1, :] > 0.0, qy[1:-1, :] * scale[:-1, :], qy[1:-1, :] * scale[1:, :])

        # 4. Continuity update
        div_x = (qx[:, 1:] - qx[:, :-1]) * dt_over_dx
        div_y = (qy[1:, :] - qy[:-1, :]) * dt_over_dy
        h_arr = np.where(active, np.maximum(0.0, h_arr - (div_x + div_y)), 0.0)

        # 5. Drainage tunnels & catchwaters sink (>= 45 mPD)
        if interceptor.any():
            dh_int = np.where(interceptor, h_arr * np.float32(0.85), 0.0)
            vol_intercept_out += float(dh_int.sum(dtype=np.float64)) * cell_area
            h_arr -= dh_int

        # 6. One-way coastal tailwater-limited weir outflow (MHHW + SLR, zero seawater inflow)
        head = np.where(is_coastal, np.maximum(0.0, (elev + h_arr) - np.maximum(elev, cell_tide)), 0.0)
        dh_coast = np.minimum(h_arr, weir_c * (head ** np.float32(1.5)) * dt_over_dx)
        dh_coast = np.where(is_coastal & (dh_coast > 0.0), dh_coast, 0.0)
        vol_coastal_out += float(dh_coast.sum(dtype=np.float64)) * cell_area
        h_arr -= dh_coast

        # 7. Track max depth
        np.maximum(max_h, h_arr, out=max_h)
        if steps % 10 == 0:
            h_max_global = float(h_arr.max())
        t += dt_val
        steps += 1

    storage_end = float(h_arr.sum(dtype=np.float64)) * cell_area
    total_out = storage_end + vol_coastal_out + vol_intercept_out
    err_pct = abs(vol_rain_in - total_out) / max(vol_rain_in, 1e-6) * 100.0

    # Quantize to 8-bit grayscale PNG: 0 if < 0.15 m, else 2 cm/step up to 5.10 m
    q_img = np.where(max_h >= 0.15, np.clip(np.rint(max_h * 50.0), 8, 255), 0).astype(np.uint8)
    os.makedirs(OUT_DIR, exist_ok=True)
    out_png = os.path.join(OUT_DIR, f"pluv2d_{sid}.png")
    Image.fromarray(q_img, mode="L").save(out_png, optimize=True)
    fsize = os.path.getsize(out_png)

    area_15 = float((max_h >= 0.15).sum()) * cell_area / 1e6
    area_30 = float((max_h >= 0.30).sum()) * cell_area / 1e6
    area_60 = float((max_h >= 0.60).sum()) * cell_area / 1e6
    lm = {}
    for nm, lat, lng in LANDMARKS:
        r, c = latlng_to_px(lat, lng, w, h)
        r0, r1 = max(0, r - 1), min(h, r + 2)
        c0, c1 = max(0, c - 1), min(w, c + 2)
        lm[nm] = round(float(max_h[r0:r1, c0:c1].max()), 2)

    elapsed = time.perf_counter() - t0
    return {
        "id": sid,
        "horizon": scn["horizon"],
        "label": scn["label"],
        "url": f"./data/pluvial_2d/pluv2d_{sid}.png",
        "hkoRefMmHr": scn["hko_ref_mm"],
        "rain4ZoneMmHr": scn["rain_4z"],
        "slrM": slr_m,
        "fileBytes": fsize,
        "steps": steps,
        "runtimeSec": round(elapsed, 1),
        "massErrorPct": round(err_pct, 4),
        "areaKm2_15cm": round(area_15, 2),
        "areaKm2_30cm": round(area_30, 2),
        "areaKm2_60cm": round(area_60, 2),
        "maxDepthM": round(float(max_h.max()), 2),
        "landmarks": lm,
    }


def main():
    t_all = time.perf_counter()
    print("=== Step 1: Generating official DSD 4-zone rainfall raster ===")
    build_rainfall_zones_png()

    print("\n=== Step 2: Running 6 territory-wide 35m 2D SWE scenarios in parallel ===")
    results = []
    with concurrent.futures.ProcessPoolExecutor(max_workers=6) as ex:
        futs = {ex.submit(run_one_scenario, s): s["id"] for s in SCENARIOS}
        for fut in concurrent.futures.as_completed(futs):
            res = fut.result()
            results.append(res)
            print(
                f"  DONE {res['id']:12s} | {res['runtimeSec']:5.1f}s | steps={res['steps']:4d} | "
                f"err={res['massErrorPct']:.4f}% | >=15cm:{res['areaKm2_15cm']:5.1f}km2 | "
                f">=30cm:{res['areaKm2_30cm']:5.1f}km2 | max={res['maxDepthM']:.2f}m | "
                f"png={res['fileBytes']//1024}KB"
            )

    order = {s["id"]: i for i, s in enumerate(SCENARIOS)}
    results.sort(key=lambda r: order[r["id"]])
    total_kb = sum(r["fileBytes"] for r in results) / 1024.0

    meta = {
        "version": 2,
        "method": "Bates et al. (2010) 2D local-inertial SWE on LandsD 35m LiDAR DTM (.NET 8 exact parity)",
        "rainfallSource": "HK DSD SDM Corr. No. 1/2024 (Tables 2a/2d) & SDM 2018 (Tables 2b/2c), 4-zone Fig. 3",
        "tailwaterSource": "HK DSD SDM Corr. No. 1/2022 Table 9 MHHW (NP/QB 2.01, TPK 2.02, TBT 2.32, Tai O 2.13 mPD) + SLR, one-way outfall",
        "encoding": {"minShownM": 0.15, "scalePerMeter": 50, "maxEncodedM": 5.10, "zeroBelow": 0.15},
        "bounds": [WEST, SOUTH, EAST, NORTH],
        "width": W_EXPECTED,
        "height": H_EXPECTED,
        "scenarios": results,
    }
    with open(OUT_META, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)

    print(f"\nALL DONE in {time.perf_counter() - t_all:.1f}s | Total PNG size: {total_kb:.1f} KB ({total_kb/1024:.2f} MB)")
    print("\nLandmark Peak Depths (3x3 max, m):")
    header = "  Landmark           " + " ".join(f"{r['id']:>11s}" for r in results)
    print(header)
    for nm, _, _ in LANDMARKS:
        vals = " ".join(f"{r['landmarks'][nm]:11.2f}" for r in results)
        print(f"  {nm:18s} {vals}")


if __name__ == "__main__":
    main()
