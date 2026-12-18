/**
 * MiniICM Web Worker — Territory-wide D8 Catchment Tracer + Bounded 2D Shallow-Water Solver
 *
 * Faithful JavaScript port of MiniICM's hydrology (2-stage linear reservoir) and
 * Bates et al. (2010) staggered-grid local-inertial 2D shallow-water solver.
 * Runs off the main UI thread using HK LandsD LiDAR DEM data already loaded in-browser.
 */

const G = 9.81;

// Same impounded freshwater reservoirs excluded in scripts/build_pluvial_layer.py
const RESERVOIR_BOXES = [
  [22.454, 22.502, 114.228, 114.274],
  [22.356, 22.392, 114.325, 114.376],
  [22.226, 22.250, 113.884, 113.904],
  [22.376, 22.405, 114.018, 114.055],
  [22.376, 22.398, 114.139, 114.160],
  [22.349, 22.368, 114.142, 114.156],
  [22.238, 22.256, 114.205, 114.225],
  [22.250, 22.264, 114.158, 114.170],
  [22.495, 22.513, 114.185, 114.202]
];

const DY_LUT = new Int8Array([-1, 1, 0, 0, -1, -1, 1, 1]);
const DX_LUT = new Int8Array([0, 0, -1, 1, -1, 1, -1, 1]);
const DIST_LUT = new Float32Array([1, 1, 1, 1, 1.4142135, 1.4142135, 1.4142135, 1.4142135]);

let d8 = null; // Cached whole-HK 35m D8 graph

function boxMean(arr, w, h, radius) {
  const pw = w + 2 * radius;
  const ph = h + 2 * radius;
  const stride = pw + 1;
  const cs = new Float64Array((ph + 1) * stride);

  for (let py = 0; py < ph; py++) {
    const sy = Math.min(h - 1, Math.max(0, py - radius));
    const rowOff = sy * w;
    const csRow = (py + 1) * stride;
    const csPrev = py * stride;
    let rowSum = 0;
    for (let px = 0; px < pw; px++) {
      const sx = Math.min(w - 1, Math.max(0, px - radius));
      rowSum += arr[rowOff + sx];
      cs[csRow + px + 1] = cs[csPrev + px + 1] + rowSum;
    }
  }

  const out = new Float32Array(w * h);
  const k = 2 * radius + 1;
  const invArea = 1.0 / (k * k);
  for (let y = 0; y < h; y++) {
    const r0 = y * stride;
    const r1 = (y + k) * stride;
    const outRow = y * w;
    for (let x = 0; x < w; x++) {
      const sum = cs[r1 + x + k] - cs[r0 + x + k] - cs[r1 + x] + cs[r0 + x];
      out[outRow + x] = sum * invArea;
    }
  }
  return out;
}

function initD8(lod1Rgba, w, h, bounds) {
  const n = w * h;
  const [west, south, east, north] = bounds;
  const elev = new Float32Array(n);
  const landMask = new Uint8Array(n);

  for (let i = 0; i < n; i++) {
    const j = i * 4;
    elev[i] = (lod1Rgba[j] * 256 + lod1Rgba[j + 1]) * 0.02 - 20.0;
    landMask[i] = lod1Rgba[j + 2] > 0 ? 1 : 0;
  }

  // Identify freshwater reservoir boxes
  const resMask = new Uint8Array(n);
  for (const [lat0, lat1, lng0, lng1] of RESERVOIR_BOXES) {
    const x0 = Math.max(0, Math.floor(((lng0 - west) / (east - west)) * (w - 1)));
    const x1 = Math.min(w - 1, Math.ceil(((lng1 - west) / (east - west)) * (w - 1)));
    const y0 = Math.max(0, Math.floor(((north - lat1) / (north - south)) * (h - 1)));
    const y1 = Math.min(h - 1, Math.ceil(((north - lat0) / (north - south)) * (h - 1)));
    for (let y = y0; y <= y1; y++) {
      const row = y * w;
      for (let x = x0; x <= x1; x++) resMask[row + x] = 1;
    }
  }

  const validLand = new Uint8Array(n);
  const zBase = new Float32Array(n);
  const inv70 = 1.0 / 70.0;
  for (let y = 0; y < h; y++) {
    const ym = Math.max(0, y - 1);
    const yp = Math.min(h - 1, y + 1);
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (!landMask[idx]) {
        zBase[idx] = -60.0;
        continue;
      }
      let isResWater = false;
      if (resMask[idx] && elev[idx] < 140.0) {
        const xm = Math.max(0, x - 1);
        const xp = Math.min(w - 1, x + 1);
        const gx = (elev[y * w + xp] - elev[y * w + xm]) * inv70;
        const gy = (elev[yp * w + x] - elev[ym * w + x]) * inv70;
        if (Math.hypot(gx, gy) < 0.035) isResWater = true;
      }
      validLand[idx] = isResWater ? 0 : 1;
      zBase[idx] = validLand[idx] ? elev[idx] : -60.0;
    }
  }

  // Multi-scale hydrological smoothing matching scripts/build_pluvial_layer.py
  const m1 = boxMean(zBase, w, h, 1);
  const m5 = boxMean(zBase, w, h, 5);
  const m16 = boxMean(zBase, w, h, 16);
  const zHydro = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    zHydro[i] = validLand[i] ? 0.55 * m1[i] + 0.30 * m5[i] + 0.15 * m16[i] : -80.0;
  }

  // Steepest-descent D8 receiver array + CSR reverse adjacency (for <20ms upstream BFS)
  const rec = new Int32Array(n);
  rec.fill(-1);
  const upCount = new Int32Array(n);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const idx = row + x;
      if (!validLand[idx]) continue;
      const zc = zHydro[idx];
      let bestDrop = 0.0;
      let bestRec = -1;
      for (let d = 0; d < 8; d++) {
        const nx = x + DX_LUT[d];
        const ny = y + DY_LUT[d];
        if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
        const nIdx = ny * w + nx;
        const drop = (zc - zHydro[nIdx]) / DIST_LUT[d];
        if (drop > bestDrop) {
          bestDrop = drop;
          bestRec = nIdx;
        }
      }
      if (bestRec >= 0) {
        rec[idx] = bestRec;
        upCount[bestRec]++;
      }
    }
  }

  const upHead = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) upHead[i + 1] = upHead[i] + upCount[i];
  const upCursor = new Int32Array(upHead);
  const upNodes = new Int32Array(upHead[n]);
  for (let i = 0; i < n; i++) {
    const r = rec[i];
    if (r >= 0) {
      upNodes[upCursor[r]++] = i;
    }
  }

  // Topological Kahn's accumulation (DAG guaranteed since rec strictly decreases zHydro)
  const acc = new Int32Array(n);
  const inDeg = new Int32Array(upCount);
  const kQueue = new Int32Array(n);
  let kHead = 0;
  let kTail = 0;
  for (let i = 0; i < n; i++) {
    if (validLand[i]) {
      acc[i] = 1;
      if (inDeg[i] === 0) kQueue[kTail++] = i;
    }
  }
  while (kHead < kTail) {
    const u = kQueue[kHead++];
    const r = rec[u];
    if (r >= 0) {
      acc[r] += acc[u];
      if (--inDeg[r] === 0) kQueue[kTail++] = r;
    }
  }

  const midLatRad = (((south + north) * 0.5) * Math.PI) / 180.0;
  const dxM = ((east - west) * 111320.0 * Math.cos(midLatRad)) / (w - 1);
  const dyM = ((north - south) * 110740.0) / (h - 1);

  d8 = {
    w,
    h,
    bounds,
    dxM,
    dyM,
    cellAreaM2: dxM * dyM,
    elev,
    zHydro,
    landMask,
    validLand,
    rec,
    acc,
    upHead,
    upNodes
  };
}

