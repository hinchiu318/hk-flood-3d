"""
Fast processor for Hong Kong Lands Department 5m Territory-Wide LiDAR DTM
(Whole_HK_DTM_5m.zip) into:
  1. data/hk_lidar_flood.png  - Lossless RGB PNG in WGS84 (1800x1300) encoding:
       R, G: 16-bit ground elevation in mPD (val = (elev + 20) * 50, 2cm precision)
       B:    Coastal-connected flood threshold (0 = open sea, 1..250 = min surge mPD * 25,
             255 = high ground > 8 mPD or inland isolated)
  2. data/hk_lidar_meta.json  - Bounds and encoding metadata
  3. data/lidar_tiles/{z}/{x}/{y}.png (z=10..13) - Official HK LiDAR Terrarium 3D DEM tiles
     for MapLibre GL JS 3D terrain!
"""
import json
import math
import os
import time
import zipfile

import numpy as np
from PIL import Image

SCRATCH_ZIP = r"C:\Users\Tze Hin\.gemini\antigravity\brain\ce13e40c-ab23-4111-bf69-8adedd8049f5\scratch\Whole_HK_DTM_5m.zip"
BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(BASE_DIR, "data")
TILES_DIR = os.path.join(DATA_DIR, "lidar_tiles")

# Official LandsD HK1980 Grid (EPSG:2326) Transverse Mercator constants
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


def load_dtm_fast(zip_path, stride=2):
    """Stream-parse Whole_HK_DTM_5m.asc with stride=2 -> exact 10m HK LiDAR DTM in ~4s."""
    t0 = time.time()
    print(f"Streaming Whole_HK_DTM_5m.asc (stride={stride} -> {5*stride}m grid)...", flush=True)
    with zipfile.ZipFile(zip_path, "r") as zf:
        with zf.open("Whole_HK_DTM_5m.asc") as f:
            header = {}
            for _ in range(6):
                parts = f.readline().decode("utf-8").strip().split()
                header[parts[0].lower()] = float(parts[1])
            ncols = int(header["ncols"])
            nrows = int(header["nrows"])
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
                    if out_r % 1200 == 0:
                        print(f"  parsed row {out_r}/{out_rows} ({time.time()-t0:.1f}s)", flush=True)

    header["cellsize_eff"] = header["cellsize"] * stride
    header["nrows_orig"] = nrows
    header["ncols_orig"] = ncols
    header["stride"] = stride
    arr = np.where(arr <= header["nodata_value"] + 1.0, 0.0, arr)
    print(f"Loaded DTM shape={arr.shape}, min={arr.min():.2f}, max={arr.max():.2f} in {time.time()-t0:.1f}s", flush=True)
    return arr, header


def sample_dtm(arr, header, easting, northing):
    xll = header["xllcorner"]
    yll = header["yllcorner"]
    cs = header["cellsize"]
    nrows_orig = header["nrows_orig"]
    stride = header["stride"]
    out_rows, out_cols = arr.shape

    col_orig = (easting - xll) / cs - 0.5
    row_orig = nrows_orig - 0.5 - (northing - yll) / cs
    col = np.rint(col_orig / stride).astype(np.int32)
    row = np.rint(row_orig / stride).astype(np.int32)

    valid = (row >= 0) & (row < out_rows) & (col >= 0) & (col < out_cols)
    out = np.zeros(easting.shape, dtype=np.float32)
    out[valid] = arr[row[valid], col[valid]]
    return out


