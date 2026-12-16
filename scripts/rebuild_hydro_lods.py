"""
Fast hydrological rebuild of all 3 Hong Kong LiDAR Flood LODs from cached 10m DTM:
  1. Masks out impounded freshwater reservoirs (Plover Cove, High Island, Tai Lam Chung, Shek Pik)
     so freshwater reservoirs at 0m in DTM are NEVER treated as tidal ocean or sea-flooded!
  2. Bridge-piercing tidal river connectivity: lets tidal ocean pixels (elev <= 0.15 mPD)
     bridge across narrow highway/road bridge decks (up to ~100m wide) so Shing Mun River,
     Lam Tsuen River, Tuen Mun River, Shan Pui River, Kai Tak Nullah, and Tai O Creek all
     connect cleanly to the sea!
  3. Preserves narrow low-lying riverside promenades & cycle tracks (e.g. Shing Mun River
     +2.5..+4.7 mPD) across LOD 1 (35m) and LOD 0 (100m) via local min-land sampling.
"""
import json
import math
import os
import time

import numpy as np
from PIL import Image

SCRATCH_DIR = r"C:\Users\Tze Hin\.gemini\antigravity\brain\ce13e40c-ab23-4111-bf69-8adedd8049f5\scratch"
CACHE_NPY = os.path.join(SCRATCH_DIR, "hk_dtm_10m.npy")
CACHE_HDR = os.path.join(SCRATCH_DIR, "hk_dtm_10m_hdr.json")

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(BASE_DIR, "data")
LOD2_DIR = os.path.join(DATA_DIR, "lidar_lod2")

WEST, SOUTH, EAST, NORTH = 113.82, 22.15, 114.44, 22.57

# Major impounded freshwater reservoirs in HK whose DTM water surface is coded 0mPD
# (lat_min, lat_max, lng_min, lng_max) — strictly enclosed behind high dams!
RESERVOIR_BOXES = [
    (22.456, 22.502, 114.234, 114.292),  # Plover Cove Reservoir (船灣淡水湖)
    (22.358, 22.398, 114.328, 114.378),  # High Island Reservoir (萬宜水庫)
    (22.226, 22.244, 113.884, 113.904),  # Shek Pik Reservoir (石壁水塘)
    (22.378, 22.404, 114.018, 114.056),  # Tai Lam Chung Reservoir (大欖涌水塘)
    (22.382, 22.402, 114.136, 114.160),  # Shing Mun Reservoir (城門水塘)
]

# Official LandsD HK1980 Grid (EPSG:2326) constants
A_INT = 6378388.0
F_INT = 1.0 / 297.0
E2 = 2 * F_INT - F_INT * F_INT
PHI0 = math.radians(22.0 + 18.0 / 60.0 + 43.68 / 3600.0)
LAM0 = math.radians(114.0 + 10.0 / 60.0 + 42.80 / 3600.0)
E0, N0 = 836694.05, 819069.80
A0 = 1.0 - E2 / 4.0 - 3.0 * (E2**2) / 64.0 - 5.0 * (E2**3) / 256.0
A2 = (3.0 / 8.0) * (E2 + (E2**2) / 4.0 + 15.0 * (E2**3) / 128.0)
A4 = (15.0 / 256.0) * ((E2**2) + 3.0 * (E2**3) / 4.0)
A6 = 35.0 * (E2**3) / 3072.0


def meridian_arc(phi):
    return A_INT * (
        A0 * phi
        - A2 * np.sin(2.0 * phi)
        + A4 * np.sin(4.0 * phi)
        - A6 * np.sin(6.0 * phi)
    )


M0 = float(meridian_arc(PHI0))