function pxToLng(x, w, bounds) {
  return bounds[0] + (x / (w - 1)) * (bounds[2] - bounds[0]);
}

function pyToLat(y, h, bounds) {
  return bounds[3] - (y / (h - 1)) * (bounds[3] - bounds[1]);
}

function lngToPx(lng, w, bounds) {
  return Math.min(w - 1, Math.max(0, Math.round(((lng - bounds[0]) / (bounds[2] - bounds[0])) * (w - 1))));
}

function latToPy(lat, h, bounds) {
  return Math.min(h - 1, Math.max(0, Math.round(((bounds[3] - lat) / (bounds[3] - bounds[1])) * (h - 1))));
}

/**
 * Extract exact outer GeoJSON Polygon/MultiPolygon boundary from an 8-connected mask on w*h.
 */
function maskToGeoJSON(maskIndices, maskBits, w, h, bounds) {
  if (!maskIndices.length) return { type: "FeatureCollection", features: [] };

  const stride = w + 1;
  const adj = new Map(); // uKey -> array of vKey
  const addEdge = (ux, uy, vx, vy) => {
    const u = uy * stride + ux;
    const v = vy * stride + vx;
    let list = adj.get(u);
    if (!list) {
      list = [];
      adj.set(u, list);
    }
    list.push(v);
  };

  for (let i = 0; i < maskIndices.length; i++) {
    const idx = maskIndices[i];
    const x = idx % w;
    const y = (idx / w) | 0;
    if (y === 0 || !maskBits[idx - w]) addEdge(x, y, x + 1, y);
    if (x === w - 1 || !maskBits[idx + 1]) addEdge(x + 1, y, x + 1, y + 1);
    if (y === h - 1 || !maskBits[idx + w]) addEdge(x + 1, y + 1, x, y + 1);
    if (x === 0 || !maskBits[idx - 1]) addEdge(x, y + 1, x, y);
  }

  const rings = [];
  for (const [startU, list] of adj.entries()) {
    while (list.length > 0) {
      const ring = [startU];
      let prev = startU;
      let cur = list.pop();
      let guard = 0;
      while (cur !== startU && guard < 200000) {
        guard++;
        ring.push(cur);
        const nxtList = adj.get(cur);
        if (!nxtList || nxtList.length === 0) break;
        let nextV;
        if (nxtList.length === 1) {
          nextV = nxtList.pop();
        } else {
          // Turn left (smallest interior angle in pixel coords) so touching corners split cleanly
          const px = prev % stride, py = (prev / stride) | 0;
          const cx = cur % stride, cy = (cur / stride) | 0;
          const inDx = cx - px, inDy = cy - py;
          let bestIdx = 0;
          let bestScore = -999;
          for (let k = 0; k < nxtList.length; k++) {
            const nv = nxtList[k];
            const nx = nv % stride, ny = (nv / stride) | 0;
            const outDx = nx - cx, outDy = ny - cy;
            const cross = inDx * outDy - inDy * outDx;
            const dot = inDx * outDx + inDy * outDy;
            const score = cross < 0 ? 2 : cross === 0 && dot > 0 ? 1 : -1;
            if (score > bestScore) {
              bestScore = score;
              bestIdx = k;
            }
          }
          nextV = nxtList.splice(bestIdx, 1)[0];
        }
        prev = cur;
        cur = nextV;
      }
      if (cur === startU && ring.length >= 4) {
        // Simplify collinear corners and compute signed area
        const simplified = [];
        let area2 = 0;
        for (let k = 0; k < ring.length; k++) {
          const u0 = ring[(k - 1 + ring.length) % ring.length];
          const u1 = ring[k];
          const u2 = ring[(k + 1) % ring.length];
          const x0 = u0 % stride, y0 = (u0 / stride) | 0;
          const x1 = u1 % stride, y1 = (u1 / stride) | 0;
          const x2 = u2 % stride, y2 = (u2 / stride) | 0;
          area2 += x1 * y2 - x2 * y1;
          if ((x1 - x0) * (y2 - y1) - (y1 - y0) * (x2 - x1) !== 0) {
            simplified.push([x1, y1]);
          }
        }
        if (simplified.length >= 3) {
          const coords = simplified.map(([ux, uy]) => [
            pxToLng(ux - 0.5, w, bounds),
            pyToLat(uy - 0.5, h, bounds)
          ]);
          coords.push(coords[0]);
          rings.push({ area: Math.abs(area2) * 0.5, signedArea: area2, coords });
        }
      }
    }
  }

  // Outer boundaries have positive area2 (clockwise in top-down pixel coords = CCW in lng/lat)
  const outers = rings.filter((r) => r.signedArea > 0).sort((a, b) => b.area - a.area);
  const polys = (outers.length > 0 ? outers : rings).slice(0, 6).map((r) => [r.coords]);
  if (!polys.length) return { type: "FeatureCollection", features: [] };

  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {},
        geometry: polys.length === 1 ? { type: "Polygon", coordinates: polys[0] } : { type: "MultiPolygon", coordinates: polys }
      }
    ]
  };
}

