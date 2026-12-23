import { I18N } from "./i18n.js?v=34";
import { fetchLiveHKO, fetchHKOTides } from "./hko.js?v=22";
import { HKLidarEngine, TIDE_GAUGE_KEYS, TilePackArchive } from "./lidar.js?v=32";
import { searchHKAddress, searchLocalHKPlaces } from "./hk_search.js?v=22";
import { initAnalytics, trackEvent } from "./analytics.js?v=22";
import { downloadShareCard } from "./share_card.js?v=22";
import {
  runMiniIcmSimulation,
  renderDepthFrameToDataUrl,
  renderRiskFrameToDataUrl,
  buildHydrographSvg,
  buildDepthScaleSvg
} from "./mini_icm_controller.js?v=29";

const STYLES = {
  dark: "https://tiles.openfreemap.org/styles/dark",
  light: "https://tiles.openfreemap.org/styles/liberty"
};

const DEFAULT_CAMERA = {
  center: [114.155, 22.325],
  zoom: 11.05,
  pitch: 56,
  bearing: -16
};

const state = {
  lang: "tc",
  theme: "dark",
  surgeMode: "climate", // "climate" | "custom"
  climate: {
    year: "2050",         // "present" | "2030" | "2050" | "2070" | "2100"
    scenario: "SSP2-4.5", // "SSP2-4.5" | "SSP5-8.5"
    bound: "median",      // "median" | "upper"
    returnPeriod: "50"    // "highTide" | "2" | "5" | "10" | "20" | "50" | "100" | "200"
  },
  climateData: null,
  surgeMpd: 3.4, // Used when surgeMode === "custom" (0.0 .. 7.5 mPD)
  floodedKm2: 0,
  selectedId: null,
  customPin: null, // { lat, lng, name_tc, name_en, sub_tc, sub_en }
  activeFlyId: "overview",
  locations: [],
  districts: [],
  hko: null,
  hkoTides: null,
  siteConfig: null,
  activeReportContext: null,
  layers: {
    lidarFlood: true,
    pluvial: true,
    coastal: true,
    works: true,
    blockage: true,
    urban: true,
    historical: true,
    rainfall: true,
    terrain: true,
    buildings: true,
    stormPipes: false // optional DSD stormwater pipe reference overlay (lazy-loaded)
  },
  dsdMeta: {
    blockagePdfEn: "",
    blockagePdfTc: ""
  },
  miniIcm: {
    status: "idle", // "idle" | "running" | "ready" | "error"
    progress: 0,
    stage: "",
    mode: "local", // "local" | "catchment"
    tideMode: "mhhw", // "mhhw" | "sdm11" | "surge"
    lastTideMode: "",
    lastTideMpd: null,
    rainMmHr: null,
    drainMmHr: 30,
    pinKey: "",
    result: null,
    viewMode: "peak", // "peak" | "frame"
    layerMode: "depth", // "depth" | "risk"
    useBuildings: true,
    frameIdx: 5,
    playing: false,
    playTimer: null,
    errorMsg: "",
    runToken: 0
  },
  rattleIcm: {
    appMode: "overview", // "overview" (全港總覽) | "icm" (ICM 工程師工作台)
    available: null, // null (checking) | true | false
    engine: "",
    status: "idle", // "idle" | "running" | "ready" | "error"
    batchStatus: "idle", // "idle" | "running" | "ready" | "error"
    traceStatus: "idle", // "idle" | "loading" | "ready" | "error"
    mode: "1d2d", // "1d" | "2d" | "1d2d"
    scope: "district", // "district" | "viewport" | "catchment"
    districtKey: "viewport", // "viewport" or HK_DISTRICTS key
    districts: [],
    returnPeriod: 50, // 2, 5, 10, 20, 50, 100, 200, 500
    durationMin: 60, // 15, 30, 60, 120, 240, 360, 1440
    pipeTheme: "util", // "q" | "util" | "surcharge"
    surfTheme: "depth", // "depth" | "speed" | "risk"
    viewMode: "peak", // "peak" | "frame"
    frameIdx: 0,
    playing: false,
    playTimer: null,
    floodDimMode: 0, // 0=full territory flood, 1=dimmed 25%, 2=hidden
    icmSelection: null, // { type: "pipe"|"manhole", id, fid, label, lat, lng }
    traceResult: null,
    profileResult: null,
    profileBranchIdx: 0,
    profileInclDn: true,
    lastRunId: "",
    pinKey: "",
    result: null,
    batchResult: null,
    errorMsg: "",
    runToken: 0
  }
};

const lidar = new HKLidarEngine();
const demPack = new TilePackArchive(
  "./data/lidar_tiles.pack",
  "./data/lidar_tiles.idx.json"
);
let map = null;
let hoverPopup = null;
let pipePopup = null;
let customMarker = null;
let surgeTileTimer = null;
let beaconRefreshTimer = null;
let searchDebounceTimer = null;
let searchAbortCtrl = null;
let protocolRegistered = false;
let dataReadyPromise = null;
let bootDismissed = false;
let bootSceneTimer = null;
let lastFloodTileUrl = "";
let lastPluvialTileUrl = "";

function setBootProgress(pct, msgTc, msgEn) {
  const fill = document.getElementById("bootBarFill");
  const status = document.getElementById("bootStatus");
  if (fill) fill.style.width = `${Math.max(10, Math.min(100, pct))}%`;
  if (status && (msgTc || msgEn)) {
    status.textContent =
      state.lang === "en" ? msgEn || msgTc : `${msgTc} · ${msgEn}`;
  }
}

function dismissBootOverlay() {
  if (bootDismissed) return;
  bootDismissed = true;
  if (bootSceneTimer) {
    clearTimeout(bootSceneTimer);
    bootSceneTimer = null;
  }
  setBootProgress(100, "準備就緒", "Ready");
  const el = document.getElementById("bootOverlay");
  if (!el) return;
  el.classList.add("is-done");
  setTimeout(() => {
    el.style.display = "none";
  }, 400);
}

// --- Geometry Helpers ---

function makeCirclePolygon(lng, lat, radiusM, sides = 20) {
  const coords = [];
  const latRad = (lat * Math.PI) / 180;
  const dLat = radiusM / 111320;
  const dLng = radiusM / (111320 * Math.cos(latRad));
  for (let i = 0; i <= sides; i++) {
    const angle = (i / sides) * Math.PI * 2;
    coords.push([
      lng + Math.cos(angle) * dLng,
      lat + Math.sin(angle) * dLat
    ]);
  }
  return { type: "Polygon", coordinates: [coords] };
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function findNearestDistrict(lat, lng, districts) {
  let best = districts[0];
  let bestDist = Infinity;
  for (const d of districts) {
    const dist = haversineKm(lat, lng, d.lat, d.lng);
    if (dist < bestDist) {
      bestDist = dist;
      best = d;
    }
  }
  return best;
}

// --- Active Water Level / Climate Projection Helpers ---

function getActiveClimateEntry() {
  const cd = state.climateData;
  const fallback = {
    levels: { npqb: 3.4, tpk: 3.4, tbt: 3.4, taio: 3.4 },
    slr_m: 0,
    rainfall_inc_pct: 0
  };
  if (!cd) return fallback;

  const { year, scenario, bound, returnPeriod } = state.climate;
  if (year === "present") {
    return {
      levels: cd.present.levels[returnPeriod] || cd.present.levels["50"],
      slr_m: 0,
      rainfall_inc_pct: 0
    };
  }
  const yrObj = cd.projections?.[year];
  const sspObj = yrObj?.[scenario] || yrObj?.["SSP2-4.5"];
  const bndObj = sspObj?.[bound] || sspObj?.median;
  if (!bndObj) return fallback;
  return {
    levels: bndObj.levels[returnPeriod] || bndObj.levels["50"],
    slr_m: Number(bndObj.slr_m || 0),
    rainfall_inc_pct: Number(sspObj.rainfall_inc_pct || 0)
  };
}

function getActiveWaterLevels() {
  if (state.surgeMode === "custom") {
    const v = state.surgeMpd;
    return { npqb: v, tpk: v, tbt: v, taio: v };
  }
  return getActiveClimateEntry().levels;
}

function getMaxActiveWaterLevel() {
  const lv = getActiveWaterLevels();
  return Math.max(lv.npqb, lv.tpk, lv.tbt, lv.taio);
}

function getEffectiveRainMmHr(year, scenario, returnPeriod, rainZoneKey = "hko") {
  const cd = state.climateData;
  if (!cd) return 0;
  const zoneTable = cd.rainfall_zones?.[rainZoneKey]?.base_rain_mm_hr || cd.base_rain_mm_hr;
  const base = Number(zoneTable?.[returnPeriod] ?? cd.base_rain_mm_hr?.[returnPeriod] ?? 0);
  if (base <= 0) return 0;
  const incPct =
    year === "present"
      ? 0
      : Number(cd.projections?.[year]?.[scenario]?.rainfall_inc_pct || 0);
  return base * (1 + incPct / 100.0);
}

function getActiveZoneRainMmHr(lat, lng) {
  if (state.surgeMode !== "climate") return 0;
  const zKey = lidar.getRainZoneKeyAtLatLng(lat, lng);
  return getEffectiveRainMmHr(
    state.climate.year,
    state.climate.scenario,
    state.climate.returnPeriod,
    zKey
  );
}

function getActiveRainMmHr() {
  if (state.surgeMode !== "climate") return 0;
  return getEffectiveRainMmHr(
    state.climate.year,
    state.climate.scenario,
    state.climate.returnPeriod
  );
}

function getPluvialTileUrlTemplate() {
  const horizon = state.climate.year || "present";
  const rain10 = Math.round(getActiveRainMmHr() * 10);
  return `hkpluvial://{z}/{x}/{y}/${horizon}/${rain10}`;
}

function getFloodTileUrlTemplate() {
  const lv = getActiveWaterLevels();
  const c1 = Math.round(lv.npqb * 100);
  const c2 = Math.round(lv.tpk * 100);
  const c3 = Math.round(lv.tbt * 100);
  const c4 = Math.round(lv.taio * 100);
  return `hkflood://{z}/{x}/{y}/${c1}_${c2}_${c3}_${c4}`;
}

function getGaugeDisplayName(gaugeKey) {
  const g = state.climateData?.gauges?.[gaugeKey];
  if (!g) return gaugeKey.toUpperCase();
  return state.lang === "tc" ? `${g.name_tc} (${g.code})` : `${g.name_en} (${g.code})`;
}

function getScenarioSummaryText() {
  const t = I18N[state.lang];
  if (state.surgeMode === "custom") {
    return `${t.modeCustom} +${state.surgeMpd.toFixed(1)} mPD`;
  }
  const { year, scenario, bound, returnPeriod } = state.climate;
  const yrTxt = year === "present" ? t.climateYearPresent : year;
  const rpTxt = t.rpFullLabels[returnPeriod] || returnPeriod;
  if (year === "present") {
    return `${yrTxt} · ${rpTxt}`;
  }
  const bndTxt = bound === "upper" ? t.boundUpper : t.boundMedian;
  return `${yrTxt} · ${scenario} (${bndTxt}) · ${rpTxt}`;
}

// --- Data Loading ---

async function loadAllData() {
  const [dsdCoastalRes, dsdWorksRes, dsdBlockageRes, urbanRes, climateRes, siteCfgRes, histRes] = await Promise.all([
    fetch("./data/dsd_coastal_areas.geojson"),
    fetch("./data/dsd_works.json"),
    fetch("./data/dsd_blockage.json"),
    fetch("./data/urban_flood_hotspots.json"),
    fetch("./data/climate_projections.json"),
    fetch("./data/site_config.json", { cache: "no-cache" }).catch(() => null),
    fetch("./data/historical_events.json").catch(() => null),
    lidar.load()
  ]);

  if (!dsdCoastalRes.ok || !dsdWorksRes.ok || !dsdBlockageRes.ok || !urbanRes.ok || !climateRes.ok) {
    throw new Error("Failed to load Hong Kong flood datasets");
  }

  const dsdCoastalJson = await dsdCoastalRes.json();
  const dsdWorksJson = await dsdWorksRes.json();
  const dsdBlockageJson = await dsdBlockageRes.json();
  const urbanJson = await urbanRes.json();
  state.climateData = await climateRes.json();
  if (siteCfgRes && siteCfgRes.ok) {
    state.siteConfig = await siteCfgRes.json();
    initAnalytics(state.siteConfig?.analytics?.goatcounter_code || "");
  }
  const histJson = histRes && histRes.ok ? await histRes.json() : { events: [] };
  state.districts = urbanJson.districts || [];
  state.dsdMeta.blockagePdfEn = dsdBlockageJson.pdf_en || "";
  state.dsdMeta.blockagePdfTc = dsdBlockageJson.pdf_tc || "";

  const coastalLocations = (dsdCoastalJson.features || []).map((feat) => {
    const p = feat.properties || {};
    const lat = Number(p.LATITUDE ?? feat.geometry?.coordinates?.[1]);
    const lng = Number(p.LONGITUDE ?? feat.geometry?.coordinates?.[0]);
    const nearest = findNearestDistrict(lat, lng, state.districts);
    return {
      id: `dsd-${p.RECORD_ID}`,
      category: "coastal",
      name_en: p.LOCATION_EN || "Coastal Area",
      name_tc: p.LOCATION_TC || p.LOCATION_EN || "沿岸低窪區",
      district_en: nearest?.hko_en || "Hong Kong",
      district_tc: nearest?.tc || "香港",
      hko_district: nearest?.hko_en || "",
      lat,
      lng,
      radius_m: 260,
      trigger_en: null,
      trigger_tc: null,
      measures_en: (p.IMPROVEMENT_MEASURES_EN || "").trim(),
      measures_tc: (p.IMPROVEMENT_MEASURES_TC || "").trim(),
      history_en: (p.REMARK_EN || "").trim(),
      history_tc: (p.REMARK_TC || "").trim(),
      url_en: "https://www.cedd.gov.hk/eng/media-corner/project-reports/index-id-24.html",
      url_tc: "https://www.cedd.gov.hk/tc/media-corner/project-reports/index-id-24.html"
    };
  });

  const worksLocations = (dsdWorksJson.locations || []).map((w) => {
    const nearest = findNearestDistrict(w.lat, w.lng, state.districts);
    return {
      id: w.id,
      category: "works",
      name_en: w.name_en,
      name_tc: w.name_tc,
      district_en: nearest?.hko_en || "Hong Kong",
      district_tc: nearest?.tc || "香港",
      hko_district: nearest?.hko_en || "",
      lat: Number(w.lat),
      lng: Number(w.lng),
      radius_m: 280,
      trigger_en: null,
      trigger_tc: null,
      measures_en: null,
      measures_tc: null,
      history_en: null,
      history_tc: null,
      url_en: w.url_en || dsdWorksJson.source_en,
      url_tc: w.url_tc || dsdWorksJson.source_tc
    };
  });

  const blockageLocations = (dsdBlockageJson.locations || []).map((b) => {
    const nearest = findNearestDistrict(b.lat, b.lng, state.districts);
    return {
      id: b.id,
      category: "blockage",
      name_en: b.name_en,
      name_tc: b.name_tc,
      district_en: nearest?.hko_en || "Hong Kong",
      district_tc: nearest?.tc || "香港",
      hko_district: nearest?.hko_en || "",
      lat: Number(b.lat),
      lng: Number(b.lng),
      radius_m: 110,
      trigger_en: null,
      trigger_tc: null,
      measures_en: null,
      measures_tc: null,
      history_en: null,
      history_tc: null,
      url_en: dsdBlockageJson.pdf_en || dsdBlockageJson.source_en,
      url_tc: dsdBlockageJson.pdf_tc || dsdBlockageJson.source_tc
    };
  });

  const urbanLocations = (urbanJson.urban_hotspots || []).map((u) => ({
    id: u.id,
    category: "urban",
    name_en: u.name_en,
    name_tc: u.name_tc,
    district_en: u.district_en,
    district_tc: u.district_tc,
    hko_district: u.hko_district,
    lat: Number(u.lat),
    lng: Number(u.lng),
    radius_m: Number(u.radius_m || 240),
    trigger_en: u.trigger_en,
    trigger_tc: u.trigger_tc,
    measures_en: u.measures_en,
    measures_tc: u.measures_tc,
    history_en: u.history_en,
    history_tc: u.history_tc,
    url_en: "",
    url_tc: ""
  }));

  const historicalLocations = (histJson.events || []).map((ev) => ({
    id: ev.id,
    category: "historical",
    event_group: ev.event_group,
    event_date: ev.date,
    record_tc: ev.record_tc,
    record_en: ev.record_en,
    summary_tc: ev.summary_tc,
    summary_en: ev.summary_en,
    source_tc: ev.source_tc,
    source_en: ev.source_en,
    name_en: ev.name_en,
    name_tc: ev.name_tc,
    district_en: ev.district_en,
    district_tc: ev.district_tc,
    hko_district: ev.hko_district,
    lat: Number(ev.lat),
    lng: Number(ev.lng),
    radius_m: 180,
    url_en: "",
    url_tc: ""
  }));

  state.locations = [
    ...coastalLocations,
    ...worksLocations,
    ...blockageLocations,
    ...urbanLocations,
    ...historicalLocations
  ];
}

// --- Dynamic 3D GeoJSON Builders ---

function buildFloodGeoJSON() {
  const rainMap = state.hko?.rainfallByDistrict || {};
  const zoneFeatures = [];
  const beaconFeatures = [];
  const labelFeatures = [];
  const blockageFeatures = [];
  const historicalFeatures = [];

  for (const loc of state.locations) {
    if (loc.category === "coastal" && !state.layers.coastal) continue;
    if (loc.category === "works" && !state.layers.works) continue;
    if (loc.category === "blockage" && !state.layers.blockage) continue;
    if (loc.category === "urban" && !state.layers.urban) continue;
    if (loc.category === "historical" && !state.layers.historical) continue;

    const rainMm = rainMap[loc.hko_district]?.max || 0;
    const activeLevels = getActiveWaterLevels();
    const sample = lidar.sample(loc.lat, loc.lng, activeLevels);
    const isSelected = state.selectedId === loc.id;
    const isFloodedNow = Boolean(sample?.isFlooded);

    const elevStr =
      sample && !sample.isOcean ? `+${sample.elevMpd.toFixed(1)} mPD` : "0.0 mPD";

    // Performance & visual clarity: the 239 DSD blockage inlets use a super-fast GPU circle layer
    // (lightweight dots at zoom-out, larger interactive pins + street labels at zoom >= 13.8!)
    if (loc.category === "blockage") {
      blockageFeatures.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: [loc.lng, loc.lat] },
        properties: {
          id: loc.id,
          category: "blockage",
          name: state.lang === "tc" ? loc.name_tc : loc.name_en,
          shortName: getShortName(loc, state.lang),
          isSelected: isSelected ? 1 : 0,
          elevStr
        }
      });
      // Only extrude a sleek 3D highlight pillar if THIS blockage spot is actively selected!
      if (!isSelected) continue;
    }

    // Historical Flood Records (2017-2023) use crisp emerald-teal ring markers
    if (loc.category === "historical") {
      historicalFeatures.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: [loc.lng, loc.lat] },
        properties: {
          id: loc.id,
          category: "historical",
          name: state.lang === "tc" ? loc.name_tc : loc.name_en,
          shortName: getShortName(loc, state.lang),
          isSelected: isSelected ? 1 : 0,
          elevStr
        }
      });
      if (!isSelected) continue;
    }

    let zoneColor = "#06b6d4";
    let beaconColor = "#38bdf8";
    if (loc.category === "works") {
      zoneColor = "#9333ea";
      beaconColor = "#c084fc";
    } else if (loc.category === "blockage") {
      zoneColor = "#d97706";
      beaconColor = "#fbbf24";
    } else if (loc.category === "urban") {
      zoneColor = "#e11d48";
      beaconColor = "#fb7185";
    } else if (loc.category === "historical") {
      zoneColor = "#059669";
      beaconColor = "#34d399";
    }

    if (isFloodedNow && (sample?.waterLevelMpd || 0) >= 3.4 && loc.category === "coastal") {
      zoneColor = "#f43f5e";
      beaconColor = "#fb7185";
    }
    if (isSelected) {
      beaconColor = "#ffffff";
    }

    const props = {
      id: loc.id,
      category: loc.category,
      name: state.lang === "tc" ? loc.name_tc : loc.name_en,
      shortName: getShortName(loc, state.lang),
      zoneColor,
      beaconColor,
      zoneHeight: isFloodedNow ? 36 : 16,
      beaconHeight: Math.round(
        (isSelected ? 420 : isFloodedNow ? 310 : 220) + Math.min(140, rainMm * 2)
      ),
      isSelected: isSelected ? 1 : 0,
      rainMm,
      elevStr
    };

    zoneFeatures.push({
      type: "Feature",
      geometry: makeCirclePolygon(loc.lng, loc.lat, loc.radius_m, 22),
      properties: props
    });

    beaconFeatures.push({
      type: "Feature",
      geometry: makeCirclePolygon(loc.lng, loc.lat, isSelected ? 72 : 50, 6),
      properties: props
    });

    labelFeatures.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: [loc.lng, loc.lat] },
      properties: props
    });
  }

  return {
    zones: { type: "FeatureCollection", features: zoneFeatures },
    beacons: { type: "FeatureCollection", features: beaconFeatures },
    labels: { type: "FeatureCollection", features: labelFeatures },
    blockage: { type: "FeatureCollection", features: blockageFeatures },
    historical: { type: "FeatureCollection", features: historicalFeatures }
  };
}

function buildRainfallGeoJSON() {
  if (!state.layers.rainfall) {
    return { type: "FeatureCollection", features: [] };
  }
  const rainMap = state.hko?.rainfallByDistrict || {};
  const features = [];

  for (const d of state.districts) {
    const mm = rainMap[d.hko_en]?.max || 0;
    if (mm <= 0) continue;

    let color = "#38bdf8";
    if (mm >= 70) color = "#e11d48";
    else if (mm >= 50) color = "#f97316";
    else if (mm >= 30) color = "#f59e0b";
    else if (mm >= 10) color = "#3b82f6";

    features.push({
      type: "Feature",
      geometry: makeCirclePolygon(d.lng, d.lat, 420, 6),
      properties: {
        district: state.lang === "tc" ? d.tc : d.hko_en,
        mm,
        height: Math.max(95, Math.round(mm * 16)),
        color
      }
    });
  }

  return { type: "FeatureCollection", features };
}

function getShortName(loc, lang) {
  const full = lang === "tc" ? loc.name_tc : loc.name_en;
  const cleaned = full.split("﹝")[0].split("（")[0].split("(")[0].trim();
  return cleaned.length > 20 ? cleaned.slice(0, 19) + "…" : cleaned;
}

// --- MapLibre 3D Engine (Official HK 5m LiDAR Terrain + Overlay + Buildings) ---

function syncViewportFocus() {
  if (!map) return;
  const c = map.getCenter();
  lidar.setViewportFocus(c.lng, c.lat, getMapViewBounds());
}

function initMap() {
  // Register native MapLibre in-memory Multi-LOD LiDAR flood tile protocol!
  // MapLibre drapes tiled `raster` sources natively onto 3D Terrain at EVERY zoom level!
  if (!protocolRegistered) {
    protocolRegistered = true;
    maplibregl.addProtocol("hkflood", async (params, abortController) => {
      if (!lidar.ready && dataReadyPromise) await dataReadyPromise;
      const m = params.url.match(
        /^hkflood:\/\/(\d+)\/(\d+)\/(\d+)\/(\d+)_(\d+)_(\d+)_(\d+)$/
      );
      if (!m) return { data: lidar.getEmptyTileBuffer() };
      syncViewportFocus();
      const z = Number(m[1]);
      const x = Number(m[2]);
      const y = Number(m[3]);
      const levels = {
        npqb: Number(m[4]) / 100.0,
        tpk: Number(m[5]) / 100.0,
        tbt: Number(m[6]) / 100.0,
        taio: Number(m[7]) / 100.0
      };
      const buf = await lidar.scheduleTileRender(
        params.url,
        z,
        x,
        y,
        () => lidar.renderTilePng(z, x, y, levels),
        abortController?.signal
      );
      return { data: buf };
    });
    maplibregl.addProtocol("hkpluvial", async (params, abortController) => {
      if (!lidar.ready && dataReadyPromise) await dataReadyPromise;
      const m = params.url.match(/^hkpluvial:\/\/(\d+)\/(\d+)\/(\d+)\/([a-z0-9]+)\/(\d+)$/);
      if (!m) return { data: lidar.getEmptyTileBuffer() };
      syncViewportFocus();
      const z = Number(m[1]);
      const x = Number(m[2]);
      const y = Number(m[3]);
      const horizon = m[4];
      const rainMm = Number(m[5]) / 10.0;
      const buf = await lidar.scheduleTileRender(
        params.url,
        z,
        x,
        y,
        () => lidar.renderPluvialTilePng(z, x, y, rainMm, horizon),
        abortController?.signal
      );
      return { data: buf };
    });
    maplibregl.addProtocol("hkdem", async (params) => {
      const m = params.url.match(/^hkdem:\/\/(\d+)\/(\d+)\/(\d+)$/);
      if (!m) throw new Error("Bad hkdem url");
      const buf = await demPack.getTileBuffer(`${m[1]}/${m[2]}/${m[3]}`);
      if (!buf) throw new Error("DEM tile not found");
      return { data: buf };
    });
  }

  map = new maplibregl.Map({
    container: "map",
    style: STYLES[state.theme],
    center: DEFAULT_CAMERA.center,
    zoom: DEFAULT_CAMERA.zoom,
    pitch: DEFAULT_CAMERA.pitch,
    bearing: DEFAULT_CAMERA.bearing,
    maxPitch: 76,
    minZoom: 9.8,
    maxZoom: 17.5,
    antialias: true,
    attributionControl: false
  });

  map.addControl(
    new maplibregl.AttributionControl({ compact: true }),
    "bottom-right"
  );
  map.addControl(
    new maplibregl.NavigationControl({ visualizePitch: true }),
    "bottom-right"
  );
  map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-right");

  hoverPopup = new maplibregl.Popup({
    closeButton: false,
    closeOnClick: false,
    offset: 14
  });

  pipePopup = new maplibregl.Popup({
    closeButton: true,
    closeOnClick: false,
    maxWidth: "340px",
    className: "pipe-popup-wrap",
    offset: 10
  });
  pipePopup.on("close", () => clearStormwaterSelection());

  map.on("style.load", () => {
    stormwaterStyleLoaded = true;
    setup3DScene().catch((err) => {
      console.warn("setup3DScene error:", err);
      dismissBootOverlay();
    });
  });

  // Zoom-adaptive LOD upgrade & viewport crop refresh after pan/zoom finishes
  map.on("moveend", () => {
    if (state.layers.stormPipes) updateStormwaterStatus();
    syncViewportFocus();
    updateLiDARFloodOverlay(true);
  });

  map.on("click", (e) => {
    const queryLayers = [
      "flood-beacons-3d",
      "historical-points",
      "blockage-points",
      "flood-zones-3d",
      "flood-labels",
      "blockage-labels"
    ].filter((id) => Boolean(map.getLayer(id)));
    const hits = queryLayers.length
      ? map.queryRenderedFeatures(e.point, { layers: queryLayers })
      : [];
    if (hits.length > 0 && hits[0].properties?.id) {
      pipePopup?.remove();
      selectLocation(hits[0].properties.id, true);
      return;
    }

    // Check simulated Rattle ICM 1D nodes & pipes first if active
    if (state.rattleIcm.result) {
      const rBbox = [
        [e.point.x - 8, e.point.y - 8],
        [e.point.x + 8, e.point.y + 8]
      ];
      if (map.getLayer("rattle-icm-nodes-layer")) {
        const rNodeHits = map.queryRenderedFeatures(rBbox, { layers: ["rattle-icm-nodes-layer"] });
        if (rNodeHits.length > 0) {
          openRattleNodePopup(rNodeHits[0].properties || {}, e.lngLat);
          return;
        }
      }
      if (map.getLayer("rattle-icm-pipes-layer")) {
        const rPipeHits = map.queryRenderedFeatures(rBbox, { layers: ["rattle-icm-pipes-layer"] });
        if (rPipeHits.length > 0) {
          openRattlePipePopup(rPipeHits[0].properties || {}, e.lngLat);
          return;
        }
      }
    }

    // Check optional DSD stormwater conduits, culverts & manholes (±9px screen hit-test +
    // 3D-terrain-safe geographic fallback so thin lines & manholes always show ID + info)
    if (state.layers.stormPipes && map.getZoom() >= STORMWATER_PIPE_MINZOOM - 0.5) {
      const picked = pickStormwaterFeature(e.point, e.lngLat, 9);
      if (picked) {
        if (picked.type === "manhole") {
          openStormManholePopup(picked.props, picked.lngLat || e.lngLat);
        } else {
          openStormPipePopup(picked.props, e.lngLat, picked.coords);
        }
        return;
      }
    }

    // Tap anywhere inside Hong Kong LiDAR bounds -> Personal Risk Card!
    pipePopup?.remove();
    clearStormwaterSelection();
    const { lat, lng } = e.lngLat;
    const [west, south, east, north] = lidar.bounds;
    if (lng >= west && lng <= east && lat >= south && lat <= north) {
      inspectCustomPoint(lat, lng, null, false);
    }
  });

  map.on("mousemove", (e) => {
    // 1. Live LiDAR Ground Elevation & Surge Depth cursor telemetry
    updateCursorTelemetry(e.lngLat.lat, e.lngLat.lng);

    // 2. Beacon & Blockage point hover popup
    const queryLayers = [
      "flood-beacons-3d",
      "historical-points",
      "blockage-points",
      "flood-zones-3d"
    ].filter((id) => Boolean(map.getLayer(id)));
    if (!queryLayers.length) return;
    const hits = map.queryRenderedFeatures(e.point, { layers: queryLayers });
    if (hits.length > 0) {
      map.getCanvas().style.cursor = "pointer";
      const p = hits[0].properties;
      const t = I18N[state.lang];
      const tag =
        p.category === "coastal"
          ? t.legendCoastal
          : p.category === "works"
          ? t.legendWorks
          : p.category === "blockage"
          ? t.legendBlockage
          : p.category === "historical"
          ? t.legendHistorical
          : t.legendUrban;
      hoverPopup
        .setLngLat(e.lngLat)
        .setHTML(
          `<div style="font-weight:700;margin-bottom:2px;">${escapeHtml(p.name)}</div>
           <div style="font-size:11px;opacity:0.85;">${escapeHtml(tag)} · LiDAR ${escapeHtml(p.elevStr)}</div>`
        )
        .addTo(map);
    } else {
      // Hover hint for CSDI stormwater manholes, culverts & pipes when layer is active
      if (state.layers.stormPipes && map.getZoom() >= STORMWATER_PIPE_MINZOOM - 0.5) {
        const picked = pickStormwaterFeature(e.point, e.lngLat, 6);
        if (picked) {
          const t = I18N[state.lang];
          map.getCanvas().style.cursor = "pointer";
          if (picked.type === "manhole") {
            const mhTitle = state.lang === "tc" ? "雨水沙井" : "Stormwater Manhole";
            const mhHint = state.lang === "tc" ? "點擊查看高程及連接渠管 ID" : "Click for cover level & connected pipe IDs";
            hoverPopup
              .setLngLat(e.lngLat)
              .setHTML(
                `<div style="font-weight:700;margin-bottom:2px;">${escapeHtml(mhTitle)} ${escapeHtml(picked.props.mhId || "")}</div>
                 <div style="font-size:10.5px;opacity:0.85;">${escapeHtml(mhHint)}</div>`
              )
              .addTo(map);
          } else {
            const pp = picked.props || {};
            const szTxt = formatPipeSizeText(pp);
            const kLbl = t.pipeKindLabels?.[Number(pp.kind) || 0] || "";
            hoverPopup
              .setLngLat(e.lngLat)
              .setHTML(
                `<div style="font-weight:700;margin-bottom:2px;">${escapeHtml(kLbl)} ${escapeHtml(szTxt)}</div>
                 <div style="font-size:10.5px;opacity:0.85;">${escapeHtml(pp.fid ? `${pp.fid} · ` : "")}${escapeHtml(t.pipeHoverHint)}</div>`
              )
              .addTo(map);
          }
          return;
        }
      }
      map.getCanvas().style.cursor = "";
      hoverPopup.remove();
    }
  });
}

function updateCursorTelemetry(lat, lng) {
  const t = I18N[state.lang];
  const valEl = document.getElementById("cursorElevVal");
  const statusEl = document.getElementById("cursorElevStatus");
  if (!valEl || !statusEl) return;

  const activeLevels = getActiveWaterLevels();
  const s = lidar.sample(lat, lng, activeLevels);
  if (!s) {
    valEl.textContent = "-- mPD";
    statusEl.innerHTML = "";
    return;
  }

  const gCode = state.climateData?.gauges?.[s.gaugeKey]?.code || "";
  const gaugePrefix =
    state.surgeMode === "climate" && gCode ? `${gCode} ` : "";

  if (s.isOcean) {
    valEl.textContent = t.cursorOcean;
    statusEl.innerHTML =
      state.surgeMode === "climate" && gCode
        ? `<span class="lidar-tag-safe">${escapeHtml(gCode)} +${s.waterLevelMpd.toFixed(2)}m</span>`
        : "";
    return;
  }

  valEl.textContent = `${s.elevMpd >= 0 ? "+" : ""}${s.elevMpd.toFixed(1)} mPD`;
  if (s.waterLevelMpd <= 0.1) {
    statusEl.innerHTML = "";
  } else if (s.isFlooded) {
    statusEl.innerHTML = `<span class="lidar-tag-flood">${escapeHtml(
      gaugePrefix + t.cursorFloodedTag(s.depthM)
    )}</span>`;
  } else {
    statusEl.innerHTML = `<span class="lidar-tag-safe">${escapeHtml(
      gaugePrefix + t.cursorSafeTag
    )}</span>`;
  }
}

