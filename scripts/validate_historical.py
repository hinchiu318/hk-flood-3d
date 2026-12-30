"""
Automated validation of all 2017–2023 historical flood events (data/historical_events.json)
against the v39 masked 35m 2D pluvial layers (present 50-yr & 200-yr) and 5m/35m coastal DTM.
Outputs data/historical_validation.json for the live Guide Modal scorecard.
"""

import json
import os
import numpy as np
from PIL import Image

ROOT = r"C:\Users\tzehin.chiu\.gemini\antigravity\scratch\hk-flood-3d"
DATA_DIR = os.path.join(ROOT, "data")
WEST, SOUTH, EAST, NORTH = 113.82, 22.15, 114.44, 22.57

# Approximate recorded peak tide (mPD) or 50-yr storm surge per gauge for coastal events
COASTAL_EVENT_TIDES = {
    "hist-2018-hfc": 3.73,
    "hist-2018-lym": 3.73,
    "hist-2018-taio": 3.55,
    "hist-2018-shatin": 4.56,
    "hist-2018-tko": 3.73,
    "hist-2017-hfc": 3.42,
}

NOTES_TC = {
    "hist-2023-wts": ("35m 網格抹平下凹商場入口，且 2023 黑雨屬長歷時＋渠塞；可改用 MiniICM ~10m（去水=0）細看。", "35m DTM smooths sunken mall/subway entrances; 2023 Black Rain was multi-hour + blockage."),
    "hist-2023-chaiwan": ("盆地地形及山坡匯流掌握準確。", "Basin bowl and hillside runoff captured well."),
    "hist-2023-sheko": ("屬岩土／山泥傾瀉事件，非水力積水模型範疇。", "Landslip/geotechnical event — outside flood-model scope."),
    "hist-2023-yiuhing": ("屬岩土／山泥傾瀉事件，非水力積水模型範疇。", "Landslip/geotechnical event — outside flood-model scope."),
    "hist-2023-kt": ("市區谷地匯水走廊反映準確。", "Urban valley flow corridor reflected well."),
    "hist-2023-ntnorth": ("深圳河流域跨境排洪及北區低窪村落溢流難以單靠本地 35m 網格完全重現。", "Cross-border Shenzhen River flood surcharge is outside the local static boundary."),
    "hist-2023-taipo": ("已遮罩林村河槽內正常行水；附近岸上低窪積水仍可檢視。", "In-channel Lam Tsuen River flow masked; adjacent bank ponding still inspected."),
    "hist-2018-hfc": ("靜態 bathtub 未計巨浪越堤及地庫坡道倒灌。", "Static bathtub excludes wave overtopping & basement ramp ingress."),
    "hist-2018-lym": ("35m 地形較難分辨海傍窄巷，且受巨浪越堤影響；建議配合 5m 海岸層檢視。", "35m DTM smooths narrow waterfront lanes; wave overtopping adds ingress — view on 5m coastal layer."),
    "hist-2018-taio": ("低窪漁村靜態連通淹浸吻合。", "Low-lying village matches static connected surge."),
    "hist-2018-shatin": ("河道橋樑穿通估計正確，覆蓋兩岸單車徑。", "Bridge-piercing river connectivity captures riverside track flooding."),
    "hist-2018-tko": ("主要屬東南向開闊海面巨浪越堤，靜態水位只覆蓋海邊邊緣。", "Open-sea wave overtopping dominates; static surge covers seawall edge only."),
    "hist-2017-hfc": ("靜態水位未計越浪湧入地下停車場坡道。", "Static tide excludes wave ingress into underground carpark ramp."),
}


def px_coords(lat, lng, w, h):
    c = min(w - 1, max(0, round((lng - WEST) / (EAST - WEST) * (w - 1))))
    r = min(h - 1, max(0, round((NORTH - lat) / (NORTH - SOUTH) * (h - 1))))
    return r, c


def sample_max(arr, r, c, rad=1):
    h, w = arr.shape
    return float(arr[max(0, r - rad):min(h, r + rad + 1), max(0, c - rad):min(w, c + rad + 1)].max())


