import json
import math
import os
import time
import numpy as np
from PIL import Image

BASE_DIR = r"C:\Users\Tze Hin\.gemini\antigravity\scratch\hk-flood-3d"
LOD1_PATH = os.path.join(BASE_DIR, "data", "hk_lidar_flood.png")
BLOCKAGE_PATH = os.path.join(BASE_DIR, "data", "dsd_blockage.json")
WORKS_PATH = os.path.join(BASE_DIR, "data", "dsd_works.json")
URBAN_PATH = os.path.join(BASE_DIR, "data", "urban_flood_hotspots.json")
OUT_PLUVIAL_PNG = os.path.join(BASE_DIR, "data", "hk_pluvial_35m.png")
DEBUG_PNG = r"C:\Users\Tze Hin\.gemini\antigravity\brain\ce13e40c-ab23-4111-bf69-8adedd8049f5\scratch\pluvial_check.png"

WEST, SOUTH, EAST, NORTH = 113.82, 22.15, 114.44, 22.57

# Same impounded freshwater reservoirs excluded from flood mapping
RESERVOIR_BOXES = [
    # (min_lat, max_lat, min_lng, max_lng)
    (22.454, 22.502, 114.228, 114.274),  # Plover Cove Reservoir
    (22.356, 22.392, 114.325, 114.376),  # High Island Reservoir
    (22.226, 22.250, 113.884, 113.904),  # Shek Pik Reservoir
    (22.376, 22.405, 114.018, 114.055),  # Tai Lam Chung Reservoir
    (22.376, 22.398, 114.139, 114.160),  # Shing Mun Reservoir
    (22.349, 22.368, 114.142, 114.156),  # Kowloon Reservoir group
    (22.238, 22.256, 114.205, 114.225),  # Tai Tam Reservoir group
    (22.250, 22.264, 114.158, 114.170),  # Aberdeen Reservoirs
    (22.495, 22.513, 114.185, 114.202),  # Hok Tau / Lau Shui Heung
]


def box_mean(arr, radius):
    """Fast O(N) 2D box filter using summed-area table (integral image)."""
    h, w = arr.shape
    pad = np.pad(arr, radius, mode="edge")
    cs = np.zeros((h + 2 * radius + 1, w + 2 * radius + 1), dtype=np.float64)
    cs[1:, 1:] = np.cumsum(np.cumsum(pad, axis=0), axis=1)
    k = 2 * radius + 1
    s = (
        cs[k:, k:]
        - cs[:-k, k:]
        - cs[k:, :-k]
        + cs[:-k, :-k]
    )
    return (s / (k * k)).astype(np.float32)