def wgs84_to_hk80_grid(lat_deg, lng_deg):
    phi = np.radians(lat_deg + 5.5 / 3600.0)
    lam = np.radians(lng_deg - 8.8 / 3600.0)
    sin_p = np.sin(phi)
    cos_p = np.cos(phi)
    tan_p = np.tan(phi)
    dlam = lam - LAM0
    nu = A_INT / np.sqrt(1.0 - E2 * sin_p * sin_p)
    rho = A_INT * (1.0 - E2) / np.power(1.0 - E2 * sin_p * sin_p, 1.5)
    psi = nu / rho
    m = meridian_arc(phi)
    n = (
        N0
        + (m - M0)
        + 0.5 * nu * sin_p * cos_p * (dlam**2)
        + (nu / 24.0) * sin_p * (cos_p**3) * (4 * psi * psi + psi - tan_p * tan_p) * (dlam**4)
    )
    e = (
        E0
        + nu * cos_p * dlam
        + (nu / 6.0) * (cos_p**3) * (psi - tan_p * tan_p) * (dlam**3)
    )
    return e, n


def sample_dtm_min_land(arr, hdr, easting, northing, preserve_low=True):
    """Sample 10m DTM, optionally preserving narrow low-lying riverside strips
    (minimum non-zero land pixel in 3x3 10m neighborhood when near lowland)."""
    xll = hdr["xllcorner"]
    yll = hdr["yllcorner"]
    cs = hdr["cellsize"]
    nrows_orig = hdr["nrows_orig"]
    stride = hdr["stride"]
    out_rows, out_cols = arr.shape

    col = np.rint(((easting - xll) / cs - 0.5) / stride).astype(np.int32)
    row = np.rint((nrows_orig - 0.5 - (northing - yll) / cs) / stride).astype(np.int32)
    valid = (row >= 1) & (row < out_rows - 1) & (col >= 1) & (col < out_cols - 1)
    out = np.zeros(easting.shape, dtype=np.float32)

    vr = row[valid]
    vc = col[valid]
    center = arr[vr, vc]

    if not preserve_low:
        out[valid] = center
        return out

    # For land pixels < 14 mPD, check 3x3 10m neighbors for lower non-water land strips
    # (captures narrow riverside promenades/cycle tracks like Shing Mun River!)
    low_land = (center > 0.15) & (center < 14.0)
    result = center.copy()
    if np.any(low_land):
        lr = vr[low_land]
        lc = vc[low_land]
        neighs = [
            arr[lr, lc],
            arr[lr - 1, lc],
            arr[lr + 1, lc],
            arr[lr, lc - 1],
            arr[lr, lc + 1],
            arr[lr - 1, lc - 1],
            arr[lr - 1, lc + 1],
            arr[lr + 1, lc - 1],
            arr[lr + 1, lc + 1],
        ]
        # Keep minimum positive land (> 0.15 mPD) among neighbors
        min_land = np.full(lr.shape, 9999.0, dtype=np.float32)
        for nb in neighs:
            min_land = np.where((nb > 0.15) & (nb < min_land), nb, min_land)
        result[low_land] = np.where(min_land < 9000.0, min_land, center[low_land])

    out[valid] = result
    return out


def make_reservoir_mask(lat_grid, lng_grid, elev_grid):
    """Identify impounded freshwater reservoir water (0m in DTM inside reservoir boxes)
    and treat them as high non-tidal barrier (99m) so ocean flood-fill never enters."""
    mask = np.zeros(elev_grid.shape, dtype=bool)
    for lat0, lat1, lng0, lng1 in RESERVOIR_BOXES:
        in_box = (
            (lat_grid >= lat0)
            & (lat_grid <= lat1)
            & (lng_grid >= lng0)
            & (lng_grid <= lng1)
        )
        # Inside Plover Cove / High Island, exclude the outer sea south/east of the main dam!
        # Specifically: only interior water pixels surrounded by dam/hills (elev <= 0.15)
        mask |= in_box
    return mask