/**
 * If downstream walk hits a minor flat pit on land, find lowest rim spill cell to continue to outfall.
 */
function escapeLocalPit(startIdx, visitedDown) {
  const { w, h, zHydro, validLand, rec } = d8;
  const localSeen = new Set([startIdx]);
  const q = [startIdx];
  let head = 0;
  let bestSpill = -1;
  let bestZ = Infinity;

  while (head < q.length && q.length < 4000) {
    const cur = q[head++];
    const cx = cur % w;
    const cy = (cur / w) | 0;
    for (let d = 0; d < 8; d++) {
      const nx = cx + DX_LUT[d];
      const ny = cy + DY_LUT[d];
      if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
      const nIdx = ny * w + nx;
      if (!validLand[nIdx]) return nIdx; // reached ocean/reservoir
      if (visitedDown.has(nIdx)) continue;
      if (zHydro[nIdx] < zHydro[startIdx] && rec[nIdx] >= 0) {
        return nIdx;
      }
      if (!localSeen.has(nIdx)) {
        localSeen.add(nIdx);
        q.push(nIdx);
        if (rec[nIdx] >= 0 && zHydro[nIdx] < bestZ) {
          bestZ = zHydro[nIdx];
          bestSpill = nIdx;
        }
      }
    }
  }
  return bestSpill;
}

