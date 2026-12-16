"""
Build 3-Tier Multi-Resolution (Zoom-Adaptive LOD) Hong Kong LiDAR Flood Pyramid:
  - LOD 0 (Zoom Out, z < 12.2):   600 x 434  (~100m granularity, ~120 KB) -> instant startup!
  - LOD 1 (Mid Zoom, 12.2..13.8): 1800 x 1300 (~35m granularity, ~1.1 MB) -> lazy-loaded!
  - LOD 2 (Zoom In, z >= 13.8):   256 x 256 street-level ~10m LiDAR tiles (24 x 18 grid = 6144 x 4608),
                                  ONLY generated for tiles containing coastal/low-lying terrain (<= 10 mPD),
                                  loaded strictly on-demand for the current camera viewport!

Preserves minimum coastal-connectivity surge code on downsampling so narrow flood zones
(e.g. Tai O, Lei Yue Mun) stay sharp even when zoomed out!
"""
import json
import math
import os
import time
import zipfile

import numpy as np
from PIL import Image

SCRATCH_DIR = r"C:\Users\Tze Hin\.gemini\antigravity\brain\ce13e40c-ab23-4111-bf69-8adedd8049f5\scratch"
SCRATCH_ZIP = os.path.join(SCRATCH_DIR, "Whole_HK_DTM_5m.zip")
CACHE_NPY = os.path.join(SCRATCH_DIR, "hk_dtm_10m.npy")
CACHE_HDR = os.path.join(SCRATCH_DIR, "hk_dtm_10m_hdr.json")

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(BASE_DIR, "data")
LOD2_DIR = os.path.join(DATA_DIR, "lidar_lod2")

WEST, SOUTH, EAST, NORTH = 113.82, 22.15, 114.44, 22.57

# Official LandsD HK1980 Grid (EPSG:2326) constants
A_INT = 6378388.0
F_INT = 1.0 / 297.0
E2 = 2 * F_INT - F_INT * F_INT
PHI0 = math.radians(22.0 + 18.0 / 60.0 + 43.68 / 3600.0)
LAM0 = math.radians(114.0 + 10.0 / 60.0 + 42.80 / 3600.0)
E0 = 836694.05
N0 = 819069.80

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


def load_or_cache_10m_dtm():
    if os.path.exists(CACHE_NPY) and os.path.exists(CACHE_HDR):
        print("Loading cached 10m HK LiDAR DTM...", flush=True)
        arr = np.load(CACHE_NPY)
        with open(CACHE_HDR, "r", encoding="utf-8") as f:
            hdr = json.load(f)
        return arr, hdr

    t0 = time.time()
    stride = 2
    print("Parsing 10m HK LiDAR DTM from Whole_HK_DTM_5m.zip (and caching .npy)...", flush=True)
    with zipfile.ZipFile(SCRATCH_ZIP, "r") as zf:
        with zf.open("Whole_HK_DTM_5m.asc") as f:
            hdr = {}
            for _ in range(6):
                parts = f.readline().decode("utf-8").strip().split()
                hdr[parts[0].lower()] = float(parts[1])
            ncols = int(hdr["ncols"])
            nrows = int(hdr["nrows"])
            out_rows = (nrows + stride - 1) // stride
            out_cols = (ncols + stride - 1) // stride
            arr = np.zeros((out_rows, out_cols), dtype=np.float32)

            out_r = 0
            for r in range(nrows):
                line = f.readline()
                if r % stride == 0:
                    vals = np.fromstring(line, dtype=np.float32, sep=" ")
                    if vals.size >= ncols:
                        arr[out_r, :] = vals[::stride][:out_cols]
                    out_r += 1
                    if out_r % 1600 == 0:
                        print(f"  parsed {out_r}/{out_rows} ({time.time()-t0:.1f}s)", flush=True)

    hdr["nrows_orig"] = nrows
    hdr["ncols_orig"] = ncols
    hdr["stride"] = stride
    arr = np.where(arr <= hdr["nodata_value"] + 1.0, 0.0, arr)
    np.save(CACHE_NPY, arr)
    with open(CACHE_HDR, "w", encoding="utf-8") as f:
        json.dump(hdr, f)
    print(f"Cached 10m DTM in {time.time()-t0:.1f}s", flush=True)
    return arr, hdr


