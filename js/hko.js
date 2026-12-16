/**
 * Hong Kong Observatory (HKO) Open Data API Client
 * Fetches live Weather Warnings (warnsum, warningInfo) & District Rainfall (rhrread)
 * directly from data.weather.gov.hk (CORS enabled).
 */

const HKO_BASE = "https://data.weather.gov.hk/weatherAPI/opendata/weather.php";
const HKO_OPENDATA_BASE = "https://data.weather.gov.hk/weatherAPI/opendata/opendata.php";

// Hong Kong Principal Datum (mPD) is 0.146 m ABOVE Chart Datum (mCD): mPD = mCD - 0.146
const CD_TO_MPD_OFFSET = 0.146;

const TIDE_STATION_MAP = {
  npqb: "QUB",
  tpk: "TPK",
  tbt: "TBT",
  taio: "TAO"
};

/**
 * Fetches today's official HKO hourly astronomical tides (HHOT) and high/low tides (HLT)
 * for all 4 Hong Kong tide gauge basins (QUB, TPK, TBT, TAO), converted to mPD!
 * CORS-enabled directly on data.weather.gov.hk.
 */
export async function fetchHKOTides() {
  // Always compute today's Hong Kong (UTC+8) date & current hour
  const now = new Date();
  const hkMs = now.getTime() + (now.getTimezoneOffset() + 480) * 60000;
  const hk = new Date(hkMs);
  const year = hk.getFullYear();
  const month = hk.getMonth() + 1;
  const day = hk.getDate();
  const hour = hk.getHours(); // 0..23
  const minuteFrac = hk.getMinutes() / 60;

  const entries = await Promise.allSettled(
    Object.entries(TIDE_STATION_MAP).map(async ([gaugeKey, stCode]) => {
      const hhotUrl = `${HKO_OPENDATA_BASE}?dataType=HHOT&station=${stCode}&rformat=json&year=${year}&month=${month}&day=${day}`;
      const hltUrl = `${HKO_OPENDATA_BASE}?dataType=HLT&station=${stCode}&rformat=json&year=${year}&month=${month}&day=${day}`;
      const [hhotRes, hltRes] = await Promise.all([
        fetch(hhotUrl).then((r) => (r.ok ? r.json() : null)),
        fetch(hltUrl).then((r) => (r.ok ? r.json() : null))
      ]);

      // HHOT row format: [MM, DD, h01, h02, ..., h24] (index 2..25 corresponds to 01:00..24:00)
      let currentMpd = null;
      const row = hhotRes?.data?.[0];
      if (Array.isArray(row) && row.length >= 26) {
        const idxCurr = Math.min(25, Math.max(2, hour + 1)); // hour=0 -> idx 2 (01:00); hour=14 -> idx 15 (14:00)
        const idxNext = Math.min(25, idxCurr + 1);
        const h1 = parseFloat(row[idxCurr]);
        const h2 = parseFloat(row[idxNext]);
        if (Number.isFinite(h1)) {
          const cd = Number.isFinite(h2) ? h1 + (h2 - h1) * minuteFrac : h1;
          currentMpd = Number((cd - CD_TO_MPD_OFFSET).toFixed(2));
        }
      }

      // HLT row format: [Month, Date, Time1, Height1, Time2, Height2, ...]
      let peakMpd = null;
      let peakTime = "";
      const hRow = hltRes?.data?.[0];
      if (Array.isArray(hRow)) {
        for (let i = 2; i + 1 < hRow.length; i += 2) {
          const tStr = String(hRow[i] || "").trim();
          const hCd = parseFloat(hRow[i + 1]);
          if (tStr && Number.isFinite(hCd)) {
            const mpd = Number((hCd - CD_TO_MPD_OFFSET).toFixed(2));
            if (peakMpd === null || mpd > peakMpd) {
              peakMpd = mpd;
              peakTime = tStr.length === 4 ? `${tStr.slice(0, 2)}:${tStr.slice(2)}` : tStr;
            }
          }
        }
      }

      return [gaugeKey, { currentMpd, peakMpd, peakTime, stationCode: stCode }];
    })
  );

  const tides = {};
  for (const r of entries) {
    if (r.status === "fulfilled") {
      const [k, v] = r.value;
      tides[k] = v;
    }
  }
  return {
    fetchedAt: now,
    hkTimeStr: `${String(hour).padStart(2, "0")}:${String(hk.getMinutes()).padStart(2, "0")}`,
    byGauge: tides
  };
}

// Warning codes directly relevant to storms, rainstorms, flooding & landslips
const FLOOD_RELEVANT_CODES = new Set([
  "WRAIN",   // Rainstorm Warning (WRAINA Amber, WRAINR Red, WRAINB Black)
  "WTCSGNL", // Tropical Cyclone Signal (TC1, TC3, TC8*, TC9, TC10)
  "WFNTSA",  // Special Announcement on Flooding in the Northern New Territories
  "WL",      // Landslip Warning
  "WTS",     // Thunderstorm Warning
  "WMSGNL"   // Strong Monsoon Signal
]);

