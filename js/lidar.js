/**
 * 3-Tier Zoom-Adaptive (Multi-LOD) Hong Kong LiDAR Flood Engine
 *
 * Smooth 60fps architecture:
 *   - LOD 0 (z < 12.2):   ~100m Territory Overview (600x433, ~200 KB) — loaded on startup
 *   - LOD 1 (12.2..13.8): ~35m  District Detail    (1800x1300)        — lazy-loaded on zoom-in
 *   - LOD 2 (z >= 13.8):  ~10m  Street-Level Tiles (256x256 on 24x18 grid) — fetched strictly
 *                         for the current camera viewport (zero 404s via availableTiles manifest)
 *
 * Rendering:
 *   - Writes directly to a bounded offscreen <canvas> via Uint32Array (zero PNG toDataURL encoding!)
 *   - Covers ONLY the visible map viewport when zoomed in, keeping per-frame work < 2ms (~300k px max)
 *   - Seamless fallback from LOD 2 -> LOD 1 -> LOD 0 while new tiles stream in
 */

// Pre-packed little-endian ABGR 32-bit colors for blazing-fast Uint32Array writes
const isLittleEndian =
  new Uint8Array(new Uint32Array([0x11223344]).buffer)[0] === 0x44;

function packRGBA(r, g, b, a) {
  return isLittleEndian
    ? ((a << 24) | (b << 16) | (g << 8) | r) >>> 0
    : ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
}

const COL_SHALLOW = packRGBA(34, 211, 238, 192);   // 0.15 - 0.6m cyan-aqua
const COL_MOD     = packRGBA(14, 165, 233, 216);   // 0.6 - 1.5m storm blue
const COL_DEEP    = packRGBA(99, 102, 241, 230);   // 1.5 - 2.5m indigo-violet
const COL_SEVERE  = packRGBA(244, 63, 94, 238);    // > 2.5m crimson-rose
const COL_INLAND  = packRGBA(245, 158, 11, 88);    // inland low-lying <= 5.5 mPD

// Warm pluvial (physical 35m 2D shallow-water depth) colors — clearly distinct from coastal cyan/blue surge!
const COL_PLUV_MOD    = packRGBA(251, 191, 36, 168); // 0.15 - 0.30m amber
const COL_PLUV_HIGH   = packRGBA(249, 115, 22, 200); // 0.30 - 0.60m vivid orange
const COL_PLUV_DEEP   = packRGBA(239, 68, 68, 216);  // 0.60 - 1.20m red-orange
const COL_PLUV_SEVERE = packRGBA(217, 70, 239, 228); // >= 1.20m magenta

const RAIN_ZONE_ID_TO_KEY = ["hko", "tms", "wlantau", "ndist"];

export function rainMmToPluvialThreshold(rainMmHr) {
  // Retained as a legacy helper stub for compatibility; physical 2D layer uses real depth (m).
  if (!rainMmHr || rainMmHr < 50) return 256;
  return 15;
}

export const TIDE_GAUGE_KEYS = ["npqb", "tpk", "tbt", "taio"];

const ZONE_ID_TO_KEY = ["npqb", "npqb", "tpk", "tbt", "taio"];

/**
 * Fallback heuristic before tide_gauge_zones.png finishes loading.
 * Once loaded, HKLidarEngine uses the exact official watershed raster (data/tide_gauge_zones.png).
 */
export function getTideGaugeForLatLng(lat, lng) {
  if (lat > 22.338 && lng > 114.165) return "tpk";
  if (lat > 22.415 && lng <= 114.165) return "tbt";
  if (lng < 114.020 && lat <= 22.415) return "taio";
  return "npqb";
}

function normalizeWaterLevels(waterLevelSpec) {
  if (waterLevelSpec && typeof waterLevelSpec === "object") {
    return {
      npqb: Number(waterLevelSpec.npqb) || 0,
      tpk: Number(waterLevelSpec.tpk) || 0,
      tbt: Number(waterLevelSpec.tbt) || 0,
      taio: Number(waterLevelSpec.taio) || 0
    };
  }
  const v = Number(waterLevelSpec) || 0;
  return { npqb: v, tpk: v, tbt: v, taio: v };
}

export class TilePackArchive {
  constructor(packUrl, idxUrl) {
    this.packUrl = packUrl;
    this.idxUrl = idxUrl;
    this.index = null;
    this._indexPromise = null;
    this.fullBuf = null;
    this._fullBufPromise = null;
  }

  async loadIndex() {
    if (this.index) return this.index;
    if (!this._indexPromise) {
      this._indexPromise = fetch(this.idxUrl)
        .then((r) => {
          if (!r.ok) throw new Error(`Failed to load ${this.idxUrl}`);
          return r.json();
        })
        .then((json) => {
          this.index = json;
          return json;
        });
    }
    return this._indexPromise;
  }

  async getTileBuffer(key) {
    const idx = await this.loadIndex();
    const entry = idx?.[key];
    if (!entry) return null;
    const [offset, length] = entry;

    if (this.fullBuf) {
      return this.fullBuf.slice(offset, offset + length);
    }
    if (this._fullBufPromise) {
      const full = await this._fullBufPromise;
      return full.slice(offset, offset + length);
    }

    const res = await fetch(this.packUrl, {
      headers: { Range: `bytes=${offset}-${offset + length - 1}` }
    });
    if (res.status === 206) {
      return res.arrayBuffer();
    }
    if (!res.ok) {
      throw new Error(`Failed to fetch ${this.packUrl}: HTTP ${res.status}`);
    }

    // Server ignored Range and returned 200 OK (e.g. local python http.server): cache full buffer once!
    if (!this._fullBufPromise) {
      this._fullBufPromise = res.arrayBuffer().then((buf) => {
        this.fullBuf = buf;
        return buf;
      });
    }
    const full = await this._fullBufPromise;
    return full.slice(offset, offset + length);
  }
}

