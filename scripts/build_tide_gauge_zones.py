import json
import os
from collections import deque
import numpy as np
from PIL import Image

IMG_PATH = r"C:\Users\Tze Hin\.gemini\antigravity\brain\ce13e40c-ab23-4111-bf69-8adedd8049f5\.user_uploaded\media_1797402332219_9bcedaf4.jpg"
LOD0_PATH = r"C:\Users\Tze Hin\.gemini\antigravity\scratch\hk-flood-3d\data\lidar_lod0.png"
OUT_MASK_PNG = r"C:\Users\Tze Hin\.gemini\antigravity\scratch\hk-flood-3d\data\tide_gauge_zones.png"
OUT_VIS_PNG = r"C:\Users\Tze Hin\.gemini\antigravity\scratch\hk-flood-3d\data\tide_gauge_overlay.png"
DEBUG_PNG = r"C:\Users\Tze Hin\.gemini\antigravity\brain\ce13e40c-ab23-4111-bf69-8adedd8049f5\scratch\zone_align_check.png"


def voronoi_fill(zones, max_steps=None):
    """Fast pure-NumPy iterative 8-neighbor label propagation (Voronoi fill)."""
    out = zones.copy()
    h, w = out.shape
    step = 0
    while True:
        empty = out == 0
        if not empty.any():
            break
        if max_steps is not None and step >= max_steps:
            break
        nxt = out.copy()
        # 4-cardinal + 4-diagonal neighbor propagation
        for dy, dx in [(-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (-1, 1), (1, -1), (1, 1)]:
            sy0 = max(0, -dy)
            sy1 = h - max(0, dy)
            sx0 = max(0, -dx)
            sx1 = w - max(0, dx)
            ty0 = max(0, dy)
            ty1 = h - max(0, -dy)
            tx0 = max(0, dx)
            tx1 = w - max(0, -dx)
            src_slice = out[sy0:sy1, sx0:sx1]
            dst_slice = nxt[ty0:ty1, tx0:tx1]
            fill = (dst_slice == 0) & (src_slice > 0)
            if fill.any():
                dst_slice[fill] = src_slice[fill]
        if np.array_equal(nxt, out):
            break
        out = nxt
        step += 1
    return out


def dilate_bool(mask, iters=1):
    out = mask.copy()
    for _ in range(iters):
        p = np.pad(out, 1, mode="constant", constant_values=False)
        out = (
            p[1:-1, 1:-1] | p[:-2, 1:-1] | p[2:, 1:-1] |
            p[1:-1, :-2] | p[1:-1, 2:]
        )
    return out


def fill_enclosed_holes(mask):
    """Flood-fill background from image border to find interior holes (label boxes)."""
    h, w = mask.shape
    bg = np.zeros((h, w), dtype=bool)
    q = deque()
    for x in range(w):
        if not mask[0, x]:
            bg[0, x] = True
            q.append((0, x))
        if not mask[h - 1, x]:
            bg[h - 1, x] = True
            q.append((h - 1, x))
    for y in range(h):
        if not mask[y, 0] and not bg[y, 0]:
            bg[y, 0] = True
            q.append((y, 0))
        if not mask[y, w - 1] and not bg[y, w - 1]:
            bg[y, w - 1] = True
            q.append((y, w - 1))
    while q:
        y, x = q.popleft()
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= ny < h and 0 <= nx < w and not bg[ny, nx] and not mask[ny, nx]:
                bg[ny, nx] = True
                q.append((ny, nx))
    return ~bg

# Zone IDs: 1 = npqb (Cyan), 2 = tpk (Orange), 3 = tbt (Green), 4 = taio (Yellow)

def classify_image(path):
    im = Image.open(path).convert("RGB")
    arr = np.array(im, dtype=np.float32)
    r, g, b = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]

    # Compute HSV-like saturation and hue to cleanly separate the 4 distinct colors
    mx = np.maximum(np.maximum(r, g), b)
    mn = np.minimum(np.minimum(r, g), b)
    sat = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1.0), 0.0)

    # Colored pixels have strong saturation (> 0.35) and are not white/grey text boxes
    colored = (sat > 0.35) & (mx > 120)

    # Compute hue in degrees [0, 360)
    diff = np.maximum(mx - mn, 1e-5)
    hue = np.zeros_like(mx)
    m_r = (mx == r) & colored
    m_g = (mx == g) & colored
    m_b = (mx == b) & colored
    hue[m_r] = (60.0 * ((g[m_r] - b[m_r]) / diff[m_r])) % 360.0
    hue[m_g] = 60.0 * ((b[m_g] - r[m_g]) / diff[m_g]) + 120.0
    hue[m_b] = 60.0 * ((r[m_b] - g[m_b]) / diff[m_b]) + 240.0

    zones = np.zeros(r.shape, dtype=np.uint8)
    # Orange (TPK): hue 15..45
    zones[colored & (hue >= 15) & (hue < 48)] = 2
    # Yellow (Tai O): hue 48..70
    zones[colored & (hue >= 48) & (hue < 70)] = 4
    # Green (TBT): hue 70..135
    zones[colored & (hue >= 70) & (hue < 135)] = 3
    # Cyan (NP/QB): hue 135..210
    zones[colored & (hue >= 135) & (hue < 215)] = 1

    # Remove JPEG anti-aliasing speckles on orange-to-white coastlines in eastern HK (which can have hue ~48..55 deg)
    # Tai O (yellow = 4) is strictly in western HK (x < 45% of image width)
    zones[:, int(zones.shape[1] * 0.48):] = np.where(
        zones[:, int(zones.shape[1] * 0.48):] == 4,
        0,
        zones[:, int(zones.shape[1] * 0.48):],
    )
    # Also remove tiny isolated 1-2px JPEG edge speckles by requiring at least 3 matching neighbors in 3x3 window
    p = np.pad(zones, 1, mode="constant", constant_values=0)
    for zid in (1, 2, 3, 4):
        m = zones == zid
        cnt = (
            (p[:-2, :-2] == zid).astype(np.uint8) + (p[:-2, 1:-1] == zid) + (p[:-2, 2:] == zid) +
            (p[1:-1, :-2] == zid) + (p[1:-1, 2:] == zid) +
            (p[2:, :-2] == zid) + (p[2:, 1:-1] == zid) + (p[2:, 2:] == zid)
        )
        zones[m & (cnt < 3)] = 0

    # Fill white label boxes inside colored areas: close small gaps, fill enclosed holes, propagate zone colors
    colored_mask = zones > 0
    filled_land = fill_enclosed_holes(dilate_bool(colored_mask, iters=3))
    nearest_zone = voronoi_fill(zones, max_steps=45)
    zones_clean = zones.copy()
    box_fill = filled_land & (~colored_mask) & (nearest_zone > 0)
    zones_clean[box_fill] = nearest_zone[box_fill]

    print("Image size:", im.size)
    for zid, name in [(1, "npqb"), (2, "tpk"), (3, "tbt"), (4, "taio")]:
        print(f"  Zone {zid} ({name}): {(zones_clean == zid).sum()} px")
    return zones_clean, (zones_clean > 0)

