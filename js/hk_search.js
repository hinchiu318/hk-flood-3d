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