async function setup3DScene() {
  lastFloodTileUrl = "";
  lastPluvialTileUrl = "";
  // 1. Official Hong Kong LandsD 5m LiDAR Terrarium 3D DEM Tiles (packed in data/lidar_tiles.pack)
  if (!map.getSource("hk-lidar-terrain")) {
    map.addSource("hk-lidar-terrain", {
      type: "raster-dem",
      tiles: ["hkdem://{z}/{x}/{y}"],
      tileSize: 256,
      encoding: "terrarium",
      minzoom: 10,
      maxzoom: 13,
      bounds: [113.82, 22.15, 114.44, 22.57]
    });
  }

  applyTerrainToggle();

  const firstSymbolId = findFirstSymbolLayerId();

  // Hillshade from official HK LiDAR DEM for crisp 3D ridges & valleys
  if (!map.getLayer("hk-hillshade")) {
    try {
      map.addLayer(
        {
          id: "hk-hillshade",
          type: "hillshade",
          source: "hk-lidar-terrain",
          paint: {
            "hillshade-exaggeration": state.theme === "dark" ? 0.42 : 0.48,
            "hillshade-shadow-color": state.theme === "dark" ? "#020617" : "#475569",
            "hillshade-highlight-color": state.theme === "dark" ? "#3b4f6e" : "#ffffff"
          }
        },
        firstSymbolId
      );
    } catch (_) {}
  }

  // Add 3D Buildings & Sky right away before awaiting flood datasets so basemap renders immediately!
  if (map.getSource("openmaptiles")) {
    if (!map.getLayer("building-3d")) {
      map.addLayer(
        {
          id: "building-3d",
          source: "openmaptiles",
          "source-layer": "building",
          type: "fill-extrusion",
          minzoom: 13.2,
          paint: {
            "fill-extrusion-color": [
              "interpolate",
              ["linear"],
              ["coalesce", ["get", "render_height"], 10],
              0,
              "#162032",
              40,
              "#22324c",
              120,
              "#324b70",
              250,
              "#466899"
            ],
            "fill-extrusion-height": [
              "interpolate",
              ["linear"],
              ["zoom"],
              13.2,
              0,
              13.7,
              ["coalesce", ["get", "render_height"], 12]
            ],
            "fill-extrusion-base": [
              "interpolate",
              ["linear"],
              ["zoom"],
              13.2,
              0,
              13.7,
              ["coalesce", ["get", "render_min_height"], 0]
            ],
            "fill-extrusion-opacity": 0.85
          }
        },
        firstSymbolId
      );
    }
    applyBuildingsToggle();
  }

  try {
    if (typeof map.setSky === "function") {
      map.setSky(
        state.theme === "dark"
          ? {
              "sky-color": "#060e1f",
              "sky-horizon-blend": 0.45,
              "horizon-color": "#13294b",
              "horizon-fog-blend": 0.5,
              "fog-color": "#091529",
              "fog-ground-blend": 0.2
            }
          : {
              "sky-color": "#7dd3fc",
              "sky-horizon-blend": 0.45,
              "horizon-color": "#e0f2fe",
              "horizon-fog-blend": 0.5,
              "fog-color": "#f0f9ff",
              "fog-ground-blend": 0.15
            }
      );
    }
  } catch (_) {}

  // Ensure LiDAR + DSD + climate datasets are ready before adding flood/pluvial/beacon layers
  if (dataReadyPromise) await dataReadyPromise;

  // 2. Real-Time Multi-LOD Tiled LiDAR Flood Layer (via `hkflood://` custom protocol)
  // Natively draped onto Hong Kong 5m LiDAR 3D Terrain at z=10..15 with automatic LOD 0/1/2 granularity!
  const activeLevels = getActiveWaterLevels();
  const maxActive = getMaxActiveWaterLevel();
  state.floodedKm2 = lidar.getFloodedKm2(activeLevels);
  syncLodBadgeFromZoom();
  renderSurgeControls();

  // 2a. LiDAR Extreme Rainfall Pluvial Ponding Layer (via `hkpluvial://` custom protocol)
  // Placed just beneath coastal surge so inland valleys glow amber/orange/magenta while coastlines keep surge depth colors!
  const activeRain = getActiveRainMmHr();
  const initPluvialUrl = getPluvialTileUrlTemplate();
  lastPluvialTileUrl = initPluvialUrl;
  if (!map.getSource("lidar-pluvial-tiles")) {
    map.addSource("lidar-pluvial-tiles", {
      type: "raster",
      tiles: [initPluvialUrl],
      tileSize: 256,
      minzoom: 9,
      maxzoom: 15,
      bounds: [113.82, 22.15, 114.44, 22.57]
    });
  }

  if (!map.getLayer("lidar-pluvial-layer")) {
    map.addLayer(
      {
        id: "lidar-pluvial-layer",
        type: "raster",
        source: "lidar-pluvial-tiles",
        paint: {
          "raster-opacity": getEffectivePluvialOpacity(activeRain),
          "raster-fade-duration": 0,
          "raster-resampling": "nearest"
        }
      },
      firstSymbolId
    );
  }

  // 2b. Real-Time Multi-LOD Tiled LiDAR Coastal Storm Surge Layer (via `hkflood://` custom protocol)
  const initFloodUrl = getFloodTileUrlTemplate();
  lastFloodTileUrl = initFloodUrl;
  if (!map.getSource("lidar-flood-tiles")) {
    map.addSource("lidar-flood-tiles", {
      type: "raster",
      tiles: [initFloodUrl],
      tileSize: 256,
      minzoom: 9,
      maxzoom: 15,
      bounds: [113.82, 22.15, 114.44, 22.57]
    });
  }

  if (!map.getLayer("lidar-flood-layer")) {
    map.addLayer(
      {
        id: "lidar-flood-layer",
        type: "raster",
        source: "lidar-flood-tiles",
        paint: {
          "raster-opacity": state.layers.lidarFlood && maxActive > 0.1 ? 0.86 : 0,
          "raster-fade-duration": 0,
          "raster-resampling": "nearest"
        }
      },
      firstSymbolId
    );
  }

  // 4b. Optional DSD stormwater pipe reference overlay (drawn above the flood rasters,
  // beneath the flood-risk beacons, blockage points and labels added below)
  ensureStormwaterLayers();

  // 4c. Optional MiniICM bounded 2D catchment flood overlay (if a simulation is active)
  ensureMiniIcmLayers();

  // 4d. Optional Rattle ICM coupled 1D/2D & trace overlays (if active)
  ensureIcmTraceLayers();
  ensureRattleIcmLayers();

  // 5. 3D Flood Risk Beacons, Footprints, Live Rainfall Columns & Labels
  const geo = buildFloodGeoJSON();
  const rainGeo = buildRainfallGeoJSON();

  map.addSource("flood-zones-src", { type: "geojson", data: geo.zones });
  map.addSource("flood-beacons-src", { type: "geojson", data: geo.beacons });
  map.addSource("flood-labels-src", { type: "geojson", data: geo.labels });
  map.addSource("blockage-pts-src", { type: "geojson", data: geo.blockage });
  map.addSource("historical-pts-src", { type: "geojson", data: geo.historical });
  map.addSource("rainfall-3d-src", { type: "geojson", data: rainGeo });

  map.addLayer({
    id: "rainfall-3d-columns",
    type: "fill-extrusion",
    source: "rainfall-3d-src",
    paint: {
      "fill-extrusion-color": ["get", "color"],
      "fill-extrusion-height": ["get", "height"],
      "fill-extrusion-base": 0,
      "fill-extrusion-opacity": 0.55
    }
  });

  map.addLayer({
    id: "flood-zones-3d",
    type: "fill-extrusion",
    source: "flood-zones-src",
    paint: {
      "fill-extrusion-color": ["get", "zoneColor"],
      "fill-extrusion-height": ["get", "zoneHeight"],
      "fill-extrusion-base": 0,
      "fill-extrusion-opacity": 0.26
    }
  });

  map.addLayer({
    id: "flood-zones-outline",
    type: "line",
    source: "flood-zones-src",
    paint: {
      "line-color": ["get", "beaconColor"],
      "line-width": ["case", ["==", ["get", "isSelected"], 1], 3.5, 1.5],
      "line-opacity": 0.92
    }
  });

  map.addLayer({
    id: "flood-beacons-3d",
    type: "fill-extrusion",
    source: "flood-beacons-src",
    paint: {
      "fill-extrusion-color": ["get", "beaconColor"],
      "fill-extrusion-height": ["get", "beaconHeight"],
      "fill-extrusion-base": 0,
      "fill-extrusion-opacity": 0.92
    }
  });

  // 239 Official DSD Locations Prone to Blockage — Zoom-Adaptive Lightweight GPU Circle Layer!
  map.addLayer({
    id: "blockage-points",
    type: "circle",
    source: "blockage-pts-src",
    paint: {
      "circle-radius": [
        "interpolate",
        ["linear"],
        ["zoom"],
        10, 3.2,
        12.5, 4.8,
        14.5, 7.2
      ],
      "circle-color": [
        "case",
        ["==", ["get", "isSelected"], 1],
        "#ffffff",
        "#fbbf24"
      ],
      "circle-opacity": [
        "interpolate",
        ["linear"],
        ["zoom"],
        10, 0.75,
        13, 0.94
      ],
      "circle-stroke-width": [
        "case",
        ["==", ["get", "isSelected"], 1],
        2.5,
        1.1
      ],
      "circle-stroke-color": state.theme === "dark" ? "#0f172a" : "#ffffff"
    }
  });

  // Historical Major Flood Event Records (2017-2023) — Distinct Emerald-Teal Markers
  map.addLayer({
    id: "historical-points",
    type: "circle",
    source: "historical-pts-src",
    paint: {
      "circle-radius": [
        "interpolate",
        ["linear"],
        ["zoom"],
        10, 6,
        13, 8.5,
        15, 11
      ],
      "circle-color": [
        "case",
        ["==", ["get", "isSelected"], 1],
        "#ffffff",
        "#10b981"
      ],
      "circle-opacity": 0.94,
      "circle-stroke-width": 2.2,
      "circle-stroke-color": state.theme === "dark" ? "#ecfdf5" : "#064e3b"
    }
  });

  // Street-level labels for the 239 Blockage points appear cleanly ONLY when zoomed in (z >= 13.8)
  map.addLayer({
    id: "blockage-labels",
    type: "symbol",
    source: "blockage-pts-src",
    minzoom: 13.8,
    layout: {
      "text-field": ["get", "shortName"],
      "text-size": 11,
      "text-offset": [0, 1.15],
      "text-anchor": "top",
      "text-allow-overlap": false,
      "text-optional": true
    },
    paint: {
      "text-color": state.theme === "dark" ? "#fde68a" : "#92400e",
      "text-halo-color":
        state.theme === "dark"
          ? "rgba(6, 11, 20, 0.92)"
          : "rgba(255, 255, 255, 0.95)",
      "text-halo-width": 1.6
    }
  });

  map.addLayer({
    id: "flood-labels",
    type: "symbol",
    source: "flood-labels-src",
    layout: {
      "text-field": ["get", "shortName"],
      "text-size": ["interpolate", ["linear"], ["zoom"], 10, 10.5, 13.5, 13],
      "text-offset": [0, 1.2],
      "text-anchor": "top",
      "text-allow-overlap": false,
      "text-optional": true
    },
    paint: {
      "text-color": state.theme === "dark" ? "#f8fafc" : "#0f172a",
      "text-halo-color":
        state.theme === "dark"
          ? "rgba(6, 11, 20, 0.92)"
          : "rgba(255, 255, 255, 0.95)",
      "text-halo-width": 1.8
    }
  });

  if (!bootDismissed) {
    setBootProgress(88, "正在繪製 3D 地形與水浸圖層…", "Rendering 3D terrain & flood layers…");
    map.once("idle", dismissBootOverlay);
    if (!bootSceneTimer) {
      bootSceneTimer = setTimeout(dismissBootOverlay, 2200);
    }
  }
}

function getMapViewBounds() {
  if (!map) return null;
  const b = map.getBounds();
  return {
    west: b.getWest(),
    south: b.getSouth(),
    east: b.getEast(),
    north: b.getNorth()
  };
}

function syncLodBadgeFromZoom() {
  if (!map || !lidar.ready) return;
  const z = map.getZoom();
  const lod = z >= 13.8 ? 2 : z >= 12.0 ? 1 : 0;
  const info = lidar.getLodInfo(lod);
  updateLodBadge(info.lod, info.granularityM);
}

function updateLodBadge(lod, granularityM) {
  const el = document.getElementById("lodBadge");
  if (!el) return;
  el.className = `lod-badge lod-${lod}`;
  el.textContent = `LOD ${lod} · ${granularityM}m`;
}

function updateLiDARFloodOverlay(fetchHigherLod = false) {
  if (!lidar.ready || !map) return;
  syncLodBadgeFromZoom();
  const viewBounds = getMapViewBounds();

  if (fetchHigherLod) {
    lidar.ensureViewportAssets(map.getZoom(), viewBounds, () => {
      refreshActiveInspector();
    });
    return;
  }

  const activeLevels = getActiveWaterLevels();
  const maxActive = getMaxActiveWaterLevel();
  const activeRain = getActiveRainMmHr();

  syncViewportFocus();

  const nextFloodUrl = getFloodTileUrlTemplate();
  const nextPluvialUrl = getPluvialTileUrlTemplate();
  const floodChanged = nextFloodUrl !== lastFloodTileUrl;
  const pluvialChanged = nextPluvialUrl !== lastPluvialTileUrl;

  if (floodChanged || pluvialChanged) {
    // Discard stale queued off-screen/previous-click tiles before requesting the new generation
    lidar.bumpRenderGen();
  }

  if (floodChanged) {
    const src = map.getSource("lidar-flood-tiles");
    if (src && typeof src.setTiles === "function") {
      lastFloodTileUrl = nextFloodUrl;
      src.setTiles([nextFloodUrl]);
    }
  }

  if (pluvialChanged) {
    const pluvSrc = map.getSource("lidar-pluvial-tiles");
    if (pluvSrc && typeof pluvSrc.setTiles === "function") {
      lastPluvialTileUrl = nextPluvialUrl;
      pluvSrc.setTiles([nextPluvialUrl]);
    }
  }

  const showCoastal = state.layers.lidarFlood && maxActive > 0.1;
  const showPluvial = state.layers.pluvial && activeRain >= 50;

  if (map.getLayer("lidar-flood-layer")) {
    map.setPaintProperty(
      "lidar-flood-layer",
      "raster-opacity",
      showCoastal ? 0.86 : 0
    );
  }
  if (map.getLayer("lidar-pluvial-layer")) {
    map.setPaintProperty(
      "lidar-pluvial-layer",
      "raster-opacity",
      getEffectivePluvialOpacity(activeRain)
    );
  }

  const legendEl = document.getElementById("depthLegend");
  if (legendEl) {
    legendEl.classList.toggle("hidden-legend", !showCoastal && !showPluvial);
  }
  const rainChip = document.getElementById("depthRainLegendChip");
  if (rainChip) {
    rainChip.classList.toggle("hidden", !showPluvial);
  }

  state.floodedKm2 = lidar.getFloodedKm2(activeLevels);
  renderSurgeControls();
}

function findFirstSymbolLayerId() {
  const layers = map.getStyle()?.layers || [];
  for (const l of layers) {
    if (l.type === "symbol" && l.layout?.["text-field"]) {
      return l.id;
    }
  }
  return undefined;
}

function refreshMapData() {
  if (!map || !map.getSource("flood-zones-src")) return;
  const geo = buildFloodGeoJSON();
  map.getSource("flood-zones-src").setData(geo.zones);
  map.getSource("flood-beacons-src").setData(geo.beacons);
  map.getSource("flood-labels-src").setData(geo.labels);
  map.getSource("blockage-pts-src")?.setData(geo.blockage);
  map.getSource("historical-pts-src")?.setData(geo.historical);
  map.getSource("rainfall-3d-src").setData(buildRainfallGeoJSON());
}

function applyTerrainToggle() {
  if (!map || !map.getSource("hk-lidar-terrain")) return;
  if (state.layers.terrain) {
    map.setTerrain({ source: "hk-lidar-terrain", exaggeration: 1.45 });
  } else {
    map.setTerrain(null);
  }
  if (map.getLayer("hk-hillshade")) {
    map.setLayoutProperty(
      "hk-hillshade",
      "visibility",
      state.layers.terrain ? "visible" : "none"
    );
  }
}

// --- Optional DSD Stormwater Pipe Reference Overlay ---
// Official DSD Drainage Records (CSDI), stormwater layers only, pre-compacted into
// ./data/stormwater_pipes.json by scripts/build_stormwater_pipes.py.
// Reference geometry only: NOT a pipe-network hydraulic model.
const STORMWATER_DATA_URL = "./data/stormwater_pipes.json?v=34";
const STORMWATER_PIPE_MINZOOM = 13;
const STORMWATER_MANHOLE_MINZOOM = 15;
const STORMWATER_LAYER_IDS = [
  "stormwater-culverts",
  "stormwater-pipes",
  "stormwater-manholes",
  "stormwater-selected-line",
  "stormwater-selected-point"
];
let stormwaterDataPromise = null;
let stormwaterGeo = null; // { pipes, culverts, manholes }
let stormwaterIndex = null; // { step, pipeBuckets, mhBuckets }
let stormwaterStatus = "idle"; // idle | loading | ready | error
let stormwaterStyleWaitBound = false;
let stormwaterStyleWaitTimer = null;

function buildStormwaterSpatialIndex(geo) {
  const step = 0.002; // ~200m grid buckets
  const pipeBuckets = new Map();
  const mhBuckets = new Map();
  const addPipe = (feat) => {
    const coords = feat.geometry?.coordinates;
    if (!coords || coords.length < 2) return;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < coords.length; i++) {
      const x = coords[i][0], y = coords[i][1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const bx0 = Math.floor(minX / step), bx1 = Math.floor(maxX / step);
    const by0 = Math.floor(minY / step), by1 = Math.floor(maxY / step);
    const rec = { props: feat.properties, coords };
    for (let bx = bx0; bx <= bx1; bx++) {
      for (let by = by0; by <= by1; by++) {
        const key = `${bx}_${by}`;
        let arr = pipeBuckets.get(key);
        if (!arr) { arr = []; pipeBuckets.set(key, arr); }
        arr.push(rec);
      }
    }
  };
  for (const f of geo.culverts.features) addPipe(f);
  for (const f of geo.pipes.features) addPipe(f);
  for (const f of geo.manholes.features) {
    const [lon, lat] = f.geometry.coordinates;
    const key = `${Math.floor(lon / step)}_${Math.floor(lat / step)}`;
    let arr = mhBuckets.get(key);
    if (!arr) { arr = []; mhBuckets.set(key, arr); }
    arr.push({ props: f.properties, lon, lat });
  }
  return { step, pipeBuckets, mhBuckets };
}

function pointToSegDistM(lon, lat, x1, y1, x2, y2) {
  const cosLat = Math.cos((lat * Math.PI) / 180.0);
  const kx = 111320.0 * cosLat;
  const ky = 110740.0;
  const px = (lon - x1) * kx, py = (lat - y1) * ky;
  const dx = (x2 - x1) * kx, dy = (y2 - y1) * ky;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 1e-9 ? (px * dx + py * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - t * dx, py - t * dy);
}

function findConnectedPipesNear(lon, lat, radiusM = 12) {
  if (!stormwaterIndex) return [];
  const { step, pipeBuckets } = stormwaterIndex;
  const bx = Math.floor(lon / step), by = Math.floor(lat / step);
  const seen = new Set();
  const out = [];
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const bucket = pipeBuckets.get(`${bx + dx}_${by + dy}`);
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const rec = bucket[i];
        const fid = rec.props?.fid || `${rec.coords[0][0]}_${rec.coords[0][1]}_${i}`;
        if (seen.has(fid)) continue;
        let best = Infinity;
        for (let k = 0; k < rec.coords.length - 1; k++) {
          const d = pointToSegDistM(lon, lat, rec.coords[k][0], rec.coords[k][1], rec.coords[k + 1][0], rec.coords[k + 1][1]);
          if (d < best) best = d;
        }
        if (best <= radiusM) {
          seen.add(fid);
          out.push({ distM: best, props: rec.props, coords: rec.coords });
        }
      }
    }
  }
  out.sort((a, b) => a.distM - b.distM);
  return out;
}

function pickStormwaterFeature(point, lngLat, pxTol = 9) {
  if (!map || !state.layers.stormPipes) return null;
  const zoom = map.getZoom();
  const bbox = [
    [point.x - pxTol, point.y - pxTol],
    [point.x + pxTol, point.y + pxTol]
  ];
  // 1. Check visible manholes at zoom >= 15 first if directly clicked
  if (zoom >= STORMWATER_MANHOLE_MINZOOM && map.getLayer("stormwater-manholes")) {
    const mhHits = map.queryRenderedFeatures(bbox, { layers: ["stormwater-manholes"] });
    if (mhHits.length > 0) {
      const f = mhHits[0];
      const c = f.geometry?.coordinates;
      return {
        type: "manhole",
        props: f.properties || {},
        lngLat: c ? { lng: c[0], lat: c[1] } : lngLat
      };
    }
  }
  // 2. Check rendered culverts & pipes
  const pipeLayers = ["stormwater-culverts", "stormwater-pipes"].filter((id) => Boolean(map.getLayer(id)));
  if (pipeLayers.length) {
    const pipeHits = map.queryRenderedFeatures(bbox, { layers: pipeLayers });
    if (pipeHits.length > 0) {
      const f = pipeHits[0];
      return {
        type: "pipe",
        props: f.properties || {},
        coords: f.geometry?.type === "LineString" ? f.geometry.coordinates : null
      };
    }
  }
  // 3. 3D-terrain-safe geographic fallback (prevents missed hits when terrain pitch shifts thin lines)
  if (stormwaterIndex && lngLat) {
    const maxDistM = zoom >= 17 ? 8 : zoom >= 15 ? 14 : 24;
    if (zoom >= STORMWATER_MANHOLE_MINZOOM) {
      const { step, mhBuckets } = stormwaterIndex;
      const bx = Math.floor(lngLat.lng / step), by = Math.floor(lngLat.lat / step);
      let bestMh = null;
      let bestD = maxDistM * 0.65;
      const cosLat = Math.cos((lngLat.lat * Math.PI) / 180.0);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const b = mhBuckets.get(`${bx + dx}_${by + dy}`);
          if (!b) continue;
          for (let i = 0; i < b.length; i++) {
            const m = b[i];
            const d = Math.hypot((m.lon - lngLat.lng) * 111320 * cosLat, (m.lat - lngLat.lat) * 110740);
            if (d < bestD) { bestD = d; bestMh = m; }
          }
        }
      }
      if (bestMh) {
        return { type: "manhole", props: bestMh.props, lngLat: { lng: bestMh.lon, lat: bestMh.lat } };
      }
    }
    const nearPipes = findConnectedPipesNear(lngLat.lng, lngLat.lat, maxDistM);
    if (nearPipes.length > 0) {
      return { type: "pipe", props: nearPipes[0].props, coords: nearPipes[0].coords };
    }
  }
  return null;
}

function setStormwaterSelection(lineCoords, pointCoord) {
  if (!map) return;
  const lSrc = map.getSource("stormwater-selected-line-src");
  if (lSrc) {
    lSrc.setData({
      type: "FeatureCollection",
      features: lineCoords
        ? [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: lineCoords } }]
        : []
    });
  }
  const pSrc = map.getSource("stormwater-selected-point-src");
  if (pSrc) {
    pSrc.setData({
      type: "FeatureCollection",
      features: pointCoord
        ? [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: pointCoord } }]
        : []
    });
  }
}

function clearStormwaterSelection() {
  setStormwaterSelection(null, null);
}

function linesToGeoJSON(lines, lineAttrs, materials, kinds) {
  const features = [];
  const hasAttrs = Array.isArray(lineAttrs) && lineAttrs.length === lines.length;
  const mats = Array.isArray(materials) ? materials : [];
  for (let idx = 0; idx < lines.length; idx++) {
    const flat = lines[idx];
    if (!kinds.includes(flat[0])) continue;
    const coords = [];
    for (let i = 1; i + 1 < flat.length; i += 2) coords.push([flat[i], flat[i + 1]]);
    if (coords.length < 2) continue;
    const props = { kind: flat[0] };
    if (hasAttrs) {
      const a = lineAttrs[idx];
      props.w = Number(a[0]) || 0;
      props.h = Number(a[1]) || 0;
      props.c = Number(a[2]) || 1;
      props.us = a[3] === null || a[3] === undefined ? null : Number(a[3]);
      props.ds = a[4] === null || a[4] === undefined ? null : Number(a[4]);
      props.len = Number(a[5]) || 0;
      props.mat = mats[Number(a[6]) || 0] || "";
      props.fid = a[7] || "";
    }
    features.push({ type: "Feature", properties: props, geometry: { type: "LineString", coordinates: coords } });
  }
  return { type: "FeatureCollection", features };
}

function formatPipeSizeText(props) {
  const kind = Number(props?.kind) || 0;
  const w = Number(props?.w) || 0;
  const h = Number(props?.h) || 0;
  const cells = Math.max(1, Number(props?.c) || 1);
  if (w <= 0) return "--";
  const prefix = cells > 1 ? `${cells} × ` : "";
  if (kind === 2 || (h > 0 && h !== w)) {
    return `${prefix}${w} × ${h > 0 ? h : w} mm`;
  }
  return `${prefix}Ø ${w} mm`;
}

function computePipeHydraulics(props) {
  const kind = Number(props?.kind) || 0;
  const wMm = Number(props?.w) || 0;
  const hMm = Number(props?.h) || 0;
  const cells = Math.max(1, Number(props?.c) || 1);
  const lenM = Number(props?.len) || 0;
  const usRaw = props?.us;
  const dsRaw = props?.ds;
  const us = usRaw === null || usRaw === undefined || usRaw === "" || !Number.isFinite(Number(usRaw)) ? null : Number(usRaw);
  const ds = dsRaw === null || dsRaw === undefined || dsRaw === "" || !Number.isFinite(Number(dsRaw)) ? null : Number(dsRaw);

  if (wMm <= 0) return null;
  const wM = wMm / 1000.0;
  const hM = (hMm > 0 ? hMm : wMm) / 1000.0;
  const isRect = kind === 2 || (hMm > 0 && hMm !== wMm);
  const areaOne = isRect ? wM * hM : Math.PI * 0.25 * wM * wM;
  const perimOne = isRect ? 2.0 * (wM + hM) : Math.PI * wM;
  const rh = areaOne / Math.max(perimOne, 1e-6);
  const totalArea = areaOne * cells;

  let slope = 0.005;
  let isActualSlope = false;
  let isAdverse = false;
  if (us !== null && ds !== null && lenM >= 1.0) {
    if (ds > us + 0.01) {
      isAdverse = true;
    } else {
      const sRaw = (us - ds) / lenM;
      if (sRaw >= 0.0002 && sRaw <= 0.30) {
        slope = sRaw;
        isActualSlope = true;
      }
    }
  }

  const manningN = 0.015;
  const vFull = (1.0 / manningN) * Math.pow(rh, 2.0 / 3.0) * Math.sqrt(slope);
  const qFull = totalArea * vFull;
  return { wM, hM, cells, isRect, totalArea, slope, isActualSlope, isAdverse, us, ds, lenM, vFull, qFull };
}

function openStormPipePopup(props, lngLat, lineCoords = null) {
  if (!map || !pipePopup) return;
  setStormwaterSelection(lineCoords, null);
  const t = I18N[state.lang];
  const kind = Number(props?.kind) || 0;
  const kindLabel = t.pipeKindLabels?.[kind] || "Stormwater Pipe";
  const sizeText = formatPipeSizeText(props);
  const hyd = computePipeHydraulics(props);
  const fid = props?.fid ? String(props.fid) : "";
  const mat = props?.mat ? String(props.mat) : "--";

  const activeLevels = getActiveWaterLevels();
  const gKey = lidar.getGaugeKeyAtLatLng(lngLat.lat, lngLat.lng);
  const seaMpd = Number(activeLevels[gKey] || 0);
  const gName = getGaugeDisplayName(gKey);

  let invText = t.pipeMissingInvert;
  let slopeText = `1:${Math.round(1 / 0.005)}${t.pipeNominalSlopeTag}`;
  let tideHtml = `<div class="pipe-popup-tide">${escapeHtml(t.pipeTideNoIl)}</div>`;

  if (hyd) {
    if (hyd.us !== null && hyd.ds !== null) {
      invText = `${hyd.us.toFixed(2)} → ${hyd.ds.toFixed(2)}`;
    } else if (hyd.us !== null) {
      invText = `US ${hyd.us.toFixed(2)} / DS --`;
    } else if (hyd.ds !== null) {
      invText = `US -- / DS ${hyd.ds.toFixed(2)}`;
    }

    if (hyd.isActualSlope) {
      slopeText = `1:${Math.max(1, Math.round(1 / hyd.slope))} (${(hyd.slope * 100).toFixed(2)}%)`;
    } else if (hyd.isAdverse) {
      slopeText = `${t.pipeNominalSlopeTag}${t.pipeAdverseSlope}`;
    }

    if (hyd.ds !== null && seaMpd > 0.1) {
      const crown = hyd.ds + hyd.hM;
      if (seaMpd >= crown) {
        tideHtml = `<div class="pipe-popup-tide is-submerged">${escapeHtml(t.pipeTideSubmerged(seaMpd, gName))}</div>`;
      } else if (seaMpd > hyd.ds) {
        tideHtml = `<div class="pipe-popup-tide is-partial">${escapeHtml(t.pipeTidePartial(seaMpd, gName))}</div>`;
      } else {
        tideHtml = `<div class="pipe-popup-tide is-free">${escapeHtml(t.pipeTideFree(seaMpd, gName))}</div>`;
      }
    }
  }

  const lenStr = hyd && hyd.lenM > 0 ? `${hyd.lenM.toFixed(1)} m` : "--";
  const qStr = hyd ? `${hyd.qFull >= 10 ? hyd.qFull.toFixed(1) : hyd.qFull.toFixed(2)} m³/s` : "--";
  const vStr = hyd ? `${hyd.vFull.toFixed(2)} m/s` : "--";
  const tc = state.lang === "tc";

  state.rattleIcm.icmSelection = {
    type: "pipe",
    id: fid || sizeText,
    fid,
    label: `${kindLabel} ${fid || ""} (${sizeText})`.trim(),
    lat: lngLat.lat,
    lng: lngLat.lng
  };
  syncIcmToolbar();

  const html = `
    <div class="pipe-popup">
      <div class="pipe-popup-head">
        <span class="pipe-popup-badge ${kind === 2 ? "is-culvert" : ""}">${escapeHtml(kindLabel)}</span>
        <span class="pipe-popup-id">${escapeHtml(fid || sizeText)}</span>
      </div>
      <div class="pipe-popup-grid">
        <span class="pipe-popup-lbl">${escapeHtml(tc ? "CSDI 編號 (ID)" : "CSDI Feature ID")}</span><span class="pipe-popup-val">${escapeHtml(fid || "--")}</span>
        <span class="pipe-popup-lbl">${escapeHtml(t.pipeSizeLabel)}</span><span class="pipe-popup-val">${escapeHtml(sizeText)}</span>
        <span class="pipe-popup-lbl">${escapeHtml(t.pipeMaterialLabel)}</span><span class="pipe-popup-val">${escapeHtml(mat)}</span>
        <span class="pipe-popup-lbl">${escapeHtml(t.pipeLengthLabel)}</span><span class="pipe-popup-val">${escapeHtml(lenStr)}</span>
        <span class="pipe-popup-lbl">${escapeHtml(t.pipeInvertLabel)}</span><span class="pipe-popup-val">${escapeHtml(invText)}</span>
        <span class="pipe-popup-lbl">${escapeHtml(t.pipeSlopeLabel)}</span><span class="pipe-popup-val">${escapeHtml(slopeText)}</span>
        <span class="pipe-popup-lbl">${escapeHtml(t.pipeCapacityLabel)}</span><span class="pipe-popup-val is-cap">${escapeHtml(qStr)}</span>
        <span class="pipe-popup-lbl">${escapeHtml(t.pipeVelLabel)}</span><span class="pipe-popup-val">${escapeHtml(vStr)}</span>
      </div>
      ${tideHtml}
      <div class="pipe-popup-icm-grid">
        <button type="button" class="pipe-popup-icm-btn is-accent" data-icm-act="profile" data-fid="${escapeHtml(fid)}" data-lat="${lngLat.lat.toFixed(5)}" data-lng="${lngLat.lng.toFixed(5)}">${escapeHtml(tc ? "📈 上游水力縱剖面" : "📈 Hydraulic Profile")}</button>
        <button type="button" class="pipe-popup-icm-btn" data-icm-act="upstream" data-fid="${escapeHtml(fid)}" data-lat="${lngLat.lat.toFixed(5)}" data-lng="${lngLat.lng.toFixed(5)}">${escapeHtml(tc ? "⬆ 追蹤上游管網" : "⬆ Upstream Pipes")}</button>
        <button type="button" class="pipe-popup-icm-btn" data-icm-act="catchment" data-fid="${escapeHtml(fid)}" data-lat="${lngLat.lat.toFixed(5)}" data-lng="${lngLat.lng.toFixed(5)}">${escapeHtml(tc ? "🗺️ 上游集水區" : "🗺️ Catchment")}</button>
        <button type="button" class="pipe-popup-icm-btn is-accent" data-icm-act="run" data-fid="${escapeHtml(fid)}" data-lat="${lngLat.lat.toFixed(5)}" data-lng="${lngLat.lng.toFixed(5)}">${escapeHtml(tc ? "⚡ 模擬整區 2D+1D" : "⚡ Run District 2D+1D")}</button>
      </div>
      <div class="pipe-popup-note">${escapeHtml(t.pipePopupFootnote)}</div>
    </div>`;

  hoverPopup?.remove();
  pipePopup.setLngLat(lngLat).setHTML(html).addTo(map);
  bindPipePopupActions();
}

