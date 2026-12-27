# 香港水浸風險圖（初步篩查）| Hong Kong Flood Risk Map (Preliminary Screening)

An interactive, open-data **3D indicative preliminary screening web map** for public education and early storm preparedness — **not** an official flood forecast, **not** engineering design, and **not** a formal flood risk assessment.

> **本圖僅供公眾教育及初步參考，並非專業工程意見；如需正式評估，請諮詢註冊專業工程師。**
>
> *For public education and preliminary reference only — not professional engineering advice. For formal assessment, please consult a Registered Professional Engineer (RPE).*

## Layer Resolutions at a Glance

- **3D Terrain & Coastal Storm Surge Layer (`hkflood://`):** **5 m** Lands Department airborne LiDAR DTM (`Whole_HK_DTM_5m`, packed in `data/lidar_tiles.pack` and `data/lidar_lod2.pack`) — static sea-connected bathtub inundation.
- **Territory-Wide Extreme Rainfall Layer (`hkpluvial://`):** **35 m** grid Bates et al. (2010) local-inertial physical 2D shallow-water precomputation (**not** 5 m).
- **On-Demand MiniICM 2D / Optional Pro 1D–2D:** Bounded local grid at **~10–35 m** (~10 m for 1.2 km nearby-street / Pro mode; coarser up to ~35 m for large full-basin runs).

## Key Features

