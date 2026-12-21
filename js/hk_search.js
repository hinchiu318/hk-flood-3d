/**
 * Hong Kong Official Address, Estate & Landmark Geocoder
 * Combines:
 *   1. Lands Department GeoInfo Map Location Search (map.gov.hk, CORS-enabled)
 *      with exact HK1980 Grid (EPSG:2326) -> WGS84 conversion (~1m accuracy)
 *   2. HKSAR Government Address Lookup Service (als.gov.hk, CORS-enabled)
 *      for specific building / street number queries
 */

export function hk80ToWgs84(E, N) {
  const N0 = 819069.8;
  const E0 = 836694.05;
  const phi0 = (22.312133333333334 * Math.PI) / 180;
  const lam0 = (114.17855555555556 * Math.PI) / 180;
  const m0 = 1.0;
  const a = 6378388.0;
  const f = 1.0 / 297.0;
  const e2 = 2 * f - f * f;

  const A0 = 1 - e2 / 4 - (3 * e2 * e2) / 64;
  const A2 = (3 / 8) * (e2 + (e2 * e2) / 4);
  const A4 = (15 / 256) * e2 * e2;

  const meridianArc = (phi) =>
    a * (A0 * phi - A2 * Math.sin(2 * phi) + A4 * Math.sin(4 * phi));

  const M0 = meridianArc(phi0);
  const Mp = (N - N0 + M0) / m0;
  let phi = Mp / (a * A0);
  for (let i = 0; i < 5; i++) {
    phi +=
      (Mp - meridianArc(phi)) /
      (a * (A0 - 2 * A2 * Math.cos(2 * phi) + 4 * A4 * Math.cos(4 * phi)));
  }

  const sp = Math.sin(phi);
  const cp = Math.cos(phi);
  const tp = Math.tan(phi);
  const nu = a / Math.sqrt(1 - e2 * sp * sp);
  const rho = (a * (1 - e2)) / Math.pow(1 - e2 * sp * sp, 1.5);
  const psi = nu / rho;
  const dE = E - E0;
  const x = dE / (m0 * nu);

  const latHk =
    phi -
    (tp / (m0 * rho)) *
      ((dE * x) / 2.0) *
      (1 - ((x * x) / 12) * (4 * psi * psi + psi - tp * tp));
  const lonHk =
    lam0 +
    (x / cp) *
      (1 -
        ((x * x) / 6) * (psi + 2 * tp * tp) +
        (Math.pow(x, 4) / 120) *
          (-4 * Math.pow(psi, 3) * (1 - 6 * tp * tp) +
            psi * psi * (9 - 68 * tp * tp) +
            72 * psi * tp * tp +
            24 * Math.pow(tp, 4)));

  // Official LandsD HK1980 -> WGS84 datum shift (-5.5" lat, +8.8" lng)
  const lat = (latHk * 180) / Math.PI - 5.5 / 3600.0;
  const lng = (lonHk * 180) / Math.PI + 8.8 / 3600.0;
  return { lat, lng };
}

function isInHKBounds(lat, lng) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= 22.14 &&
    lat <= 22.58 &&
    lng >= 113.81 &&
    lng <= 114.45
  );
}

/**
 * Instant offline index covering all 18 Hong Kong districts + major housing estates & urban hubs.
 * Ensures fast, reliable autocomplete even before live Gov APIs return or when offline.
 */
