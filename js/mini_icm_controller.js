/**
 * MiniICM Controller — Bridges HK-Flood-3D UI / MapLibre with the MiniICM 2D Web Worker.
 */

let worker = null;
let d8Sent = false;
let nextReqId = 1;
const pending = new Map();

function ensureWorker() {
  if (!worker) {
    worker = new Worker(new URL("./mini_icm_worker.js?v=39", import.meta.url));
    worker.onmessage = (ev) => {
      const msg = ev.data;
      const entry = pending.get(msg?.requestId);
      if (!entry) return;
      if (msg.type === "progress") {
        entry.onProgress?.(msg.pct);
      } else if (msg.type === "traced" || msg.type === "result") {
        pending.delete(msg.requestId);
        entry.resolve(msg);
      } else if (msg.type === "error") {
        pending.delete(msg.requestId);
        entry.reject(new Error(msg.error || "MiniICM worker error"));
      }
    };
    worker.onerror = (err) => {
      for (const entry of pending.values()) {
        entry.reject(new Error(err?.message || "MiniICM worker crashed"));
      }
      pending.clear();
      worker = null;
      d8Sent = false;
    };
  }
  return worker;
}

function callWorker(payload, transfers = [], onProgress = null) {
  const w = ensureWorker();
  const requestId = nextReqId++;
  return new Promise((resolve, reject) => {
    pending.set(requestId, { resolve, reject, onProgress });
    w.postMessage({ ...payload, requestId }, transfers);
  });
}

/**
 * Sample LiDAR DEM into a uniform (nx, ny) grid for the simulation domain.
 * Uses LOD2 (~10m) where available and requested; seamlessly falls back to LOD1 (~35m).
 */
export async function extractDemGrid(lidar, simBounds, targetNx, targetNy, allowLod2 = true) {
  await lidar.ensureLod1();
  const lod1 = lidar.lod1;
  if (!lod1) throw new Error("LOD 1 LiDAR DTM not available");

  let usedLod2 = false;
  if (allowLod2 && lidar.meta?.lod2) {
    const keys = lidar.getVisibleLod2Keys(simBounds);
    if (keys.length > 0 && keys.length <= 16) {
      const loaded = await Promise.all(keys.map((k) => lidar.ensureLod2Tile(k)));
      usedLod2 = loaded.some(Boolean);
    }
  }

  const [west, south, east, north] = [simBounds.west, simBounds.south, simBounds.east, simBounds.north];
  const [hkW, hkS, hkE, hkN] = lidar.bounds;
  const midLatRad = (((south + north) * 0.5) * Math.PI) / 180.0;
  const widthM = Math.max(100, (east - west) * 111320.0 * Math.cos(midLatRad));
  const heightM = Math.max(100, (north - south) * 110740.0);
  const dx = widthM / targetNx;
  const dy = heightM / targetNy;

  const nCells = targetNx * targetNy;
  const z = new Float32Array(nCells);
  const isOcean = new Uint8Array(nCells);

  const lod2Meta = lidar.meta?.lod2;
  const lod1W = lod1.width;
  const lod1H = lod1.height;
  const lod1Data = lod1.data;

  for (let row = 0; row < targetNy; row++) {
    const lat = north - ((row + 0.5) / targetNy) * (north - south);
    for (let col = 0; col < targetNx; col++) {
      const lng = west + ((col + 0.5) / targetNx) * (east - west);
      let r, g, b;

      if (usedLod2 && lod2Meta) {
        const fx = ((lng - hkW) / (hkE - hkW)) * lod2Meta.cols;
        const fy = ((hkN - lat) / (hkN - hkS)) * lod2Meta.rows;
        const gx = Math.min(lod2Meta.cols - 1, Math.max(0, Math.floor(fx)));
        const gy = Math.min(lod2Meta.rows - 1, Math.max(0, Math.floor(fy)));
        const tile = lidar.lod2Cache.get(`${gx}_${gy}`);
        if (tile) {
          const px = Math.min(lod2Meta.tilePx - 1, Math.max(0, Math.floor((fx - gx) * lod2Meta.tilePx)));
          const py = Math.min(lod2Meta.tilePx - 1, Math.max(0, Math.floor((fy - gy) * lod2Meta.tilePx)));
          const tIdx = (py * tile.width + px) * 4;
          r = tile.data[tIdx];
          g = tile.data[tIdx + 1];
          b = tile.data[tIdx + 2];
        }
      }

      if (r === undefined) {
        const lx = Math.min(lod1W - 1, Math.max(0, Math.round(((lng - hkW) / (hkE - hkW)) * (lod1W - 1))));
        const ly = Math.min(lod1H - 1, Math.max(0, Math.round(((hkN - lat) / (hkN - hkS)) * (lod1H - 1))));
        const lIdx = (ly * lod1W + lx) * 4;
        r = lod1Data[lIdx];
        g = lod1Data[lIdx + 1];
        b = lod1Data[lIdx + 2];
      }

      const cIdx = row * targetNx + col;
      z[cIdx] = (r * 256 + g) * 0.02 - 20.0;
      isOcean[cIdx] = b === 0 ? 1 : 0;
    }
  }

  return {
    nx: targetNx,
    ny: targetNy,
    dx,
    dy,
    bounds: [west, south, east, north],
    z,
    isOcean,
    demSource: usedLod2 ? "LOD2 (~10m)" : "LOD1 (~35m)"
  };
}

/**
 * Rasterize OpenFreeMap building polygons currently loaded in MapLibre into a boolean mask.
 * Fast bbox-filtered ray-casting against simulation cell centers. Gracefully returns zeros if unavailable.
 */