def mask_plover_cove_and_reservoirs(elev_grid, lat_grid, lng_grid):
    """Precisely lift impounded freshwater reservoir water pixels (elev <= 0.15)
    above sea level ONLY inside known reservoir basins so tidal sea water outside dams stays 0m!"""
    # Plover Cove Dam runs roughly along line from (22.4565, 114.2415) to (22.4675, 114.2585):
    # Everything NORTH-WEST of that dam line inside Plover Cove box is freshwater reservoir!
    # Line: (lat - 22.4565)/(22.4675 - 22.4565) > (lng - 114.2415)/(114.2585 - 114.2415)
    pc_box = (
        (lat_grid >= 22.455)
        & (lat_grid <= 22.502)
        & (lng_grid >= 114.234)
        & (lng_grid <= 114.294)
    )
    pc_north_of_dam = (lat_grid - 22.4565) * (114.2585 - 114.2415) > (lng_grid - 114.2415) * (22.4675 - 22.4565)
    # Also exclude Tolo Channel / Double Haven on the far east beyond the eastern peninsula
    pc_reservoir = pc_box & pc_north_of_dam & (lng_grid <= 114.286) & (lat_grid <= 22.494) & (elev_grid <= 0.15)

    # High Island Reservoir (west dam at lng~114.335, east dam at lng~114.374)
    hi_reservoir = (
        (lat_grid >= 22.362)
        & (lat_grid <= 22.392)
        & (lng_grid >= 114.336)
        & (lng_grid <= 114.372)
        & (elev_grid <= 0.15)
    )

    # Inland reservoirs completely surrounded by hills (Shek Pik, Tai Lam Chung, Shing Mun)
    inland_res = (
        (
            (lat_grid >= 22.227) & (lat_grid <= 22.244) & (lng_grid >= 113.884) & (lng_grid <= 113.904)
        )
        | (
            (lat_grid >= 22.378) & (lat_grid <= 22.404) & (lng_grid >= 114.018) & (lng_grid <= 114.056)
        )
        | (
            (lat_grid >= 22.382) & (lat_grid <= 22.402) & (lng_grid >= 114.136) & (lng_grid <= 114.160)
        )
    ) & (elev_grid <= 0.15)

    return pc_reservoir | hi_reservoir | inland_res


def vectorized_flood_fill(seed_mask, passable_mask, max_iters=600, diag=False):
    region = seed_mask.copy()
    for _ in range(max_iters):
        expanded = region.copy()
        expanded[1:, :] |= region[:-1, :]
        expanded[:-1, :] |= region[1:, :]
        expanded[:, 1:] |= region[:, :-1]
        expanded[:, :-1] |= region[:, 1:]
        if diag:
            expanded[1:, 1:] |= region[:-1, :-1]
            expanded[1:, :-1] |= region[:-1, 1:]
            expanded[:-1, 1:] |= region[1:, :-1]
            expanded[:-1, :-1] |= region[1:, 1:]
        expanded &= passable_mask
        if np.array_equal(expanded, region):
            break
        region = expanded
    return region


def bridge_piercing_tidal_water(elev_grid, reservoir_mask, jump_px=3):
    """
    Connect ALL true tidal waterways (open ocean + Shing Mun River + Lam Tsuen River +
    Tuen Mun River + Shan Pui River + Tai O Creek + Kai Tak Nullah) by allowing
    elev <= 0.15 water pixels to jump across narrow bridge decks (up to `jump_px` pixels)!
    Never enters masked freshwater reservoirs!
    """
    h, w = elev_grid.shape
    water_cand = (elev_grid <= 0.15) & (~reservoir_mask)

    # Seed from map edges (open sea)
    border = np.zeros((h, w), dtype=bool)
    border[0, :] = water_cand[0, :]
    border[-1, :] = water_cand[-1, :]
    border[:, 0] = water_cand[:, 0]
    border[:, -1] = water_cand[:, -1]

    tidal = vectorized_flood_fill(border, water_cand, max_iters=2200, diag=True)

    # Iteratively jump narrow bridges (1..jump_px) from tidal water -> adjacent water_cand!
    for _ in range(18):
        dilated = tidal.copy()
        for _step in range(jump_px):
            d = dilated.copy()
            d[1:, :] |= dilated[:-1, :]
            d[:-1, :] |= dilated[1:, :]
            d[:, 1:] |= dilated[:, :-1]
            d[:, :-1] |= dilated[:, 1:]
            d[1:, 1:] |= dilated[:-1, :-1]
            d[1:, :-1] |= dilated[:-1, 1:]
            d[:-1, 1:] |= dilated[1:, :-1]
            d[:-1, :-1] |= dilated[1:, 1:]
            dilated = d
        new_seeds = dilated & water_cand & (~tidal)
        if not np.any(new_seeds):
            break
        tidal = vectorized_flood_fill(tidal | new_seeds, water_cand, max_iters=1000, diag=True)

    return tidal