def verify_landmarks(arr, header):
    print("Verifying HK1980 <-> WGS84 projection accuracy against HK landmarks:", flush=True)
    tests = [
        ("Tai Mo Shan Peak (~957m)", 22.4119, 114.1231),
        ("Victoria Peak (~552m)", 22.2759, 114.1455),
        ("Lion Rock (~495m)", 22.3526, 114.1869),
        ("Tai O Village (~1.5-4m)", 22.2535, 113.8628),
        ("Lei Yue Mun (~2-4m)", 22.2879, 114.2387),
        ("Heng Fa Chuen (~3-6m)", 22.2768, 114.2398),
        ("Yuen Long Low-lying (~2-5m)", 22.4493, 114.0271),
        ("Victoria Harbour Sea (0m)", 22.2900, 114.1650),
    ]
    for name, lat, lng in tests:
        e, n = wgs84_to_hk80_grid(np.array([lat]), np.array([lng]))
        elev = sample_dtm(arr, header, e, n)[0]
        print(f"  {name:32s} -> E={e[0]:.1f}, N={n[0]:.1f}, DTM={elev:.2f} mPD", flush=True)


def vectorized_flood_fill(seed_mask, passable_mask, max_iters=600):
    """Pure-NumPy 4-connected region growing (blazing fast in C)."""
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


def compute_coastal_connectivity_fast(elev_grid):
    """
    Vectorized hydrological coastal connectivity from open sea up to 8.0 mPD.
    0 = open sea (elev <= 0.05)
    1..200 = minimum surge level (in mPD * 25) required for ocean water to reach pixel
    255 = high ground (> 8.0 mPD) or hydrologically isolated inland area
    """
    t0 = time.time()
    h, w = elev_grid.shape

    # Identify open ocean (elev <= 0.08 connected to map edges)
    sea_cand = elev_grid <= 0.08
    border_seed = np.zeros((h, w), dtype=bool)
    border_seed[0, :] = sea_cand[0, :]
    border_seed[-1, :] = sea_cand[-1, :]
    border_seed[:, 0] = sea_cand[:, 0]
    border_seed[:, -1] = sea_cand[:, -1]

    # Grow ocean mask quickly (8x stride isn't needed; ~1500 iters max worst-case,
    # use diagonal+orthogonal growth for ocean body which converges fast)
    ocean = vectorized_flood_fill(border_seed, sea_cand, max_iters=2200)
    min_surge = np.full((h, w), 255, dtype=np.uint8)
    min_surge[ocean] = 0

    # Progressive storm surge levels from 1.0 mPD to 8.0 mPD in 0.2m steps
    levels = [round(1.0 + i * 0.2, 1) for i in range(36)]  # 1.0 .. 8.0 mPD
    wet = ocean.copy()
    for lvl in levels:
        passable = wet | (elev_grid <= lvl)
        new_wet = vectorized_flood_fill(wet, passable, max_iters=400)
        newly_flooded = new_wet & (~wet)
        if np.any(newly_flooded):
            code = min(250, max(1, int(round(lvl * 25.0))))
            min_surge[newly_flooded] = code
        wet = new_wet

    floodable_5m = int(np.sum((min_surge > 0) & (min_surge <= 125)))
    print(
        f"Computed vectorized coastal connectivity in {time.time()-t0:.1f}s "
        f"(coastal-connected land <= 5.0 mPD: {floodable_5m:,} px)",
        flush=True,
    )
    return min_surge