function openStormManholePopup(props, lngLat) {
  if (!map || !pipePopup) return;
  const lon = Number(props?.lon ?? lngLat.lng);
  const lat = Number(props?.lat ?? lngLat.lat);
  setStormwaterSelection(null, [lon, lat]);

  const tc = state.lang === "tc";
  const mhId = props?.mhId || `SMH-${Math.abs(Math.round(lon * 1e5)) % 100000}`;
  const clOff = props?.cl !== null && props?.cl !== undefined && props?.cl !== "" && Number.isFinite(Number(props.cl)) ? Number(props.cl) : null;
  const ilOff = props?.il !== null && props?.il !== undefined && props?.il !== "" && Number.isFinite(Number(props.il)) ? Number(props.il) : null;
  const mat = props?.mat ? String(props.mat) : "--";

  const activeLevels = getActiveWaterLevels();
  const s = lidar.sample(lat, lon, activeLevels);
  const lidarElev = s && Number.isFinite(s.elevMpd) ? s.elevMpd : null;
  const effCl = clOff !== null ? clOff : lidarElev;
  const coverStr = clOff !== null
    ? `${clOff.toFixed(2)} mPD (${tc ? "CSDI 官方 CL" : "Official CL"})`
    : lidarElev !== null
    ? `${lidarElev.toFixed(2)} mPD (${tc ? "LiDAR 地面推算" : "LiDAR est."})`
    : "--";

  const connected = findConnectedPipesNear(lon, lat, 14).slice(0, 5);
  let totalQ = 0;
  let minConnInv = Infinity;
  const connHtml = connected.length
    ? connected
        .map((c) => {
          const hyd = computePipeHydraulics(c.props);
          if (hyd) {
            totalQ += hyd.qFull;
            if (hyd.us !== null && hyd.us < minConnInv) minConnInv = hyd.us;
            if (hyd.ds !== null && hyd.ds < minConnInv) minConnInv = hyd.ds;
          }
          const fid = c.props?.fid || "--";
          const sz = formatPipeSizeText(c.props);
          const ilTag = hyd && (hyd.us !== null || hyd.ds !== null)
            ? ` · IL ${hyd.us !== null ? hyd.us.toFixed(2) : "--"}→${hyd.ds !== null ? hyd.ds.toFixed(2) : "--"}`
            : "";
          const q = hyd ? ` · ${hyd.qFull.toFixed(2)} m³/s` : "";
          return `<div class="pipe-popup-conn-row"><span>${escapeHtml(fid)}</span><span>${escapeHtml(sz + ilTag + q)}</span></div>`;
        })
        .join("")
    : `<div class="pipe-popup-note">${escapeHtml(tc ? "14m 內未檢出連接渠管記錄" : "No connected CSDI conduits within 14m")}</div>`;

  const effIl = ilOff !== null ? ilOff : Number.isFinite(minConnInv) ? minConnInv : null;
  const invStr = ilOff !== null
    ? `${ilOff.toFixed(2)} mPD (${tc ? "CSDI 官方 IL" : "Official IL"})`
    : Number.isFinite(minConnInv)
    ? `${minConnInv.toFixed(2)} mPD (${tc ? "由相連渠管渠底推算" : "From connected pipes"})`
    : (tc ? "CSDI 未提供" : "N/A");
  const depthStr = effCl !== null && effIl !== null && effCl > effIl
    ? `${(effCl - effIl).toFixed(2)} m`
    : "--";

  const firstConnFid = connected[0]?.props?.fid || "";
  state.rattleIcm.icmSelection = {
    type: "manhole",
    id: mhId,
    fid: firstConnFid,
    label: `${tc ? "沙井" : "MH"} ${mhId}${effIl !== null ? ` (IL ${effIl.toFixed(2)}m)` : ""}`,
    lat,
    lng: lon
  };
  syncIcmToolbar();

  const html = `
    <div class="pipe-popup">
      <div class="pipe-popup-head">
        <span class="pipe-popup-badge">${escapeHtml(tc ? "雨水沙井 (Node)" : "Stormwater Manhole")}</span>
        <span class="pipe-popup-id">${escapeHtml(mhId)}</span>
      </div>
      <div class="pipe-popup-grid">
        <span class="pipe-popup-lbl">${escapeHtml(tc ? "CSDI 沙井編號 (ID)" : "Official Manhole ID")}</span><span class="pipe-popup-val">${escapeHtml(mhId)}</span>
        <span class="pipe-popup-lbl">${escapeHtml(tc ? "井蓋高程 (Cover Level)" : "Cover Level (CL)")}</span><span class="pipe-popup-val">${escapeHtml(coverStr)}</span>
        <span class="pipe-popup-lbl">${escapeHtml(tc ? "渠底高程 (Invert Level)" : "Invert Level (IL)")}</span><span class="pipe-popup-val is-cap">${escapeHtml(invStr)}</span>
        <span class="pipe-popup-lbl">${escapeHtml(tc ? "沙井深度 (CL − IL)" : "Manhole Depth")}</span><span class="pipe-popup-val">${escapeHtml(depthStr)}</span>
        <span class="pipe-popup-lbl">${escapeHtml(tc ? "物料" : "Material")}</span><span class="pipe-popup-val">${escapeHtml(mat)}</span>
        <span class="pipe-popup-lbl">${escapeHtml(tc ? "相連渠管總滿管流量" : "Connected Capacity")}</span><span class="pipe-popup-val">${connected.length ? `${totalQ.toFixed(2)} m³/s` : "--"}</span>
        <span class="pipe-popup-lbl">${escapeHtml(tc ? "座標 (WGS84)" : "Coords (WGS84)")}</span><span class="pipe-popup-val">${lat.toFixed(5)}, ${lon.toFixed(5)}</span>
      </div>
      <div class="pipe-popup-conn-title">${escapeHtml(tc ? `連接 CSDI 渠管（${connected.length} 條）` : `Connected CSDI Conduits (${connected.length})`)}</div>
      <div class="pipe-popup-conn-list">${connHtml}</div>
      <div class="pipe-popup-icm-grid">
        <button type="button" class="pipe-popup-icm-btn is-accent" data-icm-act="profile" data-fid="${escapeHtml(firstConnFid)}" data-lat="${lat.toFixed(5)}" data-lng="${lon.toFixed(5)}">${escapeHtml(tc ? "📈 上游水力縱剖面" : "📈 Hydraulic Profile")}</button>
        <button type="button" class="pipe-popup-icm-btn" data-icm-act="upstream" data-fid="${escapeHtml(firstConnFid)}" data-lat="${lat.toFixed(5)}" data-lng="${lon.toFixed(5)}">${escapeHtml(tc ? "⬆ 追蹤上游管網" : "⬆ Upstream Pipes")}</button>
        <button type="button" class="pipe-popup-icm-btn" data-icm-act="catchment" data-fid="${escapeHtml(firstConnFid)}" data-lat="${lat.toFixed(5)}" data-lng="${lon.toFixed(5)}">${escapeHtml(tc ? "🗺️ 上游集水區" : "🗺️ Catchment")}</button>
        <button type="button" class="pipe-popup-icm-btn is-accent" data-icm-act="run" data-fid="${escapeHtml(firstConnFid)}" data-lat="${lat.toFixed(5)}" data-lng="${lon.toFixed(5)}">${escapeHtml(tc ? "⚡ 模擬整區 2D+1D" : "⚡ Run District 2D+1D")}</button>
      </div>
    </div>`;

  hoverPopup?.remove();
  pipePopup.setLngLat([lon, lat]).setHTML(html).addTo(map);
  bindPipePopupActions();
}

function openRattleNodePopup(props, lngLat) {
  if (!map || !pipePopup) return;
  const tc = state.lang === "tc";
  const sur = Number(props?.surcharged) === 1;
  const isOut = Number(props?.outfall) === 1;
  const badge = isOut
    ? (tc ? "1D 排放口" : "1D Outfall")
    : sur
    ? (tc ? "🚨 1D 溢流沙井" : "🚨 Surcharged Manhole")
    : (tc ? "1D 沙井節點" : "1D Manhole Node");
  const fb = Number(props?.freeboard ?? 0);
  const fVol = Number(props?.flood_vol ?? 0);
  const html = `
    <div class="pipe-popup">
      <div class="pipe-popup-head">
        <span class="pipe-popup-badge ${sur ? "is-surcharged" : ""}">${escapeHtml(badge)}</span>
        <span class="pipe-popup-id">${escapeHtml(String(props?.mh_id || `N-${props?.nid ?? ""}`))}</span>
      </div>
      <div class="pipe-popup-grid">
        <span class="pipe-popup-lbl">${escapeHtml(tc ? "井蓋高程 (Cover Level)" : "Cover Level (mPD)")}</span><span class="pipe-popup-val">${Number(props?.ground || 0).toFixed(2)} mPD</span>
        <span class="pipe-popup-lbl">${escapeHtml(tc ? "渠底高程 (Invert Level)" : "Invert Level (mPD)")}</span><span class="pipe-popup-val">${Number(props?.inv || 0).toFixed(2)} mPD</span>
        <span class="pipe-popup-lbl">${escapeHtml(tc ? "模擬最高水位 (Peak HGL)" : "Peak HGL (mPD)")}</span><span class="pipe-popup-val is-cap">${Number(props?.hgl || 0).toFixed(2)} mPD</span>
        <span class="pipe-popup-lbl">${escapeHtml(tc ? "乾舷 / 頂水餘量 (Freeboard)" : "Freeboard (m)")}</span><span class="pipe-popup-val" style="${fb <= 0.05 ? "color:#f87171;" : ""}">${fb.toFixed(2)} m</span>
        <span class="pipe-popup-lbl">${escapeHtml(tc ? "最高井內水深" : "Peak Node Depth")}</span><span class="pipe-popup-val">${Number(props?.depth || 0).toFixed(2)} m</span>
        <span class="pipe-popup-lbl">${escapeHtml(tc ? "累計溢流量 (1D→2D)" : "Flood Volume (1D→2D)")}</span><span class="pipe-popup-val">${fVol.toFixed(1)} m³</span>
      </div>
    </div>`;
  hoverPopup?.remove();
  pipePopup.setLngLat(lngLat).setHTML(html).addTo(map);
}

function openRattlePipePopup(props, lngLat) {
  if (!map || !pipePopup) return;
  const tc = state.lang === "tc";
  const st = Number(props?.sur_state) || 0;
  const fid = String(props?.fid || "");
  const stLbl = st === 2 ? (tc ? "🚨 溢流頂水" : "🚨 Flooded") : st === 1 ? (tc ? "⚠️ 滿管有壓" : "⚠️ Pressurized") : (tc ? "✅ 明渠無壓" : "✅ Free-Surface");
  state.rattleIcm.icmSelection = {
    type: "pipe",
    id: fid || "PIPE",
    fid,
    label: `${tc ? "1D 渠管" : "1D Pipe"} ${fid} (Ø ${Number(props?.w_mm || 0)} mm)`,
    lat: lngLat.lat,
    lng: lngLat.lng
  };
  syncIcmToolbar();
  const html = `
    <div class="pipe-popup">
      <div class="pipe-popup-head">
        <span class="pipe-popup-badge ${st === 2 ? "is-surcharged" : ""}">${escapeHtml(tc ? "Rattle ICM 1D 渠管結果" : "Rattle ICM 1D Conduit")}</span>
        <span class="pipe-popup-id">${escapeHtml(fid || "--")}</span>
      </div>
      <div class="pipe-popup-grid">
        <span class="pipe-popup-lbl">${escapeHtml(tc ? "流態" : "Flow State")}</span><span class="pipe-popup-val">${escapeHtml(stLbl)}</span>
        <span class="pipe-popup-lbl">${escapeHtml(tc ? "尺寸" : "Size")}</span><span class="pipe-popup-val">${Number(props?.w_mm || 0)} × ${Number(props?.h_mm || 0)} mm</span>
        <span class="pipe-popup-lbl">${escapeHtml(tc ? "模擬最高流量 (Peak Q)" : "Peak Q")}</span><span class="pipe-popup-val is-cap">${Number(props?.peak_q || 0).toFixed(3)} m³/s</span>
        <span class="pipe-popup-lbl">${escapeHtml(tc ? "滿管能力 (Q_full)" : "Full Capacity (Q_full)")}</span><span class="pipe-popup-val">${Number(props?.q_full || 0).toFixed(2)} m³/s</span>
        <span class="pipe-popup-lbl">${escapeHtml(tc ? "管網使用率 (Q / Q_full)" : "Utilization (Q / Q_full)")}</span><span class="pipe-popup-val" style="${Number(props?.util_pct || 0) >= 95 ? "color:#f87171;" : ""}">${Number(props?.util_pct || 0).toFixed(1)}%</span>
        <span class="pipe-popup-lbl">${escapeHtml(tc ? "最高流速 (Peak v)" : "Peak Velocity")}</span><span class="pipe-popup-val">${Number(props?.peak_v || 0).toFixed(2)} m/s</span>
      </div>
      <div class="pipe-popup-icm-grid">
        <button type="button" class="pipe-popup-icm-btn is-accent" data-icm-act="profile" data-fid="${escapeHtml(fid)}" data-lat="${lngLat.lat.toFixed(5)}" data-lng="${lngLat.lng.toFixed(5)}">${escapeHtml(tc ? "📈 上游水力縱剖面" : "📈 Upstream Profile")}</button>
        <button type="button" class="pipe-popup-icm-btn" data-icm-act="catchment" data-fid="${escapeHtml(fid)}" data-lat="${lngLat.lat.toFixed(5)}" data-lng="${lngLat.lng.toFixed(5)}">${escapeHtml(tc ? "🗺️ 上游集水區" : "🗺️ Catchment")}</button>
      </div>
    </div>`;
  hoverPopup?.remove();
  pipePopup.setLngLat(lngLat).setHTML(html).addTo(map);
  bindPipePopupActions();
}

function bindPipePopupActions() {
  const el = pipePopup?.getElement?.();
  if (!el) return;
  el.querySelectorAll("[data-icm-act]").forEach((btn) => {
    btn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const act = btn.dataset.icmAct;
      const lat = Number(btn.dataset.lat);
      const lng = Number(btn.dataset.lng);
      const fid = btn.dataset.fid || "";
      pipePopup?.remove();
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
      if (state.rattleIcm.appMode !== "icm") setAppMode("icm", false);
      inspectCustomPoint(lat, lng, null, false);
      if (act === "profile") {
        await openIcmHydraulicProfile(lat, lng, fid, 0);
      } else if (act === "run") {
        await executeRattleIcmRun(lat, lng, null);
        await openIcmHydraulicProfile(lat, lng, fid, 0);
      } else {
        await runIcmTrace(act, lat, lng, fid);
        setTimeout(() => {
          document.getElementById("icmTraceCard")?.scrollIntoView({ behavior: "smooth", block: "start" });
        }, 120);
      }
    });
  });
}

function manholesToGeoJSON(flat, mhAttrs, materials) {
  const features = [];
  const hasAttrs = Array.isArray(mhAttrs) && mhAttrs.length * 2 === flat.length;
  const mats = Array.isArray(materials) ? materials : [];
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const idx = i / 2;
    const lon = flat[i];
    const lat = flat[i + 1];
    let cl = null, il = null, mat = "", mhId = `SMH-${String(idx + 1).padStart(5, "0")}`;
    if (hasAttrs) {
      const a = mhAttrs[idx];
      cl = a[0] === null || a[0] === undefined ? null : Number(a[0]);
      il = a[1] === null || a[1] === undefined ? null : Number(a[1]);
      mat = mats[Number(a[2]) || 0] || "";
      if (a[3]) mhId = String(a[3]);
    }
    features.push({
      type: "Feature",
      properties: { mhId, cl, il, mat, lon, lat },
      geometry: { type: "Point", coordinates: [lon, lat] }
    });
  }
  return { type: "FeatureCollection", features };
}

function loadStormwaterData() {
  if (!stormwaterDataPromise) {
    stormwaterStatus = "loading";
    updateStormwaterStatus();
    stormwaterDataPromise = fetch(STORMWATER_DATA_URL)
      .then((res) => {
        if (!res.ok) throw new Error(`stormwater data HTTP ${res.status}`);
        return res.json();
      })
      .then((d) => {
        stormwaterStatus = "ready";
        return d;
      })
      .catch((err) => {
        console.warn("Stormwater pipe overlay failed to load:", err);
        stormwaterStatus = "error";
        stormwaterDataPromise = null; // allow retry when toggled again
        updateStormwaterStatus();
        return null;
      })
      .then((d) => {
        if (!d) return;
        const lines = Array.isArray(d.lines) ? d.lines : [];
        const lineAttrs = Array.isArray(d.line_attrs) ? d.line_attrs : null;
        const mhAttrs = Array.isArray(d.manhole_attrs) ? d.manhole_attrs : null;
        const materials = Array.isArray(d.materials) ? d.materials : [];
        stormwaterGeo = {
          pipes: linesToGeoJSON(lines, lineAttrs, materials, [0, 1]),
          culverts: linesToGeoJSON(lines, lineAttrs, materials, [2]),
          manholes: manholesToGeoJSON(Array.isArray(d.manholes) ? d.manholes : [], mhAttrs, materials)
        };
        stormwaterIndex = buildStormwaterSpatialIndex(stormwaterGeo);
        try {
          ensureStormwaterLayers();
        } catch (err) {
          console.warn("Stormwater pipe overlay could not be drawn yet:", err);
        }
        updateStormwaterStatus();
        return stormwaterGeo;
      });
  }
  return stormwaterDataPromise;
}

// map.isStyleLoaded() also waits for every source/tile, and can stay false while the
// LiDAR terrain keeps streaming; the style itself is ready once style.load has fired.
let stormwaterStyleLoaded = false;
function isStormwaterStyleReady() {
  if (!map) return false;
  if (stormwaterStyleLoaded) return true;
  try {
    return Boolean(map.isStyleLoaded() || (map.getStyle() && map.getStyle().layers));
  } catch (_) {
    return false;
  }
}

function ensureStormwaterLayers() {
  if (!map || !state.layers.stormPipes) return;
  // Called from the layer toggle too: the basemap style may still be loading
  if (!isStormwaterStyleReady() && !map.getSource("stormwater-pipes-src")) {
    if (!stormwaterStyleWaitBound) {
      stormwaterStyleWaitBound = true;
      // "idle" may never fire (e.g. terrain tiles still streaming), so also poll
      const retry = () => {
        if (!stormwaterStyleWaitBound) return;
        if (isStormwaterStyleReady() || map.getSource("stormwater-pipes-src")) {
          stormwaterStyleWaitBound = false;
          clearInterval(stormwaterStyleWaitTimer);
          stormwaterStyleWaitTimer = null;
          ensureStormwaterLayers();
        }
      };
      stormwaterStyleWaitTimer = setInterval(retry, 400);
      map.once("idle", retry);
    }
    if (!stormwaterGeo) loadStormwaterData();
    return;
  }
  if (!stormwaterGeo) {
    loadStormwaterData();
    return;
  }
  if (!map.getSource("stormwater-pipes-src")) {
    map.addSource("stormwater-pipes-src", { type: "geojson", data: stormwaterGeo.pipes });
    map.addSource("stormwater-culverts-src", { type: "geojson", data: stormwaterGeo.culverts });
    map.addSource("stormwater-manholes-src", { type: "geojson", data: stormwaterGeo.manholes });
    map.addSource("stormwater-selected-line-src", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addSource("stormwater-selected-point-src", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  }
  // Insert beneath the first flood-risk overlay added after the rasters, if present
  const beforeId = ["rainfall-3d-columns", "flood-zones-3d"].find((id) => map.getLayer(id));
  const dark = state.theme === "dark";
  if (!map.getLayer("stormwater-culverts")) {
    map.addLayer({
      id: "stormwater-culverts",
      type: "line",
      source: "stormwater-culverts-src",
      minzoom: STORMWATER_PIPE_MINZOOM,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": dark ? "#5eead4" : "#0f766e",
        "line-width": ["interpolate", ["linear"], ["zoom"], 13, 1.8, 15, 3.6, 17.5, 6.4],
        "line-opacity": 0.92
      }
    }, beforeId);
  }
  if (!map.getLayer("stormwater-pipes")) {
    map.addLayer({
      id: "stormwater-pipes",
      type: "line",
      source: "stormwater-pipes-src",
      minzoom: STORMWATER_PIPE_MINZOOM,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": dark ? "#38bdf8" : "#0369a1",
        "line-width": [
          "interpolate",
          ["linear"],
          ["zoom"],
          13, ["case", [">=", ["coalesce", ["get", "w"], 0], 1200], 1.4, 0.7],
          15, ["case", [">=", ["coalesce", ["get", "w"], 0], 1200], 3.0, [">=", ["coalesce", ["get", "w"], 0], 600], 2.0, 1.3],
          17.5, ["case", [">=", ["coalesce", ["get", "w"], 0], 1200], 5.4, [">=", ["coalesce", ["get", "w"], 0], 600], 3.8, 2.5]
        ],
        "line-opacity": 0.9
      }
    }, beforeId);
  }
  if (!map.getLayer("stormwater-manholes")) {
    map.addLayer({
      id: "stormwater-manholes",
      type: "circle",
      source: "stormwater-manholes-src",
      minzoom: STORMWATER_MANHOLE_MINZOOM,
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 15, 2.2, 17.5, 4.6],
        "circle-color": dark ? "#e0f2fe" : "#ffffff",
        "circle-stroke-color": dark ? "#38bdf8" : "#0369a1",
        "circle-stroke-width": 1.4,
        "circle-opacity": 0.92
      }
    }, beforeId);
  }
  if (!map.getLayer("stormwater-selected-line")) {
    map.addLayer({
      id: "stormwater-selected-line",
      type: "line",
      source: "stormwater-selected-line-src",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#fbbf24",
        "line-width": 6,
        "line-opacity": 0.95
      }
    }, beforeId);
  }
  if (!map.getLayer("stormwater-selected-point")) {
    map.addLayer({
      id: "stormwater-selected-point",
      type: "circle",
      source: "stormwater-selected-point-src",
      paint: {
        "circle-radius": 7.5,
        "circle-color": "#fbbf24",
        "circle-stroke-color": "#0f172a",
        "circle-stroke-width": 2
      }
    }, beforeId);
  }
  applyStormwaterVisibility();
}

function applyStormwaterVisibility() {
  if (!map) return;
  for (const id of STORMWATER_LAYER_IDS) {
    if (map.getLayer(id)) {
      map.setLayoutProperty(id, "visibility", state.layers.stormPipes ? "visible" : "none");
    }
  }
}

function updateStormwaterStatus() {
  const el = document.getElementById("stormPipeStatus");
  if (!el) return;
  const t = I18N[state.lang];
  el.classList.remove("is-error");
  if (!state.layers.stormPipes) {
    el.classList.add("hidden");
    return;
  }
  el.classList.remove("hidden");
  if (stormwaterStatus === "loading") {
    el.textContent = t.stormPipeLoading;
  } else if (stormwaterStatus === "error") {
    el.textContent = t.stormPipeError;
    el.classList.add("is-error");
  } else if (map && map.getZoom() < STORMWATER_PIPE_MINZOOM) {
    el.textContent = `${t.stormPipeZoomHint} ${t.stormPipeNote}`;
  } else {
    el.textContent = t.stormPipeNote;
  }
}

function applyBuildingsToggle() {
  if (!map || !map.getLayer("building-3d")) return;
  map.setLayoutProperty(
    "building-3d",
    "visibility",
    state.layers.buildings ? "visible" : "none"
  );
}

// --- Selection, Custom Pin, Fly-To & Preparedness Inspector ---

function clearCustomMarker() {
  if (customMarker) {
    customMarker.remove();
    customMarker = null;
  }
}

function setCustomMarker(lng, lat) {
  clearCustomMarker();
  if (!map) return;
  const el = document.createElement("div");
  el.style.cssText =
    "width:18px;height:18px;border-radius:50%;background:#38bdf8;border:3px solid #ffffff;box-shadow:0 0 0 6px rgba(56,189,248,0.32), 0 4px 14px rgba(0,0,0,0.5);";
  customMarker = new maplibregl.Marker({ element: el })
    .setLngLat([lng, lat])
    .addTo(map);
}

// --- MiniICM Click-to-Trace Catchment & Bounded 2D Simulation ---

function getEffectivePluvialOpacity(activeRain = getActiveRainMmHr()) {
  if (!state.layers.pluvial || activeRain < 50) return 0;
  return state.miniIcm.result ? 0.14 : 0.84;
}

function syncPluvialLayerOpacity() {
  if (!map || !map.getLayer("lidar-pluvial-layer")) return;
  map.setPaintProperty("lidar-pluvial-layer", "raster-opacity", getEffectivePluvialOpacity());
}

function getMiniIcmImageCoords(bounds) {
  const [west, south, east, north] = bounds;
  return [
    [west, north],
    [east, north],
    [east, south],
    [west, south]
  ];
}

function getMiniIcmActiveFrameUrl() {
  const mi = state.miniIcm;
  if (!mi.result) return null;
  const { sim } = mi.result;
  if (mi.layerMode === "risk" && sim.riskFrame) {
    return renderRiskFrameToDataUrl(sim.riskFrame, sim.nx, sim.ny);
  }
  const frame =
    mi.viewMode === "frame" && sim.frames[mi.frameIdx]
      ? sim.frames[mi.frameIdx]
      : sim.peakFrame;
  return renderDepthFrameToDataUrl(frame, sim.nx, sim.ny);
}

function ensureMiniIcmLayers() {
  const mi = state.miniIcm;
  if (!map || !isStormwaterStyleReady() || !mi.result) return;

  const { traced, sim } = mi.result;
  const url = getMiniIcmActiveFrameUrl();
  const coords = getMiniIcmImageCoords(sim.bounds);
  if (!url) return;

  const firstSymbol = findFirstSymbolLayerId();
  const beforeId =
    (firstSymbol && firstSymbol !== "blockage-labels" && firstSymbol !== "flood-labels" ? firstSymbol : null) ||
    ["stormwater-culverts", "rainfall-3d-columns", "flood-zones-3d"].find((id) => map.getLayer(id));

  const depthSrc = map.getSource("mini-icm-depth-src");
  if (!depthSrc) {
    map.addSource("mini-icm-depth-src", {
      type: "image",
      url,
      coordinates: coords
    });
  } else if (typeof depthSrc.updateImage === "function") {
    depthSrc.updateImage({ url, coordinates: coords });
  }

  if (!map.getLayer("mini-icm-depth-layer")) {
    map.addLayer(
      {
        id: "mini-icm-depth-layer",
        type: "raster",
        source: "mini-icm-depth-src",
        paint: {
          "raster-opacity": 0.88,
          "raster-fade-duration": 0,
          "raster-resampling": "linear"
        }
      },
      beforeId
    );
  }

  const catchSrc = map.getSource("mini-icm-catchment-src");
  if (!catchSrc) {
    map.addSource("mini-icm-catchment-src", { type: "geojson", data: traced.catchmentGeoJSON });
  } else {
    catchSrc.setData(traced.catchmentGeoJSON);
  }

  if (!map.getLayer("mini-icm-catchment-fill")) {
    map.addLayer(
      {
        id: "mini-icm-catchment-fill",
        type: "fill",
        source: "mini-icm-catchment-src",
        paint: {
          "fill-color": "#38bdf8",
          "fill-opacity": 0.08
        }
      },
      beforeId
    );
  }
  if (!map.getLayer("mini-icm-catchment-line")) {
    map.addLayer(
      {
        id: "mini-icm-catchment-line",
        type: "line",
        source: "mini-icm-catchment-src",
        paint: {
          "line-color": state.theme === "dark" ? "#38bdf8" : "#0284c7",
          "line-width": 2.0,
          "line-dasharray": [3, 2],
          "line-opacity": 0.9
        }
      },
      beforeId
    );
  }

  const flowSrc = map.getSource("mini-icm-flowpath-src");
  const outfallGeo = {
    type: "FeatureCollection",
    features: traced.outfall
      ? [
          {
            type: "Feature",
            properties: { isOcean: traced.outfall.isOcean ? 1 : 0 },
            geometry: { type: "Point", coordinates: [traced.outfall.lng, traced.outfall.lat] }
          }
        ]
      : []
  };
  if (!flowSrc) {
    map.addSource("mini-icm-flowpath-src", { type: "geojson", data: traced.flowPathGeoJSON });
  } else {
    flowSrc.setData(traced.flowPathGeoJSON);
  }
  const outSrc = map.getSource("mini-icm-outfall-src");
  if (!outSrc) {
    map.addSource("mini-icm-outfall-src", { type: "geojson", data: outfallGeo });
  } else {
    outSrc.setData(outfallGeo);
  }

  if (!map.getLayer("mini-icm-flowpath-line")) {
    map.addLayer(
      {
        id: "mini-icm-flowpath-line",
        type: "line",
        source: "mini-icm-flowpath-src",
        paint: {
          "line-color": state.theme === "dark" ? "#2dd4bf" : "#0f766e",
          "line-width": 2.6,
          "line-dasharray": [2, 1.5],
          "line-opacity": 0.95
        }
      },
      beforeId
    );
  }
  if (!map.getLayer("mini-icm-outfall-pt")) {
    map.addLayer(
      {
        id: "mini-icm-outfall-pt",
        type: "circle",
        source: "mini-icm-outfall-src",
        paint: {
          "circle-radius": 6,
          "circle-color": "#14b8a6",
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 2
        }
      },
      beforeId
    );
  }
  syncPluvialLayerOpacity();
}

function stopMiniIcmPlayback() {
  if (state.miniIcm.playTimer) {
    clearInterval(state.miniIcm.playTimer);
    state.miniIcm.playTimer = null;
  }
  state.miniIcm.playing = false;
}

function clearMiniIcmOverlay() {
  stopMiniIcmPlayback();
  state.miniIcm.runToken++;
  state.miniIcm.result = null;
  state.miniIcm.status = "idle";
  state.miniIcm.progress = 0;
  state.miniIcm.errorMsg = "";
  if (map) {
    const layers = [
      "mini-icm-outfall-pt",
      "mini-icm-flowpath-line",
      "mini-icm-catchment-line",
      "mini-icm-catchment-fill",
      "mini-icm-depth-layer"
    ];
    for (const id of layers) {
      if (map.getLayer(id)) map.removeLayer(id);
    }
    const sources = [
      "mini-icm-outfall-src",
      "mini-icm-flowpath-src",
      "mini-icm-catchment-src",
      "mini-icm-depth-src"
    ];
    for (const id of sources) {
      if (map.getSource(id)) map.removeSource(id);
    }
  }
  syncPluvialLayerOpacity();
  refreshActiveInspector();
}

function getDefaultMiniIcmRain(lat = null, lng = null) {
  if (state.miniIcm.rainMmHr !== null) return state.miniIcm.rainMmHr;
  const activeRain =
    lat !== null && lng !== null
      ? getActiveZoneRainMmHr(lat, lng)
      : getActiveRainMmHr();
  return Math.round(Math.max(30, Math.min(260, activeRain >= 50 ? activeRain : 134)));
}

function getMiniIcmTideInfo(lat, lng, coastalSample = null) {
  const cd = state.climateData;
  const gaugeKey = coastalSample?.gaugeKey || lidar.getGaugeKeyAtLatLng(lat, lng);
  const entry = getActiveClimateEntry();
  const isClimate = state.surgeMode === "climate";
  const slrM = isClimate ? Number(entry.slr_m || 0) : 0;
  const mhhwBase = Number(cd?.mhhw_mpd?.[gaugeKey] ?? 2.01);
  const mhhwMpd = mhhwBase + slrM;

  // Official HK DSD SDM Table 11 Case I (Rain-Dominant):
  // 200/100/50-yr rain -> 10-yr sea level; 10/5/2-yr rain -> 2-yr sea level
  const rpRaw = state.climate.returnPeriod;
  const rpNum = Number(rpRaw);
  const sdm11PairRp = isClimate && rpNum > 0 && rpNum < 50 ? "2" : "10";
  let sdm11Mpd = Number(cd?.present?.levels?.[sdm11PairRp]?.[gaugeKey] ?? mhhwMpd);
  if (isClimate && state.climate.year !== "present") {
    const yrLevels =
      cd?.projections?.[state.climate.year]?.[state.climate.scenario]?.[state.climate.bound]?.levels?.[sdm11PairRp];
    if (yrLevels && Number.isFinite(Number(yrLevels[gaugeKey]))) {
      sdm11Mpd = Number(yrLevels[gaugeKey]);
    }
  }

  const activeLevels = getActiveWaterLevels();
  const surgeMpd = Number(coastalSample?.waterLevelMpd ?? activeLevels[gaugeKey] ?? mhhwMpd);
  const mode = ["mhhw", "sdm11", "surge"].includes(state.miniIcm.tideMode)
    ? state.miniIcm.tideMode
    : "mhhw";
  const tideMpd = mode === "sdm11" ? sdm11Mpd : mode === "surge" ? surgeMpd : mhhwMpd;
  return { mode, tideMpd, mhhwMpd, sdm11Mpd, sdm11PairRp, surgeMpd, gaugeKey, slrM };
}