def compute_coastal_surge(elev_grid, lat_grid, lng_grid, jump_px=3):
    t0 = time.time()
    h, w = elev_grid.shape
    res_mask = mask_plover_cove_and_reservoirs(elev_grid, lat_grid, lng_grid)
    tidal_water = bridge_piercing_tidal_water(elev_grid, res_mask, jump_px=jump_px)

    # Raise masked reservoir pixels so storm surge cannot spill through them
    eff_elev = np.where(res_mask, 25.0, elev_grid)

    min_surge = np.full((h, w), 255, dtype=np.uint8)
    min_surge[tidal_water] = 0

    levels = [round(1.0 + i * 0.2, 1) for i in range(36)]  # 1.0 .. 8.0 mPD
    wet = tidal_water.copy()
    for lvl in levels:
        passable = wet | (eff_elev <= lvl)
        new_wet = vectorized_flood_fill(wet, passable, max_iters=400, diag=False)
        newly = new_wet & (~wet)
        if np.any(newly):
            code = min(250, max(1, int(round(lvl * 25.0))))
            min_surge[newly] = code
        wet = new_wet

    floodable_5m = int(np.sum((min_surge > 0) & (min_surge <= 125)))
    print(
        f"Hydrology done in {time.time()-t0:.1f}s | tidal water px={int(tidal_water.sum()):,} | "
        f"reservoir masked px={int(res_mask.sum()):,} | floodable<=5m={floodable_5m:,}",
        flush=True,
    )
    return min_surge, eff_elev


def build_lod1(arr, hdr):
    width, height = 1800, 1300
    print(f"\n=== Rebuilding LOD 1 ({width}x{height}, ~35m) with bridge-piercing rivers ===", flush=True)
    lngs = np.linspace(WEST, EAST, width, dtype=np.float64)
    lats = np.linspace(NORTH, SOUTH, height, dtype=np.float64)
    lng_g, lat_g = np.meshgrid(lngs, lats)
    e_g, n_g = wgs84_to_hk80_grid(lat_g, lng_g)
    elev = sample_dtm_min_land(arr, hdr, e_g, n_g, preserve_low=True)

    min_surge, eff_elev = compute_coastal_surge(elev, lat_g, lng_g, jump_px=3)

    # Check Shing Mun River specifically to confirm fix!
    x0 = int((114.178 - WEST) / (EAST - WEST) * (width - 1))
    x1 = int((114.216 - WEST) / (EAST - WEST) * (width - 1))
    y0 = int((NORTH - 22.415) / (NORTH - SOUTH) * (height - 1))
    y1 = int((NORTH - 22.374) / (NORTH - SOUTH) * (height - 1))
    sm_b = min_surge[y0:y1, x0:x1]
    print(
        f"  Shing Mun River check: tidal_px={(sm_b == 0).sum()}, "
        f"flooded<=3.4m={((sm_b > 0) & (sm_b <= 85)).sum()}, "
        f"flooded<=4.7m={((sm_b > 0) & (sm_b <= 118)).sum()}, "
        f"flooded<=6.0m={((sm_b > 0) & (sm_b <= 150)).sum()}",
        flush=True,
    )

    encoded = np.clip(np.rint((eff_elev + 20.0) * 50.0), 0, 65535).astype(np.uint16)
    rgb = np.stack(
        [(encoded >> 8).astype(np.uint8), (encoded & 255).astype(np.uint8), min_surge],
        axis=-1,
    )
    out_path = os.path.join(DATA_DIR, "hk_lidar_flood.png")
    Image.fromarray(rgb, mode="RGB").save(out_path, optimize=True)
    print(f"  Saved {out_path} ({os.path.getsize(out_path)/1024:.0f} KB)", flush=True)
    return rgb