const LOCAL_HK_PLACES = [
  // All 18 Official Hong Kong Districts
  { name_tc: "中西區（中環）", name_en: "Central & Western (Central)", sub_tc: "香港 18 區", sub_en: "HK 18 Districts", lat: 22.2819, lng: 114.1583 },
  { name_tc: "灣仔區（灣仔）", name_en: "Wan Chai", sub_tc: "香港 18 區", sub_en: "HK 18 Districts", lat: 22.2775, lng: 114.1731 },
  { name_tc: "東區（鰂魚涌／太古）", name_en: "Eastern District (Quarry Bay)", sub_tc: "香港 18 區", sub_en: "HK 18 Districts", lat: 22.2841, lng: 114.2165 },
  { name_tc: "南區（香港仔）", name_en: "Southern District (Aberdeen)", sub_tc: "香港 18 區", sub_en: "HK 18 Districts", lat: 22.2473, lng: 114.1558 },
  { name_tc: "油尖旺區（旺角／尖沙咀）", name_en: "Yau Tsim Mong (Mong Kok)", sub_tc: "香港 18 區", sub_en: "HK 18 Districts", lat: 22.3193, lng: 114.1694 },
  { name_tc: "深水埗區", name_en: "Sham Shui Po", sub_tc: "香港 18 區", sub_en: "HK 18 Districts", lat: 22.3307, lng: 114.1622 },
  { name_tc: "九龍城區", name_en: "Kowloon City", sub_tc: "香港 18 區", sub_en: "HK 18 Districts", lat: 22.3282, lng: 114.1916 },
  { name_tc: "黃大仙區", name_en: "Wong Tai Sin", sub_tc: "香港 18 區", sub_en: "HK 18 Districts", lat: 22.3422, lng: 114.1939 },
  { name_tc: "觀塘區", name_en: "Kwun Tong", sub_tc: "香港 18 區", sub_en: "HK 18 Districts", lat: 22.3122, lng: 114.2263 },
  { name_tc: "葵青區（葵涌／青衣）", name_en: "Kwai Tsing (Kwai Chung / Tsing Yi)", sub_tc: "香港 18 區", sub_en: "HK 18 Districts", lat: 22.3569, lng: 114.1262 },
  { name_tc: "荃灣區", name_en: "Tsuen Wan", sub_tc: "香港 18 區", sub_en: "HK 18 Districts", lat: 22.3714, lng: 114.1141 },
  { name_tc: "屯門區", name_en: "Tuen Mun", sub_tc: "香港 18 區", sub_en: "HK 18 Districts", lat: 22.3916, lng: 113.9726 },
  { name_tc: "元朗區", name_en: "Yuen Long", sub_tc: "香港 18 區", sub_en: "HK 18 Districts", lat: 22.4445, lng: 114.0222 },
  { name_tc: "北區（上水／粉嶺）", name_en: "North District (Sheung Shui / Fanling)", sub_tc: "香港 18 區", sub_en: "HK 18 Districts", lat: 22.4947, lng: 114.1381 },
  { name_tc: "大埔區", name_en: "Tai Po", sub_tc: "香港 18 區", sub_en: "HK 18 Districts", lat: 22.4488, lng: 114.1682 },
  { name_tc: "沙田區", name_en: "Sha Tin", sub_tc: "香港 18 區", sub_en: "HK 18 Districts", lat: 22.3822, lng: 114.1947 },
  { name_tc: "西貢區（將軍澳／西貢）", name_en: "Sai Kung (Tseung Kwan O)", sub_tc: "香港 18 區", sub_en: "HK 18 Districts", lat: 22.3814, lng: 114.2705 },
  { name_tc: "離島區（東涌／大澳／長洲）", name_en: "Islands District (Tung Chung / Tai O)", sub_tc: "香港 18 區", sub_en: "HK 18 Districts", lat: 22.2896, lng: 113.9412 },

  // Major Housing Estates & Urban Hubs
  { name_tc: "太古城", name_en: "Taikoo Shing", sub_tc: "東區 · 主要屋苑", sub_en: "Eastern · Major Estate", lat: 22.2869, lng: 114.2173 },
  { name_tc: "康怡花園", name_en: "Kornhill", sub_tc: "東區 · 主要屋苑", sub_en: "Eastern · Major Estate", lat: 22.2845, lng: 114.2148 },
  { name_tc: "杏花邨", name_en: "Heng Fa Chuen", sub_tc: "東區 · 主要屋苑", sub_en: "Eastern · Major Estate", lat: 22.2772, lng: 114.2405 },
  { name_tc: "海怡半島", name_en: "South Horizons", sub_tc: "南區 · 主要屋苑", sub_en: "Southern · Major Estate", lat: 22.2435, lng: 114.1489 },
  { name_tc: "黃埔花園", name_en: "Whampoa Garden", sub_tc: "九龍城區 · 主要屋苑", sub_en: "Kowloon City · Major Estate", lat: 22.3046, lng: 114.1904 },
  { name_tc: "美孚新邨", name_en: "Mei Foo Sun Chuen", sub_tc: "深水埗區 · 主要屋苑", sub_en: "Sham Shui Po · Major Estate", lat: 22.3375, lng: 114.1394 },
  { name_tc: "麗港城", name_en: "Laguna City", sub_tc: "觀塘區 · 主要屋苑", sub_en: "Kwun Tong · Major Estate", lat: 22.3055, lng: 114.2286 },
  { name_tc: "沙田第一城", name_en: "City One Shatin", sub_tc: "沙田區 · 主要屋苑", sub_en: "Sha Tin · Major Estate", lat: 22.3863, lng: 114.2036 },
  { name_tc: "將軍澳南", name_en: "Tseung Kwan O South", sub_tc: "西貢區 · 主要社區", sub_en: "Sai Kung · Waterfront Area", lat: 22.3055, lng: 114.2602 },
  { name_tc: "日出康城", name_en: "LOHAS Park", sub_tc: "西貢區 · 主要屋苑", sub_en: "Sai Kung · Major Estate", lat: 22.2956, lng: 114.2708 },
  { name_tc: "新都城", name_en: "Metro City", sub_tc: "西貢區 · 主要屋苑", sub_en: "Sai Kung · Major Estate", lat: 22.3228, lng: 114.2584 },
  { name_tc: "嘉湖山莊", name_en: "Kingswood Villas", sub_tc: "元朗區 · 天水圍主要屋苑", sub_en: "Yuen Long · Tin Shui Wai", lat: 22.4567, lng: 114.0029 },
  { name_tc: "YOHO Midtown / 形點", name_en: "YOHO Town / Midtown", sub_tc: "元朗區 · 主要屋苑", sub_en: "Yuen Long · Major Estate", lat: 22.4449, lng: 114.0352 },
  { name_tc: "映灣園", name_en: "Caribbean Coast", sub_tc: "離島區 · 東涌主要屋苑", sub_en: "Islands · Tung Chung", lat: 22.2932, lng: 113.9498 },
  { name_tc: "愉景灣", name_en: "Discovery Bay", sub_tc: "離島區 · 主要社區", sub_en: "Islands · Community", lat: 22.2974, lng: 114.0155 },
  { name_tc: "黃金海岸", name_en: "Hong Kong Gold Coast", sub_tc: "屯門區 · 主要屋苑", sub_en: "Tuen Mun · Major Estate", lat: 22.3736, lng: 113.9922 },
  { name_tc: "屯門市中心", name_en: "Tuen Mun Town Centre", sub_tc: "屯門區 · 市中心", sub_en: "Tuen Mun · Town Centre", lat: 22.3928, lng: 113.9769 },
  { name_tc: "荃灣西", name_en: "Tsuen Wan West", sub_tc: "荃灣區 · 海濱社區", sub_en: "Tsuen Wan · Waterfront", lat: 22.3688, lng: 114.1097 },
  { name_tc: "青衣城 / 盈翠半島", name_en: "Maritime Square / Tierra Verde", sub_tc: "葵青區 · 主要屋苑", sub_en: "Kwai Tsing · Major Estate", lat: 22.3586, lng: 114.1079 },
  { name_tc: "馬鞍山中心", name_en: "Ma On Shan Centre", sub_tc: "沙田區 · 馬鞍山", sub_en: "Sha Tin · Ma On Shan", lat: 22.4244, lng: 114.2314 },
  { name_tc: "大埔中心", name_en: "Tai Po Mega Mall / Centre", sub_tc: "大埔區 · 主要屋苑", sub_en: "Tai Po · Town Centre", lat: 22.4519, lng: 114.1699 },
  { name_tc: "天水圍", name_en: "Tin Shui Wai", sub_tc: "元朗區 · 新市鎮", sub_en: "Yuen Long · New Town", lat: 22.4601, lng: 114.0019 },
  { name_tc: "尖沙咀", name_en: "Tsim Sha Tsui", sub_tc: "油尖旺區 · 核心商業區", sub_en: "Yau Tsim Mong · Hub", lat: 22.2976, lng: 114.1722 },
  { name_tc: "銅鑼灣", name_en: "Causeway Bay", sub_tc: "灣仔區 · 核心商業區", sub_en: "Wan Chai · Hub", lat: 22.2802, lng: 114.185 },
  { name_tc: "香港國際機場", name_en: "Hong Kong International Airport", sub_tc: "離島區 · 赤鱲角", sub_en: "Islands · Chek Lap Kok", lat: 22.308, lng: 113.9185 },
  { name_tc: "長洲", name_en: "Cheung Chau", sub_tc: "離島區 · 離島社區", sub_en: "Islands · Island", lat: 22.2082, lng: 114.0282 },
  { name_tc: "南丫島榕樹灣", name_en: "Yung Shue Wan, Lamma Island", sub_tc: "離島區 · 離島社區", sub_en: "Islands · Island", lat: 22.226, lng: 114.111 }
];

