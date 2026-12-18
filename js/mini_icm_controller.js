/**
 * MiniICM Controller — Bridges HK-Flood-3D UI / MapLibre with the MiniICM 2D Web Worker.
 */

let worker = null;
let d8Sent = false;
let nextReqId = 1;
const pending = new Map();

function ensureWorker() {
  if (!worker) {
    worker = new Worker(new URL("./mini_icm_worker.js?v=23", import.meta.url));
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
 * Execute full Trace -> Bounded DEM Extract -> 2D Shallow-Water Simulation pipeline.
 */
export async function runMiniIcmSimulation({
  lidar,
  lat,
  lng,
  mode,
  rainMmHr,
  drainMmHr,
  tideMpd,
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

  onProgress?.(12, "dem");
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
  onProgress?.(18, "solve");

  const simRes = await callWorker(
    {
      type: "simulate",
      lat,
      lng,
      mode,
      rainMmHr,
      drainMmHr,
      tideMpd,
      grid
    },
    [grid.z.buffer, grid.isOcean.buffer],
    (pct) => onProgress?.(18 + Math.round(pct * 0.82), "solve")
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
    if (cm < 3) continue; // dry (< 3 cm)
    const j = i * 4;
    const m = cm / 100.0;
    let r, g, b, a;
    if (m < 0.3) {
      const t = (m - 0.03) / 0.27;
      r = Math.round(56 + t * 20);
      g = Math.round(189 + t * 30);
      b = 248;
      a = Math.round(135 + t * 55);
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