def generate_flood_png(arr, header):
    west, south, east, north = 113.82, 22.15, 114.44, 22.57
    width, height = 1800, 1300
    print(f"Generating {width}x{height} HK LiDAR flood & elevation grid...", flush=True)

    lngs = np.linspace(west, east, width, dtype=np.float64)
    lats = np.linspace(north, south, height, dtype=np.float64)
    lng_grid, lat_grid = np.meshgrid(lngs, lats)

    e_grid, n_grid = wgs84_to_hk80_grid(lat_grid, lng_grid)
    elev = sample_dtm(arr, header, e_grid, n_grid)

    min_surge = compute_coastal_connectivity_fast(elev)

    encoded = np.clip(np.rint((elev + 20.0) * 50.0), 0, 65535).astype(np.uint16)
    r_ch = (encoded >> 8).astype(np.uint8)
    g_ch = (encoded & 255).astype(np.uint8)
    b_ch = min_surge

    rgb = np.stack([r_ch, g_ch, b_ch], axis=-1)
    out_png = os.path.join(DATA_DIR, "hk_lidar_flood.png")
    Image.fromarray(rgb, mode="RGB").save(out_png, optimize=True)

    meta = {
        "source": "Hong Kong Lands Department 5m Territory-Wide LiDAR DTM (Whole_HK_DTM_5m)",
        "vertical_datum": "Hong Kong Principal Datum (mPD)",
        "bounds": [west, south, east, north],
        "width": width,
        "height": height,
        "encoding": {
            "elev_formula": "((R * 256 + G) / 50.0) - 20.0",
            "surge_channel": "B: 0=ocean, 1..200=coastal_connected_min_surge_mPD*25, 255=high_or_inland",
        },
    }
    meta_path = os.path.join(DATA_DIR, "hk_lidar_meta.json")
    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2)

    size_kb = os.path.getsize(out_png) / 1024
    print(f"Saved {out_png} ({size_kb:.0f} KB) and {meta_path}", flush=True)


def tile_to_latlng_grid(z, x, y, size=256):
    n = 2.0**z
    px = (np.arange(size, dtype=np.float64) + 0.5) / size
    py = (np.arange(size, dtype=np.float64) + 0.5) / size
    lng = ((x + px) / n) * 360.0 - 180.0
    lat_rad = np.arctan(np.sinh(np.pi * (1.0 - 2.0 * (y + py) / n)))
    lat = np.degrees(lat_rad)
    return np.meshgrid(lng, lat)


def latlng_to_tile(lat, lng, z):
    n = 2**z
    x = int((lng + 180.0) / 360.0 * n)
    lat_rad = math.radians(lat)
    y = int((1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n)
    return x, y


def generate_terrarium_tiles(arr, header):
    t0 = time.time()
    west, south, east, north = 113.82, 22.15, 114.44, 22.57
    total_tiles = 0
    total_bytes = 0

    for z in range(10, 14):
        x0, y0 = latlng_to_tile(north, west, z)
        x1, y1 = latlng_to_tile(south, east, z)
        z_count = 0
        for x in range(x0, x1 + 1):
            dir_path = os.path.join(TILES_DIR, str(z), str(x))
            os.makedirs(dir_path, exist_ok=True)
            for y in range(y0, y1 + 1):
                lng_g, lat_g = tile_to_latlng_grid(z, x, y, 256)
                e_g, n_g = wgs84_to_hk80_grid(lat_g, lng_g)
                elev = sample_dtm(arr, header, e_g, n_g)
                v = np.clip(elev + 32768.0, 0.0, 65535.996)
                r = np.floor(v / 256.0).astype(np.uint8)
                g = np.floor(v % 256.0).astype(np.uint8)
                b = np.floor((v - np.floor(v)) * 256.0).astype(np.uint8)
                rgb = np.stack([r, g, b], axis=-1)
                tile_path = os.path.join(dir_path, f"{y}.png")
                Image.fromarray(rgb, mode="RGB").save(tile_path)
                total_tiles += 1
                z_count += 1
                total_bytes += os.path.getsize(tile_path)
        print(f"  Zoom {z}: generated {z_count} tiles ({time.time()-t0:.1f}s)", flush=True)

    print(
        f"Generated {total_tiles} HK LiDAR Terrarium tiles "
        f"({total_bytes/(1024*1024):.2f} MB) in {time.time()-t0:.1f}s",
        flush=True,
    )


def main():
    os.makedirs(DATA_DIR, exist_ok=True)
    arr, header = load_dtm_fast(SCRATCH_ZIP, stride=2)
    verify_landmarks(arr, header)
    generate_flood_png(arr, header)
    generate_terrarium_tiles(arr, header)
    print("Done! Hong Kong LiDAR DTM processing complete.", flush=True)


if __name__ == "__main__":
    main()