def build_lod0_from_lod1(lod1_rgb):
    h, w, _ = lod1_rgb.shape
    bh, bw = h // 3, w // 3
    trimmed = lod1_rgb[: bh * 3, : bw * 3, :]
    r = trimmed[:, :, 0].astype(np.uint16)
    g = trimmed[:, :, 1].astype(np.uint16)
    b = trimmed[:, :, 2]
    elev_u16 = (r << 8) | g
    b_blk = b.reshape(bh, 3, bw, 3)
    e_blk = elev_u16.reshape(bh, 3, bw, 3)

    is_floodable = (b_blk > 0) & (b_blk <= 200)
    b_flood_only = np.where(is_floodable, b_blk, 255)
    min_b_flood = b_flood_only.min(axis=(1, 3))
    has_flood = is_floodable.any(axis=(1, 3))
    all_ocean = (b_blk == 0).all(axis=(1, 3))
    out_b = np.where(has_flood, min_b_flood, np.where(all_ocean, 0, 255)).astype(np.uint8)

    e_flood_only = np.where(is_floodable, e_blk, 65535)
    min_e_flood = e_flood_only.min(axis=(1, 3))
    mean_e = np.rint(e_blk.mean(axis=(1, 3))).astype(np.uint16)
    out_e = np.where(has_flood, min_e_flood, mean_e).astype(np.uint16)

    out_rgb = np.stack([(out_e >> 8).astype(np.uint8), (out_e & 255).astype(np.uint8), out_b], axis=-1)
    out_path = os.path.join(DATA_DIR, "lidar_lod0.png")
    Image.fromarray(out_rgb, mode="RGB").save(out_path, optimize=True)
    print(f"Built LOD 0 ({bw}x{bh}): {out_path} ({os.path.getsize(out_path)/1024:.0f} KB)", flush=True)
    return bw, bh