function buildMiniIcmCardHtml(lat, lng, isOcean, coastalSample = null) {
  const t = I18N[state.lang];
  const mi = state.miniIcm;
  const pinKey = `${lat.toFixed(5)},${lng.toFixed(5)}`;
  const rainVal = getDefaultMiniIcmRain(lat, lng);
  const drainVal = mi.drainMmHr;
  const isRunning = mi.status === "running";
  const hasMatchResult = mi.result && mi.pinKey === pinKey;
  const zKey = lidar.getRainZoneKeyAtLatLng(lat, lng);
  const zoneLabel = t.rainZoneLabels?.[zKey] || zKey;
  const zoneRainRound = Math.round(getActiveZoneRainMmHr(lat, lng) || getActiveRainMmHr() || 134);
  const hkoRainRound = Math.round(getActiveRainMmHr() || 134);
  const rainHintHtml =
    mi.rainMmHr !== null
      ? `${escapeHtml(t.miniIcmRainHintCustom(zoneLabel, zoneRainRound))}<button type="button" id="icmRainResetBtn" class="mini-icm-reset-link" ${isRunning ? "disabled" : ""}>${escapeHtml(t.miniIcmRainResetBtn)}</button>`
      : state.surgeMode === "climate" && getActiveRainMmHr() >= 50
      ? escapeHtml(t.miniIcmRainHintAuto(zoneLabel, zoneRainRound, hkoRainRound))
      : escapeHtml(t.miniIcmRainHintCustom(zoneLabel, zoneRainRound));
  const tideInfo = getMiniIcmTideInfo(lat, lng, coastalSample);
  const tideModeLabels = t.miniIcmTideModes || { mhhw: "MHHW+SLR", sdm11: "SDM Table 11", surge: "Extreme Surge" };
  const tideHintFn = t.miniIcmTideHints?.[tideInfo.mode];
  const tideHintTxt = tideHintFn ? tideHintFn(tideInfo.tideMpd, tideInfo.sdm11PairRp) : "";

  if (isOcean) {
    return `
      <div class="info-card mini-icm-card">
        <div class="mini-icm-header">
          <span class="info-label" style="margin-bottom:0;">${escapeHtml(t.miniIcmTitle)}</span>
          <span class="mini-icm-badge">${escapeHtml(t.miniIcmBadge)}</span>
        </div>
        <div style="font-size:11.5px;color:var(--text-secondary);margin-top:6px;line-height:1.45;">
          ${escapeHtml(t.miniIcmOceanHint)}
        </div>
      </div>`;
  }

  let bodyHtml = `
    <div class="mini-icm-desc">${escapeHtml(t.miniIcmDesc)}</div>
    <div class="mini-icm-mode-row" role="group" aria-label="Simulation Mode">
      <button type="button" class="clim-chip ${mi.mode === "local" ? "active" : ""}" data-icm-mode="local" ${isRunning ? "disabled" : ""}>${escapeHtml(t.miniIcmModeLocal)}</button>
      <button type="button" class="clim-chip ${mi.mode === "catchment" ? "active" : ""}" data-icm-mode="catchment" ${isRunning ? "disabled" : ""}>${escapeHtml(t.miniIcmModeCatchment)}</button>
    </div>
    <div class="mini-icm-mode-hint">${escapeHtml(mi.mode === "catchment" ? t.miniIcmModeCatchmentHint : t.miniIcmModeLocalHint)}</div>
    <div class="mini-icm-tide-row">
      <div class="mini-icm-tide-head">
        <span>${escapeHtml(t.miniIcmTideLabel)}</span>
        <strong id="icmTideVal">+${tideInfo.tideMpd.toFixed(2)} mPD</strong>
      </div>
      <div class="mini-icm-presets is-3col" role="group" aria-label="Outfall Tailwater Mode">
        <button type="button" class="mini-icm-preset-chip mini-icm-tide-chip ${tideInfo.mode === "mhhw" ? "active" : ""}" data-icm-tide="mhhw" ${isRunning ? "disabled" : ""}>
          <span>${escapeHtml(tideModeLabels.mhhw)}</span>
          <span class="mini-icm-preset-sub">+${tideInfo.mhhwMpd.toFixed(2)}m</span>
        </button>
        <button type="button" class="mini-icm-preset-chip mini-icm-tide-chip ${tideInfo.mode === "sdm11" ? "active" : ""}" data-icm-tide="sdm11" ${isRunning ? "disabled" : ""}>
          <span>${escapeHtml(tideModeLabels.sdm11)}</span>
          <span class="mini-icm-preset-sub">+${tideInfo.sdm11Mpd.toFixed(2)}m</span>
        </button>
        <button type="button" class="mini-icm-preset-chip mini-icm-tide-chip ${tideInfo.mode === "surge" ? "active" : ""}" data-icm-tide="surge" ${isRunning ? "disabled" : ""}>
          <span>${escapeHtml(tideModeLabels.surge)}</span>
          <span class="mini-icm-preset-sub">+${tideInfo.surgeMpd.toFixed(2)}m</span>
        </button>
      </div>
      <div id="icmTideHint" class="mini-icm-field-hint">${escapeHtml(tideHintTxt)}</div>
    </div>
    <div class="mini-icm-sliders">
      <label class="mini-icm-slider-row">
        <span>${escapeHtml(t.miniIcmRainLabel)}: <strong id="icmRainVal">${rainVal}</strong> mm/h</span>
        <div class="mini-icm-presets" role="group" aria-label="HK Rainstorm Presets">
          ${(t.miniIcmRainPresets || [])
            .map(
              (p) =>
                `<button type="button" class="mini-icm-preset-chip ${p.cls} ${rainVal === p.v ? "active" : ""}" data-icm-rain="${p.v}" ${isRunning ? "disabled" : ""}>${escapeHtml(p.label)}</button>`
            )
            .join("")}
        </div>
        <input id="icmRainSlider" type="range" min="30" max="260" step="1" value="${rainVal}" ${isRunning ? "disabled" : ""} />
        <div id="icmRainHint" class="mini-icm-field-hint">${rainHintHtml}</div>
      </label>
      <label class="mini-icm-slider-row">
        <span>${escapeHtml(t.miniIcmDrainLabel)}: <strong id="icmDrainVal">${drainVal}</strong> mm/h</span>
        <div class="mini-icm-presets is-3col" role="group" aria-label="Storm Drain Presets">
          ${(t.miniIcmDrainPresets || [])
            .map(
              (p) =>
                `<button type="button" class="mini-icm-preset-chip ${drainVal === p.v ? "active" : ""}" data-icm-drain="${p.v}" ${isRunning ? "disabled" : ""}>${escapeHtml(p.label)}</button>`
            )
            .join("")}
        </div>
        <input id="icmDrainSlider" type="range" min="0" max="80" step="5" value="${drainVal}" ${isRunning ? "disabled" : ""} />
        <div class="mini-icm-field-hint">${escapeHtml(t.miniIcmDrainHint || "")}</div>
      </label>
      <label class="mini-icm-bldg-toggle">
        <input id="icmBuildingsChk" type="checkbox" ${mi.useBuildings ? "checked" : ""} ${isRunning ? "disabled" : ""} />
        <span>${escapeHtml(t.miniIcmBuildingsToggle)}</span>
      </label>
    </div>
    <div class="mini-icm-actions">
      <button id="icmRunBtn" type="button" class="btn btn-primary mini-icm-run-btn" ${isRunning ? "disabled" : ""}>
        ${escapeHtml(isRunning ? `${t.miniIcmRunningBtn} ${mi.progress}%` : t.miniIcmRunBtn)}
      </button>
      ${
        mi.result
          ? `<button id="icmClearBtn" type="button" class="btn mini-icm-clear-btn">${escapeHtml(t.miniIcmClearBtn)}</button>`
          : ""
      }
    </div>`;

  if (isRunning) {
    const stageText =
      mi.stage === "trace"
        ? t.miniIcmStageTrace
        : mi.stage === "dem"
        ? t.miniIcmStageDem
        : t.miniIcmStageSolve;
    bodyHtml += `
      <div class="mini-icm-progress-wrap">
        <div class="mini-icm-progress-bar"><div class="mini-icm-progress-fill" style="width:${mi.progress}%"></div></div>
        <div class="mini-icm-progress-txt">${escapeHtml(stageText)} (${mi.progress}%)</div>
      </div>`;
  } else if (mi.status === "error" && mi.errorMsg) {
    bodyHtml += `<div class="mini-icm-error">${escapeHtml(mi.errorMsg)}</div>`;
  }

  if (hasMatchResult) {
    const { traced, sim, demSource } = mi.result;
    const isFrame = mi.viewMode === "frame";
    const isRiskLayer = mi.layerMode === "risk";
    const curMin = isFrame && sim.timesMin[mi.frameIdx] ? sim.timesMin[mi.frameIdx] : 90;
    const svg = buildHydrographSvg(mi.result, isFrame ? mi.frameIdx : -1, state.lang);
    const riskCls = Math.min(4, Math.max(0, Number(sim.peakPointRiskClass) || 0));
    const riskLabels = Array.isArray(t.miniIcmRiskLabels) ? t.miniIcmRiskLabels : ["None", "Low", "Medium", "High", "Extreme"];
    const riskLabel = riskLabels[riskCls] || "None";
    const highExtArea = ((sim.hazardAreaM2?.high || 0) + (sim.hazardAreaM2?.extreme || 0));
    const highExtFmt = highExtArea >= 10000 ? `${(highExtArea / 10000).toFixed(2)} ha` : `${highExtArea.toLocaleString()} m²`;
    const diagParts = [];
    if ((sim.buildingCellsBlocked || 0) > 0) diagParts.push(`${state.lang === "tc" ? "建築阻擋" : "Buildings"} ${sim.buildingCellsBlocked}`);
    if ((sim.ruralCellPct || 0) > 0) diagParts.push(`${state.lang === "tc" ? "山坡入滲" : "Rural CN"} ${sim.ruralCellPct}%`);
    if ((sim.externalTribCount || 0) > 0) diagParts.push(`${state.lang === "tc" ? "外部支流" : "Ext Tribs"} ${sim.externalTribCount} (+${(sim.externalTribAreaKm2 || 0).toFixed(2)} km²)`);
    if (sim.hasTunnelIntercept) diagParts.push(state.lang === "tc" ? "已計截洪隧道" : "Tunnel Intercept");
    if (Number.isFinite(mi.lastTideMpd)) diagParts.push(`${state.lang === "tc" ? "潮位" : "Tide"} +${mi.lastTideMpd.toFixed(2)}m`);
    if ((sim.massBalance?.coastalInM3 || 0) > 10) diagParts.push(`${state.lang === "tc" ? "海水湧入" : "Surge in"} ${Math.round(sim.massBalance.coastalInM3).toLocaleString()} m³`);

    bodyHtml += `
      <div class="mini-icm-layer-row" role="group" aria-label="Result Layer">
        <button type="button" class="clim-chip ${!isRiskLayer ? "active" : ""}" data-icm-layer="depth">${escapeHtml(t.miniIcmLayerDepth)}</button>
        <button type="button" class="clim-chip ${isRiskLayer ? "active" : ""}" data-icm-layer="risk">${escapeHtml(t.miniIcmLayerRisk)}</button>
      </div>
      <div class="mini-icm-kpis">
        <div class="mini-icm-kpi">
          <div class="mini-icm-kpi-lbl">${escapeHtml(t.miniIcmKpiRisk)}</div>
          <div class="mini-icm-kpi-val"><span class="mini-icm-risk-pill is-r${riskCls}">${escapeHtml(riskLabel)}</span> <span style="font-size:10.5px;opacity:0.78;">${(sim.peakPointHazard || 0).toFixed(2)}</span></div>
        </div>
        <div class="mini-icm-kpi">
          <div class="mini-icm-kpi-lbl">${escapeHtml(t.miniIcmKpiHighArea)}</div>
          <div class="mini-icm-kpi-val ${highExtArea > 0 ? "is-warn" : ""}">${highExtFmt}</div>
        </div>
        <div class="mini-icm-kpi">
          <div class="mini-icm-kpi-lbl">${escapeHtml(t.miniIcmKpiArea)}</div>
          <div class="mini-icm-kpi-val">${traced.upstreamAreaKm2.toFixed(2)} km²</div>
        </div>
        <div class="mini-icm-kpi">
          <div class="mini-icm-kpi-lbl">${escapeHtml(t.miniIcmKpiGrid)}</div>
          <div class="mini-icm-kpi-val">${sim.nx}×${sim.ny} · ${(sim.runtimeMs / 1000).toFixed(1)}s</div>
        </div>
        <div class="mini-icm-kpi">
          <div class="mini-icm-kpi-lbl">${escapeHtml(t.miniIcmKpiPtDepth)}</div>
          <div class="mini-icm-kpi-val is-hi">${sim.peakPointDepthM.toFixed(2)} m</div>
        </div>
        <div class="mini-icm-kpi">
          <div class="mini-icm-kpi-lbl">${escapeHtml(t.miniIcmKpiMaxDepth)}</div>
          <div class="mini-icm-kpi-val is-warn">${sim.peakDomainDepthM.toFixed(2)} m</div>
        </div>
        <div class="mini-icm-kpi">
          <div class="mini-icm-kpi-lbl">${escapeHtml(t.miniIcmKpiSpeed)}</div>
          <div class="mini-icm-kpi-val">${sim.peakDomainSpeedMs.toFixed(2)} m/s</div>
        </div>
        <div class="mini-icm-kpi">
          <div class="mini-icm-kpi-lbl">${escapeHtml(t.miniIcmKpiMass)}</div>
          <div class="mini-icm-kpi-val">${sim.massBalance.errorPct.toFixed(2)}%</div>
        </div>
      </div>
      ${
        isRiskLayer
          ? `<div class="mini-icm-risk-legend">
               <span><i style="background:#22c55e;"></i>${escapeHtml(riskLabels[1])} &lt;0.75</span>
               <span><i style="background:#facc15;"></i>${escapeHtml(riskLabels[2])} 0.75–1.25</span>
               <span><i style="background:#f97316;"></i>${escapeHtml(riskLabels[3])} 1.25–2.0</span>
               <span><i style="background:#dc2626;"></i>${escapeHtml(riskLabels[4])} ≥2.0</span>
             </div>`
          : ""
      }
      ${
        sim.peakPointDepthM >= 0.15 || sim.peakDomainDepthM >= 0.15
          ? `<div class="depth-scale-wrap">
               <div class="depth-scale-wrap-title">${escapeHtml(t.miniIcmDepthGraphicTitle)}</div>
               ${buildDepthScaleSvg({ pointDepthM: sim.peakPointDepthM, maxDepthM: sim.peakDomainDepthM, lang: state.lang })}
             </div>`
          : ""
      }
      <div class="mini-icm-player">
        <button id="icmPlayBtn" type="button" class="clim-chip ${mi.playing ? "active" : ""}">
          ${escapeHtml(mi.playing ? t.miniIcmPauseBtn : t.miniIcmPlayBtn)}
        </button>
        <input id="icmFrameSlider" type="range" min="0" max="${Math.max(0, sim.frames.length - 1)}" step="1" value="${mi.frameIdx}" />
        <button id="icmPeakBtn" type="button" class="clim-chip ${!isFrame ? "active" : ""}">
          ${escapeHtml(isFrame ? `${curMin}m` : t.miniIcmPeakBtn)}
        </button>
      </div>
      ${svg}
      <div class="mini-icm-hydro-legend">${escapeHtml(t.miniIcmHydroLegend)} · ${escapeHtml(demSource)} (~${Math.round(sim.dx)}m)${diagParts.length ? ` · ${escapeHtml(diagParts.join(" · "))}` : ""}</div>
      ${
        state.layers.pluvial && getActiveRainMmHr() >= 50
          ? `<div class="mini-icm-dim-note">${escapeHtml(t.miniIcmPluvialDimmed)}</div>`
          : ""
      }`;
  }

  const assumptionsHtml = Array.isArray(t.miniIcmAssumptionsList)
    ? `<details class="mini-icm-assumptions">
         <summary>${escapeHtml(t.miniIcmAssumptionsTitle)}</summary>
         <ul>${t.miniIcmAssumptionsList.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
       </details>`
    : "";

  return `
    <div class="info-card mini-icm-card">
      <div class="mini-icm-header">
        <span class="info-label" style="margin-bottom:0;">${escapeHtml(t.miniIcmTitle)}</span>
        <span class="mini-icm-badge">${escapeHtml(t.miniIcmBadge)}</span>
      </div>
      ${bodyHtml}
      ${assumptionsHtml}
      <div class="assumption-footnote">${escapeHtml(t.miniIcmNote)}</div>
    </div>`;
}

function bindMiniIcmCardEvents(body, lat, lng, coastalSample) {
  const mi = state.miniIcm;
  const pinKey = `${lat.toFixed(5)},${lng.toFixed(5)}`;

  body.querySelectorAll("[data-icm-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (mi.status === "running") return;
      mi.mode = btn.dataset.icmMode;
      refreshActiveInspector();
    });
  });

  body.querySelectorAll("[data-icm-tide]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (mi.status === "running") return;
      mi.tideMode = btn.dataset.icmTide;
      const info = getMiniIcmTideInfo(lat, lng, coastalSample);
      const t = I18N[state.lang];
      const lbl = body.querySelector("#icmTideVal");
      const hint = body.querySelector("#icmTideHint");
      if (lbl) lbl.textContent = `+${info.tideMpd.toFixed(2)} mPD`;
      if (hint && t.miniIcmTideHints?.[info.mode]) {
        hint.textContent = t.miniIcmTideHints[info.mode](info.tideMpd, info.sdm11PairRp);
      }
      body.querySelectorAll("[data-icm-tide]").forEach((b) => {
        b.classList.toggle("active", b.dataset.icmTide === info.mode);
      });
    });
  });

  const syncRainPresets = (val) => {
    body.querySelectorAll("[data-icm-rain]").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.icmRain) === val);
    });
  };
  const updateRainHint = () => {
    const hintEl = body.querySelector("#icmRainHint");
    if (!hintEl) return;
    const t = I18N[state.lang];
    const zKey = lidar.getRainZoneKeyAtLatLng(lat, lng);
    const zoneLabel = t.rainZoneLabels?.[zKey] || zKey;
    const zoneRainRound = Math.round(getActiveZoneRainMmHr(lat, lng) || getActiveRainMmHr() || 134);
    const hkoRainRound = Math.round(getActiveRainMmHr() || 134);
    if (mi.rainMmHr !== null) {
      hintEl.innerHTML = `${escapeHtml(t.miniIcmRainHintCustom(zoneLabel, zoneRainRound))}<button type="button" id="icmRainResetBtn" class="mini-icm-reset-link">${escapeHtml(t.miniIcmRainResetBtn)}</button>`;
      hintEl.querySelector("#icmRainResetBtn")?.addEventListener("click", (e) => {
        e.preventDefault();
        if (mi.status === "running") return;
        mi.rainMmHr = null;
        const autoVal = getDefaultMiniIcmRain(lat, lng);
        const slider = body.querySelector("#icmRainSlider");
        const lbl = body.querySelector("#icmRainVal");
        if (slider) slider.value = String(autoVal);
        if (lbl) lbl.textContent = String(autoVal);
        syncRainPresets(autoVal);
        updateRainHint();
      });
    } else if (state.surgeMode === "climate" && getActiveRainMmHr() >= 50) {
      hintEl.textContent = t.miniIcmRainHintAuto(zoneLabel, zoneRainRound, hkoRainRound);
    } else {
      hintEl.textContent = t.miniIcmRainHintCustom(zoneLabel, zoneRainRound);
    }
  };
  const syncDrainPresets = (val) => {
    body.querySelectorAll("[data-icm-drain]").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.icmDrain) === val);
    });
  };

  body.querySelector("#icmRainResetBtn")?.addEventListener("click", (e) => {
    e.preventDefault();
    if (mi.status === "running") return;
    mi.rainMmHr = null;
    const autoVal = getDefaultMiniIcmRain(lat, lng);
    const slider = body.querySelector("#icmRainSlider");
    const lbl = body.querySelector("#icmRainVal");
    if (slider) slider.value = String(autoVal);
    if (lbl) lbl.textContent = String(autoVal);
    syncRainPresets(autoVal);
    updateRainHint();
  });

  body.querySelectorAll("[data-icm-rain]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      if (mi.status === "running") return;
      const v = Number(btn.dataset.icmRain);
      mi.rainMmHr = v;
      const slider = body.querySelector("#icmRainSlider");
      const lbl = body.querySelector("#icmRainVal");
      if (slider) slider.value = String(v);
      if (lbl) lbl.textContent = String(v);
      syncRainPresets(v);
      updateRainHint();
    });
  });

  const rainSlider = body.querySelector("#icmRainSlider");
  if (rainSlider) {
    rainSlider.addEventListener("input", (e) => {
      const v = Number(e.target.value);
      mi.rainMmHr = v;
      const lbl = body.querySelector("#icmRainVal");
      if (lbl) lbl.textContent = String(v);
      syncRainPresets(v);
      updateRainHint();
    });
  }

  body.querySelectorAll("[data-icm-drain]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      if (mi.status === "running") return;
      const v = Number(btn.dataset.icmDrain);
      mi.drainMmHr = v;
      const slider = body.querySelector("#icmDrainSlider");
      const lbl = body.querySelector("#icmDrainVal");
      if (slider) slider.value = String(v);
      if (lbl) lbl.textContent = String(v);
      syncDrainPresets(v);
    });
  });

  const drainSlider = body.querySelector("#icmDrainSlider");
  if (drainSlider) {
    drainSlider.addEventListener("input", (e) => {
      const v = Number(e.target.value);
      mi.drainMmHr = v;
      const lbl = body.querySelector("#icmDrainVal");
      if (lbl) lbl.textContent = String(v);
      syncDrainPresets(v);
    });
  }

  body.querySelector("#icmBuildingsChk")?.addEventListener("change", (e) => {
    mi.useBuildings = Boolean(e.target.checked);
  });

  body.querySelectorAll("[data-icm-layer]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!mi.result) return;
      stopMiniIcmPlayback();
      mi.layerMode = btn.dataset.icmLayer;
      if (mi.layerMode === "risk") mi.viewMode = "peak";
      ensureMiniIcmLayers();
      refreshActiveInspector();
    });
  });

  body.querySelector("#icmClearBtn")?.addEventListener("click", clearMiniIcmOverlay);

  body.querySelector("#icmRunBtn")?.addEventListener("click", async () => {
    if (mi.status === "running") return;
    stopMiniIcmPlayback();
    const token = ++mi.runToken;
    mi.status = "running";
    mi.progress = 2;
    mi.stage = "trace";
    mi.errorMsg = "";
    const rainMmHr = getDefaultMiniIcmRain(lat, lng);
    refreshActiveInspector();

    try {
      const tideInfo = getMiniIcmTideInfo(lat, lng, coastalSample);
      const chosenTideMpd = Number(tideInfo.tideMpd) || 0;
      const res = await runMiniIcmSimulation({
        lidar,
        map,
        lat,
        lng,
        mode: mi.mode,
        rainMmHr,
        drainMmHr: mi.drainMmHr,
        tideMpd: chosenTideMpd,
        useBuildings: mi.useBuildings,
        onProgress: (pct, stage) => {
          if (mi.runToken !== token) return;
          mi.progress = pct;
          mi.stage = stage;
          const fill = document.querySelector(".mini-icm-progress-fill");
          const txt = document.querySelector(".mini-icm-progress-txt");
          const runBtn = document.querySelector("#icmRunBtn");
          const t = I18N[state.lang];
          if (fill) fill.style.width = `${pct}%`;
          if (runBtn) runBtn.textContent = `${t.miniIcmRunningBtn} ${pct}%`;
          if (txt) {
            const st =
              stage === "trace" ? t.miniIcmStageTrace : stage === "dem" ? t.miniIcmStageDem : t.miniIcmStageSolve;
            txt.textContent = `${st} (${pct}%)`;
          }
        }
      });
      if (mi.runToken !== token) return;
      mi.status = "ready";
      mi.progress = 100;
      mi.pinKey = pinKey;
      mi.lastTideMode = tideInfo.mode;
      mi.lastTideMpd = chosenTideMpd;
      mi.result = res;
      mi.viewMode = "peak";
      mi.frameIdx = Math.min(5, Math.max(0, res.sim.frames.length - 1));
      ensureMiniIcmLayers();
      refreshActiveInspector();
    } catch (err) {
      if (mi.runToken !== token) return;
      mi.status = "error";
      mi.errorMsg =
        err?.message === "OCEAN_CELL"
          ? I18N[state.lang].miniIcmOceanHint
          : err?.message || "Simulation failed";
      refreshActiveInspector();
    }
  });

  body.querySelector("#icmPlayBtn")?.addEventListener("click", () => {
    if (!mi.result) return;
    if (mi.playing) {
      stopMiniIcmPlayback();
      refreshActiveInspector();
      return;
    }
    mi.playing = true;
    mi.layerMode = "depth";
    mi.viewMode = "frame";
    ensureMiniIcmLayers();
    refreshActiveInspector();
    mi.playTimer = setInterval(() => {
      if (!mi.result || !mi.playing) {
        stopMiniIcmPlayback();
        return;
      }
      mi.frameIdx = (mi.frameIdx + 1) % mi.result.sim.frames.length;
      ensureMiniIcmLayers();
      const slider = document.querySelector("#icmFrameSlider");
      const peakBtn = document.querySelector("#icmPeakBtn");
      if (slider) slider.value = String(mi.frameIdx);
      if (peakBtn && mi.result.sim.timesMin[mi.frameIdx]) {
        peakBtn.textContent = `${mi.result.sim.timesMin[mi.frameIdx]}m`;
      }
    }, 450);
  });

  body.querySelector("#icmFrameSlider")?.addEventListener("input", (e) => {
    if (!mi.result) return;
    stopMiniIcmPlayback();
    mi.layerMode = "depth";
    mi.viewMode = "frame";
    mi.frameIdx = Number(e.target.value);
    ensureMiniIcmLayers();
    refreshActiveInspector();
  });

  body.querySelector("#icmPeakBtn")?.addEventListener("click", () => {
    if (!mi.result) return;
    stopMiniIcmPlayback();
    mi.viewMode = "peak";
    ensureMiniIcmLayers();
    refreshActiveInspector();
  });
}

function refreshActiveInspector() {
  if (state.selectedId) {
    const loc = state.locations.find((l) => l.id === state.selectedId);
    if (loc) renderInspector(loc);
  } else if (state.customPin) {
    renderCustomInspector(state.customPin);
  }
  syncActiveRainZoneHighlight();
}

// --- Rattle ICM (Full-Catchment 1D / 2D / 1D-2D Coupled Engineering Workbench) ---

function setAppMode(mode, autoZoom = true) {
  const ri = state.rattleIcm;
  ri.appMode = mode === "icm" ? "icm" : "overview";
  const isIcm = ri.appMode === "icm";

  document.getElementById("appModeOverviewBtn")?.classList.toggle("active", !isIcm);
  document.getElementById("appModeOverviewBtn")?.setAttribute("aria-selected", String(!isIcm));
  document.getElementById("appModeIcmBtn")?.classList.toggle("active", isIcm);
  document.getElementById("appModeIcmBtn")?.setAttribute("aria-selected", String(isIcm));
  document.getElementById("icmToolbar")?.classList.toggle("hidden", !isIcm);
  document.body.classList.toggle("icm-engineer-mode", isIcm);

  if (isIcm) {
    // Auto-enable DSD Stormwater Pipes & Manholes so engineers can click any pipe/manhole immediately
    const chk = document.getElementById("chkStormPipes");
    if (!state.layers.stormPipes) {
      state.layers.stormPipes = true;
      if (chk) chk.checked = true;
      ensureStormwaterLayers();
      updateStormwaterStatus();
    }
    // Sync Return Period with left panel if numeric
    const curRp = Number(state.climate?.returnPeriod);
    if (Number.isFinite(curRp) && curRp >= 2) ri.returnPeriod = curRp;
    if (autoZoom && map && map.getZoom() < 14.2) {
      map.easeTo({ zoom: 14.8, duration: 700 });
    }
  } else {
    ri.floodDimMode = 0;
    applyIcmFloodDimMode();
  }
  syncIcmToolbar();
}

function applyIcmFloodDimMode() {
  if (!map) return;
  const m = state.rattleIcm.floodDimMode;
  const pluvOp = m === 0 ? getEffectivePluvialOpacity() : m === 1 ? 0.22 : 0.0;
  const coastOp = m === 0 ? 0.85 : m === 1 ? 0.25 : 0.0;
  if (map.getLayer("lidar-pluvial-layer")) {
    map.setPaintProperty("lidar-pluvial-layer", "raster-opacity", pluvOp);
  }
  if (map.getLayer("lidar-flood-layer")) {
    map.setPaintProperty("lidar-flood-layer", "raster-opacity", coastOp);
  }
  const btn = document.getElementById("icmToggleFloodBtn");
  if (btn) {
    const tc = state.lang === "tc";
    btn.textContent = m === 0
      ? (tc ? "🌊 全港水浸：顯示" : "🌊 HK Flood: On")
      : m === 1
      ? (tc ? "🌊 全港水浸：淡化" : "🌊 HK Flood: Dim")
      : (tc ? "🌊 全港水浸：隱藏" : "🌊 HK Flood: Off");
    btn.classList.toggle("active", m === 0);
  }
}

function syncIcmToolbar() {
  const ri = state.rattleIcm;
  const tc = state.lang === "tc";
  const rpSel = document.getElementById("icmTbRp");
  const durSel = document.getElementById("icmTbDur");
  if (rpSel) rpSel.value = String(ri.returnPeriod);
  if (durSel) durSel.value = String(ri.durationMin);

  const selEl = document.getElementById("icmTbSelection");
  const hasSel = Boolean(ri.icmSelection);
  if (selEl) {
    if (hasSel) {
      selEl.textContent = `${tc ? "已選：" : "Selected: "}${ri.icmSelection.label}`;
      selEl.classList.add("has-sel");
    } else {
      selEl.textContent = tc
        ? "揀選區域直接跑整區 2D+1D，或點擊任何藍色渠管查閱上游水力縱剖面"
        : "Pick a district to run Whole-District 2D+1D, or click any pipe for Upstream Hydraulic Profile";
      selEl.classList.remove("has-sel");
    }
  }
  const runTbBtn = document.getElementById("icmToolbarRunBtn");
  if (runTbBtn) {
    runTbBtn.disabled = ri.status === "running" || ri.batchStatus === "running";
    runTbBtn.textContent = ri.status === "running"
      ? (tc ? "⏳ 整區求解中…" : "⏳ Solving District…")
      : (tc ? "⚡ 模擬整區 2D+1D" : "⚡ Run District 2D+1D");
  }
  for (const id of ["icmProfileBtn", "icmTraceUpBtn", "icmTraceCatchBtn"]) {
    const b = document.getElementById(id);
    if (b) b.disabled = !hasSel;
  }
  const dir = ri.traceResult?.direction;
  document.getElementById("icmProfileBtn")?.classList.toggle("active", Boolean(ri.profileResult));
  document.getElementById("icmTraceUpBtn")?.classList.toggle("active", dir === "upstream" || dir === "both");
  document.getElementById("icmTraceCatchBtn")?.classList.toggle("active", dir === "catchment" || dir === "both");
}

function closeIcmProfileDock() {
  state.rattleIcm.profileResult = null;
  document.getElementById("icmProfileDock")?.classList.add("hidden");
  if (map) {
    if (map.getLayer("icm-profile-branch-layer")) map.removeLayer("icm-profile-branch-layer");
    if (map.getSource("icm-profile-branch-src")) map.removeSource("icm-profile-branch-src");
  }
  syncIcmToolbar();
}

function renderIcmProfileDock() {
  const pr = state.rattleIcm.profileResult;
  const dock = document.getElementById("icmProfileDock");
  if (!dock) return;
  if (!pr || !Array.isArray(pr.profile) || pr.profile.length < 2) {
    dock.classList.add("hidden");
    return;
  }
  const tc = state.lang === "tc";
  dock.classList.remove("hidden");

  const titleEl = document.getElementById("icmProfTitle");
  const badgeEl = document.getElementById("icmProfBadge");
  const brEl = document.getElementById("icmProfBranches");
  const bodyEl = document.getElementById("icmProfBody");

  const pts = pr.profile;
  if (titleEl) {
    titleEl.textContent = tc
      ? `所選渠管 ★ ${pr.selected_fid} 及上游水力縱剖面（共 ${pts.length} 個沙井 · 總長 ${pr.total_length_m}m · 上游總計 ${pr.upstream_pipes_total} 條渠）`
      : `Hydraulic Profile ★ ${pr.selected_fid} + Upstream (${pts.length} MHs · ${pr.total_length_m}m · ${pr.upstream_pipes_total} upstream pipes)`;
  }
  if (badgeEl) {
    badgeEl.textContent = pr.is_simulated
      ? (tc ? `LIVE 1D/2D 模擬 Peak HGL · ${pr.return_period}年` : `LIVE 1D/2D Peak HGL · ${pr.return_period}yr`)
      : (tc ? `初步估算 HGL (${pr.return_period}年) · 按「模擬整區 2D+1D」升級` : `Screening HGL (${pr.return_period}yr)`);
    badgeEl.classList.toggle("is-est", !pr.is_simulated);
  }
  if (brEl) {
    brEl.innerHTML = (pr.branches || [])
      .map(
        (b, idx) =>
          `<button type="button" class="icm-tb-btn ${idx === pr.active_branch_idx ? "active" : ""}" data-prof-branch="${idx}">${escapeHtml(tc ? `上游支線 ${idx + 1} (${b.length_m}m)` : `Branch ${idx + 1} (${b.length_m}m)`)}</button>`
      )
      .join("");
    brEl.querySelectorAll("[data-prof-branch]").forEach((b) => {
      b.addEventListener("click", () => {
        const sel = state.rattleIcm.icmSelection;
        if (sel) openIcmHydraulicProfile(sel.lat, sel.lng, sel.fid, Number(b.dataset.profBranch));
      });
    });
  }

  // Build Large InfoWorks-style Hydraulic Profile SVG
  const w = 920, h = 190, pl = 48, prPad = 24, pt = 18, pb = 32;
  const maxCh = Math.max(10, pts[pts.length - 1].chainage_m || 10);
  const zs = [];
  for (const p of pts) zs.push(p.ground_mpd, p.invert_mpd, p.soffit_mpd, p.peak_hgl_mpd);
  const zMin = Math.floor((Math.min(...zs) - 0.8) * 2) / 2;
  const zMax = Math.ceil((Math.max(...zs) + 1.0) * 2) / 2;
  const zSpan = Math.max(2.0, zMax - zMin);
  const sx = (ch) => pl + (ch / maxCh) * (w - pl - prPad);
  const sy = (z) => pt + (1 - (z - zMin) / zSpan) * (h - pt - pb);

  // Horizontal grid lines
  let gridSvg = "";
  for (let k = 0; k <= 4; k++) {
    const zv = zMin + (zSpan * k) / 4;
    const y = sy(zv).toFixed(1);
    gridSvg += `<line x1="${pl}" y1="${y}" x2="${w - prPad}" y2="${y}" stroke="rgba(148,163,184,0.16)" stroke-width="1"/>
                <text x="${pl - 5}" y="${Number(y) + 3}" text-anchor="end" fill="#94a3b8" font-size="9.5">${zv.toFixed(1)}m</text>`;
  }

  // Pipe barrel polygons (between soffit & invert), water fill polygons (between Peak HGL & invert), selected highlight
  let barrelsSvg = "";
  let waterSvg = "";
  let selBandSvg = "";
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const x1 = sx(a.chainage_m).toFixed(1), x2 = sx(b.chainage_m).toFixed(1);
    const yS1 = sy(a.soffit_mpd).toFixed(1), yS2 = sy(b.soffit_mpd).toFixed(1);
    const yI1 = sy(a.invert_mpd).toFixed(1), yI2 = sy(b.invert_mpd).toFixed(1);
    const yH1 = sy(a.peak_hgl_mpd).toFixed(1), yH2 = sy(b.peak_hgl_mpd).toFixed(1);
    const isSel = a.is_selected_pipe;
    barrelsSvg += `<polygon points="${x1},${yS1} ${x2},${yS2} ${x2},${yI2} ${x1},${yI1}" fill="${isSel ? "rgba(251,191,36,0.34)" : "rgba(100,116,139,0.45)"}" stroke="${isSel ? "#fbbf24" : "#94a3b8"}" stroke-width="${isSel ? 2.2 : 1.1}"/>`;
    const isSurSeg = a.surcharged || b.surcharged;
    waterSvg += `<polygon points="${x1},${yH1} ${x2},${yH2} ${x2},${yI2} ${x1},${yI1}" fill="${isSurSeg ? "rgba(239,68,68,0.32)" : "rgba(56,189,248,0.32)"}"/>`;
    if (isSel) {
      selBandSvg = `<rect x="${x1}" y="${pt}" width="${Math.max(6, Number(x2) - Number(x1)).toFixed(1)}" height="${h - pt - pb}" fill="rgba(251,191,36,0.10)" stroke="#fbbf24" stroke-dasharray="4,3" stroke-width="1.2"/>
                    <text x="${((Number(x1) + Number(x2)) * 0.5).toFixed(1)}" y="${pt + 11}" text-anchor="middle" fill="#fbbf24" font-size="9.5" font-weight="800">★ ${escapeHtml(a.pipe_fid)} (Ø${a.pipe_w_mm})</text>`;
    }
  }

  // Manhole vertical shafts & labels
  let shaftsSvg = "";
  const stepLbl = Math.max(1, Math.ceil(pts.length / 8));
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const x = sx(p.chainage_m).toFixed(1);
    const yG = sy(p.ground_mpd).toFixed(1);
    const yI = sy(p.invert_mpd).toFixed(1);
    const yH = sy(p.peak_hgl_mpd).toFixed(1);
    shaftsSvg += `<line x1="${x}" y1="${yG}" x2="${x}" y2="${yI}" stroke="rgba(203,213,225,0.45)" stroke-width="1.4"/>`;
    if (p.surcharged) {
      shaftsSvg += `<circle cx="${x}" cy="${yH}" r="4.2" fill="#ef4444" stroke="#ffffff" stroke-width="1.2"/>`;
    }
    if (i % stepLbl === 0 || i === pts.length - 1 || p.is_selected_pipe) {
      shaftsSvg += `<text x="${x}" y="${h - 16}" text-anchor="middle" fill="${p.is_selected_pipe ? "#fbbf24" : "#cbd5e1"}" font-size="8.5" font-weight="${p.is_selected_pipe ? "700" : "400"}">${escapeHtml(p.mh_id)}</text>
                    <text x="${x}" y="${h - 5}" text-anchor="middle" fill="#64748b" font-size="8">${Math.round(p.chainage_m)}m</text>`;
    }
  }

  const ptsG = pts.map((p) => `${sx(p.chainage_m).toFixed(1)},${sy(p.ground_mpd).toFixed(1)}`).join(" ");
  const ptsH = pts.map((p) => `${sx(p.chainage_m).toFixed(1)},${sy(p.peak_hgl_mpd).toFixed(1)}`).join(" ");

  const svgStr = `
    <svg id="icmProfSvgEl" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" class="icm-prof-svg">
      ${gridSvg}
      ${selBandSvg}
      ${waterSvg}
      ${barrelsSvg}
      ${shaftsSvg}
      <polyline fill="none" stroke="#34d399" stroke-width="1.8" stroke-dasharray="5,3" points="${ptsG}"/>
      <polyline fill="none" stroke="#38bdf8" stroke-width="2.6" points="${ptsH}"/>
    </svg>`;

  const stripHtml = pts
    .map((p, idx) => {
      const cls = p.is_selected_pipe ? "is-selected" : p.surcharged ? "is-surcharged" : "";
      const pipeInfo = p.pipe_fid ? `${p.pipe_fid} · Ø${p.pipe_w_mm} · ${p.util_pct}%` : (tc ? "終點沙井" : "End MH");
      return `<button type="button" class="icm-prof-chip ${cls}" data-prof-pan="${idx}">
        <div><b>${p.is_selected_pipe ? "★ " : ""}${escapeHtml(p.mh_id)}</b> (${Math.round(p.chainage_m)}m)</div>
        <div>CL ${p.ground_mpd} · IL ${p.invert_mpd} · HGL <b style="color:${p.surcharged ? "#f87171" : "#38bdf8"};">${p.peak_hgl_mpd}m</b></div>
        <div style="opacity:0.8;">${escapeHtml(pipeInfo)}</div>
      </button>`;
    })
    .join("");

  if (bodyEl) {
    bodyEl.innerHTML = `${svgStr}<div class="icm-prof-strip">${stripHtml}</div>`;
    bodyEl.querySelectorAll("[data-prof-pan]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pt = pts[Number(btn.dataset.profPan)];
        if (pt && map) {
          map.easeTo({ center: [pt.lon, pt.lat], zoom: Math.max(map.getZoom(), 16.5), duration: 500 });
          setStormwaterSelection(null, [pt.lon, pt.lat]);
        }
      });
    });
  }
}

async function openIcmHydraulicProfile(lat, lng, fid = "", branchIdx = 0) {
  const ri = state.rattleIcm;
  try {
    const tideInfo = getMiniIcmTideInfo(lat, lng, null);
    const resp = await fetch("./api/rattle-icm/profile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        lat,
        lng,
        fid,
        includeDownstream: ri.profileInclDn,
        branchIdx,
        runId: ri.lastRunId || "",
        returnPeriod: ri.returnPeriod,
        durationMin: ri.durationMin,
        climateUpliftPct: getActiveClimateUpliftPct(),
        tideMpd: Number(tideInfo.tideMpd) || 2.3
      })
    });
    const data = await resp.json();
    if (!resp.ok || data.error) throw new Error(data.error || `HTTP ${resp.status}`);
    ri.profileResult = data;
    ri.profileBranchIdx = data.active_branch_idx || 0;
    // Highlight the exact profiled upstream branch on the 3D map
    if (map && isStormwaterStyleReady() && data.branchPipesGeoJSON) {
      const src = map.getSource("icm-profile-branch-src");
      if (!src) map.addSource("icm-profile-branch-src", { type: "geojson", data: data.branchPipesGeoJSON });
      else src.setData(data.branchPipesGeoJSON);
      if (!map.getLayer("icm-profile-branch-layer")) {
        map.addLayer({
          id: "icm-profile-branch-layer",
          type: "line",
          source: "icm-profile-branch-src",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": "#22d3ee", "line-width": 7, "line-opacity": 0.95 }
        });
      }
    }
    renderIcmProfileDock();
    syncIcmToolbar();
  } catch (err) {
    console.warn("Failed building hydraulic profile:", err);
  }
}