def compute_d8_flow_accumulation(elev, land_mask):
    """
    Computes D8 steepest-descent overland flow accumulation on 1800x1300 (~35m) HK LiDAR DTM.
    Uses multi-scale macro-gradient smoothing to route stormwater cleanly across flat urban plains
    and alluvial valleys (Wong Tai Sin, Chai Wan, Yuen Long, Kam Tin, Sha Tin, Sham Shui Po) all
    the way from surrounding mountain catchments to the sea.
    """
    t0 = time.time()
    h, w = elev.shape
    z_base = np.where(land_mask, elev, -60.0).astype(np.float32)
    # Multi-scale hydrological surface: resolves flat urban plateaus cleanly toward valleys & sea
    z = (
        0.55 * box_mean(z_base, 1)
        + 0.30 * box_mean(z_base, 5)
        + 0.15 * box_mean(z_base, 16)
    )
    z = np.where(land_mask, z, -80.0)

    # 8 neighbor offsets (dy, dx, dist_factor)
    offsets = [
        (-1, 0, 1.0), (1, 0, 1.0), (0, -1, 1.0), (0, 1, 1.0),
        (-1, -1, 1.4142), (-1, 1, 1.4142), (1, -1, 1.4142), (1, 1, 1.4142),
    ]

    best_slope = np.zeros((h, w), dtype=np.float32)
    best_dir = np.full((h, w), -1, dtype=np.int8)

    # Vectorized D8 steepest-descent direction
    for d_idx, (dy, dx, dist) in enumerate(offsets):
        sy0 = max(0, -dy)
        sy1 = h - max(0, dy)
        sx0 = max(0, -dx)
        sx1 = w - max(0, dx)
        ny0 = max(0, dy)
        ny1 = h - max(0, -dy)
        nx0 = max(0, dx)
        nx1 = w - max(0, -dx)

        drop = (z[sy0:sy1, sx0:sx1] - z[ny0:ny1, nx0:nx1]) / dist
        cur = best_slope[sy0:sy1, sx0:sx1]
        better = (drop > cur) & land_mask[sy0:sy1, sx0:sx1]
        if better.any():
            cur[better] = drop[better]
            best_dir[sy0:sy1, sx0:sx1][better] = d_idx

    # Build flat receiver index array (-1 for sinks / ocean)
    yy, xx = np.mgrid[0:h, 0:w]
    dy_lut = np.array([-1, 1, 0, 0, -1, -1, 1, 1], dtype=np.int32)
    dx_lut = np.array([0, 0, -1, 1, -1, 1, -1, 1], dtype=np.int32)

    valid = best_dir >= 0
    rec = np.full(h * w, -1, dtype=np.int32)
    vy = yy[valid]
    vx = xx[valid]
    vd = best_dir[valid]
    ry = vy + dy_lut[vd]
    rx = vx + dx_lut[vd]
    rec[vy * w + vx] = ry * w + rx

    # Sort all land cells from highest to lowest elevation (topological order!)
    land_idx = np.flatnonzero(land_mask.ravel())
    order = land_idx[np.argsort(-z.ravel()[land_idx])]

    acc = np.ones(h * w, dtype=np.float32)
    rec_list = rec.tolist()
    acc_list = acc.tolist()
    for idx in order.tolist():
        r = rec_list[idx]
        if r >= 0:
            acc_list[r] += acc_list[idx]

    acc = np.array(acc_list, dtype=np.float32).reshape(h, w)
    print(f"D8 flow accumulation completed in {time.time() - t0:.2f}s (max acc={acc[land_mask].max():.0f} cells)")
    return acc, best_slope


