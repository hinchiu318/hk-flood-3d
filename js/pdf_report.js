/**
 * Pure Client-Side A4 PDF 1.4 Screening Brief Generator
 * Renders a crisp 1240×1754 white-paper A4 report on HTML5 Canvas (full native
 * CJK + English font rendering) and wraps the JPEG stream directly into a valid
 * ISO PDF 1.4 binary for instant download — zero window.print() hang/timeout!
 */

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fitText(ctx, text, maxWidth) {
  let s = String(text || "");
  if (ctx.measureText(s).width <= maxWidth) return s;
  while (s.length > 1 && ctx.measureText(s + "…").width > maxWidth) {
    s = s.slice(0, -1);
  }
  return s + "…";
}

function wrapLines(ctx, text, maxWidth, maxLines = 4) {
  const raw = String(text || "").replace(/\s+/g, " ").trim();
  if (!raw) return [];
  const lines = [];
  let current = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = current + ch;
    if (ctx.measureText(next).width > maxWidth && current.length > 0) {
      lines.push(current.trim());
      current = ch === " " ? "" : ch;
      if (lines.length === maxLines - 1) {
        const rest = (current + raw.slice(i + 1)).trim();
        if (rest) lines.push(fitText(ctx, rest, maxWidth));
        return lines;
      }
    } else {
      current = next;
    }
  }
  if (current.trim()) lines.push(current.trim());
  return lines;
}

