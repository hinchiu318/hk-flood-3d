/**
 * MiniICM Web Worker — Territory-wide D8 Catchment Tracer + Bounded 2D Shallow-Water Solver
 *
 * Faithful JavaScript port of MiniICM's hydrology (2-stage linear reservoir) and
 * Bates et al. (2010) staggered-grid local-inertial 2D shallow-water solver.
 * Runs off the main UI thread using HK LandsD LiDAR DEM data already loaded in-browser.
 */

const G = 9.81;

function scsCnRunoffMm(cumRainMm, cn = 72.0, iaRatio = 0.05) {
  const cnC = Math.min(99.5, Math.max(30.0, cn));
  if (cnC >= 99.5) return Math.max(0.0, cumRainMm);
  const sMm = 25.4 * (1000.0 / cnC - 10.0);
  const iaMm = iaRatio * sMm;
  const pe = Math.max(0.0, cumRainMm - iaMm);
  return pe > 0.0 ? (pe * pe) / (pe + sMm) : 0.0;
}

function bransbyWilliamsTcMin(areaHa, flowLengthM, slope) {
  const aM2 = Math.max(areaHa * 10000.0, 100.0);
  const hPct = Math.max(slope * 100.0, 0.1);
  return Math.max(
    5.0,
    (0.14465 * Math.max(flowLengthM, 10.0)) / (Math.pow(hPct, 0.2) * Math.pow(aM2, 0.1))
  );
}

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

