import { I18N } from "./i18n.js?v=21";
import { fetchLiveHKO, fetchHKOTides } from "./hko.js?v=20";
import { HKLidarEngine, TIDE_GAUGE_KEYS } from "./lidar.js?v=20";
import { searchHKAddress } from "./hk_search.js?v=20";
import {
  runMiniIcmSimulation,
  renderDepthFrameToDataUrl,
  buildHydrographSvg
} from "./mini_icm_controller.js?v=21";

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
  layers: {
    lidarFlood: true,
    pluvial: true,
    coastal: true,
    works: true,
    blockage: true,
    urban: true,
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
    rainMmHr: null,
    drainMmHr: 30,
    pinKey: "",
    result: null,
    viewMode: "peak", // "peak" | "frame"
    frameIdx: 5,
    playing: false,
    playTimer: null,
    errorMsg: "",
    runToken: 0
  }
};

const lidar = new HKLidarEngine();
let map = null;
let hoverPopup = null;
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

function getEffectiveRainMmHr(year, scenario, returnPeriod) {
  const cd = state.climateData;
  if (!cd) return 0;
  const base = Number(cd.base_rain_mm_hr?.[returnPeriod] || 0);
  if (base <= 0) return 0;
  const incPct =
    year === "present"
      ? 0
      : Number(cd.projections?.[year]?.[scenario]?.rainfall_inc_pct || 0);
  return base * (1 + incPct / 100.0);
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
  const rain10 = Math.round(getActiveRainMmHr() * 10);
  return `hkpluvial://{z}/{x}/{y}/${rain10}`;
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
  const [dsdCoastalRes, dsdWorksRes, dsdBlockageRes, urbanRes, climateRes] = await Promise.all([
    fetch("./data/dsd_coastal_areas.geojson"),
    fetch("./data/dsd_works.json"),
    fetch("./data/dsd_blockage.json"),
    fetch("./data/urban_flood_hotspots.json"),
    fetch("./data/climate_projections.json"),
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

  state.locations = [
    ...coastalLocations,
    ...worksLocations,
    ...blockageLocations,
    ...urbanLocations
  ];
}

// --- Dynamic 3D GeoJSON Builders ---

function buildFloodGeoJSON() {
  const rainMap = state.hko?.rainfallByDistrict || {};
  const zoneFeatures = [];
  const beaconFeatures = [];
  const labelFeatures = [];
  const blockageFeatures = [];

  for (const loc of state.locations) {
    if (loc.category === "coastal" && !state.layers.coastal) continue;
    if (loc.category === "works" && !state.layers.works) continue;
    if (loc.category === "blockage" && !state.layers.blockage) continue;
    if (loc.category === "urban" && !state.layers.urban) continue;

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
    blockage: { type: "FeatureCollection", features: blockageFeatures }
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
      const m = params.url.match(/^hkpluvial:\/\/(\d+)\/(\d+)\/(\d+)\/(\d+)$/);
      if (!m) return { data: lidar.getEmptyTileBuffer() };
      syncViewportFocus();
      const z = Number(m[1]);
      const x = Number(m[2]);
      const y = Number(m[3]);
      const rainMm = Number(m[4]) / 10.0;
      const buf = await lidar.scheduleTileRender(
        params.url,
        z,
        x,
        y,
        () => lidar.renderPluvialTilePng(z, x, y, rainMm),
        abortController?.signal
      );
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
      "blockage-points",
      "flood-zones-3d",
      "flood-labels",
      "blockage-labels"
    ].filter((id) => Boolean(map.getLayer(id)));
    const hits = queryLayers.length
      ? map.queryRenderedFeatures(e.point, { layers: queryLayers })
      : [];
    if (hits.length > 0 && hits[0].properties?.id) {
      selectLocation(hits[0].properties.id, true);
      return;
    }

    // Tap anywhere inside Hong Kong LiDAR bounds -> Personal Risk Card!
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
          : t.legendUrban;
      hoverPopup
        .setLngLat(e.lngLat)
        .setHTML(
          `<div style="font-weight:700;margin-bottom:2px;">${escapeHtml(p.name)}</div>
           <div style="font-size:11px;opacity:0.85;">${escapeHtml(tag)} · LiDAR ${escapeHtml(p.elevStr)}</div>`
        )
        .addTo(map);
    } else {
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
  // 1. Official Hong Kong LandsD 5m LiDAR Terrarium 3D DEM Tiles
  // IMPORTANT: append raw "{z}/{x}/{y}.png" AFTER new URL() so braces are NOT percent-encoded!
  if (!map.getSource("hk-lidar-terrain")) {
    const tileBase = new URL("./data/lidar_tiles/", window.location.href).href;
    map.addSource("hk-lidar-terrain", {
      type: "raster-dem",
      tiles: [`${tileBase}{z}/{x}/{y}.png`],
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
          "raster-opacity": state.layers.pluvial && activeRain >= 50 ? 0.84 : 0,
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
  // beneath base map labels, flood-risk beacons, blockage points and 3D columns)
  ensureStormwaterLayers();

  // 4c. Optional MiniICM bounded 2D catchment flood overlay (if a simulation is active)
  ensureMiniIcmLayers();

  // 5. 3D Flood Risk Beacons, Footprints, Live Rainfall Columns & Labels
  const geo = buildFloodGeoJSON();
  const rainGeo = buildRainfallGeoJSON();

  map.addSource("flood-zones-src", { type: "geojson", data: geo.zones });
  map.addSource("flood-beacons-src", { type: "geojson", data: geo.beacons });
  map.addSource("flood-labels-src", { type: "geojson", data: geo.labels });
  map.addSource("blockage-pts-src", { type: "geojson", data: geo.blockage });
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
      showPluvial ? 0.82 : 0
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
const STORMWATER_DATA_URL = "./data/stormwater_pipes.json";
const STORMWATER_PIPE_MINZOOM = 13;
const STORMWATER_MANHOLE_MINZOOM = 15;
const STORMWATER_LAYER_IDS = ["stormwater-culverts", "stormwater-pipes", "stormwater-manholes"];
let stormwaterDataPromise = null;
let stormwaterGeo = null; // { pipes, culverts, manholes }
let stormwaterStatus = "idle"; // idle | loading | ready | error

function splitStormwaterLinesToGeoJSON(lines) {
  const pipeFeatures = [];
  const culvertFeatures = [];
  for (const flat of lines) {
    if (!Array.isArray(flat) || flat.length < 5) continue;
    const kind = flat[0];
    if (kind !== 0 && kind !== 1 && kind !== 2) continue;
    const coords = [];
    for (let i = 1; i + 1 < flat.length; i += 2) coords.push([flat[i], flat[i + 1]]);
    if (coords.length < 2) continue;
    const feature = { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: coords } };
    if (kind === 2) culvertFeatures.push(feature);
    else pipeFeatures.push(feature);
  }
  return {
    pipes: { type: "FeatureCollection", features: pipeFeatures },
    culverts: { type: "FeatureCollection", features: culvertFeatures }
  };
}

function manholesToGeoJSON(flat) {
  const features = [];
  for (let i = 0; i + 1 < flat.length; i += 2) {
    features.push({ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [flat[i], flat[i + 1]] } });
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
        if (!d || typeof d !== "object" || !Array.isArray(d.lines)) {
          throw new Error("Invalid stormwater pipe payload");
        }
        const { pipes, culverts } = splitStormwaterLinesToGeoJSON(d.lines);
        stormwaterGeo = {
          pipes,
          culverts,
          manholes: manholesToGeoJSON(Array.isArray(d.manholes) ? d.manholes : [])
        };
        stormwaterStatus = "ready";
        ensureStormwaterLayers();
        updateStormwaterStatus();
        return stormwaterGeo;
      })
      .catch((err) => {
        console.warn("Stormwater pipe overlay failed to load:", err);
        stormwaterStatus = "error";
        stormwaterGeo = null;
        stormwaterDataPromise = null; // allow retry when toggled again
        updateStormwaterStatus();
        return null;
      });
  }
  return stormwaterDataPromise;
}

// Track basemap style readiness directly via style.load / setStyle (map.isStyleLoaded()
// can stay false while streaming terrain tiles, and map.getStyle().layers can be stale mid-switch).
let stormwaterStyleLoaded = false;
function isStormwaterStyleReady() {
  return Boolean(map && stormwaterStyleLoaded);
}

function ensureStormwaterLayers() {
  if (!map || !state.layers.stormPipes) return;
  if (!stormwaterGeo) {
    loadStormwaterData();
    return;
  }
  // If basemap style is mid-load/mid-switch, setup3DScene() on style.load will call us again.
  if (!isStormwaterStyleReady()) return;
  if (!map.getSource("stormwater-pipes-src")) {
    map.addSource("stormwater-pipes-src", { type: "geojson", data: stormwaterGeo.pipes });
    map.addSource("stormwater-culverts-src", { type: "geojson", data: stormwaterGeo.culverts });
    map.addSource("stormwater-manholes-src", { type: "geojson", data: stormwaterGeo.manholes });
  }
  // Insert beneath base map symbol labels (falling back to the first 3D flood overlay)
  const firstSymbol = findFirstSymbolLayerId();
  const beforeId =
    (firstSymbol && firstSymbol !== "blockage-labels" && firstSymbol !== "flood-labels" ? firstSymbol : null) ||
    ["rainfall-3d-columns", "flood-zones-3d"].find((id) => map.getLayer(id));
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
        "line-width": ["interpolate", ["linear"], ["zoom"], 13, 1.6, 15, 3.2, 17.5, 6],
        "line-opacity": 0.9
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
        "line-width": ["interpolate", ["linear"], ["zoom"], 13, 0.7, 15, 1.6, 17.5, 3.4],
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
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 15, 1.6, 17.5, 3.6],
        "circle-color": dark ? "#e0f2fe" : "#ffffff",
        "circle-stroke-color": dark ? "#38bdf8" : "#0369a1",
        "circle-stroke-width": 1.2,
        "circle-opacity": 0.9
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

// --- MiniICM Click-to-Trace Catchment & Bounded 2D Simulation ---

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
  refreshActiveInspector();
}

function getDefaultMiniIcmRain() {
  if (state.miniIcm.rainMmHr !== null) return state.miniIcm.rainMmHr;
  const activeRain = getActiveRainMmHr();
  return Math.round(Math.max(80, Math.min(260, activeRain >= 50 ? activeRain : 134)));
}

function buildMiniIcmCardHtml(lat, lng, isOcean) {
  const t = I18N[state.lang];
  const mi = state.miniIcm;
  const pinKey = `${lat.toFixed(5)},${lng.toFixed(5)}`;
  const rainVal = getDefaultMiniIcmRain();
  const drainVal = mi.drainMmHr;
  const isRunning = mi.status === "running";
  const hasMatchResult = mi.result && mi.pinKey === pinKey;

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
    <div class="mini-icm-sliders">
      <label class="mini-icm-slider-row">
        <span>${escapeHtml(t.miniIcmRainLabel)}: <strong id="icmRainVal">${rainVal}</strong> mm/h</span>
        <input id="icmRainSlider" type="range" min="40" max="260" step="5" value="${rainVal}" ${isRunning ? "disabled" : ""} />
      </label>
      <label class="mini-icm-slider-row">
        <span>${escapeHtml(t.miniIcmDrainLabel)}: <strong id="icmDrainVal">${drainVal}</strong> mm/h</span>
        <input id="icmDrainSlider" type="range" min="0" max="80" step="5" value="${drainVal}" ${isRunning ? "disabled" : ""} />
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
    const curMin = isFrame && sim.timesMin[mi.frameIdx] ? sim.timesMin[mi.frameIdx] : 90;
    const svg = buildHydrographSvg(mi.result, isFrame ? mi.frameIdx : -1, state.lang);

    bodyHtml += `
      <div class="mini-icm-kpis">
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
      <div class="mini-icm-hydro-legend">${escapeHtml(t.miniIcmHydroLegend)} · ${escapeHtml(demSource)} (~${Math.round(sim.dx)}m)</div>`;
  }

  return `
    <div class="info-card mini-icm-card">
      <div class="mini-icm-header">
        <span class="info-label" style="margin-bottom:0;">${escapeHtml(t.miniIcmTitle)}</span>
        <span class="mini-icm-badge">${escapeHtml(t.miniIcmBadge)}</span>
      </div>
      ${bodyHtml}
      <div class="assumption-footnote">${escapeHtml(t.miniIcmNote)}</div>
    </div>`;
}