export function extractBuildingMaskFromMap(map, simBounds, targetNx, targetNy) {
  const mask = new Uint8Array(targetNx * targetNy);
  if (!map) return mask;
  const { west, south, east, north } = simBounds;
  const dLng = (east - west) / targetNx;
  const dLat = (north - south) / targetNy;

  let feats = [];
  try {
    if (map.getLayer && map.getLayer("building-3d")) {
      feats = map.queryRenderedFeatures({ layers: ["building-3d"] }) || [];
    }
    if (feats.length === 0 && map.querySourceFeatures) {
      feats = map.querySourceFeatures("openmaptiles", { sourceLayer: "building" }) || [];
    }
  } catch {
    return mask;
  }
  if (!feats.length) return mask;

  const rasterizeRing = (ring) => {
    if (!ring || ring.length < 3) return;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < ring.length; i++) {
      const px = ring[i][0], py = ring[i][1];
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    if (maxX < west || minX > east || maxY < south || minY > north) return;

    const c0 = Math.max(0, Math.floor((minX - west) / dLng));
    const c1 = Math.min(targetNx - 1, Math.ceil((maxX - west) / dLng));
    const r0 = Math.max(0, Math.floor((north - maxY) / dLat));
    const r1 = Math.min(targetNy - 1, Math.ceil((north - minY) / dLat));
    if (c0 > c1 || r0 > r1) return;

    const nV = ring.length;
    for (let r = r0; r <= r1; r++) {
      const cy = north - (r + 0.5) * dLat;
      const rowOff = r * targetNx;
      for (let c = c0; c <= c1; c++) {
        const cx = west + (c + 0.5) * dLng;
        let inside = false;
        for (let i = 0, j = nV - 1; i < nV; j = i++) {
          const xi = ring[i][0], yi = ring[i][1];
          const xj = ring[j][0], yj = ring[j][1];
          if ((yi > cy) !== (yj > cy) && cx < ((xj - xi) * (cy - yi)) / (yj - yi + 1e-18) + xi) {
            inside = !inside;
          }
        }
        if (inside) mask[rowOff + c] = 1;
      }
    }
  };

  for (let f = 0; f < feats.length; f++) {
    const geom = feats[f]?.geometry;
    if (!geom) continue;
    if (geom.type === "Polygon" && geom.coordinates?.length) {
      rasterizeRing(geom.coordinates[0]);
    } else if (geom.type === "MultiPolygon" && geom.coordinates?.length) {
      for (let p = 0; p < geom.coordinates.length; p++) {
        if (geom.coordinates[p]?.length) rasterizeRing(geom.coordinates[p][0]);
      }
    }
  }
  return mask;
}

/**
 * Extract official CSDI stormwater pipes & box culverts inside a simulation domain bbox.
 * Prioritizes box culverts and trunk pipes (>=450mm), falling back to >=300mm / unknown sizes
 * in sparse areas. Caps at maxPipes for snappy browser Web Worker runtime.
 */
