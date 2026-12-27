export const I18N = {
  tc: {
    appTitle: "香港水浸風險圖",
    appSubtitle: "指示性初步篩查・非官方預測",
    liveStatusLoading: "正在連接香港天文台實時數據…",
    liveStatusClear: "天文台現時無水浸或暴雨警告",
    liveStatusWarnPrefix: "生效警告：",
    liveUpdated: "更新",
    searchPlaceholder: "搜尋全港任何屋苑、大廈、街道或水浸點（如：太古城、大澳）…",
    searchGroupMapped: "渠務署／歷史水浸點",
    searchGroupGov: "全港地址／屋苑／地標（政府官方查詢）",
    searchSearching: "正在查詢香港政府地理資訊…",
    searchNoResult: "找不到相符地點，請輸入屋苑、街道或地區名稱。",
    badgeCustomSpot: "自選位置・個人水浸風險檢查",
    customSpotDefaultName: "自選地圖位置",
    timelineTableTitle: "現況・2050・2100 氣候推算對比",
    timelineColYear: "年份",
    timelineColTide: "風暴潮水位",
    timelineColDepth: "預計影響",
    timelineFootnote: "註：暴雨積水以各年份 MHHW＋SLR 單向尾水計算；風暴潮水深以該站極端水位計算。",
    timelineSafe: "高於水位",
    timelineOcean: "海面 / 河道",
    timelineDepth: (d) => `水深 ~${d.toFixed(2)}m`,
    nearestRisksTitle: "附近最近渠務署／歷史水浸風險點",
    distText: (km) => (km < 1 ? `${Math.round(km * 1000)} 米` : `${km.toFixed(2)} 公里`),
    legendTitle: "海岸水深",
    depthBands: ["0.15–0.6m 腳踝", "0.6–1.5m 齊腰", "1.5–2.5m 過頭", ">2.5m 極端"],
    depthVisualBtn: "圖解",
    depthVisualTitle: "預計水深高度對照（人・車・樓層）",
    depthVisualSub: "水深 < 0.15 m 不顯示｜左下四色分級屬海岸層；暴雨層色階為 0.15–0.30m 琥珀、0.30–0.60m 橙、0.60–1.20m 紅橙、≥1.20m 一律洋紅（不再加深），點擊水深上限約 5.10 m。",
    miniIcmDepthGraphicTitle: "水深高度實感對照",
    todayTideShort: (curr, peak) =>
      peak !== null
        ? `今日潮 ${curr.toFixed(2)}m · 峰 ${peak.toFixed(2)}m`
        : `今日潮 ${curr.toFixed(2)}m`,
    mobileNearBtn: "定位查風險",
    mobileControlsBtn: "控制面板",
    nearMeBtn: "定位檢查附近風險與地勢",
    nearMeChecking: "正在定位…",
    nearMeDenied: "未能取得定位權限，請改用搜尋欄查閱你的地區。",
    nearMeResult: (distKm, name, elevStr) =>
      distKm < 0.8
        ? `⚠️ 位置高程 ${elevStr}，距風險點「${name}」僅 ${Math.round(distKm * 1000)} 米，請高度戒備！`
        : `位置高程 ${elevStr}；最近風險點「${name}」約 ${distKm.toFixed(1)} 公里。`,
    layerTitle: "圖層顯示",
    layerGroupSim: "水浸模擬（核心）",
    layerGroupData: "官方紀錄與實時數據（DSD / HKO）",
    layerGroupAdv: "進階底圖與雨水渠管 (3)",
    layerLidarFlood: "海岸風暴潮（5m 靜態）",
    layerPluvial: "極端暴雨積水（35m 2D）",
    layerCoastal: "沿岸低窪／當風區 (26)",
    layerWorks: "進行中排水工程 (16)",
    layerBlockage: "容易淤塞地點 (239)",
    layerUrban: "暴雨參考熱點 (12)",
    layerHistorical: "歷史水浸實錄 (2017–2023)",
    layerRainfall: "天文台實時雨量 (18區)",
    layerTerrain: "3D 立體地形（5m LiDAR）",
    layerBuildings: "3D 建築物",
    layerStormPipes: "雨水渠管與沙井（CSDI 參考）",
    stormPipeLoading: "正在載入渠務署雨水渠管資料…",
    stormPipeError: "未能載入雨水渠管資料，請稍後再試。",
    stormPipeZoomHint: "放大地圖（約 1:40,000 或以上）即可顯示雨水渠管；沙井於更近距離顯示。",
    stormPipeNote: "只顯示雨水系統（渠管、多排管、箱形暗渠／隧道及沙井）。放大至街道層級後可點擊任何一條渠，即時查看 CSDI 官方管徑、渠底高程、估算滿管排洪能力（m³/s）及潮位頂托狀態（非 1D 動態管網模擬）。",
    pipeKindLabels: ["雨水渠管", "多排雨水渠管", "箱形暗渠／隧道"],
    pipeSizeLabel: "斷面尺寸",
    pipeMaterialLabel: "物料",
    pipeLengthLabel: "長度",
    pipeInvertLabel: "渠底高程 (mPD)",
    pipeSlopeLabel: "坡度",
    pipeCapacityLabel: "估算滿管流量 (Q)",
    pipeVelLabel: "滿管流速 (v)",
    pipeNominalSlopeTag: "（預設 1:200）",
    pipeMissingInvert: "CSDI 未提供",
    pipeAdverseSlope: "（異常／反坡）",
    pipeTideSubmerged: (mpd, gName) => `🚨 整段浸沒頂托：海平面 +${mpd.toFixed(2)}m 高於暗渠頂板（${gName}）`,
    pipeTidePartial: (mpd, gName) => `⚠️ 部分頂托：海平面 +${mpd.toFixed(2)}m 高於下游渠底（${gName}）`,
    pipeTideFree: (mpd, gName) => `✅ 自由排海：下游渠底高於海平面 +${mpd.toFixed(2)}m（${gName}）`,
    pipeTideNoIl: "ℹ️ 欠下游渠底高程，未能直接判斷潮位頂托。",
    pipeHoverHint: "點擊查看尺寸及排洪估算",
    pipePopupFootnote: "註：滿管流量及流速按 Manning n=0.015 近似估算；未計入 1D 動態頂水、淤塞及局部水頭損失。",
    surgeTitle: "氣候海平面與重現期模擬",
    modeClimate: "氣候推算",
    modeCustom: "自訂 mPD",
    climateYearLabel: "推算年份（DSD 基準：IPCC AR6）",
    climateYearPresent: "現況",
    climateYearLabels: { present: "現況", "2050": "2050 世紀中", "2100": "2100 世紀末" },
    climateStationNote: "🔵 藍色海岸層（5m 靜態水位）｜四站極端海平面（SLR＋風暴潮）；未計海堤及越浪，近無堤防情景",
    climatePluvialNote: (slrM, isDry) =>
      isDry
        ? "🟠 橙色 2D 暴雨層：正常大潮情景無降雨"
        : `🟠 橙色 35m 暴雨層尾水：日常高潮 MHHW${slrM > 0 ? ` + ${slrM.toFixed(2)}m SLR` : "（現況）"}（非上列極端風暴潮；複合模擬請用 MiniICM 2D）`,
    climateSspLabel: "排放情景",
    sspSub: { "SSP2-4.5": "中等暖化", "SSP5-8.5": "高排放" },
    climateBoundLabel: "推算值",
    boundMedian: "中位數",
    boundUpper: "上限",
    climateRpLabel: "極端天氣每年發生機率 (AEP) [重現期 (Return Period)]",
    rpLabels: {
      highTide: "大潮",
      "2": "50%",
      "5": "20%",
      "10": "10%",
      "20": "5%",
      "50": "2%",
      "100": "1%",
      "200": "0.5%"
    },
    rpSubLabels: {
      highTide: "常態",
      "2": "2年",
      "5": "5年",
      "10": "10年",
      "20": "20年",
      "50": "50年",
      "100": "100年",
      "200": "200年"
    },
    rpFullLabels: {
      highTide: "正常大潮",
      "2": "每年 50%（2年一遇）",
      "5": "每年 20%（5年一遇）",
      "10": "每年 10%（10年一遇）",
      "20": "每年 5%（20年一遇）",
      "50": "每年 2%（50年一遇）",
      "100": "每年 1%（100年一遇）",
      "200": "每年 0.5%（200年一遇）"
    },
    rpProbLine: (rp) => {
      if (rp === "highTide") {
        return "概率解讀（參考英國 EA AEP）：正常天文大潮屬每年多次重現之常態潮位（非極端重現期）";
      }
      const T = Number(rp);
      if (!T || T <= 0) return "";
      const aep = 100 / T;
      const aepStr = aep >= 1 ? String(Math.round(aep)) : aep.toFixed(1);
      const p30 = (1 - Math.pow(1 - 1 / T, 30)) * 100;
      const p30Str = p30 >= 99.5 ? ">99" : String(Math.round(p30));
      return `每年 ${aepStr}% 機率 ＝ 30 年按揭期內約 ${p30Str}% 機率遇上至少一次（即傳統「${T}年一遇」）`;
    },
    rp30Short: (rp) => {
      const T = Number(rp);
      if (!T || T <= 0) return "";
      const p30 = (1 - Math.pow(1 - 1 / T, 30)) * 100;
      const p30Str = p30 >= 99.5 ? ">99" : String(Math.round(p30));
      return `30年按揭期 ~${p30Str}%`;
    },
    rpProbShort: (rp) => {
      if (rp === "highTide") return "常態天文大潮";
      const T = Number(rp);
      if (!T || T <= 0) return "";
      const aep = 100 / T;
      const aepStr = aep >= 1 ? String(Math.round(aep)) : aep.toFixed(1);
      const p30 = (1 - Math.pow(1 - 1 / T, 30)) * 100;
      const p30Str = p30 >= 99.5 ? ">99" : String(Math.round(p30));
      return `每年 ${aepStr}%｜30年按揭期 ~${p30Str}%`;
    },
    floorImpactTitle: "樓層與地庫影響翻譯（參考荷蘭 Overstroomik.nl）",
    floorImpactLabels: { upper: "樓上單位", street: "地面／道路", basement: "地庫／機電" },
    floorImpactLevels: [
      {
        badge: "<0.15m 低風險",
        cls: "is-dry",
        upper: "單位乾爽，無明顯直接水浸影響。",
        street: "低於 15 cm 顯示門檻，無明顯大範圍路面積水。",
        basement: "下沉式車道仍宜定期檢查沙井、截水溝及抽水泵。"
      },
      {
        badge: "0.15–0.30m 腳踝",
        cls: "is-warn",
        upper: "1 樓或以上單位一般乾爽，主要影響出入路段。",
        street: "腳踝深度積水，低底盤車輛及行人需留意局部封路。",
        basement: "下沉式地庫出入口須及早架設擋水板及確保截水溝暢通。"
      },
      {
        badge: "0.30–0.60m 小腿至膝",
        cls: "is-warn",
        upper: "1 樓或以上單位一般乾爽，但地下出入及接駁或受阻。",
        street: "貼近私家車車門底及排氣管，行車容易拋錨。",
        basement: "地庫停車場、地下大堂、電掣房及𨋢槽出現明顯入水及停電風險。"
      },
      {
        badge: "0.60–1.50m 齊腰",
        cls: "is-high",
        upper: "1 樓或以上單位多維持乾爽，但可能面臨停水停電及升降機暫停。",
        street: "齊腰深水，切勿涉水或強行駕駛進入低窪路段。",
        basement: "地下商舖、大堂、地庫車位（含電動車充電）及機電房面對嚴重淹浸風險。"
      },
      {
        badge: "≥1.50m 嚴重",
        cls: "is-severe",
        upper: "2 樓或以上一般仍可避險，切勿落地下／地庫移車。",
        street: "嚴重水浸，道路中斷，需依從官方緊急撤離及救援指引。",
        basement: "地面及地庫層極高危，屋苑機電系統、車輛及財物恐蒙受重大損失。"
      }
    ],
    floorImpactCaveat: "註：按此情景較高之海岸或暴雨篩查水深推算；實際影響視乎個別大廈地台高程、擋水板及地庫泵房設計。",
    climateSlr: "海平面",
    climateRainInc: "1小時設計雨量",
    climateRainBenchLbl: "天文台雨量 (2a)",
    climateRainZonesNote: "🟠 渠務署 SDM 四區 1 小時設計雨量（Table 2a–2d）",
    climateArea: "海岸淹浸",
    fieldRainImpact: "極端暴雨內澇及複合水浸評估",
    rainDryHighTide: "正常天文大潮（未計極端暴雨）",
    rainCustomOff: "請切換至「氣候推算」以評估重現期極端暴雨強度",
    rainZoneLabels: {
      hko: "天文台總部區 (Table 2a)",
      tms: "大帽山區 (Table 2b)",
      wlantau: "大嶼山西區 (Table 2c)",
      ndist: "北區 (Table 2d)"
    },
    rainZoneShort: {
      hko: "天文台 2a",
      tms: "大帽山 2b",
      wlantau: "大嶼山西 2c",
      ndist: "北區 2d"
    },
    rainTailwaterLine: (mhhwMpd, slrM, gaugeName) =>
      `排水口尾水邊界：MHHW${slrM > 0 ? ` + SLR (+${slrM.toFixed(2)}m)` : ""} = +${mhhwMpd.toFixed(2)} mPD（${gaugeName}，單向排海）`,
    rainDepthLine: (d) =>
      d >= 5.08
        ? "全港 35m 物理 2D 預計積水：達 5.10 m 顯示上限（35m 網格多見於陡峭山谷、河道或橋涵阻隔格，並非真實街道水深）"
        : `全港 35m 物理 2D 預計積水：約 ${d.toFixed(2)} m（顯示上限 5.10 m）`,
    rainIntensityLine: (mm, incPct) =>
      `推算 1 小時雨量：${mm.toFixed(0)} mm/h${incPct > 0 ? `（較現況 +${incPct.toFixed(1)}%）` : "（現況基準）"}${mm >= 158.1 ? " · 超越2023世紀黑雨 (158.1mm)" : mm >= 70 ? ` · 約 ${(mm / 70).toFixed(1)}× 黑雨` : ""}`,
    pluvialLevels: [
      "35m 物理 2D 模擬：< 0.15 m（無明顯積水）",
      "⚠️ 輕度路面積水（0.15–0.30 m）",
      "⚠️ 明顯內澇積水（0.30–0.60 m）",
      "🚨 嚴重暴雨積水（≥ 0.60 m）"
    ],
    compoundAlert: "🚨 複合水浸警告：該處同時受高海平面頂托排水與極端暴雨影響，退水速度會大幅減慢！",
    timelineColRain: "1hr雨量",
    depthRainChip: "暴雨（≥1.2m洋紅）",
    climatePresentNote: "現況基準（不區分 SSP 排放情景）",
    customLevelLabel: "全港統一模擬水位 (mPD)",
    surgePresets: [
      { mpd: 0.0, short: "關閉", label: "隱藏水位模擬（僅顯示實時標記）" },
      { mpd: 2.4, short: "2.4m 大潮", label: "天文大潮參考水位 (+2.4 mPD)" },
      { mpd: 3.4, short: "3.4m T8", label: "八號風球風暴潮 (+3.4 mPD，近天鴿鰂魚涌 3.57m)" },
      { mpd: 4.7, short: "4.7m 山竹", label: "超強颱風山竹大埔滘紀錄 (+4.71 mPD)" },
      { mpd: 6.0, short: "6.0m 極端", label: "極端氣候超級風暴潮壓力測試 (+6.0 mPD)" }
    ],
    surgeAreaStat: (km2, mpd) =>
      mpd <= 0.1
        ? "拖動滑桿或點擊歷史颱風水位，按官方 LiDAR 高程即時模擬沿岸水浸範圍"
        : `依地政總署 LiDAR 地形及海岸連通計算：+${mpd.toFixed(1)} mPD 約影響 ${km2.toFixed(1)} 平方公里低窪地帶`,
    quickFlyTitle: "重點區域 3D 導覽",
    quickFlies: [
      { id: "overview", label: "全港鳥瞰" },
      { id: "dsd-26", label: "大澳" },
      { id: "dsd-14", label: "鯉魚門" },
      { id: "dsd-15", label: "杏花村" },
      { id: "works-09", label: "黃大仙工程" },
      { id: "chai-wan", label: "柴灣" },
      { id: "works-03", label: "元朗防洪壩" },
      { id: "shatin-shing-mun", label: "城門河" },
      { id: "works-04", label: "大埔工程" }
    ],
    badgeCoastal: "渠務署官方・沿岸低窪／當風住宅地區",
    badgeWorks: "渠務署官方・正在進行排水工程的地點",
    badgeBlockage: "渠務署官方・容易淤塞地點",
    badgeUrban: "公眾防災參考・歷史暴雨內澇熱點",
    badgeHistorical: "公開歷史記錄・重大水浸事件實錄",
    fieldEventDate: "事件日期",
    fieldEventRecord: "官方實錄雨量／潮位",
    fieldEventSummary: "當時實況摘要",
    fieldEventSource: "公開記錄出處",
    fieldLidarElev: "地政總署 LiDAR 地面高程",
    fieldSurgeImpact: "目前模擬水位影響",
    fieldTrigger: "主要水浸成因與背景",
    fieldMeasures: "渠務署防洪及應變措施",
    fieldHistory: "官方備註與參考資料",
    fieldLiveRain: "所屬地區實時過去一小時最高雨量",
    fieldCoords: "參考座標",
    officialLinkBtn: "查看渠務署官方詳情頁 ↗",
    officialPdfBtn: "下載渠務署容易淤塞地點一覽表 (PDF) ↗",
    officialCeddBtn: "土木工程拓展署沿岸災害研究 ↗",
    lidarDry: (mpd) => `高於 +${mpd.toFixed(2)} mPD 水位（未受海岸倒灌）`,
    lidarFlooded: (depth) => `⚠️ 海岸連通低窪區・預計水深約 ${depth.toFixed(2)} 米`,
    lidarOff: "請於左側選擇氣候推算年份／重現期或拖動水位滑桿",
    inspectorGaugeMeta: (gaugeName, mpd, summary) =>
      `適用潮汐站：${gaugeName}（極端風暴潮 +${mpd.toFixed(2)} mPD）｜${summary}`,
    cursorElevLabel: "LiDAR 高程",
    cursorOcean: "海面 / 河道",
    cursorFloodedTag: (d) => `水深 ~${d.toFixed(1)}m`,
    cursorSafeTag: "高於水位",
    checklistTitle: "風暴前／暴雨期間防災行動清單",
    coastalChecklist: [
      "八號或以上風球及大潮前，於門前加裝擋水板或堆放沙包，移走低層貴重物品及電器。",
      "切勿於沿岸低窪或當風海旁（如大澳、鯉魚門、杏花村、將軍澳南）追風觀浪。",
      "留意天文台風暴潮預警及民政事務總署開放的臨時庇護中心位置，必要時提早撤離。",
      "切勿將車輛停泊於沿海地下停車場或低窪路旁。"
    ],
    blockageChecklist: [
      "切勿將樹葉、雜物或垃圾棄置於路旁集水溝、沙井或渠道進水口附近。",
      "天文台預報暴雨前，留意渠務署緊急應變隊伍巡查及清理安排。",
      "暴雨期間如見進水口被枯枝垃圾堵塞或路面開始積水，請立即致電渠務署 24 小時熱線 2300 1110 報告。",
      "切勿徒手清理急流中的渠口雜物，亦勿強行涉水或駕車駛過積水路段。"
    ],
    worksChecklist: [
      "由於該區雨水排放系統改善工程仍在進行中（預計 2031 年年中前陸續完成），極端暴雨時周邊仍可能有水浸風險。",
      "紅雨或黑雨期間保持警覺，遠離工地低窪圍封範圍、明渠、河道及低窪行車隧道。",
      "預先檢查屋苑地下停車場及低層商舖擋水設施，並留意天文台最新警告。",
      "如遇水浸或渠道淤塞，立即致電渠務署 24 小時熱線 2300 1110。"
    ],
    urbanChecklist: [
      "紅雨或黑雨期間，遠離斜坡、明渠、河道（如城門河、林村河）及低窪行車隧道。",
      "如發現道路或商場地庫迅速積水，立即往高處撤離，切勿強行涉水或駕車駛過深水路段。",
      "提前清理露台及天台去水口雜物，避免雨水倒灌入屋。",
      "如遇渠道淤塞或水浸，立即致電渠務署 24 小時熱線 2300 1110 報告。"
    ],
    hotlinesTitle: "香港緊急求助及資訊熱線",
    hotlines: [
      { name: "緊急救援（警方／消防／救護）", num: "999" },
      { name: "渠務署 24 小時渠務熱線（報告水浸／淤塞）", num: "2300 1110" },
      { name: "政府 1823 熱線（臨時庇護中心查詢）", num: "1823" },
      { name: "天文台「打電話問天氣」", num: "1878 200" }
    ],
    shareBtn: "複製連結",
    shareCardBtn: "結果卡 PNG",
    shareWaBtn: "WhatsApp",
    printPdfBtn: "PDF 報告",
    printPdfGenerating: "正在生成 PDF…",
    printPdfDone: "✓ 已下載 PDF",
    printPdfError: "PDF 生成失敗",
    shareCopied: "已複製連結！",
    shareCardSaving: "生成中…",
    guideBtn: "模型與免責",
    assumptionsTrigger: "ℹ️ 模型假設與限制說明",
    donateBtn: "打賞",
    donateTitle: "自願打賞",
    donateIntro: "本地圖為個人開發的公益防災工具，所有功能永久免費、無廣告，亦不會因為打賞與否而有任何差別。如果覺得有用，歡迎自願打賞支持伺服器、數據整理及後續更新，感謝！",
    donateNote: "打賞純屬自願，不設退款；本站並非政府機構，亦與渠務署、天文台、地政總署無任何隸屬或官方合作關係。",
    donateFpsCopy: "複製",
    donateFpsCopied: "已複製！",
    donateSetupTitle: "收款方式設定中",
    donateSetupHint: "網站管理員可於 data/donate.json 填入 PayMe 連結、轉數快 FPS ID、Buy Me a Coffee 連結或放入收款 QR 碼圖片（如 ./data/donate_qr.png），儲存後即會於此顯示。",
    rainAssumptionNote: "假設：全港 35m 物理 2D 淺水波預計算（13 場按現況/2050/2100 分組 · Bates 2010 · 渠務署 SDM 官方 4 區雨量 Table 2a–2d · Table 9 MHHW+SLR 單向尾水 · 山坡 SCS-CN=72、市區 30 mm/h 等效去水 · 截洪隧道攔截 · <0.15m 不顯示、2cm 編碼顯示上限 5.10m · 色階：0.15–0.30m 琥珀／0.30–0.60m 橙／0.60–1.20m 紅橙／≥1.20m 一律洋紅）。2100 年屬維持現有基建下之壓力測試（Do-Nothing Baseline）。",
    inquiryBtn: "講座 / 查詢",
    inquiryMobileBtn: "查詢",
    inquiryModalTitle: "關於作者・講座／工作坊／顧問查詢",
    inquiryTypeLabel: "查詢類別",
    inquiryTypes: [
      { id: "talk", label: "講座 / 分享會" },
      { id: "workshop", label: "企業 / 學校工作坊" },
      { id: "advisory", label: "屋苑 / 機構初步顧問" },
      { id: "media", label: "傳媒訪問 / 轉載" }
    ],
    inquiryNameLabel: "稱呼及機構（選填）",
    inquiryNamePh: "例如：陳小姐 / XX 物業管理 / XX 中學",
    inquiryContactLabel: "聯絡電郵或電話（方便回覆）",
    inquiryContactPh: "例如：name@example.com 或 WhatsApp 電話",
    inquirySendingBtn: "傳送中…",
    inquirySentOk: "已成功發送查詢！我收到後會盡快回覆你。",
    inquirySendErr: "傳送暫時未能完成，已將查詢內容複製到剪貼簿，請稍後再試。",
    inquiryNeedContact: "請留下電郵或電話以便回覆。",
    inquiryMsgLabel: "查詢內容（地點、日期、人數或主題）",
    inquiryMsgPh: "請簡述你想了解的水浸風險地點、講座對象或合作細節…",
    inquirySubmitBtn: "發送查詢",
    inquiryDirectEmailBtn: "直接寄電郵",
    inquiryExternalFormBtn: "開啟網上查詢表單 ↗",
    inquiryCopiedOk: "已整理並複製你的查詢內容！管理員可於 data/site_config.json 填入電郵或表單網址直接接收查詢。",
    inquiryMailOpened: "已開啟電郵軟件並預填查詢內容（如未彈出，亦可手動複製下面內容）。",
    inquiryNeedMsg: "請先簡述查詢內容。",
    authorCtaTitle: "需要屋苑／企業水浸風險簡介或講座？",
    authorCtaBtn: "講座／工作坊／顧問查詢 →",
    lastUpdatedLabel: (d) => `最後更新：${d}`,
    rpeDisclaimerExact: "本圖僅供公眾教育及初步參考，並非專業工程意見；如需正式評估，請諮詢註冊專業工程師。",
    modalCanTitle: "本模型做到啲乜",
    modalCanList: [
      "以地政總署 5m 官方 LiDAR 地形顯示 3D 高程（mPD）及靜態海平面連通的海岸淹浸範圍（近無堤防情景）。",
      "同步套用 4 個潮汐站流域推算（現況至 2100 年、正常大潮至 200 年一遇）。",
      "以全港 35m 物理 2D 淺水波（Bates et al. 2010 · SDM 4 區降雨 Table 2a–2d ＋ Table 9 MHHW 尾水）及按需點擊式 MiniICM（約 10–35m；另設局部約 1.2 公里專業 1D–2D 篩查模式）作指示性暴雨積水深度、DEFRA HR 風險及高潮頂托評估。",
      "整合渠務署三大官方易水浸地點、歷史重大水浸實錄與天文台實時警告、雨量及潮位。"
    ],
    modalCannotTitle: "本模型做唔到啲乜",
    modalCannotList: [
      "全港 35m 暴雨層與一般 MiniICM 2D 模式（附近街道／整個流域）並無作 1D 地下渠網水力演算，只以等效去水率（mm/h）近似；僅當在 MiniICM 內手動選用「專業 1D–2D」模式時，才會於約 1.2 公里局部範圍運行篩查級 1D–2D 耦合。兩種情況均未計地下蓄洪池（如大坑東、跑馬地）、抽水站及實時閘門控制（RTC），並非設計用 DIA。",
      "未計入個別屋苑擋水板、防浪牆／海堤細節、抽水站效能、動態潮波演算或越堤巨浪衝擊（海岸層屬靜態水位，接近無堤防情景）。",
      "全港 35m 暴雨層與 MiniICM 屬公眾初步篩查級水深估算（<150 mm 不顯示；全港層點擊上限約 5.10 m、≥1.20 m 均顯示同一洋紅），2100 年屬維持現有基建之壓力測試，並非官方水浸預測。",
      "不能取代法定水浸影響評估（DIA）、保險核保或專業工程簽核報告。"
    ],
    modalTitle: "方法說明、免責聲明與數據來源",
    printReportTitle: "香港水浸風險圖｜一頁地點篩查摘要",
    printGeneratedAt: "報告產生日期",
    printScenarioLabel: "篩查情景",
    printNearestTitle: "附近最近渠務署／歷史水浸點",
    printMethodNote: "公開數據與方法備註：本報告結合地政總署 5m LiDAR（3D 地形及靜態海岸層）、渠務署三大易水浸地點、天文台開放數據、SDM 4 區降雨（Table 2a–2d）及全港 35m 物理 2D 淺水波預計算（<150 mm 不顯示，點擊上限約 5.10 m；此全港層未含 1D 地下渠網管徑與蓄洪池）。本圖僅供公眾教育及初步參考，並非專業工程意見。",
    legendHistorical: "歷史重大水浸實錄",
    miniIcmTitle: "集水區追蹤與 2D 淺水波即時模擬",
    miniIcmBadge: "MiniICM 2D",
    miniIcmDesc: "選擇暴雨級別與地下去水情況，即時模擬附近街道及低窪位置積水深度與風險（<15cm 不顯示）。",
    miniIcmModeLocal: "附近街道（1.2公里）",
    miniIcmModeCatchment: "整個流域至海口",
    miniIcmModePro1d2d: "⚡ 專業 1D–2D（CSDI 公開渠網）",
    miniIcmModeLocalHint: "聚焦點擊點周邊 1.2 公里街道與建築（約 10m 精細格距），並自動計入上游匯流雨水。",
    miniIcmModeCatchmentHint: "由山頂集水區一直模擬至出海口，方便查看整個流域匯水及高潮頂托（大範圍會自動放粗格距）。",
    miniIcmModePro1d2dHint: "載入 1.2 公里內 CSDI 官方公開雨水渠與箱形暗渠（優先 ≥450mm；候選少於 20 條時放寬至 ≥300mm，少於 10 條時放寬至 ≥225mm 並含未標尺寸渠，上限 300 條），缺漏渠底以拓撲內插或覆土估算，並運行 1D Preissmann Slot ＋ 2D 雙向耦合模擬（沙井頂水溢流與路面回流）。",
    miniIcmLayerDepth: "水深 (m)",
    miniIcmLayerRisk: "風險分級 (DEFRA HR)",
    miniIcmBuildingsToggle: "套用建築物阻擋水流（OpenFreeMap）",
    miniIcmRainLabel: "1 小時總雨量",
    miniIcmRainPresets: [
      { v: 30, label: "黃雨 30", cls: "is-amber" },
      { v: 50, label: "紅雨 50", cls: "is-red" },
      { v: 70, label: "黑雨 70", cls: "is-black" },
      { v: 160, label: "世紀黑雨 160", cls: "is-extreme" }
    ],
    miniIcmRainHintAuto: (zoneLabel, zoneMm, hkoMm) =>
      `已自動套用此點降雨分區：${zoneLabel} ${zoneMm} mm/h${zoneMm !== hkoMm ? `（左欄 ${hkoMm} mm/h 為天文台基準 Table 2a）` : ""}；可拖動微調或選暴雨信號。`,
    miniIcmRainHintCustom: (zoneLabel, zoneMm) =>
      `手動自訂雨量（此點情景分區基準：${zoneLabel} ${zoneMm} mm/h）`,
    miniIcmRainResetBtn: "↺ 跟回分區值",
    miniIcmDrainLabel: "地下雨水渠去水能力",
    miniIcmDrainPresets: [
      { v: 0, label: "渠口淤塞 0" },
      { v: 30, label: "一般市區 30" },
      { v: 50, label: "良好新渠 50" }
    ],
    miniIcmDrainHint: "代表街道地下雨水渠每小時可排走的雨水（0＝模擬渠口淤塞；一般市區約 30–50 mm/h，超過便會開始路面積水）。",
    miniIcmDrainHintPro: "專業 1D–2D 模式已由 CSDI 公開雨水渠網（缺漏渠底經估算）承接排水；此數值僅作距渠超過 150 米之無渠地段後備。",
    miniIcmTideLabel: "出海口潮位邊界",
    miniIcmTideModes: { mhhw: "日常高潮", sdm11: "SDM Table 11", surge: "極端風暴潮" },
    miniIcmTideHints: {
      mhhw: (mpd) => `日常高潮 MHHW+SLR（+${mpd.toFixed(2)} mPD）：與全港 35m 暴雨層一致，適合評估純暴雨排水。`,
      sdm11: (mpd, pairRp) => `渠務署 SDM Table 11 Case I（配 ${pairRp} 年海平面 +${mpd.toFixed(2)} mPD）：官方工程設計河海組合標準。`,
      surge: (mpd) => `極端風暴潮複合（+${mpd.toFixed(2)} mPD）：同時套用左側極端風暴潮水位，屬最嚴峻壓力測試。`
    },
    miniIcmRunBtn: "▶ 追蹤集水區並模擬",
    miniIcmRunProBtn: "▶ 運行專業 1D–2D 耦合模擬",
    miniIcmRunningBtn: "正在計算…",
    miniIcmClearBtn: "✕ 清除",
    miniIcmOceanHint: "請點擊陸地位置以追蹤上游集水區及運行 2D 洪水模擬。",
    miniIcmStageTrace: "追蹤 35m D8 集水區與出海口…",
    miniIcmStagePipes: "載入 CSDI 公開渠網並修復拓撲…",
    miniIcmStageDem: "載入 LiDAR 數碼地形…",
    miniIcmStageSolve: "運行 2D 淺水波演算…",
    miniIcmStageSolvePro: "運行 1D–2D 雙向耦合演算…",
    miniIcmProPanelTitle: "⚡ 1D–2D 管網耦合診斷 (CSDI 公開渠網)",
    miniIcmProEmptyNote: "此 1.2 公里範圍內未發現主要官方 CSDI 雨水渠（≥225mm），已自動改用純 2D 淺水波模擬。",
    miniIcmProLegendFree: "<80% 順流",
    miniIcmProLegendNear: "80–100% 接近滿管",
    miniIcmProLegendSur: "滿管頂水",
    miniIcmProLegendMh: "沙井溢流",
    miniIcmProKpiNet: "1D 渠網規模",
    miniIcmProKpiSur: "沙井頂水溢流 (1D→2D)",
    miniIcmProKpiRet: "路面回流入渠 (2D→1D)",
    miniIcmProKpiOut: "1D 峰值排水 / 流速",
    miniIcmProIlLabel: (known, interp, est) => `CSDI 渠底高程完整度：實測 ${known}% · 拓撲內插 ${interp}% · 覆土估算 ${est}%`,
    miniIcmProDisclaimer: "篩查級 1D–2D 耦合（自動拓撲修復）；未計地下蓄洪池、抽水站與實時閘門控制（RTC），並非設計用 DIA。",
    miniIcmProMhPopupTitle: "沙井頂水溢流 (1D→2D)",
    miniIcmProPipePopupTitle: "模擬 1D 渠管水力狀態",
    miniIcmProIlSrcLabels: ["覆土估算", "拓撲內插", "CSDI 實測"],
    miniIcmProSurRatioLabel: "最高充滿度",
    miniIcmProPeakQLabel: "峰值流量",
    miniIcmProPeakVLabel: "峰值流速",
    miniIcmProVol12Label: "1D→2D 溢流量",
    miniIcmProVol21Label: "2D→1D 回流量",
    miniIcmProPeakHeadLabel: "最高水頭",
    miniIcmProGroundLabel: "地面 / 渠底",
    miniIcmKpiArea: "上游集水區",
    miniIcmKpiGrid: "網格 / 耗時",
    miniIcmKpiPtDepth: "此點最高水深",
    miniIcmKpiMaxDepth: "區內最高水深",
    miniIcmKpiSpeed: "最大流速",
    miniIcmKpiMass: "質量誤差",
    miniIcmKpiRisk: "此點風險 (HR)",
    miniIcmKpiHighArea: "高/極高危面積",
    miniIcmRiskLabels: ["無", "低", "中", "高", "極高"],
    miniIcmPlayBtn: "▶ 播放",
    miniIcmPauseBtn: "⏸ 暫停",
    miniIcmPeakBtn: "峰值水深",
    miniIcmHydroLegend: "青線：此點水深 · 橙虛線：區內峰值 · 藍柱：暴雨強度",
    miniIcmPluvialDimmed: "已自動淡化全港 35m 暴雨圖層，避免與 MiniICM 2D 水深圖層重疊（按「清除」即恢復）。",
    miniIcmAssumptionsTitle: "ℹ️ MiniICM 2D 模型假設與限制（點擊展開）",
    miniIcmAssumptionsList: [
      "【雙層暴雨架構】第一層全港 35m 暴雨圖層已全面升級為物理 2D 淺水波預計算（採用渠務署 SDM 官方 4 區雨量 Table 2a–2d 及 Table 9 MHHW 尾水）；MiniICM 2D 則於點擊後按需計算 ~10m 高解像街道水深、建築物繞流、雙向風暴潮複合模擬與 DEFRA HR 風險分級。",
      "【2D 淺水波與建築物阻擋】於地政總署 LiDAR 地形（LOD2 約 10m 或 LOD1 約 35m，上限 ≤22,500 格）求解 Bates et al. (2010) 局部慣性淺水波方程；收緊集水點貼齊範圍（±35m、高差 ±1.5m）避免吸錯隔籬河道；支援 OpenFreeMap 建築物多邊形光柵化阻擋水流，並以正水深通量限制確保體積守恆。",
      "【截洪隧道、外部支流頂托與靜水潮位】已於 D8 建圖加入港島西、荔枝角、荃灣 3 條主要雨水排放隧道及大潭／城門／大欖山邊截洪溝（≥45 mPD 攔截上游山洪）；自動偵測並注入下游外部大支流歷線（模擬大河匯流頂托，主河道走廊加闊至 ±2 格）；海岸連通低地於 t=0 靜水預充至潮位（消除起動流速尖峰）。",
      "【Urban/Rural 分離徑流與空間糙率】自動按高程（≥25 mPD）或坡度（≥0.10）區分市區平地（Manning n=0.025、初損 1mm、逕流係數 0.85 扣除渠網收水）與天然山坡（Manning n=0.070、SCS-CN 入滲 CN=72、Ia=0.05S），減少山坡徑流高估；「附近街道（1.2公里）」模式的上游山坡匯流採用渠務署 SDM Bransby-Williams 集流時間。",
      "【雙向海岸風暴潮與風險分級】海岸邊界採用雙向堰流方程：低潮時讓陸地積水排海，高潮／風暴潮（mPD 高於沿岸地面）時允許海水湧入低窪區，實現暴雨＋潮汐複合模擬。風險分級按 DEFRA HR 指標 h×(v+0.5) 劃分：低 <0.75、中 0.75–1.25、高 1.25–2.0、極高 ≥2.0。",
      "【未計項目及用途限制】一般 MiniICM 2D 模式（附近街道／整個流域）並無將地下雨水渠管作 1D 管網水力演算，僅以「地下雨水渠去水能力 (mm/h)」滑桿近似收水能力（水深 <150 mm 不顯示）。僅當手動選用「專業 1D–2D」模式時，才會於約 1.2 公里局部範圍載入 CSDI 公開渠網作篩查級 1D–2D 耦合（尺寸門檻按疏密調整、缺漏渠底會估算）；仍未計地下蓄洪池、抽水站、實時閘門控制（RTC）及微細路緣／擋水牆，並非設計用 DIA。"
    ],
    miniIcmNote: "假設：MiniICM 2D（約 10–35m · 市區平地逕流係數 0.85 / n=0.025；山坡 ≥25 mPD 或坡度 ≥0.10 用 SCS-CN=72 / n=0.070 · 建築物阻擋 · 雙向海岸潮位 · DEFRA HR 風險分級 · 90 分鐘暴雨＋退水 · <150mm 不顯示）。",
    modalAssumptionsTitle: "核心模型假設與使用限制（請細閱）",
    modalAssumptions: [
      "【海岸風暴潮模擬】以地政總署 5m 數碼地形（LiDAR DTM）進行「海岸連通靜態淹浸（Bathtub）」與河道橋樑穿通估算，並套用 4 個官方潮汐站流域分區（NP/QB、TPK、TBT、大澳）。模型未計入微細防浪牆／海堤、擋水板、抽水站實時效能、動態潮波演算及越堤海浪，接近無堤防情景。",
      "【第一層：全港 35m 物理 2D 暴雨內澇層】已由舊版 D8/TWI 經驗指數全面升級為 Bates et al. (2010) 2D 局部慣性淺水波預計算（13 場按現況／2050／2100 分組：現況與 2050 各 2/10/50/200 年、2100 為 2/10/50 年＋SSP2-4.5/SSP5-8.5 兩場 200 年，中間重現期於該年份內線性內插，質量誤差 0.00%）。採用渠務署《雨水排放系統手冊》(SDM Corr. 1/2024 & SDM 2018) 官方 4 區降雨（Table 2a–2d）、各年份對應之 Corr. 1/2022 Table 9 四站 MHHW＋SLR 單向尾水頂托、3 條主要截洪隧道及截洪溝、山坡 SCS-CN=72 入滲與市區 30 mm/h 等效排水。輸出屬篩查用水深估算：< 150 mm 不顯示；以 2 cm 一級編碼，點擊顯示上限約 5.10 m（經抽查現況 50 年 743 個飽和格 ≈0.94 km²：82.5% 屬 ≥25 mPD 陡峭山谷／溝壑，17.5% 屬河道或局部低窪／橋涵格）；地圖色階為 0.15–0.30 m 琥珀、0.30–0.60 m 橙、0.60–1.20 m 紅橙、≥1.20 m 一律洋紅（不再加深；左下四級水深圖例僅對應海岸層）。2100 年結果屬維持現有基建不升級下之氣候壓力測試（Do-Nothing Baseline）。",
      "【地下渠網 1D 模擬範圍與限制】全港 35m 暴雨層與一般 MiniICM 2D 模式並未載入管徑與渠底高程作 1D 管網水力演算，僅以均勻等效去水率（如 30 mm/h）近似排水。僅在 MiniICM 內選用「專業 1D–2D」模式時，才會於約 1.2 公里局部範圍運行篩查級 1D–2D 耦合（載入 CSDI 公開渠網，優先 ≥450 mm 並按疏密放寬至 ≥300／≥225 mm，最多 300 條；缺漏渠底經拓撲內插或覆土估算）。所有模式均未計地下蓄洪池（如大坑東、跑馬地）、抽水站及實時閘門控制（RTC），並非設計用 DIA。",
      "【第二層即時 2D 模擬（MiniICM 2D）】於瀏覽器 Web Worker 先以 35m LiDAR D8 追蹤上游集水區（已納入港島西、荔枝角及荃灣 3 條雨水排放隧道與大潭／城門／大欖山邊截洪溝 ≥45 mPD 攔截）及外部下游大支流匯流頂托，再於有界限網格（≤22,500 格，約 10–35m）求解 Bates (2010) 2D 淺水波方程，支援 3 種出海口潮位邊界（日常 MHHW+SLR／SDM Table 11 設計組合／左側極端風暴潮複合）、SDM 4 區預設雨量、Urban/Rural 分離徑流（市區平地逕流係數 0.85；山坡 ≥25 mPD 或坡度 ≥0.10 用 SCS-CN=72, Ia=0.05S）、空間糙率（n=0.025/0.070）、OpenFreeMap 建築物阻擋、雙向海岸潮位與靜水預充初值及 DEFRA HR 風險分級（<150 mm 不顯示）。顯示期間自動淡化全港 35m 暴雨圖層。",
      "【複合水浸提示】當地點同時位於暴雨積水區（≥ 150 mm）且地面高程低於或接近「該區推算海平面 + 1.5 米」時，會標記高潮頂托排水（Tide-locking）複合風險。",
      "【雨水渠管參考圖層】可選的雨水渠管圖層只將渠務署公開渠圖記錄（經 CSDI 發布，與地政總署 GeoInfo Map 所示相同）中的雨水渠管、多管、雨水箱形暗渠／隧道及雨水沙井幾何疊加於地圖上，只供參考位置；不包括污水及合流渠，不含管徑、坡度或流量計算，亦不會改變暴雨內澇潛勢層的計算結果。",
      "【高程與潮位基準】所有地形與推算海平面均以香港主水平基準（mPD）計量；天文台開放數據今日天文潮（原為海圖基準 mCD）已換算為 mPD（mPD = mCD − 0.146），且僅為天文潮預測（未含即時風暴潮增水）。"
    ],
    modalValidationTitle: "歷史重大水浸實錄 vs 模型表現（誠實對照）",
    modalValidationIntro: "註：求解器「質量誤差 0.00%」只證明體積守恆，不代表水深準確。以下以 7 宗公開記錄事件對照現有 5m 海岸層與 35m 全港暴雨層（60 分鐘設計雨型），誠實交代強弱項：",
    modalValidationCols: ["歷史事件（公開記錄）", "實況簡述", "模型結果", "判斷／限制"],
    modalValidationRows: [
      { event: "柴灣迴旋處／環翠邨（2023.9 黑雨）", obs: "路面及停車場嚴重水浸逾 1 米", model: "35m 暴雨 50/200 年：附近 ~1.18–1.25 m", verdict: "吻合", cls: "match", note: "盆地地形及山坡匯流掌握良好。" },
      { event: "觀塘道／開源道（2023.9 黑雨）", obs: "主幹道積水至車輪／齊腰", model: "35m 暴雨 50/200 年：附近 ~0.68–0.84 m", verdict: "吻合", cls: "match", note: "市區谷地匯水走廊反映準確。" },
      { event: "大澳永安街（2018 山竹）", obs: "風暴潮海水倒灌及胸", model: "5m 海岸 50 年（+3.84 mPD）：約 1.8–2.8 m", verdict: "吻合", cls: "match", note: "低窪沿岸靜態連通淹浸吻合。" },
      { event: "沙田城門河沿岸（2018 山竹）", obs: "單車徑及行人路淹沒", model: "5m 海岸大埔滘 +4.41–4.71 mPD：沿岸淹沒", verdict: "吻合", cls: "match", note: "河道橋樑穿通估計正確。" },
      { event: "杏花邨海旁及地庫（2017 天鴿／2018 山竹）", obs: "越堤巨浪越過海堤湧入地庫", model: "5m 靜態海岸（+3.66 mPD）：僅海旁邊緣", verdict: "部分低估", cls: "partial", note: "靜態 bathtub 未計巨浪越堤及地庫坡道倒灌。" },
      { event: "黃大仙中心北館及龍翔道（2023.9 黑雨）", obs: "地庫商場及下穿道路嚴重淹浸", model: "35m 60 分鐘暴雨：附近僅 ~0.11–0.18 m", verdict: "明顯低估", cls: "limit", note: "35m 網格抹平下凹通道，且 2023 黑雨屬 12–24 小時長歷時＋渠口淤塞；改用 MiniICM ~10m（去水=0）較貼近。" },
      { event: "石澳道／耀興道（2023.9 黑雨）", obs: "嚴重山泥傾瀉及路陷", model: "僅見陡谷水流／飽和格", verdict: "非適用", cls: "limit", note: "本站並非岩土／山泥傾瀉模型。" }
    ],
    modalIntlTitle: "外國公開水浸圖 Practice 對照與取捨",
    modalIntlIntro: "本站借鏡外國「確率講得明、後果譯得清」的公眾溝通做法，但維持初步篩查邊界，不盲目疊加政府千萬級工程複雜度：",
    modalIntlItems: [
      { title: "英國 Environment Agency (EA)", desc: "分開河流／海與地表水（2m）；以年概率（AEP）統一買樓、規劃與保險語言，並備有／無堤防兩套。", note: "本站取捨：已引入年概率及 30 年按揭期遇上機率；維持 5m 海岸＋35m 暴雨篩查層級。" },
      { title: "荷蘭 Overstroomik.nl / Klimaateffectatlas", desc: "輸入郵編即講清幾深、邊層樓乾、點樣撤離，由概率轉為市民即懂嘅後果語言。", note: "本站取捨：已加入香港樓上單位 vs 地面／地庫車位／電掣房影響翻譯。" },
      { title: "新加坡 PUB", desc: "更新快嘅街道級水浸黑點名單（36 點），但公開層面冇邊界亦冇水深地圖。", note: "本站取捨：結合渠務署官方名單與互動地址級水深篩查，補上香港公開查詢空位。" },
      { title: "美國 FEMA / 香港 DSD SDM", desc: "FEMA 計波浪爬高及越浪；香港渠務署 SDM（2018／2022）工程設計標準已納入氣候變化增幅。", note: "本站取捨：靜態海岸層未計越浪（近無堤防情景）；本工具僅作公眾篩查，並非設計用 DIA。" }
    ],
    themeDark: "夜間模式",
    themeLight: "日間地圖",
    resetCam: "重設 3D 視角",
    togglePanel: "選單",
    rainUnit: "毫米",
    legendCoastal: "渠務署沿岸低窪區",
    legendWorks: "渠務署進行中排水工程",
    legendBlockage: "渠務署容易淤塞地點",
    legendUrban: "歷史暴雨熱點",
    modalIntro: "本工具屬指示性初步篩查地圖，並非官方水浸預測，亦非工程設計或正式風險評估。本圖僅供公眾教育及初步參考，並非專業工程意見；如需正式評估，請諮詢註冊專業工程師。網站整合地政總署 5m LiDAR 地形（海岸層及 3D 地形）、35m 全港物理 2D 暴雨模擬（及約 10–35m MiniICM）、渠務署三大官方分類及天文台實時數據，協助市民及早防災。",
    modalSourcesTitle: "官方數據來源與連結",
    modalSources: [
      "地政總署（LandsD）全港 5 米網格數碼地形模型（Whole_HK_DTM_5m，香港主水平基準 mPD）——驅動 3D 立體地形、靜態海岸風暴潮模擬層及實時高程查詢（全港暴雨模擬層為 35m 網格，MiniICM 為約 10–35m）。",
      "香港氣候變化海平面及極端風暴潮推算（IPCC AR6 SSP2-4.5／SSP5-8.5，CE77/2021 (DS) 研究）：簡化為渠務署 3 個基準年份（現況、2050 世紀中、2100 世紀末），涵蓋北角／鰂魚涌、大埔滘、尖鼻咀及大澳四個官方潮汐站之大潮及 2–200 年重現期極端水位與極端降雨增幅。",
      "渠務署（DSD）《容易淤塞地點》（239 個官方地點）：依據過去紀錄針對暴雨時易受樹葉、淤泥或垃圾堵塞進水口的地點，暴雨前派隊巡查清理。",
      "渠務署（DSD）《正在進行排水工程的地點》（16 個官方地點）：採循序漸進原則按本世紀中氣候變化標準推進改善工程，預計 2031 年年中前陸續完成。",
      "渠務署（DSD）《沿岸低窪或當風住宅地區》（26 個官方地點，CSDI dsd_rcd_1728893209259_45363）：針對海平面上升、風暴潮及越堤浪識別之沿岸住宅區。",
      "香港天文台（HKO）開放數據 API：實時天氣警告摘要（warnsum）、18 區實時雨量紀錄（rhrread）及 4 個官方潮汐站天文潮（HHOT / HLT）。"
    ],
    modalDisclaimer: "免責聲明：地圖上顯示的位置、範圍及 LiDAR 水位模擬（mPD）均為示意性質，僅供公眾防災教育及參考，未計入微細擋浪牆及抽水站實時效能。惡劣天氣下請務必遵循香港天文台、渠務署、警方及消防處之最新官方公布。",
    defaultCoastalTrigger: "極端天氣及氣候變化下之海平面上升、颱風風暴潮、越堤海浪及天文大潮疊加，對沿岸低窪或當風住宅構成水浸風險。",
    defaultCoastalRemark: "資料來源：渠務署官方《沿岸低窪或當風住宅地區》及 CSDI 空間數據（位置僅供參考）。",
    defaultBlockageTrigger: "暴雨期間雨水夾雜樹葉、淤泥或垃圾沖向集水溝或進水口，容易造成局部淤塞及頻繁路面水浸。",
    defaultBlockageMeasures: "當香港天文台預報暴雨將來臨時，渠務署緊急應變隊伍會於這些關鍵地點預先巡查；如發現淤塞，立即安排清理以維持排水系統正常運作。",
    defaultBlockageRemark: "資料來源：渠務署官方《容易淤塞地點》（共 239 個地點；位置及範圍僅供參考）。",
    defaultWorksTrigger: "為應對最新城市規劃及氣候變化（採本世紀中中等溫室氣體排放情景作設計標準，亦足以應對很高排放情景），現正推進排水改善工程；工程進行期間周邊區域仍可能有水浸風險。",
    defaultWorksMeasures: "渠務署現正推進多項雨水排放系統改善工程，預計於 2031 年年中前陸續完成；期間亦配合緊急抽水及臨時緩解措施保障市民安全。",
    defaultWorksRemark: "資料來源：渠務署官方《正在進行排水工程的地點》（共 16 個項目；位置及範圍僅供參考）。",
    listCount: (n) => `${n} 個地點`
  },
  en: {
    appTitle: "HK Flood Risk Map",
    appSubtitle: "Indicative Screening · Not Official Forecast",
    liveStatusLoading: "Connecting to Hong Kong Observatory live feed…",
    liveStatusClear: "No active HKO rainstorm, typhoon or flood warning",
    liveStatusWarnPrefix: "Active Warnings: ",
    liveUpdated: "Updated",
    searchPlaceholder: "Search ANY HK estate, building, road or risk site (e.g. Taikoo Shing)…",
    searchGroupMapped: "Mapped DSD & Flood Risk Sites",
    searchGroupGov: "All-HK Address & Landmark Search (HK Gov)",
    searchSearching: "Searching HK Gov GeoInfo…",
    searchNoResult: "No matching Hong Kong places found.",
    badgeCustomSpot: "Custom Spot · Personal Flood Risk Check",
    customSpotDefaultName: "Selected Map Location",
    timelineTableTitle: "Present · 2050 · 2100 Climate Comparison",
    timelineColYear: "Year",
    timelineColTide: "Surge Level",
    timelineColDepth: "Est. Impact",
    timelineFootnote: "Note: Rain ponding uses each horizon's MHHW+SLR tailwater; surge depth uses extreme storm surge.",
    timelineSafe: "Above level",
    timelineOcean: "Sea / River",
    timelineDepth: (d) => `~${d.toFixed(2)}m deep`,
    nearestRisksTitle: "Nearest DSD & Historical Flood Risk Sites",
    distText: (km) => (km < 1 ? `${Math.round(km * 1000)}m` : `${km.toFixed(2)} km`),
    legendTitle: "Coastal Depth",
    depthBands: ["0.15–0.6m Ankle", "0.6–1.5m Waist", "1.5–2.5m Deep", ">2.5m Severe"],
    depthVisualBtn: "Scale",
    depthVisualTitle: "Flood Depth Scale (Person · Car · Floor)",
    depthVisualSub: "Depths < 0.15 m hidden | The 4 bottom-left bands apply to the coastal layer only; pluvial colors are 0.15–0.30m amber, 0.30–0.60m orange, 0.60–1.20m red-orange, and ≥1.20m uniform magenta (no further darkening), with click readout capped at ~5.10 m.",
    miniIcmDepthGraphicTitle: "Visual Depth Comparison",
    todayTideShort: (curr, peak) =>
      peak !== null
        ? `Tide ${curr.toFixed(2)}m · pk ${peak.toFixed(2)}m`
        : `Tide ${curr.toFixed(2)}m`,
    mobileNearBtn: "Near Me",
    mobileControlsBtn: "Controls",
    nearMeBtn: "Check Risk & Elevation Near Me",
    nearMeChecking: "Locating…",
    nearMeDenied: "Location unavailable. Use the search bar to check your area.",
    nearMeResult: (distKm, name, elevStr) =>
      distKm < 0.8
        ? `⚠️ Elevation ${elevStr} — only ${Math.round(distKm * 1000)}m from "${name}". Prepare early!`
        : `Elevation ${elevStr}; nearest mapped location is "${name}" (${distKm.toFixed(1)} km away).`,
    layerTitle: "Map Layers",
    layerGroupSim: "Flood Simulation",
    layerGroupData: "Official Sites & Live Data (DSD / HKO)",
    layerGroupAdv: "3D Basemap & Stormwater Pipes (3)",
    layerLidarFlood: "Coastal Surge (5m Static)",
    layerPluvial: "Extreme Rain (35m 2D)",
    layerCoastal: "Coastal Low-lying (26)",
    layerWorks: "Drainage Works (16)",
    layerBlockage: "Blockage Hotspots (239)",
    layerUrban: "Rainstorm Hotspots (12)",
    layerHistorical: "Historical Floods (2017–2023)",
    layerRainfall: "HKO Live Rainfall (18)",
    layerTerrain: "3D Terrain (5m LiDAR)",
    layerBuildings: "3D Buildings",
    layerStormPipes: "Stormwater Pipes (CSDI Ref)",
    stormPipeLoading: "Loading DSD stormwater drainage records…",
    stormPipeError: "Could not load the stormwater pipe data. Please try again later.",
    stormPipeZoomHint: "Zoom in (about 1:40,000 or closer) to see stormwater pipes; manholes appear at closer zoom.",
    stormPipeNote: "Stormwater system only (pipes, multi-pipes, box culverts/tunnels & manholes). Zoom to street level and click any conduit to inspect official CSDI pipe size, invert levels, estimated Manning full-bore capacity (m³/s), and tide-locking status (not a 1D dynamic network model).",
    pipeKindLabels: ["Stormwater Pipe", "Multiple Pipes", "Box Culvert / Tunnel"],
    pipeSizeLabel: "Size",
    pipeMaterialLabel: "Material",
    pipeLengthLabel: "Length",
    pipeInvertLabel: "Invert (mPD)",
    pipeSlopeLabel: "Gradient",
    pipeCapacityLabel: "Est. Full Flow (Q)",
    pipeVelLabel: "Full Velocity (v)",
    pipeNominalSlopeTag: " (assumed 1:200)",
    pipeMissingInvert: "N/A in CSDI",
    pipeAdverseSlope: " (adverse / check)",
    pipeTideSubmerged: (mpd, gName) => `🚨 Fully submerged: sea +${mpd.toFixed(2)}m above crown (${gName})`,
    pipeTidePartial: (mpd, gName) => `⚠️ Partially tide-locked: sea +${mpd.toFixed(2)}m above DS invert (${gName})`,
    pipeTideFree: (mpd, gName) => `✅ Free outfall: DS invert above sea +${mpd.toFixed(2)}m (${gName})`,
    pipeTideNoIl: "ℹ️ Downstream invert missing — cannot evaluate tide-locking directly.",
    pipeHoverHint: "Click to inspect size & capacity",
    pipePopupFootnote: "Note: Full-bore Q & v estimated via Manning n=0.015; excludes dynamic 1D backwater, siltation & minor losses.",
    surgeTitle: "Climate Sea Level & Return Period",
    modeClimate: "Climate",
    modeCustom: "Custom mPD",
    climateYearLabel: "Horizon (DSD Baseline · IPCC AR6)",
    climateYearPresent: "Now",
    climateYearLabels: { present: "Now", "2050": "2050 Mid", "2100": "2100 End" },
    climateStationNote: "🔵 Blue Coastal Layer (5m Static) · 4-Gauge Extreme Sea Levels (SLR + Surge); excludes seawalls & wave overtopping (approx. undefended)",
    climatePluvialNote: (slrM, isDry) =>
      isDry
        ? "🟠 Orange 2D Rain Layer: dry weather (High Tide only)"
        : `🟠 Orange 35m Rain Outfall: MHHW${slrM > 0 ? ` + ${slrM.toFixed(2)}m SLR` : " (present)"} (normal high tide, not storm surge; use MiniICM 2D for compound)`,
    climateSspLabel: "Emission",
    sspSub: { "SSP2-4.5": "Moderate", "SSP5-8.5": "High Emiss." },
    climateBoundLabel: "Estimate",
    boundMedian: "Median",
    boundUpper: "Upper",
    climateRpLabel: "Annual Exceedance Probability (AEP) [Return Period]",
    rpLabels: {
      highTide: "High Tide",
      "2": "50%",
      "5": "20%",
      "10": "10%",
      "20": "5%",
      "50": "2%",
      "100": "1%",
      "200": "0.5%"
    },
    rpSubLabels: {
      highTide: "Normal",
      "2": "2-yr",
      "5": "5-yr",
      "10": "10-yr",
      "20": "20-yr",
      "50": "50-yr",
      "100": "100-yr",
      "200": "200-yr"
    },
    rpFullLabels: {
      highTide: "Normal High Tide",
      "2": "50% AEP (2-yr)",
      "5": "20% AEP (5-yr)",
      "10": "10% AEP (10-yr)",
      "20": "5% AEP (20-yr)",
      "50": "2% AEP (50-yr)",
      "100": "1% AEP (100-yr)",
      "200": "0.5% AEP (200-yr)"
    },
    rpProbLine: (rp) => {
      if (rp === "highTide") {
        return "Probability (UK EA AEP style): Normal astronomical high tide recurs multiple times each year (non-extreme baseline)";
      }
      const T = Number(rp);
      if (!T || T <= 0) return "";
      const aep = 100 / T;
      const aepStr = aep >= 1 ? String(Math.round(aep)) : aep.toFixed(1);
      const p30 = (1 - Math.pow(1 - 1 / T, 30)) * 100;
      const p30Str = p30 >= 99.5 ? ">99" : String(Math.round(p30));
      return `${aepStr}% Annual Exceedance Probability (AEP) = ~${p30Str}% chance at least once in a 30-yr mortgage (${T}-yr return period)`;
    },
    rp30Short: (rp) => {
      const T = Number(rp);
      if (!T || T <= 0) return "";
      const p30 = (1 - Math.pow(1 - 1 / T, 30)) * 100;
      const p30Str = p30 >= 99.5 ? ">99" : String(Math.round(p30));
      return `~${p30Str}% in 30-yr mortgage`;
    },
    rpProbShort: (rp) => {
      if (rp === "highTide") return "Recurring High Tide";
      const T = Number(rp);
      if (!T || T <= 0) return "";
      const aep = 100 / T;
      const aepStr = aep >= 1 ? String(Math.round(aep)) : aep.toFixed(1);
      const p30 = (1 - Math.pow(1 - 1 / T, 30)) * 100;
      const p30Str = p30 >= 99.5 ? ">99" : String(Math.round(p30));
      return `${aepStr}%/yr · ~${p30Str}% in 30-yr mortgage`;
    },
    floorImpactTitle: "Floor & Basement Impact Guide (Dutch Overstroomik.nl Style)",
    floorImpactLabels: { upper: "Upper Floors", street: "Ground / Road", basement: "Basement / E&M" },
    floorImpactLevels: [
      {
        badge: "<0.15m Low",
        cls: "is-dry",
        upper: "Units remain dry with no direct flood impact.",
        street: "Below 15 cm display threshold; no widespread road ponding.",
        basement: "Still inspect sump pumps & drains on sunken carpark ramps."
      },
      {
        badge: "0.15–0.30m Ankle",
        cls: "is-warn",
        upper: "1/F+ units generally stay dry; impacts access routes.",
        street: "Ankle-deep ponding; caution for low-clearance vehicles & pedestrians.",
        basement: "Deploy flood boards & check trench drains at sunken basement ramps."
      },
      {
        badge: "0.30–0.60m Knee",
        cls: "is-warn",
        upper: "1/F+ units generally stay dry; ground access may be disrupted.",
        street: "Near door-sill/exhaust height; vehicles likely to stall.",
        basement: "Clear inflow & outage risk for basement carparks, lobbies, switchrooms & lift pits."
      },
      {
        badge: "0.60–1.50m Waist",
        cls: "is-high",
        upper: "1/F+ units typically dry; lifts & power/water may be disrupted.",
        street: "Waist-deep — dangerous to wade or drive through.",
        basement: "Severe flood risk for G/F shops, lobbies, basements (incl. EV chargers) & E&M rooms."
      },
      {
        badge: "≥1.50m Severe",
        cls: "is-severe",
        upper: "2/F+ generally stays dry — never enter basements or wade out.",
        street: "Severe inundation; road closure & follow official evacuation advice.",
        basement: "Extreme risk to G/F, basements, building E&M systems & parked vehicles."
      }
    ],
    floorImpactCaveat: "Note: Based on the higher of coastal/pluvial screening depths for this scenario; actual impact depends on building podium height, flood boards & basement pumping.",
    climateSlr: "SLR",
    climateRainInc: "1-hr Design Rain",
    climateRainBenchLbl: "HKO Rain (2a)",
    climateRainZonesNote: "🟠 DSD SDM 4-Zone 1-hr Design Rain (Table 2a–2d)",
    climateArea: "Coastal Flood",
    fieldRainImpact: "Extreme Rainfall & Compound Risk",
    rainDryHighTide: "Normal Astronomical High Tide (dry weather)",
    rainCustomOff: "Switch to Climate mode to evaluate extreme return-period rainfall",
    rainZoneLabels: {
      hko: "HKO HQ Zone (Table 2a)",
      tms: "Tai Mo Shan Zone (Table 2b)",
      wlantau: "West Lantau Zone (Table 2c)",
      ndist: "North District Zone (Table 2d)"
    },
    rainZoneShort: {
      hko: "HKO HQ 2a",
      tms: "Tai Mo Shan 2b",
      wlantau: "W. Lantau 2c",
      ndist: "North Dist 2d"
    },
    rainTailwaterLine: (mhhwMpd, slrM, gaugeName) =>
      `Outfall Tailwater: MHHW${slrM > 0 ? ` + SLR (+${slrM.toFixed(2)}m)` : ""} = +${mhhwMpd.toFixed(2)} mPD (${gaugeName}, one-way)`,
    rainDepthLine: (d) =>
      d >= 5.08
        ? "Territory 35m 2D Est. Depth: 5.10 m display cap reached (typically a steep hillside ravine, river channel, or road-bridge artifact on 35m grid — not real street depth)"
        : `Territory 35m 2D Est. Depth: ~${d.toFixed(2)} m (display cap 5.10 m)`,
    rainIntensityLine: (mm, incPct) =>
      `Projected 1-hr Rain: ${mm.toFixed(0)} mm/h${incPct > 0 ? ` (+${incPct.toFixed(1)}% climate)` : " (present baseline)"}${mm >= 158.1 ? " · Exceeds 2023 Century Black Rain (158.1mm)" : mm >= 70 ? ` · ~${(mm / 70).toFixed(1)}× Black Rain` : ""}`,
    pluvialLevels: [
      "35m 2D Physics: < 0.15 m (no significant ponding)",
      "⚠️ Shallow road ponding (0.15–0.30 m)",
      "⚠️ Significant surface ponding (0.30–0.60 m)",
      "🚨 Severe rainstorm ponding (≥ 0.60 m)"
    ],
    compoundAlert: "🚨 Compound Flood Warning: High projected sea level may tide-lock gravity drains during extreme rainfall!",
    timelineColRain: "1hr Rain",
    depthRainChip: "Rain (≥1.2m magenta)",
    climatePresentNote: "Present baseline (SSP scenario not applicable)",
    customLevelLabel: "Uniform HK Water Level (mPD)",
    surgePresets: [
      { mpd: 0.0, short: "Off", label: "Hide surge inundation overlay" },
      { mpd: 2.4, short: "2.4m Tide", label: "Normal Astronomical High Tide (+2.4 mPD)" },
      { mpd: 3.4, short: "3.4m T8", label: "T8 Gale Surge (+3.4 mPD; Hato Quarry Bay 3.57m)" },
      { mpd: 4.7, short: "4.7m Peak", label: "Super Typhoon Mangkhut Tai Po Kau Peak (+4.71 mPD)" },
      { mpd: 6.0, short: "6.0m Max", label: "Extreme Climate Storm Surge Stress Test (+6.0 mPD)" }
    ],
    surgeAreaStat: (km2, mpd) =>
      mpd <= 0.1
        ? "Slide or pick a historic HK typhoon level to simulate real LiDAR coastal inundation"
        : `LandsD LiDAR sea-connected model: +${mpd.toFixed(1)} mPD inundates ~${km2.toFixed(1)} km² of low-lying terrain`,
    quickFlyTitle: "3D Guided Fly-To",
    quickFlies: [
      { id: "overview", label: "All HK" },
      { id: "dsd-26", label: "Tai O" },
      { id: "dsd-14", label: "Lei Yue Mun" },
      { id: "dsd-15", label: "Heng Fa Chuen" },
      { id: "works-09", label: "Wong Tai Sin" },
      { id: "chai-wan", label: "Chai Wan" },
      { id: "works-03", label: "YL Barrage" },
      { id: "shatin-shing-mun", label: "Shing Mun" },
      { id: "works-04", label: "Tai Po Works" }
    ],
    badgeCoastal: "DSD Official · Coastal Low-lying or Windy Residential Area",
    badgeWorks: "DSD Official · Drainage Improvement Works in Progress",
    badgeBlockage: "DSD Official · Location Prone to Blockage",
    badgeUrban: "Public Reference · Historical Rainstorm Hotspot",
    badgeHistorical: "Public Record · Historical Major Flood Event",
    fieldEventDate: "Event Date",
    fieldEventRecord: "Recorded Rain / Peak Tide",
    fieldEventSummary: "What Happened",
    fieldEventSource: "Public Source",
    fieldLidarElev: "LandsD LiDAR Ground Elevation",
    fieldSurgeImpact: "Simulated Surge Status",
    fieldTrigger: "Primary Flood Risk & Background",
    fieldMeasures: "DSD Protection & Response Measures",
    fieldHistory: "Official Notes & Reference",
    fieldLiveRain: "District Max Rainfall (Past Hour, HKO Live)",
    fieldCoords: "Reference Coordinates",
    officialLinkBtn: "Open Official DSD Project Page ↗",
    officialPdfBtn: "Download DSD Blockage Full List (PDF) ↗",
    officialCeddBtn: "CEDD Coastal Hazards Study ↗",
    lidarDry: (mpd) => `Above +${mpd.toFixed(2)} mPD sea level (not sea-flooded)`,
    lidarFlooded: (depth) => `⚠️ Sea-connected low ground · Est. depth ~${depth.toFixed(2)} m`,
    lidarOff: "Choose a climate projection or move the surge slider (mPD) to evaluate flood depth",
    inspectorGaugeMeta: (gaugeName, mpd, summary) =>
      `Tide Gauge: ${gaugeName} (Extreme Surge +${mpd.toFixed(2)} mPD) · ${summary}`,
    cursorElevLabel: "LiDAR Elev",
    cursorOcean: "Sea / Water",
    cursorFloodedTag: (d) => `Flooded ~${d.toFixed(1)}m`,
    cursorSafeTag: "Above surge",
    checklistTitle: "Before & During Storm Action Checklist",
    coastalChecklist: [
      "Before T8+ or high tide, install demountable flood barriers/sandbags and elevate valuables & appliances.",
      "Never go wave-watching along coastal promenades or low-lying villages (Tai O, Lei Yue Mun, Heng Fa Chuen, TKO South).",
      "Monitor HKO storm surge alerts and Home Affairs Dept. temporary shelters; evacuate early if advised.",
      "Avoid parking in coastal underground carparks or low-lying waterfront streets."
    ],
    blockageChecklist: [
      "Never discard leaves, refuse, or waste near roadside gullies, catchpits, or stormwater inlets.",
      "Ahead of forecast heavy rain, stay alert for DSD emergency response teams inspecting and clearing inlets.",
      "If you spot a blocked drain inlet or rapidly pooling road water, immediately call the 24-hr DSD Hotline: 2300 1110.",
      "Never clear blocked gullies in rushing stormwater by hand or drive/wade through flooded streets."
    ],
    worksChecklist: [
      "Because drainage improvement works are still in progress (completing progressively by mid-2031), nearby areas may remain susceptible to heavy rain.",
      "Stay alert during Red/Black Rainstorms and keep away from fenced works zones, nullahs, rivers, and subways.",
      "Verify estate basement carpark floodgates/sandbags ahead of forecast storms.",
      "Report any flooding or blocked drains immediately to the 24-hr DSD Drainage Hotline: 2300 1110."
    ],
    urbanChecklist: [
      "During Red/Black Rainstorms, stay away from steep slopes, nullahs, rivers (Shing Mun, Lam Tsuen) and subways.",
      "If streets or basement malls flood rapidly, move immediately to higher ground — never wade or drive through deep water.",
      "Clear balcony and rooftop drains before storms arrive to prevent backflow.",
      "Report blocked drains or flooding immediately to the 24-hour DSD Drainage Hotline: 2300 1110."
    ],
    hotlinesTitle: "Hong Kong Emergency & Flood Hotlines",
    hotlines: [
      { name: "Emergency Services (Police / Fire / Ambulance)", num: "999" },
      { name: "DSD 24-hr Drainage Hotline (Flooding / Blockage)", num: "2300 1110" },
      { name: "1823 Gov Hotline (Temporary Shelters Info)", num: "1823" },
      { name: "HKO Dial-a-Weather", num: "1878 200" }
    ],
    shareBtn: "Copy Link",
    shareCardBtn: "Save Card PNG",
    shareWaBtn: "WhatsApp",
    printPdfBtn: "PDF Report",
    printPdfGenerating: "Generating PDF…",
    printPdfDone: "✓ PDF Saved",
    printPdfError: "PDF Failed",
    shareCopied: "Link copied!",
    shareCardSaving: "Rendering…",
    guideBtn: "Method & Legal",
    assumptionsTrigger: "ℹ️ Modelling Assumptions & Limitations",
    donateBtn: "Tip",
    donateTitle: "Voluntary Tip",
    donateIntro: "This is an independently built public-preparedness tool. Every feature is free forever with no ads, and tipping makes no difference to what you can access. If you find it useful, a voluntary tip helps cover hosting, data work and future updates. Thank you!",
    donateNote: "Tips are entirely voluntary and non-refundable. This site is not a government service and is not affiliated with or endorsed by DSD, HKO or LandsD.",
    donateFpsCopy: "Copy",
    donateFpsCopied: "Copied!",
    donateSetupTitle: "Payment Details Pending",
    donateSetupHint: "Site owner: add your PayMe link, FPS ID, Buy Me a Coffee URL, or QR image path (e.g. ./data/donate_qr.png) in data/donate.json to activate live tip options here.",
    rainAssumptionNote: "Assumption: Territory-wide 35m physical 2D shallow-water precomputation (13 horizon-matched runs for Present/2050/2100 · Bates 2010 · official DSD 4-zone rainfall Table 2a–2d · Table 9 MHHW+SLR one-way tailwater · rural SCS-CN=72, urban 30 mm/h equiv. drainage · drainage tunnels · <0.15m hidden, 2cm steps capped at 5.10m · colors: 0.15–0.30m amber / 0.30–0.60m orange / 0.60–1.20m red-orange / ≥1.20m uniform magenta). 2100 represents a Do-Nothing infrastructure stress test.",
    inquiryBtn: "Talks / Contact",
    inquiryMobileBtn: "Contact",
    inquiryModalTitle: "Author · Talks, Workshops & Advisory Inquiry",
    inquiryTypeLabel: "Inquiry Type",
    inquiryTypes: [
      { id: "talk", label: "Public Talk / Briefing" },
      { id: "workshop", label: "Corporate / School Workshop" },
      { id: "advisory", label: "Preliminary Site Advisory" },
      { id: "media", label: "Media / Collaboration" }
    ],
    inquiryNameLabel: "Name & Organisation (optional)",
    inquiryNamePh: "e.g. Alex Chan / ABC Property Mgmt / School",
    inquiryContactLabel: "Email or Phone (for reply)",
    inquiryContactPh: "e.g. name@example.com or WhatsApp number",
    inquirySendingBtn: "Sending…",
    inquirySentOk: "Inquiry sent! Thank you — I will reply as soon as possible.",
    inquirySendErr: "Could not send right now; your message has been copied to clipboard so you can retry.",
    inquiryNeedContact: "Please leave an email or phone number so I can reply.",
    inquiryMsgLabel: "Message (location, timing, audience or topic)",
    inquiryMsgPh: "Briefly describe your estate/organisation, target audience, or question…",
    inquirySubmitBtn: "Send Inquiry",
    inquiryDirectEmailBtn: "Email Directly",
    inquiryExternalFormBtn: "Open Inquiry Form ↗",
    inquiryCopiedOk: "Formatted inquiry copied to clipboard! (Site owner: add email or inquiry_form_url in data/site_config.json to receive direct submissions.)",
    inquiryMailOpened: "Opened your email client with the inquiry pre-filled.",
    inquiryNeedMsg: "Please enter a brief message first.",
    authorCtaTitle: "Need a briefing, talk or workshop for your estate or team?",
    authorCtaBtn: "Talk / Workshop / Advisory Inquiry →",
    lastUpdatedLabel: (d) => `Last updated: ${d}`,
    rpeDisclaimerExact: "For public education and preliminary reference only — not professional engineering advice. For formal assessment, please consult a Registered Professional Engineer (RPE).",
    modalCanTitle: "What This Tool Can Do",
    modalCanList: [
      "Visualise Hong Kong 5m LandsD LiDAR terrain elevation (mPD) and static sea-connected coastal inundation (approximating an undefended scenario).",
      "Apply 4-basin tide-gauge projections (Present to 2100, High Tide to 200-yr return period).",
      "Screen inland extreme-rain depth, DEFRA HR hazard, and tide-locking via territory-wide 35m 2D shallow-water physics (Bates et al. 2010 · DSD 4-zone SDM rainfall + Table 9 MHHW) and on-demand MiniICM (~10–35m; optional local ~1.2 km Pro 1D–2D screening mode).",
      "Overlay all 3 official DSD flood-prone categories, public historical flood events, and live HKO feeds."
    ],
    modalCannotTitle: "What This Tool Cannot Do",
    modalCannotList: [
      "The territory-wide 35m pluvial layer and standard MiniICM 2D modes (Nearby Streets / Full Basin) do NOT run 1D underground pipe-network hydraulics (approximated with a uniform mm/h drain rate only). Only when Pro 1D–2D is selected inside MiniICM does a local ~1.2 km screening-grade 1D–2D coupling run. Neither scope models underground storage tanks (e.g. Tai Hang Tung, Happy Valley), pumping stations, or real-time control (RTC), and neither is a design DIA.",
      "Does not model fine seawalls, demountable flood barriers, pumping stations, wave routing, or wave overtopping (the coastal layer uses static water levels, approximating an undefended scenario).",
      "Territory-wide 35m 2D and MiniICM depths (<150 mm hidden; territory-wide click readout capped at ~5.10 m and ≥1.20 m uniform magenta) are preliminary screening estimates (2100 is a Do-Nothing infrastructure stress test), not official flood warnings.",
      "Cannot replace statutory Drainage Impact Assessments (DIA), insurance underwriting, or RPE-certified reports."
    ],
    modalTitle: "Methodology, Disclaimer & Data Sources",
    printReportTitle: "HK Flood Risk Map · One-Page Site Screening Brief",
    printGeneratedAt: "Generated on",
    printScenarioLabel: "Active Scenario",
    printNearestTitle: "Nearest DSD & Historical Flood Locations",
    printMethodNote: "Data & Method Note: Combines LandsD 5m LiDAR DTM (3D terrain & static coastal layer), DSD flood-prone categories, HKO open feeds, DSD 4-zone SDM rainfall (Tables 2a–2d), and precomputed 35m 2D shallow-water physics (<150 mm hidden; click readout capped at ~5.10 m; excludes 1D pipe diameters & storage tanks). For public education and preliminary reference only — not professional engineering advice.",
    legendHistorical: "Historical Flood Event",
    miniIcmTitle: "Catchment Trace & Live 2D Simulation",
    miniIcmBadge: "MiniICM 2D",
    miniIcmDesc: "Pick a rainstorm level and drain condition to simulate local street flood depth & hazard (<15cm hidden).",
    miniIcmModeLocal: "Nearby Streets (1.2 km)",
    miniIcmModeCatchment: "Full Basin → Sea",
    miniIcmModePro1d2d: "⚡ Pro 1D–2D (Public CSDI Pipes)",
    miniIcmModeLocalHint: "Focuses on streets & buildings within 1.2 km (~10m grid) while injecting upstream runoff.",
    miniIcmModeCatchmentHint: "Simulates from hilltop catchment to sea outfall to show full-basin flow & tide-locking (coarser grid for huge basins).",
    miniIcmModePro1d2dHint: "Loads public CSDI stormwater pipes & box culverts within 1.2 km (prioritising ≥450mm; relaxes to ≥300mm if <20 candidates, or ≥225mm incl. unsized if <10, max 300 conduits); estimates missing inverts via topology interpolation or cover depth, and runs coupled 1D Preissmann Slot + 2D exchange (manhole surcharge & street return).",
    miniIcmLayerDepth: "Depth (m)",
    miniIcmLayerRisk: "Risk Bands (DEFRA HR)",
    miniIcmBuildingsToggle: "Apply building blockage (OpenFreeMap)",
    miniIcmRainLabel: "1-hr Storm Rain",
    miniIcmRainPresets: [
      { v: 30, label: "Amber 30", cls: "is-amber" },
      { v: 50, label: "Red 50", cls: "is-red" },
      { v: 70, label: "Black 70", cls: "is-black" },
      { v: 160, label: "2023 Max 160", cls: "is-extreme" }
    ],
    miniIcmRainHintAuto: (zoneLabel, zoneMm, hkoMm) =>
      `Auto-matched to site zone: ${zoneLabel} ${zoneMm} mm/h${zoneMm !== hkoMm ? ` (left panel ${hkoMm} mm/h is HKO HQ Table 2a)` : ""}; adjust or pick a preset.`,
    miniIcmRainHintCustom: (zoneLabel, zoneMm) =>
      `Custom override (site scenario zone baseline: ${zoneLabel} ${zoneMm} mm/h)`,
    miniIcmRainResetBtn: "↺ Reset to Zone",
    miniIcmDrainLabel: "Storm Drain Capacity",
    miniIcmDrainPresets: [
      { v: 0, label: "Blocked 0" },
      { v: 30, label: "Typical 30" },
      { v: 50, label: "Good 50" }
    ],
    miniIcmDrainHint: "How much rain underground street drains carry away per hour (0 = blocked gullies; typical HK urban drains ≈ 30–50 mm/h).",
    miniIcmDrainHintPro: "Pro 1D–2D mode drains urban runoff via public CSDI pipes (missing inverts estimated); this value applies only to unpiped pockets >150 m from any pipe.",
    miniIcmTideLabel: "Outfall Tailwater / Tide",
    miniIcmTideModes: { mhhw: "MHHW+SLR", sdm11: "SDM Table 11", surge: "Extreme Surge" },
    miniIcmTideHints: {
      mhhw: (mpd) => `Normal high tide MHHW+SLR (+${mpd.toFixed(2)} mPD): matches the Tier 1 35m rain layer for pure rainstorm screening.`,
      sdm11: (mpd, pairRp) => `DSD SDM Table 11 Case I (${pairRp}-yr sea level +${mpd.toFixed(2)} mPD): official HK fluvial-tidal design combination.`,
      surge: (mpd) => `Extreme storm surge compound (+${mpd.toFixed(2)} mPD): applies the left-panel extreme storm surge level (worst-case stress test).`
    },
    miniIcmRunBtn: "▶ Trace & Simulate 2D",
    miniIcmRunProBtn: "▶ Run Pro 1D–2D Coupled Sim",
    miniIcmRunningBtn: "Simulating…",
    miniIcmClearBtn: "✕ Clear",
    miniIcmOceanHint: "Click an inland/land spot to trace its catchment and run the 2D flood solver.",
    miniIcmStageTrace: "Tracing 35m D8 catchment & outfall…",
    miniIcmStagePipes: "Loading public CSDI pipes & repairing topology…",
    miniIcmStageDem: "Sampling LiDAR elevation grid…",
    miniIcmStageSolve: "Solving 2D shallow-water flow…",
    miniIcmStageSolvePro: "Solving coupled 1D–2D hydraulics…",
    miniIcmProPanelTitle: "⚡ 1D–2D Coupled Pipe Diagnostics (Public CSDI)",
    miniIcmProEmptyNote: "No major official CSDI stormwater conduits (≥225mm) found inside this 1.2 km box; fell back automatically to pure 2D simulation.",
    miniIcmProLegendFree: "<80% Free",
    miniIcmProLegendNear: "80–100% Full",
    miniIcmProLegendSur: "Surcharged",
    miniIcmProLegendMh: "Flooded MH",
    miniIcmProKpiNet: "1D Network Size",
    miniIcmProKpiSur: "Manhole Overflow (1D→2D)",
    miniIcmProKpiRet: "Street Return (2D→1D)",
    miniIcmProKpiOut: "Peak 1D Outfall / Vel",
    miniIcmProIlLabel: (known, interp, est) => `CSDI Invert Confidence: Measured ${known}% · Interp ${interp}% · Est ${est}%`,
    miniIcmProDisclaimer: "Screening-grade 1D–2D coupling (auto-repaired CSDI); excludes storage tanks, pumping stations & RTC; not a statutory DIA.",
    miniIcmProMhPopupTitle: "Surcharged Manhole (1D→2D)",
    miniIcmProPipePopupTitle: "Simulated 1D Conduit",
    miniIcmProIlSrcLabels: ["Estimated", "Interpolated", "CSDI Measured"],
    miniIcmProSurRatioLabel: "Peak Fill Ratio",
    miniIcmProPeakQLabel: "Peak Flow",
    miniIcmProPeakVLabel: "Peak Velocity",
    miniIcmProVol12Label: "1D→2D Overflow",
    miniIcmProVol21Label: "2D→1D Return",
    miniIcmProPeakHeadLabel: "Peak Head",
    miniIcmProGroundLabel: "GL / Invert",
    miniIcmKpiArea: "Catchment Area",
    miniIcmKpiGrid: "Grid / Runtime",
    miniIcmKpiPtDepth: "Point Peak Depth",
    miniIcmKpiMaxDepth: "Domain Max Depth",
    miniIcmKpiSpeed: "Peak Velocity",
    miniIcmKpiMass: "Mass Error",
    miniIcmKpiRisk: "Point Risk (HR)",
    miniIcmKpiHighArea: "High/Ext Area",
    miniIcmRiskLabels: ["None", "Low", "Medium", "High", "Extreme"],
    miniIcmPlayBtn: "▶ Play",
    miniIcmPauseBtn: "⏸ Pause",
    miniIcmPeakBtn: "Peak Depth",
    miniIcmHydroLegend: "Cyan: Point Depth · Orange dashed: Domain Max · Blue bars: Rain",
    miniIcmPluvialDimmed: "Territory-wide 35m pluvial layer auto-dimmed while viewing MiniICM 2D (click Clear to restore).",
    miniIcmAssumptionsTitle: "ℹ️ MiniICM 2D Assumptions & Limitations (Expand)",
    miniIcmAssumptionsList: [
      "[Two-Tier Pluvial Design] Tier 1 territory-wide 35m pluvial layer now uses precomputed physical 2D shallow-water simulations (official DSD SDM 4-zone rainfall Table 2a–2d + Table 9 MHHW tailwater); MiniICM 2D runs on demand for ~10m street-level depth, building blockage, compound surge, and DEFRA HR risk bands.",
      "[2D Shallow-Water & Building Blockage] Solves Bates et al. (2010) local-inertial 2D equations on LandsD LiDAR (LOD2 ~10m or LOD1 ~35m, capped ≤22,500 cells) with tight pour-point snapping (±35m, ±1.5m elev), optional OpenFreeMap building blockage, and positive-depth flux limiting.",
      "[Drainage Tunnels, Confluence Tributaries & Coastal IC] Intercepts uphill runoff (≥45 mPD) along HK West, Lai Chi Kok & Tsuen Wan Drainage Tunnels plus Tai Tam/Shing Mun/Tai Lam catchwaters; auto-detects and injects external downstream river tributaries for confluence backwater (widened ±2-cell main-stem corridor); initializes sea-connected lowlands hydrostatically at tide level (no t=0 shockwave).",
      "[Urban/Rural Split & Spatial Roughness] Auto-separates urban flat terrain (Manning n=0.025, IL=1mm, PR=0.85 minus drainage intake) from hillside slopes (elev ≥25 mPD or slope ≥0.10: n=0.070, SCS-CN=72, Ia=0.05S) to avoid over-conservative rural runoff; 'Nearby Streets (1.2 km)' mode routes outside rural inflow using HK DSD Bransby-Williams Tc.",
      "[Bidirectional Coastal Surge & DEFRA HR Risk] Coastal cells drain at low tide AND allow submerged-weir seawater inflow when tide exceeds coastal ground elevation (compound rain + surge). Hazard rating HR = h×(v+0.5): Low <0.75, Medium 0.75–1.25, High 1.25–2.0, Extreme ≥2.0.",
      "[Exclusions & Intended Use] Standard MiniICM 2D modes (Nearby Streets / Full Basin) do NOT model underground pipes as 1D conduits ('Storm Drain Capacity (mm/h)' slider only; depths <150 mm hidden). Only when Pro 1D–2D is selected does a local ~1.2 km screening-grade 1D–2D coupling run using public CSDI pipes (adaptive diameter thresholds, missing inverts estimated); it still excludes storage tanks, pumping stations, real-time control (RTC), and micro-curbs, and is not a design DIA."
    ],
    miniIcmNote: "Assumption: MiniICM 2D (~10–35m · Urban flat PR=0.85, n=0.025; Hillside ≥25 mPD or slope ≥0.10 SCS-CN=72, n=0.070 · Building Blockage · Bidirectional Surge · DEFRA HR · 90-min storm + recession · <150mm hidden).",
    modalAssumptionsTitle: "Key Modelling Assumptions & Limitations",
    modalAssumptions: [
      "[Coastal Storm Surge] Uses LandsD 5m LiDAR DTM in a static sea-connected bathtub model (with bridge-piercing river connectivity) driven by the 4 official tide-gauge basin zones (NP/QB, TPK, TBT, Tai O). Does NOT model fine seawalls, demountable flood barriers, pumping stations, hydrodynamic wave routing, or wave overtopping — approximating an undefended scenario.",
      "[Tier 1: Territory-Wide 35m Physical 2D Pluvial Layer] Upgraded from the retired D8/TWI heuristic to offline Bates et al. (2010) local-inertial 2D shallow-water simulations (13 horizon-matched scenarios across Present / 2050 / 2100: 2/10/50/200-yr each, plus SSP2-4.5 & SSP5-8.5 200-yr for 2100; interpolated strictly within the selected horizon, 0.00% mass error). Uses official HK DSD SDM 4-zone rainfall (Corr. 1/2024 Tables 2a/2d & SDM 2018 Tables 2b/2c), horizon-matched Corr. 1/2022 Table 9 MHHW+SLR one-way outfall tailwater, major HK drainage tunnels/catchwaters, rural SCS-CN=72, and urban 30 mm/h equivalent drainage. Outputs screening-grade estimated depths: < 150 mm hidden; 2 cm encoding with click readout capped at ~5.10 m (audit of the 743 saturated cells in present 50-yr ≈0.94 km²: 82.5% lie in ≥25 mPD steep hillside ravines and 17.5% in river channels or local pits/bridge cells); map colors are 0.15–0.30 m amber, 0.30–0.60 m orange, 0.60–1.20 m red-orange, and ≥1.20 m uniform magenta (no further darkening; coastal 4-band legend does not apply). 2100 projections represent a Do-Nothing infrastructure stress test.",
      "[Scope & Limits of 1D Underground Pipe Simulation] The territory-wide 35m pluvial layer and standard MiniICM 2D modes do NOT ingest pipe diameters/inverts into a 1D conduit solver (drainage is approximated by a uniform rate such as 30 mm/h). Only when Pro 1D–2D is selected inside MiniICM does a local ~1.2 km screening-grade 1D–2D coupling run using public CSDI records (prioritising ≥450 mm, relaxing to ≥300 / ≥225 mm where sparse, max 300 conduits; missing inverts interpolated or estimated from cover depth). All modes exclude underground storage tanks (e.g. Tai Hang Tung, Happy Valley), pumping stations, and real-time control (RTC); not a design DIA.",
      "[Tier 2 Live 2D Solver — MiniICM 2D] Runs inside a browser Web Worker: traces the upstream catchment on 35m LiDAR D8 (incorporating HK West, Lai Chi Kok & Tsuen Wan Drainage Tunnels plus Tai Tam/Shing Mun/Tai Lam catchwaters at ≥45 mPD) and auto-injects external downstream tributary inflows for confluence backwater, then solves Bates (2010) local-inertial 2D shallow-water equations (≤22,500 cells, ~10–35m) with a 3-mode outfall tailwater selector (MHHW+SLR / SDM Table 11 / Extreme Surge), SDM 4-zone default rainfall, Urban/Rural split (urban flat PR=0.85; hillside ≥25 mPD or slope ≥0.10 SCS-CN=72, Ia=0.05S), spatial Manning n=0.025/0.070, OpenFreeMap building blockage, bidirectional coastal tide with hydrostatic IC, and DEFRA HR hazard bands (<150 mm hidden). Auto-dims the Tier 1 35m pluvial layer while active.",
      "[Compound Flood Flag] Triggered when a spot lies in a pluvial flood zone (≥ 150 mm) AND ground elevation is within +1.5 m above the local projected sea level (indicating potential high-tide tailwater locking of gravity drains).",
      "[Stormwater Pipe Reference Layer] The optional pipe layer only overlays the geometry of stormwater pipes, multiple pipes, stormwater box culverts/tunnels and stormwater manholes from the public DSD Drainage Records (published via CSDI; the same records shown on LandsD GeoInfo Map). It is for location reference only, excludes sewage and combined drains, carries no pipe size, gradient or flow calculation, and does not change the pluvial susceptibility results.",
      "[Vertical Datum & Today's Tide] All elevations and projected sea levels use Hong Kong Principal Datum (mPD). HKO open-data astronomical tides (originally Chart Datum mCD) are converted via mPD = mCD − 0.146 and show predicted astronomical tide only (excluding real-time storm surge)."
    ],
    modalValidationTitle: "Historical Flood Events vs Model Performance (Honest Check)",
    modalValidationIntro: "Note: '0.00% mass error' proves numerical volume conservation only, NOT depth accuracy. Below is an honest check against 7 public HK flood events using the 5m coastal layer and 35m 60-min territory-wide pluvial layer:",
    modalValidationCols: ["Event (Public Record)", "Observed", "Model Output", "Verdict / Limit"],
    modalValidationRows: [
      { event: "Chai Wan Roundabout / Wan Tsui (Sep 2023)", obs: "Severe road & carpark flooding >1 m", model: "35m 50/200-yr: ~1.18–1.25 m nearby", verdict: "Match", cls: "match", note: "Basin terrain & hillside runoff well captured." },
      { event: "Kwun Tong Rd / Hoi Yuen Rd (Sep 2023)", obs: "Wheel-to-waist road flooding", model: "35m 50/200-yr: ~0.68–0.84 m nearby", verdict: "Match", cls: "match", note: "Urban valley flow corridor captured." },
      { event: "Tai O Wing On St (Mangkhut 2018)", obs: "Chest-deep coastal surge flooding", model: "5m coastal 50-yr (+3.84 mPD): ~1.8–2.8 m", verdict: "Match", cls: "match", note: "Low-lying sea-connected surge matches well." },
      { event: "Shing Mun River Promenade (Mangkhut 2018)", obs: "Cycle track & walkway submerged", model: "5m coastal TPK +4.41–4.71 mPD: submerged", verdict: "Match", cls: "match", note: "Bridge-piercing river connectivity captures surge." },
      { event: "Heng Fa Chuen Waterfront & Basement (2017/18)", obs: "Wave overtopping flooded basement", model: "5m static coastal (+3.66 mPD): edge only", verdict: "Partial", cls: "partial", note: "Static bathtub excludes wave overtopping & basement ramps." },
      { event: "Wong Tai Sin Temple Mall / Lung Cheung Rd (Sep 2023)", obs: "Severe basement mall & underpass flood", model: "35m 60-min rain: ~0.11–0.18 m nearby", verdict: "Under", cls: "limit", note: "35m grid smears sunken underpass; 2023 storm lasted 12–24 hrs + gully blockage. Try MiniICM ~10m (drain=0)." },
      { event: "Shek O Rd / Yiu Hing Rd (Sep 2023)", obs: "Major landslides & road collapse", model: "Steep ravine flow / saturated cell only", verdict: "N/A", cls: "limit", note: "Not a geotechnical or landslide model." }
    ],
    modalIntlTitle: "International Practices Benchmark & Scope Choices",
    modalIntlIntro: "This tool adopts international public-communication strengths (clear probabilities and floor-level consequences) while intentionally staying a preliminary screening map:",
    modalIntlItems: [
      { title: "UK Environment Agency (EA)", desc: "Separates river/sea & surface water (2m); unified AEP probability language (1/30, 1/100, 1/1000) and defended/undefended maps.", note: "Adopted: AEP + 30-yr mortgage chance language. Kept at 5m coastal / 35m pluvial screening resolution." },
      { title: "Netherlands Overstroomik.nl / Klimaateffectatlas", desc: "Postcode lookup translating depth into which floor stays dry & evacuation consequences.", note: "Adopted: HK high-rise upper floor vs G/F, basement carpark & E&M impact guide." },
      { title: "Singapore PUB", desc: "Fast-updating street hotspot list (36 sites), but no public boundary or depth map.", note: "Our map combines official DSD site lists with interactive address-level depth screening." },
      { title: "US FEMA / HK DSD SDM", desc: "FEMA includes wave run-up/overtopping; HK DSD SDM (2018/2022) already incorporates climate allowances in engineering design.", note: "Our static coastal layer excludes wave overtopping (approx. undefended); not a design DIA." }
    ],
    themeDark: "Dark 3D",
    themeLight: "Daylight",
    resetCam: "Reset 3D View",
    togglePanel: "Controls",
    rainUnit: "mm",
    legendCoastal: "DSD Coastal Zone",
    legendWorks: "DSD Drainage Works",
    legendBlockage: "DSD Prone to Blockage",
    legendUrban: "Rainstorm Hotspot",
    modalIntro: "This map is an indicative preliminary screening tool — not an official flood forecast, engineering design, or formal risk assessment. For public education and preliminary reference only — not professional engineering advice. It combines LandsD 5m LiDAR terrain (3D terrain & static coastal layer), territory-wide 35m 2D rainfall simulations (plus ~10–35m MiniICM), all three official DSD categories, and live HKO feeds to support storm preparedness.",
    modalSourcesTitle: "Official Data Sources & References",
    modalSources: [
      "Lands Department (LandsD) Territory-Wide 5m Digital Terrain Model (Whole_HK_DTM_5m, HK Principal Datum mPD) — drives 3D terrain, static coastal storm surge inundation, and live elevation readout (territory-wide 2D pluvial runs on 35m; MiniICM on ~10–35m).",
      "HK Climate Change Sea Level & Extreme Storm Surge Projections (IPCC AR6 SSP2-4.5 / SSP5-8.5, CE77/2021 (DS) Study): Simplified to DSD's 3 baseline horizons (Present, 2050 Mid-Century, 2100 End-Century) for extreme sea levels (High Tide to 200-yr return period) and rainfall intensity increases across 4 official tide gauges (NP/QB, TPK, TBT, Tai O).",
      "DSD Official 'Locations Prone to Blockage' (239 sites): inlets, catchpits, and gullies prone to leaves/silt/refuse blockage during heavy rain, inspected and cleared by DSD emergency teams ahead of storms.",
      "DSD Official 'Locations with Drainage Improvement Works in Progress' (16 sites): ongoing drainage upgrades adopting the Progressive Adaptive Approach (mid-century climate standard), completing progressively by mid-2031.",
      "DSD Official 'Coastal Low-lying or Windy Residential Areas' (26 sites, CSDI dsd_rcd_1728893209259_45363): coastal areas vulnerable to sea level rise, storm surges, and overtopping waves.",
      "Hong Kong Observatory (HKO) Open Data APIs: Live Weather Warnings (warnsum), 18-District Hourly Rainfall (rhrread), and 4-Station Astronomical Tides (HHOT / HLT)."
    ],
    modalDisclaimer: "Disclaimer: Map locations, extents, and LiDAR surge simulations (mPD) are indicative for public awareness and storm preparedness only and do not model fine seawalls or pumping capacity. During severe weather, always follow official HKO, DSD, Police, and Fire Services advisories.",
    defaultCoastalTrigger: "Sea level rise, typhoon storm surges, overtopping sea waves, and high astronomical tide threatening low-lying or wind-exposed coastal residences.",
    defaultCoastalRemark: "Source: DSD Official 'Coastal Low-lying or Windy Residential Areas' & CSDI Open Data (indicative only).",
    defaultBlockageTrigger: "Frequent localized flooding during heavy rainfall associated with leaves, silt, or refuse blocking catchpits, gullies, or drainage inlets.",
    defaultBlockageMeasures: "When HKO forecasts heavy rainfall, DSD emergency response teams proactively inspect these critical locations and arrange immediate clearance if blockages are detected.",
    defaultBlockageRemark: "Source: DSD Official 'Locations Prone to Blockage' (239 sites; locations and extents are indicative only).",
    defaultWorksTrigger: "Ongoing drainage improvement works under DSD's Progressive Adaptive Approach (mid-century intermediate/very-high climate emissions standard). Until works finish (progressively by mid-2031), nearby areas may remain susceptible to flooding.",
    defaultWorksMeasures: "Major stormwater drainage improvement works are actively underway (scheduled for progressive completion by mid-2031), supplemented by DSD emergency preparedness and pumping teams.",
    defaultWorksRemark: "Source: DSD Official 'Locations with Drainage Improvement Works in Progress' (16 projects; locations and extents are indicative only).",
    listCount: (n) => `${n} sites`
  }
};
