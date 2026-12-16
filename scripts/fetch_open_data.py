"""
Fetch and refresh official Hong Kong Government open datasets from CSDI.
Datasets:
  1. DSD Coastal Low-lying or Windy Residential Areas (dsd_rcd_1728893209259_45363)
  2. HAD Temporary Shelters (if available)
"""
import json
import os
import urllib.request

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(BASE_DIR, "data")
os.makedirs(DATA_DIR, exist_ok=True)

DATASETS = {
    "dsd_coastal_areas.geojson": (
        "https://portal.csdi.gov.hk/server/rest/services/common/"
        "dsd_rcd_1728893209259_45363/FeatureServer/0/query"
        "?where=1%3D1&outFields=*&f=geojson"
    ),
}


def fetch_json(url: str) -> dict:
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "HK-Flood-3D-Public-Map/1.0"},
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main():
    for filename, url in DATASETS.items():
        print(f"Fetching {filename} ...")
        data = fetch_json(url)
        out_path = os.path.join(DATA_DIR, filename)
        with open(out_path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        features = data.get("features", [])
        print(f"Saved {len(features)} features to {out_path}")
        for feat in features:
            p = feat.get("properties", {})
            rid = str(p.get("RECORD_ID", "")).rjust(2)
            tc = p.get("LOCATION_TC", "")
            en = p.get("LOCATION_EN", "")
            lat = p.get("LATITUDE", 0)
            lng = p.get("LONGITUDE", 0)
            print(f"  {rid}. {tc} / {en} ({lat:.5f}, {lng:.5f})")


if __name__ == "__main__":
    main()