export class HKLidarEngine {
  constructor() {
    this.meta = null;
    this.bounds = [113.82, 22.15, 114.44, 22.57]; // [west, south, east, north]
    this.lod0 = null; // { width, height, data: Uint8ClampedArray }
    this.lod1 = null; // lazy-loaded { width, height, data }
    this.lod1Promise = null;

    // Official DSD 4-Tide-Gauge watershed zone raster (600x433, ~4 KB)
    this.zoneW = 0;
    this.zoneH = 0;
    this.zoneGrid = null; // Uint8Array: 1=npqb, 2=tpk, 3=tbt, 4=taio

    // Official DSD 4-Rainfall-Zone raster (1800x1300, ~11 KB: 0=hko, 1=tms, 2=wlantau, 3=ndist)
    this.rainZoneW = 0;
    this.rainZoneH = 0;
    this.rainZoneGrid = null;

    // Precomputed 35m HK physical 2D shallow-water pluvial depth scenarios (Bates 2010)
    this.pluvMeta = null;
    this.pluvMetaPromise = null;
    this.pluvCache = new Map(); // scenario id -> { width, height, data }
    this.pluvPending = new Map();
    this.pluvial = null; // legacy flag / alias once meta loaded
    this.pluvialPromise = null;
    // Official OSM waterway & steep hillside stream mask (0=land, 1=water/river/canal, 2=hillside stream)
    this.waterwayMask = null;
    this.waterwayMaskPromise = null;
    this.maskWaterways = true;

    this.lod2Avail = new Set();
    this.lod2Cache = new Map(); // key "gx_gy" -> { width, height, data }
    this.lod2Pending = new Set();
    this.lod2Pack = new TilePackArchive(
      "./data/lidar_lod2.pack",
      "./data/lidar_lod2.idx.json"
    );

    // Per-gauge flooded km2 LUT for 0.0..8.0 mPD in 0.1m steps (81 buckets each)
    this.areaLutByGauge = {
      npqb: new Float32Array(81),
      tpk: new Float32Array(81),
      tbt: new Float32Array(81),
      taio: new Float32Array(81)
    };
    this.ready = false;

    // Static 1x1 transparent PNG buffer (68B) for instant empty/ocean tile responses
    const b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    this._emptyTileBytes = bytes;
    this.emptyTileBuf = bytes.buffer;

    this._hasOffscreen = typeof OffscreenCanvas !== "undefined";
    this.activeLod = 0;

    // Viewport-first tile priority scheduler & in-memory LRU encoded tile cache (~1 MB cap)
    this.viewportCenter = { lng: 114.155, lat: 22.325 };
    this.viewportBounds = null;
    this.renderGen = 0;
    this.encodedTileCache = new Map();
    this._tileQueue = [];
    this._activeJobs = 0;
    this._maxConcurrent = 3;
  }

  setViewportFocus(lng, lat, bounds) {
    if (Number.isFinite(lng) && Number.isFinite(lat)) {
      this.viewportCenter = { lng, lat };
    }
    if (bounds) {
      this.viewportBounds = bounds;
    }
  }

  bumpRenderGen() {
    this.renderGen++;
    if (this._tileQueue.length === 0) return;
    const stale = [];
    const kept = [];
    for (const job of this._tileQueue) {
      if (job.gen !== this.renderGen) stale.push(job);
      else kept.push(job);
    }
    this._tileQueue = kept;
    for (const job of stale) {
      job.resolve(this.getEmptyTileBuffer());
    }
  }