function bindMiniIcmCardEvents(body, lat, lng, tideMpd) {
  const mi = state.miniIcm;
  const pinKey = `${lat.toFixed(5)},${lng.toFixed(5)}`;

  body.querySelectorAll("[data-icm-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (mi.status === "running") return;
      mi.mode = btn.dataset.icmMode;
      refreshActiveInspector();
    });
  });

  const rainSlider = body.querySelector("#icmRainSlider");
  if (rainSlider) {
    rainSlider.addEventListener("input", (e) => {
      const v = Number(e.target.value);
      mi.rainMmHr = v;
      const lbl = body.querySelector("#icmRainVal");
      if (lbl) lbl.textContent = String(v);
    });
  }

  const drainSlider = body.querySelector("#icmDrainSlider");
  if (drainSlider) {
    drainSlider.addEventListener("input", (e) => {
      const v = Number(e.target.value);
      mi.drainMmHr = v;
      const lbl = body.querySelector("#icmDrainVal");
      if (lbl) lbl.textContent = String(v);
    });
  }

  body.querySelector("#icmClearBtn")?.addEventListener("click", clearMiniIcmOverlay);

  body.querySelector("#icmRunBtn")?.addEventListener("click", async () => {
    if (mi.status === "running") return;
    stopMiniIcmPlayback();
    const token = ++mi.runToken;
    mi.status = "running";
    mi.progress = 2;
    mi.stage = "trace";
    mi.errorMsg = "";
    const rainMmHr = getDefaultMiniIcmRain();
    mi.rainMmHr = rainMmHr;
    refreshActiveInspector();

    try {
      const res = await runMiniIcmSimulation({
        lidar,
        lat,
        lng,
        mode: mi.mode,
        rainMmHr,
        drainMmHr: mi.drainMmHr,
        tideMpd: Number(tideMpd) || 0,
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

function refreshActiveInspector() {
  if (state.selectedId) {
    const loc = state.locations.find((l) => l.id === state.selectedId);
    if (loc) renderInspector(loc);
  } else if (state.customPin) {
    renderCustomInspector(state.customPin);
  }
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

  const pluv = lidar.samplePluvial(lat, lng, rainMm, coastalSample);
  const sevColors = ["#34d399", "#fbbf24", "#fb923c", "#e879f9"];
  const statusColor = sevColors[pluv.severity] || "#34d399";
  const statusText = t.pluvialLevels[pluv.severity] || t.pluvialLevels[0];

  return `
    <div class="info-card">
      <div class="info-label">${escapeHtml(t.fieldRainImpact)}</div>
      <div class="info-value" style="color:${statusColor};font-weight:600;">${escapeHtml(statusText)}</div>
      <div style="font-size:11px;color:var(--text-secondary);margin-top:5px;line-height:1.45;">
        ${escapeHtml(t.rainIntensityLine(rainMm, incPct))}
      </div>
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

  const rows = cd.years
    .map((yr) => {
      const levels =
        yr === "present"
          ? cd.present.levels[returnPeriod]
          : cd.projections?.[yr]?.[scenario]?.[bound]?.levels?.[returnPeriod];
      if (!levels) return "";
      const s = lidar.sample(lat, lng, levels);
      const rainMm = getEffectiveRainMmHr(yr, scenario, returnPeriod);
      const pluv = lidar.samplePluvial(lat, lng, rainMm, s);
      const yrLabel = yr === "present" ? t.climateYearPresent : yr;
      const isCur = state.surgeMode === "climate" && yr === activeYear;
      let impactHtml = `<span class="tl-pill-safe">${escapeHtml(t.timelineSafe)}</span>`;
      if (!s || s.isOcean) {
        impactHtml = `<span style="color:var(--text-muted);font-size:11px;">${escapeHtml(t.timelineOcean)}</span>`;
      } else if (s.isFlooded) {
        impactHtml = `<span class="tl-pill-flood">${escapeHtml(t.timelineDepth(s.depthM))}</span>`;
      } else if (pluv.severity >= 2) {
        impactHtml = `<span class="tl-pill-flood" style="background:rgba(249,115,22,0.18);color:#fb923c;">${escapeHtml(t.depthRainChip)}</span>`;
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
        `${scenario} (${bndTxt}) · ${rpTxt}`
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
    const rainInc =
      state.surgeMode === "climate" ? getActiveClimateEntry().rainfall_inc_pct : 0;
    surgeMetaText = t.inspectorGaugeMeta(
      getGaugeDisplayName(sample.gaugeKey),
      sample.waterLevelMpd,
      getScenarioSummaryText(),
      rainInc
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
    </div>

    ${buildRainImpactCardHtml(pin.lat, pin.lng, sample)}

    ${buildMiniIcmCardHtml(pin.lat, pin.lng, Boolean(sample?.isOcean))}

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

    <div style="font-size:11px;color:var(--text-muted);text-align:right;">
      ${escapeHtml(t.fieldCoords)}: ${pin.lat.toFixed(5)}, ${pin.lng.toFixed(5)}
    </div>
  `;

  body.querySelectorAll("[data-jump]").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectLocation(btn.dataset.jump, true);
    });
  });

  bindMiniIcmCardEvents(body, pin.lat, pin.lng, sample?.waterLevelMpd || 0);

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
  updateUrlHash();
}

function renderInspector(loc) {
  const t = I18N[state.lang];
  const isCoastal = loc.category === "coastal";
  const isWorks = loc.category === "works";
  const isBlockage = loc.category === "blockage";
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
    const rainInc =
      state.surgeMode === "climate" ? getActiveClimateEntry().rainfall_inc_pct : 0;
    surgeMetaText = t.inspectorGaugeMeta(
      getGaugeDisplayName(sample.gaugeKey),
      sample.waterLevelMpd,
      getScenarioSummaryText(),
      rainInc
    );
  }

  const rainMap = state.hko?.rainfallByDistrict || {};
  const rainVal = rainMap[loc.hko_district]?.max ?? 0;

  const triggerText = isCoastal
    ? t.defaultCoastalTrigger
    : isWorks
    ? t.defaultWorksTrigger
    : isBlockage
    ? t.defaultBlockageTrigger
    : state.lang === "tc"
    ? loc.trigger_tc
    : loc.trigger_en;

  const measuresText = isWorks
    ? t.defaultWorksMeasures
    : isBlockage
    ? t.defaultBlockageMeasures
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
    </div>

    ${buildRainImpactCardHtml(loc.lat, loc.lng, sample)}

    ${buildMiniIcmCardHtml(loc.lat, loc.lng, Boolean(sample?.isOcean))}

    ${buildClimateTimelineHtml(loc.lat, loc.lng)}

    ${
      officialUrl
        ? `<a class="official-ext-link" href="${escapeHtml(officialUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(officialBtnText)}</a>`
        : ""
    }

    <div class="info-card">
      <div class="info-label">${escapeHtml(t.fieldTrigger)}</div>
      <div class="info-value">${escapeHtml(triggerText)}</div>
    </div>

    <div class="info-card">
      <div class="info-label">${escapeHtml(t.fieldMeasures)}</div>
      <div class="info-value" style="white-space:pre-line;">${escapeHtml(measuresText)}</div>
    </div>

    ${
      historyText
        ? `<div class="info-card">
            <div class="info-label">${escapeHtml(t.fieldHistory)}</div>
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

    <div style="font-size:11px;color:var(--text-muted);text-align:right;">
      ${escapeHtml(t.fieldCoords)}: ${loc.lat.toFixed(5)}, ${loc.lng.toFixed(5)}
    </div>
  `;

  bindMiniIcmCardEvents(body, loc.lat, loc.lng, sample?.waterLevelMpd || 0);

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
  setText("lblLayerRainfall", t.layerRainfall);
  setText("lblLayerTerrain", t.layerTerrain);
  setText("lblLayerBuildings", t.layerBuildings);
  setText("lblLayerStormPipes", t.layerStormPipes);
  updateStormwaterStatus();
  setText("cursorElevLabel", t.cursorElevLabel);
  setText("depthLegendTitle", t.legendTitle);
  t.depthBands.forEach((txt, idx) => setText(`depthBand${idx}`, txt));
  setText("depthRainChipText", t.depthRainChip);
  setText("mobNearLabel", t.mobileNearBtn);
  setText("mobCtrlLabel", t.mobileControlsBtn);
  setText("shareLocBtn", t.shareBtn);
  setText("listCountBadge", t.listCount(state.locations.length));
  document.getElementById("searchInput").placeholder = t.searchPlaceholder;
  document.getElementById("resetCamBtn").title = t.resetCam;

  renderSurgeControls();
  renderQuickFlies();
  renderStatusBanner();
  renderGuideModal();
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

    // Year chips
    const yearRow = document.getElementById("climateYearRow");
    if (yearRow) {
      yearRow.innerHTML = cd.years
        .map((yr) => {
          const label = yr === "present" ? t.climateYearPresent : yr;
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
          return `<button type="button" class="clim-chip ${cls}" data-ssp="${ssp}" ${isPresent ? "disabled" : ""}>${ssp}</button>`;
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
          <span class="climate-metric-lbl">${escapeHtml(t.climateRainInc)}</span>
          <span class="climate-metric-val ${isCentury ? "is-century" : ""}">${escapeHtml(rainValStr)}</span>
          ${rainSubStr ? `<span class="climate-metric-sub">${escapeHtml(rainSubStr)}</span>` : ""}
        </div>
        <div class="climate-metric">
          <span class="climate-metric-lbl">${escapeHtml(t.climateArea)}</span>
          <span class="climate-metric-val">${escapeHtml(areaStr)}</span>
        </div>`;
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

function applyClimateChange() {
  state.floodedKm2 = lidar.getFloodedKm2(getActiveWaterLevels());
  renderSurgeControls();
  updateLiDARFloodOverlay(false);
  refreshMapData();
  updateUrlHash();
  refreshActiveInspector();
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
  const el = document.getElementById("modalContent");
  el.innerHTML = `
    <p style="font-size:13.5px;line-height:1.65;color:var(--text-primary);">${escapeHtml(t.modalIntro)}</p>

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
      selectLocation(btn.dataset.id, true);
      box.classList.add("hidden");
      document.getElementById("sidebar").classList.remove("mobile-open");
    });
  });

  box.querySelectorAll("[data-gov-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const place = govMatches[Number(btn.dataset.govIdx)];
      if (place) {
        inspectCustomPoint(place.lat, place.lng, place, true);
        box.classList.add("hidden");
        document.getElementById("sidebar").classList.remove("mobile-open");
      }
    });
  });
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

  const shouldQueryGov = q.length >= 2;
  renderSearchDropdown(localMatches, [], shouldQueryGov);

  if (shouldQueryGov) {
    searchDebounceTimer = setTimeout(async () => {
      const ctrl = new AbortController();
      searchAbortCtrl = ctrl;
      try {
        const govMatches = await searchHKAddress(q, ctrl.signal);
        if (ctrl.signal.aborted) return;
        renderSearchDropdown(localMatches, govMatches, false);
      } catch (err) {
        if (!ctrl.signal.aborted) {
          renderSearchDropdown(localMatches, [], false);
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
    if (["present", "2030", "2050", "2070", "2100"].includes(yr)) {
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
    const btn = document.getElementById("shareLocBtn");
    try {
      await navigator.clipboard.writeText(window.location.href);
      btn.textContent = t.shareCopied;
      setTimeout(() => {
        btn.textContent = I18N[state.lang].shareBtn;
      }, 2200);
    } catch (_) {
      window.prompt(t.shareBtn, window.location.href);
    }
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

  // Donate Modal
  const donateModal = document.getElementById("donateModal");
  document.getElementById("donateBtn").addEventListener("click", () => {
    donateModal.classList.remove("hidden");
  });
  document.getElementById("closeDonateBtn").addEventListener("click", () => {
    donateModal.classList.add("hidden");
  });
  donateModal.addEventListener("click", (e) => {
    if (e.target === donateModal) donateModal.classList.add("hidden");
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