export async function fetchLiveHKO() {
  const urls = {
    warnsumEn: `${HKO_BASE}?dataType=warnsum&lang=en`,
    warnsumTc: `${HKO_BASE}?dataType=warnsum&lang=tc`,
    rhrreadEn: `${HKO_BASE}?dataType=rhrread&lang=en`,
    rhrreadTc: `${HKO_BASE}?dataType=rhrread&lang=tc`
  };

  const results = await Promise.allSettled(
    Object.entries(urls).map(async ([key, url]) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return [key, await res.json()];
      } finally {
        clearTimeout(timer);
      }
    })
  );

  const data = {};
  for (const r of results) {
    if (r.status === "fulfilled") {
      const [key, val] = r.value;
      data[key] = val;
    }
  }

  return normalizeHKOData(data);
}

function normalizeHKOData(raw) {
  const warningsEn = parseWarnings(raw.warnsumEn);
  const warningsTc = parseWarnings(raw.warnsumTc);

  const rainfallByDistrictEn = {};
  let rainfallTime = null;
  if (raw.rhrreadEn?.rainfall?.data) {
    rainfallTime = raw.rhrreadEn.rainfall.endTime || raw.rhrreadEn.updateTime || null;
    for (const item of raw.rhrreadEn.rainfall.data) {
      rainfallByDistrictEn[item.place] = {
        max: Number(item.max) || 0,
        min: Number(item.min ?? item.max) || 0
      };
    }
  }

  const maxRainfall = Math.max(
    0,
    ...Object.values(rainfallByDistrictEn).map((r) => r.max)
  );

  // Determine live severity level (0=normal, 1=advisory, 2=high, 3=extreme)
  let severity = 0;
  for (const w of warningsEn) {
    if (w.code === "WRAINB" || w.code === "TC9" || w.code === "TC10") {
      severity = Math.max(severity, 3);
    } else if (
      w.code === "WRAINR" ||
      w.code.startsWith("TC8") ||
      w.code === "WFNTSA"
    ) {
      severity = Math.max(severity, 2);
    } else if (
      w.code === "WRAINA" ||
      w.code === "TC3" ||
      w.code === "TC1" ||
      w.code === "WL" ||
      w.code === "WTS" ||
      w.code === "WMSGNL"
    ) {
      severity = Math.max(severity, 1);
    }
  }
  if (maxRainfall >= 70) severity = Math.max(severity, 3);
  else if (maxRainfall >= 50) severity = Math.max(severity, 2);
  else if (maxRainfall >= 30) severity = Math.max(severity, 1);

  return {
    ok: Boolean(raw.rhrreadEn || raw.warnsumEn),
    fetchedAt: new Date(),
    rainfallTime,
    warnings: { en: warningsEn, tc: warningsTc },
    rainfallByDistrict: rainfallByDistrictEn,
    maxRainfall,
    severity
  };
}

function parseWarnings(obj) {
  if (!obj || typeof obj !== "object") return [];
  const list = [];
  for (const [key, val] of Object.entries(obj)) {
    if (!val || typeof val !== "object") continue;
    const isRelevant = FLOOD_RELEVANT_CODES.has(key);
    list.push({
      key,
      code: val.code || key,
      name: val.name || key,
      type: val.type || "",
      actionCode: val.actionCode || "",
      issueTime: val.issueTime || "",
      isFloodRelevant: isRelevant
    });
  }
  // Sort flood-relevant warnings first
  list.sort((a, b) => Number(b.isFloodRelevant) - Number(a.isFloodRelevant));
  return list;
}

/**
 * Generates realistic synthetic district rainfall & alerts when the user slides
 * the Storm Scenario Simulator to preview storm conditions (Level 1-3).
 */
export function getSimulatedScenario(level, districts) {
  if (level <= 0) return null;

  const presets = {
    1: {
      en: "Simulated T3 Signal + Amber Rainstorm (30–45 mm/hr)",
      tc: "模擬三號強風信號 ＋ 黃色暴雨警告（每小時 30–45 毫米）",
      baseRain: 24,
      hotBoost: 18
    },
    2: {
      en: "Simulated T8 Gale + Red Rainstorm + Coastal Surge (+2.5m)",
      tc: "模擬八號烈風或暴風信號 ＋ 紅色暴雨 ＋ 風暴潮（+2.5米）",
      baseRain: 46,
      hotBoost: 24
    },
    3: {
      en: "Simulated T10 Hurricane + Black Rainstorm + Severe Surge (+4.0m)",
      tc: "模擬十號颶風信號 ＋ 黑色暴雨 ＋ 嚴重風暴潮（+4.0米）",
      baseRain: 74,
      hotBoost: 58
    }
  };

  const p = presets[level] || presets[1];
  const highRainDistricts = new Set([
    "Wong Tai Sin",
    "Eastern District",
    "Sai Kung",
    "Sha Tin",
    "North District",
    "Yuen Long",
    "Islands District",
    "Tai Po"
  ]);

  const rainfallByDistrict = {};
  districts.forEach((d, idx) => {
    const isHot = highRainDistricts.has(d.hko_en);
    const wave = ((idx * 17) % 13) - 4;
    const val = Math.max(
      8,
      Math.round(p.baseRain + (isHot ? p.hotBoost : 0) + wave)
    );
    rainfallByDistrict[d.hko_en] = { max: val, min: Math.max(0, val - 10) };
  });

  return {
    level,
    bannerEn: p.en,
    bannerTc: p.tc,
    rainfallByDistrict
  };
}