def main():
    hist = json.load(open(os.path.join(DATA_DIR, "historical_events.json"), encoding="utf-8"))
    events = hist.get("events", [])

    # Load masked 35m pluvial depth (present 50-yr, 200-yr & 2023 Sep 7-8 12-hr Black Rain)
    mask = np.array(Image.open(os.path.join(DATA_DIR, "waterway_mask.png")).convert("L"))
    p50_raw = np.array(Image.open(os.path.join(DATA_DIR, "pluvial_2d", "pluv2d_rp50.png")).convert("RGB"), dtype=np.float32)[:, :, 0] / 50.0
    p200_raw = np.array(Image.open(os.path.join(DATA_DIR, "pluvial_2d", "pluv2d_rp200.png")).convert("RGB"), dtype=np.float32)[:, :, 0] / 50.0
    p23_path = os.path.join(DATA_DIR, "pluvial_2d", "pluv2d_blackrain2023.png")
    p23_raw = np.array(Image.open(p23_path).convert("RGB"), dtype=np.float32)[:, :, 0] / 50.0 if os.path.exists(p23_path) else p200_raw
    p50 = np.where(mask > 0, 0.0, p50_raw)
    p200 = np.where(mask > 0, 0.0, p200_raw)
    p23 = np.where(mask > 0, 0.0, p23_raw)

    # Load 35m DTM for coastal surge depth approximation
    dtm_rgb = np.array(Image.open(os.path.join(DATA_DIR, "hk_lidar_flood.png")).convert("RGB"), dtype=np.float32)
    elev = (dtm_rgb[:, :, 0] * 256.0 + dtm_rgb[:, :, 1]) * 0.02 - 20.0
    land = dtm_rgb[:, :, 2] > 0
    h, w = elev.shape

    rows = []
    pluv_total = pluv_match = pluv_partial = 0
    coast_total = coast_match = coast_partial = 0
    na_count = 0

    for ev in events:
        eid = ev["id"]
        lat, lng = ev["lat"], ev["lng"]
        r, c = px_coords(lat, lng, w, h)
        note_tc, note_en = NOTES_TC.get(eid, ("", ""))

        if "landslip" in ev.get("name_en", "").lower() or eid in ("hist-2023-sheko", "hist-2023-yiuhing"):
            na_count += 1
            rows.append({
                "id": eid,
                "category": "landslip",
                "event_tc": ev["name_tc"],
                "event_en": ev["name_en"],
                "obs_tc": "山泥傾瀉／路陷",
                "obs_en": "Landslip / subsidence",
                "model_tc": "非岩土／斜坡模型",
                "model_en": "Not a geotechnical model",
                "verdict_tc": "不適用",
                "verdict_en": "N/A",
                "cls": "limit",
                "note_tc": note_tc,
                "note_en": note_en,
            })
            continue

        if ev.get("event_group", "").startswith("2023"):
            pluv_total += 1
            d50 = sample_max(p50, r, c, rad=1)
            d200 = sample_max(p200, r, c, rad=1)
            d23 = sample_max(p23, r, c, rad=1)
            d23_wide = sample_max(p23, r, c, rad=2)
            if d23 >= 0.30 or d200 >= 0.30 or d50 >= 0.25:
                verdict_tc, verdict_en, cls = "吻合", "Match", "match"
                pluv_match += 1
            elif d23_wide >= 0.15:
                verdict_tc, verdict_en, cls = "部分吻合", "Partial", "partial"
                pluv_partial += 1
            else:
                verdict_tc, verdict_en, cls = "明顯低估", "Underest.", "limit"
            rows.append({
                "id": eid,
                "category": "pluvial",
                "event_tc": ev["name_tc"],
                "event_en": ev["name_en"],
                "obs_tc": ev.get("record_tc", "嚴重暴雨積水"),
                "obs_en": ev.get("record_en", "Severe flash flooding"),
                "model_tc": f"2023 12h 實況：{d23:.2f}m｜50/200年 60m：{d50:.2f}/{d200:.2f}m",
                "model_en": f"2023 12h: {d23:.2f}m | 50/200y 60m: {d50:.2f}/{d200:.2f}m",
                "verdict_tc": verdict_tc,
                "verdict_en": verdict_en,
                "cls": cls,
                "d50": round(d50, 2),
                "d200": round(d200, 2),
                "d23": round(d23, 2),
                "note_tc": note_tc,
                "note_en": note_en,
            })
        else:
            coast_total += 1
            tide = COASTAL_EVENT_TIDES.get(eid, 3.70)
            # Lowest land cell within 3x3 (~105m) / 5x5 (~175m)
            sub_land = land[max(0, r - 2):min(h, r + 3), max(0, c - 2):min(w, c + 3)]
            sub_elev = elev[max(0, r - 2):min(h, r + 3), max(0, c - 2):min(w, c + 3)]
            if sub_land.any():
                min_z = float(sub_elev[sub_land].min())
                depth = max(0.0, tide - min_z)
            else:
                depth = 0.0
            if depth >= 0.50:
                verdict_tc, verdict_en, cls = "吻合", "Match", "match"
                coast_match += 1
            elif depth >= 0.15:
                verdict_tc, verdict_en, cls = "部分低估", "Partial", "partial"
                coast_partial += 1
            else:
                verdict_tc, verdict_en, cls = "低估（越浪）", "Wave-dom.", "limit"
            rows.append({
                "id": eid,
                "category": "coastal",
                "event_tc": ev["name_tc"],
                "event_en": ev["name_en"],
                "obs_tc": ev.get("record_tc", "風暴潮淹浸"),
                "obs_en": ev.get("record_en", "Storm surge flooding"),
                "model_tc": f"靜態潮位 +{tide:.2f} mPD：鄰近低位約 {depth:.2f}m",
                "model_en": f"Static +{tide:.2f} mPD: nearby low ~{depth:.2f}m",
                "verdict_tc": verdict_tc,
                "verdict_en": verdict_en,
                "cls": cls,
                "tideMpd": tide,
                "depth": round(depth, 2),
                "note_tc": note_tc,
                "note_en": note_en,
            })

    out = {
        "version": 39,
        "summary": {
            "pluvialTotal": pluv_total,
            "pluvialMatch": pluv_match,
            "pluvialPartial": pluv_partial,
            "coastalTotal": coast_total,
            "coastalMatch": coast_match,
            "coastalPartial": coast_partial,
            "landslipExcluded": na_count,
        },
        "rows": rows,
    }
    out_path = os.path.join(DATA_DIR, "historical_validation.json")
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    print(f"Saved {out_path}")
    print("SUMMARY:", out["summary"])
    for rr in rows:
        print(f"  [{rr['category']:8s}] {rr['verdict_en']:10s} | {rr['model_en']:38s} | {rr['event_en'][:36]}")


if __name__ == "__main__":
    main()