- **5m LiDAR 3D Terrain & Coastal Surge Layer:** Processed from Lands Department `Whole_HK_DTM_5m` (HK1980 Grid → WGS84 / Web Mercator Terrarium tiles stored in `.pack` archives) with OpenFreeMap 3D extruded buildings and live cursor ground elevation readout (`mPD`).
- **Present · 2050 · 2100 Climate Projections (`data/climate_projections.json`):** Switch between **Climate Projection Mode** (IPCC AR6 / DSD CE77/2021 (DS) baseline horizons: **Present, 2050 Mid-Century, 2100 End-Century** × **SSP2-4.5 / SSP5-8.5** × **Median / Upper Bound** × **High Tide, 2, 5, 10, 20, 50, 100, 200-yr Return Periods**) applying **spatially varying 4-tide-gauge regional sea levels** (**NP/QB**, **TPK**, **TBT**, **Tai O**) and **official DSD SDM 4-zone rainfall** (`Table 2a–2d`), OR **Custom mPD Mode** (`0.0` to `+7.5 mPD` slider + historic HK typhoon presets).
- **35m Territory-Wide Physical 2D Pluvial Precomputation (`data/pluvial_2d/`):** 13 horizon-matched Bates et al. (2010) 2D shallow-water runs with DSD drainage tunnels/catchwaters, Table 9 MHHW+SLR one-way tailwater, `< 150 mm` hidden, and click display capped at `~5.10 m`.
- **On-Demand MiniICM 2D & Optional Pro 1D–2D (`~10–35m`):** Browser Web Worker simulation with nearby-street (`1.2 km`), full-basin, and optional **Pro 1D–2D (public CSDI pipes)** modes.
- **Official DSD & Historical Flood Records:**
  - **26 Official DSD Coastal Low-lying or Windy Residential Areas** ([DSD Page](https://www.dsd.gov.hk/EN/Flood_Prevention/Our_Flooding_Situation/Flood_Prone_Areas/Coastal_Low_lying_or_Windy_Residential_Areas/index.html) / CSDI `dsd_rcd_1728893209259_45363`)
  - **16 Official DSD Locations with Drainage Improvement Works in Progress** ([DSD Page](https://www.dsd.gov.hk/EN/Flood_Prevention/Our_Flooding_Situation/Flood_Prone_Areas/Locations_With_Drainage_Improvement_Works_In_Progress/index.html), completing progressively by mid-2031)
  - **239 Official DSD Locations Prone to Blockage** ([DSD Page](https://www.dsd.gov.hk/EN/Flood_Prevention/Our_Flooding_Situation/Flood_Prone_Areas/Locations_Prone_To_Blockage/index.html))
  - **12 Documented Severe Rainstorm Hotspots** and **Historical Major Flood Event Records (2017–2023)** (`data/historical_events.json`)
  - Optional **DSD Public Stormwater Pipe Reference Layer** (`data/stormwater_pipes.json`)
- **Live Hong Kong Observatory (HKO) Open Data:** Real-time warnings (`warnsum`), 18-district hourly rainfall (`rhrread`), and 4-station astronomical tides (`HHOT`/`HLT`, converted via `mPD = mCD − 0.146`) in **繁體中文** and **English**.
- **All-HK Address Search, Share Card & Printable Screening Brief:** LandsD `map.gov.hk` + HKSAR `als.gov.hk` search, tap-anywhere risk card, `1080×1080` PNG share card, WhatsApp share, one-page printable A4 brief, author/inquiry modal (`data/site_config.json`), and optional GoatCounter analytics.
- **Mobile Quick-Action Dock & Deployment Ready:** PWA `manifest.webmanifest`, OpenGraph preview (`og-preview.png`), `.nojekyll`, and Cloudflare Pages `_headers`.

## Running Locally

```powershell
cd "C:\Users\Tze Hin\.gemini\antigravity\scratch\hk-flood-3d"
python -m http.server 8123
```

Open `http://localhost:8123` in your browser.

## Rebuilding Official HK LiDAR & DSD Data

```powershell
python scripts/fetch_open_data.py
python scripts/process_hk_lidar.py
python scripts/build_pluvial_2d_hk.py
```

## Methodology, Modelling Assumptions & Limitations

1. **Coastal Storm Surge (`hkflood://`, 5 m LiDAR DTM):** Static sea-connected bathtub inundation over LandsD `Whole_HK_DTM_5m` (with bridge-piercing river connectivity and freshwater reservoir masking), driven by the 4 official tide-gauge watershed zones (**NP/QB**, **TPK**, **TBT**, **Tai O**; `data/tide_gauge_zones.png`). Does **not** model fine seawalls, demountable flood barriers, pumping stations, hydrodynamic wave routing, or wave overtopping — **approximating an undefended scenario (近無堤防情景)**.
2. **Territory-Wide Extreme Rainfall Layer (`hkpluvial://`, 35 m 2D Shallow-Water Precomputation):** Uses offline **Bates et al. (2010)** local-inertial 2D shallow-water simulations on a **35 m** grid (13 horizon-matched runs across Present / 2050 / 2100: `2/10/50/200-yr` each, plus `SSP2-4.5` & `SSP5-8.5` `200-yr` for 2100). Inputs use official DSD Stormwater Drainage Manual (SDM) 4-zone 1-hr design rainfall (`Table 2a–2d`, scaled by climate rainfall increases), horizon-matched `Table 9` MHHW+SLR one-way outfall tailwater, major HK drainage tunnels/catchwaters, hillside `SCS-CN=72`, and urban runoff coefficient `0.85` with `30 mm/h` equivalent drainage. Output is **screening-level estimated water depth**:
   - Depths **`< 0.15 m` (150 mm) are hidden**.
   - Click readout is encoded in `2 cm` steps and **capped at `~5.10 m`** (raw solver metadata peaks are not map-displayed depths).
   - Map color bands are **`0.15–0.30 m` amber**, **`0.30–0.60 m` orange**, **`0.60–1.20 m` red-orange**, and **`≥ 1.20 m` uniform magenta** (no further darkening). The bottom-left 4-band coastal depth legend (`0.15–0.6 / 0.6–1.5 / 1.5–2.5 / >2.5 m`) applies to the **coastal layer only**, not the pluvial layer.
   - This territory-wide 35 m layer is **not** a 1D/2D underground pipe-network hydraulic model and excludes storage tanks (e.g. Tai Hang Tung, Happy Valley) and pumping stations. (See Item 3 for the optional local Pro 1D–2D mode inside MiniICM.)
3. **On-Demand MiniICM 2D & Optional Pro 1D–2D (`~10–35 m`):** Runs inside a browser Web Worker on a bounded grid (`≤ 22,500` cells: `~10 m` in `1.2 km` nearby-street / Pro mode; coarser up to `~35 m` in large full-basin runs). Splits urban flat terrain (`n=0.025`, runoff coefficient `0.85`) from hillside terrain (`≥ 25 mPD` or slope `≥ 0.10`: `n=0.070`, `SCS-CN=72`, `Ia=0.05S`).
   - **Standard MiniICM 2D modes** (Nearby Streets / Full Basin) do **not** run 1D pipe-network hydraulics and approximate urban drainage with the uniform `mm/h` drain-capacity slider.
   - **Optional Pro 1D–2D mode** runs **only when selected inside MiniICM** over a local **`~1.2 km`** area as a **screening-grade 1D–2D coupling** using **public CSDI stormwater records** (`≥ 450 mm` prioritised; relaxed to `≥ 300 mm` if fewer than 20 candidates, and `≥ 225 mm` including unsized conduits if fewer than 10; capped at 300 conduits). Invert levels are **not** all measured (roughly 67.1% upstream / 66.6% downstream / 54.2% both ends present in public records); missing inverts are interpolated or estimated from cover depth. Excludes underground storage tanks, pumping stations, and real-time control (RTC); **not a design Drainage Impact Assessment (DIA)**.
4. **Compound Flood Flag:** Triggered when a spot lies in a pluvial flood zone (`≥ 150 mm`) AND ground elevation is within `+1.5 m` above the local projected sea level (indicating potential high-tide tailwater locking of gravity drains).
5. **Vertical Datum & Today's Tide:** All elevations and projected sea levels use **Hong Kong Principal Datum (mPD)**. HKO open-data tides (Chart Datum `mCD`) are converted via `mPD = mCD − 0.146` and show predicted astronomical tide only (excluding live storm surge).
6. **Saturated `5.10 m` Cell Audit (Present 50-yr `pluv2d_rp50.png`):** Of `743` saturated pixels (`≈ 0.94 km²`), **`613` (82.5%)** lie in steep hillside terrain (`≥ 25 mPD`, mostly narrow ravines/embankments where 35 m relief exceeds `10 m`), and **`130` (17.5%)** lie in lowlands (`< 25 mPD`, mainly river channels or local bridge/pit cells). These do **not** represent typical street-level depths.

## Historical Flood Events vs Model Check

> Note: Solver `0.00%` mass error proves numerical volume conservation only, **not** depth accuracy.

| Public Event | Observed | Model Output (Screening) | Verdict |
| :--- | :--- | :--- | :--- |
| Chai Wan Roundabout / Wan Tsui (Sep 2023) | Road & carpark flooded >1 m | 35 m 50/200-yr: `~1.18–1.25 m` nearby | **Match** |
| Kwun Tong Rd / Hoi Yuen Rd (Sep 2023) | Wheel-to-waist road flooding | 35 m 50/200-yr: `~0.68–0.84 m` nearby | **Match** |
| Tai O Wing On St (Mangkhut 2018) | Chest-deep coastal surge | 5 m coastal 50-yr (`+3.84 mPD`): `~1.8–2.8 m` | **Match** |
| Shing Mun River Promenade (Mangkhut 2018) | Cycle track & walkway submerged | 5 m coastal TPK `+4.41–4.71 mPD`: submerged | **Match** |
| Heng Fa Chuen Waterfront & Basement (2017/18) | Wave overtopping flooded basement | 5 m static coastal (`+3.66 mPD`): edge only | **Partial** (no wave overtopping) |
| Wong Tai Sin Temple Mall / Lung Cheung Rd (Sep 2023) | Severe basement mall & underpass flood | 35 m 60-min rain: `~0.11–0.18 m` nearby | **Underestimated** (35 m smears underpass; 12–24 hr storm + gully blockage; try MiniICM `~10 m`, `drain=0`) |
| Shek O Rd / Yiu Hing Rd (Sep 2023) | Landslides & road collapse | Steep ravine flow / saturated cell only | **Out of Scope** (not a landslide model) |

## International Practices Context

- **UK Environment Agency (EA):** Separates river/sea & surface water (2 m) using unified annual exceedance probability (AEP) language and defended/undefended maps. *Adopted here: AEP + 30-yr mortgage chance language.*
- **Netherlands (Overstroomik.nl / Klimaateffectatlas):** Postcode-level depth translated into which floor stays dry and evacuation consequences. *Adopted here: HK upper-floor vs G/F, basement carpark & E&M impact guide.*
- **Singapore PUB:** Concise street-level hotspot list (36 sites), without a public depth map. *Our map combines official DSD lists with interactive address-level depth screening.*
- **US FEMA / HK DSD SDM:** FEMA models wave run-up/overtopping for BFE; HK DSD SDM (2018/2022) incorporates climate allowances in formal design. *Our static coastal layer excludes wave overtopping (approx. undefended) and is not a design DIA.*

## Free Public Hosting (Cloudflare Pages / GitHub Pages)

100% static assets (zero build step, zero server required; includes `_headers`, `manifest.webmanifest`, and `og-preview.png` for WhatsApp/Threads/FB preview cards):

- **Cloudflare Pages (Recommended — fastest HK CDN):**
  1. Push this folder to GitHub or drag-and-drop the folder in Cloudflare Dashboard → **Workers & Pages** → **Create** → **Pages** → **Direct Upload**.
  2. `_headers` is automatically applied for immutable LiDAR tile caching.
- **GitHub Pages:**
  1. Push this folder to a GitHub repo.
  2. Go to **Settings → Pages → Deploy from branch (`main` / `/root`)**.