function traceCatchment(lat, lng) {
  const { w, h, bounds, dxM, dyM, cellAreaM2, elev, landMask, validLand, rec, acc, upHead, upNodes } = d8;
  const cx0 = lngToPx(lng, w, bounds);
  const cy0 = latToPy(lat, h, bounds);
  const rawIdx = cy0 * w + cx0;

  if (!landMask[rawIdx]) {
    return { error: "ocean" };
  }

  // Snap pour point within +-3 px (~105m) to nearby drainage thalweg at similar/lower elevation
  // so clicking a street edge or building footprint captures the adjacent main channel catchment.
  let cx = cx0;
  let cy = cy0;
  let startIdx = rawIdx;
  if (acc[rawIdx] < 30) {
    let bestAcc = acc[rawIdx];
    const zMaxSnap = elev[rawIdx] + 2.5;
    for (let oy = -3; oy <= 3; oy++) {
      const ny = cy0 + oy;
      if (ny < 0 || ny >= h) continue;
      for (let ox = -3; ox <= 3; ox++) {
        const nx = cx0 + ox;
        if (nx < 0 || nx >= w) continue;
        const cIdx = ny * w + nx;
        if (validLand[cIdx] && elev[cIdx] <= zMaxSnap && acc[cIdx] > bestAcc) {
          bestAcc = acc[cIdx];
          cx = nx;
          cy = ny;
          startIdx = cIdx;
        }
      }
    }
  }

  // 1. Upstream BFS using CSR reverse adjacency (<20ms)
  const upMask = new Uint8Array(w * h);
  const queue = new Int32Array(Math.min(w * h, 400000));
  let head = 0;
  let tail = 0;
  upMask[startIdx] = 1;
  queue[tail++] = startIdx;

  let minX = cx, maxX = cx, minY = cy, maxY = cy;
  let elevMin = elev[startIdx], elevMax = elev[startIdx];
  let slopeSum = 0;
  let slopeCnt = 0;

  while (head < tail) {
    const cur = queue[head++];
    const x = cur % w;
    const y = (cur / w) | 0;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    const ze = elev[cur];
    if (ze < elevMin) elevMin = ze;
    if (ze > elevMax) elevMax = ze;

    const r = rec[cur];
    if (r >= 0) {
      const rx = r % w, ry = (r / w) | 0;
      const dist = Math.hypot((rx - x) * dxM, (ry - y) * dyM);
      if (dist > 0) {
        slopeSum += Math.max(0.001, (ze - elev[r]) / dist);
        slopeCnt++;
      }
    }

    const s0 = upHead[cur];
    const s1 = upHead[cur + 1];
    for (let k = s0; k < s1; k++) {
      const u = upNodes[k];
      if (!upMask[u]) {
        upMask[u] = 1;
        if (tail < queue.length) queue[tail++] = u;
      }
    }
  }

  const upstreamIndices = queue.subarray(0, tail);
  const upstreamAreaKm2 = (tail * cellAreaM2) / 1e6;
  const meanSlope = slopeCnt > 0 ? slopeSum / slopeCnt : 0.02;
  const approxLengthM = Math.max(150, Math.hypot((maxX - minX + 1) * dxM, (maxY - minY + 1) * dyM));
  const tcMin = Math.min(90, Math.max(8, 0.0195 * Math.pow(approxLengthM, 0.77) * Math.pow(Math.max(meanSlope, 0.002), -0.385)));

  // 2. Downstream walk to ocean / outfall
  const pathIndices = [startIdx];
  const visitedDown = new Set([startIdx]);
  let cur = startIdx;
  let reachedOcean = false;
  for (let step = 0; step < 3000; step++) {
    let nxt = rec[cur];
    if (nxt < 0 && validLand[cur]) {
      nxt = escapeLocalPit(cur, visitedDown);
    }
    if (nxt < 0 || visitedDown.has(nxt)) break;
    visitedDown.add(nxt);
    pathIndices.push(nxt);
    cur = nxt;
    if (!landMask[cur]) {
      reachedOcean = true;
      break;
    }
  }

  const downCoords = pathIndices.map((idx) => [pxToLng(idx % w, w, bounds), pyToLat((idx / w) | 0, h, bounds)]);
  const lastIdx = pathIndices[pathIndices.length - 1];
  const outfall = {
    lng: pxToLng(lastIdx % w, w, bounds),
    lat: pyToLat((lastIdx / w) | 0, h, bounds),
    isOcean: reachedOcean
  };

  let fullMinX = minX, fullMaxX = maxX, fullMinY = minY, fullMaxY = maxY;
  for (const idx of pathIndices) {
    const x = idx % w, y = (idx / w) | 0;
    if (x < fullMinX) fullMinX = x;
    if (x > fullMaxX) fullMaxX = x;
    if (y < fullMinY) fullMinY = y;
    if (y > fullMaxY) fullMaxY = y;
  }

  const padCells = 2;
  const fullBbox = {
    west: pxToLng(Math.max(0, fullMinX - padCells), w, bounds),
    east: pxToLng(Math.min(w - 1, fullMaxX + padCells), w, bounds),
    north: pyToLat(Math.max(0, fullMinY - padCells), h, bounds),
    south: pyToLat(Math.min(h - 1, fullMaxY + padCells), h, bounds)
  };

  // Local high-res box (~1.2 km x 1.2 km around click, snapped outward to at least +/-600m)
  const cosLat = Math.cos((lat * Math.PI) / 180.0);
  const halfDLng = 600.0 / (111320.0 * cosLat);
  const halfDLat = 600.0 / 110740.0;
  const localBox = {
    west: Math.max(bounds[0], lng - halfDLng),
    east: Math.min(bounds[2], lng + halfDLng),
    south: Math.max(bounds[1], lat - halfDLat),
    north: Math.min(bounds[3], lat + halfDLat)
  };

  const catchmentGeoJSON = maskToGeoJSON(upstreamIndices, upMask, w, h, bounds);
  const flowPathGeoJSON = {
    type: "FeatureCollection",
    features: downCoords.length >= 2
      ? [{ type: "Feature", properties: { kind: "flowpath" }, geometry: { type: "LineString", coordinates: downCoords } }]
      : []
  };

  // Compute outside upstream area & boundary entry points for local mode
  let outsideCount = 0;
  const entryCounts = new Map();
  for (let i = 0; i < tail; i++) {
    const u = upstreamIndices[i];
    const ux = u % w, uy = (u / w) | 0;
    const uLng = pxToLng(ux, w, bounds);
    const uLat = pyToLat(uy, h, bounds);
    const uIn = uLng >= localBox.west && uLng <= localBox.east && uLat >= localBox.south && uLat <= localBox.north;
    if (!uIn) {
      outsideCount++;
      const r = rec[u];
      if (r >= 0) {
        const rx = r % w, ry = (r / w) | 0;
        const rLng = pxToLng(rx, w, bounds);
        const rLat = pyToLat(ry, h, bounds);
        if (rLng >= localBox.west && rLng <= localBox.east && rLat >= localBox.south && rLat <= localBox.north) {
          entryCounts.set(r, (entryCounts.get(r) || 0) + 1);
        }
      }
    }
  }

  const outsideAreaM2 = outsideCount * cellAreaM2;
  const outsideEntryCells = [];
  if (outsideAreaM2 > 0 && entryCounts.size > 0) {
    let totalW = 0;
    for (const c of entryCounts.values()) totalW += c;
    for (const [rIdx, c] of entryCounts.entries()) {
      outsideEntryCells.push({
        lng: pxToLng(rIdx % w, w, bounds),
        lat: pyToLat((rIdx / w) | 0, h, bounds),
        weight: c / totalW
      });
    }
  }

  // Also store compact traced mask for adaptive catchment simulation
  lastTrace = {
    lat,
    lng,
    upMask,
    pathIndices,
    upstreamAreaKm2,
    meanSlope,
    tcMin,
    elevMin,
    elevMax,
    outsideAreaM2,
    outsideEntryCells,
    outfall
  };

  return {
    upstreamAreaKm2,
    upstreamCells: tail,
    meanSlope,
    tcMin,
    elevMin,
    elevMax,
    outfall,
    localBox,
    fullBbox,
    outsideAreaM2,
    outsideEntryCells,
    catchmentGeoJSON,
    flowPathGeoJSON
  };
}