  computeTilePriority(z, x, y) {
    const n = Math.pow(2, z);
    const tWest = (x / n) * 360.0 - 180.0;
    const tEast = ((x + 1) / n) * 360.0 - 180.0;
    const tNorth =
      (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180.0) / Math.PI;
    const tSouth =
      (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n))) * 180.0) /
      Math.PI;

    const cLng = (tWest + tEast) * 0.5;
    const cLat = (tNorth + tSouth) * 0.5;
    const dLng = cLng - this.viewportCenter.lng;
    const dLat = cLat - this.viewportCenter.lat;
    const distSq = dLng * dLng + dLat * dLat;

    const vb = this.viewportBounds;
    const inView =
      !vb ||
      !(tEast < vb.west || tWest > vb.east || tNorth < vb.south || tSouth > vb.north);
    // On-screen tiles always get priority [0..10), off-screen tiles get [100+...)
    return inView ? distSq : 100.0 + distSq;
  }

  scheduleTileRender(cacheKey, z, x, y, renderFn, signal) {
    if (signal?.aborted) {
      return Promise.resolve(this.getEmptyTileBuffer());
    }
    const cached = this.encodedTileCache.get(cacheKey);
    if (cached) {
      // Refresh LRU recency
      this.encodedTileCache.delete(cacheKey);
      this.encodedTileCache.set(cacheKey, cached);
      return Promise.resolve(cached.slice().buffer);
    }

    return new Promise((resolve) => {
      const job = {
        cacheKey,
        priority: this.computeTilePriority(z, x, y),
        gen: this.renderGen,
        renderFn,
        signal,
        resolve
      };
      this._tileQueue.push(job);
      this._drainTileQueue();
    });
  }

  _drainTileQueue() {
    while (this._activeJobs < this._maxConcurrent && this._tileQueue.length > 0) {
      // Pick queued tile closest to the screen center (lowest priority value)
      let bestIdx = 0;
      let bestPrio = this._tileQueue[0].priority;
      for (let i = 1; i < this._tileQueue.length; i++) {
        if (this._tileQueue[i].priority < bestPrio) {
          bestPrio = this._tileQueue[i].priority;
          bestIdx = i;
        }
      }
      const [job] = this._tileQueue.splice(bestIdx, 1);

      if (job.signal?.aborted || job.gen !== this.renderGen) {
        job.resolve(this.getEmptyTileBuffer());
        continue;
      }

      const cached = this.encodedTileCache.get(job.cacheKey);
      if (cached) {
        this.encodedTileCache.delete(job.cacheKey);
        this.encodedTileCache.set(job.cacheKey, cached);
        job.resolve(cached.slice().buffer);
        continue;
      }

      this._activeJobs++;
      Promise.resolve()
        .then(() => job.renderFn())
        .then((buf) => {
          if (buf && job.gen === this.renderGen) {
            this.encodedTileCache.set(job.cacheKey, new Uint8Array(buf.slice(0)));
            if (this.encodedTileCache.size > 160) {
              const oldest = this.encodedTileCache.keys().next().value;
              this.encodedTileCache.delete(oldest);
            }
          }
          job.resolve(buf || this.getEmptyTileBuffer());
        })
        .catch(() => {
          job.resolve(this.getEmptyTileBuffer());
        })
        .finally(() => {
          this._activeJobs--;
          this._drainTileQueue();
        });
    }
  }

  getEmptyTileBuffer() {
    // Return a fresh copy so worker ArrayBuffer transfers never detach our shared template
    return this._emptyTileBytes.slice().buffer;
  }

  async encodeRgbaTile(u32Buffer) {
    const imgData = new ImageData(new Uint8ClampedArray(u32Buffer.buffer), 256, 256);
    if (this._hasOffscreen) {
      const oc = new OffscreenCanvas(256, 256);
      const ctx = oc.getContext("2d");
      ctx.putImageData(imgData, 0, 0);
      try {
        const blob = await oc.convertToBlob({ type: "image/webp", quality: 0.9 });
        return blob.arrayBuffer();
      } catch (_) {
        const blob = await oc.convertToBlob({ type: "image/png" });
        return blob.arrayBuffer();
      }
    }
    const c = document.createElement("canvas");
    c.width = 256;
    c.height = 256;
    c.getContext("2d").putImageData(imgData, 0, 0);
    return new Promise((resolve) => {
      c.toBlob((blob) => {
        if (!blob) return resolve(this.getEmptyTileBuffer());
        blob.arrayBuffer().then(resolve);
      }, "image/png");
    });
  }

  async load() {
    const meta = await fetch("./data/lidar_lod_meta.json").then((r) => {
      if (!r.ok) throw new Error("Failed to load lidar_lod_meta.json");
      return r.json();
    });
    this.meta = meta;
    this.bounds = meta.bounds;
    this.lod2Avail = new Set(meta.lod2?.availableTiles || []);

    // Load lightweight LOD 0 (~200 KB) + Official 4-Tide-Gauge mask (~4 KB) + 4-Rainfall-Zone mask (~11 KB) in parallel!
    const [lod0, zoneImg, rainZoneImg] = await Promise.all([
      loadRasterPixels(meta.lod0.url),
      loadRasterPixels("./data/tide_gauge_zones.png").catch(() => null),
      loadRasterPixels("./data/rainfall_zones.png").catch(() => null)
    ]);
    this.lod0 = lod0;
    if (zoneImg) {
      this.zoneW = zoneImg.width;
      this.zoneH = zoneImg.height;
      const total = this.zoneW * this.zoneH;
      this.zoneGrid = new Uint8Array(total);
      for (let i = 0; i < total; i++) {
        const zid = zoneImg.data[i * 4];
        this.zoneGrid[i] = zid >= 1 && zid <= 4 ? zid : 1;
      }
    }
    if (rainZoneImg) {
      this.rainZoneW = rainZoneImg.width;
      this.rainZoneH = rainZoneImg.height;
      const total = this.rainZoneW * this.rainZoneH;
      this.rainZoneGrid = new Uint8Array(total);
      for (let i = 0; i < total; i++) {
        const rzid = rainZoneImg.data[i * 4];
        this.rainZoneGrid[i] = rzid <= 3 ? rzid : 0;
      }
    }
    this.buildAreaLut();
    this.ready = true;
    // Pre-warm physical 2D pluvial metadata in background right after startup!
    this.ensurePluvial();
  }

  getRainZoneKeyAtLatLng(lat, lng) {
    if (!this.rainZoneGrid) return "hko";
    const [west, south, east, north] = this.bounds;
    if (lng < west || lng > east || lat < south || lat > north) return "hko";
    const x = Math.min(this.rainZoneW - 1, Math.max(0, Math.round(((lng - west) / (east - west)) * (this.rainZoneW - 1))));
    const y = Math.min(this.rainZoneH - 1, Math.max(0, Math.round(((north - lat) / (north - south)) * (this.rainZoneH - 1))));
    return RAIN_ZONE_ID_TO_KEY[this.rainZoneGrid[y * this.rainZoneW + x]] || "hko";
  }

  async ensureWaterwayMask() {
    if (this.waterwayMask) return this.waterwayMask;
    if (!this.waterwayMaskPromise) {
      this.waterwayMaskPromise = fetch("./data/waterway_mask.png?v=39")
        .then((r) => (r.ok ? r.arrayBuffer() : null))
        .then((buf) => (buf ? loadRasterPixelsFromBuffer(buf) : null))
        .then((px) => {
          if (!px) return null;
          const n = px.width * px.height;
          const mask = new Uint8Array(n);
          for (let i = 0; i < n; i++) mask[i] = px.data[i * 4];
          this.waterwayMask = mask;
          return mask;
        })
        .catch((err) => {
          console.warn("Waterway mask load failed (showing unmasked pluvial):", err);
          return null;
        });
    }
    return this.waterwayMaskPromise;
  }

  async ensurePluvial() {
    this.ensureWaterwayMask();
    if (this.pluvMeta) return this.pluvMeta;
    if (!this.pluvMetaPromise) {
      this.pluvMetaPromise = fetch("./data/pluvial_2d_meta.json?v=39")
        .then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.json();
        })
        .then((meta) => {
          this.pluvMeta = meta;
          this.pluvial = meta;
          return meta;
        })
        .catch((err) => {
          console.warn("Pluvial 2D meta load failed:", err);
          this.pluvMetaPromise = null;
          return null;
        });
    }
    return this.pluvMetaPromise;
  }

  _getBracketScenarios(hkoRainMmHr, horizon = null) {
    const allScns = this.pluvMeta?.scenarios;
    if (!allScns || allScns.length === 0 || !hkoRainMmHr || hkoRainMmHr < 50) return null;
    if (horizon === "blackrain2023") {
      const br23 = allScns.find((s) => s.id === "blackrain2023");
      return br23 ? { s0: br23, s1: null, w: 1.0 } : null;
    }
    let scns = allScns.filter((s) => s.horizon !== "blackrain2023");
    if (horizon) {
      const matched = scns.filter((s) => s.horizon === horizon);
      if (matched.length > 0) scns = matched;
    }
    scns = scns.slice().sort((a, b) => a.hkoRefMmHr - b.hkoRefMmHr);
    if (hkoRainMmHr <= scns[0].hkoRefMmHr) {
      const w = Math.max(0, Math.min(1, (hkoRainMmHr - 45) / Math.max(1, scns[0].hkoRefMmHr - 45)));
      return { s0: scns[0], s1: null, w };
    }
    for (let i = 0; i < scns.length - 1; i++) {
      const a = scns[i], b = scns[i + 1];
      if (hkoRainMmHr <= b.hkoRefMmHr) {
        const w = (hkoRainMmHr - a.hkoRefMmHr) / Math.max(1e-6, b.hkoRefMmHr - a.hkoRefMmHr);
        return { s0: a, s1: b, w };
      }
    }
    const last = scns[scns.length - 1];
    const scale = Math.min(1.5, hkoRainMmHr / Math.max(1, last.hkoRefMmHr));
    return { s0: last, s1: null, w: scale };
  }

  async _ensurePluvRaster(scn) {
    if (!scn) return null;
    if (this.pluvCache.has(scn.id)) return this.pluvCache.get(scn.id);
    if (!this.pluvPending.has(scn.id)) {
      const p = loadRasterPixels(scn.url)
        .then((res) => {
          this.pluvCache.set(scn.id, res);
          this.pluvPending.delete(scn.id);
          return res;
        })
        .catch((err) => {
          console.warn(`Failed to load pluvial 2D ${scn.id}:`, err);
          this.pluvPending.delete(scn.id);
          return null;
        });
      this.pluvPending.set(scn.id, p);
    }
    return this.pluvPending.get(scn.id);
  }

  async ensurePluvialForRain(hkoRainMmHr, horizon = null) {
    const [meta] = await Promise.all([this.ensurePluvial(), this.ensureWaterwayMask()]);
    if (!meta) return null;
    const br = this._getBracketScenarios(hkoRainMmHr, horizon);
    if (!br) return null;
    const [r0, r1] = await Promise.all([
      this._ensurePluvRaster(br.s0),
      br.s1 ? this._ensurePluvRaster(br.s1) : Promise.resolve(null)
    ]);
    if (!r0) return null;
    return { r0, r1, w: br.w, hasTwo: Boolean(br.s1 && r1) };
  }

  _evalPluvDepth(pack, pixIdx, maskWaterways = this.maskWaterways) {
    if (maskWaterways && this.waterwayMask && this.waterwayMask[pixIdx] > 0) {
      return 0;
    }
    const invScale = 1.0 / (this.pluvMeta?.encoding?.scalePerMeter || 50);
    const p4 = pixIdx * 4;
    const d0 = pack.r0.data[p4] * invScale;
    let d;
    if (pack.hasTwo) {
      const d1 = pack.r1.data[p4] * invScale;
      d = d0 * (1.0 - pack.w) + d1 * pack.w;
    } else {
      d = d0 * pack.w;
    }
    return d >= 0.15 ? Math.min(5.1, d) : 0;
  }

  /**
   * Sample physical 35m 2D shallow-water pluvial flood depth (m) at (lat, lng),
   * plus detect Compound Flooding (high tide tailwater lock + extreme rainfall).
   */
  samplePluvial(lat, lng, rainMmHr, coastalSample = null, horizon = null) {
    const rainZoneKey = this.getRainZoneKeyAtLatLng(lat, lng);
    if (!this.pluvMeta || !rainMmHr || rainMmHr < 50) {
      return { depthM: 0, score: 0, threshold: 15, severity: 0, rainZoneKey, isCompound: false };
    }
    const br = this._getBracketScenarios(rainMmHr, horizon);
    const r0 = br ? this.pluvCache.get(br.s0.id) : null;
    const r1 = br?.s1 ? this.pluvCache.get(br.s1.id) : null;
    if (!r0 || (br.s1 && !r1)) {
      // Trigger lazy load in background
      this.ensurePluvialForRain(rainMmHr, horizon);
      return { depthM: 0, score: 0, threshold: 15, severity: 0, rainZoneKey, isCompound: false };
    }
    const [west, south, east, north] = this.bounds;
    if (lng < west || lng > east || lat < south || lat > north) {
      return { depthM: 0, score: 0, threshold: 15, severity: 0, rainZoneKey, isCompound: false };
    }

    const pack = { r0, r1, w: br.w, hasTwo: Boolean(br.s1 && r1) };
    const { width, height } = r0;
    const cx = Math.min(width - 1, Math.max(0, Math.round(((lng - west) / (east - west)) * (width - 1))));
    const cy = Math.min(height - 1, Math.max(0, Math.round(((north - lat) / (north - south)) * (height - 1))));

    // Check immediate 3x3 (~105m) neighborhood max so clicking a building edge reflects adjacent street ponding
    let maxD = 0;
    for (let dy = -1; dy <= 1; dy++) {
      const y = cy + dy;
      if (y < 0 || y >= height) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const x = cx + dx;
        if (x < 0 || x >= width) continue;
        const d = this._evalPluvDepth(pack, y * width + x, this.maskWaterways);
        if (d > maxD) maxD = d;
      }
    }

    const inWaterway = Boolean(this.waterwayMask && this.waterwayMask[cy * width + cx] > 0);
    let severity = 0;
    if (maxD >= 0.60) severity = 3;
    else if (maxD >= 0.30) severity = 2;
    else if (maxD >= 0.15) severity = 1;

    const isCompound =
      severity >= 1 &&
      Boolean(
        coastalSample &&
          !coastalSample.isOcean &&
          coastalSample.waterLevelMpd > 0.1 &&
          (coastalSample.isFlooded ||
            coastalSample.elevMpd <= coastalSample.waterLevelMpd + 1.5)
      );

    return {
      depthM: maxD,
      score: Math.round(maxD * 100),
      threshold: 15,
      severity,
      rainZoneKey,
      isCompound,
      inWaterway
    };
  }

  getGaugeIdAtLatLng(lat, lng) {
    if (this.zoneGrid) {
      const [west, south, east, north] = this.bounds;
      const x = Math.min(
        this.zoneW - 1,
        Math.max(0, Math.round(((lng - west) / (east - west)) * (this.zoneW - 1)))
      );
      const y = Math.min(
        this.zoneH - 1,
        Math.max(0, Math.round(((north - lat) / (north - south)) * (this.zoneH - 1)))
      );
      return this.zoneGrid[y * this.zoneW + x] || 1;
    }
    const k = getTideGaugeForLatLng(lat, lng);
    return k === "tpk" ? 2 : k === "tbt" ? 3 : k === "taio" ? 4 : 1;
  }

  getGaugeKeyAtLatLng(lat, lng) {
    return ZONE_ID_TO_KEY[this.getGaugeIdAtLatLng(lat, lng)] || "npqb";
  }

  buildAreaLut() {
    const { width, height, data } = this.lod0;
    const [west, south, east, north] = this.bounds;
    const midLat = ((north + south) / 2) * (Math.PI / 180);
    const pxKm2 =
      (((east - west) * 111.32 * Math.cos(midLat)) / width) *
      (((north - south) * 111.32) / height);

    const hists = {
      npqb: new Uint32Array(82),
      tpk: new Uint32Array(82),
      tbt: new Uint32Array(82),
      taio: new Uint32Array(82)
    };

    const spanLng = east - west;
    const spanLat = north - south;
    const wm1 = Math.max(1, width - 1);
    const hm1 = Math.max(1, height - 1);

    // Count pixels per minimum-needed surge threshold for each of the 4 official tide-gauge basins
    for (let y = 0; y < height; y++) {
      const lat = north - (y / hm1) * spanLat;
      const rowOff = y * width;
      for (let x = 0; x < width; x++) {
        const idxPix = rowOff + x;
        const p = idxPix * 4;
        const b = data[p + 2];
        if (b > 0 && b <= 200) {
          const elev = (data[p] * 256 + data[p + 1]) / 50.0 - 20.0;
          const minReq = Math.max(b / 25.0, elev + 0.15);
          const bucket = Math.ceil(minReq * 10);
          if (bucket >= 1 && bucket <= 80) {
            let gKey;
            if (this.zoneGrid && this.zoneW === width && this.zoneH === height) {
              gKey = ZONE_ID_TO_KEY[this.zoneGrid[idxPix]] || "npqb";
            } else {
              const lng = west + (x / wm1) * spanLng;
              gKey = this.getGaugeKeyAtLatLng(lat, lng);
            }
            hists[gKey][bucket]++;
          }
        }
      }
    }

    for (const gKey of TIDE_GAUGE_KEYS) {
      let accum = 0;
      const h = hists[gKey];
      const lut = this.areaLutByGauge[gKey];
      for (let k = 0; k <= 80; k++) {
        accum += h[k];
        lut[k] = accum * pxKm2;
      }
    }
  }

  getFloodedKm2(waterLevelSpec) {
    if (!this.ready) return 0;
    const levels = normalizeWaterLevels(waterLevelSpec);
    let totalKm2 = 0;
    for (const gKey of TIDE_GAUGE_KEYS) {
      const mpd = levels[gKey];
      if (mpd <= 0.05) continue;
      const idx = Math.min(80, Math.max(0, Math.round(mpd * 10)));
      totalKm2 += this.areaLutByGauge[gKey][idx];
    }
    return totalKm2;
  }

  getFullBoundsCoords() {
    const [west, south, east, north] = this.bounds;
    return [
      [west, north],
      [east, north],
      [east, south],
      [west, south]
    ];
  }

  getTargetLod(zoom) {
    if (zoom >= 13.8) return 2;
    if (zoom >= 12.2) return 1;
    return 0;
  }

  getLodInfo(lod = this.activeLod) {
    if (!this.meta) return { lod: 0, granularityM: 100 };
    if (lod === 2) return { lod: 2, granularityM: this.meta.lod2.granularity_m || 10 };
    if (lod === 1) return { lod: 1, granularityM: this.meta.lod1.granularity_m || 35 };
    return { lod: 0, granularityM: this.meta.lod0.granularity_m || 100 };
  }

  /**
   * Ensure required LOD assets for the current camera viewport are loaded in the background.
   * Calls `onReady()` once new higher-res data arrives so the map smoothly upgrades resolution.
   */
  ensureViewportAssets(zoom, viewBounds, onReady) {
    if (!this.ready) return;
    const targetLod = this.getTargetLod(zoom);

    // Lazy-load LOD 1 once user zooms past z=12.2
    if (targetLod >= 1 && !this.lod1 && !this.lod1Promise) {
      this.lod1Promise = loadRasterPixels(this.meta.lod1.url)
        .then((res) => {
          this.lod1 = res;
          onReady?.();
        })
        .catch((err) => {
          console.warn("LOD 1 load failed:", err);
          this.lod1Promise = null;
        });
    }

    // Lazy-load ONLY visible LOD 2 street tiles when zoomed in past z=13.8
    if (targetLod >= 2 && viewBounds) {
      const tileKeys = this.getVisibleLod2Keys(viewBounds);
      let queued = 0;
      for (const key of tileKeys) {
        if (this.lod2Cache.has(key) || this._lod2Promises?.has(key)) continue;
        queued++;
        this.ensureLod2Tile(key).then((tileData) => {
          if (tileData) onReady?.();
        });
      }
      return queued;
    }
    return 0;
  }

  getVisibleLod2Keys(viewBounds) {
    const [west, south, east, north] = this.bounds;
    const { cols, rows } = this.meta.lod2;
    const vW = Math.max(west, viewBounds.west);
    const vE = Math.min(east, viewBounds.east);
    const vS = Math.max(south, viewBounds.south);
    const vN = Math.min(north, viewBounds.north);
    if (vW >= vE || vS >= vN) return [];

    const gx0 = Math.max(0, Math.floor(((vW - west) / (east - west)) * cols));
    const gx1 = Math.min(cols - 1, Math.floor(((vE - west) / (east - west)) * cols));
    const gy0 = Math.max(0, Math.floor(((north - vN) / (north - south)) * rows));
    const gy1 = Math.min(rows - 1, Math.floor(((north - vS) / (north - south)) * rows));

    const keys = [];
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const k = `${gx}_${gy}`;
        if (this.lod2Avail.has(k)) keys.push(k);
      }
    }
    return keys;
  }

  /**
   * Sample highest-resolution loaded LiDAR pixel at (lat, lng):
   * checks LOD 2 cache -> LOD 1 -> LOD 0 seamlessly!
   * Supports either a uniform number (mPD) or a 4-gauge object { npqb, tpk, tbt, taio }.
   */
  sample(lat, lng, waterLevelSpec = 0) {
    if (!this.ready) return null;
    const [west, south, east, north] = this.bounds;
    if (lng < west || lng > east || lat < south || lat > north) return null;

    const gaugeKey = this.getGaugeKeyAtLatLng(lat, lng);
    const levels = normalizeWaterLevels(waterLevelSpec);
    const waterLevelMpd = levels[gaugeKey];

    let r, g, b;

    // 1. Try LOD 2 (~10m street tile) if loaded
    if (this.meta?.lod2) {
      const { cols, rows, tilePx } = this.meta.lod2;
      const fx = ((lng - west) / (east - west)) * cols;
      const fy = ((north - lat) / (north - south)) * rows;
      const gx = Math.min(cols - 1, Math.max(0, Math.floor(fx)));
      const gy = Math.min(rows - 1, Math.max(0, Math.floor(fy)));
      const tile = this.lod2Cache.get(`${gx}_${gy}`);
      if (tile) {
        const px = Math.min(tilePx - 1, Math.max(0, Math.floor((fx - gx) * tilePx)));
        const py = Math.min(tilePx - 1, Math.max(0, Math.floor((fy - gy) * tilePx)));
        const idx = (py * tile.width + px) * 4;
        r = tile.data[idx];
        g = tile.data[idx + 1];
        b = tile.data[idx + 2];
      }
    }

    // 2. Fallback to LOD 1 (~35m) or LOD 0 (~100m) if tile not loaded, or if >7.0mPD exceeds LOD 2 cap
    if (r === undefined || (waterLevelMpd > 7.0 && b === 255)) {
      const layer = this.lod1 || this.lod0;
      const x = Math.min(
        layer.width - 1,
        Math.max(0, Math.round(((lng - west) / (east - west)) * (layer.width - 1)))
      );
      const y = Math.min(
        layer.height - 1,
        Math.max(0, Math.round(((north - lat) / (north - south)) * (layer.height - 1)))
      );
      const idx = (y * layer.width + x) * 4;
      if (r === undefined) {
        r = layer.data[idx];
        g = layer.data[idx + 1];
      }
      b = layer.data[idx + 2];
    }

    const elevMpd = (r * 256 + g) / 50.0 - 20.0;
    const isOcean = b === 0;
    const minSurgeMpd = b > 0 && b <= 200 ? b / 25.0 : null;
    const rawDepthM = waterLevelMpd - elevMpd;
    const isFlooded =
      !isOcean &&
      waterLevelMpd > 0.05 &&
      minSurgeMpd !== null &&
      minSurgeMpd <= waterLevelMpd &&
      rawDepthM >= 0.15;
    const depthM = isFlooded ? rawDepthM : 0;

    return { elevMpd, isOcean, minSurgeMpd, isFlooded, depthM, waterLevelMpd, gaugeKey };
  }

  async ensureLod1() {
    if (this.lod1) return this.lod1;
    if (!this.lod1Promise) {
      this.lod1Promise = loadRasterPixels(this.meta.lod1.url)
        .then((res) => {
          this.lod1 = res;
          return res;
        })
        .catch((err) => {
          console.warn("LOD 1 load failed:", err);
          this.lod1Promise = null;
          return null;
        });
    }
    return this.lod1Promise;
  }

  async ensureLod2Tile(key) {
    if (this.lod2Cache.has(key)) return this.lod2Cache.get(key);
    if (!this.lod2Avail.has(key)) return null;
    if (!this._lod2Promises) this._lod2Promises = new Map();
    if (this._lod2Promises.has(key)) return this._lod2Promises.get(key);

    const p = this.lod2Pack
      .getTileBuffer(key)
      .then((buf) => (buf ? loadRasterPixelsFromBuffer(buf) : null))
      .then((tileData) => {
        if (tileData) {
          this.lod2Cache.set(key, tileData);
          if (this.lod2Cache.size > 48) {
            const oldest = this.lod2Cache.keys().next().value;
            this.lod2Cache.delete(oldest);
          }
        }
        this._lod2Promises.delete(key);
        return tileData;
      })
      .catch(() => {
        this._lod2Promises.delete(key);
        return null;
      });
    this._lod2Promises.set(key, p);
    return p;
  }

  /**
   * Native MapLibre XYZ Raster Tile generator for `hkflood://{z}/{x}/{y}/{npqb}_{tpk}_{tbt}_{taio}` protocol!
   * Supports BOTH uniform custom mPD and spatially varying 4-tide-gauge climate projections!
   * Automatically selects zoom-appropriate LiDAR granularity:
   *   z <= 11     -> LOD 0 (~100m, 200KB RAM)
   *   z = 12..13  -> LOD 1 (~35m, lazy-loaded once)
   *   z >= 14     -> LOD 2 (~10m street tiles, fetches ONLY the 1-2 intersecting tiles!)
   * Returns a PNG ArrayBuffer that MapLibre drapes natively onto 3D Hong Kong LiDAR Terrain!
   */
  async renderTilePng(z, x, y, waterLevelSpec) {
    const levels = normalizeWaterLevels(waterLevelSpec);
    const maxLevel = Math.max(levels.npqb, levels.tpk, levels.tbt, levels.taio);
    if (!this.ready || maxLevel <= 0.1) {
      return this.getEmptyTileBuffer();
    }

    const [west, south, east, north] = this.bounds;
    const n = Math.pow(2, z);
    const tWest = (x / n) * 360.0 - 180.0;
    const tEast = ((x + 1) / n) * 360.0 - 180.0;
    const tNorth =
      (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180.0) / Math.PI;
    const tSouth =
      (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n))) * 180.0) /
      Math.PI;

    // Fast reject outside HK bounds
    if (tEast <= west || tWest >= east || tNorth <= south || tSouth >= north) {
      return this.getEmptyTileBuffer();
    }

    const isUniform =
      Math.abs(levels.npqb - levels.tpk) < 0.005 &&
      Math.abs(levels.npqb - levels.tbt) < 0.005 &&
      Math.abs(levels.npqb - levels.taio) < 0.005;

    const codeMaxNpqb = Math.min(200, Math.round(levels.npqb * 25.0));
    const codeMaxTpk = Math.min(200, Math.round(levels.tpk * 25.0));
    const codeMaxTbt = Math.min(200, Math.round(levels.tbt * 25.0));
    const codeMaxTaio = Math.min(200, Math.round(levels.taio * 25.0));
    const mpdById = [0, levels.npqb, levels.tpk, levels.tbt, levels.taio];
    const codeById = [0, codeMaxNpqb, codeMaxTpk, codeMaxTbt, codeMaxTaio];
    const hasZoneGrid = Boolean(this.zoneGrid);
    const zw = this.zoneW;
    const zh = this.zoneH;
    const zGrid = this.zoneGrid;

    const hkSpanLng = east - west;
    const hkSpanLat = north - south;

    // Pick granularity strictly from requested tile zoom z!
    const useLod2 = z >= 14 && Boolean(this.meta?.lod2);
    let baseLayer = this.lod0;
    if (z >= 12) {
      const l1 = await this.ensureLod1();
      if (l1) baseLayer = l1;
    }

    if (useLod2) {
      const keys = this.getVisibleLod2Keys({
        west: tWest,
        east: tEast,
        south: tSouth,
        north: tNorth
      });
      if (keys.length > 0) {
        await Promise.all(keys.map((k) => this.ensureLod2Tile(k)));
      }
    }

    const sz = 256;
    const u32 = new Uint32Array(sz * sz);

    const baseData = baseLayer.data;
    const bw = baseLayer.width;
    const bh = baseLayer.height;
    const cols = this.meta.lod2.cols;
    const rows = this.meta.lod2.rows;
    const tilePx = this.meta.lod2.tilePx;

    // Precompute x lookup arrays
    const inX = new Uint8Array(sz);
    const lngs = new Float64Array(sz);
    const baseXs = new Int32Array(sz);
    const zoneXs = hasZoneGrid ? new Int32Array(sz) : null;
    const tileGxs = useLod2 ? new Int32Array(sz) : null;
    const tilePxs = useLod2 ? new Int32Array(sz) : null;

    for (let px = 0; px < sz; px++) {
      const lng = ((x + (px + 0.5) / sz) / n) * 360.0 - 180.0;
      lngs[px] = lng;
      if (lng < west || lng > east) continue;
      inX[px] = 1;
      const normX = (lng - west) / hkSpanLng;
      baseXs[px] = Math.min(bw - 1, Math.max(0, (normX * (bw - 1) + 0.5) | 0));
      if (hasZoneGrid) {
        zoneXs[px] = Math.min(zw - 1, Math.max(0, (normX * (zw - 1) + 0.5) | 0));
      }
      if (useLod2) {
        const fx = normX * cols;
        const gx = Math.min(cols - 1, Math.max(0, fx | 0));
        tileGxs[px] = gx;
        tilePxs[px] = Math.min(tilePx - 1, Math.max(0, ((fx - gx) * tilePx) | 0));
      }
    }

    let anyFlooded = false;

    for (let py = 0; py < sz; py++) {
      const lat =
        (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + (py + 0.5) / sz)) / n))) *
          180.0) /
        Math.PI;
      if (lat < south || lat > north) continue;

      const normY = (north - lat) / hkSpanLat;
      const baseY = Math.min(bh - 1, Math.max(0, (normY * (bh - 1) + 0.5) | 0));
      const baseRowOff = baseY * bw;
      const zoneRowOff = hasZoneGrid
        ? Math.min(zh - 1, Math.max(0, (normY * (zh - 1) + 0.5) | 0)) * zw
        : 0;
      const outRowOff = py * sz;

      let gy = 0,
        tpy = 0;
      if (useLod2) {
        const fy = normY * rows;
        gy = Math.min(rows - 1, Math.max(0, fy | 0));
        tpy = Math.min(tilePx - 1, Math.max(0, ((fy - gy) * tilePx) | 0));
      }

      const latAboveTpk = lat > 22.338;
      const latAboveTbt = lat > 22.415;

      let curGx = -1;
      let curTile = null;
      let curTileRowOff = 0;

      for (let px = 0; px < sz; px++) {
        if (!inX[px]) continue;

        let localMpd = levels.npqb;
        let surgeCodeMax = codeMaxNpqb;
        if (!isUniform) {
          if (hasZoneGrid) {
            const zid = zGrid[zoneRowOff + zoneXs[px]];
            localMpd = mpdById[zid];
            surgeCodeMax = codeById[zid];
          } else {
            const lng = lngs[px];
            if (latAboveTpk && lng > 114.165) {
              localMpd = levels.tpk;
              surgeCodeMax = codeMaxTpk;
            } else if (latAboveTbt && lng <= 114.165) {
              localMpd = levels.tbt;
              surgeCodeMax = codeMaxTbt;
            } else if (lng < 114.020 && !latAboveTbt) {
              localMpd = levels.taio;
              surgeCodeMax = codeMaxTaio;
            }
          }
        }
        if (localMpd <= 0.1) continue;

        let r, g, b;
        if (useLod2) {
          const gx = tileGxs[px];
          if (gx !== curGx) {
            curGx = gx;
            curTile = this.lod2Cache.get(`${gx}_${gy}`) || null;
            curTileRowOff = curTile ? tpy * curTile.width : 0;
          }
          if (curTile) {
            const idx = (curTileRowOff + tilePxs[px]) * 4;
            r = curTile.data[idx];
            g = curTile.data[idx + 1];
            b = curTile.data[idx + 2];
          }
        }
        if (r === undefined) {
          const idx = (baseRowOff + baseXs[px]) * 4;
          r = baseData[idx];
          g = baseData[idx + 1];
          b = baseData[idx + 2];
        } else if (localMpd > 7.0 && b === 255) {
          // LOD 2 encodes up to 7.0 mPD; fall back to LOD 1 (up to 8.0 mPD) for extreme 2100 TPK 200-yr (7.24m)
          b = baseData[(baseRowOff + baseXs[px]) * 4 + 2];
        }

        if (b > 0 && b <= surgeCodeMax) {
          const elev = (r * 256 + g) * 0.02 - 20.0;
          const depth = localMpd - elev;
          if (depth >= 0.15) {
            anyFlooded = true;
            u32[outRowOff + px] =
              depth < 0.6
                ? COL_SHALLOW
                : depth < 1.5
                ? COL_MOD
                : depth < 2.5
                ? COL_DEEP
                : COL_SEVERE;
          }
        } else if (localMpd >= 4.5 && b === 255) {
          const elev = (r * 256 + g) * 0.02 - 20.0;
          if (elev > 0.2 && elev <= 5.5) {
            anyFlooded = true;
            u32[outRowOff + px] = COL_INLAND;
          }
        }
      }
    }

    if (!anyFlooded) {
      return this.getEmptyTileBuffer();
    }

    return this.encodeRgbaTile(u32);
  }

  /**
   * Native MapLibre XYZ Raster Tile generator for `hkpluvial://{z}/{x}/{y}/{horizon}/{rain10}` protocol!
   * Renders precomputed territory-wide 35m physical 2D shallow-water flood depths (Bates 2010,
   * horizon-matched official DSD 4-zone rainfall Table 2a-2d + Table 9 MHHW+SLR one-way tailwater), hiding < 0.15 m.
   */
  async renderPluvialTilePng(z, x, y, rainMmHr, horizon = null, maskWaterways = this.maskWaterways) {
    if (!this.ready || !rainMmHr || rainMmHr < 50) {
      return this.getEmptyTileBuffer();
    }

    const pack = await this.ensurePluvialForRain(rainMmHr, horizon);
    if (!pack) return this.getEmptyTileBuffer();

    const [west, south, east, north] = this.bounds;
    const n = Math.pow(2, z);
    const tWest = (x / n) * 360.0 - 180.0;
    const tEast = ((x + 1) / n) * 360.0 - 180.0;
    const tNorth =
      (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180.0) / Math.PI;
    const tSouth =
      (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n))) * 180.0) /
      Math.PI;

    if (tEast <= west || tWest >= east || tNorth <= south || tSouth >= north) {
      return this.getEmptyTileBuffer();
    }

    const sz = 256;
    const u32 = new Uint32Array(sz * sz);

    const pw = pack.r0.width;
    const ph = pack.r0.height;
    const hkSpanLng = east - west;
    const hkSpanLat = north - south;

    const inX = new Uint8Array(sz);
    const pXs = new Int32Array(sz);
    for (let px = 0; px < sz; px++) {
      const lng = ((x + (px + 0.5) / sz) / n) * 360.0 - 180.0;
      if (lng < west || lng > east) continue;
      inX[px] = 1;
      const normX = (lng - west) / hkSpanLng;
      pXs[px] = Math.min(pw - 1, Math.max(0, (normX * (pw - 1) + 0.5) | 0));
    }

    let anyPainted = false;
    for (let py = 0; py < sz; py++) {
      const lat =
        (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + (py + 0.5) / sz)) / n))) *
          180.0) /
        Math.PI;
      if (lat < south || lat > north) continue;
      const normY = (north - lat) / hkSpanLat;
      const pY = Math.min(ph - 1, Math.max(0, (normY * (ph - 1) + 0.5) | 0));
      const pRow = pY * pw;
      const outRow = py * sz;

      for (let px = 0; px < sz; px++) {
        if (!inX[px]) continue;
        const d = this._evalPluvDepth(pack, pRow + pXs[px], maskWaterways);
        if (d >= 0.15) {
          anyPainted = true;
          u32[outRow + px] =
            d >= 1.2
              ? COL_PLUV_SEVERE
              : d >= 0.6
              ? COL_PLUV_DEEP
              : d >= 0.3
              ? COL_PLUV_HIGH
              : COL_PLUV_MOD;
        }
      }
    }

    if (!anyPainted) return this.getEmptyTileBuffer();

    return this.encodeRgbaTile(u32);
  }
}

async function loadRasterPixelsFromBuffer(arrayBuffer) {
  const blob = new Blob([arrayBuffer], { type: "image/png" });
  if (typeof createImageBitmap === "function") {
    const bmp = await createImageBitmap(blob);
    const c = document.createElement("canvas");
    c.width = bmp.width;
    c.height = bmp.height;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0);
    bmp.close?.();
    return {
      width: c.width,
      height: c.height,
      data: ctx.getImageData(0, 0, c.width, c.height).data
    };
  }
  const objUrl = URL.createObjectURL(blob);
  try {
    return await loadRasterPixels(objUrl);
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

async function loadRasterPixels(url) {
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.crossOrigin = "anonymous";
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error(`Failed to load ${url}`));
    el.src = url;
  });
  const c = document.createElement("canvas");
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  return {
    width: c.width,
    height: c.height,
    data: ctx.getImageData(0, 0, c.width, c.height).data
  };
}