def sample_dtm(arr, hdr, easting, northing):
    xll = hdr["xllcorner"]
    yll = hdr["yllcorner"]
    cs = hdr["cellsize"]
    nrows_orig = hdr["nrows_orig"]
    stride = hdr["stride"]
    out_rows, out_cols = arr.shape

    col = np.rint(((easting - xll) / cs - 0.5) / stride).astype(np.int32)
    row = np.rint((nrows_orig - 0.5 - (northing - yll) / cs) / stride).astype(np.int32)
    valid = (row >= 0) & (row < out_rows) & (col >= 0) & (col < out_cols)
    out = np.zeros(easting.shape, dtype=np.float32)
    out[valid] = arr[row[valid], col[valid]]
    return out


def build_lod0_from_lod1():
    """Downsample existing 1800x1300 LOD 1 -> crisp 600x434 LOD 0 (~100m),
    preserving coastal flood pixels in 3x3 blocks so thin shorelines never vanish!"""
    lod1_path = os.path.join(DATA_DIR, "hk_lidar_flood.png")
    img = np.array(Image.open(lod1_path).convert("RGB"))
    h, w, _ = img.shape
    bh, bw = h // 3, w // 3
    trimmed = img[: bh * 3, : bw * 3, :]

    r = trimmed[:, :, 0].astype(np.uint16)
    g = trimmed[:, :, 1].astype(np.uint16)
    b = trimmed[:, :, 2]

    elev_u16 = (r << 8) | g
    # Reshape to (bh, 3, bw, 3)
    b_blk = b.reshape(bh, 3, bw, 3)
    e_blk = elev_u16.reshape(bh, 3, bw, 3)

    # For B channel: if any pixel in 3x3 is coastal-floodable (1..200), take the minimum surge code
    is_floodable = (b_blk > 0) & (b_blk <= 200)
    b_flood_only = np.where(is_floodable, b_blk, 255)
    min_b_flood = b_flood_only.min(axis=(1, 3))
    has_flood = is_floodable.any(axis=(1, 3))
    all_ocean = (b_blk == 0).all(axis=(1, 3))

    out_b = np.where(has_flood, min_b_flood, np.where(all_ocean, 0, 255)).astype(np.uint8)

    # For elevation: take minimum land elevation where floodable, else median/mean
    e_flood_only = np.where(is_floodable, e_blk, 65535)
    min_e_flood = e_flood_only.min(axis=(1, 3))
    mean_e = np.rint(e_blk.mean(axis=(1, 3))).astype(np.uint16)
    out_e = np.where(has_flood, min_e_flood, mean_e).astype(np.uint16)

    out_r = (out_e >> 8).astype(np.uint8)
    out_g = (out_e & 255).astype(np.uint8)
    out_rgb = np.stack([out_r, out_g, out_b], axis=-1)

    out_path = os.path.join(DATA_DIR, "lidar_lod0.png")
    Image.fromarray(out_rgb, mode="RGB").save(out_path, optimize=True)
    kb = os.path.getsize(out_path) / 1024
    print(f"Built LOD 0 ({bw}x{bh}, ~100m): {out_path} ({kb:.0f} KB)", flush=True)
    return bw, bh, img


def vectorized_flood_fill(seed_mask, passable_mask, max_iters=320):
    region = seed_mask.copy()
    for _ in range(max_iters):
        expanded = region.copy()
        expanded[1:, :] |= region[:-1, :]
        expanded[:-1, :] |= region[1:, :]
        expanded[:, 1:] |= region[:, :-1]
        expanded[:, :-1] |= region[:, 1:]
        expanded &= passable_mask
        if np.array_equal(expanded, region):
            break
        region = expanded
    return region


