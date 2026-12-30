"""
Build Hong Kong permanent waterway & steep hillside stream mask (data/waterway_mask.png)
so the Tier 1 35m 2D pluvial layer highlights out-of-bank land flooding instead of
in-channel river conveyance or uninhabited mountain ravines.

Mask classes (uint8 grayscale, 1800 x 1300 matching hk_lidar_flood.png / pluvial_2d):
  0 = Land (show pluvial flood depth normally)
  1 = Permanent waterbody / major river / open nullah (natural=water, river, canal + 1-px bank alignment)
  2 = Natural hillside stream / steep drain (stream/drain where elev >= 20m OR slope >= 0.08)
  3 = Unnamed uninhabited steep mountain ravine (elev >= 45m & slope >= 0.12 & pluv2d_y2050_rp50 >= 0.15m)

Skips underground culverts & covered conduits (tunnel=yes/culvert/building_passage, covered=yes).
Source: OpenStreetMap Overpass API (ODbL).
"""

import json
import math
import os
import urllib.parse
import urllib.request
import numpy as np
from PIL import Image, ImageDraw

ROOT = r"C:\Users\tzehin.chiu\.gemini\antigravity\scratch\hk-flood-3d"
DATA_DIR = os.path.join(ROOT, "data")
LOD1_PATH = os.path.join(DATA_DIR, "hk_lidar_flood.png")
OUT_PATH = os.path.join(DATA_DIR, "waterway_mask.png")
PLUV_TEST_PATH = os.path.join(DATA_DIR, "pluvial_2d", "pluv2d_y2050_rp50.png")

WEST, SOUTH, EAST, NORTH = 113.82, 22.15, 114.44, 22.57
OVERPASS_URLS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]

QUERY = """[out:json][timeout:60];
(
  way["waterway"~"^(river|canal|drain|stream)$"](22.15,113.82,22.57,114.44);
  way["natural"="water"](22.15,113.82,22.57,114.44);
  relation["natural"="water"](22.15,113.82,22.57,114.44);
);
out body;
>;
out skel qt;"""


def fetch_osm_waterways():
    last_err = None
    body = ("data=" + urllib.parse.quote(QUERY)).encode("utf-8")
    for url in OVERPASS_URLS:
        try:
            print(f"Fetching OSM waterways from {url} ...")
            req = urllib.request.Request(url, data=body, headers={"User-Agent": "hk-flood-3d-mask-builder/1.0"})
            with urllib.request.urlopen(req, timeout=90) as resp:
                raw = resp.read()
            print(f"Downloaded {len(raw) / 1e6:.2f} MB")
            return json.loads(raw.decode("utf-8"))
        except Exception as e:
            print(f"  Failed ({url}): {e}")
            last_err = e
    raise RuntimeError(f"All Overpass endpoints failed: {last_err}")


def ll_to_px(lon, lat, w, h):
    x = (lon - WEST) / (EAST - WEST) * (w - 1)
    y = (NORTH - lat) / (NORTH - SOUTH) * (h - 1)
    return (x, y)


def is_underground(tags):
    if not tags:
        return False
    tun = str(tags.get("tunnel", "")).strip().lower()
    cov = str(tags.get("covered", "")).strip().lower()
    if tun in ("yes", "culvert", "building_passage", "flooded"):
        return True
    if cov == "yes":
        return True
    return False


def parse_width_m(tags):
    raw = tags.get("width")
    if not raw:
        return 0.0
    s = str(raw).strip().lower().replace("meters", "").replace("metres", "").replace("m", "").strip()
    try:
        return float(s.split(";")[0].split("-")[0].strip())
    except Exception:
        return 0.0


def stitch_rings(way_refs, ways_by_id, nodes):
    """Stitch closed or open member way node lists into complete polygon rings."""
    segs = []
    for wid in way_refs:
        w = ways_by_id.get(wid)
        if not w:
            continue
        nds = w.get("nodes", [])
        if len(nds) >= 2:
            segs.append(list(nds))
    rings = []
    while segs:
        cur = segs.pop(0)
        changed = True
        while changed and cur[0] != cur[-1]:
            changed = False
            for i, s in enumerate(segs):
                if cur[-1] == s[0]:
                    cur.extend(s[1:])
                    segs.pop(i)
                    changed = True
                    break
                if cur[-1] == s[-1]:
                    cur.extend(reversed(s[:-1]))
                    segs.pop(i)
                    changed = True
                    break
                if cur[0] == s[-1]:
                    cur = s[:-1] + cur
                    segs.pop(i)
                    changed = True
                    break
                if cur[0] == s[0]:
                    cur = list(reversed(s[1:])) + cur
                    segs.pop(i)
                    changed = True
                    break
        if len(cur) >= 4:
            pts = [nodes[nid] for nid in cur if nid in nodes]
            if len(pts) >= 3:
                rings.append(pts)
    return rings


