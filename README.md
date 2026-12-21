# 香港水浸風險圖 | Hong Kong Flood Risk Map

An interactive, open-data **3D public preparedness web map** powered by the **Hong Kong Lands Department's official 5m Territory-Wide Airborne LiDAR Digital Terrain Model (DTM)** so residents, commuters, and families can see real elevation-based flood risk in 3D and prepare ahead of typhoons and rainstorms.

## Key Features

- **Official Hong Kong 5m LiDAR 3D Terrain:** Processed directly from Lands Department `Whole_HK_DTM_5m` (HK1980 Grid → WGS84 / Web Mercator Terrarium tiles in `data/lidar_tiles/`) for razor-sharp 3D mountains, valleys, and coastlines—plus OpenFreeMap 3D extruded buildings.
- **2030–2100 Climate Change Sea Level & Return Period Projections (`data/climate_projections.json`):** Switch between **Climate Projection Mode** (IPCC AR6 / DSD CE77/2021 (DS) projections for **Present, 2030, 2050, 2070, 2100** × **SSP2-4.5 / SSP5-8.5** × **Median / Upper Bound** × **High Tide, 2, 5, 10, 20, 50, 100, 200-yr Return Periods**) applying **spatially varying 4-tide-gauge regional sea levels** simultaneously across Hong Kong (**NP/QB**, **TPK**, **TBT**, **Tai O**) with live SLR (`+m`), rainfall intensity (`+%`), and flooded area (`km²`), OR **Custom mPD Mode** (`0.0` to `+7.5 mPD` slider + historic HK typhoon presets).
- **Live Cursor LiDAR Elevation Readout (`mPD`):** Hover anywhere over Hong Kong to inspect exact ground elevation above Hong Kong Principal Datum and whether that spot floods at the selected surge level.
- **293 Mapped Hong Kong Flood-Risk Sites (All 3 Official DSD Flood-Prone Area Categories + Curated Hotspots):**
  - **26 Official DSD Coastal Low-lying or Windy Residential Areas** ([DSD Page](https://www.dsd.gov.hk/EN/Flood_Prevention/Our_Flooding_Situation/Flood_Prone_Areas/Coastal_Low_lying_or_Windy_Residential_Areas/index.html) / CSDI `dsd_rcd_1728893209259_45363`)
  - **16 Official DSD Locations with Drainage Improvement Works in Progress** ([DSD Page](https://www.dsd.gov.hk/EN/Flood_Prevention/Our_Flooding_Situation/Flood_Prone_Areas/Locations_With_Drainage_Improvement_Works_In_Progress/index.html), completing progressively by mid-2031, with direct links to official DSD project pages)
  - **239 Official DSD Locations Prone to Blockage** ([DSD Page](https://www.dsd.gov.hk/EN/Flood_Prevention/Our_Flooding_Situation/Flood_Prone_Areas/Locations_Prone_To_Blockage/index.html), rendered with zoom-adaptive GPU markers + official full PDF list link)
  - **12 Documented Severe Rainstorm Hotspots** (Wong Tai Sin, Chai Wan, Shing Mun River, Kam Tin, Ta Kwu Ling, etc.)
- **Live Hong Kong Observatory (HKO) Open Data:** Real-time HKO warnings (`warnsum`) and 18-district hourly rainfall (`rhrread`) in both **繁體中文** and **English**.
- **All-HK Official Address Search & Tap-Anywhere Personal Risk Card:** Type ANY Hong Kong housing estate, building, MTR station, or street (powered by LandsD `map.gov.hk` + HKSAR `als.gov.hk` open APIs) or click anywhere on the 3D map to inspect exact LiDAR ground elevation, a **Present → 2030 → 2050 → 2070 → 2100** flood depth comparison table, and the 3 nearest DSD risk sites.
- **Flood Depth Legend, Today's HKO 4-Station Tides & Timeline Animation:** Live visual depth legend (`<0.6m Ankle` to `>2.5m Severe`), today's official HKO astronomical tide & daily peak (`mPD`, converted via `mPD = mCD - 0.146`) on all 4 tide gauge cards, and a one-click `▶ Play` animation stepping through Present → 2100.
- **Author Profile, Inquiry Form & GoatCounter Analytics (`data/site_config.json`):** Built-in **Talks / Workshops / Advisory Inquiry** modal (`#inquiryBtn`), one-click **1080×1080 Shareable PNG Result Card**, **WhatsApp Share**, **One-Page Printable A4 PDF Report**, **Historical Major Flood Event Records (2017–2023)** (`data/historical_events.json`), exact RPE disclaimer, and privacy-friendly **GoatCounter** event tracking (`search`, `scenario`, `share_card`, `share_whatsapp`, `share_copy`, `print_pdf`, `inquiry`, `inquiry_submit`).
- **Mobile Quick-Action Dock & Deployment Ready:** Mobile bottom quick-control dock, PWA `manifest.webmanifest`, OpenGraph social preview (`og-preview.png`), and Cloudflare Pages `_headers`.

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
```

## Methodology, Modelling Assumptions & Limitations

1. **Coastal Storm Surge (`hkflood://`):** Static sea-connected bathtub inundation over LandsD `Whole_HK_DTM_5m` (with bridge-piercing river connectivity and freshwater reservoir masking), driven by the official 4 tide-gauge watershed zones (**NP/QB**, **TPK**, **TBT**, **Tai O**; `data/tide_gauge_zones.png`). Does **not** model fine seawalls, demountable flood barriers, pumping stations, hydrodynamic wave routing, or wave overtopping.
2. **Extreme Rainfall Pluvial Ponding (`hkpluvial://`):** Screening-level terrain susceptibility derived from 35m LiDAR **D8 overland flow accumulation + Topographic Wetness/Depression Index (TWI)** (`data/hk_pluvial_35m.png`), with flat-ground sensitivity weighting near official DSD Blockage (239), Drainage Works (16), and Historical Rainstorm Hotspots (12). Effective 1-hr design rainfall scales DSD Stormwater Drainage Manual (SDM) HKO HQ benchmarks (`2-yr 72.5` → `50-yr 134` → `200-yr 155 mm/hr`) by IPCC AR6 / CE77/2021 (DS) rainfall increases (`+5.8%` to `+34.3%`). **Not a 1D/2D urban pipe-network hydraulic model** (underground storm drains and storage tanks such as Tai Hang Tung / Happy Valley are not modelled; shaded areas indicate relative terrain ponding risk, not exact water depth).
3. **Compound Flood Flag:** Triggered when a spot lies in a pluvial flow corridor AND ground elevation is within `+1.5 m` above the local projected sea level (indicating potential high-tide tailwater locking of gravity drains).
4. **Vertical Datum & Today's Tide:** All elevations and projected sea levels use **Hong Kong Principal Datum (mPD)**. HKO open-data tides (Chart Datum `mCD`) are converted via `mPD = mCD − 0.146` and show predicted astronomical tide only (excluding live storm surge).

## Free Public Hosting (Cloudflare Pages / GitHub Pages)

100% static assets (zero build step, zero server required; includes `_headers`, `manifest.webmanifest`, and `og-preview.png` for WhatsApp/Threads/FB preview cards):

- **Cloudflare Pages (Recommended — fastest HK CDN):**
  1. Push this folder to GitHub or drag-and-drop the folder in Cloudflare Dashboard → **Workers & Pages** → **Create** → **Pages** → **Direct Upload**.
  2. `_headers` is automatically applied for immutable LiDAR tile caching.
- **GitHub Pages:**
  1. Push this folder to a GitHub repo.
  2. Go to **Settings → Pages → Deploy from branch (`main` / `/root`)**.