let lastTrace = null;

/**
 * 60-min bell-shaped design storm (area under 0..60min = rainMmHr [mm]) + 30-min dry recession.
 */
function designRainMmHr(tMin, total1HrMm) {
  if (tMin < 0 || tMin > 60 || total1HrMm <= 0) return 0;
  // Smooth raised-cosine storm peaking at 2.0x mean intensity at t=30min (exact integral = total1HrMm)
  return total1HrMm * (1.0 - Math.cos((2.0 * Math.PI * tMin) / 60.0));
}

function runSimulation({ requestId, lat, lng, mode, rainMmHr, drainMmHr, tideMpd, grid }) {
  const { nx, ny, dx, dy, bounds, z, isOcean } = grid;
  const nCells = nx * ny;
  const cellArea = dx * dy;
  const [west, south, east, north] = bounds;

  // Determine active domain mask
  const active = new Uint8Array(nCells);
  if (mode === "catchment" && lastTrace && d8) {
    // Active cells = land cells inside traced catchment or downstream corridor (dilated by 1 LOD1 cell)
    const corMask = new Uint8Array(d8.w * d8.h);
    for (let i = 0; i < corMask.length; i++) corMask[i] = lastTrace.upMask[i];
    for (const pIdx of lastTrace.pathIndices) corMask[pIdx] = 1;

    for (let r = 0; r < ny; r++) {
      const cLat = north - ((r + 0.5) / ny) * (north - south);
      const py = latToPy(cLat, d8.h, d8.bounds);
      for (let c = 0; c < nx; c++) {
        const idx = r * nx + c;
        if (isOcean[idx]) continue;
        const cLng = west + ((c + 0.5) / nx) * (east - west);
        const px = lngToPx(cLng, d8.w, d8.bounds);
        // 3x3 check on LOD1 mask so curved basin edges stay connected at adaptive resolution
        let hit = false;
        for (let oy = -1; oy <= 1 && !hit; oy++) {
          const yy = py + oy;
          if (yy < 0 || yy >= d8.h) continue;
          for (let ox = -1; ox <= 1; ox++) {
            const xx = px + ox;
            if (xx >= 0 && xx < d8.w && corMask[yy * d8.w + xx]) {
              hit = true;
              break;
            }
          }
        }
        active[idx] = hit ? 1 : 0;
      }
    }
  } else {
    for (let i = 0; i < nCells; i++) {
      active[i] = isOcean[i] ? 0 : 1;
    }
  }

  // Ensure clicked cell is active
  const ptCol = Math.min(nx - 1, Math.max(0, Math.floor(((lng - west) / (east - west)) * nx)));
  const ptRow = Math.min(ny - 1, Math.max(0, Math.floor(((north - lat) / (north - south)) * ny)));
  const ptIdx = ptRow * nx + ptCol;
  if (!isOcean[ptIdx]) active[ptIdx] = 1;

  // Map upstream entry points onto simulation grid for 'local' mode
  const inflowNodes = [];
  if (mode === "local" && lastTrace && lastTrace.outsideAreaM2 > 0 && lastTrace.outsideEntryCells.length > 0) {
    for (const ep of lastTrace.outsideEntryCells) {
      const ec = Math.min(nx - 1, Math.max(0, Math.floor(((ep.lng - west) / (east - west)) * nx)));
      const er = Math.min(ny - 1, Math.max(0, Math.floor(((north - ep.lat) / (north - south)) * ny)));
      const eIdx = er * nx + ec;
      if (active[eIdx]) {
        inflowNodes.push({ idx: eIdx, weight: ep.weight });
      }
    }
  }
  const weightSum = inflowNodes.reduce((s, o) => s + o.weight, 0);
  const useUpstreamRouter = mode === "local" && lastTrace && lastTrace.outsideAreaM2 > 0 && weightSum > 0;
  if (useUpstreamRouter) {
    for (const o of inflowNodes) o.weight /= weightSum;
  }

  // 2-stage linear reservoir state (port of mini_icm/hydrology.py)
  const upAreaM2 = useUpstreamRouter ? lastTrace.outsideAreaM2 : 0;
  const upRunoffCoeff = 0.72;
  const upInitLossMm = 2.0;
  const upKs = useUpstreamRouter ? Math.max(lastTrace.tcMin * 30.0, 120.0) : 300.0;
  let upCumRainMm = 0.0;
  let upS1 = 0.0;
  let upS2 = 0.0;

  // Staggered 2D arrays
  const h = new Float64Array(nCells);
  const qx = new Float64Array(ny * (nx + 1)); // row * (nx+1) + col
  const qy = new Float64Array((ny + 1) * nx); // row * nx + col
  const maxH = new Float64Array(nCells);
  const maxSpd = new Float64Array(nCells);

  const actX = new Uint8Array(ny * (nx + 1));
  const seaFaceX = new Uint8Array(ny * (nx + 1)); // 1: land->ocean (+x), 2: ocean->land (-x)
  for (let r = 0; r < ny; r++) {
    for (let c = 1; c < nx; c++) {
      const iL = r * nx + (c - 1);
      const iR = r * nx + c;
      const f = r * (nx + 1) + c;
      if (active[iL] && active[iR]) actX[f] = 1;
      else if (active[iL] && isOcean[iR]) seaFaceX[f] = 1;
      else if (isOcean[iL] && active[iR]) seaFaceX[f] = 2;
    }
  }

  const actY = new Uint8Array((ny + 1) * nx);
  const seaFaceY = new Uint8Array((ny + 1) * nx); // 1: land->ocean (+y), 2: ocean->land (-y)
  for (let r = 1; r < ny; r++) {
    for (let c = 0; c < nx; c++) {
      const iT = (r - 1) * nx + c;
      const iB = r * nx + c;
      const f = r * nx + c;
      if (active[iT] && active[iB]) actY[f] = 1;
      else if (active[iT] && isOcean[iB]) seaFaceY[f] = 1;
      else if (isOcean[iT] && active[iB]) seaFaceY[f] = 2;
    }
  }

  let activeLandCount = 0;
  for (let i = 0; i < nCells; i++) if (active[i]) activeLandCount++;

  const manningN = 0.035;
  const n2 = manningN * manningN;
  const hMin = 0.002;
  const cfl = 0.45;
  const minDxDy = Math.min(dx, dy);
  const cbOut = 0.5 * Math.sqrt(G);
  const durationS = 90 * 60; // 90 min storm + recession
  const frameIntervalS = 5 * 60; // 18 frames

  let volRainInM3 = 0.0;
  let volUpInM3 = 0.0;
  let volBoundOutM3 = 0.0;

  const timesMin = [];
  const rainSeries = [];
  const upInflowSeries = [];
  const pointDepthSeries = [];
  const domainMaxDepthSeries = [];
  const frames = [];

  let tS = 0.0;
  let nextFrameT = frameIntervalS;
  let lastProgressPct = -1;
  let stepCount = 0;
  let hMaxGlobal = 0.05;
  const tWall0 = performance.now();

  while (tS < durationS - 1e-9) {
    // 1. Adaptive CFL timestep
    const cWave = Math.sqrt(G * Math.max(hMaxGlobal, 0.05));
    let dt = (cfl * minDxDy) / Math.max(cWave, 0.1);
    dt = Math.min(1.5, Math.max(0.06, dt));
    if (tS + dt > durationS) dt = durationS - tS;

    const tMidMin = (tS + 0.5 * dt) / 60.0;
    const rawRainMmHr = designRainMmHr(tMidMin, rainMmHr);

    // Effective rain after urban pipe intake abstraction (only when rain > drainMmHr)
    const netRainMmHr = Math.max(0.0, rawRainMmHr - drainMmHr);
    if (netRainMmHr > 0) {
      const dhRain = (netRainMmHr * 1e-3 / 3600.0) * dt;
      for (let i = 0; i < nCells; i++) {
        if (active[i]) h[i] += dhRain;
      }
      volRainInM3 += activeLandCount * cellArea * dhRain;
    }

    // 2. Lumped upstream linear-reservoir inflow (for local truncated mode)
    let qUpNow = 0.0;
    if (useUpstreamRouter) {
      const prevCum = upCumRainMm;
      const dRainMm = rawRainMmHr * (dt / 3600.0);
      upCumRainMm += dRainMm;
      const excessMm = Math.max(0.0, upCumRainMm - upInitLossMm) - Math.max(0.0, prevCum - upInitLossMm);
      // Also account for drainage abstraction across upstream urbanized portion (~35% of drainMmHr)
      const iNet = Math.max(0.0, (excessMm * 1e-3 * upAreaM2 * upRunoffCoeff) / dt - (drainMmHr * 0.35 * 1e-3 / 3600.0) * upAreaM2);
      const q1 = (upS1 + iNet * dt) / (upKs + dt);
      upS1 = Math.max(0.0, upS1 + (iNet - q1) * dt);
      const q2 = (upS2 + q1 * dt) / (upKs + dt);
      upS2 = Math.max(0.0, upS2 + (q1 - q2) * dt);
      qUpNow = q2;
      if (qUpNow > 0) {
        const dVol = qUpNow * dt;
        volUpInM3 += dVol;
        const invCell = dVol / cellArea;
        for (let k = 0; k < inflowNodes.length; k++) {
          h[inflowNodes[k].idx] += invCell * inflowNodes[k].weight;
        }
      }
    }

    // 3. X-direction face fluxes (Bates 2010 local inertial)
    const xStride = nx + 1;
    for (let r = 0; r < ny; r++) {
      const cOff = r * nx;
      const fOff = r * xStride;
      for (let c = 1; c < nx; c++) {
        const f = fOff + c;
        if (actX[f]) {
          const iL = cOff + c - 1;
          const iR = cOff + c;
          const zL = z[iL], zR = z[iR];
          const etaL = zL + h[iL], etaR = zR + h[iR];
          const hflow = Math.max(etaL, etaR) - Math.max(zL, zR);
          if (hflow > hMin) {
            const qOld = qx[f];
            const denom = 1.0 + (G * dt * n2 * Math.abs(qOld)) / Math.pow(hflow, 7.0 / 3.0);
            let qNew = (qOld + G * dt * hflow * ((etaL - etaR) / dx)) / denom;
            const qCap = 1.2 * hflow * Math.sqrt(G * hflow);
            if (qNew > qCap) qNew = qCap;
            else if (qNew < -qCap) qNew = -qCap;
            qx[f] = qNew;
          } else {
            qx[f] = 0.0;
          }
        } else if (seaFaceX[f]) {
          const sf = seaFaceX[f];
          const iLand = sf === 1 ? cOff + c - 1 : cOff + c;
          const hL = h[iLand];
          const headDiff = z[iLand] + hL - Math.max(z[iLand], tideMpd);
          if (hL > hMin && headDiff > hMin) {
            const qOut = cbOut * Math.pow(headDiff, 1.5);
            qx[f] = sf === 1 ? qOut : -qOut;
          } else {
            qx[f] = 0.0;
          }
        } else {
          qx[f] = 0.0;
        }
      }
      // Perimeter X boundaries
      const leftIdx = cOff;
      qx[fOff] = active[leftIdx] && h[leftIdx] > hMin ? -cbOut * Math.pow(h[leftIdx], 1.5) : 0.0;
      const rightIdx = cOff + nx - 1;
      qx[fOff + nx] = active[rightIdx] && h[rightIdx] > hMin ? cbOut * Math.pow(h[rightIdx], 1.5) : 0.0;
    }

    // 4. Y-direction face fluxes
    for (let r = 1; r < ny; r++) {
      const tOff = (r - 1) * nx;
      const bOff = r * nx;
      for (let c = 0; c < nx; c++) {
        const f = bOff + c;
        if (actY[f]) {
          const iT = tOff + c;
          const iB = bOff + c;
          const zT = z[iT], zB = z[iB];
          const etaT = zT + h[iT], etaB = zB + h[iB];
          const hflow = Math.max(etaT, etaB) - Math.max(zT, zB);
          if (hflow > hMin) {
            const qOld = qy[f];
            const denom = 1.0 + (G * dt * n2 * Math.abs(qOld)) / Math.pow(hflow, 7.0 / 3.0);
            let qNew = (qOld + G * dt * hflow * ((etaT - etaB) / dy)) / denom;
            const qCap = 1.2 * hflow * Math.sqrt(G * hflow);
            if (qNew > qCap) qNew = qCap;
            else if (qNew < -qCap) qNew = -qCap;
            qy[f] = qNew;
          } else {
            qy[f] = 0.0;
          }
        } else if (seaFaceY[f]) {
          const sf = seaFaceY[f];
          const iLand = sf === 1 ? tOff + c : bOff + c;
          const hL = h[iLand];
          const headDiff = z[iLand] + hL - Math.max(z[iLand], tideMpd);
          if (hL > hMin && headDiff > hMin) {
            const qOut = cbOut * Math.pow(headDiff, 1.5);
            qy[f] = sf === 1 ? qOut : -qOut;
          } else {
            qy[f] = 0.0;
          }
        } else {
          qy[f] = 0.0;
        }
      }
    }
    // Perimeter Y boundaries
    for (let c = 0; c < nx; c++) {
      qy[c] = active[c] && h[c] > hMin ? -cbOut * Math.pow(h[c], 1.5) : 0.0;
      const botIdx = (ny - 1) * nx + c;
      qy[ny * nx + c] = active[botIdx] && h[botIdx] > hMin ? cbOut * Math.pow(h[botIdx], 1.5) : 0.0;
    }

    // 5. Positive-depth cell flux limiter (guarantees h >= 0 & exact volume conservation)
    const invDx = 1.0 / dx;
    const invDy = 1.0 / dy;
    for (let r = 0; r < ny; r++) {
      const cOff = r * nx;
      const fxOff = r * xStride;
      const fyTop = r * nx;
      const fyBot = (r + 1) * nx;
      for (let c = 0; c < nx; c++) {
        const i = cOff + c;
        if (!active[i]) continue;
        const qxp = qx[fxOff + c + 1];
        const qxm = qx[fxOff + c];
        const qyp = qy[fyBot + c];
        const qym = qy[fyTop + c];
        const outRate =
          (qxp > 0 ? qxp : 0) * invDx +
          (qxm < 0 ? -qxm : 0) * invDx +
          (qyp > 0 ? qyp : 0) * invDy +
          (qym < 0 ? -qym : 0) * invDy;
        const maxRate = h[i] / dt;
        if (outRate > maxRate && outRate > 1e-12) {
          const s = maxRate / outRate;
          if (qxp > 0) qx[fxOff + c + 1] *= s;
          if (qxm < 0) qx[fxOff + c] *= s;
          if (qyp > 0) qy[fyBot + c] *= s;
          if (qym < 0) qy[fyTop + c] *= s;
        }
      }
    }

    // 6. Track outflow volume (perimeter + land->ocean faces) & update h
    for (let r = 0; r < ny; r++) {
      const fxOff = r * xStride;
      if (qx[fxOff] < 0) volBoundOutM3 += -qx[fxOff] * dy * dt;
      if (qx[fxOff + nx] > 0) volBoundOutM3 += qx[fxOff + nx] * dy * dt;
      for (let c = 1; c < nx; c++) {
        const sf = seaFaceX[fxOff + c];
        if (sf === 1 && qx[fxOff + c] > 0) volBoundOutM3 += qx[fxOff + c] * dy * dt;
        else if (sf === 2 && qx[fxOff + c] < 0) volBoundOutM3 += -qx[fxOff + c] * dy * dt;
      }
    }
    for (let c = 0; c < nx; c++) {
      if (qy[c] < 0) volBoundOutM3 += -qy[c] * dx * dt;
      if (qy[ny * nx + c] > 0) volBoundOutM3 += qy[ny * nx + c] * dx * dt;
    }
    for (let r = 1; r < ny; r++) {
      const fyOff = r * nx;
      for (let c = 0; c < nx; c++) {
        const sf = seaFaceY[fyOff + c];
        if (sf === 1 && qy[fyOff + c] > 0) volBoundOutM3 += qy[fyOff + c] * dx * dt;
        else if (sf === 2 && qy[fyOff + c] < 0) volBoundOutM3 += -qy[fyOff + c] * dx * dt;
      }
    }

    let stepMaxH = 0.0;
    for (let r = 0; r < ny; r++) {
      const cOff = r * nx;
      const fxOff = r * xStride;
      const fyTop = r * nx;
      const fyBot = (r + 1) * nx;
      for (let c = 0; c < nx; c++) {
        const i = cOff + c;
        if (!active[i]) continue;
        const netDh =
          dt *
          ((qx[fxOff + c] - qx[fxOff + c + 1]) * invDx +
            (qy[fyTop + c] - qy[fyBot + c]) * invDy);
        const hi = Math.max(0.0, h[i] + netDh);
        h[i] = hi;
        if (hi > stepMaxH) stepMaxH = hi;
        if (hi > maxH[i]) maxH[i] = hi;
        if (hi > hMin) {
          const u = 0.5 * (qx[fxOff + c] + qx[fxOff + c + 1]) / hi;
          const v = 0.5 * (qy[fyTop + c] + qy[fyBot + c]) / hi;
          const spd = Math.hypot(u, v);
          if (spd > maxSpd[i]) maxSpd[i] = spd;
        }
      }
    }
    hMaxGlobal = Math.max(0.05, stepMaxH);
    tS += dt;
    stepCount++;

    // Record animation frame every 5 min
    if (tS >= nextFrameT - 1e-6) {
      const fU8 = new Uint8Array(nCells);
      for (let i = 0; i < nCells; i++) {
        fU8[i] = Math.min(255, Math.round(h[i] * 100));
      }
      frames.push(fU8);
      timesMin.push(Math.round(nextFrameT / 60));
      rainSeries.push(designRainMmHr(nextFrameT / 60, rainMmHr));
      upInflowSeries.push(qUpNow);
      pointDepthSeries.push(h[ptIdx]);
      domainMaxDepthSeries.push(stepMaxH);
      nextFrameT += frameIntervalS;
    }

    const pct = Math.min(99, Math.round((tS / durationS) * 100));
    if (pct >= lastProgressPct + 5) {
      lastProgressPct = pct;
      self.postMessage({ type: "progress", requestId, pct });
    }
  }

  let storageEndM3 = 0.0;
  let peakPtH = maxH[ptIdx];
  let peakDomainH = 0.0;
  let peakDomainSpd = 0.0;
  const peakFrame = new Uint8Array(nCells);
  for (let i = 0; i < nCells; i++) {
    if (active[i]) {
      storageEndM3 += h[i] * cellArea;
      if (maxH[i] > peakDomainH) peakDomainH = maxH[i];
      if (maxSpd[i] > peakDomainSpd) peakDomainSpd = maxSpd[i];
      peakFrame[i] = Math.min(255, Math.round(maxH[i] * 100));
    }
  }

  const totalInM3 = volRainInM3 + volUpInM3;
  const totalOutStorM3 = storageEndM3 + volBoundOutM3;
  const errorM3 = totalInM3 - totalOutStorM3;
  const errorPct = totalInM3 > 1e-6 ? (Math.abs(errorM3) / totalInM3) * 100.0 : 0.0;

  return {
    type: "result",
    requestId,
    nx,
    ny,
    dx,
    dy,
    activeCells: activeLandCount,
    bounds,
    runtimeMs: Math.round(performance.now() - tWall0),
    steps: stepCount,
    peakPointDepthM: peakPtH,
    peakPointSpeedMs: maxSpd[ptIdx],
    peakDomainDepthM: peakDomainH,
    peakDomainSpeedMs: peakDomainSpd,
    timesMin,
    rainSeries,
    upInflowSeries,
    pointDepthSeries,
    domainMaxDepthSeries,
    peakFrame,
    frames,
    massBalance: {
      rainInM3: volRainInM3,
      upstreamInM3: volUpInM3,
      storageEndM3,
      outflowM3: volBoundOutM3,
      errorM3,
      errorPct
    }
  };
}

self.onmessage = (ev) => {
  const msg = ev.data;
  try {
    if (msg.type === "trace") {
      if (!d8 && msg.lod1) {
        initD8(new Uint8ClampedArray(msg.lod1.buffer), msg.lod1.width, msg.lod1.height, msg.lod1.bounds);
      }
      if (!d8) {
        self.postMessage({ type: "error", requestId: msg.requestId, error: "D8 DEM not initialized" });
        return;
      }
      const traced = traceCatchment(msg.lat, msg.lng);
      self.postMessage({ type: "traced", requestId: msg.requestId, ...traced });
    } else if (msg.type === "simulate") {
      const res = runSimulation(msg);
      const transfers = [res.peakFrame.buffer, ...res.frames.map((f) => f.buffer)];
      self.postMessage(res, transfers);
    }
  } catch (err) {
    self.postMessage({
      type: "error",
      requestId: msg?.requestId,
      error: err?.message || String(err)
    });
  }
};