def main():
    zones_src, src_land = classify_image(IMG_PATH)
    sh, sw = zones_src.shape

    # Load LOD0 (600x433) covering [113.82, 22.15, 114.44, 22.57]
    lod0 = np.array(Image.open(LOD0_PATH).convert("RGB"))
    lh, lw, _ = lod0.shape
    # True HK land mask in LOD0 (b > 0)
    hk_land = lod0[:, :, 2] > 0

    # Bounding boxes of colored land in source vs HK land in LOD0
    sy, sx = np.where(src_land)
    ly, lx = np.where(hk_land)
    print(f"Source colored bbox: x=[{sx.min()}..{sx.max()}] ({sx.max()-sx.min()}), y=[{sy.min()}..{sy.max()}] ({sy.max()-sy.min()})")
    print(f"LOD0 HK land bbox:   x=[{lx.min()}..{lx.max()}] ({lx.max()-lx.min()}), y=[{ly.min()}..{ly.max()}] ({ly.max()-ly.min()})")

    # Note: LOD0 is equirectangular (lon/lat) whereas the HK map image is HK1980 Grid (nearly isotropic E/N, aspect ~ cos(22.35 deg) = 0.9249).
    # Initial affine mapping from LOD0 (lx, ly) -> source (sx, sy)
    # x_src = a_x * x_lod + b_x ; y_src = a_y * y_lod + b_y
    ax0 = (sx.max() - sx.min()) / (lx.max() - lx.min())
    ay0 = (sy.max() - sy.min()) / (ly.max() - ly.min())
    bx0 = sx.min() - ax0 * lx.min()
    by0 = sy.min() - ay0 * ly.min()

    # Refine (ax, ay, bx, by) via coarse-to-fine coordinate search maximizing IoU with hk_land!
    gy, gx = np.mgrid[0:lh, 0:lw]

    def eval_iou(ax, ay, bx, by):
        ux = np.rint(ax * gx + bx).astype(np.int32)
        uy = np.rint(ay * gy + by).astype(np.int32)
        valid = (ux >= 0) & (ux < sw) & (uy >= 0) & (uy < sh)
        warped = np.zeros((lh, lw), dtype=bool)
        warped[valid] = src_land[uy[valid], ux[valid]]
        inter = np.logical_and(warped, hk_land).sum()
        union = np.logical_or(warped, hk_land).sum()
        return inter / max(1, union)

    best = (eval_iou(ax0, ay0, bx0, by0), ax0, ay0, bx0, by0)
    print(f"Initial IoU: {best[0]:.4f}  params=({ax0:.4f}, {ay0:.4f}, {bx0:.2f}, {by0:.2f})")

    # Coarse-to-fine Powell-like grid refinement
    steps = [
        (0.03, 0.03, 12.0, 12.0),
        (0.01, 0.01, 4.0, 4.0),
        (0.003, 0.003, 1.5, 1.5),
        (0.001, 0.001, 0.5, 0.5),
    ]
    for dax, day, dbx, dby in steps:
        improved = True
        while improved:
            improved = False
            _, ax, ay, bx, by = best
            for dx in (-dax, 0, dax):
                for dy in (-day, 0, day):
                    for tx in (-dbx, 0, dbx):
                        for ty in (-dby, 0, dby):
                            if dx == 0 and dy == 0 and tx == 0 and ty == 0:
                                continue
                            sc = eval_iou(ax + dx, ay + dy, bx + tx, by + ty)
                            if sc > best[0] + 1e-5:
                                best = (sc, ax + dx, ay + dy, bx + tx, by + ty)
                                improved = True
        print(f"Refined IoU: {best[0]:.4f}  params=({best[1]:.4f}, {best[2]:.4f}, {best[3]:.2f}, {best[4]:.2f})")

    _, ax, ay, bx, by = best
    ux = np.rint(ax * gx + bx).astype(np.int32)
    uy = np.rint(ay * gy + by).astype(np.int32)
    valid = (ux >= 0) & (ux < sw) & (uy >= 0) & (uy < sh)
    warped_zones = np.zeros((lh, lw), dtype=np.uint8)
    warped_zones[valid] = zones_src[uy[valid], ux[valid]]

    # Fill EVERY pixel (ocean, Chek Lap Kok airport, outer islands, river mouths) using nearest official zone!
    full_zones = voronoi_fill(warped_zones)

    # Sanity check key HK landmarks against [113.82, 22.15, 114.44, 22.57]
    west, south, east, north = 113.82, 22.15, 114.44, 22.57
    znames = {1: "NP/QB", 2: "TPK", 3: "TBT", 4: "TAI O"}
    tests = [
        ("Taikoo Shing / Quarry Bay", 22.287, 114.217),
        ("Heng Fa Chuen", 22.277, 114.240),
        ("Tseung Kwan O South", 22.307, 114.260),
        ("Clear Water Bay", 22.285, 114.290),
        ("Tsuen Wan", 22.371, 114.114),
        ("Tsing Yi", 22.353, 114.106),
        ("Mui Wo (South Lantau)", 22.264, 114.000),
        ("Cheung Chau", 22.208, 114.028),
        ("Lamma Island", 22.226, 114.110),
        ("Tai O", 22.254, 113.862),
        ("Tung Chung (North Lantau)", 22.290, 113.941),
        ("HK Airport (Chek Lap Kok)", 22.309, 113.918),
        ("Tuen Mun", 22.391, 113.973),
        ("So Kwun Wat / Gold Coast", 22.373, 113.993),
        ("Yuen Long", 22.445, 114.022),
        ("Tin Shui Wai", 22.460, 114.002),
        ("Sheung Shui", 22.502, 114.128),
        ("Fanling", 22.492, 114.139),
        ("Sha Tin (Shing Mun River)", 22.382, 114.195),
        ("Tai Po", 22.448, 114.168),
        ("Sai Kung Town", 22.381, 114.273),
        ("Sha Tau Kok", 22.546, 114.222),
    ]
    print("\nLandmark Zone Verification:")
    for label, lat, lng in tests:
        px = min(lw - 1, max(0, int(round((lng - west) / (east - west) * (lw - 1)))))
        py = min(lh - 1, max(0, int(round((north - lat) / (north - south) * (lh - 1)))))
        print(f"  {label:28s} -> {znames[int(full_zones[py, px])]}")

    # 1. Save machine-readable zone mask PNG (R = zone id 1..4, lossless tiny PNG ~6KB!)
    mask_rgb = np.zeros((lh, lw, 3), dtype=np.uint8)
    mask_rgb[:, :, 0] = full_zones
    # Encode boundary edge in G channel (255 on border between 2 different zones)
    edge = np.zeros((lh, lw), dtype=bool)
    edge[:-1, :] |= full_zones[:-1, :] != full_zones[1:, :]
    edge[:, :-1] |= full_zones[:, :-1] != full_zones[:, 1:]
    mask_rgb[:, :, 1] = np.where(edge, 255, 0)
    Image.fromarray(mask_rgb, mode="RGB").save(OUT_MASK_PNG, optimize=True)

    # 2. Save gorgeous translucent visual overlay PNG (colored ONLY on HK land + crisp watershed borders!)
    # Matches the exact 4 colors from user's official diagram:
    #   1 NP/QB: cyan (#2dd4bf / rgba(45, 212, 191, 90))
    #   2 TPK:   orange (#f59e0b / rgba(245, 158, 11, 95))
    #   3 TBT:   lime-green (#84cc16 / rgba(132, 204, 22, 95))
    #   4 TAI O: yellow (#facc15 / rgba(250, 204, 21, 100))
    vis = np.zeros((lh, lw, 4), dtype=np.uint8)
    palette = {
        1: (45, 212, 191, 92),
        2: (249, 115, 22, 96),
        3: (132, 204, 22, 96),
        4: (250, 204, 21, 102),
    }
    for zid, rgba in palette.items():
        m = hk_land & (full_zones == zid)
        vis[m] = rgba
    # Crisp bright boundary line along land watershed ridges!
    edge_thick = dilate_bool(edge, iters=1) & hk_land
    vis[edge_thick] = (255, 255, 255, 210)
    Image.fromarray(vis, mode="RGBA").save(OUT_VIS_PNG, optimize=True)

    # Save debug overlay check to scratch
    dbg = np.zeros((lh, lw, 3), dtype=np.uint8)
    dbg[hk_land] = (70, 70, 70)
    for zid, rgba in palette.items():
        m = hk_land & (full_zones == zid)
        dbg[m] = rgba[:3]
    dbg[edge_thick] = (255, 255, 255)
    Image.fromarray(dbg, mode="RGB").save(DEBUG_PNG)

    print(f"\nSaved {OUT_MASK_PNG} ({os.path.getsize(OUT_MASK_PNG)//1024} KB)")
    print(f"Saved {OUT_VIS_PNG} ({os.path.getsize(OUT_VIS_PNG)//1024} KB)")

if __name__ == "__main__":
    main()