def build_lod2_street_tiles(arr, hdr, lod1_rgb):
    """
    Generate street-level ~10m Hong Kong LiDAR tiles (256x256 px) on a 24x18 grid
    (6144x4608 total resolution across HK).
    Uses LOD 1 coastal-connectivity mask to seed sea-connected edges of each 256x256 tile
    (with 16px overlap halo!) so every tile is hydrologically consistent with the territory-wide sea
    and ONLY tiles containing coastal floodable land (<= 8 mPD) are written to disk!
    """
    t0 = time.time()
    os.makedirs(LOD2_DIR, exist_ok=True)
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

            # Quick reject using LOD 1: skip tiles with zero coastal floodable pixels (pure sea or high mountain)
            l1_x0 = max(0, int((gx / cols_tiles) * lod1_w) - 2)
            l1_x1 = min(lod1_w, int(((gx + 1) / cols_tiles) * lod1_w) + 2)
            l1_y0 = max(0, int((gy / rows_tiles) * lod1_h) - 2)
            l1_y1 = min(lod1_h, int(((gy + 1) / rows_tiles) * lod1_h) + 2)
            sub_b = lod1_b[l1_y0:l1_y1, l1_x0:l1_x1]
            if not np.any((sub_b > 0) & (sub_b <= 200)):
                continue

            # Sample 10m LiDAR with halo for seamless tile-edge hydrological continuity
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
            elev = sample_dtm(arr, hdr, e_g, n_g)

            # Seed ocean & coarse coastal-connectivity from LOD 1 upsampled nearest
            lx = np.clip(np.rint(((lng_g - WEST) / (EAST - WEST)) * (lod1_w - 1)).astype(np.int32), 0, lod1_w - 1)
            ly = np.clip(np.rint(((NORTH - lat_g) / (NORTH - SOUTH)) * (lod1_h - 1)).astype(np.int32), 0, lod1_h - 1)
            coarse_b = lod1_b[ly, lx]

            ocean = (elev <= 0.08) & (coarse_b <= 50)
            min_surge = np.full((sz, sz), 255, dtype=np.uint8)
            min_surge[ocean] = 0

            # Seed wet pixels at each level from ocean + border pixels known to be wet in LOD 1
            wet = ocean.copy()
            for lvl in levels:
                code = min(250, max(1, int(round(lvl * 25.0))))
                border_seed = np.zeros((sz, sz), dtype=bool)
                b_ok = (coarse_b > 0) & (coarse_b <= code) & (elev <= lvl + 0.3)
                border_seed[0, :] = b_ok[0, :]
                border_seed[-1, :] = b_ok[-1, :]
                border_seed[:, 0] = b_ok[:, 0]
                border_seed[:, -1] = b_ok[:, -1]

                seed = wet | border_seed
                passable = seed | (elev <= lvl)
                new_wet = vectorized_flood_fill(seed, passable, max_iters=140)
                newly = new_wet & (~wet)
                if np.any(newly):
                    min_surge[newly] = code
                wet = new_wet

            # Crop out halo -> exact 256x256 tile
            elev_c = elev[halo:-halo, halo:-halo]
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
        f"Built {len(available_tiles)} LOD 2 street-level (~10m) tiles "
        f"({total_bytes / (1024*1024):.2f} MB total, avg {total_bytes/max(1,len(available_tiles))/1024:.1f} KB/tile) "
        f"in {time.time()-t0:.1f}s",
        flush=True,
    )
    return cols_tiles, rows_tiles, tile_px, available_tiles


def main():
    lod0_w, lod0_h, lod1_rgb = build_lod0_from_lod1()
    arr, hdr = load_or_cache_10m_dtm()
    cols, rows, tile_px, avail = build_lod2_street_tiles(arr, hdr, lod1_rgb)

    meta = {
        "source": "Hong Kong Lands Department 5m Territory-Wide LiDAR DTM (Multi-LOD Pyramid)",
        "vertical_datum": "Hong Kong Principal Datum (mPD)",
        "bounds": [WEST, SOUTH, EAST, NORTH],
        "lod0": {
            "url": "./data/lidar_lod0.png",
            "width": lod0_w,
            "height": lod0_h,
            "granularity_m": 100
        },
        "lod1": {
            "url": "./data/hk_lidar_flood.png",
            "width": int(lod1_rgb.shape[1]),
            "height": int(lod1_rgb.shape[0]),
            "granularity_m": 35
        },
        "lod2": {
            "urlTemplate": "./data/lidar_lod2/{gx}_{gy}.png",
            "cols": cols,
            "rows": rows,
            "tilePx": tile_px,
            "granularity_m": 10,
            "availableTiles": avail
        }
    }
    meta_path = os.path.join(DATA_DIR, "lidar_lod_meta.json")
    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2)
    print(f"Saved multi-LOD manifest to {meta_path}", flush=True)


if __name__ == "__main__":
    main()