export function extractLocalCsdiPipes(rawStormwater, simBounds, maxPipes = 420) {
  if (!rawStormwater || !Array.isArray(rawStormwater.lines)) return [];
  const lines = rawStormwater.lines;
  const lineAttrs = Array.isArray(rawStormwater.line_attrs) ? rawStormwater.line_attrs : null;
  const hasAttrs = Boolean(lineAttrs && lineAttrs.length === lines.length);

  const margin = 0.0004;
  const west = simBounds.west - margin;
  const south = simBounds.south - margin;
  const east = simBounds.east + margin;
  const north = simBounds.north + margin;

  const collect = (minWidthMm, allowZeroWidth) => {
    const out = [];
    for (let idx = 0; idx < lines.length; idx++) {
      const flat = lines[idx];
      if (!flat || flat.length < 5) continue;
      const kind = Number(flat[0]) || 0;
      const a = hasAttrs ? lineAttrs[idx] : null;
      const wMm = a ? Number(a[0]) || 0 : 0;
      const hMm = a ? Number(a[1]) || 0 : 0;
      const cells = a ? Math.max(1, Math.min(8, Number(a[2]) || 1)) : 1;

      if (kind !== 2) {
        if (wMm > 0 && wMm < minWidthMm) continue;
        if (wMm <= 0 && !allowZeroWidth) continue;
      }

      // Fast bbox check against vertices
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (let i = 1; i + 1 < flat.length; i += 2) {
        const x = flat[i];
        const y = flat[i + 1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      if (maxX < west || minX > east || maxY < south || minY > north) continue;

      const nPts = (flat.length - 1) >> 1;
      if (nPts < 2) continue;
      const coords = [];
      if (nPts <= 7) {
        for (let p = 0; p < nPts; p++) coords.push([flat[1 + p * 2], flat[2 + p * 2]]);
      } else {
        // Keep exact start/end plus 5 evenly spaced interior vertices for crisp GeoJSON rendering
        coords.push([flat[1], flat[2]]);
        for (let k = 1; k <= 5; k++) {
          const p = Math.round((k * (nPts - 1)) / 6);
          coords.push([flat[1 + p * 2], flat[2 + p * 2]]);
        }
        coords.push([flat[1 + (nPts - 1) * 2], flat[2 + (nPts - 1) * 2]]);
      }

      const usIl = a && a[3] !== null && a[3] !== undefined && Number.isFinite(Number(a[3])) ? Number(a[3]) : null;
      const dsIl = a && a[4] !== null && a[4] !== undefined && Number.isFinite(Number(a[4])) ? Number(a[4]) : null;
      const lenM = a ? Number(a[5]) || 0 : 0;
      const fid = a && a[7] ? String(a[7]) : "";
      const score = (kind === 2 ? 1e6 : 0) + Math.max(wMm, hMm, 300) * cells;

      out.push({ kind, wMm, hMm, cells, usIl, dsIl, lenM, fid, coords, score });
    }
    return out;
  };

  let candidates = collect(450, false);
  if (candidates.length < 20) candidates = collect(300, false);
  if (candidates.length < 10) candidates = collect(225, true);

  if (candidates.length > maxPipes) {
    candidates.sort((a, b) => b.score - a.score);
    candidates.length = maxPipes;
  }

  return candidates.map(({ score: _score, ...rest }) => rest);
}

/**
 * Execute full Trace -> Bounded DEM Extract -> Building Mask -> [CSDI 1D Pipes] -> 2D/1D-2D Simulation pipeline.
 */
export async function runMiniIcmSimulation({
  lidar,
  map = null,
  lat,
  lng,
  mode,
  rainMmHr,
  drainMmHr,
  tideMpd,
  useBuildings = true,
  defences = null,
  rawStormwater = null,
  ensureStormwaterRaw = null,
  onProgress
}) {
  await lidar.ensureLod1();
  if (!lidar.lod1) throw new Error("LOD 1 LiDAR DTM not loaded");

  onProgress?.(5, "trace");
  const tracePayload = { type: "trace", lat, lng };
  const traceTransfers = [];
  if (!d8Sent) {
    // Copy RGBA buffer once so lidar.lod1 remains intact for map rendering
    const copy = new Uint8ClampedArray(lidar.lod1.data);
    tracePayload.lod1 = {
      buffer: copy.buffer,
      width: lidar.lod1.width,
      height: lidar.lod1.height,
      bounds: lidar.bounds
    };
    traceTransfers.push(copy.buffer);
    d8Sent = true;
  }

  const traced = await callWorker(tracePayload, traceTransfers);
  if (traced.error === "ocean") {
    throw new Error("OCEAN_CELL");
  }

  let csdiPipes = null;
  let proBounds = traced.localBox;
  let proExtendedToSea = false;
  if (mode === "pro1d2d") {
    // Auto-extend 1D-2D box toward the sea outfall when within 1.85 km so coastal tide-locking reaches inland trunks
    const out = traced.outfall;
    if (out?.isOcean && Number.isFinite(out.lat) && Number.isFinite(out.lng)) {
      const midLatRad = ((lat * Math.PI) / 180.0);
      const distSeaM = Math.hypot((out.lng - lng) * 111320.0 * Math.cos(midLatRad), (out.lat - lat) * 110740.0);
      if (distSeaM <= 1850) {
        const padLon = 0.0014;
        const padLat = 0.0012;
        const w = Math.min(traced.localBox.west, out.lng - padLon);
        const e = Math.max(traced.localBox.east, out.lng + padLon);
        const s = Math.min(traced.localBox.south, out.lat - padLat);
        const n = Math.max(traced.localBox.north, out.lat + padLat);
        const maxSpanLon = 2400.0 / (111320.0 * Math.cos(midLatRad));
        const maxSpanLat = 2400.0 / 110740.0;
        const cx = 0.5 * (w + e), cy = 0.5 * (s + n);
        proBounds = {
          west: e - w > maxSpanLon ? cx - 0.5 * maxSpanLon : w,
          east: e - w > maxSpanLon ? cx + 0.5 * maxSpanLon : e,
          south: n - s > maxSpanLat ? cy - 0.5 * maxSpanLat : s,
          north: n - s > maxSpanLat ? cy + 0.5 * maxSpanLat : n
        };
        proExtendedToSea = true;
      }
    }
    onProgress?.(9, "pipes");
    const raw = rawStormwater || (ensureStormwaterRaw ? await ensureStormwaterRaw() : null);
    if (!raw || !Array.isArray(raw.lines)) {
      throw new Error("CSDI stormwater pipe dataset failed to load");
    }
    csdiPipes = extractLocalCsdiPipes(raw, proBounds, proExtendedToSea ? 340 : 300);
  }

  onProgress?.(14, "dem");
  let simBounds, targetNx, targetNy, allowLod2;
  if (mode === "catchment") {
    simBounds = traced.fullBbox;
    const midLatRad = (((simBounds.south + simBounds.north) * 0.5) * Math.PI) / 180.0;
    const widthM = Math.max(200, (simBounds.east - simBounds.west) * 111320.0 * Math.cos(midLatRad));
    const heightM = Math.max(200, (simBounds.north - simBounds.south) * 110740.0);
    const maxCells = 22500;
    const dxEst = Math.max(12.0, Math.sqrt((widthM * heightM) / maxCells));
    targetNx = Math.max(18, Math.min(210, Math.round(widthM / dxEst)));
    targetNy = Math.max(18, Math.min(210, Math.round(heightM / dxEst)));
    while (targetNx * targetNy > maxCells) {
      targetNx = Math.max(16, Math.floor(targetNx * 0.95));
      targetNy = Math.max(16, Math.floor(targetNy * 0.95));
    }
    allowLod2 = dxEst <= 20.0;
  } else if (mode === "pro1d2d") {
    simBounds = proBounds;
    const lod2Keys = lidar.getVisibleLod2Keys(simBounds);
    if (lod2Keys.length > 0) {
      targetNx = proExtendedToSea ? 80 : 72;
      targetNy = proExtendedToSea ? 80 : 72;
      allowLod2 = true;
    } else {
      targetNx = 60;
      targetNy = 60;
      allowLod2 = false;
    }
  } else {
    simBounds = traced.localBox;
    const lod2Keys = lidar.getVisibleLod2Keys(simBounds);
    if (lod2Keys.length > 0) {
      targetNx = 110;
      targetNy = 110;
      allowLod2 = true;
    } else {
      targetNx = 60;
      targetNy = 60;
      allowLod2 = false;
    }
  }

  const grid = await extractDemGrid(lidar, simBounds, targetNx, targetNy, allowLod2);
  const transfers = [grid.z.buffer, grid.isOcean.buffer];
  if (useBuildings && map) {
    grid.buildingMask = extractBuildingMaskFromMap(map, simBounds, targetNx, targetNy);
    transfers.push(grid.buildingMask.buffer);
  }
  onProgress?.(20, "solve");

  const simPayload = {
    type: "simulate",
    lat,
    lng,
    mode,
    rainMmHr,
    drainMmHr,
    tideMpd,
    grid
  };
  if (csdiPipes) simPayload.csdiPipes = csdiPipes;
  if (Array.isArray(defences) && defences.length > 0) simPayload.defences = defences;

  const simRes = await callWorker(
    simPayload,
    transfers,
    (pct) => onProgress?.(20 + Math.round(pct * 0.8), "solve")
  );

  return {
    lat,
    lng,
    mode,
    rainMmHr,
    drainMmHr,
    tideMpd,
    demSource: grid.demSource,
    traced,
    sim: simRes
  };
}

// Reusable canvas for fast frame-to-PNG dataURL rendering
let renderCanvas = null;

/**
 * Render a quantized depth frame (Uint8Array in cm) to a crisp transparent PNG data URL.
 */
export function renderDepthFrameToDataUrl(frameU8, nx, ny) {
  if (!renderCanvas) renderCanvas = document.createElement("canvas");
  if (renderCanvas.width !== nx || renderCanvas.height !== ny) {
    renderCanvas.width = nx;
    renderCanvas.height = ny;
  }
  const ctx = renderCanvas.getContext("2d");
  const imgData = ctx.createImageData(nx, ny);
  const d = imgData.data;

  for (let i = 0; i < frameU8.length; i++) {
    const cm = frameU8[i];
    if (cm < 15) continue; // hide shallow film (< 150 mm / 15 cm)
    const j = i * 4;
    const m = cm / 100.0;
    let r, g, b, a;
    if (m < 0.3) {
      const t = (m - 0.15) / 0.15;
      r = Math.round(56 + t * 20);
      g = Math.round(189 + t * 30);
      b = 248;
      a = Math.round(150 + t * 40);
    } else if (m < 0.8) {
      const t = (m - 0.3) / 0.5;
      r = Math.round(14 + t * 85);
      g = Math.round(165 - t * 63);
      b = Math.round(233 + t * 8);
      a = Math.round(195 + t * 30);
    } else if (m < 1.5) {
      const t = (m - 0.8) / 0.7;
      r = Math.round(99 + t * 145);
      g = Math.round(102 - t * 39);
      b = Math.round(241 - t * 147);
      a = 232;
    } else {
      r = 217;
      g = 70;
      b = 239;
      a = 242;
    }
    d[j] = r;
    d[j + 1] = g;
    d[j + 2] = b;
    d[j + 3] = a;
  }
  ctx.putImageData(imgData, 0, 0);
  return renderCanvas.toDataURL("image/png");
}

/**
 * Render a discrete DEFRA HR flood risk band grid (0=dry, 1=Low, 2=Med, 3=High, 4=Extreme) to PNG data URL.
 */
export function renderRiskFrameToDataUrl(riskU8, nx, ny) {
  if (!renderCanvas) renderCanvas = document.createElement("canvas");
  if (renderCanvas.width !== nx || renderCanvas.height !== ny) {
    renderCanvas.width = nx;
    renderCanvas.height = ny;
  }
  const ctx = renderCanvas.getContext("2d");
  const imgData = ctx.createImageData(nx, ny);
  const d = imgData.data;

  for (let i = 0; i < riskU8.length; i++) {
    const cls = riskU8[i];
    if (cls === 0) continue;
    const j = i * 4;
    if (cls === 1) {
      d[j] = 34; d[j + 1] = 197; d[j + 2] = 94; d[j + 3] = 180;
    } else if (cls === 2) {
      d[j] = 250; d[j + 1] = 204; d[j + 2] = 21; d[j + 3] = 200;
    } else if (cls === 3) {
      d[j] = 249; d[j + 1] = 115; d[j + 2] = 22; d[j + 3] = 218;
    } else {
      d[j] = 220; d[j + 1] = 38; d[j + 2] = 38; d[j + 3] = 232;
    }
  }
  ctx.putImageData(imgData, 0, 0);
  return renderCanvas.toDataURL("image/png");
}

/**
 * Generate a compact inline SVG hydrograph (Rainfall bars + Point flood depth curve).
 */
export function buildHydrographSvg(result, activeFrameIdx, lang) {
  const { timesMin, rainSeries, pointDepthSeries, domainMaxDepthSeries } = result.sim;
  if (!timesMin || timesMin.length === 0) return "";

  const W = 290;
  const H = 104;
  const padL = 28;
  const padR = 28;
  const padT = 10;
  const padB = 18;
  const pw = W - padL - padR;
  const ph = H - padT - padB;

  const maxRain = Math.max(50, ...rainSeries) * 1.1;
  const maxDepth = Math.max(0.25, ...pointDepthSeries, ...domainMaxDepthSeries) * 1.15;
  const n = timesMin.length;
  const xAt = (idx) => padL + (n > 1 ? (idx / (n - 1)) * pw : pw * 0.5);
  const yRain = (v) => padT + ph - (v / maxRain) * ph;
  const yDepth = (v) => padT + ph - (v / maxDepth) * ph;

  const barW = Math.max(4, (pw / n) * 0.55);
  const bars = rainSeries
    .map((rv, i) => {
      if (rv <= 0.5) return "";
      const x = xAt(i) - barW * 0.5;
      const y = yRain(rv);
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${(padT + ph - y).toFixed(1)}" fill="rgba(56,189,248,0.28)" rx="1" />`;
    })
    .join("");

  const domPts = domainMaxDepthSeries.map((d, i) => `${xAt(i).toFixed(1)},${yDepth(d).toFixed(1)}`).join(" ");
  const ptPts = pointDepthSeries.map((d, i) => `${xAt(i).toFixed(1)},${yDepth(d).toFixed(1)}`).join(" ");

  const cursorX =
    activeFrameIdx >= 0 && activeFrameIdx < n
      ? `<line x1="${xAt(activeFrameIdx).toFixed(1)}" y1="${padT}" x2="${xAt(activeFrameIdx).toFixed(1)}" y2="${padT + ph}" stroke="#fbbf24" stroke-width="1.4" stroke-dasharray="3 2" />`
      : "";

  const lblDepth = lang === "tc" ? "水深m" : "Depth m";
  const lblRain = lang === "tc" ? "mm/h" : "mm/h";

  return `
    <svg class="mini-icm-svg" viewBox="0 0 ${W} ${H}" width="100%" aria-label="Hydrograph">
      <line x1="${padL}" y1="${padT + ph}" x2="${padL + pw}" y2="${padT + ph}" stroke="rgba(148,163,184,0.35)" stroke-width="1" />
      <line x1="${padL}" y1="${padT}" x2="${padL + pw}" y2="${padT}" stroke="rgba(148,163,184,0.16)" stroke-width="1" stroke-dasharray="2 2" />
      ${bars}
      <polyline points="${domPts}" fill="none" stroke="rgba(249,115,22,0.72)" stroke-width="1.4" stroke-dasharray="3 2" />
      <polyline points="${ptPts}" fill="none" stroke="#22d3ee" stroke-width="2.1" />
      ${cursorX}
      <text x="${padL - 3}" y="${padT + 7}" text-anchor="end" font-size="8.5" fill="currentColor" opacity="0.72">${maxDepth.toFixed(2)}</text>
      <text x="${padL - 3}" y="${padT + ph}" text-anchor="end" font-size="8.5" fill="currentColor" opacity="0.72">0</text>
      <text x="${padL}" y="${padT + 7}" text-anchor="start" font-size="8" fill="#22d3ee">${lblDepth}</text>
      <text x="${padL + pw + 3}" y="${padT + 7}" text-anchor="start" font-size="8.5" fill="#38bdf8" opacity="0.85">${Math.round(maxRain)}</text>
      <text x="${padL + pw}" y="${padT + 7}" text-anchor="end" font-size="8" fill="#38bdf8" opacity="0.85">${lblRain}</text>
      <text x="${padL}" y="${H - 4}" text-anchor="start" font-size="8.5" fill="currentColor" opacity="0.65">0m</text>
      <text x="${padL + pw * 0.5}" y="${H - 4}" text-anchor="middle" font-size="8.5" fill="currentColor" opacity="0.65">45m</text>
      <text x="${padL + pw}" y="${H - 4}" text-anchor="end" font-size="8.5" fill="currentColor" opacity="0.65">90m</text>
    </svg>`;
}

/**
 * Layman-friendly flood depth visual scale (inspired by Japanese hazard maps):
 * compares flood depth color bands (0.15 / 0.6 / 1.5 / 2.5 m) against a 2-storey HK house,
 * adult (1.70 m), child (1.05 m), and sedan/taxi (1.48 m).
 */
export function buildDepthScaleSvg({ pointDepthM = null, maxDepthM = null, lang = "tc" } = {}) {
  const isTc = lang !== "en";
  const hasPt = typeof pointDepthM === "number" && Number.isFinite(pointDepthM) && pointDepthM >= 0.15;
  const hasMax = typeof maxDepthM === "number" && Number.isFinite(maxDepthM) && maxDepthM >= 0.15;
  const refMax = Math.max(hasPt ? pointDepthM : 0, hasMax ? maxDepthM : 0);
  const maxScaleM = Math.max(3.6, Math.min(6.5, Math.ceil(refMax + 0.65)));

  const W = 310;
  const H = 166;
  const xL = 8;
  const xR = 216;
  const plotW = xR - xL;
  const y0 = 144;
  const yTop = 14;
  const plotH = y0 - yTop;
  const pxPerM = plotH / maxScaleM;
  const yAt = (m) => y0 - Math.min(maxScaleM, Math.max(0, m)) * pxPerM;

  // Background depth bands matching map palette
  const bands = [
    { a: 0, b: 0.15, fill: "rgba(148,163,184,0.12)" },
    { a: 0.15, b: 0.6, fill: "rgba(34,211,238,0.20)" },
    { a: 0.6, b: 1.5, fill: "rgba(14,165,233,0.24)" },
    { a: 1.5, b: 2.5, fill: "rgba(99,102,241,0.26)" },
    { a: 2.5, b: maxScaleM, fill: "rgba(244,63,94,0.26)" }
  ];
  const bandRects = bands
    .filter((bn) => bn.a < maxScaleM)
    .map((bn) => {
      const ya = yAt(bn.a);
      const yb = yAt(Math.min(bn.b, maxScaleM));
      return `<rect x="${xL}" y="${yb.toFixed(1)}" width="${plotW}" height="${Math.max(0, ya - yb).toFixed(1)}" fill="${bn.fill}" />`;
    })
    .join("");

  // House silhouette (2-storey HK village house: G/F 0..2.9m, 1/F slab 2.9m, roof eave 5.6m)
  const hX = 16;
  const hW = 58;
  const yFloor1 = yAt(2.9);
  const hTop = yAt(Math.min(5.6, maxScaleM));
  const doorH = 2.05 * pxPerM;
  const doorW = 14;
  const win1Y = yAt(1.95);
  const win1H = 0.95 * pxPerM;
  const win2Bottom = 3.55;
  const win2Top = 4.55;
  const hasWin2 = maxScaleM >= 4.0 && yAt(win2Bottom) - Math.max(hTop + 3, yAt(win2Top)) >= 6;
  const win2Html = hasWin2
    ? `<rect x="${hX + 10}" y="${Math.max(hTop + 4, yAt(win2Top)).toFixed(1)}" width="15" height="${(yAt(win2Bottom) - Math.max(hTop + 4, yAt(win2Top))).toFixed(1)}" rx="1" class="ds-win" />
       <rect x="${hX + 33}" y="${Math.max(hTop + 4, yAt(win2Top)).toFixed(1)}" width="15" height="${(yAt(win2Bottom) - Math.max(hTop + 4, yAt(win2Top))).toFixed(1)}" rx="1" class="ds-win" />`
    : "";
  const roofHtml = maxScaleM >= 5.2
    ? `<polygon points="${hX - 4},${(hTop + 3).toFixed(1)} ${hX + hW + 4},${(hTop + 3).toFixed(1)} ${hX + hW - 6},${Math.max(yTop - 3, hTop - 7).toFixed(1)} ${hX + 6},${Math.max(yTop - 3, hTop - 7).toFixed(1)}" class="ds-sil" />`
    : `<rect x="${hX - 3}" y="${hTop.toFixed(1)}" width="${hW + 6}" height="3" rx="1" class="ds-sil" />`;

  const houseHtml = `
    <g>
      <rect x="${hX}" y="${hTop.toFixed(1)}" width="${hW}" height="${(y0 - hTop).toFixed(1)}" class="ds-sil" opacity="0.9" />
      ${roofHtml}
      <line x1="${hX - 1}" y1="${yFloor1.toFixed(1)}" x2="${hX + hW + 1}" y2="${yFloor1.toFixed(1)}" class="ds-win" stroke-width="1.4" opacity="0.85" />
      <rect x="${hX + 10}" y="${(y0 - doorH).toFixed(1)}" width="${doorW}" height="${doorH.toFixed(1)}" rx="1" class="ds-win" />
      <rect x="${hX + 32}" y="${win1Y.toFixed(1)}" width="16" height="${Math.max(5, win1H).toFixed(1)}" rx="1" class="ds-win" />
      ${win2Html}
      <text x="${hX + hW * 0.5}" y="${(y0 - 4).toFixed(1)}" text-anchor="middle" font-size="6.8" font-weight="700" class="ds-lbl-in" opacity="0.85">G/F</text>
      ${yFloor1 - hTop >= 14 ? `<text x="${hX + hW * 0.5}" y="${(yFloor1 - 4).toFixed(1)}" text-anchor="middle" font-size="6.8" font-weight="700" class="ds-lbl-in" opacity="0.85">1/F</text>` : ""}
    </g>`;

  // Adult (1.70 m) & Child (1.05 m) silhouettes
  const drawPerson = (cx, heightM) => {
    const hPx = heightM * pxPerM;
    const headR = Math.max(2.1, hPx * 0.095);
    const headCy = y0 - hPx + headR;
    const neckY = headCy + headR + 0.6;
    const hipY = y0 - hPx * 0.44;
    const sw = Math.max(3.6, hPx * 0.14);
    return `
      <g class="ds-sil">
        <circle cx="${cx}" cy="${headCy.toFixed(1)}" r="${headR.toFixed(1)}" />
        <rect x="${(cx - sw * 0.5).toFixed(1)}" y="${neckY.toFixed(1)}" width="${sw.toFixed(1)}" height="${Math.max(3, hipY - neckY).toFixed(1)}" rx="${(sw * 0.35).toFixed(1)}" />
        <rect x="${(cx - sw * 0.44).toFixed(1)}" y="${(hipY - 1).toFixed(1)}" width="${(sw * 0.36).toFixed(1)}" height="${Math.max(3, y0 - hipY + 1).toFixed(1)}" rx="1" />
        <rect x="${(cx + sw * 0.08).toFixed(1)}" y="${(hipY - 1).toFixed(1)}" width="${(sw * 0.36).toFixed(1)}" height="${Math.max(3, y0 - hipY + 1).toFixed(1)}" rx="1" />
      </g>`;
  };
  const peopleHtml = drawPerson(94, 1.7) + drawPerson(113, 1.05);

  // Sedan / HK Taxi silhouette (1.48 m tall, ~4.4 m scaled width -> 72 px)
  const carX = 132;
  const carW = 72;
  const wheelR = Math.max(3.2, 0.32 * pxPerM);
  const bodyBot = y0 - wheelR * 0.72;
  const hoodY = y0 - 0.84 * pxPerM;
  const roofY = y0 - 1.48 * pxPerM;
  const carHtml = `
    <g>
      <path d="M${carX + 3},${bodyBot.toFixed(1)} L${carX + 3},${(hoodY + 3).toFixed(1)} Q${carX + 4},${hoodY.toFixed(1)} ${carX + 10},${hoodY.toFixed(1)} L${carX + 20},${hoodY.toFixed(1)} L${carX + 29},${roofY.toFixed(1)} L${carX + 53},${roofY.toFixed(1)} L${carX + 61},${hoodY.toFixed(1)} L${carX + carW - 6},${hoodY.toFixed(1)} Q${carX + carW - 2},${hoodY.toFixed(1)} ${carX + carW - 2},${(hoodY + 4).toFixed(1)} L${carX + carW - 2},${bodyBot.toFixed(1)} Z" class="ds-sil" opacity="0.92" />
      <polygon points="${carX + 24},${(hoodY - 1).toFixed(1)} ${carX + 31},${(roofY + 2).toFixed(1)} ${carX + 41},${(roofY + 2).toFixed(1)} ${carX + 41},${(hoodY - 1).toFixed(1)}" class="ds-win" />
      <polygon points="${carX + 43},${(hoodY - 1).toFixed(1)} ${carX + 43},${(roofY + 2).toFixed(1)} ${carX + 51.5},${(roofY + 2).toFixed(1)} ${carX + 58},${(hoodY - 1).toFixed(1)}" class="ds-win" />
      <circle cx="${carX + 17}" cy="${(y0 - wheelR).toFixed(1)}" r="${wheelR.toFixed(1)}" class="ds-wheel" />
      <circle cx="${carX + carW - 17}" cy="${(y0 - wheelR).toFixed(1)}" r="${wheelR.toFixed(1)}" class="ds-wheel" />
    </g>`;

  // Reference threshold lines + non-overlapping right-side pill labels
  const refs = [
    { m: 2.5, color: "#f43f5e", txt: isTc ? "2.5m 滅頂/1樓" : "2.5m Over head" },
    { m: 1.5, color: "#818cf8", txt: isTc ? "1.5m 齊胸/車頂" : "1.5m Chest/Car" },
    { m: 0.6, color: "#38bdf8", txt: isTc ? "0.6m 膝蓋/車輪" : "0.6m Knee/Tyre" },
    { m: 0.15, color: "#22d3ee", txt: isTc ? "0.15m 路肩門檻" : "0.15m Kerb min" }
  ];
  // Top-down collision avoidance with >= 13.5px spacing
  const positioned = refs.map((r) => ({ ...r, yLine: yAt(r.m), yLbl: yAt(r.m) }));
  for (let i = 1; i < positioned.length; i++) {
    if (positioned[i].yLbl - positioned[i - 1].yLbl < 13.5) {
      positioned[i].yLbl = positioned[i - 1].yLbl + 13.5;
    }
  }
  // Push back upward if bottom label exceeds y0 + 2
  if (positioned[positioned.length - 1].yLbl > y0 + 2) {
    positioned[positioned.length - 1].yLbl = y0 + 2;
    for (let i = positioned.length - 2; i >= 0; i--) {
      if (positioned[i + 1].yLbl - positioned[i].yLbl < 13.5) {
        positioned[i].yLbl = positioned[i + 1].yLbl - 13.5;
      }
    }
  }
  const refHtml = positioned
    .map((r) => {
      const yL = r.yLine.toFixed(1);
      const yT = r.yLbl.toFixed(1);
      const elbow = Math.abs(r.yLbl - r.yLine) > 1.2
        ? `<polyline points="${xR},${yL} ${xR + 3},${yT} ${xR + 6},${yT}" fill="none" stroke="${r.color}" stroke-width="0.9" opacity="0.7" />`
        : `<line x1="${xR}" y1="${yL}" x2="${xR + 6}" y2="${yL}" stroke="${r.color}" stroke-width="1" opacity="0.8" />`;
      return `
        <line x1="${xL}" y1="${yL}" x2="${xR}" y2="${yL}" stroke="${r.color}" stroke-width="0.95" stroke-dasharray="3 2" opacity="0.82" />
        ${elbow}
        <text x="${xR + 8}" y="${(r.yLbl + 2.8).toFixed(1)}" font-size="7.9" font-weight="700" fill="${r.color}">${r.txt}</text>`;
    })
    .join("");

  // Optional live water level overlays
  let liveHtml = "";
  if (hasPt) {
    const yp = yAt(pointDepthM);
    const ptLbl = isTc ? `此處 ${pointDepthM.toFixed(2)}m` : `Here ${pointDepthM.toFixed(2)}m`;
    const badgeW = 68;
    const badgeX = xR - badgeW - 4;
    const badgeY = Math.max(yTop + 1, Math.min(y0 - 15, yp - 14));
    liveHtml += `
      <rect x="${xL}" y="${yp.toFixed(1)}" width="${plotW}" height="${Math.max(0, y0 - yp).toFixed(1)}" fill="rgba(14,165,233,0.34)" />
      <line x1="${xL}" y1="${yp.toFixed(1)}" x2="${xR}" y2="${yp.toFixed(1)}" stroke="#38bdf8" stroke-width="2" />
      <rect x="${badgeX}" y="${badgeY.toFixed(1)}" width="${badgeW}" height="12.5" rx="3" fill="#0284c7" stroke="#bae6fd" stroke-width="0.8" />
      <text x="${badgeX + badgeW * 0.5}" y="${(badgeY + 9).toFixed(1)}" text-anchor="middle" font-size="7.6" font-weight="800" fill="#ffffff">${ptLbl}</text>`;
  }
  if (hasMax && maxDepthM > (hasPt ? pointDepthM : 0) + 0.18) {
    const ym = yAt(maxDepthM);
    const overflowArrow = maxDepthM > maxScaleM ? "▲" : "";
    const mxLbl = isTc ? `${overflowArrow}最高 ${maxDepthM.toFixed(2)}m` : `${overflowArrow}Max ${maxDepthM.toFixed(2)}m`;
    const badgeW = 66;
    const badgeX = xL + 4;
    const badgeY = Math.max(1, ym - 13);
    liveHtml += `
      <line x1="${xL}" y1="${ym.toFixed(1)}" x2="${xR}" y2="${ym.toFixed(1)}" stroke="#fb923c" stroke-width="1.5" stroke-dasharray="4 2" />
      <rect x="${badgeX}" y="${badgeY.toFixed(1)}" width="${badgeW}" height="12" rx="3" fill="#ea580c" stroke="#fed7aa" stroke-width="0.7" />
      <text x="${badgeX + badgeW * 0.5}" y="${(badgeY + 8.6).toFixed(1)}" text-anchor="middle" font-size="7.4" font-weight="800" fill="#ffffff">${mxLbl}</text>`;
  }

  const groundTxt = isTc ? "0m 地面" : "0m Ground";
  const hiddenTxt = isTc ? "< 15cm (0.15m) 不顯示" : "< 15cm (0.15m) hidden";

  return `
    <svg class="depth-scale-svg" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${isTc ? "水深高度對照圖" : "Flood depth scale graphic"}">
      ${bandRects}
      ${houseHtml}
      ${peopleHtml}
      ${carHtml}
      ${liveHtml}
      ${refHtml}
      <line x1="${xL}" y1="${y0}" x2="${xR}" y2="${y0}" stroke="currentColor" stroke-width="1.5" opacity="0.65" />
      <text x="${xL}" y="${H - 6}" text-anchor="start" font-size="7.8" font-weight="600" fill="currentColor" opacity="0.72">${groundTxt}</text>
      <text x="${xR}" y="${H - 6}" text-anchor="end" font-size="7.4" fill="currentColor" opacity="0.62">${hiddenTxt}</text>
    </svg>`;
}

/**
 * Build UTF-8 BOM CSV export of Pro 1D-2D simulated conduits and surcharged manholes (opens cleanly in Excel).
 */
export function buildPro1d2dCsv(result, lang = "tc") {
  const sim = result?.sim;
  if (!sim?.pipe1dSummary || sim.pipe1dSummary.empty) return "";
  const isTc = lang !== "en";
  const esc = (v) => {
    const s = String(v ?? "");
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [];
  lines.push(
    isTc
      ? "# MiniICM Pro 1D-2D 模擬匯出（篩查級 CSDI 實測渠網；非設計用 DIA）"
      : "# MiniICM Pro 1D-2D Simulation Export (Screening-grade CSDI pipes; not a statutory DIA)"
  );
  lines.push(`# CenterLat,${result.lat.toFixed(6)},CenterLng,${result.lng.toFixed(6)},Rain_mm_hr,${result.rainMmHr},Tide_mPD,${Number(result.tideMpd).toFixed(2)},MassError_pct,${sim.massBalance.errorPct.toFixed(3)}`);
  lines.push("");
  lines.push(
    isTc
      ? "類型,ID,寬度_mm,高度_mm,排數,峰值流量_m3s,峰值流速_ms,最高充滿度_pct,頂水滿管,經度,緯度,地面高程_mPD,渠底高程_mPD,最高水頭_mPD,1D轉2D溢流_m3,2D轉1D回流_m3,渠底來源"
      : "FeatureType,ID,Width_mm,Height_mm,Cells,PeakQ_m3s,PeakV_ms,PeakFill_pct,Surcharged,Lng,Lat,Ground_mPD,Invert_mPD,PeakHead_mPD,Overflow1D2D_m3,Return2D1D_m3,InvertSource"
  );
  const ilLabels = isTc ? ["覆土估算", "拓撲內插", "CSDI實測"] : ["Estimated", "Interpolated", "CSDI_Measured"];
  const kindLbls = isTc ? ["雨水渠", "多排管", "箱形暗渠"] : ["Pipe", "MultiPipe", "BoxCulvert"];
  for (const f of sim.pipes1dGeoJSON?.features || []) {
    const p = f.properties || {};
    lines.push([
      kindLbls[Number(p.kind) || 0] || "Pipe",
      p.fid || "",
      p.w || 0,
      p.h || 0,
      p.c || 1,
      p.peakQ ?? "",
      p.peakV ?? "",
      Math.round((Number(p.surRatio) || 0) * 100),
      p.surcharged ? "YES" : "NO",
      "", "", "", "", "", "", "", ""
    ].map(esc).join(","));
  }
  for (const f of sim.surchargedGeoJSON?.features || []) {
    const p = f.properties || {};
    const [lng, lat] = f.geometry?.coordinates || ["", ""];
    lines.push([
      isTc ? "溢流沙井" : "SurchargedMH",
      p.id || "",
      "", "", "", "", "", "", "YES",
      Number(lng).toFixed(6),
      Number(lat).toFixed(6),
      p.gl ?? "",
      p.inv ?? "",
      p.peakHead ?? "",
      p.vol12 ?? 0,
      p.vol21 ?? 0,
      ilLabels[Math.min(2, Math.max(0, Number(p.ilSrc) || 0))]
    ].map(esc).join(","));
  }
  return "\uFEFF" + lines.join("\r\n");
}

/**
 * Build merged GeoJSON FeatureCollection (simulated 1D conduits + surcharged manholes) for QGIS / ArcGIS Pro.
 */
export function buildPro1d2dGeoJson(result) {
  const sim = result?.sim;
  if (!sim?.pipe1dSummary || sim.pipe1dSummary.empty) return null;
  const features = [];
  for (const f of sim.pipes1dGeoJSON?.features || []) {
    features.push({ ...f, properties: { featureType: "conduit_1d", ...(f.properties || {}) } });
  }
  for (const f of sim.surchargedGeoJSON?.features || []) {
    features.push({ ...f, properties: { featureType: "surcharged_manhole", ...(f.properties || {}) } });
  }
  return {
    type: "FeatureCollection",
    metadata: {
      source: "hk-flood-3d MiniICM Pro 1D-2D (preliminary screening)",
      lat: result.lat,
      lng: result.lng,
      rainMmHr: result.rainMmHr,
      tideMpd: result.tideMpd,
      massErrorPct: sim.massBalance.errorPct,
      summary: sim.pipe1dSummary
    },
    features
  };
}