def main():
    lod1_img = Image.open(LOD1_PATH).convert("RGB")
    w, h = lod1_img.size
    arr = np.array(lod1_img, dtype=np.float32)
    elev = (arr[:, :, 0] * 256.0 + arr[:, :, 1]) * 0.02 - 20.0
    land = arr[:, :, 2] > 0

    mid_lat = math.radians(0.5 * (SOUTH + NORTH))
    dx = (EAST - WEST) * 111320.0 * math.cos(mid_lat) / (w - 1)
    dy = (NORTH - SOUTH) * 110740.0 / (h - 1)
    gx = np.abs(np.gradient(elev, axis=1)) / dx
    gy = np.abs(np.gradient(elev, axis=0)) / dy
    slope = np.hypot(gx, gy)
    hillside = (elev >= 20.0) | (slope >= 0.08)

    osm = fetch_osm_waterways()
    nodes = {}
    ways_by_id = {}
    relations = []
    for el in osm.get("elements", []):
        t = el.get("type")
        if t == "node":
            nodes[el["id"]] = (el["lon"], el["lat"])
        elif t == "way":
            ways_by_id[el["id"]] = el
        elif t == "relation":
            relations.append(el)

    print(f"Loaded {len(nodes)} nodes, {len(ways_by_id)} ways, {len(relations)} relations")

    img_cls1 = Image.new("L", (w, h), 0)
    draw1 = ImageDraw.Draw(img_cls1)
    img_cls2 = Image.new("L", (w, h), 0)
    draw2 = ImageDraw.Draw(img_cls2)

    cnt_poly = 0
    cnt_rel = 0
    cnt_river_line = 0
    cnt_stream_line = 0
    cnt_skipped_ug = 0

    # 1. Relation natural=water multipolygons (punch inner islands cleanly)
    for rel in relations:
        tags = rel.get("tags", {})
        if tags.get("natural") != "water":
            continue
        if is_underground(tags):
            cnt_skipped_ug += 1
            continue
        outer_ids = [m["ref"] for m in rel.get("members", []) if m.get("type") == "way" and m.get("role", "outer") in ("outer", "")]
        inner_ids = [m["ref"] for m in rel.get("members", []) if m.get("type") == "way" and m.get("role") == "inner"]
        outer_rings = stitch_rings(outer_ids, ways_by_id, nodes)
        inner_rings = stitch_rings(inner_ids, ways_by_id, nodes)
        if not outer_rings:
            continue
        # Paint onto a small temp mask only if islands exist so inner holes don't erase overlapping rivers
        if inner_rings:
            tmp = Image.new("L", (w, h), 0)
            td = ImageDraw.Draw(tmp)
            for rg in outer_rings:
                td.polygon([ll_to_px(lo, la, w, h) for lo, la in rg], fill=255)
            for rg in inner_rings:
                td.polygon([ll_to_px(lo, la, w, h) for lo, la in rg], fill=0)
            img_cls1.paste(255, (0, 0), tmp)
        else:
            for rg in outer_rings:
                draw1.polygon([ll_to_px(lo, la, w, h) for lo, la in rg], fill=255)
        cnt_rel += 1

    # 2. Way natural=water polygons & waterway lines
    for wid, way in ways_by_id.items():
        tags = way.get("tags", {})
        if not tags:
            continue
        nat_w = tags.get("natural") == "water"
        ww = tags.get("waterway", "")
        if not nat_w and ww not in ("river", "canal", "drain", "stream"):
            continue
        if is_underground(tags):
            cnt_skipped_ug += 1
            continue
        nds = way.get("nodes", [])
        if len(nds) < 2:
            continue
        pts_ll = [nodes[nid] for nid in nds if nid in nodes]
        if len(pts_ll) < 2:
            continue
        pts_px = [ll_to_px(lo, la, w, h) for lo, la in pts_ll]

        if nat_w and nds[0] == nds[-1] and len(pts_px) >= 3:
            draw1.polygon(pts_px, fill=255)
            cnt_poly += 1
        elif ww in ("river", "canal"):
            wm = parse_width_m(tags)
            pw = 2 if wm >= 40.0 else 1
            draw1.line(pts_px, fill=255, width=pw)
            cnt_river_line += 1
        elif ww in ("stream", "drain"):
            draw2.line(pts_px, fill=255, width=1)
            cnt_stream_line += 1

    cls1_raw = (np.array(img_cls1) > 0) & land
    # Targeted 1-pixel channel-bank alignment for low-lying rivers/nullahs (fixes half-pixel offsets
    # on Kam Tin River / Tuen Mun River without masking elevated dry urban streets).
    cls1 = cls1_raw.copy()
    for dy_o, dx_o in ((-1, 0), (1, 0), (0, -1), (0, 1)):
        src_r = np.roll(cls1_raw, dy_o, axis=0)
        src_r = np.roll(src_r, dx_o, axis=1)
        src_e = np.roll(elev, dy_o, axis=0)
        src_e = np.roll(src_e, dx_o, axis=1)
        # Prevent wrap-around artifacts at edges
        if dy_o == 1: src_r[0, :] = False
        elif dy_o == -1: src_r[-1, :] = False
        if dx_o == 1: src_r[:, 0] = False
        elif dx_o == -1: src_r[:, -1] = False
        bank_hit = src_r & land & (elev <= 5.0) & (elev <= src_e + 1.5)
        cls1 |= bank_hit

    cls2 = (np.array(img_cls2) > 0) & land & hillside

    # Class 3: unnamed uninhabited steep mountain ravines (Lion Rock / Tai Mo Shan / Peak)
    cls3 = np.zeros((h, w), dtype=bool)
    pluv_arr = None
    if os.path.exists(PLUV_TEST_PATH):
        pluv_arr = np.array(Image.open(PLUV_TEST_PATH).convert("RGB"), dtype=np.float32)
        depth_ref = pluv_arr[:, :, 0] / 50.0
        cls3 = land & (elev >= 45.0) & (slope >= 0.12) & (depth_ref >= 0.15)

    mask = np.zeros((h, w), dtype=np.uint8)
    mask[cls3] = 3
    mask[cls2] = 2
    mask[cls1] = 1

    Image.fromarray(mask, mode="L").save(OUT_PATH, optimize=True)
    fsize_kb = os.path.getsize(OUT_PATH) / 1024.0
    print(
        f"Saved {OUT_PATH} ({fsize_kb:.1f} KB) | "
        f"rel={cnt_rel}, poly={cnt_poly}, river/canal={cnt_river_line}, stream/drain={cnt_stream_line}, skipped_ug={cnt_skipped_ug}"
    )
    print(
        f"Mask pixels on land: class1 (water/river/bank)={int((mask == 1).sum())} ({(mask == 1).sum() * dx * dy / 1e6:.2f} km2), "
        f"class2 (OSM hillside stream)={int((mask == 2).sum())} ({(mask == 2).sum() * dx * dy / 1e6:.2f} km2), "
        f"class3 (unnamed steep ravine)={int((mask == 3).sum())} ({(mask == 3).sum() * dx * dy / 1e6:.2f} km2)"
    )

    # Sanity check against 2050 50-yr pluvial layer
    if pluv_arr is not None:
        depth = pluv_arr[:, :, 0] / 50.0
        masked_depth = np.where(mask > 0, 0.0, depth)
        cell_km2 = dx * dy / 1e6
        print("\n=== Sanity Check: 2050 50-yr Pluvial (Before vs After Mask) ===")
        print(f"  Flooded >=15cm: {((depth >= 0.15).sum() * cell_km2):.2f} km2 -> {((masked_depth >= 0.15).sum() * cell_km2):.2f} km2")
        print(f"  Flooded >=30cm: {((depth >= 0.30).sum() * cell_km2):.2f} km2 -> {((masked_depth >= 0.30).sum() * cell_km2):.2f} km2")

        pts = [
            ("Chai Wan (urban)",       22.2646, 114.2371),
            ("Sham Shui Po (urban)",   22.3315, 114.1705),
            ("Yuen Long Town (urban)", 22.4446, 114.0222),
            ("Wong Tai Sin (urban)",   22.3422, 114.1939),
            ("Tai O (village)",        22.2535, 113.8628),
            ("Shing Mun River",        22.3822, 114.1930),
            ("Tuen Mun River",         22.3910, 113.9720),
            ("Kam Tin River",          22.4445, 114.0510),
        ]
        for name, lat, lng in pts:
            col = min(w - 1, max(0, round((lng - WEST) / (EAST - WEST) * (w - 1))))
            row = min(h - 1, max(0, round((NORTH - lat) / (NORTH - SOUTH) * (h - 1))))
            d_before = float(depth[row, col])
            d_after = float(masked_depth[row, col])
            # Also 3x3 max (matching samplePluvial)
            y0, y1 = max(0, row - 1), min(h, row + 2)
            x0, x1 = max(0, col - 1), min(w, col + 2)
            m_before = float(depth[y0:y1, x0:x1].max())
            m_after = float(masked_depth[y0:y1, x0:x1].max())
            print(f"  {name:24s} mask={int(mask[row, col])} | pt: {d_before:.2f}->{d_after:.2f}m | 3x3max: {m_before:.2f}->{m_after:.2f}m")


if __name__ == "__main__":
    main()
