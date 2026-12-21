/**
 * Client-Side Shareable Result Card PNG Generator (1080x1080)
 * Renders a crisp, civic-grade social sharing card (for WhatsApp / IG / LinkedIn)
 * directly on an HTML5 Canvas with zero external server required.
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

export async function downloadShareCard(payload) {
  const {
    lang = "tc",
    name,
    district,
    coordsText,
    scenarioText,
    elevText,
    gaugeCode,
    localTideText,
    rainText,
    riskBadgeText,
    riskColor = "#22d3ee",
    riskBg = "rgba(34, 211, 238, 0.16)",
    riskDesc = "",
    timelineRows = [],
    authorName = "Hin",
    shareUrl = ""
  } = payload;

  const isTc = lang === "tc";
  const fontStack =
    '"Inter", "Noto Sans TC", "PingFang HK", "Microsoft JhengHei", system-ui, sans-serif';

  const W = 1080;
  const H = 1080;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const ctx = c.getContext("2d");

  // 1. Background gradient
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#071122");
  bg.addColorStop(0.55, "#0b1930");
  bg.addColorStop(1, "#050b16");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle ambient glow
  const glow = ctx.createRadialGradient(880, 180, 30, 880, 180, 420);
  glow.addColorStop(0, "rgba(14, 165, 233, 0.22)");
  glow.addColorStop(1, "rgba(14, 165, 233, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // Outer frame
  roundRect(ctx, 42, 42, W - 84, H - 84, 34);
  ctx.strokeStyle = "rgba(148, 163, 184, 0.24)";
  ctx.lineWidth = 2;
  ctx.stroke();

  // 2. Top Brand Row
  roundRect(ctx, 84, 84, 62, 62, 16);
  const iconGrad = ctx.createLinearGradient(84, 84, 146, 146);
  iconGrad.addColorStop(0, "#0ea5e9");
  iconGrad.addColorStop(1, "#2563eb");
  ctx.fillStyle = iconGrad;
  ctx.fill();

  // Minimal wave mark
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 4.5;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(98, 124);
  ctx.quadraticCurveTo(107, 115, 115, 124);
  ctx.quadraticCurveTo(123, 133, 132, 124);
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.moveTo(115, 96);
  ctx.lineTo(127, 110);
  ctx.lineTo(103, 110);
  ctx.closePath();
  ctx.fill();

  ctx.textBaseline = "top";
  ctx.fillStyle = "#f8fafc";
  ctx.font = `800 32px ${fontStack}`;
  ctx.fillText(isTc ? "香港水浸風險圖" : "HK Flood Risk Map", 166, 86);
  ctx.fillStyle = "#94a3b8";
  ctx.font = `600 20px ${fontStack}`;
  ctx.fillText(
    isTc ? "官方 5m LiDAR 地形 · 氣候情景篩查" : "Official 5m LiDAR · Climate Screening Card",
    166,
    126
  );

  // Scenario pill (top-right)
  ctx.font = `700 18px ${fontStack}`;
  const scenStr = fitText(ctx, scenarioText, 380);
  const sw = ctx.measureText(scenStr).width + 36;
  roundRect(ctx, W - 84 - sw, 92, sw, 46, 23);
  ctx.fillStyle = "rgba(56, 189, 248, 0.14)";
  ctx.fill();
  ctx.strokeStyle = "rgba(56, 189, 248, 0.45)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = "#7dd3fc";
  ctx.fillText(scenStr, W - 84 - sw + 18, 105);

  // Divider
  ctx.strokeStyle = "rgba(148, 163, 184, 0.18)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(84, 178);
  ctx.lineTo(W - 84, 178);
  ctx.stroke();

  // 3. Location Headline
  ctx.fillStyle = "#f8fafc";
  ctx.font = `800 50px ${fontStack}`;
  ctx.fillText(fitText(ctx, name, W - 168), 84, 210);

  ctx.fillStyle = "#94a3b8";
  ctx.font = `600 24px ${fontStack}`;
  ctx.fillText(fitText(ctx, `${district} · ${coordsText}`, W - 168), 84, 276);

  // 4. Risk Badge Banner
  roundRect(ctx, 84, 326, W - 168, 96, 22);
  ctx.fillStyle = riskBg;
  ctx.fill();
  ctx.strokeStyle = riskColor;
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = riskColor;
  ctx.font = `800 30px ${fontStack}`;
  ctx.fillText(fitText(ctx, riskBadgeText, W - 216), 112, 344);
  if (riskDesc) {
    ctx.fillStyle = "#e2e8f0";
    ctx.font = `500 20px ${fontStack}`;
    ctx.fillText(fitText(ctx, riskDesc, W - 216), 112, 384);
  }

  // 5. Three Key Stat Cards
  const cardY = 452;
  const cardGap = 20;
  const cardW = (W - 168 - cardGap * 2) / 3;
  const cards = [
    {
      label: isTc ? "LiDAR 地面高程" : "LiDAR Elevation",
      val: elevText,
      color: "#22d3ee"
    },
    {
      label: isTc ? `該區水位 (${gaugeCode})` : `Local Tide (${gaugeCode})`,
      val: localTideText,
      color: "#fbbf24"
    },
    {
      label: isTc ? "1 小時設計雨量" : "1-hr Design Rain",
      val: rainText,
      color: "#fb7185"
    }
  ];

  cards.forEach((card, i) => {
    const cx = 84 + i * (cardW + cardGap);
    roundRect(ctx, cx, cardY, cardW, 134, 20);
    ctx.fillStyle = "rgba(255, 255, 255, 0.05)";
    ctx.fill();
    ctx.strokeStyle = "rgba(148, 163, 184, 0.2)";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = "#94a3b8";
    ctx.font = `700 18px ${fontStack}`;
    ctx.fillText(fitText(ctx, card.label, cardW - 40), cx + 22, cardY + 26);

    ctx.fillStyle = card.color;
    ctx.font = `800 36px ${fontStack}`;
    ctx.fillText(fitText(ctx, card.val, cardW - 40), cx + 22, cardY + 68);
  });

  // 6. 2030–2100 Progression Table
  const tblY = 618;
  const tblH = 290;
  roundRect(ctx, 84, tblY, W - 168, tblH, 22);
  ctx.fillStyle = "rgba(255, 255, 255, 0.04)";
  ctx.fill();
  ctx.strokeStyle = "rgba(148, 163, 184, 0.2)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = "#e2e8f0";
  ctx.font = `700 22px ${fontStack}`;
  ctx.fillText(
    isTc ? "2030–2100 氣候推算比較" : "2030–2100 Climate Risk Comparison",
    112,
    tblY + 22
  );

  // Header row
  const colX = [112, 290, 500, 700];
  const hdrY = tblY + 64;
  ctx.fillStyle = "#94a3b8";
  ctx.font = `700 18px ${fontStack}`;
  ctx.fillText(isTc ? "年份" : "Year", colX[0], hdrY);
  ctx.fillText(isTc ? "推算潮位" : "Local Tide", colX[1], hdrY);
  ctx.fillText(isTc ? "1hr 雨量" : "1-hr Rain", colX[2], hdrY);
  ctx.fillText(isTc ? "初步評估" : "Est. Impact", colX[3], hdrY);

  ctx.strokeStyle = "rgba(148, 163, 184, 0.18)";
  ctx.beginPath();
  ctx.moveTo(112, hdrY + 32);
  ctx.lineTo(W - 112, hdrY + 32);
  ctx.stroke();

  timelineRows.slice(0, 5).forEach((row, idx) => {
    const ry = hdrY + 46 + idx * 36;
    if (row.active) {
      roundRect(ctx, 100, ry - 6, W - 200, 32, 8);
      ctx.fillStyle = "rgba(56, 189, 248, 0.14)";
      ctx.fill();
    }
    ctx.fillStyle = row.active ? "#ffffff" : "#cbd5e1";
    ctx.font = `${row.active ? "800" : "600"} 19px ${fontStack}`;
    ctx.fillText(row.yearLabel, colX[0], ry);
    ctx.fillText(row.tideLabel, colX[1], ry);
    ctx.fillText(row.rainLabel, colX[2], ry);
    ctx.fillStyle = row.isFlooded ? "#fb7185" : row.isRainHigh ? "#fb923c" : "#34d399";
    ctx.fillText(fitText(ctx, row.impactLabel, 250), colX[3], ry);
  });

  // 7. Footer (Disclaimer + Author + URL)
  ctx.fillStyle = "#64748b";
  ctx.font = `500 17px ${fontStack}`;
  ctx.fillText(
    isTc
      ? "本圖僅供公眾教育及初步參考，並非專業工程意見；如需正式評估，請諮詢註冊專業工程師。"
      : "Public education & screening only — not professional engineering advice. Consult an RPE for formal assessment.",
    84,
    938
  );

  ctx.fillStyle = "#94a3b8";
  ctx.font = `700 19px ${fontStack}`;
  ctx.fillText(fitText(ctx, authorName, 440), 84, 976);

  if (shareUrl) {
    ctx.fillStyle = "#38bdf8";
    ctx.font = `600 17px ${fontStack}`;
    const urlStr = fitText(ctx, shareUrl.replace(/^https?:\/\//, ""), 520);
    const uw = ctx.measureText(urlStr).width;
    ctx.fillText(urlStr, W - 84 - uw, 978);
  }

  // Trigger download
  const slug = String(name || "location")
    .replace(/[^\w\u4e00-\u9fff-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28) || "location";
  const filename = `hk-flood-risk-${slug}.png`;

  await new Promise((resolve) => {
    c.toBlob((blob) => {
      if (!blob) return resolve();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      resolve();
    }, "image/png");
  });
}
