/**
 * Privacy-friendly GoatCounter Analytics Helper (no cookies, no personal tracking).
 * Activate by setting `analytics.goatcounter_code` in `data/site_config.json`.
 * Always records events in `window.__hkFloodEvents` for transparent local debugging.
 */

let analyticsInitialized = false;

export function initAnalytics(goatcounterCode) {
  if (typeof window === "undefined") return;
  if (!Array.isArray(window.__hkFloodEvents)) {
    window.__hkFloodEvents = [];
  }
  const code = String(goatcounterCode || "").trim();
  if (!code || analyticsInitialized) return;
  analyticsInitialized = true;

  const s = document.createElement("script");
  s.dataset.goatcounter = `https://${code}.goatcounter.com/count`;
  s.async = true;
  s.src = "https://gc.zgo.at/count.js";
  document.head.appendChild(s);
}

export function trackEvent(eventName, detail = "") {
  if (typeof window === "undefined") return;
  if (!Array.isArray(window.__hkFloodEvents)) {
    window.__hkFloodEvents = [];
  }
  const entry = {
    name: String(eventName || "unknown"),
    detail: String(detail || ""),
    ts: Date.now()
  };
  window.__hkFloodEvents.push(entry);
  if (window.__hkFloodEvents.length > 200) {
    window.__hkFloodEvents.shift();
  }

  try {
    if (window.goatcounter && typeof window.goatcounter.count === "function") {
      window.goatcounter.count({
        path: `event/${entry.name}`,
        title: entry.detail || entry.name,
        event: true
      });
    }
  } catch (_) {
    // Never let analytics break UX
  }
}