// Major HK drainage tunnels & reservoir mountain catchwaters (WGS84 [lat, lng])
// Intercepts uphill hillside runoff (>= 45 mPD) before it reaches urban foothills.
const INTERCEPTOR_LINES = [
  // Hong Kong West Drainage Tunnel (Tai Hang -> Cyberport)
  [[22.273, 114.193], [22.266, 114.183], [22.273, 114.172], [22.276, 114.158], [22.281, 114.145], [22.279, 114.134], [22.269, 114.131]],
  // Lai Chi Kok Drainage Tunnel (Butterfly Valley -> Cheung Sha Wan foothills)
  [[22.345, 114.171], [22.345, 114.160], [22.343, 114.150], [22.342, 114.142]],
  // Tsuen Wan Drainage Tunnel (Tai Mo Shan foothill interceptor)
  [[22.382, 114.138], [22.383, 114.126], [22.381, 114.113], [22.378, 114.101], [22.373, 114.094]],
  // Tai Tam Catchwater
  [[22.268, 114.198], [22.265, 114.212], [22.257, 114.218]],
  // Shing Mun Catchwater
  [[22.393, 114.135], [22.392, 114.146]],
  // Tai Lam Chung Catchwater
  [[22.394, 114.000], [22.387, 114.012]]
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

  // Rasterize major HK drainage tunnels & catchwaters as uphill interception sinks (>= 45 mPD only)
  const interceptorMask = new Uint8Array(n);
  for (const poly of INTERCEPTOR_LINES) {
    for (let s = 0; s < poly.length - 1; s++) {
      const [la0, ln0] = poly[s];
      const [la1, ln1] = poly[s + 1];
      const x0 = ((ln0 - west) / (east - west)) * (w - 1);
      const y0 = ((north - la0) / (north - south)) * (h - 1);
      const x1 = ((ln1 - west) / (east - west)) * (w - 1);
      const y1 = ((north - la1) / (north - south)) * (h - 1);
      const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2.0));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const cx = Math.round(x0 + (x1 - x0) * t);
        const cy = Math.round(y0 + (y1 - y0) * t);
        const offs = [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]];
        for (let o = 0; o < offs.length; o++) {
          const px = cx + offs[o][0];
          const py = cy + offs[o][1];
          if (px >= 0 && px < w && py >= 0 && py < h) {
            const pIdx = py * w + px;
            if (validLand[pIdx] && elev[pIdx] >= 45.0) interceptorMask[pIdx] = 1;
          }
        }
      }
    }
  }

  // Steepest-descent D8 receiver array + CSR reverse adjacency (for <20ms upstream BFS)
  const rec = new Int32Array(n);
  rec.fill(-1);
  const upCount = new Int32Array(n);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const idx = row + x;
      if (!validLand[idx] || interceptorMask[idx]) continue;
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
    interceptorMask,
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

  // Tight pour-point snap: only within +-1 px (~35m) & +-1.5m elevation when acc < 5
  // Prevents jumping across watershed divides or into an unrelated deeper river valley.
  let cx = cx0;
  let cy = cy0;
  let startIdx = rawIdx;
  if (acc[rawIdx] < 5) {
    let bestAcc = acc[rawIdx];
    const zMinSnap = elev[rawIdx] - 1.5;
    const zMaxSnap = elev[rawIdx] + 1.5;
    for (let oy = -1; oy <= 1; oy++) {
      const ny = cy0 + oy;
      if (ny < 0 || ny >= h) continue;
      for (let ox = -1; ox <= 1; ox++) {
        const nx = cx0 + ox;
        if (nx < 0 || nx >= w) continue;
        const cIdx = ny * w + nx;
        if (validLand[cIdx] && elev[cIdx] >= zMinSnap && elev[cIdx] <= zMaxSnap && acc[cIdx] > bestAcc) {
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

  // Compute outside upstream area, rural hillside fraction & boundary entry points for local mode
  let outsideCount = 0;
  let outsideRuralCount = 0;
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
      let localSlope = 0.0;
      if (r >= 0) {
        const rx = r % w, ry = (r / w) | 0;
        const dist = Math.hypot((rx - ux) * dxM, (ry - uy) * dyM);
        if (dist > 0) localSlope = Math.max(0.0, (elev[u] - elev[r]) / dist);
        const rLng = pxToLng(rx, w, bounds);
        const rLat = pyToLat(ry, h, bounds);
        if (rLng >= localBox.west && rLng <= localBox.east && rLat >= localBox.south && rLat <= localBox.north) {
          entryCounts.set(r, (entryCounts.get(r) || 0) + 1);
        }
      }
      if (elev[u] >= 25.0 || localSlope >= 0.10) outsideRuralCount++;
    }
  }

  const outsideAreaM2 = outsideCount * cellAreaM2;
  const outsideRuralFrac = outsideCount > 0 ? outsideRuralCount / outsideCount : 0.5;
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

  // Check whether any upstream cell borders an intercepted drainage tunnel / catchwater
  let hasTunnelIntercept = false;
  const iMask = d8.interceptorMask;
  if (iMask) {
    for (let i = 0; i < tail && !hasTunnelIntercept; i++) {
      const u = upstreamIndices[i];
      const ux = u % w, uy = (u / w) | 0;
      for (let oy = -1; oy <= 1 && !hasTunnelIntercept; oy++) {
        const yy = uy + oy;
        if (yy < 0 || yy >= h) continue;
        for (let ox = -1; ox <= 1; ox++) {
          const xx = ux + ox;
          if (xx >= 0 && xx < w && iMask[yy * w + xx]) {
            hasTunnelIntercept = true;
            break;
          }
        }
      }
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
    approxLengthM,
    tcMin,
    elevMin,
    elevMax,
    hasTunnelIntercept,
    outsideAreaM2,
    outsideRuralFrac,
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
    hasTunnelIntercept,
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

const C_SLOT_1D = 12.0;

function slotWidth1D(aFull1, dimRef) {
  return Math.max(0.015 * dimRef, (G * aFull1) / (C_SLOT_1D * C_SLOT_1D));
}

// Writes [areaTotal, perim1, rh1, topWTotal, surcharged(0/1)] into out5 (zero allocations)
function sectionProps1D(isRect, w, h, cells, depth, out5) {
  const y = depth > 0.0 ? depth : 0.0;
  let a1, p1, rh1, tw1, sur;
  if (isRect) {
    const ww = w > 0.05 ? w : 0.05;
    const hh = h > 0.05 ? h : 0.05;
    const aFull = ww * hh;
    const pFull = 2.0 * (ww + hh);
    const tSlot = slotWidth1D(aFull, hh);
    if (y <= 1e-6) {
      a1 = 1e-6; p1 = ww; rh1 = 1e-6 / ww; tw1 = ww; sur = 0;
    } else if (y < hh) {
      a1 = ww * y;
      p1 = ww + 2.0 * y;
      rh1 = a1 / p1;
      tw1 = y < 0.97 * hh ? ww : ww - (ww - tSlot) * ((y - 0.97 * hh) / (0.03 * hh));
      if (tw1 < tSlot) tw1 = tSlot;
      sur = 0;
    } else {
      a1 = aFull + tSlot * (y - hh);
      p1 = pFull;
      rh1 = aFull / pFull;
      tw1 = tSlot;
      sur = 1;
    }
  } else {
    const d = h > 0.0 ? h : w > 0.0 ? w : 0.3;
    const dd = d > 0.05 ? d : 0.05;
    const r = 0.5 * dd;
    const aFull = Math.PI * r * r;
    const pFull = Math.PI * dd;
    const tSlot = slotWidth1D(aFull, dd);
    const yTrans = 0.98 * dd;
    if (y <= 1e-6) {
      a1 = 1e-6; p1 = 1e-4; rh1 = 1e-2; tw1 = 0.05 * dd; sur = 0;
    } else if (y < yTrans) {
      let cosArg = (r - y) / r;
      if (cosArg < -1.0) cosArg = -1.0;
      else if (cosArg > 1.0) cosArg = 1.0;
      const theta = 2.0 * Math.acos(cosArg);
      a1 = Math.max(0.5 * r * r * (theta - Math.sin(theta)), 1e-6);
      p1 = Math.max(r * theta, 1e-4);
      tw1 = Math.max(2.0 * Math.sqrt(Math.max(0.0, y * (dd - y))), tSlot);
      rh1 = Math.max(a1 / p1, 1e-4);
      sur = 0;
    } else {
      let cosArgT = (r - yTrans) / r;
      if (cosArgT < -1.0) cosArgT = -1.0;
      else if (cosArgT > 1.0) cosArgT = 1.0;
      const thetaT = 2.0 * Math.acos(cosArgT);
      const aT = 0.5 * r * r * (thetaT - Math.sin(thetaT));
      const pT = r * thetaT;
      const extraY = y - yTrans;
      a1 = Math.max(aT + tSlot * extraY, 1e-6);
      const frac = Math.min(1.0, extraY / Math.max(0.02 * dd, 1e-4));
      p1 = Math.max(Math.min(pFull, pT + 2.0 * (pFull - pT) * frac), 1e-4);
      rh1 = y >= dd ? Math.max(aFull / pFull, 1e-4) : Math.max(a1 / p1, 1e-4);
      tw1 = tSlot;
      sur = y >= dd ? 1 : 0;
    }
  }
  out5[0] = a1 * cells;
  out5[1] = p1;
  out5[2] = rh1;
  out5[3] = tw1 * cells;
  out5[4] = sur;
}

function criticalDepth1D(isRect, w, h, cells, qAbs) {
  if (qAbs <= 1e-5) return 0.0;
  const q1 = qAbs / Math.max(1, cells);
  if (isRect) {
    const ww = Math.max(w, 0.05);
    const yc = Math.cbrt((q1 * q1) / (G * ww * ww));
    return Math.min(0.96 * Math.max(h, 0.1), yc);
  }
  const d = Math.max(h > 0 ? h : w, 0.1);
  const yc = d * 1.01 * Math.pow(q1 / Math.sqrt(G * Math.pow(d, 5)), 0.506);
  return Math.min(0.96 * d, yc);
}

function weirOrificeFlow1D(hUp, hDn, crest) {
  const du = hUp - crest;
  if (du <= 1e-4) return 0.0;
  const dd = Math.max(0.0, hDn - crest);
  const dh = Math.max(0.0, hUp - Math.max(crest, hDn));
  let qWeir = 1.7 * 3.14 * Math.pow(du, 1.5);
  if (dd > 0.0 && du > 1e-5) {
    const ratio = Math.min(0.999, dd / du);
    qWeir *= Math.pow(Math.max(0.0, 1.0 - Math.pow(ratio, 1.5)), 0.385);
  }
  const qOrif = 0.6 * 0.8 * Math.sqrt(2.0 * G * dh);
  return qWeir < qOrif ? qWeir : qOrif;
}

function buildAutoRepaired1DNetwork(csdiPipes, grid, active, isOcean, isRural, tideMpd) {
  const { nx, ny, dx, dy, bounds, z } = grid;
  const [west, south, east, north] = bounds;
  const nCells = nx * ny;
  const cellArea = dx * dy;
  const midLatRad = (((south + north) * 0.5) * Math.PI) / 180.0;
  const mPerLon = 111320.0 * Math.cos(midLatRad);
  const mPerLat = 110740.0;

  const nodeMap = new Map();
  const nodeLon = [];
  const nodeLat = [];
  const nodeR = [];
  const nodeC = [];
  const nodeCell = [];
  const nodeGL = [];
  const nodeKnownIlSum = [];
  const nodeKnownIlCnt = [];
  const nodeMaxW = [];
  const nodeMaxH = [];
  const nodeMaxCells = [];
  const nodeIs2D = [];

  const getOrAddNode = (lon, lat) => {
    const key = `${Math.round(lon * 50000)}_${Math.round(lat * 50000)}`;
    const existing = nodeMap.get(key);
    if (existing !== undefined) return existing;
    const ni = nodeLon.length;
    nodeMap.set(key, ni);
    nodeLon.push(lon);
    nodeLat.push(lat);

    const c0 = Math.min(nx - 1, Math.max(0, Math.floor(((lon - west) / (east - west)) * nx)));
    const r0 = Math.min(ny - 1, Math.max(0, Math.floor(((north - lat) / (north - south)) * ny)));
    let cellIdx = -1;
    let gl = z[r0 * nx + c0];
    if (active[r0 * nx + c0]) {
      cellIdx = r0 * nx + c0;
    } else {
      for (let rad = 1; rad <= 2 && cellIdx < 0; rad++) {
        for (let dr = -rad; dr <= rad && cellIdx < 0; dr++) {
          for (let dc = -rad; dc <= rad; dc++) {
            const rr = r0 + dr, cc = c0 + dc;
            if (rr >= 0 && rr < ny && cc >= 0 && cc < nx) {
              const idx = rr * nx + cc;
              if (active[idx]) {
                cellIdx = idx;
                gl = z[idx];
                break;
              }
            }
          }
        }
      }
    }
    if (!Number.isFinite(gl) || gl < -5.0) gl = 1.5;

    nodeR.push(r0);
    nodeC.push(c0);
    nodeCell.push(cellIdx);
    nodeGL.push(gl);
    nodeKnownIlSum.push(0.0);
    nodeKnownIlCnt.push(0);
    nodeMaxW.push(0.45);
    nodeMaxH.push(0.45);
    nodeMaxCells.push(1);
    nodeIs2D.push(cellIdx >= 0 ? 1 : 0);
    return ni;
  };

  const links = [];
  for (let i = 0; i < csdiPipes.length; i++) {
    const p = csdiPipes[i];
    if (!p || !Array.isArray(p.coords) || p.coords.length < 2) continue;
    const c0 = p.coords[0];
    const cEnd = p.coords[p.coords.length - 1];
    const usIdx = getOrAddNode(c0[0], c0[1]);
    const dsIdx = getOrAddNode(cEnd[0], cEnd[1]);
    if (usIdx === dsIdx) continue;

    const wM = p.wMm > 0 ? Math.max(0.225, p.wMm / 1000.0) : 0.6;
    const hM = p.hMm > 0 ? Math.max(0.225, p.hMm / 1000.0) : wM;
    const isRect = p.kind === 2 || (p.hMm > 0 && Math.abs(p.hMm - p.wMm) > 50) ? 1 : 0;
    const cells = Math.max(1, Math.min(8, p.cells || 1));

    const geoLen = Math.hypot((cEnd[0] - c0[0]) * mPerLon, (cEnd[1] - c0[1]) * mPerLat);
    const lenM = Math.max(8.0, p.lenM > 1.0 ? p.lenM : geoLen);

    let usIl = p.usIl;
    let dsIl = p.dsIl;
    const usGl = nodeGL[usIdx];
    const dsGl = nodeGL[dsIdx];

    // Sign-flip sanity check (e.g. Tuen Mun audit caught SLH1000430.1: -2.48 vs +2.48)
    if (usIl !== null && dsIl !== null && usIl < -2.0 && dsIl > 0.0 && -usIl <= usGl - 0.3) {
      usIl = -usIl;
    }
    if (dsIl !== null && usIl !== null && dsIl < -2.0 && usIl > 0.0 && -dsIl <= dsGl - 0.3) {
      dsIl = -dsIl;
    }
    if (usIl !== null && (usIl < -6.0 || usIl > usGl - 0.25)) usIl = null;
    if (dsIl !== null && (dsIl < -6.0 || dsIl > dsGl - 0.25)) dsIl = null;

    if (usIl !== null) {
      nodeKnownIlSum[usIdx] += usIl;
      nodeKnownIlCnt[usIdx]++;
    }
    if (dsIl !== null) {
      nodeKnownIlSum[dsIdx] += dsIl;
      nodeKnownIlCnt[dsIdx]++;
    }

    if (wM > nodeMaxW[usIdx]) nodeMaxW[usIdx] = wM;
    if (wM > nodeMaxW[dsIdx]) nodeMaxW[dsIdx] = wM;
    if (hM > nodeMaxH[usIdx]) nodeMaxH[usIdx] = hM;
    if (hM > nodeMaxH[dsIdx]) nodeMaxH[dsIdx] = hM;
    if (cells > nodeMaxCells[usIdx]) nodeMaxCells[usIdx] = cells;
    if (cells > nodeMaxCells[dsIdx]) nodeMaxCells[dsIdx] = cells;

    links.push({
      usIdx,
      dsIdx,
      lenM,
      wM,
      hM,
      isRect,
      cells,
      kind: p.kind,
      fid: p.fid || "",
      coords: p.coords
    });
  }

  const nNodes = nodeLon.length;
  const nLinks = links.length;
  if (nNodes === 0 || nLinks === 0) {
    return { nNodes: 0, nConduits: 0, nBoxCulverts: 0 };
  }

  // CSR adjacency lists
  const inDeg = new Int32Array(nNodes);
  const outDeg = new Int32Array(nNodes);
  for (let li = 0; li < nLinks; li++) {
    outDeg[links[li].usIdx]++;
    inDeg[links[li].dsIdx]++;
  }
  const inHead = new Int32Array(nNodes + 1);
  const outHead = new Int32Array(nNodes + 1);
  for (let i = 0; i < nNodes; i++) {
    inHead[i + 1] = inHead[i] + inDeg[i];
    outHead[i + 1] = outHead[i] + outDeg[i];
  }
  const inLinks = new Int32Array(inHead[nNodes]);
  const outLinks = new Int32Array(outHead[nNodes]);
  const inCur = new Int32Array(inHead);
  const outCur = new Int32Array(outHead);
  for (let li = 0; li < nLinks; li++) {
    inLinks[inCur[links[li].dsIdx]++] = li;
    outLinks[outCur[links[li].usIdx]++] = li;
  }

  // Node invert seeding & BFS topological interpolation
  const inv = new Float64Array(nNodes);
  const ilSrc = new Uint8Array(nNodes); // 2=known, 1=interp, 0=est
  let nKnownIl = 0;
  for (let i = 0; i < nNodes; i++) {
    if (nodeKnownIlCnt[i] > 0) {
      inv[i] = nodeKnownIlSum[i] / nodeKnownIlCnt[i];
      ilSrc[i] = 2;
      nKnownIl++;
    } else {
      inv[i] = NaN;
    }
  }

  // BFS from known nodes upstream/downstream to interpolate missing node inverts
  const upIl = new Float64Array(nNodes);
  const upDist = new Float64Array(nNodes);
  const dnIl = new Float64Array(nNodes);
  const dnDist = new Float64Array(nNodes);
  upIl.fill(NaN); upDist.fill(1e9);
  dnIl.fill(NaN); dnDist.fill(1e9);

  const qArr = new Int32Array(nNodes * 4);
  let qh = 0, qt = 0;
  for (let i = 0; i < nNodes; i++) {
    if (ilSrc[i] === 2) {
      upIl[i] = inv[i]; upDist[i] = 0.0;
      qArr[qt++] = i;
    }
  }
  while (qh < qt) {
    const u = qArr[qh++];
    const d0 = upDist[u];
    const s0 = outHead[u], s1 = outHead[u + 1];
    for (let k = s0; k < s1; k++) {
      const li = outLinks[k];
      const v = links[li].dsIdx;
      if (ilSrc[v] === 2) continue;
      const nd = d0 + links[li].lenM;
      if (nd < upDist[v] && qt < qArr.length) {
        upDist[v] = nd;
        upIl[v] = upIl[u];
        qArr[qt++] = v;
      }
    }
  }
  qh = 0; qt = 0;
  for (let i = 0; i < nNodes; i++) {
    if (ilSrc[i] === 2) {
      dnIl[i] = inv[i]; dnDist[i] = 0.0;
      qArr[qt++] = i;
    }
  }
  while (qh < qt) {
    const v = qArr[qh++];
    const d0 = dnDist[v];
    const s0 = inHead[v], s1 = inHead[v + 1];
    for (let k = s0; k < s1; k++) {
      const li = inLinks[k];
      const u = links[li].usIdx;
      if (ilSrc[u] === 2) continue;
      const nd = d0 + links[li].lenM;
      if (nd < dnDist[u] && qt < qArr.length) {
        dnDist[u] = nd;
        dnIl[u] = dnIl[v];
        qArr[qt++] = u;
      }
    }
  }

  let nInterpIl = 0;
  let nEstIl = 0;
  for (let i = 0; i < nNodes; i++) {
    if (ilSrc[i] === 2) continue;
    const hasU = Number.isFinite(upIl[i]);
    const hasD = Number.isFinite(dnIl[i]);
    if (hasU && hasD) {
      const wt = upDist[i] / Math.max(1.0, upDist[i] + dnDist[i]);
      const val = upIl[i] * (1.0 - wt) + dnIl[i] * wt;
      inv[i] = Math.min(nodeGL[i] - 0.3, Math.max(-5.5, val));
      ilSrc[i] = 1;
      nInterpIl++;
    } else if (hasU) {
      const val = upIl[i] - Math.min(1.5, 0.002 * upDist[i]);
      inv[i] = Math.min(nodeGL[i] - 0.3, Math.max(-5.5, val));
      ilSrc[i] = 1;
      nInterpIl++;
    } else if (hasD) {
      const val = dnIl[i] + Math.min(2.0, 0.002 * dnDist[i]);
      inv[i] = Math.min(nodeGL[i] - 0.3, Math.max(-5.5, val));
      ilSrc[i] = 1;
      nInterpIl++;
    } else {
      const cover = Math.max(1.2, nodeMaxH[i] + 0.8);
      inv[i] = Math.max(-3.0, nodeGL[i] - cover);
      ilSrc[i] = 0;
      nEstIl++;
    }
  }

  // 3 monotonicity passes ensuring downstream invert <= upstream invert - 0.0005*L
  for (let pass = 0; pass < 3; pass++) {
    for (let li = 0; li < nLinks; li++) {
      const u = links[li].usIdx, v = links[li].dsIdx;
      const maxDs = inv[u] - 0.0005 * links[li].lenM;
      if (inv[v] > maxDs) inv[v] = Math.max(-6.0, maxDs);
    }
  }

  // Outfall classification (2=coastal, 1=domain perimeter free/tidal outfall, 0=internal)
  const outfallType = new Uint8Array(nNodes);
  const outfallHead = new Float64Array(nNodes);
  const is2D = new Uint8Array(nNodes);
  const chamberArea = new Float64Array(nNodes);
  const perimMarginLon = 45.0 / Math.max(1000.0, mPerLon);
  const perimMarginLat = 45.0 / mPerLat;
  let nOutfalls = 0;
  let nCoastalOutfalls = 0;

  const isNearOcean = (r0, c0, maxRad) => {
    for (let dr = -maxRad; dr <= maxRad; dr++) {
      const rr = r0 + dr;
      if (rr < 0 || rr >= ny) continue;
      for (let dc = -maxRad; dc <= maxRad; dc++) {
        const cc = c0 + dc;
        if (cc < 0 || cc >= nx) continue;
        if (isOcean[rr * nx + cc]) return true;
      }
    }
    return false;
  };

  for (let i = 0; i < nNodes; i++) {
    chamberArea[i] = Math.max(2.0, Math.min(25.0, 2.5 * nodeMaxW[i] * nodeMaxCells[i]));
    is2D[i] = nodeIs2D[i];
    if (outDeg[i] === 0) {
      const nearSea = isNearOcean(nodeR[i], nodeC[i], 8);
      const nearEdge =
        nodeLon[i] <= west + perimMarginLon ||
        nodeLon[i] >= east - perimMarginLon ||
        nodeLat[i] <= south + perimMarginLat ||
        nodeLat[i] >= north - perimMarginLat;
      if (nearSea || (nodeGL[i] <= Math.max(tideMpd + 0.8, 2.2) && isNearOcean(nodeR[i], nodeC[i], 14))) {
        outfallType[i] = 2;
        outfallHead[i] = Math.max(inv[i], tideMpd);
        is2D[i] = 0;
        nOutfalls++;
        nCoastalOutfalls++;
      } else if (nearEdge) {
        outfallType[i] = 1;
        outfallHead[i] =
          inv[i] < tideMpd - 0.1 && nodeGL[i] <= tideMpd + 1.8
            ? Math.max(inv[i], tideMpd)
            : inv[i] + 0.35 * nodeMaxH[i];
        is2D[i] = 0;
        nOutfalls++;
      } else if (isOcean[nodeR[i] * nx + nodeC[i]]) {
        outfallType[i] = 2;
        outfallHead[i] = Math.max(inv[i], tideMpd);
        is2D[i] = 0;
        nOutfalls++;
        nCoastalOutfalls++;
      }
    }
  }

  // Assign urban cells within 150m of a non-outfall manhole to 1D subcatchment (zero double counting)
  const bucketSize = 10; // ~130m buckets
  const bCols = Math.ceil(nx / bucketSize);
  const bRows = Math.ceil(ny / bucketSize);
  const buckets = new Array(bCols * bRows);
  for (let i = 0; i < nNodes; i++) {
    if (outfallType[i] > 0) continue;
    const br = Math.min(bRows - 1, (nodeR[i] / bucketSize) | 0);
    const bc = Math.min(bCols - 1, (nodeC[i] / bucketSize) | 0);
    const bi = br * bCols + bc;
    if (!buckets[bi]) buckets[bi] = [];
    buckets[bi].push(i);
  }

  const urbanTo1D = new Uint8Array(nCells);
  const subAreaM2 = new Float64Array(nNodes);
  let urbanTotal = 0;
  let urbanPiped = 0;
  const maxDist2 = 150.0 * 150.0;

  for (let r = 0; r < ny; r++) {
    const br0 = (r / bucketSize) | 0;
    const cOff = r * nx;
    for (let c = 0; c < nx; c++) {
      const idx = cOff + c;
      if (!active[idx] || isRural[idx]) continue;
      urbanTotal++;
      const bc0 = (c / bucketSize) | 0;
      let bestNi = -1;
      let bestD2 = maxDist2;
      for (let dbr = -1; dbr <= 1; dbr++) {
        const br = br0 + dbr;
        if (br < 0 || br >= bRows) continue;
        for (let dbc = -1; dbc <= 1; dbc++) {
          const bc = bc0 + dbc;
          if (bc < 0 || bc >= bCols) continue;
          const list = buckets[br * bCols + bc];
          if (!list) continue;
          for (let k = 0; k < list.length; k++) {
            const ni = list[k];
            const ddx = (c - nodeC[ni]) * dx;
            const ddy = (r - nodeR[ni]) * dy;
            const d2 = ddx * ddx + ddy * ddy;
            if (d2 < bestD2) {
              bestD2 = d2;
              bestNi = ni;
            }
          }
        }
      }
      if (bestNi >= 0) {
        urbanTo1D[idx] = 1;
        subAreaM2[bestNi] += cellArea;
        urbanPiped++;
      }
    }
  }

  // Flat typed arrays for fast V8 JIT 1D stepping
  const lUs = new Int32Array(nLinks);
  const lDs = new Int32Array(nLinks);
  const lLen = new Float64Array(nLinks);
  const lW = new Float64Array(nLinks);
  const lH = new Float64Array(nLinks);
  const lCells = new Int32Array(nLinks);
  const lIsRect = new Uint8Array(nLinks);
  const lUsInv = new Float64Array(nLinks);
  const lDsInv = new Float64Array(nLinks);
  const lGrad = new Float64Array(nLinks);
  let nBoxCulverts = 0;
  for (let li = 0; li < nLinks; li++) {
    const lk = links[li];
    lUs[li] = lk.usIdx;
    lDs[li] = lk.dsIdx;
    lLen[li] = lk.lenM;
    lW[li] = lk.wM;
    lH[li] = lk.hM;
    lCells[li] = lk.cells;
    lIsRect[li] = lk.isRect;
    lUsInv[li] = inv[lk.usIdx];
    lDsInv[li] = inv[lk.dsIdx];
    lGrad[li] = (inv[lk.usIdx] - inv[lk.dsIdx]) / Math.max(lk.lenM, 1e-6);
    if (lk.kind === 2) nBoxCulverts++;
  }

  // Precompute active urban subcatchment nodes
  const subNodeIdx = [];
  for (let i = 0; i < nNodes; i++) {
    if (subAreaM2[i] > 0.0) subNodeIdx.push(i);
  }

  return {
    nNodes,
    nConduits: nLinks,
    nBoxCulverts,
    nOutfalls,
    nCoastalOutfalls,
    nKnownIl,
    nInterpIl,
    nEstIl,
    pipedUrbanPct: urbanTotal > 0 ? Math.round((urbanPiped / urbanTotal) * 100) : 0,
    nodeLon: Float64Array.from(nodeLon),
    nodeLat: Float64Array.from(nodeLat),
    nodeCell: Int32Array.from(nodeCell),
    nodeGL: Float64Array.from(nodeGL),
    inv,
    ilSrc,
    chamberArea,
    is2D,
    outfallType,
    outfallHead,
    inHead,
    inLinks,
    outHead,
    outLinks,
    lUs,
    lDs,
    lLen,
    lW,
    lH,
    lCells,
    lIsRect,
    lUsInv,
    lDsInv,
    lGrad,
    linksMeta: links,
    urbanTo1D,
    subNodeIdx: Int32Array.from(subNodeIdx),
    subAreaM2
  };
}

function runSimulation({ requestId, lat, lng, mode, rainMmHr, drainMmHr, tideMpd, grid, csdiPipes = null, defences = null }) {
  const { nx, ny, dx, dy, bounds, z, isOcean, buildingMask } = grid;
  const nCells = nx * ny;
  const cellArea = dx * dy;
  const [west, south, east, north] = bounds;

  // Determine active domain mask (excluding ocean & solid building footprints)
  const active = new Uint8Array(nCells);
  let buildingCellsBlocked = 0;
  if (mode === "catchment" && lastTrace && d8) {
    // Active cells = upstream catchment + downstream corridor (wider +-2 cells along major river trunks acc >= 200)
    const corMask = new Uint8Array(d8.w * d8.h);
    for (let i = 0; i < corMask.length; i++) corMask[i] = lastTrace.upMask[i];
    for (const pIdx of lastTrace.pathIndices) {
      corMask[pIdx] = 1;
      if (d8.acc[pIdx] >= 200) {
        const px0 = pIdx % d8.w, py0 = (pIdx / d8.w) | 0;
        for (let oy = -2; oy <= 2; oy++) {
          const yy = py0 + oy;
          if (yy < 0 || yy >= d8.h) continue;
          for (let ox = -2; ox <= 2; ox++) {
            const xx = px0 + ox;
            if (xx >= 0 && xx < d8.w && d8.validLand[yy * d8.w + xx]) corMask[yy * d8.w + xx] = 1;
          }
        }
      }
    }

    for (let r = 0; r < ny; r++) {
      const cLat = north - ((r + 0.5) / ny) * (north - south);
      const py = latToPy(cLat, d8.h, d8.bounds);
      for (let c = 0; c < nx; c++) {
        const idx = r * nx + c;
        if (isOcean[idx]) continue;
        if (buildingMask && buildingMask[idx]) {
          buildingCellsBlocked++;
          continue;
        }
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
      if (isOcean[i]) continue;
      if (buildingMask && buildingMask[i]) {
        buildingCellsBlocked++;
        continue;
      }
      active[i] = 1;
    }
  }

  // Prune enclosed building courtyards/pits unreachable from perimeter or coast
  // Prevents trapped single-cell pockets from piling tributary/surcharge water to 20m+ and collapsing CFL dt
  if (buildingCellsBlocked > 0) {
    const reach = new Uint8Array(nCells);
    const bfsOpen = new Int32Array(nCells);
    let rqh = 0, rqt = 0;
    for (let r = 0; r < ny; r++) {
      const rOff = r * nx;
      for (let c = 0; c < nx; c++) {
        const i = rOff + c;
        if (!active[i] || reach[i]) continue;
        const onPerim = r === 0 || r === ny - 1 || c === 0 || c === nx - 1;
        const nearSea =
          (c > 0 && isOcean[i - 1]) ||
          (c + 1 < nx && isOcean[i + 1]) ||
          (r > 0 && isOcean[i - nx]) ||
          (r + 1 < ny && isOcean[i + nx]);
        if (onPerim || nearSea) {
          reach[i] = 1;
          bfsOpen[rqt++] = i;
        }
      }
    }
    while (rqh < rqt) {
      const cur = bfsOpen[rqh++];
      const rr = (cur / nx) | 0;
      const cc = cur % nx;
      if (cc > 0) {
        const nb = cur - 1;
        if (active[nb] && !reach[nb]) { reach[nb] = 1; bfsOpen[rqt++] = nb; }
      }
      if (cc + 1 < nx) {
        const nb = cur + 1;
        if (active[nb] && !reach[nb]) { reach[nb] = 1; bfsOpen[rqt++] = nb; }
      }
      if (rr > 0) {
        const nb = cur - nx;
        if (active[nb] && !reach[nb]) { reach[nb] = 1; bfsOpen[rqt++] = nb; }
      }
      if (rr + 1 < ny) {
        const nb = cur + nx;
        if (active[nb] && !reach[nb]) { reach[nb] = 1; bfsOpen[rqt++] = nb; }
      }
    }
    for (let i = 0; i < nCells; i++) {
      if (active[i] && !reach[i]) active[i] = 0;
    }
  }

  // Locate clicked cell; if click lands inside a building footprint, read street cells right outside
  const ptCol = Math.min(nx - 1, Math.max(0, Math.floor(((lng - west) / (east - west)) * nx)));
  const ptRow = Math.min(ny - 1, Math.max(0, Math.floor(((north - lat) / (north - south)) * ny)));
  const ptIdx = ptRow * nx + ptCol;
  const isPtBldg = Boolean(buildingMask && buildingMask[ptIdx]);
  if (!isOcean[ptIdx] && !isPtBldg) active[ptIdx] = 1;

  const ptReadIndices = [];
  if (active[ptIdx]) {
    ptReadIndices.push(ptIdx);
  } else {
    for (let rad = 1; rad <= 2 && ptReadIndices.length === 0; rad++) {
      for (let dr = -rad; dr <= rad; dr++) {
        for (let dc = -rad; dc <= rad; dc++) {
          const rr = ptRow + dr, cc = ptCol + dc;
          if (rr >= 0 && rr < ny && cc >= 0 && cc < nx) {
            const ni = rr * nx + cc;
            if (active[ni]) ptReadIndices.push(ni);
          }
        }
      }
    }
    if (ptReadIndices.length === 0) ptReadIndices.push(ptIdx);
  }

  // Unified External Inflow & Downstream River Confluence Detector (works in BOTH local & catchment modes)
  const externalInflows = [];
  let externalTribCount = 0;
  let externalTribAreaM2 = 0.0;
  if (d8 && lastTrace) {
    const dw = d8.w, dh = d8.h;
    const domainLod1Mask = new Uint8Array(dw * dh);
    for (let r = 0; r < ny; r++) {
      const cLat = north - ((r + 0.5) / ny) * (north - south);
      const py = latToPy(cLat, dh, d8.bounds);
      const rOff = r * nx;
      for (let c = 0; c < nx; c++) {
        if (!active[rOff + c]) continue;
        const cLng = west + ((c + 0.5) / nx) * (east - west);
        const px = lngToPx(cLng, dw, d8.bounds);
        domainLod1Mask[py * dw + px] = 1;
      }
    }

    const portalMap = new Map();
    for (let cIdx = 0; cIdx < dw * dh; cIdx++) {
      if (!domainLod1Mask[cIdx]) continue;
      const s0 = d8.upHead[cIdx];
      const s1 = d8.upHead[cIdx + 1];
      for (let k = s0; k < s1; k++) {
        const uIdx = d8.upNodes[k];
        if (domainLod1Mask[uIdx]) continue;
        const isUpHead = Boolean(lastTrace.upMask[uIdx]);
        const minAcc = isUpHead ? 5 : 20;
        if (d8.acc[uIdx] >= minAcc) {
          const pKey = `${uIdx}_${cIdx}`;
          if (!portalMap.has(pKey)) portalMap.set(pKey, { uIdx, cIdx, acc: d8.acc[uIdx], isUpHead });
        }
      }
    }
    const candidates = Array.from(portalMap.values()).sort((a, b) => b.acc - a.acc);
    const visitedExt = new Uint8Array(dw * dh);
    const bfsQ = new Int32Array(250000);

    for (let ci = 0; ci < candidates.length && externalInflows.length < 16; ci++) {
      const { uIdx, cIdx, isUpHead } = candidates[ci];
      if (visitedExt[uIdx]) continue;

      let qh = 0, qt = 0;
      visitedExt[uIdx] = 1;
      bfsQ[qt++] = uIdx;
      let extRurCnt = 0, slpSum = 0.0, slpCnt = 0;
      let mnX = dw, mxX = 0, mnY = dh, mxY = 0;

      while (qh < qt && qt < bfsQ.length) {
        const cur = bfsQ[qh++];
        const ux = cur % dw, uy = (cur / dw) | 0;
        if (ux < mnX) mnX = ux;
        if (ux > mxX) mxX = ux;
        if (uy < mnY) mnY = uy;
        if (uy > mxY) mxY = uy;
        const rr = d8.rec[cur];
        let lSlp = 0.0;
        if (rr >= 0) {
          const rx = rr % dw, ry = (rr / dw) | 0;
          const dist = Math.hypot((rx - ux) * d8.dxM, (ry - uy) * d8.dyM);
          if (dist > 0) {
            lSlp = Math.max(0.0, (d8.elev[cur] - d8.elev[rr]) / dist);
            slpSum += Math.max(0.001, lSlp);
            slpCnt++;
          }
        }
        if (d8.elev[cur] >= 25.0 || lSlp >= 0.10) extRurCnt++;

        const s0 = d8.upHead[cur];
        const s1 = d8.upHead[cur + 1];
        for (let k = s0; k < s1; k++) {
          const nu = d8.upNodes[k];
          if (!domainLod1Mask[nu] && !visitedExt[nu] && qt < bfsQ.length) {
            visitedExt[nu] = 1;
            bfsQ[qt++] = nu;
          }
        }
      }

      if (qt < 5) continue;

      // Map receiving LOD1 cell cIdx to nearest active cell on the 2D simulation grid
      const cLng = pxToLng(cIdx % dw, dw, d8.bounds);
      const cLat = pyToLat((cIdx / dw) | 0, dh, d8.bounds);
      const ec0 = Math.min(nx - 1, Math.max(0, Math.floor(((cLng - west) / (east - west)) * nx)));
      const er0 = Math.min(ny - 1, Math.max(0, Math.floor(((north - cLat) / (north - south)) * ny)));
      let gridIdx = -1;
      for (let rad = 0; rad <= 3 && gridIdx < 0; rad++) {
        for (let dr = -rad; dr <= rad && gridIdx < 0; dr++) {
          for (let dc = -rad; dc <= rad; dc++) {
            const rr = er0 + dr, cc = ec0 + dc;
            if (rr >= 0 && rr < ny && cc >= 0 && cc < nx && active[rr * nx + cc]) {
              gridIdx = rr * nx + cc;
              break;
            }
          }
        }
      }
      if (gridIdx < 0) continue;

      const areaM2 = qt * d8.cellAreaM2;
      const rFrac = extRurCnt / qt;
      const areaUrbM2 = areaM2 * (1.0 - rFrac);
      const areaRurM2 = areaM2 * rFrac;
      const meanSlp = slpCnt > 0 ? slpSum / slpCnt : 0.03;
      const approxLenM = Math.max(150.0, Math.hypot((mxX - mnX + 1) * d8.dxM, (mxY - mnY + 1) * d8.dyM));
      const tcUrbMin = Math.min(90.0, Math.max(6.0, 0.0195 * Math.pow(approxLenM, 0.77) * Math.pow(Math.max(meanSlp, 0.002), -0.385)));
      const tcRurMin = bransbyWilliamsTcMin(Math.max(areaRurM2 / 1e4, 0.1), approxLenM, meanSlp);
      const isDownstreamConf = isUpHead ? 0 : 1;
      if (isDownstreamConf) {
        externalTribCount++;
        externalTribAreaM2 += areaM2;
      }
      const gridIndices = [gridIdx];
      const gr0 = (gridIdx / nx) | 0;
      const gc0 = gridIdx % nx;
      const nOffs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
      for (let oi = 0; oi < nOffs.length && gridIndices.length < 5; oi++) {
        const rr = gr0 + nOffs[oi][0];
        const cc = gc0 + nOffs[oi][1];
        if (rr >= 0 && rr < ny && cc >= 0 && cc < nx) {
          const ni = rr * nx + cc;
          if (active[ni]) gridIndices.push(ni);
        }
      }
      externalInflows.push({
        gridIdx,
        gridIndices,
        areaUrbM2,
        areaRurM2,
        kUrb: Math.max(tcUrbMin * 30.0, 120.0),
        kRur: Math.max(tcRurMin * 30.0, 180.0),
        s1u: 0.0,
        s2u: 0.0,
        s1r: 0.0,
        s2r: 0.0
      });
    }
  }

  // Urban / Rural split classification & spatial Manning n per cell
  const isRural = new Uint8Array(nCells);
  const cellN = new Float32Array(nCells);
  let activeLandCount = 0;
  let ruralCount = 0;
  for (let r = 0; r < ny; r++) {
    const rm = Math.max(0, r - 1);
    const rp = Math.min(ny - 1, r + 1);
    const distY = Math.max(dy, (rp - rm) * dy);
    for (let c = 0; c < nx; c++) {
      const i = r * nx + c;
      const cm = Math.max(0, c - 1);
      const cp = Math.min(nx - 1, c + 1);
      const distX = Math.max(dx, (cp - cm) * dx);
      const gx = (z[r * nx + cp] - z[r * nx + cm]) / distX;
      const gy = (z[rp * nx + c] - z[rm * nx + c]) / distY;
      const slp = Math.hypot(gx, gy);
      const rur = z[i] >= 25.0 || slp >= 0.10 ? 1 : 0;
      isRural[i] = rur;
      cellN[i] = rur ? 0.070 : 0.025;
      if (active[i]) {
        activeLandCount++;
        if (rur) ruralCount++;
      }
    }
  }
  const urbanCount = activeLandCount - ruralCount;
  const ruralCellPct = activeLandCount > 0 ? (ruralCount / activeLandCount) * 100.0 : 0.0;

  // Optional Pro 1D-2D CSDI Coupled Pipe Network
  let net1d = null;
  let pipe1dEmpty = false;
  if (mode === "pro1d2d") {
    if (Array.isArray(csdiPipes) && csdiPipes.length > 0) {
      const built = buildAutoRepaired1DNetwork(csdiPipes, grid, active, isOcean, isRural, tideMpd);
      if (built.nConduits > 0) {
        net1d = built;
      } else {
        pipe1dEmpty = true;
      }
    } else {
      pipe1dEmpty = true;
    }
  }
  let unpipedUrbanCount = urbanCount;
  if (net1d) {
    unpipedUrbanCount = 0;
    for (let i = 0; i < nCells; i++) {
      if (active[i] && !isRural[i] && !net1d.urbanTo1D[i]) unpipedUrbanCount++;
    }
  }

  const upRunoffCoeff = 0.85;
  const upInitLossMm = 1.0;
  let cumRainMm = 0.0;

  // Operational DSD Stormwater Storage Tanks & Pumping Stations intersecting the simulation domain
  const activeDefences = [];
  let volDefenceOutM3 = 0.0;
  if (Array.isArray(defences) && defences.length > 0) {
    const midLatRad = (((south + north) * 0.5) * Math.PI) / 180.0;
    const mPerLon = 111320.0 * Math.cos(midLatRad);
    const mPerLat = 110740.0;
    for (let di = 0; di < defences.length; di++) {
      const df = defences[di];
      if (!df || (df.status !== "operational" && !df.allowPlanned)) continue;
      const cap = Math.max(0, Number(df.capacity_m3) || 0);
      const pump = Math.max(0, Number(df.pump_m3s) || 0);
      if (cap <= 0 && pump <= 0) continue;
      const fCol = Math.min(nx - 1, Math.max(0, Math.floor(((df.lng - west) / (east - west)) * nx)));
      const fRow = Math.min(ny - 1, Math.max(0, Math.floor(((north - df.lat) / (north - south)) * ny)));
      const radM = Math.max(250, Math.min(900, (Number(df.radius_m) || 600) * 0.45));
      const cands = [];
      for (let r = 0; r < ny; r++) {
        const cLat = north - ((r + 0.5) / ny) * (north - south);
        const dyM = (cLat - df.lat) * mPerLat;
        if (Math.abs(dyM) > radM) continue;
        const rOff = r * nx;
        for (let c = 0; c < nx; c++) {
          const i = rOff + c;
          if (!active[i] || isRural[i]) continue;
          const cLng = west + ((c + 0.5) / nx) * (east - west);
          const dxM = (cLng - df.lng) * mPerLon;
          const d2 = dxM * dxM + dyM * dyM;
          if (d2 <= radM * radM) cands.push({ i, z: z[i], d2 });
        }
      }
      if (cands.length === 0) {
        // Fallback nearest active urban cell to (fRow, fCol)
        let bestI = -1, bestD2 = Infinity;
        for (let r = Math.max(0, fRow - 12); r < Math.min(ny, fRow + 13); r++) {
          for (let c = Math.max(0, fCol - 12); c < Math.min(nx, fCol + 13); c++) {
            const i = r * nx + c;
            if (!active[i]) continue;
            const d2 = (r - fRow) * (r - fRow) + (c - fCol) * (c - fCol);
            if (d2 < bestD2) { bestD2 = d2; bestI = i; }
          }
        }
        if (bestI >= 0) cands.push({ i: bestI, z: z[bestI], d2: 0 });
      }
      if (cands.length === 0) continue;
      cands.sort((a, b) => a.z - b.z);
      const intakeCells = cands.slice(0, 16).map((x) => x.i);
      activeDefences.push({
        id: df.id,
        name_tc: df.name_tc || df.id,
        name_en: df.name_en || df.id,
        status: df.status || "operational",
        year: df.year || null,
        capacityM3: cap,
        pumpM3s: pump,
        storedM3: 0.0,
        pumpedM3: 0.0,
        intakeRateM3s: cap > 0 ? cap / 1800.0 : 0.0,
        intakeCells
      });
    }
  }

  // Staggered 2D arrays
  const h = new Float64Array(nCells);
  const qx = new Float64Array(ny * (nx + 1)); // row * (nx+1) + col
  const qy = new Float64Array((ny + 1) * nx); // row * nx + col
  const maxH = new Float64Array(nCells);
  const maxSpd = new Float64Array(nCells);
  const maxHaz = new Float64Array(nCells);

  const actX = new Uint8Array(ny * (nx + 1));
  const seaFaceX = new Uint8Array(ny * (nx + 1)); // 1: land->ocean (+x), 2: ocean->land (-x)
  const n2x = new Float32Array(ny * (nx + 1));
  for (let r = 0; r < ny; r++) {
    for (let c = 1; c < nx; c++) {
      const iL = r * nx + (c - 1);
      const iR = r * nx + c;
      const f = r * (nx + 1) + c;
      if (active[iL] && active[iR]) {
        actX[f] = 1;
        const nm = 0.5 * (cellN[iL] + cellN[iR]);
        n2x[f] = nm * nm;
      } else if (active[iL] && isOcean[iR]) seaFaceX[f] = 1;
      else if (isOcean[iL] && active[iR]) seaFaceX[f] = 2;
    }
  }

  const actY = new Uint8Array((ny + 1) * nx);
  const seaFaceY = new Uint8Array((ny + 1) * nx); // 1: land->ocean (+y), 2: ocean->land (-y)
  const n2y = new Float32Array((ny + 1) * nx);
  for (let r = 1; r < ny; r++) {
    for (let c = 0; c < nx; c++) {
      const iT = (r - 1) * nx + c;
      const iB = r * nx + c;
      const f = r * nx + c;
      if (active[iT] && active[iB]) {
        actY[f] = 1;
        const nm = 0.5 * (cellN[iT] + cellN[iB]);
        n2y[f] = nm * nm;
      } else if (active[iT] && isOcean[iB]) seaFaceY[f] = 1;
      else if (isOcean[iT] && active[iB]) seaFaceY[f] = 2;
    }
  }

  const hMin = 0.002;
  const cfl = 0.60;
  const minDxDy = Math.min(dx, dy);
  const cbOut = 0.5 * Math.sqrt(G);
  const cbIn = 0.45 * Math.sqrt(G);
  const durationS = 90 * 60; // 90 min storm + recession
  const frameIntervalS = 5 * 60; // 18 frames
  const ruralCn = 72.0;
  const ruralIaRatio = 0.05;

  let volRainInM3 = 0.0;
  let volInfiltratedM3 = 0.0;
  let volUpInM3 = 0.0;
  let volCoastalInM3 = 0.0;
  let volBoundOutM3 = 0.0;

  const timesMin = [];
  const rainSeries = [];
  const upInflowSeries = [];
  const pointDepthSeries = [];
  const domainMaxDepthSeries = [];
  const frames = [];

  let storageStartM3 = 0.0;
  let storageStart1DM3 = 0.0;
  let hMaxGlobal = 0.05;

  // 1D state arrays (allocated only in pro1d2d mode)
  let head1 = null, peakHead1 = null, q1 = null, newQ1 = null, adjTw1 = null;
  let peakQ1 = null, peakV1 = null, maxSurRatio1 = null;
  let vol12 = null, vol21 = null, qEx = null, runoffQ = null;
  let subS1 = null, subS2 = null;
  let vRunoff1D = 0.0, vOut1D = 0.0, peakQOut1D = 0.0, maxPipeV1D = 0.0;
  let lastSubCumMm = 0.0;
  const spU = new Float64Array(5);
  const spD = new Float64Array(5);
  const kRes1D = 2.0 / (5.0 * 60.0); // 2-stage linear reservoir, tc = 5 min
  const manningN1D = 0.015;
  const kEff1D = 0.7; // K_us=0.5 + K_ds=0.2

  if (net1d) {
    const nN = net1d.nNodes;
    const nL = net1d.nConduits;
    head1 = new Float64Array(nN);
    peakHead1 = new Float64Array(nN);
    q1 = new Float64Array(nL);
    newQ1 = new Float64Array(nL);
    adjTw1 = new Float64Array(nN);
    peakQ1 = new Float64Array(nL);
    peakV1 = new Float64Array(nL);
    maxSurRatio1 = new Float64Array(nL);
    vol12 = new Float64Array(nN);
    vol21 = new Float64Array(nN);
    qEx = new Float64Array(nN);
    runoffQ = new Float64Array(nN);
    subS1 = new Float64Array(nN);
    subS2 = new Float64Array(nN);

    for (let ni = 0; ni < nN; ni++) {
      head1[ni] = net1d.outfallType[ni] > 0 ? net1d.outfallHead[ni] : net1d.inv[ni];
    }

    // Hydrostatic t=0 BFS back from coastal outfalls so pipes below tideMpd don't cause a surge shock
    if (tideMpd > 0.0) {
      const vis1 = new Uint8Array(nN);
      const qBfs = new Int32Array(nN);
      let bh = 0, bt = 0;
      for (let ni = 0; ni < nN; ni++) {
        if (net1d.outfallType[ni] === 2) {
          vis1[ni] = 1;
          qBfs[bt++] = ni;
        }
      }
      while (bh < bt) {
        const v = qBfs[bh++];
        const s0 = net1d.inHead[v], s1 = net1d.inHead[v + 1];
        for (let k = s0; k < s1; k++) {
          const u = net1d.lUs[net1d.inLinks[k]];
          if (!vis1[u] && net1d.inv[u] < tideMpd - 0.02) {
            vis1[u] = 1;
            head1[u] = Math.max(net1d.inv[u], tideMpd);
            qBfs[bt++] = u;
          }
        }
      }
    }
    for (let ni = 0; ni < nN; ni++) {
      peakHead1[ni] = head1[ni];
      if (net1d.outfallType[ni] === 0) {
        storageStart1DM3 += net1d.chamberArea[ni] * Math.max(0.0, head1[ni] - net1d.inv[ni]);
      }
    }
    for (let li = 0; li < nL; li++) {
      const u = net1d.lUs[li], d = net1d.lDs[li];
      const du = Math.max(0.0, head1[u] - net1d.lUsInv[li]);
      const dd = Math.max(0.0, head1[d] - net1d.lDsInv[li]);
      sectionProps1D(net1d.lIsRect[li], net1d.lW[li], net1d.lH[li], net1d.lCells[li], du, spU);
      sectionProps1D(net1d.lIsRect[li], net1d.lW[li], net1d.lH[li], net1d.lCells[li], dd, spD);
      storageStart1DM3 += 0.5 * (spU[0] + spD[0]) * net1d.lLen[li];
    }
  }

  // Sea-connected hydrostatic coastal initialization (eliminates t=0 dry-bed surge velocity spike)
  if (tideMpd > 0.0) {
    const icVisited = new Uint8Array(nCells);
    const icQ = new Int32Array(nCells);
    let qh = 0, qt = 0;
    for (let r = 0; r < ny; r++) {
      const fxOff = r * (nx + 1);
      const cOff = r * nx;
      for (let c = 1; c < nx; c++) {
        const sf = seaFaceX[fxOff + c];
        if (!sf) continue;
        const iLand = sf === 1 ? cOff + c - 1 : cOff + c;
        if (!icVisited[iLand] && active[iLand] && z[iLand] < tideMpd - hMin) {
          icVisited[iLand] = 1;
          icQ[qt++] = iLand;
        }
      }
    }
    for (let r = 1; r < ny; r++) {
      const tOff = (r - 1) * nx;
      const bOff = r * nx;
      for (let c = 0; c < nx; c++) {
        const sf = seaFaceY[bOff + c];
        if (!sf) continue;
        const iLand = sf === 1 ? tOff + c : bOff + c;
        if (!icVisited[iLand] && active[iLand] && z[iLand] < tideMpd - hMin) {
          icVisited[iLand] = 1;
          icQ[qt++] = iLand;
        }
      }
    }
    while (qh < qt) {
      const idx = icQ[qh++];
      const h0 = tideMpd - z[idx];
      h[idx] = h0;
      storageStartM3 += h0 * cellArea;
      if (h0 > hMaxGlobal) hMaxGlobal = h0;
      const r = (idx / nx) | 0;
      const c = idx % nx;
      if (c > 0) {
        const nb = idx - 1;
        if (!icVisited[nb] && active[nb] && z[nb] < tideMpd - hMin) { icVisited[nb] = 1; icQ[qt++] = nb; }
      }
      if (c + 1 < nx) {
        const nb = idx + 1;
        if (!icVisited[nb] && active[nb] && z[nb] < tideMpd - hMin) { icVisited[nb] = 1; icQ[qt++] = nb; }
      }
      if (r > 0) {
        const nb = idx - nx;
        if (!icVisited[nb] && active[nb] && z[nb] < tideMpd - hMin) { icVisited[nb] = 1; icQ[qt++] = nb; }
      }
      if (r + 1 < ny) {
        const nb = idx + nx;
        if (!icVisited[nb] && active[nb] && z[nb] < tideMpd - hMin) { icVisited[nb] = 1; icQ[qt++] = nb; }
      }
    }
  }

  let tS = 0.0;
  let nextFrameT = frameIntervalS;
  const dtCouple1D = 3.0;
  let lastCoupleT = 0.0;
  let nextCoupleT = dtCouple1D;
  let lastProgressPct = -1;
  let stepCount = 0;
  const tWall0 = performance.now();

  while (tS < durationS - 1e-9) {
    // 1. Adaptive CFL timestep (cap wave depth at 6m so one hillside pit cannot stall whole domain)
    const cWave = Math.sqrt(G * Math.min(6.0, Math.max(hMaxGlobal, 0.05)));
    let dt = (cfl * minDxDy) / Math.max(cWave, 0.1);
    dt = Math.min(1.8, Math.max(0.05, dt));
    if (tS + dt > durationS) dt = durationS - tS;

    const dtHr = dt / 3600.0;
    const tMidMin = (tS + 0.5 * dt) / 60.0;
    const rawRainMmHr = designRainMmHr(tMidMin, rainMmHr);
    const prevCumMm = cumRainMm;
    const dRainMm = rawRainMmHr * dtHr;
    cumRainMm += dRainMm;

    // 1b. Per-cell rainfall loss: Urban (IL=1mm, PR=0.85 - drainMmHr) vs. Rural (SCS-CN=72, Ia=0.05S)
    // In pro1d2d mode, urban cells within 150m of a manhole route to 1D instead (zero double counting)
    if (rawRainMmHr > 0) {
      const excessUrbMm = Math.max(0.0, cumRainMm - upInitLossMm) - Math.max(0.0, prevCumMm - upInitLossMm);
      const urbRateMmHr = (excessUrbMm * upRunoffCoeff) / dtHr;
      const dhUrb = (Math.max(0.0, urbRateMmHr - drainMmHr) * 1e-3) * dtHr;

      const qRurPrev = scsCnRunoffMm(prevCumMm, ruralCn, ruralIaRatio);
      const qRurNew = scsCnRunoffMm(cumRainMm, ruralCn, ruralIaRatio);
      const dhRur = Math.max(0.0, qRurNew - qRurPrev) * 1e-3;

      if (dhUrb > 0 || dhRur > 0) {
        if (!net1d) {
          for (let i = 0; i < nCells; i++) {
            if (active[i]) h[i] += isRural[i] ? dhRur : dhUrb;
          }
          volRainInM3 += (urbanCount * dhUrb + ruralCount * dhRur) * cellArea;
        } else {
          const u1d = net1d.urbanTo1D;
          for (let i = 0; i < nCells; i++) {
            if (!active[i]) continue;
            if (isRural[i]) h[i] += dhRur;
            else if (!u1d[i]) h[i] += dhUrb;
          }
          volRainInM3 += (unpipedUrbanCount * dhUrb + ruralCount * dhRur) * cellArea;
        }
      }
      if (ruralCount > 0) {
        volInfiltratedM3 += ruralCount * cellArea * Math.max(0.0, dRainMm * 1e-3 - dhRur);
      }
    }

    // 2. Advance all external upstream & downstream river tributary routers (SCS-CN + Bransby-Williams)
    let qUpNow = 0.0;
    if (externalInflows.length > 0) {
      const excessUrbMm = Math.max(0.0, cumRainMm - upInitLossMm) - Math.max(0.0, prevCumMm - upInitLossMm);
      const qRurPrev = scsCnRunoffMm(prevCumMm, ruralCn, ruralIaRatio);
      const qRurNew = scsCnRunoffMm(cumRainMm, ruralCn, ruralIaRatio);
      const dRurM = Math.max(0.0, qRurNew - qRurPrev) * 1e-3;
      const dDrainRate = (drainMmHr * 0.35 * 1e-3) / 3600.0;

      for (let ti = 0; ti < externalInflows.length; ti++) {
        const tr = externalInflows[ti];
        const iUrb = Math.max(0.0, (excessUrbMm * 1e-3 * tr.areaUrbM2 * upRunoffCoeff) / dt - dDrainRate * tr.areaUrbM2);
        const q1u = (tr.s1u + iUrb * dt) / (tr.kUrb + dt);
        tr.s1u = Math.max(0.0, tr.s1u + (iUrb - q1u) * dt);
        const q2u = (tr.s2u + q1u * dt) / (tr.kUrb + dt);
        tr.s2u = Math.max(0.0, tr.s2u + (q1u - q2u) * dt);

        const iRur = (dRurM * tr.areaRurM2) / dt;
        const q1r = (tr.s1r + iRur * dt) / (tr.kRur + dt);
        tr.s1r = Math.max(0.0, tr.s1r + (iRur - q1r) * dt);
        const q2r = (tr.s2r + q1r * dt) / (tr.kRur + dt);
        tr.s2r = Math.max(0.0, tr.s2r + (q1r - q2r) * dt);

        const qTot = q2u + q2r;
        qUpNow += qTot;
        if (qTot > 0) {
          const dVol = qTot * dt;
          volUpInM3 += dVol;
          const gList = tr.gridIndices;
          const shareDh = dVol / (gList.length * cellArea);
          for (let gi = 0; gi < gList.length; gi++) {
            h[gList[gi]] += shareDh;
          }
        }
      }
    }

    // 3. X-direction face fluxes (Bates 2010 local inertial + bidirectional coastal surge)
    const xStride = nx + 1;
    const surgeRamp = 1.0;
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
            const denom = 1.0 + (G * dt * n2x[f] * Math.abs(qOld)) / (hflow * hflow * Math.cbrt(hflow));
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
          const zL = z[iLand];
          const hL = h[iLand];
          const etaL = zL + hL;
          const headOut = etaL - Math.max(zL, tideMpd);
          if (hL > hMin && headOut > hMin) {
            const qOut = cbOut * (headOut * Math.sqrt(headOut));
            qx[f] = sf === 1 ? qOut : -qOut;
          } else if (tideMpd > etaL + hMin && tideMpd > zL + hMin) {
            const dSea = tideMpd - zL;
            const dLnd = Math.max(0.0, etaL - zL);
            const subRatio = Math.min(0.999, dLnd / Math.max(dSea, 1e-4));
            const subm = Math.pow(Math.max(0.0, 1.0 - subRatio * Math.sqrt(subRatio)), 0.385);
            let qIn = cbIn * surgeRamp * (dSea * Math.sqrt(dSea)) * subm;
            const qCap = 0.8 * Math.min(dSea, 2.5) * Math.sqrt(G * Math.min(dSea, 2.5));
            if (qIn > qCap) qIn = qCap;
            qx[f] = sf === 1 ? -qIn : qIn;
          } else {
            qx[f] = 0.0;
          }
        } else {
          qx[f] = 0.0;
        }
      }
      // Perimeter X boundaries (respecting tideMpd tailwater so coastal surge does not leak out side walls)
      const leftIdx = cOff;
      const headL = z[leftIdx] + h[leftIdx] - Math.max(z[leftIdx], tideMpd);
      qx[fOff] = active[leftIdx] && h[leftIdx] > hMin && headL > hMin ? -cbOut * (headL * Math.sqrt(headL)) : 0.0;
      const rightIdx = cOff + nx - 1;
      const headR = z[rightIdx] + h[rightIdx] - Math.max(z[rightIdx], tideMpd);
      qx[fOff + nx] = active[rightIdx] && h[rightIdx] > hMin && headR > hMin ? cbOut * (headR * Math.sqrt(headR)) : 0.0;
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
            const denom = 1.0 + (G * dt * n2y[f] * Math.abs(qOld)) / (hflow * hflow * Math.cbrt(hflow));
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
          const zL = z[iLand];
          const hL = h[iLand];
          const etaL = zL + hL;
          const headOut = etaL - Math.max(zL, tideMpd);
          if (hL > hMin && headOut > hMin) {
            const qOut = cbOut * (headOut * Math.sqrt(headOut));
            qy[f] = sf === 1 ? qOut : -qOut;
          } else if (tideMpd > etaL + hMin && tideMpd > zL + hMin) {
            const dSea = tideMpd - zL;
            const dLnd = Math.max(0.0, etaL - zL);
            const subRatio = Math.min(0.999, dLnd / Math.max(dSea, 1e-4));
            const subm = Math.pow(Math.max(0.0, 1.0 - subRatio * Math.sqrt(subRatio)), 0.385);
            let qIn = cbIn * surgeRamp * (dSea * Math.sqrt(dSea)) * subm;
            const qCap = 0.8 * Math.min(dSea, 2.5) * Math.sqrt(G * Math.min(dSea, 2.5));
            if (qIn > qCap) qIn = qCap;
            qy[f] = sf === 1 ? -qIn : qIn;
          } else {
            qy[f] = 0.0;
          }
        } else {
          qy[f] = 0.0;
        }
      }
    }
    // Perimeter Y boundaries (respecting tideMpd tailwater)
    for (let c = 0; c < nx; c++) {
      const headT = z[c] + h[c] - Math.max(z[c], tideMpd);
      qy[c] = active[c] && h[c] > hMin && headT > hMin ? -cbOut * (headT * Math.sqrt(headT)) : 0.0;
      const botIdx = (ny - 1) * nx + c;
      const headB = z[botIdx] + h[botIdx] - Math.max(z[botIdx], tideMpd);
      qy[ny * nx + c] = active[botIdx] && h[botIdx] > hMin && headB > hMin ? cbOut * (headB * Math.sqrt(headB)) : 0.0;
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

    // 6. Track outflow & coastal surge inflow volumes, then update h & hazard
    for (let r = 0; r < ny; r++) {
      const fxOff = r * xStride;
      if (qx[fxOff] < 0) volBoundOutM3 += -qx[fxOff] * dy * dt;
      if (qx[fxOff + nx] > 0) volBoundOutM3 += qx[fxOff + nx] * dy * dt;
      for (let c = 1; c < nx; c++) {
        const sf = seaFaceX[fxOff + c];
        if (!sf) continue;
        const qv = qx[fxOff + c];
        if (sf === 1) {
          if (qv > 0) volBoundOutM3 += qv * dy * dt;
          else if (qv < 0) volCoastalInM3 += -qv * dy * dt;
        } else if (sf === 2) {
          if (qv < 0) volBoundOutM3 += -qv * dy * dt;
          else if (qv > 0) volCoastalInM3 += qv * dy * dt;
        }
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
        if (!sf) continue;
        const qv = qy[fyOff + c];
        if (sf === 1) {
          if (qv > 0) volBoundOutM3 += qv * dx * dt;
          else if (qv < 0) volCoastalInM3 += -qv * dx * dt;
        } else if (sf === 2) {
          if (qv < 0) volBoundOutM3 += -qv * dx * dt;
          else if (qv > 0) volCoastalInM3 += qv * dx * dt;
        }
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
        if (hi >= 0.03) {
          const hVel = Math.max(hi, 0.05);
          const u = 0.5 * (qx[fxOff + c] + qx[fxOff + c + 1]) / hVel;
          const v = 0.5 * (qy[fyTop + c] + qy[fyBot + c]) / hVel;
          const spd = Math.min(6.0, Math.hypot(u, v));
          if (spd > maxSpd[i]) maxSpd[i] = spd;
          const haz = hi * (spd + 0.5);
          if (haz > maxHaz[i]) maxHaz[i] = haz;
        }
      }
    }
    hMaxGlobal = Math.max(0.05, stepMaxH);

    // 6b. Operational DSD storage tanks (capacity-capped) & pumping stations (tide-independent)
    if (activeDefences.length > 0) {
      for (let di = 0; di < activeDefences.length; di++) {
        const df = activeDefences[di];
        const remCap = Math.max(0.0, df.capacityM3 - df.storedM3);
        const maxStore = df.capacityM3 > 0 ? Math.min(remCap, df.intakeRateM3s * dt) : 0.0;
        const maxPump = df.pumpM3s > 0 ? df.pumpM3s * dt : 0.0;
        const wantVol = maxStore + maxPump;
        if (wantVol <= 1e-6) continue;
        let availVol = 0.0;
        const cells = df.intakeCells;
        for (let ci = 0; ci < cells.length; ci++) {
          const idx = cells[ci];
          if (h[idx] > 0.03) availVol += (h[idx] - 0.03) * cellArea;
        }
        if (availVol <= 1e-6) continue;
        const takeVol = Math.min(wantVol, availVol * 0.7);
        const frac = takeVol / availVol;
        for (let ci = 0; ci < cells.length; ci++) {
          const idx = cells[ci];
          if (h[idx] > 0.03) {
            h[idx] -= (h[idx] - 0.03) * frac;
          }
        }
        const toStore = Math.min(maxStore, takeVol);
        const toPump = Math.max(0.0, takeVol - toStore);
        df.storedM3 += toStore;
        df.pumpedM3 += toPump;
        volDefenceOutM3 += takeVol;
      }
    }

    tS += dt;
    stepCount++;

    // 7. Coupled 1D Preissmann Slot dynamic-wave + bidirectional manhole exchange (every ~dtCouple1D = 3.0s)
    if (net1d && (tS >= nextCoupleT - 1e-9 || tS >= durationS - 1e-9)) {
      const dtC = tS - lastCoupleT;
      if (dtC > 1e-6) {
        lastCoupleT = tS;
        nextCoupleT = tS + dtCouple1D;
        const nN = net1d.nNodes;
        const nL = net1d.nConduits;

      // 7a. Advance 1D urban subcatchments (2-stage linear reservoir, tc = 5 min)
      const prevEff = Math.max(0.0, lastSubCumMm - upInitLossMm) * upRunoffCoeff;
      const curEff = Math.max(0.0, cumRainMm - upInitLossMm) * upRunoffCoeff;
      const dEffM = Math.max(0.0, curEff - prevEff) * 1e-3;
      lastSubCumMm = cumRainMm;

      runoffQ.fill(0.0);
      const subNodes = net1d.subNodeIdx;
      for (let si = 0; si < subNodes.length; si++) {
        const ni = subNodes[si];
        const f1 = (dEffM * net1d.subAreaM2[ni]) / dtC;
        const s1Out = kRes1D * subS1[ni];
        subS1[ni] = Math.max(0.0, subS1[ni] + (f1 - s1Out) * dtC);
        const s2Out = kRes1D * subS2[ni];
        subS2[ni] = Math.max(0.0, subS2[ni] + (s1Out - s2Out) * dtC);
        runoffQ[ni] = s2Out;
      }

      // 7b. Bidirectional 1D-2D manhole weir/orifice exchange
      qEx.fill(0.0);
      for (let ni = 0; ni < nN; ni++) {
        if (!net1d.is2D[ni]) continue;
        const ci = net1d.nodeCell[ni];
        if (ci < 0) continue;
        const h1d = head1[ni];
        const z2d = z[ci];
        const hd2d = h[ci];
        const h2d = z2d + hd2d;
        const crest = Math.max(net1d.nodeGL[ni], z2d);
        if (h1d > Math.max(crest, h2d) + 1e-4) {
          const qr = weirOrificeFlow1D(h1d, h2d, crest);
          const maxV = net1d.chamberArea[ni] * Math.max(0.0, h1d - Math.max(crest, h2d)) * 0.90;
          const vol = Math.min(qr * dtC, maxV);
          qEx[ni] = vol / dtC;
          h[ci] += vol / cellArea;
          if (h[ci] > maxH[ci]) maxH[ci] = h[ci];
          vol12[ni] += vol;
        } else if (h2d > Math.max(crest, h1d) + 1e-4 && hd2d > 5e-4) {
          const qr = weirOrificeFlow1D(h2d, h1d, crest);
          const avail = hd2d * cellArea * 0.75;
          const room = Math.max(0.0, (h2d - h1d) * net1d.chamberArea[ni] * 0.75);
          const vol = Math.min(qr * dtC, Math.min(avail, room));
          qEx[ni] = -vol / dtC;
          h[ci] = Math.max(0.0, h[ci] - vol / cellArea);
          vol21[ni] += vol;
        }
      }

      // 7c. Substep 1D network (semi-implicit dt1 ~ 0.75s)
      const nSub1D = Math.max(2, Math.round(dtC / 0.75));
      const dt1 = dtC / nSub1D;
      const n2 = manningN1D * manningN1D;
      for (let sub = 0; sub < nSub1D; sub++) {
        for (let ni = 0; ni < nN; ni++) {
          if (net1d.outfallType[ni] > 0) head1[ni] = net1d.outfallHead[ni];
        }
        adjTw1.fill(0.0);

        // Momentum update
        for (let li = 0; li < nL; li++) {
          const u = net1d.lUs[li], d = net1d.lDs[li];
          const usInv = net1d.lUsInv[li], dsInv = net1d.lDsInv[li];
          const hu = head1[u], hd = head1[d];
          const du = hu > usInv ? hu - usInv : 0.0;
          const dd = hd > dsInv ? hd - dsInv : 0.0;
          const qp = q1[li];
          const qAbs = qp < 0 ? -qp : qp;
          const isRect = net1d.lIsRect[li];
          const w = net1d.lW[li], hh = net1d.lH[li], cells = net1d.lCells[li];
          const len = net1d.lLen[li];

          let hdEff = hd;
          let ddEff = dd;
          if (qAbs > 1e-3 && du > 0.005 && dd < 0.9 * hh) {
            const yc = criticalDepth1D(isRect, w, hh, cells, qAbs);
            const hCrit = dsInv + yc;
            if (hd < hCrit) {
              hdEff = Math.min(Math.max(hd, hCrit), hu);
              ddEff = Math.max(dd, yc);
            }
          }
          const huEff = hu > usInv ? hu : usInv;

          if (du <= 1e-4 && ddEff <= 1e-4) {
            newQ1[li] = 0.0;
            continue;
          }
          sectionProps1D(isRect, w, hh, cells, du, spU);
          sectionProps1D(isRect, w, hh, cells, ddEff, spD);
          if (du > 1e-6) adjTw1[u] += 0.5 * spU[3] * len;
          if (ddEff > 1e-6) adjTw1[d] += 0.5 * spD[3] * len;

          const aBar = Math.max(0.5 * (spU[0] + spD[0]), 1e-5);
          const rBar = Math.max(0.5 * (spU[2] + spD[2]), 1e-3);
          const rBar43 = rBar * Math.cbrt(rBar);
          const denom =
            1.0 +
            dt1 *
              ((G * n2 * qAbs) / (aBar * rBar43) +
                (kEff1D * qAbs) / (2.0 * aBar * len));
          let qNext = (qp - G * aBar * (dt1 / len) * (hdEff - huEff)) / denom;

          if (!spU[4] && !spD[4] && net1d.lGrad[li] > 0.015 && 0.5 * (du + ddEff) > 1e-3 && hdEff < huEff) {
            const r13 = Math.cbrt(Math.max(spU[2], 1e-4));
            const qNorm =
              (1.0 / manningN1D) *
              spU[0] *
              (r13 * r13) *
              Math.sqrt(net1d.lGrad[li]);
            const tBar = Math.max(0.5 * (spU[3] + spD[3]), 1e-3);
            const fr = (Math.abs(qNext) / aBar) / Math.sqrt((G * aBar) / tBar);
            if (fr > 1.05) {
              const wb = Math.min(1.0, (fr - 1.05) / 0.5);
              qNext = (1.0 - 0.35 * wb) * qNext + 0.35 * wb * qNorm;
            }
          }
          if (du <= 1e-4 && qNext > 0.0) qNext = 0.0;
          if (ddEff <= 1e-4 && qNext < 0.0) qNext = 0.0;
          const vCap = 8.0 * aBar; // velocity sanity guard (8 m/s max in culverts)
          if (qNext > vCap) qNext = vCap;
          else if (qNext < -vCap) qNext = -vCap;
          newQ1[li] = qNext;

          const qa = Math.abs(qNext);
          if (qa > peakQ1[li]) peakQ1[li] = qa;
          const vv = qa / aBar;
          if (vv > peakV1[li]) peakV1[li] = vv;
          if (vv > maxPipeV1D) maxPipeV1D = vv;
          const sr = Math.max(du, dd) / hh;
          if (sr > maxSurRatio1[li]) maxSurRatio1[li] = sr;
        }

        // Drying safeguard at non-outfall nodes
        for (let ni = 0; ni < nN; ni++) {
          if (net1d.outfallType[ni] > 0) continue;
          const qRun = runoffQ[ni], qxN = qEx[ni];
          let inSum = qRun - (qxN < 0 ? qxN : 0);
          let outSum = qxN > 0 ? qxN : 0;
          const i0 = net1d.inHead[ni], i1 = net1d.inHead[ni + 1];
          for (let k = i0; k < i1; k++) {
            const qv = newQ1[net1d.inLinks[k]];
            if (qv >= 0.0) inSum += qv;
            else outSum -= qv;
          }
          const o0 = net1d.outHead[ni], o1 = net1d.outHead[ni + 1];
          for (let k = o0; k < o1; k++) {
            const qv = newQ1[net1d.outLinks[k]];
            if (qv >= 0.0) outSum += qv;
            else inSum -= qv;
          }
          const avail = net1d.chamberArea[ni] * Math.max(0.0, head1[ni] - net1d.inv[ni]);
          const maxOut = avail / dt1 + inSum;
          if (outSum > maxOut && outSum > 1e-12) {
            const qxPos = qxN > 0 ? qxN : 0;
            const pOut = outSum - qxPos;
            const allow = Math.max(0.0, maxOut - qxPos);
            const sc = pOut > 0 ? Math.min(1.0, allow / Math.max(pOut, 1e-12)) : 1.0;
            for (let k = o0; k < o1; k++) {
              const li = net1d.outLinks[k];
              if (newQ1[li] > 0.0) newQ1[li] *= sc;
            }
            for (let k = i0; k < i1; k++) {
              const li = net1d.inLinks[k];
              if (newQ1[li] < 0.0) newQ1[li] *= sc;
            }
          }
        }
        q1.set(newQ1);

        // Continuity update
        let qOutStep = 0.0;
        for (let ni = 0; ni < nN; ni++) {
          let netQ = runoffQ[ni] - qEx[ni];
          const i0 = net1d.inHead[ni], i1 = net1d.inHead[ni + 1];
          for (let k = i0; k < i1; k++) netQ += q1[net1d.inLinks[k]];
          const o0 = net1d.outHead[ni], o1 = net1d.outHead[ni + 1];
          for (let k = o0; k < o1; k++) netQ -= q1[net1d.outLinks[k]];

          if (net1d.outfallType[ni] > 0) {
            vOut1D += netQ * dt1;
            if (netQ > 0) qOutStep += netQ;
            continue;
          }
          vRunoff1D += runoffQ[ni] * dt1;
          const hOld = head1[ni];
          const aSurf = Math.max(0.25, net1d.chamberArea[ni] + adjTw1[ni]);
          const hPred = Math.max(net1d.inv[ni], hOld + (netQ * dt1) / aSurf);
          const hMid = 0.5 * (hOld + hPred);
          let adjMid = 0.0;
          for (let k = o0; k < o1; k++) {
            const li = net1d.outLinks[k];
            const dMid = hMid - net1d.lUsInv[li];
            if (dMid > 1e-6) {
              sectionProps1D(net1d.lIsRect[li], net1d.lW[li], net1d.lH[li], net1d.lCells[li], dMid, spU);
              adjMid += 0.5 * spU[3] * net1d.lLen[li];
            }
          }
          for (let k = i0; k < i1; k++) {
            const li = net1d.inLinks[k];
            const dMid = hMid - net1d.lDsInv[li];
            if (dMid > 1e-6) {
              sectionProps1D(net1d.lIsRect[li], net1d.lW[li], net1d.lH[li], net1d.lCells[li], dMid, spD);
              adjMid += 0.5 * spD[3] * net1d.lLen[li];
            }
          }
          const hNew = Math.max(net1d.inv[ni], hOld + (netQ * dt1) / Math.max(0.25, net1d.chamberArea[ni] + adjMid));
          head1[ni] = hNew;
          if (hNew > peakHead1[ni]) peakHead1[ni] = hNew;
        }
        if (qOutStep > peakQOut1D) peakQOut1D = qOutStep;
      }
      }
    }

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
      let ptHNow = 0.0;
      for (let k = 0; k < ptReadIndices.length; k++) {
        if (h[ptReadIndices[k]] > ptHNow) ptHNow = h[ptReadIndices[k]];
      }
      pointDepthSeries.push(ptHNow);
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
  let peakDomainH = 0.0;
  let peakUrbanH = 0.0;
  let urbanActiveCount = 0;
  let peakDomainSpd = 0.0;
  let peakDomainHaz = 0.0;
  let areaLow = 0.0, areaMed = 0.0, areaHigh = 0.0, areaExt = 0.0;
  const peakFrame = new Uint8Array(nCells);
  const riskFrame = new Uint8Array(nCells);

  for (let i = 0; i < nCells; i++) {
    if (!active[i]) continue;
    storageEndM3 += h[i] * cellArea;
    const mh = maxH[i];
    const hz = maxHaz[i];
    if (mh > peakDomainH) peakDomainH = mh;
    if (!isRural[i]) {
      urbanActiveCount++;
      if (mh > peakUrbanH) peakUrbanH = mh;
    }
    if (maxSpd[i] > peakDomainSpd) peakDomainSpd = maxSpd[i];
    if (hz > peakDomainHaz) peakDomainHaz = hz;
    peakFrame[i] = Math.min(255, Math.round(mh * 100));
    if (mh >= 0.15) {
      if (hz < 0.75) { riskFrame[i] = 1; areaLow += cellArea; }
      else if (hz < 1.25) { riskFrame[i] = 2; areaMed += cellArea; }
      else if (hz < 2.0) { riskFrame[i] = 3; areaHigh += cellArea; }
      else { riskFrame[i] = 4; areaExt += cellArea; }
    }
  }

  let peakPtH = 0.0, peakPtSpd = 0.0, peakPtHaz = 0.0, peakPtRisk = 0;
  for (let k = 0; k < ptReadIndices.length; k++) {
    const idx = ptReadIndices[k];
    if (maxH[idx] > peakPtH) peakPtH = maxH[idx];
    if (maxSpd[idx] > peakPtSpd) peakPtSpd = maxSpd[idx];
    if (maxHaz[idx] > peakPtHaz) peakPtHaz = maxHaz[idx];
    if (riskFrame[idx] > peakPtRisk) peakPtRisk = riskFrame[idx];
  }

  // Combined 1D + 2D mass balance & Pro 1D-2D GeoJSON outputs
  let storageEnd1DM3 = 0.0;
  let pipe1dSummary = null;
  let surchargedGeoJSON = null;
  let pipes1dGeoJSON = null;

  if (pipe1dEmpty) {
    pipe1dSummary = { empty: true, nNodes: 0, nConduits: 0, nBoxCulverts: 0 };
  } else if (net1d) {
    const nN = net1d.nNodes;
    const nL = net1d.nConduits;
    let totalVol12 = 0.0;
    let totalVol21 = 0.0;
    const surFeats = [];

    for (let ni = 0; ni < nN; ni++) {
      if (net1d.outfallType[ni] === 0) {
        storageEnd1DM3 += net1d.chamberArea[ni] * Math.max(0.0, head1[ni] - net1d.inv[ni]);
      }
      totalVol12 += vol12[ni];
      totalVol21 += vol21[ni];
      if (vol12[ni] >= 5.0) {
        surFeats.push({
          type: "Feature",
          properties: {
            id: `N${ni + 1}`,
            gl: Number(net1d.nodeGL[ni].toFixed(2)),
            inv: Number(net1d.inv[ni].toFixed(2)),
            peakHead: Number(peakHead1[ni].toFixed(2)),
            floodDepth: Number(Math.max(0.0, peakHead1[ni] - net1d.nodeGL[ni]).toFixed(2)),
            vol12: Math.round(vol12[ni]),
            vol21: Math.round(vol21[ni]),
            ilSrc: net1d.ilSrc[ni]
          },
          geometry: { type: "Point", coordinates: [net1d.nodeLon[ni], net1d.nodeLat[ni]] }
        });
      }
    }
    surFeats.sort((a, b) => b.properties.vol12 - a.properties.vol12);

    const pipeFeats = [];
    for (let li = 0; li < nL; li++) {
      const u = net1d.lUs[li], d = net1d.lDs[li];
      const du = Math.max(0.0, head1[u] - net1d.lUsInv[li]);
      const dd = Math.max(0.0, head1[d] - net1d.lDsInv[li]);
      sectionProps1D(net1d.lIsRect[li], net1d.lW[li], net1d.lH[li], net1d.lCells[li], du, spU);
      sectionProps1D(net1d.lIsRect[li], net1d.lW[li], net1d.lH[li], net1d.lCells[li], dd, spD);
      storageEnd1DM3 += 0.5 * (spU[0] + spD[0]) * net1d.lLen[li];

      const lk = net1d.linksMeta[li];
      const sr = Number(maxSurRatio1[li].toFixed(2));
      pipeFeats.push({
        type: "Feature",
        properties: {
          fid: lk.fid || "",
          kind: lk.kind,
          w: Math.round(lk.wM * 1000),
          h: Math.round(lk.hM * 1000),
          c: lk.cells,
          peakQ: Number(peakQ1[li].toFixed(2)),
          peakV: Number(peakV1[li].toFixed(2)),
          surRatio: sr,
          surcharged: sr >= 1.0 ? 1 : 0
        },
        geometry: { type: "LineString", coordinates: lk.coords }
      });
    }

    const ilKnownPct = Math.round((net1d.nKnownIl / nN) * 100);
    const ilInterpPct = Math.round((net1d.nInterpIl / nN) * 100);
    const ilEstPct = Math.max(0, 100 - ilKnownPct - ilInterpPct);

    pipe1dSummary = {
      empty: false,
      nNodes: nN,
      nConduits: nL,
      nBoxCulverts: net1d.nBoxCulverts,
      nOutfalls: net1d.nOutfalls,
      nCoastalOutfalls: net1d.nCoastalOutfalls,
      nSurchargedNodes: surFeats.length,
      vol1dTo2dM3: Math.round(totalVol12),
      vol2dTo1dM3: Math.round(totalVol21),
      runoff1dM3: Math.round(vRunoff1D),
      outfall1dOutM3: Math.round(vOut1D),
      peakOutfallQM3s: Number(peakQOut1D.toFixed(1)),
      maxPipeVelMs: Number(maxPipeV1D.toFixed(2)),
      ilKnownPct,
      ilInterpPct,
      ilEstPct,
      pipedUrbanPct: net1d.pipedUrbanPct
    };
    surchargedGeoJSON = { type: "FeatureCollection", features: surFeats };
    pipes1dGeoJSON = { type: "FeatureCollection", features: pipeFeats };
  }

  const totalInM3 = storageStartM3 + storageStart1DM3 + volRainInM3 + vRunoff1D + volUpInM3 + volCoastalInM3;
  const totalOutStorM3 = storageEndM3 + storageEnd1DM3 + volBoundOutM3 + vOut1D + volDefenceOutM3;
  const errorM3 = totalInM3 - totalOutStorM3;
  const errorPct = totalInM3 > 1e-6 ? (Math.abs(errorM3) / totalInM3) * 100.0 : 0.0;

  const defenceSummary = activeDefences.map((df) => ({
    id: df.id,
    name_tc: df.name_tc,
    name_en: df.name_en,
    status: df.status || "operational",
    year: df.year || null,
    capacityM3: Math.round(df.capacityM3),
    pumpM3s: df.pumpM3s,
    storedM3: Math.round(df.storedM3),
    pumpedM3: Math.round(df.pumpedM3),
    totalCapturedM3: Math.round(df.storedM3 + df.pumpedM3),
    utilPct: df.capacityM3 > 0 ? Math.min(100, Math.round((df.storedM3 / df.capacityM3) * 100)) : 0
  }));

  return {
    type: "result",
    requestId,
    nx,
    ny,
    dx,
    dy,
    activeCells: activeLandCount,
    buildingCellsBlocked,
    ruralCellPct: Math.round(ruralCellPct),
    externalTribCount,
    externalTribAreaKm2: externalTribAreaM2 / 1e6,
    hasTunnelIntercept: Boolean(lastTrace?.hasTunnelIntercept),
    bounds,
    runtimeMs: Math.round(performance.now() - tWall0),
    steps: stepCount,
    peakPointDepthM: peakPtH,
    peakPointSpeedMs: peakPtSpd,
    peakPointHazard: peakPtHaz,
    peakPointRiskClass: peakPtRisk,
    peakDomainDepthM: peakDomainH,
    peakUrbanDepthM: urbanActiveCount > 0 ? peakUrbanH : peakDomainH,
    hasUrbanCells: urbanActiveCount > 0,
    peakDomainSpeedMs: peakDomainSpd,
    peakDomainHazard: peakDomainHaz,
    defenceSummary,
    hazardAreaM2: {
      low: Math.round(areaLow),
      medium: Math.round(areaMed),
      high: Math.round(areaHigh),
      extreme: Math.round(areaExt),
      total: Math.round(areaLow + areaMed + areaHigh + areaExt)
    },
    timesMin,
    rainSeries,
    upInflowSeries,
    pointDepthSeries,
    domainMaxDepthSeries,
    peakFrame,
    riskFrame,
    frames,
    pipe1dSummary,
    surchargedGeoJSON,
    pipes1dGeoJSON,
    massBalance: {
      storageStartM3: storageStartM3 + storageStart1DM3,
      rainInM3: volRainInM3 + vRunoff1D,
      infiltratedM3: volInfiltratedM3,
      upstreamInM3: volUpInM3,
      coastalInM3: volCoastalInM3,
      storageEndM3: storageEndM3 + storageEnd1DM3,
      outflowM3: volBoundOutM3 + vOut1D,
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
      const transfers = [res.peakFrame.buffer, res.riskFrame.buffer, ...res.frames.map((f) => f.buffer)];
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