async function executeRattleIcmRun(latOverride = null, lngOverride = null, coastalSample = null) {
  const ri = state.rattleIcm;
  if (ri.status === "running" || ri.batchStatus === "running") return;
  stopRattlePlayback();
  const token = ++ri.runToken;
  ri.status = "running";
  ri.errorMsg = "";
  syncIcmToolbar();
  refreshActiveInspector();

  const center = map ? map.getCenter() : { lat: 22.341, lng: 114.194 };
  const lat = Number.isFinite(latOverride) ? latOverride : ri.icmSelection?.lat ?? state.customPin?.lat ?? center.lat;
  const lng = Number.isFinite(lngOverride) ? lngOverride : ri.icmSelection?.lng ?? state.customPin?.lng ?? center.lng;
  const pinKey = `${lat.toFixed(5)},${lng.toFixed(5)}`;

  let scope = ri.scope;
  let districtKey = "";
  let bbox = null;
  if (ri.districtKey && ri.districtKey !== "viewport") {
    scope = "district";
    districtKey = ri.districtKey;
  } else if (scope === "viewport" && map) {
    const b = map.getBounds();
    bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
  }

  try {
    const tideInfo = getMiniIcmTideInfo(lat, lng, coastalSample);
    const resp = await fetch("./api/rattle-icm/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        lat,
        lng,
        mode: ri.mode,
        scope,
        districtKey,
        bbox,
        returnPeriod: ri.returnPeriod,
        durationMin: ri.durationMin,
        climateUpliftPct: getActiveClimateUpliftPct(),
        tideMpd: Number(tideInfo.tideMpd) || 2.3
      })
    });
    const data = await resp.json();
    if (!resp.ok || data.error) throw new Error(data.error || `HTTP ${resp.status}`);
    if (ri.runToken !== token) return;
    ri.status = "ready";
    ri.pinKey = pinKey;
    ri.lastRunId = data.run_id || "";
    ri.viewMode = "peak";
    ri.frameIdx = 0;
    ri.result = data;
    ensureRattleIcmLayers();
    // Ensure right inspector is open so user sees whole-district results immediately
    if (!state.selectedId && !state.customPin) {
      inspectCustomPoint(lat, lng, null, false);
    } else {
      refreshActiveInspector();
    }
    syncIcmToolbar();
    // If a pipe is already selected, refresh its Hydraulic Profile with live simulated Peak HGL!
    if (ri.icmSelection) {
      openIcmHydraulicProfile(ri.icmSelection.lat, ri.icmSelection.lng, ri.icmSelection.fid, ri.profileBranchIdx);
    }
  } catch (err) {
    if (ri.runToken !== token) return;
    ri.status = "error";
    ri.errorMsg = err?.message || "Rattle ICM run failed";
    syncIcmToolbar();
    refreshActiveInspector();
  }
}

function clearIcmTraceOverlay() {
  state.rattleIcm.traceResult = null;
  state.rattleIcm.traceStatus = "idle";
  if (map) {
    for (const id of [
      "icm-trace-nodes-layer",
      "icm-trace-down-pipes-layer",
      "icm-trace-up-pipes-layer",
      "icm-trace-catchment-line",
      "icm-trace-catchment-fill"
    ]) {
      if (map.getLayer(id)) map.removeLayer(id);
    }
    for (const src of [
      "icm-trace-nodes-src",
      "icm-trace-down-pipes-src",
      "icm-trace-up-pipes-src",
      "icm-trace-catchment-src"
    ]) {
      if (map.getSource(src)) map.removeSource(src);
    }
  }
  syncIcmToolbar();
}

function ensureIcmTraceLayers() {
  const tr = state.rattleIcm.traceResult;
  if (!map || !isStormwaterStyleReady() || !tr) return;
  const beforeId = ["rattle-icm-pipes-layer", "rainfall-3d-columns", "flood-zones-3d", "flood-beacons-3d"].find((id) =>
    map.getLayer(id)
  );

  // 1. Upstream Surface Catchment Polygon (emerald)
  if (tr.catchment?.catchmentGeoJSON) {
    const src = map.getSource("icm-trace-catchment-src");
    if (!src) map.addSource("icm-trace-catchment-src", { type: "geojson", data: tr.catchment.catchmentGeoJSON });
    else src.setData(tr.catchment.catchmentGeoJSON);
    if (!map.getLayer("icm-trace-catchment-fill")) {
      map.addLayer(
        {
          id: "icm-trace-catchment-fill",
          type: "fill",
          source: "icm-trace-catchment-src",
          paint: { "fill-color": "#10b981", "fill-opacity": 0.14 }
        },
        beforeId
      );
    }
    if (!map.getLayer("icm-trace-catchment-line")) {
      map.addLayer(
        {
          id: "icm-trace-catchment-line",
          type: "line",
          source: "icm-trace-catchment-src",
          paint: { "line-color": "#34d399", "line-width": 2.6, "line-dasharray": [4, 2], "line-opacity": 0.95 }
        },
        beforeId
      );
    }
  }

  // 2. Upstream Connected DSD Pipe Tree (glowing amber/gold)
  if (tr.upstreamPipesGeoJSON) {
    const src = map.getSource("icm-trace-up-pipes-src");
    if (!src) map.addSource("icm-trace-up-pipes-src", { type: "geojson", data: tr.upstreamPipesGeoJSON });
    else src.setData(tr.upstreamPipesGeoJSON);
    if (!map.getLayer("icm-trace-up-pipes-layer")) {
      map.addLayer(
        {
          id: "icm-trace-up-pipes-layer",
          type: "line",
          source: "icm-trace-up-pipes-src",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#fbbf24",
            "line-width": ["interpolate", ["linear"], ["zoom"], 13, 3.2, 16, 6.2],
            "line-opacity": 0.96
          }
        },
        beforeId
      );
    }
  }

  // 3. Downstream Trunk Path to Outfall (glowing magenta)
  if (tr.downstreamPipesGeoJSON) {
    const src = map.getSource("icm-trace-down-pipes-src");
    if (!src) map.addSource("icm-trace-down-pipes-src", { type: "geojson", data: tr.downstreamPipesGeoJSON });
    else src.setData(tr.downstreamPipesGeoJSON);
    if (!map.getLayer("icm-trace-down-pipes-layer")) {
      map.addLayer(
        {
          id: "icm-trace-down-pipes-layer",
          type: "line",
          source: "icm-trace-down-pipes-src",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#f472b6",
            "line-width": ["interpolate", ["linear"], ["zoom"], 13, 3.6, 16, 6.8],
            "line-opacity": 0.96
          }
        },
        beforeId
      );
    }
  }

  // 4. Traced Manholes
  if (tr.tracedNodesGeoJSON) {
    const src = map.getSource("icm-trace-nodes-src");
    if (!src) map.addSource("icm-trace-nodes-src", { type: "geojson", data: tr.tracedNodesGeoJSON });
    else src.setData(tr.tracedNodesGeoJSON);
    if (!map.getLayer("icm-trace-nodes-layer")) {
      map.addLayer(
        {
          id: "icm-trace-nodes-layer",
          type: "circle",
          source: "icm-trace-nodes-src",
          paint: {
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 13, 3.0, 16, 5.2],
            "circle-color": ["match", ["get", "role"], "downstream", "#f472b6", "#fbbf24"],
            "circle-stroke-color": "#0f172a",
            "circle-stroke-width": 1.4
          }
        },
        beforeId
      );
    }
  }
}

async function runIcmTrace(direction = "both", latOverride = null, lngOverride = null, fidOverride = null) {
  const ri = state.rattleIcm;
  const sel = ri.icmSelection;
  const lat = latOverride ?? sel?.lat;
  const lng = lngOverride ?? sel?.lng;
  const fid = fidOverride ?? sel?.fid ?? "";
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

  ri.traceStatus = "loading";
  syncIcmToolbar();
  try {
    const tideInfo = getMiniIcmTideInfo(lat, lng, null);
    const resp = await fetch("./api/rattle-icm/trace", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        lat,
        lng,
        fid,
        direction,
        returnPeriod: ri.returnPeriod,
        durationMin: ri.durationMin,
        climateUpliftPct: getActiveClimateUpliftPct(),
        tideMpd: Number(tideInfo.tideMpd) || 2.3
      })
    });
    const data = await resp.json();
    if (!resp.ok || data.error) throw new Error(data.error || `HTTP ${resp.status}`);
    ri.traceStatus = "ready";
    ri.traceResult = data;
    ensureIcmTraceLayers();
    syncIcmToolbar();
    refreshActiveInspector();
  } catch (err) {
    ri.traceStatus = "error";
    console.warn("ICM trace failed:", err);
    syncIcmToolbar();
  }
}

function buildIcmTraceCardHtml() {
  const tr = state.rattleIcm.traceResult;
  if (!tr) return "";
  const tc = state.lang === "tc";
  const net = tr.network || {};
  const ca = tr.catchment || {};
  const sd = tr.seed || {};
  const ratio = ca.capacity_demand_pct;
  const isOver = ratio !== null && ratio !== undefined && ratio > 100;

  const capBanner = ratio !== null && ratio !== undefined
    ? `<div class="icm-cap-alert ${isOver ? "is-over" : "is-ok"}">
         ${escapeHtml(
           isOver
             ? (tc
                 ? `🚨 瓶頸預警：${state.rattleIcm.returnPeriod} 年一遇集水區設計徑流 ${ca.design_runoff_m3s} m³/s 超出此渠管滿管能力 ${sd.q_full_m3s} m³/s（需求達 ${ratio}%）`
                 : `🚨 Bottleneck: ${state.rattleIcm.returnPeriod}-yr catchment runoff ${ca.design_runoff_m3s} m³/s exceeds conduit Q_full ${sd.q_full_m3s} m³/s (${ratio}%)`)
             : (tc
                 ? `✅ 初步容量充足：${state.rattleIcm.returnPeriod} 年一遇設計徑流 ${ca.design_runoff_m3s} m³/s ≤ 滿管能力 ${sd.q_full_m3s} m³/s（使用率 ${ratio}%）`
                 : `✅ Adequate Capacity: ${state.rattleIcm.returnPeriod}-yr runoff ${ca.design_runoff_m3s} m³/s ≤ Q_full ${sd.q_full_m3s} m³/s (${ratio}%)`)
         )}
       </div>`
    : "";

  const staticLs = buildRattleLongSectionSvg(tr.longSectionStatic, tc);

  return `
    <div id="icmTraceCard" class="info-card mini-icm-card icm-trace-card">
      <div class="mini-icm-header">
        <span class="info-label" style="margin-bottom:0;">${escapeHtml(tc ? `ICM 拓撲追蹤與集水區分析 · ${sd.fid || "已選管網"}` : `ICM Trace & Catchment Analysis · ${sd.fid || "Selection"}`)}</span>
        <span class="mini-icm-badge" style="background:rgba(251,191,36,0.2);color:#fbbf24;">${tr.trace_ms} ms</span>
      </div>
      <div class="mini-icm-kpis" style="margin-top:6px;">
        <div class="mini-icm-kpi">
          <div class="mini-icm-kpi-lbl">${escapeHtml(tc ? "⬆ 上游相連渠管" : "⬆ Upstream Pipes")}</div>
          <div class="mini-icm-kpi-val">${net.upstream_pipes_count} 條 · ${Math.round(net.upstream_length_m || 0)}m</div>
        </div>
        <div class="mini-icm-kpi">
          <div class="mini-icm-kpi-lbl">${escapeHtml(tc ? "⬇ 下游主幹至海口" : "⬇ Downstream Trunk")}</div>
          <div class="mini-icm-kpi-val">${net.downstream_pipes_count} 條 · ${Math.round(net.downstream_length_m || 0)}m</div>
        </div>
        <div class="mini-icm-kpi">
          <div class="mini-icm-kpi-lbl">${escapeHtml(tc ? "🗺️ 上游集水區面積" : "🗺️ Upstream Catchment")}</div>
          <div class="mini-icm-kpi-val">${ca.area_ha} ha (${ca.area_km2} km²)</div>
        </div>
        <div class="mini-icm-kpi">
          <div class="mini-icm-kpi-lbl">${escapeHtml(tc ? "市區比例 / 匯流時間 Tc" : "Urban % / Tc")}</div>
          <div class="mini-icm-kpi-val">${ca.urban_pct}% · ${ca.tc_min} min</div>
        </div>
        <div class="mini-icm-kpi">
          <div class="mini-icm-kpi-lbl">${escapeHtml(tc ? "高程範圍 / 低窪臨潮面積" : "Elev Range / Low-Tide")}</div>
          <div class="mini-icm-kpi-val">${ca.elev_min_mpd}–${ca.elev_max_mpd}m · ${ca.low_tide_area_ha}ha</div>
        </div>
        <div class="mini-icm-kpi">
          <div class="mini-icm-kpi-lbl">${escapeHtml(tc ? "設計雨強 / 估算徑流 Qp" : "Design Rain / Qp")}</div>
          <div class="mini-icm-kpi-val is-warn">${ca.design_rain_mm_hr} mm/h · ${ca.design_runoff_m3s} m³/s</div>
        </div>
      </div>
      ${capBanner}
      ${staticLs}
      <div class="mini-icm-hydro-legend" style="margin-top:5px;">
        ${escapeHtml(tc ? "🟡 黃線＝上游相連渠網 · 🩷 粉線＝下游至海口主幹 · 🟢 綠框＝上游地表集水區" : "🟡 Gold = Upstream Pipes · 🩷 Pink = Downstream Trunk · 🟢 Green = Upstream Catchment")}
      </div>
    </div>`;
}

async function probeRattleIcmHealth() {
  try {
    const resp = await fetch("./api/rattle-icm/health", { cache: "no-store" });
    if (!resp.ok) {
      state.rattleIcm.available = false;
      return;
    }
    const d = await resp.json();
    state.rattleIcm.available = d?.status === "ok";
    state.rattleIcm.engine = d?.engine || "rattle-icm-district-1d2d";
    state.rattleIcm.districts = Array.isArray(d?.districts) ? d.districts : [];
    refreshActiveInspector();
  } catch {
    state.rattleIcm.available = false;
  }
}

function stopRattlePlayback() {
  if (state.rattleIcm.playTimer) {
    clearInterval(state.rattleIcm.playTimer);
    state.rattleIcm.playTimer = null;
  }
  state.rattleIcm.playing = false;
}

function clearRattleIcmOverlay() {
  stopRattlePlayback();
  state.rattleIcm.result = null;
  state.rattleIcm.batchResult = null;
  state.rattleIcm.status = "idle";
  state.rattleIcm.batchStatus = "idle";
  state.rattleIcm.errorMsg = "";
  if (map) {
    for (const id of [
      "rattle-icm-nodes-layer",
      "rattle-icm-pipes-layer",
      "rattle-icm-catchment-line",
      "rattle-icm-catchment-fill",
      "rattle-icm-depth-layer"
    ]) {
      if (map.getLayer(id)) map.removeLayer(id);
    }
    for (const src of [
      "rattle-icm-nodes-src",
      "rattle-icm-pipes-src",
      "rattle-icm-catchment-src",
      "rattle-icm-depth-src"
    ]) {
      if (map.getSource(src)) map.removeSource(src);
    }
  }
  refreshActiveInspector();
}

function renderSpeedFrameToDataUrl(speedArr, nx, ny) {
  const c = document.createElement("canvas");
  c.width = nx;
  c.height = ny;
  const ctx = c.getContext("2d");
  const img = ctx.createImageData(nx, ny);
  const d = img.data;
  for (let i = 0; i < nx * ny; i++) {
    const v = (speedArr[i] || 0) / 50.0; // m/s
    if (v < 0.15) continue;
    const j = i * 4;
    if (v < 0.6) { d[j] = 56; d[j + 1] = 189; d[j + 2] = 248; d[j + 3] = 165; }
    else if (v < 1.2) { d[j] = 250; d[j + 1] = 204; d[j + 2] = 21; d[j + 3] = 195; }
    else if (v < 2.0) { d[j] = 249; d[j + 1] = 115; d[j + 2] = 22; d[j + 3] = 215; }
    else { d[j] = 239; d[j + 1] = 68; d[j + 2] = 68; d[j + 3] = 230; }
  }
  ctx.putImageData(img, 0, 0);
  return c.toDataURL("image/png");
}

function getRattlePipeColorExpr(pipeTheme) {
  if (pipeTheme === "surcharge") {
    return [
      "match",
      ["coalesce", ["get", "sur_state"], 0],
      2, "#ef4444",
      1, "#f59e0b",
      "#38bdf8"
    ];
  }
  if (pipeTheme === "util") {
    return [
      "interpolate",
      ["linear"],
      ["coalesce", ["get", "util_pct"], 0],
      0, "#38bdf8",
      50, "#22d3ee",
      85, "#facc15",
      100, "#f97316",
      130, "#ef4444"
    ];
  }
  return [
    "interpolate",
    ["linear"],
    ["coalesce", ["get", "peak_q"], 0],
    0.0, "#38bdf8",
    0.3, "#22d3ee",
    1.0, "#facc15",
    2.5, "#f97316"
  ];
}

function ensureRattleIcmLayers() {
  const ri = state.rattleIcm;
  if (!map || !isStormwaterStyleReady() || !ri.result) return;
  const res = ri.result;

  const beforeId = ["rainfall-3d-columns", "flood-zones-3d", "flood-beacons-3d"].find((id) => map.getLayer(id));

  // 1. 2D Surface Overlay (Peak Depth / Animation Frame / Velocity / DEFRA Risk)
  let surfaceUrl = null;
  if (res.mode === "2d" || res.mode === "1d2d") {
    if (ri.surfTheme === "risk" && Array.isArray(res.riskFrame) && res.riskFrame.length === res.nx * res.ny) {
      surfaceUrl = renderRiskFrameToDataUrl(new Uint8Array(res.riskFrame), res.nx, res.ny);
    } else if (ri.surfTheme === "speed" && Array.isArray(res.peakSpeedCms) && res.peakSpeedCms.length === res.nx * res.ny) {
      surfaceUrl = renderSpeedFrameToDataUrl(res.peakSpeedCms, res.nx, res.ny);
    } else if (ri.viewMode === "frame" && Array.isArray(res.framesDepthCm) && res.framesDepthCm[ri.frameIdx]) {
      surfaceUrl = renderDepthFrameToDataUrl(new Uint8Array(res.framesDepthCm[ri.frameIdx]), res.nx, res.ny);
    } else if (Array.isArray(res.peakDepthCm) && res.peakDepthCm.length === res.nx * res.ny) {
      surfaceUrl = renderDepthFrameToDataUrl(new Uint8Array(res.peakDepthCm), res.nx, res.ny);
    }
  }
  if (surfaceUrl) {
    const coords = getMiniIcmImageCoords(res.bounds);
    const dSrc = map.getSource("rattle-icm-depth-src");
    if (!dSrc) map.addSource("rattle-icm-depth-src", { type: "image", url: surfaceUrl, coordinates: coords });
    else if (typeof dSrc.updateImage === "function") dSrc.updateImage({ url: surfaceUrl, coordinates: coords });
    if (!map.getLayer("rattle-icm-depth-layer")) {
      map.addLayer(
        {
          id: "rattle-icm-depth-layer",
          type: "raster",
          source: "rattle-icm-depth-src",
          paint: { "raster-opacity": 0.84, "raster-fade-duration": 0, "raster-resampling": "linear" }
        },
        beforeId
      );
    }
  } else if (map.getLayer("rattle-icm-depth-layer")) {
    map.removeLayer("rattle-icm-depth-layer");
    if (map.getSource("rattle-icm-depth-src")) map.removeSource("rattle-icm-depth-src");
  }

  // 2. Full Traced Catchment Boundary Polygon
  const catchGeo = res.catchment?.catchmentGeoJSON;
  if (catchGeo) {
    const cSrc = map.getSource("rattle-icm-catchment-src");
    if (!cSrc) map.addSource("rattle-icm-catchment-src", { type: "geojson", data: catchGeo });
    else cSrc.setData(catchGeo);
    if (!map.getLayer("rattle-icm-catchment-fill")) {
      map.addLayer(
        {
          id: "rattle-icm-catchment-fill",
          type: "fill",
          source: "rattle-icm-catchment-src",
          paint: { "fill-color": "#10b981", "fill-opacity": 0.06 }
        },
        beforeId
      );
    }
    if (!map.getLayer("rattle-icm-catchment-line")) {
      map.addLayer(
        {
          id: "rattle-icm-catchment-line",
          type: "line",
          source: "rattle-icm-catchment-src",
          paint: { "line-color": "#34d399", "line-width": 2.2, "line-dasharray": [4, 2], "line-opacity": 0.92 }
        },
        beforeId
      );
    }
  }

  // 3. 1D Simulated DSD Conduits (themed by Q, Utilization Q/Q_full%, or Surcharge State)
  if (res.network1dGeoJSON && (res.mode === "1d" || res.mode === "1d2d")) {
    const pSrc = map.getSource("rattle-icm-pipes-src");
    if (!pSrc) map.addSource("rattle-icm-pipes-src", { type: "geojson", data: res.network1dGeoJSON });
    else pSrc.setData(res.network1dGeoJSON);
    const colorExpr = getRattlePipeColorExpr(ri.pipeTheme);
    if (!map.getLayer("rattle-icm-pipes-layer")) {
      map.addLayer(
        {
          id: "rattle-icm-pipes-layer",
          type: "line",
          source: "rattle-icm-pipes-src",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": colorExpr,
            "line-width": ["interpolate", ["linear"], ["zoom"], 12.5, 2.2, 16, 4.5],
            "line-opacity": 0.95
          }
        },
        beforeId
      );
    } else {
      map.setPaintProperty("rattle-icm-pipes-layer", "line-color", colorExpr);
    }
  } else if (map.getLayer("rattle-icm-pipes-layer")) {
    map.removeLayer("rattle-icm-pipes-layer");
    if (map.getSource("rattle-icm-pipes-src")) map.removeSource("rattle-icm-pipes-src");
  }

  // 4. 1D Manholes (red = surcharged, teal = outfall, cyan = normal)
  if (res.nodes1dGeoJSON && (res.mode === "1d" || res.mode === "1d2d")) {
    const nSrc = map.getSource("rattle-icm-nodes-src");
    if (!nSrc) map.addSource("rattle-icm-nodes-src", { type: "geojson", data: res.nodes1dGeoJSON });
    else nSrc.setData(res.nodes1dGeoJSON);
    if (!map.getLayer("rattle-icm-nodes-layer")) {
      map.addLayer(
        {
          id: "rattle-icm-nodes-layer",
          type: "circle",
          source: "rattle-icm-nodes-src",
          paint: {
            "circle-radius": [
              "case",
              ["==", ["get", "surcharged"], 1], 6.8,
              ["==", ["get", "outfall"], 1], 4.6,
              3.2
            ],
            "circle-color": [
              "case",
              ["==", ["get", "surcharged"], 1], "#ef4444",
              ["==", ["get", "outfall"], 1], "#14b8a6",
              "#38bdf8"
            ],
            "circle-stroke-color": "#ffffff",
            "circle-stroke-width": ["case", ["==", ["get", "surcharged"], 1], 2.0, 1.0],
            "circle-opacity": 0.96
          }
        },
        beforeId
      );
    }
  } else if (map.getLayer("rattle-icm-nodes-layer")) {
    map.removeLayer("rattle-icm-nodes-layer");
    if (map.getSource("rattle-icm-nodes-src")) map.removeSource("rattle-icm-nodes-src");
  }
}

function buildRattleLongSectionSvg(longSec, tc) {
  if (!Array.isArray(longSec) || longSec.length < 2) return "";
  const w = 310, h = 128, pl = 34, pr = 10, pt = 14, pb = 22;
  const maxCh = Math.max(10, longSec[longSec.length - 1].chainage_m || 10);
  const zs = [];
  for (const p of longSec) zs.push(p.ground_mpd, p.invert_mpd, p.soffit_mpd, p.peak_hgl_mpd);
  const zMin = Math.min(...zs) - 0.6;
  const zMax = Math.max(...zs) + 0.8;
  const zSpan = Math.max(1.5, zMax - zMin);
  const sx = (ch) => pl + (ch / maxCh) * (w - pl - pr);
  const sy = (z) => pt + (1 - (z - zMin) / zSpan) * (h - pt - pb);

  const ptsG = longSec.map((p) => `${sx(p.chainage_m).toFixed(1)},${sy(p.ground_mpd).toFixed(1)}`).join(" ");
  const ptsS = longSec.map((p) => `${sx(p.chainage_m).toFixed(1)},${sy(p.soffit_mpd).toFixed(1)}`).join(" ");
  const ptsI = longSec.map((p) => `${sx(p.chainage_m).toFixed(1)},${sy(p.invert_mpd).toFixed(1)}`).join(" ");
  const ptsH = longSec.map((p) => `${sx(p.chainage_m).toFixed(1)},${sy(p.peak_hgl_mpd).toFixed(1)}`).join(" ");
  const mhLines = longSec
    .map((p) => {
      const x = sx(p.chainage_m).toFixed(1);
      const y1 = sy(p.ground_mpd).toFixed(1);
      const y2 = sy(p.invert_mpd).toFixed(1);
      const dot = p.surcharged ? `<circle cx="${x}" cy="${sy(p.peak_hgl_mpd).toFixed(1)}" r="3.4" fill="#ef4444" stroke="#fff" stroke-width="1"/>` : "";
      return `<line x1="${x}" y1="${y1}" x2="${x}" y2="${y2}" stroke="rgba(148,163,184,0.35)" stroke-width="1"/>${dot}`;
    })
    .join("");

  return `
    <div class="rattle-chart-box">
      <div class="rattle-chart-title">${escapeHtml(tc ? `1D 主幹線縱剖面圖 (Long Section · ${longSec.length} 個沙井 · ${Math.round(maxCh)}m)` : `1D Trunk Long Section (${longSec.length} MHs · ${Math.round(maxCh)}m)`)}</div>
      <svg viewBox="0 0 ${w} ${h}" class="rattle-svg">
        <line x1="${pl}" y1="${pt}" x2="${pl}" y2="${h - pb}" stroke="rgba(148,163,184,0.4)" stroke-width="1"/>
        <line x1="${pl}" y1="${h - pb}" x2="${w - pr}" y2="${h - pb}" stroke="rgba(148,163,184,0.4)" stroke-width="1"/>
        <text x="2" y="${pt + 6}" fill="#94a3b8" font-size="8">${zMax.toFixed(1)}m</text>
        <text x="2" y="${h - pb}" fill="#94a3b8" font-size="8">${zMin.toFixed(1)}m</text>
        <text x="${pl}" y="${h - 6}" fill="#94a3b8" font-size="8">0m (${escapeHtml(longSec[0].mh_id)})</text>
        <text x="${w - pr}" y="${h - 6}" text-anchor="end" fill="#94a3b8" font-size="8">${Math.round(maxCh)}m (${escapeHtml(longSec[longSec.length - 1].mh_id)})</text>
        ${mhLines}
        <polyline fill="none" stroke="#94a3b8" stroke-width="1.5" stroke-dasharray="4,3" points="${ptsG}"/>
        <polyline fill="none" stroke="#64748b" stroke-width="1.4" points="${ptsS}"/>
        <polyline fill="none" stroke="#cbd5e1" stroke-width="1.8" points="${ptsI}"/>
        <polyline fill="none" stroke="#38bdf8" stroke-width="2.2" points="${ptsH}"/>
      </svg>
      <div class="rattle-chart-legend">${escapeHtml(tc ? "--- 井蓋/地面 (CL) · ━━ 渠頂/渠底 (IL) · ━━ Peak HGL · 🔴 溢流" : "--- Cover (CL) · ━━ Soffit/Invert (IL) · ━━ Peak HGL · 🔴 Surcharge")}</div>
    </div>`;
}

function buildRattleHydrographSvg(hg, tc) {
  if (!hg || !Array.isArray(hg.times_min) || hg.times_min.length < 2) return "";
  const w = 310, h = 112, pl = 34, pr = 10, pt = 14, pb = 20;
  const ts = hg.times_min;
  const maxT = Math.max(10, ts[ts.length - 1]);
  const maxRain = Math.max(10, ...hg.rain_mm_hr);
  const maxQ = Math.max(0.1, hg.target_pipe_qfull || 0.1, ...hg.pipe_q_m3s, ...hg.outfall_q_m3s);
  const sx = (t) => pl + (t / maxT) * (w - pl - pr);
  const syQ = (q) => pt + (1 - q / maxQ) * (h - pt - pb);
  const bars = ts
    .map((t, i) => {
      const r = hg.rain_mm_hr[i] || 0;
      const bh = (r / maxRain) * (h - pt - pb) * 0.45;
      return `<rect x="${(sx(t) - 2).toFixed(1)}" y="${pt}" width="4" height="${bh.toFixed(1)}" fill="rgba(56,189,248,0.28)"/>`;
    })
    .join("");
  const ptsPipe = ts.map((t, i) => `${sx(t).toFixed(1)},${syQ(hg.pipe_q_m3s[i] || 0).toFixed(1)}`).join(" ");
  const ptsOut = ts.map((t, i) => `${sx(t).toFixed(1)},${syQ(hg.outfall_q_m3s[i] || 0).toFixed(1)}`).join(" ");
  const yQf = syQ(Math.min(maxQ, hg.target_pipe_qfull || 0)).toFixed(1);

  return `
    <div class="rattle-chart-box">
      <div class="rattle-chart-title">${escapeHtml(tc ? `流量過程線 (Hydrograph · 渠管 ${hg.target_pipe_fid} vs 總排放口)` : `Flow Hydrograph (${hg.target_pipe_fid} vs Total Outfall)`)}</div>
      <svg viewBox="0 0 ${w} ${h}" class="rattle-svg">
        <line x1="${pl}" y1="${pt}" x2="${pl}" y2="${h - pb}" stroke="rgba(148,163,184,0.4)" stroke-width="1"/>
        <line x1="${pl}" y1="${h - pb}" x2="${w - pr}" y2="${h - pb}" stroke="rgba(148,163,184,0.4)" stroke-width="1"/>
        ${bars}
        <line x1="${pl}" y1="${yQf}" x2="${w - pr}" y2="${yQf}" stroke="#f59e0b" stroke-width="1.2" stroke-dasharray="4,3"/>
        <polyline fill="none" stroke="#38bdf8" stroke-width="2" points="${ptsPipe}"/>
        <polyline fill="none" stroke="#34d399" stroke-width="2" points="${ptsOut}"/>
        <text x="2" y="${pt + 7}" fill="#94a3b8" font-size="8">${maxQ.toFixed(1)}</text>
        <text x="2" y="${h - pb}" fill="#94a3b8" font-size="8">0 m³/s</text>
        <text x="${w - pr}" y="${h - 5}" text-anchor="end" fill="#94a3b8" font-size="8">${Math.round(maxT)} min</text>
      </svg>
      <div class="rattle-chart-legend">${escapeHtml(tc ? `藍柱：雨量 · 🔵 目標渠管 Q · 🟢 總出口 Q · --- Q_full (${(hg.target_pipe_qfull || 0).toFixed(2)} m³/s)` : `Bars: Rain · 🔵 Conduit Q · 🟢 Outfall Q · --- Q_full (${(hg.target_pipe_qfull || 0).toFixed(2)} m³/s)`)}</div>
    </div>`;
}

function getActiveClimateUpliftPct() {
  if (state.surgeMode !== "climate") return 0;
  return Number(getActiveClimateEntry()?.rainfall_inc_pct || 0);
}

