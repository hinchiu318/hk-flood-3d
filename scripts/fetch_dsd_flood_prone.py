"""
Fetch and parse all 3 official Hong Kong Drainage Services Department (DSD)
Flood-Prone Areas pages (both English and Traditional Chinese):
  1. Locations Prone to Blockage (容易淤塞地點) -> data/dsd_blockage.json
  2. Locations with Drainage Improvement Works in Progress (正在進行排水工程的地點) -> data/dsd_works.json
  3. Coastal Low-lying or Windy Residential Areas (沿岸低窪或當風住宅地區) -> cross-check count & official links

Saves clean bilingual JSON files in data/ for the 3D Hong Kong LiDAR Flood Map.
"""
import json
import os
import re
import urllib.request

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(BASE_DIR, "data")
os.makedirs(DATA_DIR, exist_ok=True)

DSD_ROOT = "https://www.dsd.gov.hk"

PAGES = {
    "blockage": {
        "en": f"{DSD_ROOT}/EN/Flood_Prevention/Our_Flooding_Situation/Flood_Prone_Areas/Locations_Prone_To_Blockage/index.html",
        "tc": f"{DSD_ROOT}/TC/Flood_Prevention/Our_Flooding_Situation/Flood_Prone_Areas/Locations_Prone_To_Blockage/index.html",
    },
    "works": {
        "en": f"{DSD_ROOT}/EN/Flood_Prevention/Our_Flooding_Situation/Flood_Prone_Areas/Locations_With_Drainage_Improvement_Works_In_Progress/index.html",
        "tc": f"{DSD_ROOT}/TC/Flood_Prevention/Our_Flooding_Situation/Flood_Prone_Areas/Locations_With_Drainage_Improvement_Works_In_Progress/index.html",
    },
    "coastal": {
        "en": f"{DSD_ROOT}/EN/Flood_Prevention/Our_Flooding_Situation/Flood_Prone_Areas/Coastal_Low_lying_or_Windy_Residential_Areas/index.html",
        "tc": f"{DSD_ROOT}/TC/Flood_Prevention/Our_Flooding_Situation/Flood_Prone_Areas/Coastal_Low_lying_or_Windy_Residential_Areas/index.html",
    },
}


def fetch_html(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=20) as resp:
        return resp.read().decode("utf-8", errors="replace")


def parse_points_data(html: str) -> list:
    """Extract the `pointsData: [ ... ]` JS array from DSD mapData script block."""
    m = re.search(r'"pointsData"\s*:\s*\[(.*?)\]\s*,?\s*\}', html, re.S)
    if not m:
        m = re.search(r'"pointsData"\s*:\s*\[(.*?)\]', html, re.S)
    if not m:
        return []
    raw_items = m.group(1)
    # Match each `{ ... }` object line
    objs = re.findall(r'\{[^{}]+\}', raw_items)
    parsed = []
    for raw in objs:
        # Clean JS quirks (trailing commas, single quotes, unquoted keys if any)
        cleaned = re.sub(r',\s*\}', '}', raw)
        # Extract fields robustly via regex so minor JS formatting never fails
        pos_m = re.search(r'"pos"\s*:\s*\[\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\]', cleaned)
        title_m = re.search(r'"title"\s*:\s*"((?:[^"\\]|\\.)*)"', cleaned)
        id_m = re.search(r'"id"\s*:\s*"([^"]*)"', cleaned)
        url_m = re.search(r'"url"\s*:\s*"([^"]*)"', cleaned)
        if not pos_m or not title_m:
            continue
        lng = float(pos_m.group(1))
        lat = float(pos_m.group(2))
        title = title_m.group(1).replace('\\"', '"').strip()
        rid = id_m.group(1).strip() if id_m else str(len(parsed) + 1)
        rel_url = url_m.group(1).strip() if url_m else ""
        full_url = (
            rel_url
            if rel_url.startswith("http")
            else (f"{DSD_ROOT}{rel_url}" if rel_url.startswith("/") else "")
        )
        parsed.append(
            {
                "id": rid,
                "lng": lng,
                "lat": lat,
                "title": title,
                "url": full_url,
            }
        )
    return parsed


def merge_bilingual(en_list: list, tc_list: list, prefix: str) -> list:
    tc_by_id = {item["id"]: item for item in tc_list}
    merged = []
    for idx, en in enumerate(en_list):
        tc = tc_by_id.get(en["id"]) or (tc_list[idx] if idx < len(tc_list) else en)
        merged.append(
            {
                "id": f"{prefix}-{en['id']}",
                "record_id": en["id"],
                "name_en": en["title"],
                "name_tc": tc["title"],
                "lat": en["lat"],
                "lng": en["lng"],
                "url_en": en["url"],
                "url_tc": tc["url"],
            }
        )
    return merged


def main():
    for key in ["blockage", "works", "coastal"]:
        print(f"\n=== Fetching DSD {key} (EN + TC) ===")
        html_en = fetch_html(PAGES[key]["en"])
        html_tc = fetch_html(PAGES[key]["tc"])
        pts_en = parse_points_data(html_en)
        pts_tc = parse_points_data(html_tc)
        print(f"  EN points: {len(pts_en)}, TC points: {len(pts_tc)}")

        # Also grab any PDF full-list link on blockage page
        pdf_en = re.findall(r'href="([^"]+\.pdf)"', html_en, re.I)
        pdf_tc = re.findall(r'href="([^"]+\.pdf)"', html_tc, re.I)

        merged = merge_bilingual(pts_en, pts_tc, key)
        if key in ("blockage", "works"):
            payload = {
                "source_en": PAGES[key]["en"],
                "source_tc": PAGES[key]["tc"],
                "pdf_en": f"{DSD_ROOT}{pdf_en[0]}" if pdf_en else "",
                "pdf_tc": f"{DSD_ROOT}{pdf_tc[0]}" if pdf_tc else "",
                "count": len(merged),
                "locations": merged,
            }
            out_path = os.path.join(DATA_DIR, f"dsd_{key}.json")
            with open(out_path, "w", encoding="utf-8") as f:
                json.dump(payload, f, ensure_ascii=False, indent=2)
            print(f"  Saved {len(merged)} official DSD {key} locations -> {out_path}")

        for item in merged[:5]:
            print(f"    [{item['id']}] {item['name_tc']} | {item['name_en']} ({item['lat']:.5f}, {item['lng']:.5f}) {item['url_en']}")


if __name__ == "__main__":
    main()