export function searchLocalHKPlaces(query) {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return LOCAL_HK_PLACES.filter(
    (p) =>
      p.name_tc.toLowerCase().includes(q) ||
      p.name_en.toLowerCase().includes(q) ||
      p.sub_tc.toLowerCase().includes(q) ||
      p.sub_en.toLowerCase().includes(q)
  )
    .slice(0, 6)
    .map((p) => ({ ...p, source: "local" }));
}

/**
 * Queries official HK Government LandsD GeoInfo Map & ALS address APIs.
 * Returns normalized results: [{ name_tc, name_en, sub_tc, sub_en, lat, lng, source }]
 */
export async function searchHKAddress(query, signal) {
  const q = query.trim();
  if (q.length < 2) return [];

  const encoded = encodeURIComponent(q);
  const mapGovUrl = `https://www.map.gov.hk/gs/api/v1.0.0/locationSearch?q=${encoded}`;
  const alsUrl = `https://www.als.gov.hk/lookup?q=${encoded}&n=4`;

  const [mapRes, alsRes] = await Promise.allSettled([
    fetch(mapGovUrl, {
      headers: { Accept: "application/json" },
      signal
    }).then((r) => (r.ok ? r.json() : [])),
    fetch(alsUrl, {
      headers: { Accept: "application/json" },
      signal
    }).then((r) => (r.ok ? r.json() : null))
  ]);

  const out = [];
  const seen = new Set();

  // 1. LandsD GeoInfo Map (great for estates, MTR stations, parks, roads, landmarks)
  if (mapRes.status === "fulfilled" && Array.isArray(mapRes.value)) {
    for (const item of mapRes.value.slice(0, 6)) {
      const E = Number(item.x);
      const N = Number(item.y);
      if (!Number.isFinite(E) || !Number.isFinite(N)) continue;
      const { lat, lng } = hk80ToWgs84(E, N);
      if (!isInHKBounds(lat, lng)) continue;

      const nameTc = (item.nameZH || item.nameEN || "").trim();
      const nameEn = (item.nameEN || item.nameZH || "").trim();
      if (!nameTc && !nameEn) continue;

      const key = `${nameTc.toLowerCase()}|${lat.toFixed(3)}|${lng.toFixed(3)}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const subTc = [item.districtZH, item.addressZH].filter(Boolean).join(" · ");
      const subEn = [item.districtEN, item.addressEN].filter(Boolean).join(" · ");

      out.push({
        name_tc: nameTc,
        name_en: nameEn,
        sub_tc: subTc || "香港地政總署地理資訊",
        sub_en: subEn || "HK LandsD GeoInfo",
        lat,
        lng,
        source: "landsd"
      });
    }
  }

  // 2. HKSAR Government Address Lookup Service (exact building / street addresses)
  if (
    alsRes.status === "fulfilled" &&
    Array.isArray(alsRes.value?.SuggestedAddress)
  ) {
    for (const entry of alsRes.value.SuggestedAddress.slice(0, 4)) {
      const prem = entry?.Address?.PremisesAddress;
      const geo = prem?.GeospatialInformation;
      const lat = Number(geo?.Latitude);
      const lng = Number(geo?.Longitude);
      if (!isInHKBounds(lat, lng)) continue;

      const chi = prem?.ChiPremisesAddress || {};
      const eng = prem?.EngPremisesAddress || {};
      const nameTc =
        chi.BuildingName ||
        chi.ChiEstate?.EstateName ||
        `${chi.ChiStreet?.StreetName || ""}${chi.ChiStreet?.BuildingNoFrom || ""}` ||
        eng.BuildingName ||
        "";
      const nameEn =
        eng.BuildingName ||
        eng.EngEstate?.EstateName ||
        `${eng.EngStreet?.BuildingNoFrom || ""} ${eng.EngStreet?.StreetName || ""}`.trim() ||
        nameTc;

      if (!nameTc.trim() && !nameEn.trim()) continue;
      const key = `${nameTc.trim().toLowerCase()}|${lat.toFixed(3)}|${lng.toFixed(3)}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const subTc = [
        chi.ChiDistrict?.DcDistrict,
        chi.ChiEstate?.EstateName,
        chi.ChiStreet?.StreetName
      ]
        .filter((s) => s && s !== nameTc)
        .join(" · ");
      const subEn = [
        eng.EngDistrict?.DcDistrict,
        eng.EngEstate?.EstateName,
        eng.EngStreet?.StreetName
      ]
        .filter((s) => s && s !== nameEn)
        .join(" · ");

      out.push({
        name_tc: nameTc.trim(),
        name_en: nameEn.trim(),
        sub_tc: subTc || "政府官方地址查詢",
        sub_en: subEn || "HK Gov Address Lookup",
        lat,
        lng,
        source: "als"
      });
    }
  }

  return out.slice(0, 7);
}