function downloadRattleCsv(res) {
  if (!res) return;
  const rows = [["type", "id", "ground_cl_mpd", "invert_il_mpd", "peak_hgl_mpd", "freeboard_m", "surcharged", "peak_q_m3s", "q_full_m3s", "util_pct"]];
  for (const f of res.nodes1dGeoJSON?.features || []) {
    const p = f.properties || {};
    rows.push(["NODE", p.mh_id, p.ground, p.inv, p.hgl, p.freeboard, p.surcharged, "", "", ""]);
  }
  for (const f of res.network1dGeoJSON?.features || []) {
    const p = f.properties || {};
    rows.push(["PIPE", p.fid, "", "", "", "", p.sur_state, p.peak_q, p.q_full, p.util_pct]);
  }
  const csv = rows.map((r) => r.join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `rattle_icm_${res.return_period}yr_${res.duration_min}m.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function buildRattleIcmCardHtml(lat, lng, isOcean, coastalSample) {
  const ri = state.rattleIcm;
  const tc = state.lang === "tc";
  const pinKey = `${lat.toFixed(5)},${lng.toFixed(5)}`;
  const hasHere = Boolean(ri.result);
  const tideInfo = getMiniIcmTideInfo(lat, lng, coastalSample);
  const tideVal = Number(tideInfo.tideMpd) || 2.3;
  const upliftPct = getActiveClimateUpliftPct();

  let bodyHtml = "";
  if (isOcean) {
    bodyHtml = `<div class="mini-icm-empty">${escapeHtml(tc ? "請點擊香港陸地範圍以追蹤完整集水區並執行 Rattle ICM 1D/2D 模擬。" : "Click a land location in Hong Kong to trace the full catchment & run Rattle ICM.")}</div>`;
  } else if (ri.available === false) {
    bodyHtml = `
      <div class="mini-icm-empty" style="text-align:left;line-height:1.45;">
        ${escapeHtml(
          tc
            ? "未偵測到本地 Rattle ICM 引擎 API。執行以下指令即可啟用全集水區 1D / 2D / 1D–2D 模擬、縱剖面圖及多重現期對比："
            : "Local Rattle ICM engine API not detected. Run locally to enable full-catchment 1D/2D/1D–2D, Long Sections & batch RP sweeps:"
        )}
        <code class="rattle-cmd">python rattle_icm/tools/local_server.py</code>
      </div>`;
  } else {
    const modes = [
      { id: "1d", lbl: tc ? "1D 管網" : "1D Pipes" },
      { id: "2d", lbl: tc ? "2D 地表" : "2D SWE" },
      { id: "1d2d", lbl: tc ? "1D/2D 耦合" : "1D/2D Coupled" }
    ];
    const rps = [2, 5, 10, 20, 50, 100, 200, 500];
    const durs = [
      { m: 15, l: "15m" }, { m: 30, l: "30m" }, { m: 60, l: "1h" },
      { m: 120, l: "2h" }, { m: 240, l: "4h" }, { m: 360, l: "6h" }, { m: 1440, l: "24h" }
    ];

    const modeBtns = modes
      .map((m) => `<button type="button" class="clim-chip ${ri.mode === m.id ? "active" : ""}" data-rattle-mode="${m.id}">${escapeHtml(m.lbl)}</button>`)
      .join("");
    const rpBtns = rps
      .map((rp) => `<button type="button" class="clim-chip ${ri.returnPeriod === rp ? "active" : ""}" data-rattle-rp="${rp}">${rp}${tc ? "年" : "yr"}</button>`)
      .join("");
    const durBtns = durs
      .map((d) => `<button type="button" class="clim-chip ${ri.durationMin === d.m ? "active" : ""}" data-rattle-dur="${d.m}">${d.l}</button>`)
      .join("");

    const scopes = [
      { id: "district", lbl: tc ? "🏘️ 整區範圍" : "🏘️ District" },
      { id: "viewport", lbl: tc ? "🔍 目前畫面" : "🔍 Map View" },
      { id: "catchment", lbl: tc ? "🗺️ 單一集水區" : "🗺️ Catchment" }
    ];
    const scopeBtns = scopes
      .map((s) => `<button type="button" class="clim-chip ${ri.scope === s.id ? "active" : ""}" data-rattle-scope="${s.id}">${escapeHtml(s.lbl)}</button>`)
      .join("");

    const busy = ri.status === "running" || ri.batchStatus === "running";
    const runLabel = ri.status === "running"
      ? (tc ? "⏳ 正在求解整區 2D+1D…" : "⏳ Solving District…")
      : (tc ? "⚡ 執行整區 Rattle ICM 模擬" : "⚡ Run Rattle ICM 2D+1D");
    const batchLabel = ri.batchStatus === "running"
      ? (tc ? "⏳ 批量計算中…" : "⏳ Batch Running…")
      : (tc ? "📊 批量對比 (2/10/50/200年)" : "📊 Batch (2/10/50/200yr)");

    let resHtml = "";
    if (ri.status === "error" && ri.errorMsg) {
      resHtml = `<div class="mini-icm-err">${escapeHtml(ri.errorMsg)}</div>`;
    } else if (hasHere) {
      const r = ri.result;
      const mb = r.mass_balance || {};
      const pipeThemes = [
        { id: "util", l: tc ? "使用率 Q/Qfull%" : "Util %" },
        { id: "q", l: tc ? "流量 Q" : "Flow Q" },
        { id: "surcharge", l: tc ? "滿管/頂水" : "Surcharge" }
      ];
      const surfThemes = [
        { id: "depth", l: tc ? "水深" : "Depth" },
        { id: "speed", l: tc ? "流速" : "Velocity" },
        { id: "risk", l: tc ? "DEFRA風險" : "Hazard" }
      ];
      const frames = r.framesDepthCm || [];
      const curMin = r.frameTimesMin?.[ri.frameIdx] || 0;
      const playerHtml = frames.length > 0 && ri.surfTheme === "depth"
        ? `<div class="mini-icm-player" style="margin-top:6px;">
             <button id="rattlePlayBtn" type="button" class="clim-chip ${ri.playing ? "active" : ""}">${escapeHtml(ri.playing ? (tc ? "⏸ 暫停" : "⏸ Pause") : (tc ? "▶ 動畫" : "▶ Play"))}</button>
             <input id="rattleFrameSlider" type="range" min="0" max="${frames.length - 1}" step="1" value="${ri.frameIdx}" />
             <button id="rattlePeakBtn" type="button" class="clim-chip ${ri.viewMode !== "frame" ? "active" : ""}">${escapeHtml(ri.viewMode === "frame" ? `${curMin}m` : (tc ? "峰值" : "Peak"))}</button>
           </div>`
        : "";

      resHtml = `
        <div class="rattle-catch-banner">
          ${escapeHtml(tc ? `${r.scope_label || "模擬範圍"}：${r.catchment?.area_km2} km² (${r.catchment?.area_ha} ha) · 暴雨總量 ${r.storm?.total_rain_mm} mm (峰值 ${r.storm?.peak_intensity_mm_hr} mm/h)` : `${r.scope_label || "Study Area"}: ${r.catchment?.area_km2} km² · Total Rain ${r.storm?.total_rain_mm} mm (Peak ${r.storm?.peak_intensity_mm_hr} mm/h)`)}
        </div>
        <div class="rattle-theme-bar">
          <span class="rattle-theme-lbl">${escapeHtml(tc ? "1D 主題" : "1D Theme")}</span>
          ${pipeThemes.map((t) => `<button type="button" class="clim-chip ${ri.pipeTheme === t.id ? "active" : ""}" data-rattle-ptheme="${t.id}">${escapeHtml(t.l)}</button>`).join("")}
        </div>
        <div class="rattle-theme-bar">
          <span class="rattle-theme-lbl">${escapeHtml(tc ? "2D 主題" : "2D Theme")}</span>
          ${surfThemes.map((t) => `<button type="button" class="clim-chip ${ri.surfTheme === t.id ? "active" : ""}" data-rattle-stheme="${t.id}">${escapeHtml(t.l)}</button>`).join("")}
        </div>
        ${playerHtml}
        <div class="mini-icm-kpis" style="margin-top:7px;">
          <div class="mini-icm-kpi">
            <div class="mini-icm-kpi-lbl">${escapeHtml(tc ? "1D 沙井 / 渠管" : "1D Nodes / Pipes")}</div>
            <div class="mini-icm-kpi-val">${r.nodes_1d} / ${r.conduits_1d}</div>
          </div>
          <div class="mini-icm-kpi">
            <div class="mini-icm-kpi-lbl">${escapeHtml(tc ? "溢流沙井 / 最高使用率" : "Surcharged / Max Util")}</div>
            <div class="mini-icm-kpi-val ${r.surcharged_nodes > 0 || r.max_util_pct >= 100 ? "is-warn" : ""}">${r.surcharged_nodes} · ${r.max_util_pct}%</div>
          </div>
          <div class="mini-icm-kpi">
            <div class="mini-icm-kpi-lbl">${escapeHtml(tc ? "1D→2D / 2D→1D" : "1D→2D / 2D→1D")}</div>
            <div class="mini-icm-kpi-val">${Math.round(mb.exchange_1d_to_2d_m3 || 0)} / ${Math.round(mb.exchange_2d_to_1d_m3 || 0)} m³</div>
          </div>
          <div class="mini-icm-kpi">
            <div class="mini-icm-kpi-lbl">${escapeHtml(tc ? "2D 最高水深 / 積水面積" : "Peak 2D / Flooded Area")}</div>
            <div class="mini-icm-kpi-val is-warn">${Number(r.peak_2d_depth_m || 0).toFixed(2)} m · ${((r.flooded_area_m2 || 0) / 1e4).toFixed(1)}ha</div>
          </div>
          <div class="mini-icm-kpi">
            <div class="mini-icm-kpi-lbl">${escapeHtml(tc ? "1D 最大 Q / 2D 流速" : "Peak 1D Q / 2D v")}</div>
            <div class="mini-icm-kpi-val">${Number(r.peak_1d_q_m3s || 0).toFixed(2)} m³/s · ${Number(r.peak_2d_speed_ms || 0).toFixed(1)} m/s</div>
          </div>
          <div class="mini-icm-kpi">
            <div class="mini-icm-kpi-lbl">${escapeHtml(tc ? "質量守恆誤差" : "Mass Balance Err")}</div>
            <div class="mini-icm-kpi-val" style="color:#34d399;">${Number(mb.error_pct || 0).toFixed(3)}% ✓</div>
          </div>
        </div>
        ${buildRattleLongSectionSvg(r.longSection, tc)}
        ${buildRattleHydrographSvg(r.hydrographs, tc)}
        <div class="mini-icm-actions" style="margin-top:6px;">
          <button id="rattleExportCsvBtn" type="button" class="btn" style="flex:1;font-size:11px;">${escapeHtml(tc ? "⬇ 匯出 1D 節點及渠管結果 CSV" : "⬇ Export 1D Nodes/Pipes CSV")}</button>
        </div>`;
    }

    let batchHtml = "";
    if (ri.batchResult && Array.isArray(ri.batchResult.rows)) {
      const br = ri.batchResult;
      batchHtml = `
        <div class="rattle-batch-wrap">
          <div class="rattle-chart-title">${escapeHtml(tc ? `多重現期批量對比（全集水區 ${br.catchment_area_km2} km² · ${br.duration_min}m 歷時）` : `Batch Return-Period Sweep (${br.catchment_area_km2} km² · ${br.duration_min}m)`)}</div>
          <table class="rattle-batch-tbl">
            <thead>
              <tr>
                <th>${tc ? "重現期" : "RP"}</th>
                <th>${tc ? "雨強" : "Rain"}</th>
                <th>${tc ? "2D水深" : "2D H"}</th>
                <th>${tc ? "溢流井" : "Sur."}</th>
                <th>${tc ? "使用率" : "Util"}</th>
                <th>${tc ? "誤差" : "Err"}</th>
              </tr>
            </thead>
            <tbody>
              ${br.rows
                .map(
                  (row) => `
                <tr>
                  <td><b>${row.return_period}${tc ? "年" : "yr"}</b></td>
                  <td>${row.mean_rain_mm_hr}</td>
                  <td>${row.peak_2d_depth_m.toFixed(2)}m</td>
                  <td style="${row.surcharged_nodes > 0 ? "color:#f87171;font-weight:700;" : ""}">${row.surcharged_nodes}</td>
                  <td style="${row.max_util_pct >= 100 ? "color:#fbbf24;font-weight:700;" : ""}">${row.max_util_pct}%</td>
                  <td style="color:#34d399;">${row.mass_error_pct.toFixed(2)}%</td>
                </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>`;
    }

    bodyHtml = `
      <div class="rattle-mode-row">${modeBtns}</div>
      <div class="rattle-sub-lbl">${escapeHtml(tc ? "模擬範圍 (Study Area · 整區 2D 水浸圖)" : "Study Area (Whole-District 2D Flood Map)")}</div>
      <div class="rattle-scope-row">${scopeBtns}</div>
      <div class="rattle-sub-lbl">${escapeHtml(tc ? "DSD SDM 設計暴雨重現期 (Return Period)" : "DSD SDM Return Period")}</div>
      <div class="rattle-rp-grid">${rpBtns}</div>
      <div class="rattle-sub-lbl">${escapeHtml(tc ? "暴雨歷時 (Storm Duration · Chicago 芝加哥雨型)" : "Storm Duration (Chicago Profile)")}</div>
      <div class="rattle-dur-grid">${durBtns}</div>
      <div class="rattle-meta-line">
        ${escapeHtml(tc ? `自動追蹤整個集水區至出海口 · 氣候增幅 +${upliftPct.toFixed(1)}% · 潮位 +${tideVal.toFixed(2)} mPD` : `Full watershed + connected 1D network · Climate +${upliftPct.toFixed(1)}% · Tide +${tideVal.toFixed(2)} mPD`)}
      </div>
      <div class="mini-icm-actions" style="margin-top:6px;">
        <button id="rattleRunBtn" type="button" class="btn btn-primary mini-icm-run-btn" ${busy ? "disabled" : ""}>${escapeHtml(runLabel)}</button>
        ${ri.result || ri.batchResult ? `<button id="rattleClearBtn" type="button" class="btn">${escapeHtml(tc ? "清除" : "Clear")}</button>` : ""}
      </div>
      <div class="mini-icm-actions" style="margin-top:5px;">
        <button id="rattleBatchBtn" type="button" class="btn" style="flex:1;font-size:11px;" ${busy ? "disabled" : ""}>${escapeHtml(batchLabel)}</button>
      </div>
      ${resHtml}
      ${batchHtml}`;
  }

  return `
    <div id="rattleIcmCard" class="info-card mini-icm-card rattle-icm-card">
      <div class="mini-icm-header">
        <span class="info-label" style="margin-bottom:0;">${escapeHtml(tc ? "Rattle ICM · 全集水區 1D/2D 工程分析" : "Rattle ICM · Full-Catchment 1D/2D")}</span>
        <span class="mini-icm-badge rattle-badge">${escapeHtml(ri.available ? "LIVE · VERIFIED" : "RATTLE .rt")}</span>
      </div>
      ${bodyHtml}
    </div>`;
}

function bindRattleIcmCardEvents(body, lat, lng, coastalSample) {
  const ri = state.rattleIcm;
  const pinKey = `${lat.toFixed(5)},${lng.toFixed(5)}`;

  body.querySelectorAll("[data-rattle-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (ri.status === "running" || ri.batchStatus === "running") return;
      ri.mode = btn.dataset.rattleMode;
      refreshActiveInspector();
    });
  });

  body.querySelectorAll("[data-rattle-scope]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (ri.status === "running" || ri.batchStatus === "running") return;
      ri.scope = btn.dataset.rattleScope;
      if (ri.scope === "viewport") {
        ri.districtKey = "viewport";
        const sel = document.getElementById("icmTbDistrict");
        if (sel) sel.value = "viewport";
      }
      refreshActiveInspector();
    });
  });

  body.querySelectorAll("[data-rattle-rp]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (ri.status === "running" || ri.batchStatus === "running") return;
      ri.returnPeriod = Number(btn.dataset.rattleRp) || 50;
      refreshActiveInspector();
    });
  });

  body.querySelectorAll("[data-rattle-dur]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (ri.status === "running" || ri.batchStatus === "running") return;
      ri.durationMin = Number(btn.dataset.rattleDur) || 60;
      refreshActiveInspector();
    });
  });

  body.querySelectorAll("[data-rattle-ptheme]").forEach((btn) => {
    btn.addEventListener("click", () => {
      ri.pipeTheme = btn.dataset.rattlePtheme;
      ensureRattleIcmLayers();
      refreshActiveInspector();
    });
  });

  body.querySelectorAll("[data-rattle-stheme]").forEach((btn) => {
    btn.addEventListener("click", () => {
      stopRattlePlayback();
      ri.surfTheme = btn.dataset.rattleStheme;
      if (ri.surfTheme !== "depth") ri.viewMode = "peak";
      ensureRattleIcmLayers();
      refreshActiveInspector();
    });
  });

  body.querySelector("#rattleClearBtn")?.addEventListener("click", clearRattleIcmOverlay);
  body.querySelector("#rattleExportCsvBtn")?.addEventListener("click", () => downloadRattleCsv(ri.result));

  body.querySelector("#rattlePlayBtn")?.addEventListener("click", () => {
    if (!ri.result?.framesDepthCm?.length) return;
    if (ri.playing) {
      stopRattlePlayback();
      refreshActiveInspector();
      return;
    }
    ri.playing = true;
    ri.surfTheme = "depth";
    ri.viewMode = "frame";
    ensureRattleIcmLayers();
    refreshActiveInspector();
    ri.playTimer = setInterval(() => {
      if (!ri.result?.framesDepthCm?.length || !ri.playing) {
        stopRattlePlayback();
        return;
      }
      ri.frameIdx = (ri.frameIdx + 1) % ri.result.framesDepthCm.length;
      ensureRattleIcmLayers();
      const slider = document.querySelector("#rattleFrameSlider");
      const pk = document.querySelector("#rattlePeakBtn");
      if (slider) slider.value = String(ri.frameIdx);
      if (pk && ri.result.frameTimesMin?.[ri.frameIdx] !== undefined) {
        pk.textContent = `${ri.result.frameTimesMin[ri.frameIdx]}m`;
      }
    }, 500);
  });

  body.querySelector("#rattleFrameSlider")?.addEventListener("input", (e) => {
    if (!ri.result) return;
    stopRattlePlayback();
    ri.surfTheme = "depth";
    ri.viewMode = "frame";
    ri.frameIdx = Number(e.target.value);
    ensureRattleIcmLayers();
    refreshActiveInspector();
  });

  body.querySelector("#rattlePeakBtn")?.addEventListener("click", () => {
    if (!ri.result) return;
    stopRattlePlayback();
    ri.viewMode = "peak";
    ensureRattleIcmLayers();
    refreshActiveInspector();
  });

  body.querySelector("#rattleRunBtn")?.addEventListener("click", () => {
    executeRattleIcmRun(lat, lng, coastalSample);
  });

  body.querySelector("#rattleBatchBtn")?.addEventListener("click", async () => {
    if (ri.status === "running" || ri.batchStatus === "running") return;
    const token = ++ri.runToken;
    ri.batchStatus = "running";
    ri.errorMsg = "";
    refreshActiveInspector();
    try {
      const tideInfo = getMiniIcmTideInfo(lat, lng, coastalSample);
      const resp = await fetch("./api/rattle-icm/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lat,
          lng,
          mode: ri.mode,
          durationMin: ri.durationMin,
          climateUpliftPct: getActiveClimateUpliftPct(),
          tideMpd: Number(tideInfo.tideMpd) || 2.3,
          returnPeriods: [2, 10, 50, 200]
        })
      });
      const data = await resp.json();
      if (!resp.ok || data.error) throw new Error(data.error || `HTTP ${resp.status}`);
      if (ri.runToken !== token) return;
      ri.batchStatus = "ready";
      ri.pinKey = pinKey;
      ri.batchResult = data;
      refreshActiveInspector();
    } catch (err) {
      if (ri.runToken !== token) return;
      ri.batchStatus = "error";
      ri.errorMsg = err?.message || "Batch sweep failed";
      refreshActiveInspector();
    }
  });
}

function buildRainImpactCardHtml(lat, lng, coastalSample) {
  const t = I18N[state.lang];
  if (state.surgeMode !== "climate") {
    return `
      <div class="info-card">
        <div class="info-label">${escapeHtml(t.fieldRainImpact)}</div>
        <div class="info-value" style="color:var(--text-secondary);">${escapeHtml(t.rainCustomOff)}</div>
      </div>`;
  }

  const rainMm = getActiveRainMmHr();
  const incPct = getActiveClimateEntry().rainfall_inc_pct;
  if (rainMm < 50) {
    return `
      <div class="info-card">
        <div class="info-label">${escapeHtml(t.fieldRainImpact)}</div>
        <div class="info-value" style="color:var(--text-secondary);">${escapeHtml(t.rainDryHighTide)}</div>
      </div>`;
  }

  const pluv = lidar.samplePluvial(lat, lng, rainMm, coastalSample, state.climate.year);
  const zKey = pluv.rainZoneKey || lidar.getRainZoneKeyAtLatLng(lat, lng);
  const zoneRainMm = getActiveZoneRainMmHr(lat, lng) || rainMm;
  const zoneLabel = t.rainZoneLabels?.[zKey] || zKey;
  const gKey = coastalSample?.gaugeKey || lidar.getGaugeKeyAtLatLng(lat, lng);
  const slrM = Number(getActiveClimateEntry().slr_m || 0);
  const mhhwMpd = Number(state.climateData?.mhhw_mpd?.[gKey] ?? 2.01) + slrM;
  const sevColors = ["#34d399", "#fbbf24", "#fb923c", "#e879f9"];
  const statusColor = sevColors[pluv.severity] || "#34d399";
  const statusText = t.pluvialLevels[pluv.severity] || t.pluvialLevels[0];
  const showPluvScale =
    pluv.depthM >= 0.15 && !(coastalSample?.isFlooded && coastalSample.depthM >= pluv.depthM);

  return `
    <div class="info-card">
      <div class="info-label">${escapeHtml(t.fieldRainImpact)}</div>
      <div class="info-value" style="color:${statusColor};font-weight:600;">${escapeHtml(statusText)}</div>
      <div style="font-size:11px;color:var(--text-secondary);margin-top:5px;line-height:1.45;">
        ${escapeHtml(zoneLabel)} · ${escapeHtml(t.rainIntensityLine(zoneRainMm, incPct))}
      </div>
      <div class="rain-tailwater-line">${escapeHtml(t.rainTailwaterLine(mhhwMpd, slrM, getGaugeDisplayName(gKey)))}</div>
      ${
        pluv.depthM >= 0.15
          ? `<div style="font-size:11.2px;color:#fbbf24;font-weight:600;margin-top:4px;">${escapeHtml(t.rainDepthLine(pluv.depthM))}</div>`
          : ""
      }
      ${
        showPluvScale
          ? `<div class="depth-scale-wrap">${buildDepthScaleSvg({ pointDepthM: pluv.depthM, lang: state.lang })}</div>`
          : ""
      }
      ${
        pluv.isCompound
          ? `<div class="compound-banner">${escapeHtml(t.compoundAlert)}</div>`
          : ""
      }
      <div class="assumption-footnote">${escapeHtml(t.rainAssumptionNote)}</div>
    </div>`;
}

function buildClimateTimelineHtml(lat, lng) {
  const cd = state.climateData;
  if (!cd) return "";
  const t = I18N[state.lang];
  const { scenario, bound, returnPeriod, year: activeYear } = state.climate;
  const rpTxt = t.rpFullLabels[returnPeriod] || returnPeriod;
  const bndTxt = bound === "upper" ? t.boundUpper : t.boundMedian;
  const zKey = lidar.getRainZoneKeyAtLatLng(lat, lng);
  const zoneLabel = t.rainZoneLabels?.[zKey] || zKey;

  const rows = cd.years
    .map((yr) => {
      const levels =
        yr === "present"
          ? cd.present.levels[returnPeriod]
          : cd.projections?.[yr]?.[scenario]?.[bound]?.levels?.[returnPeriod];
      if (!levels) return "";
      const s = lidar.sample(lat, lng, levels);
      const rainMmHko = getEffectiveRainMmHr(yr, scenario, returnPeriod, "hko");
      const rainMm = getEffectiveRainMmHr(yr, scenario, returnPeriod, zKey);
      const pluv = lidar.samplePluvial(lat, lng, rainMmHko, s, yr);
      const yrLabel = t.climateYearLabels?.[yr] || (yr === "present" ? t.climateYearPresent : yr);
      const isCur = state.surgeMode === "climate" && yr === activeYear;
      let impactHtml = `<span class="tl-pill-safe">${escapeHtml(t.timelineSafe)}</span>`;
      if (!s || s.isOcean) {
        impactHtml = `<span style="color:var(--text-muted);font-size:11px;">${escapeHtml(t.timelineOcean)}</span>`;
      } else if (s.isFlooded) {
        impactHtml = `<span class="tl-pill-flood">${escapeHtml(t.timelineDepth(s.depthM))}</span>`;
      } else if (pluv.depthM >= 0.15) {
        impactHtml = `<span class="tl-pill-flood" style="background:rgba(249,115,22,0.18);color:#fb923c;">${escapeHtml(t.depthRainChip)} ~${pluv.depthM.toFixed(2)}m</span>`;
      }
      const lvVal = s ? `+${s.waterLevelMpd.toFixed(2)}m` : "--";
      const rainVal = rainMm > 0 ? `${Math.round(rainMm)}mm` : "—";
      return `
        <tr class="${isCur ? "is-active-yr" : ""}">
          <td>${escapeHtml(yrLabel)}</td>
          <td>${escapeHtml(lvVal)}</td>
          <td>${escapeHtml(rainVal)}</td>
          <td>${impactHtml}</td>
        </tr>`;
    })
    .join("");

  return `
    <div class="info-card">
      <div class="info-label">${escapeHtml(t.timelineTableTitle)}</div>
      <div style="font-size:11px;color:var(--text-secondary);margin-bottom:4px;">${escapeHtml(
        `${scenario} (${bndTxt}) · ${rpTxt} · ${zoneLabel}`
      )}</div>
      <table class="timeline-table">
        <thead>
          <tr>
            <th>${escapeHtml(t.timelineColYear)}</th>
            <th>${escapeHtml(t.timelineColTide)}</th>
            <th>${escapeHtml(t.timelineColRain)}</th>
            <th>${escapeHtml(t.timelineColDepth)}</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="assumption-footnote" style="margin-top:6px;">${escapeHtml(t.timelineFootnote || "")}</div>
    </div>`;
}

function inspectCustomPoint(lat, lng, placeInfo = null, shouldFly = false) {
  const nearestDist = findNearestDistrict(lat, lng, state.districts);
  state.selectedId = null;
  state.activeFlyId = null;
  state.customPin = {
    lat: Number(lat),
    lng: Number(lng),
    name_tc: placeInfo?.name_tc || "",
    name_en: placeInfo?.name_en || "",
    sub_tc: placeInfo?.sub_tc || nearestDist?.tc || "香港",
    sub_en: placeInfo?.sub_en || nearestDist?.hko_en || "Hong Kong",
    hko_district: nearestDist?.hko_en || ""
  };

  setCustomMarker(state.customPin.lng, state.customPin.lat);
  refreshMapData();
  renderQuickFlies();
  renderCustomInspector(state.customPin);
  syncActiveRainZoneHighlight();
  updateUrlHash();

  if (shouldFly && map) {
    map.flyTo({
      center: [state.customPin.lng, state.customPin.lat],
      zoom: 15.1,
      pitch: 60,
      bearing: -18,
      duration: 1350,
      essential: true
    });
  }
}