def build_lod2_street_tiles(arr, hdr, lod1_rgb):
    t0 = time.time()
    os.makedirs(LOD2_DIR, exist_ok=True)
    # Remove stale old tiles first
    for f in os.listdir(LOD2_DIR):
        if f.endswith(".png"):
            os.remove(os.path.join(LOD2_DIR, f))

    cols_tiles, rows_tiles = 24, 18
    tile_px = 256
    halo = 16
    lod1_h, lod1_w, _ = lod1_rgb.shape
    lod1_b = lod1_rgb[:, :, 2]

    dlng = (EAST - WEST) / cols_tiles
    dlat = (NORTH - SOUTH) / rows_tiles
    available_tiles = []
    total_bytes = 0
    levels = [round(1.0 + i * 0.2, 1) for i in range(31)]  # 1.0 .. 7.0 mPD

    for gy in range(rows_tiles):
        t_north = NORTH - gy * dlat
        t_south = t_north - dlat
        for gx in range(cols_tiles):
            t_west = WEST + gx * dlng
            t_east = t_west + dlng

            l1_x0 = max(0, int((gx / cols_tiles) * lod1_w) - 2)
            l1_x1 = min(lod1_w, int(((gx + 1) / cols_tiles) * lod1_w) + 2)
            l1_y0 = max(0, int((gy / rows_tiles) * lod1_h) - 2)
            l1_y1 = min(lod1_h, int(((gy + 1) / rows_tiles) * lod1_h) + 2)
            sub_b = lod1_b[l1_y0:l1_y1, l1_x0:l1_x1]
            if not np.any((sub_b > 0) & (sub_b <= 200)):
                continue

            px_dlng = dlng / tile_px
            px_dlat = dlat / tile_px
            w_ext = t_west - halo * px_dlng
            e_ext = t_east + halo * px_dlng
            n_ext = t_north + halo * px_dlat
            s_ext = t_south - halo * px_dlat
            sz = tile_px + 2 * halo

            lngs = np.linspace(w_ext + 0.5 * px_dlng, e_ext - 0.5 * px_dlng, sz)
            lats = np.linspace(n_ext - 0.5 * px_dlat, s_ext + 0.5 * px_dlat, sz)
            lng_g, lat_g = np.meshgrid(lngs, lats)

            e_g, n_g = wgs84_to_hk80_grid(lat_g, lng_g)
            elev = sample_dtm_min_land(arr, hdr, e_g, n_g, preserve_low=False)
            res_mask = mask_plover_cove_and_reservoirs(elev, lat_g, lng_g)
            eff_elev = np.where(res_mask, 25.0, elev)

            lx = np.clip(np.rint(((lng_g - WEST) / (EAST - WEST)) * (lod1_w - 1)).astype(np.int32), 0, lod1_w - 1)
            ly = np.clip(np.rint(((NORTH - lat_g) / (NORTH - SOUTH)) * (lod1_h - 1)).astype(np.int32), 0, lod1_h - 1)
            coarse_b = lod1_b[ly, lx]

            # Seed tidal water from coarse LOD 1 (which already has bridge-piercing rivers!)
            tidal_seed = (eff_elev <= 0.15) & (coarse_b <= 60)
            tidal_water = vectorized_flood_fill(tidal_seed, eff_elev <= 0.15, max_iters=140, diag=True)
            min_surge = np.full((sz, sz), 255, dtype=np.uint8)
            min_surge[tidal_water] = 0

            wet = tidal_water.copy()
            for lvl in levels:
                code = min(250, max(1, int(round(lvl * 25.0))))
                border_seed = np.zeros((sz, sz), dtype=bool)
                b_ok = (coarse_b > 0) & (coarse_b <= code) & (eff_elev <= lvl + 0.4)
                border_seed[0, :] = b_ok[0, :]
                border_seed[-1, :] = b_ok[-1, :]
                border_seed[:, 0] = b_ok[:, 0]
                border_seed[:, -1] = b_ok[:, -1]

                seed = wet | border_seed
                passable = seed | (eff_elev <= lvl)
                new_wet = vectorized_flood_fill(seed, passable, max_iters=140)
                newly = new_wet & (~wet)
                if np.any(newly):
                    min_surge[newly] = code
                wet = new_wet

            elev_c = eff_elev[halo:-halo, halo:-halo]
            surge_c = min_surge[halo:-halo, halo:-halo]
            if not np.any((surge_c > 0) & (surge_c <= 200)):
                continue

            encoded = np.clip(np.rint((elev_c + 20.0) * 50.0), 0, 65535).astype(np.uint16)
            rgb = np.stack(
                [(encoded >> 8).astype(np.uint8), (encoded & 255).astype(np.uint8), surge_c],
                axis=-1,
            )
            key = f"{gx}_{gy}"
            out_path = os.path.join(LOD2_DIR, f"{key}.png")
            Image.fromarray(rgb, mode="RGB").save(out_path, optimize=True)
            available_tiles.append(key)
            total_bytes += os.path.getsize(out_path)

    print(
        f"Rebuilt {len(available_tiles)} LOD 2 tiles ({total_bytes/(1024*1024):.2f} MB) in {time.time()-t0:.1f}s",
        flush=True,
    )
    return cols_tiles, rows_tiles, tile_px, available_tiles


def main():
    arr = np.load(CACHE_NPY)
    with open(CACHE_HDR, "r", encoding="utf-8") as f:
        hdr = json.load(f)
    lod1_rgb = build_lod1(arr, hdr)
    lod0_w, lod0_h = build_lod0_from_lod1(lod1_rgb)
    cols, rows, tile_px, avail = build_lod2_street_tiles(arr, hdr, lod1_rgb)

    meta = {
        "source": "Hong Kong Lands Department 5m Territory-Wide LiDAR DTM (Bridge-Piercing Hydrological Multi-LOD)",
        "vertical_datum": "Hong Kong Principal Datum (mPD)",
        "bounds": [WEST, SOUTH, EAST, NORTH],
        "lod0": {"url": "./data/lidar_lod0.png", "width": lod0_w, "height": lod0_h, "granularity_m": 100},
        "lod1": {"url": "./data/hk_lidar_flood.png", "width": int(lod1_rgb.shape[1]), "height": int(lod1_rgb.shape[0]), "granularity_m": 35},
        "lod2": {
            "urlTemplate": "./data/lidar_lod2/{gx}_{gy}.png",
            "cols": cols,
            "rows": rows,
            "tilePx": tile_px,
            "granularity_m": 10,
            "availableTiles": avail,
        },
    }
    with open(os.path.join(DATA_DIR, "lidar_lod_meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2)
    print("Done! Hydrological rebuild complete.", flush=True)


if __name__ == "__main__":
    main()