function sanitizeFilename(name) {
  const cleaned = String(name || "location")
    .replace(/[\\/:*?"<>|\s]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 42);
  return cleaned || "location";
}

/**
 * Wrap a JPEG Uint8Array inside a minimal, strictly valid A4 PDF 1.4 document.
 */
function buildPdfFromJpeg(jpegBytes, imgW, imgH) {
  const enc = new TextEncoder();
  const chunks = [];
  let total = 0;
  const offsets = [0];

  const pushBytes = (bytes) => {
    chunks.push(bytes);
    total += bytes.length;
  };
  const pushStr = (s) => pushBytes(enc.encode(s));
  const startObj = (num) => {
    offsets[num] = total;
    pushStr(`${num} 0 obj\n`);
  };
  const endObj = () => pushStr("\nendobj\n");

  const pageW = 595.28; // A4 width in pt
  const pageH = 841.89; // A4 height in pt

  pushStr("%PDF-1.4\n");
  pushBytes(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  startObj(1);
  pushStr("<< /Type /Catalog /Pages 2 0 R >>");
  endObj();

  startObj(2);
  pushStr("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  endObj();

  startObj(3);
  pushStr(
    `<< /Type /Page /Parent 2 0 R /Resources << /XObject << /Im0 4 0 R >> >> /MediaBox [0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)}] /Contents 5 0 R >>`
  );
  endObj();

  startObj(4);
  pushStr(
    `<< /Type /XObject /Subtype /Image /Width ${imgW} /Height ${imgH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`
  );
  pushBytes(jpegBytes);
  pushStr("\nendstream");
  endObj();

  const contentStream = `q\n${pageW.toFixed(2)} 0 0 ${pageH.toFixed(2)} 0 0 cm\n/Im0 Do\nQ\n`;
  const contentBytes = enc.encode(contentStream);
  startObj(5);
  pushStr(`<< /Length ${contentBytes.length} >>\nstream\n`);
  pushBytes(contentBytes);
  pushStr("endstream");
  endObj();

  const xrefOffset = total;
  pushStr(`xref\n0 ${offsets.length}\n`);
  pushStr("0000000000 65535 f \n");
  for (let i = 1; i < offsets.length; i++) {
    pushStr(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }
  pushStr(
    `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  );

  return new Blob(chunks, { type: "application/pdf" });
}

function drawBox(ctx, x, y, w, h, fill, stroke, radius = 12) {
  roundRect(ctx, x, y, w, h, radius);
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }
}

export async function downloadPdfReport(reportCtx, t) {
  const isTc = reportCtx.lang === "tc";
  const fontStack =
    '"Inter", "Noto Sans TC", "PingFang HK", "Microsoft JhengHei", system-ui, sans-serif';

  const W = 1240;
  const H = 1754;
  const padX = 68;
  const contentW = W - padX * 2;

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");

  // White paper background
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, H);

  // Subtle top brand stripe
  ctx.fillStyle = "#0284c7";
  ctx.fillRect(0, 0, W, 12);

  let y = 58;
  const today = new Date().toLocaleDateString(isTc ? "zh-HK" : "en-GB");

  // Header left
  ctx.fillStyle = "#0f172a";
  ctx.font = `800 30px ${fontStack}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText(fitText(ctx, t.printReportTitle, contentW * 0.6), padX, y);

  ctx.fillStyle = "#475569";
  ctx.font = `500 18px ${fontStack}`;
  ctx.fillText(fitText(ctx, reportCtx.authorName || "Hin", contentW * 0.58), padX, y + 40);

  // Header right meta
  ctx.textAlign = "right";
  ctx.fillStyle = "#334155";
  ctx.font = `600 16px ${fontStack}`;
  ctx.fillText(`${t.printGeneratedAt}: ${today}`, W - padX, y + 2);
  ctx.fillStyle = "#0369a1";
  ctx.font = `600 15.5px ${fontStack}`;
  ctx.fillText(
    fitText(ctx, `${t.printScenarioLabel}: ${reportCtx.scenarioText}`, contentW * 0.44),
    W - padX,
    y + 26
  );
  if (reportCtx.probText) {
    ctx.fillStyle = "#475569";
    ctx.font = `500 14.5px ${fontStack}`;
    ctx.fillText(fitText(ctx, reportCtx.probText, contentW * 0.44), W - padX, y + 48);
  }

  ctx.textAlign = "left";
  y += 86;
  ctx.strokeStyle = "#0284c7";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(padX, y);
  ctx.lineTo(W - padX, y);
  ctx.stroke();
  y += 28;

  // Location Title & Coords
  ctx.fillStyle = "#0f172a";
  ctx.font = `800 40px ${fontStack}`;
  ctx.fillText(fitText(ctx, reportCtx.name, contentW), padX, y);
  y += 52;

  ctx.fillStyle = "#475569";
  ctx.font = `500 19px ${fontStack}`;
  ctx.fillText(
    fitText(
      ctx,
      `${reportCtx.district || ""} · ${t.fieldCoords || "Coords"}: ${reportCtx.coordsText || ""}`,
      contentW
    ),
    padX,
    y
  );
  y += 42;

  // 3 KPI Stat Cards
  const gap = 18;
  const kpiW = (contentW - gap * 2) / 3;
  const kpiH = 104;
  const kpis = [
    { lbl: t.fieldLidarElev || "Elevation", val: reportCtx.elevText || "--", color: "#0369a1" },
    {
      lbl: `${reportCtx.gaugeCode || "--"} ${isTc ? "推算海平面" : "Proj. Sea Level"}`,
      val: reportCtx.localTideText || "--",
      color: "#0f172a"
    },
    {
      lbl: reportCtx.rainZoneLabel
        ? `${t.climateRainInc} (${reportCtx.rainZoneLabel})`
        : t.climateRainInc,
      val: reportCtx.rainText || "0 mm/h",
      color: "#c2410c"
    }
  ];
  kpis.forEach((k, i) => {
    const kx = padX + i * (kpiW + gap);
    drawBox(ctx, kx, y, kpiW, kpiH, "#f8fafc", "#cbd5e1", 12);
    ctx.fillStyle = "#64748b";
    ctx.font = `700 14.5px ${fontStack}`;
    ctx.fillText(fitText(ctx, k.lbl, kpiW - 28), kx + 16, y + 18);
    ctx.fillStyle = k.color;
    ctx.font = `800 30px ${fontStack}`;
    ctx.fillText(fitText(ctx, k.val, kpiW - 28), kx + 16, y + 48);
  });
  y += kpiH + 24;

  // Risk Screening Summary Box
  const riskLines = wrapLines(ctx, reportCtx.riskDesc, contentW - 44, 3);
  const riskBoxH = 88 + riskLines.length * 26;
  drawBox(ctx, padX, y, contentW, riskBoxH, "#f0f9ff", "#7dd3fc", 12);
  ctx.fillStyle = "#0369a1";
  ctx.font = `800 17px ${fontStack}`;
  ctx.fillText(t.fieldSurgeImpact || "Screening Risk Summary", padX + 20, y + 18);
  ctx.fillStyle = "#0f172a";
  ctx.font = `800 24px ${fontStack}`;
  ctx.fillText(fitText(ctx, reportCtx.riskBadgeText, contentW - 44), padX + 20, y + 46);
  ctx.fillStyle = "#334155";
  ctx.font = `500 18px ${fontStack}`;
  riskLines.forEach((ln, idx) => {
    ctx.fillText(ln, padX + 20, y + 82 + idx * 26);
  });
  y += riskBoxH + 22;

  // Dutch Floor & Basement Consequence Box
  if (reportCtx.floorConsequence) {
    const fc = reportCtx.floorConsequence;
    const flbl = t.floorImpactLabels || { upper: "Upper", street: "Street", basement: "Basement" };
    const rowItems = [
      { k: flbl.upper, v: fc.upper },
      { k: flbl.street, v: fc.street },
      { k: flbl.basement, v: fc.basement }
    ];
    const fcLines = rowItems.map((it) => ({
      k: it.k,
      lines: wrapLines(ctx, it.v, contentW - 190, 2)
    }));
    let bodyH = 0;
    fcLines.forEach((r) => (bodyH += Math.max(1, r.lines.length) * 26 + 10));
    const fcBoxH = 74 + bodyH + 26;
    drawBox(ctx, padX, y, contentW, fcBoxH, "#f8fafc", "#cbd5e1", 12);
    ctx.fillStyle = "#0284c7";
    ctx.font = `800 17px ${fontStack}`;
    ctx.fillText(fitText(ctx, t.floorImpactTitle || "Floor & Basement Impact", contentW - 220), padX + 20, y + 18);

    // Badge
    const badgeColor =
      fc.cls === "is-severe"
        ? "#be123c"
        : fc.cls === "is-high"
        ? "#c2410c"
        : fc.cls === "is-warn"
        ? "#b45309"
        : "#047857";
    const badgeBg =
      fc.cls === "is-severe"
        ? "#ffe4e6"
        : fc.cls === "is-high"
        ? "#ffedd5"
        : fc.cls === "is-warn"
        ? "#fef3c7"
        : "#d1fae5";
    ctx.font = `700 15px ${fontStack}`;
    const bw = Math.min(220, ctx.measureText(fc.badge).width + 24);
    drawBox(ctx, W - padX - 20 - bw, y + 13, bw, 30, badgeBg, badgeColor, 15);
    ctx.fillStyle = badgeColor;
    ctx.textAlign = "center";
    ctx.fillText(fitText(ctx, fc.badge, bw - 12), W - padX - 20 - bw / 2, y + 20);
    ctx.textAlign = "left";

    let ry = y + 58;
    fcLines.forEach((r) => {
      ctx.fillStyle = "#0f172a";
      ctx.font = `700 17px ${fontStack}`;
      ctx.fillText(r.k, padX + 20, ry);
      ctx.fillStyle = "#334155";
      ctx.font = `500 17px ${fontStack}`;
      r.lines.forEach((ln, li) => {
        ctx.fillText(ln, padX + 160, ry + li * 26);
      });
      ry += Math.max(1, r.lines.length) * 26 + 10;
    });
    ctx.fillStyle = "#64748b";
    ctx.font = `400 13.5px ${fontStack}`;
    ctx.fillText(fitText(ctx, t.floorImpactCaveat || "", contentW - 40), padX + 20, y + fcBoxH - 28);
    y += fcBoxH + 22;
  }

  // Climate Comparison Table
  const tlRows = reportCtx.timelineRows || [];
  if (tlRows.length > 0) {
    const rowH = 44;
    const tblH = 54 + 42 + tlRows.length * rowH + 18;
    drawBox(ctx, padX, y, contentW, tblH, "#ffffff", "#cbd5e1", 12);
    ctx.fillStyle = "#0284c7";
    ctx.font = `800 17px ${fontStack}`;
    ctx.fillText(t.timelineTableTitle || "Climate Comparison", padX + 20, y + 18);

    const ty = y + 52;
    const colX = [padX + 20, padX + 270, padX + 510, padX + 740];
    ctx.fillStyle = "#f1f5f9";
    ctx.fillRect(padX + 2, ty, contentW - 4, 40);
    ctx.fillStyle = "#334155";
    ctx.font = `700 16px ${fontStack}`;
    ctx.fillText(t.timelineColYear || "Year", colX[0], ty + 11);
    ctx.fillText(t.timelineColTide || "Surge Level", colX[1], ty + 11);
    ctx.fillText(t.timelineColRain || "1hr Rain", colX[2], ty + 11);
    ctx.fillText(t.timelineColDepth || "Est. Impact", colX[3], ty + 11);

    tlRows.forEach((r, i) => {
      const ry = ty + 40 + i * rowH;
      if (r.active) {
        ctx.fillStyle = "#e0f2fe";
        ctx.fillRect(padX + 2, ry, contentW - 4, rowH);
      }
      ctx.strokeStyle = "#e2e8f0";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padX + 2, ry + rowH);
      ctx.lineTo(W - padX - 2, ry + rowH);
      ctx.stroke();

      ctx.fillStyle = "#0f172a";
      ctx.font = `${r.active ? "800" : "600"} 17px ${fontStack}`;
      ctx.fillText(fitText(ctx, r.yearLabel, 230), colX[0], ry + 13);
      ctx.fillText(fitText(ctx, r.tideLabel, 220), colX[1], ry + 13);
      ctx.fillText(fitText(ctx, r.rainLabel, 210), colX[2], ry + 13);
      ctx.fillStyle = r.isFlooded ? "#be123c" : r.isRainHigh ? "#c2410c" : "#047857";
      ctx.font = `700 17px ${fontStack}`;
      ctx.fillText(fitText(ctx, r.impactLabel, W - padX - colX[3] - 20), colX[3], ry + 13);
    });
    y += tblH + 22;
  }

  // Historical Event OR Nearest 3 DSD Sites
  if (reportCtx.historicalEvent) {
    const ev = reportCtx.historicalEvent;
    const sum = isTc ? ev.summary_tc : ev.summary_en;
    const rec = isTc ? ev.record_tc : ev.record_en;
    const sumLines = wrapLines(ctx, sum, contentW - 44, 3);
    const evH = 88 + sumLines.length * 25;
    drawBox(ctx, padX, y, contentW, evH, "#f0fdf4", "#86efac", 12);
    ctx.fillStyle = "#047857";
    ctx.font = `800 17px ${fontStack}`;
    ctx.fillText(`${t.badgeHistorical} (${ev.event_date || ""})`, padX + 20, y + 18);
    ctx.fillStyle = "#0f172a";
    ctx.font = `700 17px ${fontStack}`;
    ctx.fillText(fitText(ctx, rec, contentW - 44), padX + 20, y + 48);
    ctx.fillStyle = "#334155";
    ctx.font = `500 16px ${fontStack}`;
    sumLines.forEach((ln, idx) => ctx.fillText(ln, padX + 20, y + 78 + idx * 25));
    y += evH + 22;
  } else if (reportCtx.nearestSites?.length) {
    const ns = reportCtx.nearestSites.slice(0, 3);
    const nsH = 62 + ns.length * 36;
    drawBox(ctx, padX, y, contentW, nsH, "#f8fafc", "#cbd5e1", 12);
    ctx.fillStyle = "#0284c7";
    ctx.font = `800 17px ${fontStack}`;
    ctx.fillText(t.printNearestTitle || "Nearest DSD / Historical Sites", padX + 20, y + 18);
    ns.forEach((item, i) => {
      const nm = isTc ? item.loc.name_tc : item.loc.name_en;
      const distStr = t.distText ? t.distText(item.distKm) : `${item.distKm.toFixed(2)} km`;
      const ry = y + 54 + i * 36;
      ctx.fillStyle = "#0f172a";
      ctx.font = `600 17px ${fontStack}`;
      ctx.fillText(`• ${fitText(ctx, nm, contentW - 190)}`, padX + 22, ry);
      ctx.fillStyle = "#475569";
      ctx.textAlign = "right";
      ctx.fillText(distStr, W - padX - 22, ry);
      ctx.textAlign = "left";
    });
    y += nsH + 22;
  }

  // Method Note
  const methodLines = wrapLines(ctx, t.printMethodNote || "", contentW - 36, 4);
  if (methodLines.length) {
    const mH = 26 + methodLines.length * 24;
    if (y + mH < H - 190) {
      drawBox(ctx, padX, y, contentW, mH, "#f8fafc", "#e2e8f0", 10);
      ctx.fillStyle = "#475569";
      ctx.font = `500 15px ${fontStack}`;
      methodLines.forEach((ln, idx) => ctx.fillText(ln, padX + 18, y + 15 + idx * 24));
    }
  }

  // Verbatim RPE Legal Disclaimer Box pinned near bottom
  const discLines = wrapLines(ctx, t.rpeDisclaimerExact || "", contentW - 44, 3);
  const discH = 34 + discLines.length * 26;
  const discY = H - 96 - discH;
  drawBox(ctx, padX, discY, contentW, discH, "#fff1f2", "#e11d48", 12);
  ctx.fillStyle = "#881337";
  ctx.font = `700 17px ${fontStack}`;
  discLines.forEach((ln, idx) => ctx.fillText(ln, padX + 22, discY + 18 + idx * 26));

  // Footer
  ctx.fillStyle = "#64748b";
  ctx.font = `500 14px ${fontStack}`;
  ctx.textAlign = "left";
  ctx.fillText(
    fitText(ctx, reportCtx.shareUrl || window.location.href, contentW - 220),
    padX,
    H - 64
  );
  ctx.textAlign = "right";
  ctx.fillText(`${isTc ? "香港水浸風險圖（初步篩查）" : "HK Flood Risk Map (Screening)"} · ${today}`, W - padX, H - 64);

  // Encode JPEG -> PDF 1.4 Blob
  const jpegBlob = await new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("Canvas JPEG encoding failed"))),
      "image/jpeg",
      0.92
    );
  });
  const jpegBytes = new Uint8Array(await jpegBlob.arrayBuffer());
  const pdfBlob = buildPdfFromJpeg(jpegBytes, W, H);

  const dateTag = new Date().toISOString().slice(0, 10);
  const filename = `hk-flood-report-${sanitizeFilename(reportCtx.name)}-${dateTag}.pdf`;
  const url = URL.createObjectURL(pdfBlob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);

  return { filename, byteLength: pdfBlob.size };
}