function buildReportContext({ name, district, lat, lng, sample, rainMm, pluv, nearestSites = [], historicalEvent = null }) {
  const t = I18N[state.lang];
  const gaugeCode = sample ? state.climateData?.gauges?.[sample.gaugeKey]?.code || sample.gaugeKey.toUpperCase() : "--";
  const elevText = sample && !sample.isOcean ? `${sample.elevMpd >= 0 ? "+" : ""}${sample.elevMpd.toFixed(1)} mPD` : t.cursorOcean;
  const localTideText = sample && sample.waterLevelMpd > 0.1 ? `+${sample.waterLevelMpd.toFixed(2)} mPD` : "--";
  const zKey = pluv?.rainZoneKey || lidar.getRainZoneKeyAtLatLng(lat, lng);
  const rainZoneLabel = t.rainZoneLabels?.[zKey] || "";
  const rainText = rainMm > 0 ? `${Math.round(rainMm)} mm/h` : "0 mm/h";

  let riskBadgeText = t.timelineSafe;
  let riskColor = "#34d399";
  let riskBg = "rgba(16, 185, 129, 0.16)";
  let riskDesc = sample && sample.waterLevelMpd > 0.1 ? t.lidarDry(sample.waterLevelMpd) : t.lidarOff;

  if (pluv?.isCompound) {
    riskBadgeText = state.lang === "tc" ? "複合水浸高風險（高潮頂托＋暴雨）" : "Compound Flood Risk (Surge + Rain)";
    riskColor = "#e879f9";
    riskBg = "rgba(217, 70, 239, 0.18)";
    riskDesc = t.compoundAlert;
  } else if (sample?.isFlooded) {
    riskBadgeText = t.lidarFlooded(sample.depthM);
    riskColor = "#fb7185";
    riskBg = "rgba(244, 63, 94, 0.18)";
    riskDesc = `${gaugeCode} ${localTideText}`;
  } else if (pluv && pluv.severity >= 2) {
    riskBadgeText = state.lang === "tc" ? "暴雨內澇高潛勢區" : "High Rain Ponding Susceptibility";
    riskColor = "#fb923c";
    riskBg = "rgba(249, 115, 22, 0.18)";
    riskDesc = t.pluvialLevels[pluv.severity] || "";
  }

  const cd = state.climateData;
  const { scenario, bound, returnPeriod, year: activeYear } = state.climate;
  const timelineRows = (cd?.years || []).map((yr) => {
    const levels =
      yr === "present"
        ? cd.present.levels[returnPeriod]
        : cd.projections?.[yr]?.[scenario]?.[bound]?.levels?.[returnPeriod];
    const s = levels ? lidar.sample(lat, lng, levels) : null;
    const yrRainHko = getEffectiveRainMmHr(yr, scenario, returnPeriod, "hko");
    const yrRainZone = getEffectiveRainMmHr(yr, scenario, returnPeriod, zKey);
    const yrPluv = lidar.samplePluvial(lat, lng, yrRainHko, s, yr);
    let impactLabel = t.timelineSafe;
    if (!s || s.isOcean) impactLabel = t.timelineOcean;
    else if (s.isFlooded) impactLabel = t.timelineDepth(s.depthM);
    else if (yrPluv.severity >= 2) impactLabel = t.depthRainChip;
    return {
      yearLabel: yr === "present" ? t.climateYearPresent : yr,
      tideLabel: s ? `+${s.waterLevelMpd.toFixed(2)}m` : "--",
      rainLabel: yrRainZone > 0 ? `${Math.round(yrRainZone)}mm` : "—",
      impactLabel,
      isFlooded: Boolean(s?.isFlooded),
      isRainHigh: !s?.isFlooded && yrPluv.severity >= 2,
      active: state.surgeMode === "climate" && yr === activeYear
    };
  });

  const author = state.siteConfig?.author;
  const authorName = author
    ? state.lang === "tc"
      ? author.name_tc
      : author.name_en
    : "Hin";

  return {
    lang: state.lang,
    name,
    district,
    lat,
    lng,
    coordsText: `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
    scenarioText: getScenarioSummaryText(),
    elevText,
    gaugeCode,
    localTideText,
    rainText,
    rainZoneLabel,
    riskBadgeText,
    riskColor,
    riskBg,
    riskDesc,
    timelineRows,
    nearestSites,
    historicalEvent,
    authorName,
    shareUrl: state.siteConfig?.site_url || window.location.href
  };
}

function buildAuthorCtaHtml() {
  const t = I18N[state.lang];
  const a = state.siteConfig?.author;
  const name = a ? (state.lang === "tc" ? a.name_tc : a.name_en) : "Hin";
  return `
    <div class="author-cta-card">
      <div class="author-cta-name">${escapeHtml(name)}</div>
      <div class="author-cta-desc">${escapeHtml(t.authorCtaTitle)}</div>
      <button type="button" class="author-cta-btn" data-open-inquiry="1">${escapeHtml(t.authorCtaBtn)}</button>
    </div>`;
}

function bindInspectorCta(body) {
  body.querySelectorAll("[data-open-inquiry]").forEach((btn) => {
    btn.addEventListener("click", () => {
      trackEvent("inquiry", "inspector_cta");
      openInquiryModal();
    });
  });
}

function populatePrintReport(ctx) {
  const el = document.getElementById("printReport");
  if (!el || !ctx) return;
  const t = I18N[state.lang];
  const today = new Date().toLocaleDateString(state.lang === "tc" ? "zh-HK" : "en-GB");

  el.innerHTML = `
    <div class="pr-header">
      <div>
        <div class="pr-brand">${escapeHtml(t.printReportTitle)}</div>
        <div style="font-size:11px;color:#475569;margin-top:2px;">${escapeHtml(ctx.authorName)}</div>
      </div>
      <div class="pr-meta">
        <div>${escapeHtml(t.printGeneratedAt)}: ${escapeHtml(today)}</div>
        <div>${escapeHtml(t.printScenarioLabel)}: ${escapeHtml(ctx.scenarioText)}</div>
      </div>
    </div>

    <div class="pr-title">${escapeHtml(ctx.name)}</div>
    <div class="pr-sub">${escapeHtml(ctx.district)} · ${escapeHtml(t.fieldCoords)}: ${escapeHtml(ctx.coordsText)}</div>

    <div class="pr-grid">
      <div class="pr-stat">
        <div class="pr-stat-lbl">${escapeHtml(t.fieldLidarElev)}</div>
        <div class="pr-stat-val">${escapeHtml(ctx.elevText)}</div>
      </div>
      <div class="pr-stat">
        <div class="pr-stat-lbl">${escapeHtml(ctx.gaugeCode)}</div>
        <div class="pr-stat-val">${escapeHtml(ctx.localTideText)}</div>
      </div>
      <div class="pr-stat">
        <div class="pr-stat-lbl">${escapeHtml(ctx.rainZoneLabel ? `${t.climateRainInc} (${ctx.rainZoneLabel})` : t.climateRainInc)}</div>
        <div class="pr-stat-val">${escapeHtml(ctx.rainText)}</div>
      </div>
    </div>

    <div class="pr-box">
      <h3>${escapeHtml(t.fieldSurgeImpact)}</h3>
      <div style="font-size:13.5px;font-weight:700;margin-bottom:3px;">${escapeHtml(ctx.riskBadgeText)}</div>
      <div style="font-size:11.5px;color:#334155;">${escapeHtml(ctx.riskDesc)}</div>
    </div>

    ${
      ctx.historicalEvent
        ? `<div class="pr-box">
            <h3>${escapeHtml(t.badgeHistorical)} (${escapeHtml(ctx.historicalEvent.event_date || "")})</h3>
            <div style="font-size:11.5px;font-weight:700;margin-bottom:3px;">${escapeHtml(state.lang === "tc" ? ctx.historicalEvent.record_tc : ctx.historicalEvent.record_en)}</div>
            <div style="font-size:11.5px;color:#334155;">${escapeHtml(state.lang === "tc" ? ctx.historicalEvent.summary_tc : ctx.historicalEvent.summary_en)}</div>
          </div>`
        : ""
    }

    <div class="pr-box">
      <h3>${escapeHtml(t.timelineTableTitle)}</h3>
      <table class="pr-table">
        <thead>
          <tr>
            <th>${escapeHtml(t.timelineColYear)}</th>
            <th>${escapeHtml(t.timelineColTide)}</th>
            <th>${escapeHtml(t.timelineColRain)}</th>
            <th>${escapeHtml(t.timelineColDepth)}</th>
          </tr>
        </thead>
        <tbody>
          ${ctx.timelineRows
            .map(
              (r) => `<tr>
                <td>${escapeHtml(r.yearLabel)}</td>
                <td>${escapeHtml(r.tideLabel)}</td>
                <td>${escapeHtml(r.rainLabel)}</td>
                <td style="font-weight:700;">${escapeHtml(r.impactLabel)}</td>
              </tr>`
            )
            .join("")}
        </tbody>
      </table>
    </div>

    ${
      ctx.nearestSites.length
        ? `<div class="pr-box">
            <h3>${escapeHtml(t.printNearestTitle)}</h3>
            <ul style="padding-left:18px;font-size:11.5px;color:#334155;">
              ${ctx.nearestSites
                .map(({ loc, distKm }) => `<li>${escapeHtml(state.lang === "tc" ? loc.name_tc : loc.name_en)} — ${escapeHtml(t.distText(distKm))}</li>`)
                .join("")}
            </ul>
          </div>`
        : ""
    }

    <div style="font-size:10.5px;color:#475569;margin-top:8px;">${escapeHtml(t.printMethodNote)}</div>
    <div class="pr-disclaimer">${escapeHtml(t.rpeDisclaimerExact)}</div>
    <div class="pr-footer">
      <span>${escapeHtml(t.appTitle)} · ${escapeHtml(ctx.authorName)}</span>
      <span>${escapeHtml(window.location.href)}</span>
    </div>
  `;
}

function renderCustomInspector(pin) {
  const t = I18N[state.lang];
  const drawer = document.getElementById("inspector");
  const badge = document.getElementById("inspBadge");
  const title = document.getElementById("inspTitle");
  const sub = document.getElementById("inspSub");
  const body = document.getElementById("inspectorBody");

  badge.className = "inspector-badge custom";
  badge.textContent = t.badgeCustomSpot;

  const displayName =
    (state.lang === "tc" ? pin.name_tc || pin.name_en : pin.name_en || pin.name_tc) ||
    t.customSpotDefaultName;
  title.textContent = displayName;
  sub.textContent = state.lang === "tc" ? pin.sub_tc : pin.sub_en;

  const activeLevels = getActiveWaterLevels();
  const sample = lidar.sample(pin.lat, pin.lng, activeLevels);
  const elevText =
    sample && !sample.isOcean
      ? `${sample.elevMpd >= 0 ? "+" : ""}${sample.elevMpd.toFixed(1)} mPD`
      : t.cursorOcean;

  let surgeStatusText = t.lidarOff;
  let surgeMetaText = "";
  let surgeColor = "var(--text-secondary)";
  if (sample && sample.waterLevelMpd > 0.1) {
    if (sample.isOcean) {
      surgeStatusText = t.cursorOcean;
    } else if (sample.isFlooded) {
      surgeStatusText = t.lidarFlooded(sample.depthM);
      surgeColor = "#fb7185";
    } else {
      surgeStatusText = t.lidarDry(sample.waterLevelMpd);
      surgeColor = "#34d399";
    }
    surgeMetaText = t.inspectorGaugeMeta(
      getGaugeDisplayName(sample.gaugeKey),
      sample.waterLevelMpd,
      getScenarioSummaryText()
    );
  }

  const rainMap = state.hko?.rainfallByDistrict || {};
  const rainVal = rainMap[pin.hko_district]?.max ?? 0;

  // Find 3 nearest mapped DSD / hotspot flood risk locations
  const nearestSites = state.locations
    .map((loc) => ({
      loc,
      distKm: haversineKm(pin.lat, pin.lng, loc.lat, loc.lng)
    }))
    .sort((a, b) => a.distKm - b.distKm)
    .slice(0, 3);

  const activeRainMm = getActiveRainMmHr();
  const pluvSample = lidar.samplePluvial(pin.lat, pin.lng, activeRainMm, sample, state.climate.year);
  const zoneRainMm = getActiveZoneRainMmHr(pin.lat, pin.lng) || activeRainMm;
  state.activeReportContext = buildReportContext({
    name: displayName,
    district: state.lang === "tc" ? pin.sub_tc : pin.sub_en,
    lat: pin.lat,
    lng: pin.lng,
    sample,
    rainMm: zoneRainMm,
    pluv: pluvSample,
    nearestSites
  });

  const checklist = sample?.isFlooded ? t.coastalChecklist : t.urbanChecklist;

  body.innerHTML = `
    <div class="elev-grid-row">
      <div class="info-card">
        <div class="info-label">${escapeHtml(t.fieldLidarElev)}</div>
        <div class="rain-big" style="color:var(--accent-coastal)">${escapeHtml(elevText)}</div>
      </div>
      <div class="info-card">
        <div class="info-label">${escapeHtml(t.fieldLiveRain)}</div>
        <div class="rain-big ${rainVal >= 30 ? "heavy" : ""}">${rainVal} ${escapeHtml(t.rainUnit)}</div>
      </div>
    </div>

    <div class="info-card">
      <div class="info-label">${escapeHtml(t.fieldSurgeImpact)}</div>
      <div class="info-value" style="color:${surgeColor};font-weight:600;">${escapeHtml(surgeStatusText)}</div>
      ${
        surgeMetaText
          ? `<div style="font-size:11px;color:var(--text-secondary);margin-top:5px;line-height:1.45;">${escapeHtml(surgeMetaText)}</div>`
          : ""
      }
      ${
        sample && sample.isFlooded && sample.depthM >= 0.15
          ? `<div class="depth-scale-wrap">${buildDepthScaleSvg({ pointDepthM: sample.depthM, lang: state.lang })}</div>`
          : ""
      }
    </div>

    ${buildRainImpactCardHtml(pin.lat, pin.lng, sample)}

    ${buildIcmTraceCardHtml()}

    ${buildMiniIcmCardHtml(pin.lat, pin.lng, Boolean(sample?.isOcean), sample)}

    ${buildRattleIcmCardHtml(pin.lat, pin.lng, Boolean(sample?.isOcean), sample)}

    ${buildClimateTimelineHtml(pin.lat, pin.lng)}

    <div class="info-card">
      <div class="info-label">${escapeHtml(t.nearestRisksTitle)}</div>
      <div class="nearest-list">
        ${nearestSites
          .map(({ loc, distKm }) => {
            const nm = state.lang === "tc" ? loc.name_tc : loc.name_en;
            const catTag =
              loc.category === "coastal"
                ? t.legendCoastal
                : loc.category === "works"
                ? t.legendWorks
                : loc.category === "blockage"
                ? t.legendBlockage
                : t.legendUrban;
            return `
              <button type="button" class="nearest-btn" data-jump="${escapeHtml(loc.id)}">
                <div style="min-width:0;">
                  <div class="search-item-name" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(nm)}</div>
                  <div class="search-item-sub">${escapeHtml(catTag)}</div>
                </div>
                <span class="nearest-dist">${escapeHtml(t.distText(distKm))}</span>
              </button>`;
          })
          .join("")}
      </div>
    </div>

    <div class="info-card">
      <div class="info-label">${escapeHtml(t.checklistTitle)}</div>
      <ul class="checklist">
        ${checklist
          .map(
            (item) =>
              `<li><span class="check-bullet">✓</span><span>${escapeHtml(item)}</span></li>`
          )
          .join("")}
      </ul>
    </div>

    <div class="info-card">
      <div class="info-label">${escapeHtml(t.hotlinesTitle)}</div>
      <div class="hotline-grid">
        ${t.hotlines
          .map(
            (h) => `
            <a class="hotline-item" href="tel:${h.num.replace(/\s+/g, "")}">
              <span class="hotline-num">${escapeHtml(h.num)}</span>
              <span class="hotline-name">${escapeHtml(h.name)}</span>
            </a>`
          )
          .join("")}
      </div>
    </div>

    ${buildAuthorCtaHtml()}

    <div style="font-size:11px;color:var(--text-muted);text-align:right;">
      ${escapeHtml(t.fieldCoords)}: ${pin.lat.toFixed(5)}, ${pin.lng.toFixed(5)}
    </div>
  `;

  body.querySelectorAll("[data-jump]").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectLocation(btn.dataset.jump, true);
    });
  });
  bindInspectorCta(body);
  bindMiniIcmCardEvents(body, pin.lat, pin.lng, sample);
  bindRattleIcmCardEvents(body, pin.lat, pin.lng, sample);

  drawer.classList.remove("hidden");
  document.body.classList.add("inspector-open");
  document
    .querySelector(".maplibregl-ctrl-attrib")
    ?.classList.remove("maplibregl-compact-show");
}

function selectLocation(id, shouldFly = true) {
  const loc = state.locations.find((l) => l.id === id);
  if (!loc) return;

  state.customPin = null;
  clearCustomMarker();
  state.selectedId = id;
  state.activeFlyId = id;
  refreshMapData();
  renderQuickFlies();
  renderInspector(loc);
  syncActiveRainZoneHighlight();
  updateUrlHash();

  if (shouldFly && map) {
    map.flyTo({
      center: [loc.lng, loc.lat],
      zoom: 14.3,
      pitch: 62,
      bearing: loc.category === "coastal" ? -24 : 18,
      duration: 1450,
      essential: true
    });
  }
}

function closeInspector() {
  state.selectedId = null;
  state.customPin = null;
  clearCustomMarker();
  document.getElementById("inspector").classList.add("hidden");
  document.body.classList.remove("inspector-open");
  refreshMapData();
  syncActiveRainZoneHighlight();
  updateUrlHash();
}

function renderInspector(loc) {
  const t = I18N[state.lang];
  const isCoastal = loc.category === "coastal";
  const isWorks = loc.category === "works";
  const isBlockage = loc.category === "blockage";
  const isHistorical = loc.category === "historical";
  const drawer = document.getElementById("inspector");
  const badge = document.getElementById("inspBadge");
  const title = document.getElementById("inspTitle");
  const sub = document.getElementById("inspSub");
  const body = document.getElementById("inspectorBody");

  badge.className = `inspector-badge ${loc.category}`;
  badge.textContent = isCoastal
    ? t.badgeCoastal
    : isWorks
    ? t.badgeWorks
    : isBlockage
    ? t.badgeBlockage
    : isHistorical
    ? t.badgeHistorical
    : t.badgeUrban;

  title.textContent = state.lang === "tc" ? loc.name_tc : loc.name_en;
  const altName = state.lang === "tc" ? loc.name_en : loc.name_tc;
  const district = state.lang === "tc" ? loc.district_tc : loc.district_en;
  sub.textContent = `${district} · ${altName}`;

  const activeLevels = getActiveWaterLevels();
  const sample = lidar.sample(loc.lat, loc.lng, activeLevels);
  const elevText =
    sample && !sample.isOcean
      ? `${sample.elevMpd >= 0 ? "+" : ""}${sample.elevMpd.toFixed(1)} mPD`
      : "0.0 mPD";

  let surgeStatusText = t.lidarOff;
  let surgeMetaText = "";
  let surgeColor = "var(--text-secondary)";
  if (sample && sample.waterLevelMpd > 0.1) {
    if (sample.isFlooded) {
      surgeStatusText = t.lidarFlooded(sample.depthM);
      surgeColor = "#fb7185";
    } else {
      surgeStatusText = t.lidarDry(sample.waterLevelMpd);
      surgeColor = "#34d399";
    }
    surgeMetaText = t.inspectorGaugeMeta(
      getGaugeDisplayName(sample.gaugeKey),
      sample.waterLevelMpd,
      getScenarioSummaryText()
    );
  }

  const rainMap = state.hko?.rainfallByDistrict || {};
  const rainVal = rainMap[loc.hko_district]?.max ?? 0;

  const activeRainMm = getActiveRainMmHr();
  const pluvSample = lidar.samplePluvial(loc.lat, loc.lng, activeRainMm, sample, state.climate.year);
  const zoneRainMm = getActiveZoneRainMmHr(loc.lat, loc.lng) || activeRainMm;
  const nearestSites = state.locations
    .filter((other) => other.id !== loc.id)
    .map((other) => ({
      loc: other,
      distKm: haversineKm(loc.lat, loc.lng, other.lat, other.lng)
    }))
    .sort((a, b) => a.distKm - b.distKm)
    .slice(0, 3);
  state.activeReportContext = buildReportContext({
    name: state.lang === "tc" ? loc.name_tc : loc.name_en,
    district,
    lat: loc.lat,
    lng: loc.lng,
    sample,
    rainMm: zoneRainMm,
    pluv: pluvSample,
    nearestSites,
    historicalEvent: isHistorical ? loc : null
  });

  const triggerText = isCoastal
    ? t.defaultCoastalTrigger
    : isWorks
    ? t.defaultWorksTrigger
    : isBlockage
    ? t.defaultBlockageTrigger
    : isHistorical
    ? state.lang === "tc"
      ? loc.summary_tc
      : loc.summary_en
    : state.lang === "tc"
    ? loc.trigger_tc
    : loc.trigger_en;

  const measuresText = isWorks
    ? t.defaultWorksMeasures
    : isBlockage
    ? t.defaultBlockageMeasures
    : isHistorical
    ? state.lang === "tc"
      ? loc.record_tc
      : loc.record_en
    : state.lang === "tc"
    ? loc.measures_tc
    : loc.measures_en;

  const historyText =
    (state.lang === "tc" ? loc.history_tc : loc.history_en) ||
    (isCoastal
      ? t.defaultCoastalRemark
      : isWorks
      ? t.defaultWorksRemark
      : isBlockage
      ? t.defaultBlockageRemark
      : isHistorical
      ? `${loc.event_date || ""} · ${state.lang === "tc" ? loc.source_tc : loc.source_en}`
      : "");

  const checklist = isCoastal
    ? t.coastalChecklist
    : isWorks
    ? t.worksChecklist
    : isBlockage
    ? t.blockageChecklist
    : t.urbanChecklist;

  const officialUrl = state.lang === "tc" ? loc.url_tc : loc.url_en;
  const officialBtnText = isCoastal
    ? t.officialCeddBtn
    : isBlockage
    ? t.officialPdfBtn
    : t.officialLinkBtn;

  body.innerHTML = `
    <div class="elev-grid-row">
      <div class="info-card">
        <div class="info-label">${escapeHtml(t.fieldLidarElev)}</div>
        <div class="rain-big" style="color:var(--accent-coastal)">${escapeHtml(elevText)}</div>
      </div>
      <div class="info-card">
        <div class="info-label">${escapeHtml(t.fieldLiveRain)}</div>
        <div class="rain-big ${rainVal >= 30 ? "heavy" : ""}">${rainVal} ${escapeHtml(t.rainUnit)}</div>
      </div>
    </div>

    <div class="info-card">
      <div class="info-label">${escapeHtml(t.fieldSurgeImpact)}</div>
      <div class="info-value" style="color:${surgeColor};font-weight:600;">${escapeHtml(surgeStatusText)}</div>
      ${
        surgeMetaText
          ? `<div style="font-size:11px;color:var(--text-secondary);margin-top:5px;line-height:1.45;">${escapeHtml(surgeMetaText)}</div>`
          : ""
      }
      ${
        sample && sample.isFlooded && sample.depthM >= 0.15
          ? `<div class="depth-scale-wrap">${buildDepthScaleSvg({ pointDepthM: sample.depthM, lang: state.lang })}</div>`
          : ""
      }
    </div>

    ${buildRainImpactCardHtml(loc.lat, loc.lng, sample)}

    ${buildIcmTraceCardHtml()}

    ${buildMiniIcmCardHtml(loc.lat, loc.lng, Boolean(sample?.isOcean), sample)}

    ${buildRattleIcmCardHtml(loc.lat, loc.lng, Boolean(sample?.isOcean), sample)}

    ${buildClimateTimelineHtml(loc.lat, loc.lng)}

    ${
      officialUrl
        ? `<a class="official-ext-link" href="${escapeHtml(officialUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(officialBtnText)}</a>`
        : ""
    }

    <div class="info-card">
      <div class="info-label">${escapeHtml(isHistorical ? t.fieldEventSummary : t.fieldTrigger)}</div>
      <div class="info-value">${escapeHtml(triggerText)}</div>
    </div>

    <div class="info-card">
      <div class="info-label">${escapeHtml(isHistorical ? t.fieldEventRecord : t.fieldMeasures)}</div>
      <div class="info-value" style="white-space:pre-line;">${escapeHtml(measuresText)}</div>
    </div>

    ${
      historyText
        ? `<div class="info-card">
            <div class="info-label">${escapeHtml(isHistorical ? t.fieldEventSource : t.fieldHistory)}</div>
            <div class="info-value">${escapeHtml(historyText)}</div>
          </div>`
        : ""
    }

    <div class="info-card">
      <div class="info-label">${escapeHtml(t.checklistTitle)}</div>
      <ul class="checklist">
        ${checklist
          .map(
            (item) =>
              `<li><span class="check-bullet">✓</span><span>${escapeHtml(item)}</span></li>`
          )
          .join("")}
      </ul>
    </div>

    <div class="info-card">
      <div class="info-label">${escapeHtml(t.hotlinesTitle)}</div>
      <div class="hotline-grid">
        ${t.hotlines
          .map(
            (h) => `
            <a class="hotline-item" href="tel:${h.num.replace(/\s+/g, "")}">
              <span class="hotline-num">${escapeHtml(h.num)}</span>
              <span class="hotline-name">${escapeHtml(h.name)}</span>
            </a>`
          )
          .join("")}
      </div>
    </div>

    ${buildAuthorCtaHtml()}

    <div style="font-size:11px;color:var(--text-muted);text-align:right;">
      ${escapeHtml(t.fieldCoords)}: ${loc.lat.toFixed(5)}, ${loc.lng.toFixed(5)}
    </div>
  `;

  bindInspectorCta(body);
  bindMiniIcmCardEvents(body, loc.lat, loc.lng, sample);
  bindRattleIcmCardEvents(body, loc.lat, loc.lng, sample);
  drawer.classList.remove("hidden");
  document.body.classList.add("inspector-open");
  document
    .querySelector(".maplibregl-ctrl-attrib")
    ?.classList.remove("maplibregl-compact-show");
}

// --- Live HKO Banner ---

function renderStatusBanner() {
  const t = I18N[state.lang];
  const banner = document.getElementById("statusBanner");
  const textEl = document.getElementById("statusText");
  const metaEl = document.getElementById("statusMeta");

  const sev = state.hko?.severity || 0;
  banner.className = `status-banner severity-${sev}`;

  if (!state.hko) {
    textEl.textContent = t.liveStatusLoading;
    metaEl.textContent = "HKO";
    return;
  }

  const warnings = state.hko.warnings[state.lang] || [];
  const floodWarnings = warnings.filter((w) => w.isFloodRelevant);
  const displayWarnings = floodWarnings.length > 0 ? floodWarnings : warnings;

  if (displayWarnings.length > 0) {
    const names = displayWarnings.map((w) => w.type || w.name).join(" · ");
    textEl.textContent = `${t.liveStatusWarnPrefix}${names}`;
  } else {
    const maxR = state.hko.maxRainfall;
    const rainNote = maxR > 0 ? ` · Max ${maxR} ${t.rainUnit}/hr` : "";
    textEl.textContent = `${t.liveStatusClear}${rainNote}`;
  }

  const hhmm = state.hko.fetchedAt.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit"
  });
  metaEl.textContent = `HKO ${hhmm}`;
}

// --- UI Rendering & Localization ---

function applyTranslations() {
  const t = I18N[state.lang];
  document.documentElement.lang = state.lang === "tc" ? "zh-Hant" : "en";

  setText("appTitle", t.appTitle);
  setText("appSubtitle", t.appSubtitle);
  setText("langBtn", state.lang === "tc" ? "EN" : "繁中");
  setText("themeBtn", state.theme === "dark" ? t.themeLight : t.themeDark);
  setText("guideBtn", t.guideBtn);
  setText("inquiryBtnLabel", window.innerWidth <= 960 ? t.inquiryMobileBtn : t.inquiryBtn);
  setText("openAssumptionsBtn", t.assumptionsTrigger);
  setText("mobileToggleBtn", t.togglePanel);
  setText("nearMeLabel", t.nearMeBtn);
  setText("surgeTitle", t.surgeTitle);
  setText("modeClimateBtn", t.modeClimate);
  setText("modeCustomBtn", t.modeCustom);
  setText("climateYearLabel", t.climateYearLabel);
  setText("climateSspLabel", t.climateSspLabel);
  setText("climateBoundLabel", t.climateBoundLabel);
  setText("climateRpLabel", t.climateRpLabel);
  setText("climatePresentNote", t.climatePresentNote);
  setText("customLevelLabel", t.customLevelLabel);
  setText("quickFlyTitle", t.quickFlyTitle);
  setText("layerTitle", t.layerTitle);
  setText("lblLayerLidarFlood", t.layerLidarFlood);
  setText("lblLayerPluvial", t.layerPluvial);
  setText("lblLayerCoastal", t.layerCoastal);
  setText("lblLayerWorks", t.layerWorks);
  setText("lblLayerBlockage", t.layerBlockage);
  setText("lblLayerUrban", t.layerUrban);
  setText("lblLayerHistorical", t.layerHistorical);
  setText("lblLayerRainfall", t.layerRainfall);
  setText("lblLayerTerrain", t.layerTerrain);
  setText("lblLayerBuildings", t.layerBuildings);
  setText("lblLayerStormPipes", t.layerStormPipes);
  updateStormwaterStatus();
  setText("cursorElevLabel", t.cursorElevLabel);
  setText("depthLegendTitle", t.legendTitle);
  t.depthBands.forEach((txt, idx) => setText(`depthBand${idx}`, txt));
  setText("depthRainChipText", t.depthRainChip);
  setText("depthVisualBtn", t.depthVisualBtn);
  setText("depthVisualTitle", t.depthVisualTitle);
  renderDepthVisualPopover();
  setText("mobNearLabel", t.mobileNearBtn);
  setText("mobCtrlLabel", t.mobileControlsBtn);
  setText("saveCardLabel", t.shareCardBtn);
  setText("shareWaLabel", t.shareWaBtn);
  setText("shareLocLabel", t.shareBtn);
  setText("printPdfLabel", t.printPdfBtn);
  setText("listCountBadge", t.listCount(state.locations.length));
  document.getElementById("searchInput").placeholder = t.searchPlaceholder;
  document.getElementById("resetCamBtn").title = t.resetCam;

  renderSurgeControls();
  renderQuickFlies();
  renderStatusBanner();
  renderGuideModal();
  renderInquiryModal();
  renderDonate();
  refreshMapData();
  refreshActiveInspector();
}

function renderSurgeControls() {
  const t = I18N[state.lang];
  const isClimate = state.surgeMode === "climate";

  // 1. Mode tabs
  const climBtn = document.getElementById("modeClimateBtn");
  const custBtn = document.getElementById("modeCustomBtn");
  const climBox = document.getElementById("climateControls");
  const custBox = document.getElementById("customControls");

  if (climBtn && custBtn && climBox && custBox) {
    climBtn.classList.toggle("active", isClimate);
    climBtn.setAttribute("aria-selected", String(isClimate));
    custBtn.classList.toggle("active", !isClimate);
    custBtn.setAttribute("aria-selected", String(!isClimate));
    climBox.classList.toggle("hidden", !isClimate);
    custBox.classList.toggle("hidden", isClimate);
  }

  // 2. Climate Projection Controls (2030 / 2050 / 2070 / 2100 + Return Periods + 4 Tide Gauges)
  if (state.climateData) {
    const cd = state.climateData;
    const isPresent = state.climate.year === "present";

    // Year chips (3 official DSD horizons: present / 2050 / 2100)
    const yearRow = document.getElementById("climateYearRow");
    if (yearRow) {
      yearRow.innerHTML = cd.years
        .map((yr) => {
          const label = t.climateYearLabels?.[yr] || (yr === "present" ? t.climateYearPresent : yr);
          const active = state.climate.year === yr;
          return `<button type="button" class="clim-chip ${active ? "active" : ""}" data-yr="${yr}">${escapeHtml(label)}</button>`;
        })
        .join("");
      yearRow.querySelectorAll("button").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.climate.year = btn.dataset.yr;
          applyClimateChange();
        });
      });
    }

    // SSP + Bound rows
    const sspWrap = document.getElementById("climateSspWrap");
    const presentNote = document.getElementById("climatePresentNote");
    if (sspWrap) sspWrap.classList.toggle("is-disabled", isPresent);
    if (presentNote) presentNote.classList.toggle("hidden", !isPresent);

    const sspRow = document.getElementById("climateSspRow");
    if (sspRow) {
      sspRow.innerHTML = ["SSP2-4.5", "SSP5-8.5"]
        .map((ssp) => {
          const active = state.climate.scenario === ssp;
          const cls = active ? (ssp === "SSP5-8.5" ? "active ssp-high" : "active") : "";
          const subTxt = t.sspSub?.[ssp] || "";
          return `<button type="button" class="clim-chip ssp-chip ${cls}" data-ssp="${ssp}" ${isPresent ? "disabled" : ""}><span>${ssp}</span>${subTxt ? `<span class="ssp-chip-sub">${escapeHtml(subTxt)}</span>` : ""}</button>`;
        })
        .join("");
      sspRow.querySelectorAll("button").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.climate.scenario = btn.dataset.ssp;
          applyClimateChange();
        });
      });
    }

    const boundRow = document.getElementById("climateBoundRow");
    if (boundRow) {
      boundRow.innerHTML = [
        { id: "median", label: t.boundMedian },
        { id: "upper", label: t.boundUpper }
      ]
        .map((b) => {
          const active = state.climate.bound === b.id;
          const cls = active ? (b.id === "upper" ? "active ssp-high" : "active") : "";
          return `<button type="button" class="clim-chip ${cls}" data-bnd="${b.id}" ${isPresent ? "disabled" : ""}>${escapeHtml(b.label)}</button>`;
        })
        .join("");
      boundRow.querySelectorAll("button").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.climate.bound = btn.dataset.bnd;
          applyClimateChange();
        });
      });
    }

    // Return period chips (8 options: High Tide, 2, 5, 10, 20, 50, 100, 200 yr)
    const rpGrid = document.getElementById("climateRpGrid");
    if (rpGrid) {
      rpGrid.innerHTML = cd.returnPeriods
        .map((rp) => {
          const active = state.climate.returnPeriod === rp;
          const isSevere = rp === "100" || rp === "200";
          const cls = active ? (isSevere ? "active rp-severe" : "active") : "";
          const lbl = t.rpLabels[rp] || rp;
          const title = t.rpFullLabels[rp] || rp;
          return `<button type="button" class="clim-chip ${cls}" data-rp="${rp}" title="${escapeHtml(title)}">${escapeHtml(lbl)}</button>`;
        })
        .join("");
      rpGrid.querySelectorAll("button").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.climate.returnPeriod = btn.dataset.rp;
          applyClimateChange();
        });
      });
    }

    // 4-Station Regional Water Level Cards (with Today's HKO Astronomical Tide!)
    const entry = getActiveClimateEntry();
    setText("climateStationNote", t.climateStationNote || "");
    const stGrid = document.getElementById("climateStationGrid");
    if (stGrid) {
      stGrid.innerHTML = TIDE_GAUGE_KEYS.map((gKey) => {
        const g = cd.gauges[gKey];
        const mpd = Number(entry.levels[gKey] || 0);
        const sevCls =
          mpd >= 5.5 ? "sev-ext" : mpd >= 4.5 ? "sev-high" : mpd >= 3.6 ? "sev-med" : "";
        const gName = state.lang === "tc" ? g.name_tc : g.name_en;
        const gReg = state.lang === "tc" ? g.regions_tc : g.regions_en;
        const liveTide = state.hkoTides?.byGauge?.[gKey];
        const tideLine =
          liveTide && Number.isFinite(liveTide.currentMpd)
            ? `<span class="station-today-tide">${escapeHtml(
                t.todayTideShort(liveTide.currentMpd, liveTide.peakMpd)
              )}</span>`
            : "";
        return `
          <div class="station-card ${sevCls}" title="${escapeHtml(`${gName}: ${gReg}`)}">
            <div class="station-top-row">
              <div class="station-meta">
                <span class="station-code">${escapeHtml(g.code)}</span>
                <span class="station-name">${escapeHtml(gName)}</span>
              </div>
              <span class="station-val">+${mpd.toFixed(2)}m</span>
            </div>
            ${tideLine}
          </div>`;
      }).join("");
    }

    // Summary metrics bar: SLR, Effective 1-hr Design Rainfall (+%), Coastal Flooded Area
    const metricsEl = document.getElementById("climateMetricsBar");
    if (metricsEl) {
      const slrStr = entry.slr_m > 0 ? `+${entry.slr_m.toFixed(2)}m` : "0.00m";
      const rainMm = getActiveRainMmHr();
      const rainValStr = rainMm > 0 ? `${Math.round(rainMm)} mm/h` : "0 mm/h";
      const rainSubStr =
        rainMm > 0 && entry.rainfall_inc_pct > 0
          ? `+${entry.rainfall_inc_pct.toFixed(1)}%`
          : "";
      const isCentury = rainMm >= 158.1;
      const areaStr = `~${state.floodedKm2.toFixed(1)} km²`;
      metricsEl.innerHTML = `
        <div class="climate-metric">
          <span class="climate-metric-lbl">${escapeHtml(t.climateSlr)}</span>
          <span class="climate-metric-val">${escapeHtml(slrStr)}</span>
        </div>
        <div class="climate-metric" title="${escapeHtml(t.rainIntensityLine(rainMm, entry.rainfall_inc_pct))}">
          <span class="climate-metric-lbl">${escapeHtml(t.climateRainBenchLbl || t.climateRainInc)}</span>
          <span class="climate-metric-val ${isCentury ? "is-century" : ""}">${escapeHtml(rainValStr)}</span>
          ${rainSubStr ? `<span class="climate-metric-sub">${escapeHtml(rainSubStr)}</span>` : ""}
        </div>
        <div class="climate-metric">
          <span class="climate-metric-lbl">${escapeHtml(t.climateArea)}</span>
          <span class="climate-metric-val">${escapeHtml(areaStr)}</span>
        </div>`;
      const zonesEl = document.getElementById("climateRainZones");
      if (zonesEl) {
        if (rainMm >= 50 && state.climateData?.rainfall_zones) {
          const activeZone = getActiveInspectedRainZoneKey();
          const zoneKeys = ["hko", "tms", "wlantau", "ndist"];
          zonesEl.classList.remove("hidden");
          zonesEl.innerHTML = `
            <div class="rain-zones-note">${escapeHtml(t.climateRainZonesNote || "")}</div>
            <div class="rain-zones-grid">
              ${zoneKeys
                .map((zKey) => {
                  const zMm = Math.round(
                    getEffectiveRainMmHr(
                      state.climate.year,
                      state.climate.scenario,
                      state.climate.returnPeriod,
                      zKey
                    )
                  );
                  const zLbl = t.rainZoneShort?.[zKey] || t.rainZoneLabels?.[zKey] || zKey;
                  const isAct = activeZone === zKey;
                  return `<div class="rain-zone-chip ${isAct ? "is-active-zone" : ""}" data-rain-zone="${zKey}"><span class="rain-zone-name">${escapeHtml(zLbl)}</span><span class="rain-zone-val">${zMm} mm/h</span></div>`;
                })
                .join("")}
            </div>`;
        } else {
          zonesEl.classList.add("hidden");
        }
      }
      const pluvNoteEl = document.getElementById("climatePluvialNote");
      if (pluvNoteEl && typeof t.climatePluvialNote === "function") {
        pluvNoteEl.textContent = t.climatePluvialNote(entry.slr_m, rainMm < 50);
      }
    }
  }

  // 3. Custom Uniform mPD Controls
  const ticksEl = document.getElementById("surgeTicks");
  const descEl = document.getElementById("surgeDesc");
  const badgeEl = document.getElementById("surgeBadge");

  if (badgeEl) {
    badgeEl.textContent =
      state.surgeMpd <= 0.05
        ? t.surgePresets[0].short
        : `+${state.surgeMpd.toFixed(1)} mPD`;
    badgeEl.style.color =
      state.surgeMpd <= 0.1
        ? "var(--text-secondary)"
        : state.surgeMpd < 3.0
        ? "#38bdf8"
        : state.surgeMpd < 4.5
        ? "#fb923c"
        : "#fb7185";
  }

  if (descEl) {
    descEl.textContent = t.surgeAreaStat(
      lidar.getFloodedKm2(state.surgeMpd),
      state.surgeMpd
    );
  }

  if (ticksEl) {
    ticksEl.innerHTML = t.surgePresets
      .map((p, idx) => {
        const isMatch = Math.abs(state.surgeMpd - p.mpd) < 0.12;
        const parts = p.short.split(" ");
        const topTxt = parts[0] || "";
        const subTxt = parts.slice(1).join(" ");
        return `
          <button type="button" class="sim-tick-btn ${
            isMatch ? `active lvl-${idx}` : ""
          }" data-mpd="${p.mpd}" title="${escapeHtml(p.label)}">
            <span class="tick-main">${escapeHtml(topTxt)}</span>
            ${subTxt ? `<span class="tick-sub">${escapeHtml(subTxt)}</span>` : ""}
          </button>`;
      })
      .join("");

    ticksEl.querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => {
        setSurgeLevel(Number(btn.dataset.mpd), true);
        updateUrlHash();
      });
    });
  }
  // 4. Sync Mobile Bottom Scenario Pill
  const mobScenBtn = document.getElementById("mobScenarioBtn");
  if (mobScenBtn) {
    if (state.surgeMode === "custom") {
      mobScenBtn.textContent = `+${state.surgeMpd.toFixed(1)} mPD`;
    } else {
      const yrTxt =
        state.climate.year === "present" ? t.climateYearPresent : state.climate.year;
      const rpTxt = t.rpLabels[state.climate.returnPeriod] || state.climate.returnPeriod;
      mobScenBtn.textContent = `${yrTxt} · ${rpTxt} · ${state.climate.scenario}`;
    }
  }
}

function setSurgeMode(mode) {
  if (mode !== "climate" && mode !== "custom") return;
  state.surgeMode = mode;
  applyClimateChange();
}

function getActiveInspectedRainZoneKey() {
  if (state.customPin) {
    return lidar.getRainZoneKeyAtLatLng(state.customPin.lat, state.customPin.lng);
  }
  if (state.selectedId) {
    const loc = state.locations.find((l) => l.id === state.selectedId);
    if (loc) return lidar.getRainZoneKeyAtLatLng(loc.lat, loc.lng);
  }
  return null;
}

function syncActiveRainZoneHighlight() {
  const zonesEl = document.getElementById("climateRainZones");
  if (!zonesEl) return;
  const activeZone = getActiveInspectedRainZoneKey();
  zonesEl.querySelectorAll("[data-rain-zone]").forEach((chip) => {
    chip.classList.toggle("is-active-zone", chip.dataset.rainZone === activeZone);
  });
}

function applyClimateChange() {
  if (state.miniIcm.status !== "running") {
    state.miniIcm.rainMmHr = null;
  }
  state.floodedKm2 = lidar.getFloodedKm2(getActiveWaterLevels());
  renderSurgeControls();
  updateLiDARFloodOverlay(false);
  refreshMapData();
  updateUrlHash();
  refreshActiveInspector();
  if (map) {
    trackEvent("scenario", getScenarioSummaryText());
  }
}

function setSurgeLevel(mpd, immediate = false) {
  state.surgeMode = "custom";
  state.surgeMpd = Math.max(0, Math.min(7.5, Number(mpd)));
  document.getElementById("surgeSlider").value = state.surgeMpd.toFixed(1);
  state.floodedKm2 = lidar.getFloodedKm2(state.surgeMpd);
  renderSurgeControls();

  if (surgeTileTimer) clearTimeout(surgeTileTimer);
  if (immediate) {
    updateLiDARFloodOverlay(false);
    refreshMapData();
    refreshActiveInspector();
    return;
  }

  // Smooth 55ms tile refresh on continuous drag — MapLibre only updates the ~6-10 visible tiles!
  surgeTileTimer = setTimeout(() => {
    surgeTileTimer = null;
    updateLiDARFloodOverlay(false);
  }, 55);

  if (beaconRefreshTimer) clearTimeout(beaconRefreshTimer);
  beaconRefreshTimer = setTimeout(() => {
    refreshMapData();
    refreshActiveInspector();
  }, 110);
}

function renderQuickFlies() {
  const t = I18N[state.lang];
  const grid = document.getElementById("flyGrid");
  grid.innerHTML = t.quickFlies
    .map(
      (item) => `
      <button type="button" class="fly-chip ${
        state.activeFlyId === item.id ? "active" : ""
      }" data-fly="${item.id}">
        ${escapeHtml(item.label)}
      </button>`
    )
    .join("");

  grid.querySelectorAll("button").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.fly;
      if (target === "overview") {
        state.activeFlyId = "overview";
        closeInspector();
        renderQuickFlies();
        map?.flyTo({ ...DEFAULT_CAMERA, duration: 1350 });
      } else {
        selectLocation(target, true);
      }
      document.getElementById("sidebar").classList.remove("mobile-open");
    });
  });
}

function renderGuideModal() {
  const t = I18N[state.lang];
  setText("modalTitle", t.modalTitle);
  const lastUpdated = state.siteConfig?.last_updated || "2026-12-21";
  const el = document.getElementById("modalContent");
  el.innerHTML = `
    <div class="modal-meta-row">
      <span>${escapeHtml(t.lastUpdatedLabel(lastUpdated))}</span>
      <button type="button" class="play-timeline-btn" style="border-radius:999px;padding:3px 10px;border:1px solid var(--border-strong);background:var(--accent-coastal-bg);color:var(--accent-coastal);font-size:11px;font-weight:700;cursor:pointer;" data-guide-inquiry="1">${escapeHtml(t.inquiryBtn)}</button>
    </div>

    <div class="rpe-disclaimer-box">${escapeHtml(t.rpeDisclaimerExact)}</div>

    <p style="font-size:13px;line-height:1.62;color:var(--text-secondary);margin-top:10px;">${escapeHtml(t.modalIntro)}</p>

    <div class="can-cannot-grid">
      <div class="can-card">
        <h4>✓ ${escapeHtml(t.modalCanTitle)}</h4>
        <ul>${t.modalCanList.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>
      </div>
      <div class="cannot-card">
        <h4>✕ ${escapeHtml(t.modalCannotTitle)}</h4>
        <ul>${t.modalCannotList.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>
      </div>
    </div>

    <div class="modal-assumptions-box">
      <h3>${escapeHtml(t.modalAssumptionsTitle)}</h3>
      <ul>
        ${t.modalAssumptions.map((a) => `<li>${escapeHtml(a)}</li>`).join("")}
      </ul>
    </div>

    <div class="modal-section">
      <h3>${escapeHtml(t.hotlinesTitle)}</h3>
      <div class="hotline-grid">
        ${t.hotlines
          .map(
            (h) => `
            <a class="hotline-item" href="tel:${h.num.replace(/\s+/g, "")}">
              <span class="hotline-num">${escapeHtml(h.num)}</span>
              <span class="hotline-name">${escapeHtml(h.name)}</span>
            </a>`
          )
          .join("")}
      </div>
    </div>

    <div class="modal-section">
      <h3>${escapeHtml(t.modalSourcesTitle)}</h3>
      <ul>
        ${t.modalSources.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}
      </ul>
    </div>

    <div class="disclaimer-box">${escapeHtml(t.modalDisclaimer)}</div>
  `;

  el.querySelector("[data-guide-inquiry]")?.addEventListener("click", () => {
    document.getElementById("guideModal").classList.add("hidden");
    trackEvent("inquiry", "method_modal");
    openInquiryModal();
  });
}

function openInquiryModal() {
  renderInquiryModal();
  document.getElementById("inquiryModal")?.classList.remove("hidden");
}

function renderInquiryModal() {
  const t = I18N[state.lang];
  setText("inquiryModalTitle", t.inquiryModalTitle);
  const el = document.getElementById("inquiryContent");
  if (!el) return;

  const a = state.siteConfig?.author || {};
  const authorName = (state.lang === "tc" ? a.name_tc : a.name_en) || "Hin";
  const authorCred = (state.lang === "tc" ? a.credentials_tc : a.credentials_en) || "";
  const authorBio = (state.lang === "tc" ? a.bio_tc : a.bio_en) || "";
  const web3Key = (a.web3forms_key || "").trim();
  const formspreeUrl = (a.formspree_endpoint || "").trim();
  const email = (a.email || "").trim();
  const formUrl = (a.inquiry_form_url || "").trim();

  el.innerHTML = `
    <div class="inquiry-author-box">
      <div class="inquiry-author-name">${escapeHtml(authorName)}</div>
      ${authorCred ? `<div class="inquiry-author-cred">${escapeHtml(authorCred)}</div>` : ""}
      ${authorBio ? `<p class="inquiry-author-bio">${escapeHtml(authorBio)}</p>` : ""}
    </div>

    <form id="inquiryForm" class="inquiry-form">
      <div class="inquiry-field">
        <label for="inqType">${escapeHtml(t.inquiryTypeLabel)}</label>
        <select id="inqType">
          ${t.inquiryTypes.map((opt) => `<option value="${escapeHtml(opt.id)}">${escapeHtml(opt.label)}</option>`).join("")}
        </select>
      </div>
      <div class="inquiry-field">
        <label for="inqName">${escapeHtml(t.inquiryNameLabel)}</label>
        <input id="inqName" type="text" placeholder="${escapeHtml(t.inquiryNamePh)}" />
      </div>
      <div class="inquiry-field">
        <label for="inqContact">${escapeHtml(t.inquiryContactLabel)}</label>
        <input id="inqContact" type="text" placeholder="${escapeHtml(t.inquiryContactPh)}" />
      </div>
      <input id="inqBotcheck" type="text" name="botcheck" tabindex="-1" autocomplete="off" style="display:none;" aria-hidden="true" />
      <div class="inquiry-field">
        <label for="inqMsg">${escapeHtml(t.inquiryMsgLabel)}</label>
        <textarea id="inqMsg" placeholder="${escapeHtml(t.inquiryMsgPh)}"></textarea>
      </div>
      <div id="inqFeedback" class="inquiry-feedback hidden"></div>
      <button id="inqSubmitBtn" type="submit" class="btn btn-primary" style="width:100%;">${escapeHtml(t.inquirySubmitBtn)}</button>
      ${
        email || formUrl
          ? `<div class="inquiry-ext-links">
              ${email ? `<a class="btn" href="mailto:${encodeURIComponent(email)}">${escapeHtml(t.inquiryDirectEmailBtn)}</a>` : ""}
              ${formUrl ? `<a class="btn" href="${escapeHtml(formUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t.inquiryExternalFormBtn)}</a>` : ""}
            </div>`
          : ""
      }
    </form>
  `;

  el.querySelector("#inquiryForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    // Honeypot anti-spam trap
    if ((el.querySelector("#inqBotcheck")?.value || "").trim()) return;

    const typeSel = el.querySelector("#inqType");
    const typeId = typeSel?.value || "talk";
    const typeLabel = typeSel?.options?.[typeSel.selectedIndex]?.text || typeId;
    const sender = (el.querySelector("#inqName")?.value || "").trim();
    const contact = (el.querySelector("#inqContact")?.value || "").trim();
    const msgEl = el.querySelector("#inqMsg");
    const msg = (msgEl?.value || "").trim();
    const fb = el.querySelector("#inqFeedback");
    const submitBtn = el.querySelector("#inqSubmitBtn");

    if (!msg) {
      fb.className = "inquiry-feedback is-error";
      fb.textContent = t.inquiryNeedMsg;
      return;
    }

    if ((web3Key || formspreeUrl) && !contact) {
      fb.className = "inquiry-feedback is-error";
      fb.textContent = t.inquiryNeedContact;
      return;
    }

    const subjBase =
      (state.lang === "tc" ? a.inquiry_subject_tc : a.inquiry_subject_en) ||
      "HK Flood Risk Map Inquiry";
    const spotStr = state.activeReportContext ? `${state.activeReportContext.name} (${window.location.href})` : "";
    const summaryText = [
      `${subjBase} — ${typeLabel}`,
      sender ? `From: ${sender}` : "",
      contact ? `Contact: ${contact}` : "",
      `Message: ${msg}`,
      spotStr ? `Map Spot: ${spotStr}` : `Page: ${window.location.href}`
    ]
      .filter(Boolean)
      .join("\n");

    trackEvent("inquiry_submit", typeId);

    const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact);

    if (web3Key || formspreeUrl) {
      const origLabel = submitBtn?.textContent || t.inquirySubmitBtn;
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = t.inquirySendingBtn;
      }
      fb.className = "inquiry-feedback hidden";

      try {
        let ok = false;
        if (web3Key) {
          const res = await fetch("https://api.web3forms.com/submit", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json"
            },
            body: JSON.stringify({
              access_key: web3Key,
              subject: `${subjBase} — ${typeLabel}`,
              from_name: sender || "HK Flood Risk Map Visitor",
              ...(isEmail ? { replyto: contact } : {}),
              inquiry_type: typeLabel,
              sender: sender || "(not provided)",
              contact,
              map_spot: spotStr || "(none)",
              page_url: window.location.href,
              message: msg,
              botcheck: false
            })
          });
          const data = await res.json().catch(() => null);
          ok = res.ok && Boolean(data?.success);
        } else {
          const res = await fetch(formspreeUrl, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json"
            },
            body: JSON.stringify({
              _subject: `${subjBase} — ${typeLabel}`,
              inquiry_type: typeLabel,
              name: sender || "(not provided)",
              contact,
              ...(isEmail ? { email: contact } : {}),
              map_spot: spotStr || "(none)",
              page_url: window.location.href,
              message: msg
            })
          });
          ok = res.ok;
        }

        if (ok) {
          fb.className = "inquiry-feedback";
          fb.textContent = t.inquirySentOk;
          if (msgEl) msgEl.value = "";
        } else {
          throw new Error("Submit rejected");
        }
      } catch (_) {
        try {
          await navigator.clipboard.writeText(summaryText);
        } catch (__) {}
        fb.className = "inquiry-feedback is-error";
        fb.textContent = t.inquirySendErr;
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = origLabel;
        }
      }
      return;
    }

    if (formUrl) {
      window.open(formUrl, "_blank", "noopener,noreferrer");
      fb.className = "inquiry-feedback";
      fb.textContent = t.inquiryExternalFormBtn;
      return;
    }

    if (email) {
      const mailto = `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(
        `${subjBase} (${typeLabel})`
      )}&body=${encodeURIComponent(summaryText)}`;
      window.location.href = mailto;
      fb.className = "inquiry-feedback";
      fb.textContent = t.inquiryMailOpened;
      return;
    }

    try {
      await navigator.clipboard.writeText(summaryText);
    } catch (_) {}
    fb.className = "inquiry-feedback";
    fb.textContent = t.inquiryCopiedOk;
  });
}