def main():
    t0 = time.time()
    lod1 = np.array(Image.open(LOD1_PATH).convert("RGB"))
    h, w, _ = lod1.shape
    print(f"Loaded LOD1 LiDAR: {w}x{h}")

    # Decode exact LandsD LiDAR elevation (mPD) & ocean mask
    elev = (lod1[:, :, 0].astype(np.float32) * 256.0 + lod1[:, :, 1].astype(np.float32)) * 0.02 - 20.0
    b_ch = lod1[:, :, 2]
    land_mask = b_ch > 0

    # Explicitly mask freshwater reservoirs (where water sits flat inside dams)
    lats = NORTH - (np.arange(h, dtype=np.float32) / (h - 1)) * (NORTH - SOUTH)
    lngs = WEST + (np.arange(w, dtype=np.float32) / (w - 1)) * (EAST - WEST)
    res_mask = np.zeros((h, w), dtype=bool)
    for lat0, lat1, lng0, lng1 in RESERVOIR_BOXES:
        ym = (lats >= lat0) & (lats <= lat1)
        xm = (lngs >= lng0) & (lngs <= lng1)
        if ym.any() and xm.any():
            res_mask[np.ix_(ym, xm)] = True

    # Identify flat water surfaces inside reservoirs (very low slope + inside reservoir bbox)
    gx_e = np.abs(np.gradient(elev, axis=1)) / 35.0
    gy_e = np.abs(np.gradient(elev, axis=0)) / 35.0
    slope = np.hypot(gx_e, gy_e)
    reservoir_water = res_mask & (slope < 0.035) & (elev < 140.0)
    valid_land = land_mask & (~reservoir_water)

    # 1. D8 Overland Flow Accumulation (with flat-resolving macro-gradient)
    acc, _ = compute_d8_flow_accumulation(elev, valid_land)
    # Topographic Wetness Index: TWI = ln(upslope_area_per_width / tan(slope))
    upslope_a = acc * 35.0
    twi = np.log(upslope_a / np.maximum(slope, 0.012))

    # 2. Multi-scale topographic depression / valley floor concavity (105m & 350m neighborhoods)
    z_land = np.where(valid_land, elev, 0.0)
    mean_sm = box_mean(z_land, 3)
    mean_md = box_mean(z_land, 10)
    dep_sm = np.maximum(0.0, mean_sm - elev)
    dep_md = np.maximum(0.0, mean_md - elev)

    # 3. Combine into physically grounded Pluvial Ponding Score (0..1)
    # Flat-to-gentle terrain (< 9 deg, slope < 0.16) ponds stormwater; steep mountains shed runoff!
    flat_factor = np.clip((0.16 - slope) / 0.12, 0.0, 1.0)

    # Normalize TWI (typical HK flat lowland/valley TWI spans ~6.0..12.5)
    twi_norm = np.clip((twi - 6.2) / 5.0, 0.0, 1.0)
    # Normalize concavity (valley bowls / urban footslopes / road troughs)
    dep_norm = np.clip((dep_sm * 0.55 + dep_md * 0.45) / 8.0, 0.0, 1.0)
    # Strong drainage channel / river / nullah accumulation
    acc_norm = np.clip((np.log10(np.maximum(acc, 1.0)) - 0.6) / 2.2, 0.0, 1.0)

    # Lowland urban elevation weighting (below ~55mPD where HK urban drainage networks & alluvial plains sit)
    lowland_w = np.clip((75.0 - elev) / 50.0, 0.15, 1.0)

    # Gently damp flat man-made offshore platforms with zero surrounding hills (e.g. airport runways)
    # Real valleys/urban plains have surrounding hills or notable upstream accumulation (acc >= 12)
    catchment_w = np.clip(0.35 + 0.65 * np.maximum(dep_norm * 2.2, acc_norm), 0.35, 1.0)
    raw_score = flat_factor * lowland_w * catchment_w * (0.48 * twi_norm + 0.30 * acc_norm + 0.22 * dep_norm)

    # 4. Hydraulic Surcharge Sensitivity Boost around Official DSD Blockage (239), Works (16) & Rainstorm Hotspots (12)
    # Strictly bounded to flat terrain near real drainage bottlenecks so known HK urban rainstorm hotspots respond realistically!
    hotspot_boost = np.zeros((h, w), dtype=np.float32)

    def add_boost_points(pts, radius_px, peak_val):
        r2 = radius_px * radius_px
        for lat, lng in pts:
            if not (SOUTH <= lat <= NORTH and WEST <= lng <= EAST):
                continue
            cx = int(round((lng - WEST) / (EAST - WEST) * (w - 1)))
            cy = int(round((NORTH - lat) / (NORTH - SOUTH) * (h - 1)))
            x0, x1 = max(0, cx - radius_px), min(w, cx + radius_px + 1)
            y0, y1 = max(0, cy - radius_px), min(h, cy + radius_px + 1)
            yy, xx = np.mgrid[y0:y1, x0:x1]
            d2 = (xx - cx) ** 2 + (yy - cy) ** 2
            g = peak_val * np.exp(-d2 / (0.45 * r2))
            hotspot_boost[y0:y1, x0:x1] = np.maximum(hotspot_boost[y0:y1, x0:x1], g)

    blockage = json.load(open(BLOCKAGE_PATH, encoding="utf-8")).get("locations", [])
    works = json.load(open(WORKS_PATH, encoding="utf-8")).get("locations", [])
    urban = json.load(open(URBAN_PATH, encoding="utf-8")).get("urban_hotspots", [])

    add_boost_points([(p["lat"], p["lng"]) for p in blockage], radius_px=5, peak_val=0.30)
    add_boost_points([(p["lat"], p["lng"]) for p in works], radius_px=7, peak_val=0.38)
    add_boost_points([(p["lat"], p["lng"]) for p in urban], radius_px=8, peak_val=0.46)

    # Smooth flat_factor slightly for hotspot boost so urban valley roads next to flyovers (e.g. Chai Wan) aren't zeroed out
    flat_boost = np.maximum(flat_factor, box_mean(flat_factor, 1))
    score = np.clip(raw_score * 1.45 + hotspot_boost * flat_boost, 0.0, 1.0)
    # Mask sea / reservoirs / zero-elevation tidal water
    score = np.where(valid_land & (elev > 0.35), score, 0.0)

    # Gentle 1px smoothing so 35m pluvial corridors look organic & crisp
    score = np.where(valid_land & (elev > 0.35), box_mean(score, 1), 0.0)

    # Encode to 0..255
    r_ch = np.clip(np.rint(score * 255.0), 0, 255).astype(np.uint8)
    r_ch[r_ch < 75] = 0  # Zero out negligible background so PNG compresses tiny & map stays ultra clean!
    g_ch = np.where(r_ch > 0, np.clip(np.rint(acc_norm * 255.0), 0, 255).astype(np.uint8), 0)
    b_ch_out = np.zeros((h, w), dtype=np.uint8)

    out_rgb = np.stack([r_ch, g_ch, b_ch_out], axis=-1)
    Image.fromarray(out_rgb, mode="RGB").save(OUT_PLUVIAL_PNG, optimize=True)

    # Diagnostic area coverage across thresholds
    px_km2 = (
        ((EAST - WEST) * 111.32 * math.cos(math.radians(22.36))) / w
        * ((NORTH - SOUTH) * 111.32) / h
    )
    print(f"\nSaved {OUT_PLUVIAL_PNG} ({os.path.getsize(OUT_PLUVIAL_PNG)//1024} KB) in {time.time() - t0:.2f}s")
    for thresh, label in [(195, "2-yr ~72mm/hr"), (155, "50-yr ~134mm/hr"), (142, "2050 50-yr ~149mm/hr"), (120, "2100 SSP5-8.5 50-yr ~180mm/hr"), (102, "2100 SSP5-8.5 200-yr ~208mm/hr")]:
        area = (r_ch >= thresh).sum() * px_km2
        print(f"  R >= {thresh:3d} ({label:30s}): {area:6.1f} km2")

    # Sanity check key inland urban flood hotspots!
    checks = [
        ("Wong Tai Sin Temple", 22.3422, 114.1939),
        ("Chai Wan Roundabout", 22.2646, 114.2371),
        ("Sham Shui Po / Tai Hang Tung", 22.3315, 114.1705),
        ("Yuen Long Town", 22.4446, 114.0222),
        ("Kam Tin / Pat Heung", 22.4395, 114.0645),
        ("Sha Tin Shing Mun", 22.3820, 114.1950),
        ("Ta Kwu Ling", 22.5440, 114.1605),
        ("Victoria Peak (Hilltop - must be 0)", 22.2759, 114.1455),
        ("Tai Mo Shan Peak (Hilltop - must be 0)", 22.4117, 114.1233),
        ("Plover Cove Reservoir (must be 0)", 22.4780, 114.2500),
    ]
    print("\nSpot Pluvial Score Check (0..255):")
    for nm, lat, lng in checks:
        px = min(w - 1, max(0, int(round((lng - WEST) / (EAST - WEST) * (w - 1)))))
        py = min(h - 1, max(0, int(round((NORTH - lat) / (NORTH - SOUTH) * (h - 1)))))
        print(f"  {nm:38s}: R={int(r_ch[py, px]):3d}, G={int(g_ch[py, px]):3d}, elev={elev[py, px]:5.1f}mPD")

    # Save visual check PNG in scratch
    dbg = np.zeros((h, w, 3), dtype=np.uint8)
    dbg[valid_land] = (32, 38, 52)
    m1 = r_ch >= 100
    m2 = r_ch >= 135
    m3 = r_ch >= 170
    dbg[m1] = (251, 191, 36)
    dbg[m2] = (249, 115, 22)
    dbg[m3] = (217, 70, 239)
    Image.fromarray(dbg, mode="RGB").save(DEBUG_PNG)


if __name__ == "__main__":
    main()