// --- Search (Local 293 DSD Sites + Official HK Gov All-HK Address/Landmark Search) & Geolocation ---

function renderSearchDropdown(localMatches, govMatches, isSearchingGov) {
  const box = document.getElementById("searchResults");
  const t = I18N[state.lang];

  if (!localMatches.length && !govMatches.length && !isSearchingGov) {
    box.classList.remove("hidden");
    box.innerHTML = `<div style="padding:8px;font-size:12px;color:var(--text-secondary);">${escapeHtml(t.searchNoResult)}</div>`;
    return;
  }

  const parts = [];
  if (localMatches.length) {
    parts.push(`<div class="search-group-hdr">${escapeHtml(t.searchGroupMapped)}</div>`);
    parts.push(
      ...localMatches.map((loc) => {
        const main = state.lang === "tc" ? loc.name_tc : loc.name_en;
        const sub = state.lang === "tc" ? loc.district_tc : loc.district_en;
        const dotCls =
          loc.category === "coastal"
            ? "dot-coastal"
            : loc.category === "works"
            ? "dot-works"
            : loc.category === "blockage"
            ? "dot-blockage"
            : loc.category === "historical"
            ? "dot-historical"
            : "dot-urban";
        return `
          <button type="button" class="search-item" data-id="${escapeHtml(loc.id)}">
            <div>
              <div class="search-item-name">${escapeHtml(main)}</div>
              <div class="search-item-sub">${escapeHtml(sub)}</div>
            </div>
            <span class="dot-tag ${dotCls}"></span>
          </button>`;
      })
    );
  }

  if (govMatches.length || isSearchingGov) {
    parts.push(`<div class="search-group-hdr">${escapeHtml(t.searchGroupGov)}</div>`);
    if (isSearchingGov && !govMatches.length) {
      parts.push(
        `<div style="padding:6px 8px;font-size:11.5px;color:var(--text-secondary);">${escapeHtml(t.searchSearching)}</div>`
      );
    } else {
      parts.push(
        ...govMatches.map((g, idx) => {
          const main = state.lang === "tc" ? g.name_tc : g.name_en;
          const sub = state.lang === "tc" ? g.sub_tc : g.sub_en;
          return `
            <button type="button" class="search-item" data-gov-idx="${idx}">
              <div>
                <div class="search-item-name">${escapeHtml(main)}</div>
                <div class="search-item-sub">${escapeHtml(sub)}</div>
              </div>
              <span class="dot-tag dot-gov"></span>
            </button>`;
        })
      );
    }
  }

  box.classList.remove("hidden");
  box.innerHTML = parts.join("");

  box.querySelectorAll("[data-id]").forEach((btn) => {
    btn.addEventListener("click", () => {
      trackEvent("search", btn.dataset.id);
      selectLocation(btn.dataset.id, true);
      box.classList.add("hidden");
      document.getElementById("sidebar").classList.remove("mobile-open");
    });
  });

  box.querySelectorAll("[data-gov-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const place = govMatches[Number(btn.dataset.govIdx)];
      if (place) {
        trackEvent("search", place.name_tc || place.name_en || "place");
        inspectCustomPoint(place.lat, place.lng, place, true);
        box.classList.add("hidden");
        document.getElementById("sidebar").classList.remove("mobile-open");
      }
    });
  });
}

function mergePlaces(localPlaces, remotePlaces) {
  const out = [];
  const seen = new Set();
  for (const p of [...localPlaces, ...remotePlaces]) {
    const key = `${(p.name_tc || p.name_en || "").toLowerCase()}|${Number(p.lat).toFixed(2)}|${Number(p.lng).toFixed(2)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out.slice(0, 8);
}

function handleSearch(query) {
  const box = document.getElementById("searchResults");
  const q = query.trim();
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  if (searchAbortCtrl) {
    searchAbortCtrl.abort();
    searchAbortCtrl = null;
  }

  if (!q) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }

  const qLower = q.toLowerCase();
  const localMatches = state.locations
    .filter(
      (l) =>
        l.name_en.toLowerCase().includes(qLower) ||
        l.name_tc.toLowerCase().includes(qLower) ||
        l.district_en.toLowerCase().includes(qLower) ||
        l.district_tc.toLowerCase().includes(qLower)
    )
    .slice(0, 6);

  const instantPlaces = searchLocalHKPlaces(q);
  const shouldQueryGov = q.length >= 2;
  renderSearchDropdown(localMatches, instantPlaces, shouldQueryGov);

  if (shouldQueryGov) {
    searchDebounceTimer = setTimeout(async () => {
      const ctrl = new AbortController();
      searchAbortCtrl = ctrl;
      try {
        const govMatches = await searchHKAddress(q, ctrl.signal);
        if (ctrl.signal.aborted) return;
        renderSearchDropdown(localMatches, mergePlaces(instantPlaces, govMatches), false);
      } catch (err) {
        if (!ctrl.signal.aborted) {
          renderSearchDropdown(localMatches, instantPlaces, false);
        }
      }
    }, 260);
  }
}

function handleNearMe() {
  const t = I18N[state.lang];
  const msg = document.getElementById("nearMeMsg");
  msg.classList.remove("hidden");
  msg.textContent = t.nearMeChecking;

  if (!navigator.geolocation) {
    msg.textContent = t.nearMeDenied;
    return;
  }

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const { latitude, longitude } = pos.coords;
      const mySample = lidar.sample(latitude, longitude, getActiveWaterLevels());
      const elevStr =
        mySample && !mySample.isOcean
          ? `+${mySample.elevMpd.toFixed(1)} mPD`
          : "N/A";
      let nearest = null;
      let minDist = Infinity;
      for (const loc of state.locations) {
        const d = haversineKm(latitude, longitude, loc.lat, loc.lng);
        if (d < minDist) {
          minDist = d;
          nearest = loc;
        }
      }
      if (nearest) {
        const name = state.lang === "tc" ? nearest.name_tc : nearest.name_en;
        msg.textContent = t.nearMeResult(minDist, name, elevStr);
      }
      inspectCustomPoint(
        latitude,
        longitude,
        {
          name_tc: "我的目前位置",
          name_en: "My Current Location"
        },
        true
      );
      document.getElementById("sidebar").classList.remove("mobile-open");
    },
    () => {
      msg.textContent = t.nearMeDenied;
    },
    { enableHighAccuracy: true, timeout: 8000 }
  );
}

// --- URL Hash Sharing ---

function updateUrlHash() {
  const params = new URLSearchParams();
  params.set("lang", state.lang);
  params.set("mode", state.surgeMode);
  if (state.surgeMode === "climate") {
    params.set("yr", state.climate.year);
    if (state.climate.year !== "present") {
      params.set("ssp", state.climate.scenario);
      params.set("bnd", state.climate.bound);
    }
    params.set("rp", state.climate.returnPeriod);
  } else if (state.surgeMpd > 0) {
    params.set("mpd", state.surgeMpd.toFixed(1));
  }
  if (state.selectedId) {
    params.set("loc", state.selectedId);
  } else if (state.customPin) {
    params.set(
      "pt",
      `${state.customPin.lat.toFixed(5)},${state.customPin.lng.toFixed(5)}`
    );
    const nm = state.customPin.name_tc || state.customPin.name_en;
    if (nm) params.set("pn", nm);
  }
  history.replaceState(null, "", `#${params.toString()}`);
}

function readInitialUrlHash() {
  const hash = window.location.hash.replace(/^#/, "");
  if (!hash) return { locId: null, customPt: null };
  const params = new URLSearchParams(hash);
  if (params.get("lang") === "en" || params.get("lang") === "tc") {
    state.lang = params.get("lang");
  }
  const mode = params.get("mode");
  const mpd = parseFloat(params.get("mpd"));
  if (mode === "custom" || (!mode && !Number.isNaN(mpd))) {
    state.surgeMode = "custom";
    if (!Number.isNaN(mpd) && mpd >= 0 && mpd <= 7.5) {
      state.surgeMpd = mpd;
      const slider = document.getElementById("surgeSlider");
      if (slider) slider.value = mpd.toFixed(1);
    }
  } else if (mode === "climate") {
    state.surgeMode = "climate";
    const yr = params.get("yr");
    if (yr === "2030") state.climate.year = "2050";
    else if (yr === "2070") state.climate.year = "2100";
    else if (["present", "2050", "2100"].includes(yr)) {
      state.climate.year = yr;
    }
    const ssp = params.get("ssp");
    if (ssp === "SSP2-4.5" || ssp === "SSP5-8.5") {
      state.climate.scenario = ssp;
    }
    const bnd = params.get("bnd");
    if (bnd === "median" || bnd === "upper") {
      state.climate.bound = bnd;
    }
    const rp = params.get("rp");
    if (["highTide", "2", "5", "10", "20", "50", "100", "200"].includes(rp)) {
      state.climate.returnPeriod = rp;
    }
  }

  let customPt = null;
  const ptStr = params.get("pt");
  if (ptStr) {
    const [la, lo] = ptStr.split(",").map(Number);
    if (Number.isFinite(la) && Number.isFinite(lo)) {
      const pn = params.get("pn") || "";
      customPt = { lat: la, lng: lo, name_tc: pn, name_en: pn };
    }
  }
  return { locId: params.get("loc"), customPt };
}

// --- Event Listeners ---

function bindUI() {
  document.getElementById("langBtn").addEventListener("click", () => {
    state.lang = state.lang === "tc" ? "en" : "tc";
    applyTranslations();
    updateUrlHash();
  });

  document.getElementById("themeBtn").addEventListener("click", () => {
    state.theme = state.theme === "dark" ? "light" : "dark";
    document.body.classList.toggle("theme-dark", state.theme === "dark");
    document.body.classList.toggle("theme-light", state.theme === "light");
    applyTranslations();
    stormwaterStyleLoaded = false; // new basemap style is loading
    map.setStyle(STYLES[state.theme]);
  });

  document.getElementById("resetCamBtn").addEventListener("click", () => {
    state.activeFlyId = "overview";
    renderQuickFlies();
    map.flyTo({ ...DEFAULT_CAMERA, duration: 1200 });
  });

  document.getElementById("mobileToggleBtn").addEventListener("click", () => {
    document.getElementById("sidebar").classList.toggle("mobile-open");
  });

  document.getElementById("closeInspBtn").addEventListener("click", closeInspector);

  document.getElementById("shareLocBtn").addEventListener("click", async () => {
    const t = I18N[state.lang];
    const lbl = document.getElementById("shareLocLabel");
    trackEvent("share_copy", state.activeReportContext?.name || "map");
    try {
      await navigator.clipboard.writeText(window.location.href);
      if (lbl) lbl.textContent = t.shareCopied;
      setTimeout(() => {
        if (lbl) lbl.textContent = I18N[state.lang].shareBtn;
      }, 2200);
    } catch (_) {
      window.prompt(t.shareBtn, window.location.href);
    }
  });

  document.getElementById("saveCardBtn")?.addEventListener("click", async () => {
    const ctx = state.activeReportContext;
    if (!ctx) return;
    const lbl = document.getElementById("saveCardLabel");
    const t = I18N[state.lang];
    trackEvent("share_card", ctx.name);
    if (lbl) lbl.textContent = t.shareCardSaving;
    try {
      await downloadShareCard({ ...ctx, shareUrl: ctx.shareUrl || window.location.href });
    } finally {
      if (lbl) lbl.textContent = I18N[state.lang].shareCardBtn;
    }
  });

  document.getElementById("shareWaBtn")?.addEventListener("click", () => {
    const ctx = state.activeReportContext;
    const t = I18N[state.lang];
    const msg = ctx
      ? state.lang === "tc"
        ? `【${t.appTitle}】${ctx.name}（${ctx.elevText}）\n情景：${ctx.scenarioText}\n初步評估：${ctx.riskBadgeText}\n查看 3D 地圖：${window.location.href}`
        : `[${t.appTitle}] ${ctx.name} (${ctx.elevText})\nScenario: ${ctx.scenarioText}\nAssessment: ${ctx.riskBadgeText}\nView 3D Map: ${window.location.href}`
      : `${t.appTitle}: ${window.location.href}`;
    trackEvent("share_whatsapp", ctx?.name || "map");
    window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, "_blank", "noopener,noreferrer");
  });

  document.getElementById("printPdfBtn")?.addEventListener("click", () => {
    if (!state.activeReportContext) return;
    populatePrintReport(state.activeReportContext);
    trackEvent("print_pdf", state.activeReportContext.name);
    window.print();
  });

  document.getElementById("modeClimateBtn").addEventListener("click", () => {
    setSurgeMode("climate");
  });

  document.getElementById("modeCustomBtn").addEventListener("click", () => {
    setSurgeMode("custom");
  });

  // Mobile Bottom Quick-Action Dock listeners
  document.getElementById("mobScenarioBtn")?.addEventListener("click", () => {
    document.getElementById("sidebar").classList.toggle("mobile-open");
  });
  document.getElementById("mobNearMeBtn")?.addEventListener("click", () => {
    handleNearMe();
  });
  document.getElementById("mobControlsBtn")?.addEventListener("click", () => {
    document.getElementById("sidebar").classList.toggle("mobile-open");
  });

  document.getElementById("surgeSlider").addEventListener("input", (e) => {
    setSurgeLevel(Number(e.target.value), false);
    updateUrlHash();
  });

  document.getElementById("searchInput").addEventListener("input", (e) => {
    handleSearch(e.target.value);
  });

  document.getElementById("nearMeBtn").addEventListener("click", handleNearMe);

  // Layer toggles
  document.getElementById("chkLidarFlood").addEventListener("change", (e) => {
    state.layers.lidarFlood = e.target.checked;
    updateLiDARFloodOverlay(false);
  });
  document.getElementById("chkPluvial").addEventListener("change", (e) => {
    state.layers.pluvial = e.target.checked;
    updateLiDARFloodOverlay(false);
  });
  document.getElementById("chkCoastal").addEventListener("change", (e) => {
    state.layers.coastal = e.target.checked;
    refreshMapData();
  });
  document.getElementById("chkWorks").addEventListener("change", (e) => {
    state.layers.works = e.target.checked;
    refreshMapData();
  });
  document.getElementById("chkBlockage").addEventListener("change", (e) => {
    state.layers.blockage = e.target.checked;
    refreshMapData();
  });
  document.getElementById("chkUrban").addEventListener("change", (e) => {
    state.layers.urban = e.target.checked;
    refreshMapData();
  });
  document.getElementById("chkHistorical")?.addEventListener("change", (e) => {
    state.layers.historical = e.target.checked;
    refreshMapData();
  });
  document.getElementById("chkRainfall").addEventListener("change", (e) => {
    state.layers.rainfall = e.target.checked;
    refreshMapData();
  });
  document.getElementById("chkTerrain").addEventListener("change", (e) => {
    state.layers.terrain = e.target.checked;
    applyTerrainToggle();
  });
  document.getElementById("chkBuildings").addEventListener("change", (e) => {
    state.layers.buildings = e.target.checked;
    applyBuildingsToggle();
  });
  document.getElementById("chkStormPipes").addEventListener("change", (e) => {
    state.layers.stormPipes = e.target.checked;
    if (state.layers.stormPipes) {
      ensureStormwaterLayers();
    } else {
      applyStormwaterVisibility();
    }
    updateStormwaterStatus();
  });

  // Two-Mode Switcher (Territory-Wide Overview vs. Rattle ICM Engineer Mode) & Floating ICM Toolbar
  document.getElementById("appModeOverviewBtn")?.addEventListener("click", () => setAppMode("overview", false));
  document.getElementById("appModeIcmBtn")?.addEventListener("click", () => setAppMode("icm", true));

  document.getElementById("icmTbDistrict")?.addEventListener("change", (e) => {
    const val = e.target.value || "viewport";
    state.rattleIcm.districtKey = val;
    if (val === "viewport") {
      state.rattleIcm.scope = "viewport";
    } else {
      state.rattleIcm.scope = "district";
      const d = (state.rattleIcm.districts || []).find((x) => x.key === val);
      if (d && map && Array.isArray(d.bbox) && d.bbox.length === 4) {
        map.fitBounds([[d.bbox[0], d.bbox[1]], [d.bbox[2], d.bbox[3]]], { padding: 70, maxZoom: 15.2, duration: 850 });
      }
    }
    refreshActiveInspector();
  });

  document.getElementById("icmTbRp")?.addEventListener("change", (e) => {
    const rp = Number(e.target.value) || 50;
    state.rattleIcm.returnPeriod = rp;
    if (state.climate && [2, 5, 10, 20, 50, 100, 200].includes(rp)) {
      state.climate.returnPeriod = String(rp);
      renderSurgeControls();
      updateLiDARFloodOverlay(true);
    }
    if (state.rattleIcm.traceResult) runIcmTrace(state.rattleIcm.traceResult.direction || "both");
    if (state.rattleIcm.profileResult && state.rattleIcm.icmSelection) {
      const s = state.rattleIcm.icmSelection;
      openIcmHydraulicProfile(s.lat, s.lng, s.fid, state.rattleIcm.profileBranchIdx);
    }
    refreshActiveInspector();
  });
  document.getElementById("icmTbDur")?.addEventListener("change", (e) => {
    state.rattleIcm.durationMin = Number(e.target.value) || 60;
    if (state.rattleIcm.traceResult) runIcmTrace(state.rattleIcm.traceResult.direction || "both");
    refreshActiveInspector();
  });
  document.getElementById("icmProfileBtn")?.addEventListener("click", () => {
    const sel = state.rattleIcm.icmSelection;
    if (sel) openIcmHydraulicProfile(sel.lat, sel.lng, sel.fid, 0);
  });
  document.getElementById("icmTraceUpBtn")?.addEventListener("click", () => runIcmTrace("upstream"));
  document.getElementById("icmTraceCatchBtn")?.addEventListener("click", () => runIcmTrace("catchment"));
  document.getElementById("icmToolbarRunBtn")?.addEventListener("click", () => {
    executeRattleIcmRun(null, null, null);
  });
  document.getElementById("icmToggleFloodBtn")?.addEventListener("click", () => {
    state.rattleIcm.floodDimMode = (state.rattleIcm.floodDimMode + 1) % 3;
    applyIcmFloodDimMode();
  });
  document.getElementById("icmToolbarClearBtn")?.addEventListener("click", () => {
    closeIcmProfileDock();
    clearIcmTraceOverlay();
    clearRattleIcmOverlay();
    clearStormwaterSelection();
    pipePopup?.remove();
  });

  // Bottom Hydraulic Profile Dock controls
  document.getElementById("icmProfCloseBtn")?.addEventListener("click", closeIcmProfileDock);
  document.getElementById("icmProfInclDn")?.addEventListener("change", (e) => {
    state.rattleIcm.profileInclDn = Boolean(e.target.checked);
    const sel = state.rattleIcm.icmSelection;
    if (sel) openIcmHydraulicProfile(sel.lat, sel.lng, sel.fid, state.rattleIcm.profileBranchIdx);
  });
  document.getElementById("icmProfExportSvg")?.addEventListener("click", () => {
    const svg = document.getElementById("icmProfSvgEl");
    if (!svg) return;
    const blob = new Blob([svg.outerHTML], { type: "image/svg+xml;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `rattle_icm_profile_${state.rattleIcm.profileResult?.selected_fid || "pipe"}.svg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  // Inquiry & Author Modal
  const inquiryModal = document.getElementById("inquiryModal");
  document.getElementById("inquiryBtn")?.addEventListener("click", () => {
    trackEvent("inquiry", "top_bar");
    openInquiryModal();
  });
  document.getElementById("closeInquiryBtn")?.addEventListener("click", () => {
    inquiryModal?.classList.add("hidden");
  });
  inquiryModal?.addEventListener("click", (e) => {
    if (e.target === inquiryModal) inquiryModal.classList.add("hidden");
  });

  // Donate Modal
  const donateModal = document.getElementById("donateModal");
  document.getElementById("donateBtn").addEventListener("click", () => {
    trackEvent("tip", "open_modal");
    donateModal.classList.remove("hidden");
  });
  document.getElementById("closeDonateBtn").addEventListener("click", () => {
    donateModal.classList.add("hidden");
  });
  donateModal.addEventListener("click", (e) => {
    if (e.target === donateModal) donateModal.classList.add("hidden");
  });

  // Flood Depth Visual Comparison Popover
  const depthPop = document.getElementById("depthVisualPopover");
  const depthBtn = document.getElementById("depthVisualBtn");
  const closeDepthPop = () => {
    depthPop?.classList.add("hidden");
    depthBtn?.setAttribute("aria-expanded", "false");
  };
  depthBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    const isHidden = depthPop?.classList.toggle("hidden");
    depthBtn.setAttribute("aria-expanded", isHidden ? "false" : "true");
    if (!isHidden) renderDepthVisualPopover();
  });
  document.getElementById("closeDepthVisualBtn")?.addEventListener("click", closeDepthPop);
  document.addEventListener("click", (e) => {
    if (
      depthPop &&
      !depthPop.classList.contains("hidden") &&
      !depthPop.contains(e.target) &&
      e.target !== depthBtn
    ) {
      closeDepthPop();
    }
  });

  // Guide & Assumptions Modal
  const modal = document.getElementById("guideModal");
  document.getElementById("guideBtn").addEventListener("click", () => {
    modal.classList.remove("hidden");
  });
  document.getElementById("openAssumptionsBtn")?.addEventListener("click", () => {
    modal.classList.remove("hidden");
  });
  document.getElementById("closeModalBtn").addEventListener("click", () => {
    modal.classList.add("hidden");
  });
  modal.addEventListener("click", (e) => {
    if (e.target === modal) modal.classList.add("hidden");
  });

  window.addEventListener("resize", () => {
    const t = I18N[state.lang];
    setText("inquiryBtnLabel", window.innerWidth <= 960 ? t.inquiryMobileBtn : t.inquiryBtn);
  });
}

// --- Voluntary Donation (configured via data/donate.json) ---

let donateConfig = null;

async function initDonate() {
  try {
    const res = await fetch("./data/donate.json", { cache: "no-cache" });
    if (res.ok) donateConfig = await res.json();
  } catch (_) {
    donateConfig = null;
  }
}

function renderDonate() {
  const btn = document.getElementById("donateBtn");
  const body = document.getElementById("donateContent");
  if (!btn || !body) return;
  const t = I18N[state.lang];
  const cfg = donateConfig || {};
  const enabled = cfg.enabled !== false;
  btn.classList.toggle("hidden", !enabled);
  if (!enabled) return;

  setText("donateBtnLabel", t.donateBtn);
  setText("donateTitle", t.donateTitle);

  const links = (cfg.links || []).filter((l) => l.url && l.url.trim());
  const hasQr = Boolean(cfg.qr && cfg.qr.trim());
  const fpsId = (cfg.fps_id || "").trim();
  const hasFps = Boolean(fpsId);
  const hasAnyMethod = hasQr || hasFps || links.length > 0;

  const caption = state.lang === "tc" ? cfg.qr_caption_tc : cfg.qr_caption_en;
  const fpsLabel =
    (state.lang === "tc" ? cfg.fps_label_tc : cfg.fps_label_en) || "FPS ID";

  body.innerHTML = `
    <p style="font-size:13.5px;line-height:1.65;color:var(--text-primary);">${escapeHtml(t.donateIntro)}</p>
    ${hasQr ? `<img class="donate-qr" src="${escapeHtml(cfg.qr)}" alt="QR" />${caption ? `<div class="donate-caption">${escapeHtml(caption)}</div>` : ""}` : ""}
    ${
      hasFps
        ? `<div class="donate-fps-box">
            <div class="donate-fps-meta">
              <span class="donate-fps-label">${escapeHtml(fpsLabel)}</span>
              <span class="donate-fps-val">${escapeHtml(fpsId)}</span>
            </div>
            <button id="copyFpsBtn" class="btn btn-primary donate-fps-copy" type="button">${escapeHtml(t.donateFpsCopy)}</button>
          </div>`
        : ""
    }
    ${
      links.length
        ? `<div class="donate-links">${links
            .map(
              (l) =>
                `<a class="official-ext-link" href="${escapeHtml(l.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(
                  state.lang === "tc" ? l.label_tc || l.label_en : l.label_en || l.label_tc
                )} ↗</a>`
            )
            .join("")}</div>`
        : ""
    }
    ${
      !hasAnyMethod
        ? `<div class="donate-setup-box">
            <div class="donate-setup-title">${escapeHtml(t.donateSetupTitle)}</div>
            <div class="donate-setup-hint">${escapeHtml(t.donateSetupHint)}</div>
          </div>`
        : ""
    }
    <p class="donate-note">${escapeHtml(t.donateNote)}</p>
  `;

  if (hasFps) {
    const copyBtn = document.getElementById("copyFpsBtn");
    copyBtn?.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(fpsId);
        copyBtn.textContent = I18N[state.lang].donateFpsCopied;
        setTimeout(() => {
          copyBtn.textContent = I18N[state.lang].donateFpsCopy;
        }, 2000);
      } catch (_) {
        window.prompt(fpsLabel, fpsId);
      }
    });
  }
}

function renderDepthVisualPopover() {
  const body = document.getElementById("depthVisualBody");
  if (!body) return;
  const t = I18N[state.lang];
  const swClasses = ["sw-1", "sw-2", "sw-3", "sw-4"];
  const swatches = t.depthBands
    .map(
      (lbl, i) =>
        `<span class="depth-visual-sw-item"><span class="depth-swatch ${swClasses[i]}"></span>${escapeHtml(lbl)}</span>`
    )
    .join("");
  body.innerHTML = `
    <div class="depth-visual-swatches">${swatches}</div>
    ${buildDepthScaleSvg({ lang: state.lang })}
    <div class="depth-visual-sub">${escapeHtml(t.depthVisualSub)}</div>`;
}

function setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// --- Bootstrap ---

async function refreshHKO() {
  try {
    state.hko = await fetchLiveHKO();
    renderStatusBanner();
    refreshMapData();
    refreshActiveInspector();
  } catch (err) {
    console.warn("HKO fetch error:", err);
  }
}

async function refreshHKOTides() {
  try {
    state.hkoTides = await fetchHKOTides();
    renderSurgeControls();
  } catch (err) {
    console.warn("HKO tides fetch error:", err);
  }
}

async function main() {
  const { locId: initialLocId, customPt: initialCustomPt } = readInitialUrlHash();
  bindUI();

  // Overall 8s hard failsafe so the loading screen can NEVER hang on slow mobile connections
  setTimeout(dismissBootOverlay, 8000);
  setBootProgress(30, "同步載入 3D 地圖及香港 LiDAR 數據…", "Loading 3D map & HK LiDAR data…");

  // Launch data loading + map style bootstrap IN PARALLEL for much faster startup!
  dataReadyPromise = Promise.all([loadAllData(), initDonate()]).then(() => {
    lidar.ensurePluvial().then(() => refreshActiveInspector());
    state.floodedKm2 = lidar.getFloodedKm2(getActiveWaterLevels());
    applyTranslations();
    setBootProgress(65, "LiDAR 地形已就緒，正在載入水浸圖層…", "LiDAR ready, building 3D layers…");
  });

  initMap();
  probeRattleIcmHealth();
  refreshHKO();
  refreshHKOTides();
  setInterval(refreshHKO, 5 * 60 * 1000);
  setInterval(refreshHKOTides, 15 * 60 * 1000);

  await dataReadyPromise;

  if (initialLocId) {
    const goLoc = () => setTimeout(() => selectLocation(initialLocId, true), 450);
    if (map.isStyleLoaded()) goLoc();
    else map.once("style.load", goLoc);
  } else if (initialCustomPt) {
    const goPt = () =>
      setTimeout(
        () =>
          inspectCustomPoint(
            initialCustomPt.lat,
            initialCustomPt.lng,
            initialCustomPt,
            true
          ),
        450
      );
    if (map.isStyleLoaded()) goPt();
    else map.once("style.load", goPt);
  }
}

main().catch((err) => {
  console.error("Failed to initialize HK 3D LiDAR Flood Map:", err);
  dismissBootOverlay();
});
