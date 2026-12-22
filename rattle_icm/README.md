# Rattle ICM — Headless Verified 1D / 2D / 1D–2D Urban Drainage & Flood Engine

> **獨立於 InfoWorks ICM 嘅極輕量、無介面（Headless）1D / 2D / 1D–2D 耦合水力計算核心**，採用 Anthropic 嘅形式化驗證系統語言 **[Rattle](https://github.com/anthropics/rattle)** (`.rt` + **AnTT** `.antt` 證明) 設計，直接讀取 `hk-flood-3d` 現有嘅香港渠務署（CSDI / GeoInfo Map）雨水渠管數據（`data/stormwater_pipes.json`）同地政總署 5m LiDAR DTM（`data/hk_lidar_flood.png`），並支援 QGIS / Triangle / Gmsh 開源前後處理工作流。

Inspired by [Bob](https://github.com/Bndrwe/bob) (a ~1.2 MB headless 3D engine in Rattle), **Rattle ICM** strips away monolithic GIS/GUI bloat and focuses purely on a deterministic, confined hydraulic solver core + formally verified safety kernel, designed for batch storm sweeps, AI Agent CLI orchestration, and zero-license open-format workflows.

---

## Architecture (Zero InfoWorks ICM Dependency)

```text
  [Pre-Processing — Open Data / QGIS]
    • HK-Flood-3D data/stormwater_pipes.json (125,712 DSD pipes & culverts, 78,525 manholes)
    • HK-Flood-3D data/hk_lidar_flood.png    (LandsD 5m LiDAR DTM, mPD)
    • Optional QGIS + Triangle / Gmsh        (Unstructured 2D TIN mesh + building voids)
                      │
                      ▼  Open text bundle (.ricm)
  [Rattle ICM Engine — rattle_icm/]
    ├── kernel/   (Plain Rattle + AnTT Formal Proofs)
    │     ├── pipes_valid        → us < N, ds < N, us ≠ ds (no OOB / self-loop)
    │     ├── mesh_in_range      → 2D TIN triangle corners < V and distinct
    │     ├── couplings_valid    → 1D–2D links in bounds + Nodup(manholes)
    │     └── transfer_conserved → exact discrete millilitre conservation (v1'+v2' = v1+v2)
    └── src/      (Confined Pure Solver Core + Unconfined CLI)
          ├── hydrology.rt → HK DSD SDM hyetograph, SCS-CN (CN=72), Bransby-Williams Tc
          ├── solver1d.rt  → 1D Unsteady Saint-Venant + Preissmann Slot (pipes, multi-pipes,
          │                  box culverts, tidal flap-gate outfalls, weirs, orifices, pumps)
          ├── solver2d.rt  → 2D Structured Bates (2010) Local-Inertial SWE +
          │                  2D Unstructured TIN Finite-Volume Method (HLLC Riemann solver)
          ├── coupling.rt  → 1D–2D Bidirectional Weir/Orifice Manhole Exchange
          ├── bench.rt     → Built-in SWMM-style 1D, EA 2D, and 1D/2D coupled benchmarks
          └── cli.rt       → Sole #[unconfined] IO module (JSON, 1D CSV, QGIS .asc)
                      │
                      ▼  Open outputs
  [Post-Processing — QGIS / Web / Python]
    • JSON summary (peak HGL, peak 2D depth/speed/hazard, full 1D+2D mass balance)
    • 1D longitudinal profile CSV & standalone SVG
    • 2D peak flood depth ESRI ASCII Grid (.asc) for direct QGIS drag-and-drop
```

---

## Core Hydraulic Capabilities

| Mode | Physics & Numerical Scheme | Key Engineering Features |
|---|---|---|
| **1D (`--mode 1d`)** | 1D Unsteady Saint-Venant momentum & nodal continuity + **Preissmann Slot** | Circular pipes (`kind 0`), parallel multiple pipes (`kind 1`), rectangular box culverts (`kind 2`), DSD material Manning's $n$ table, positive-volume outflow limiter, tidal outfalls with **flap gates**, weirs, orifices, and hysteretic pumps. |
| **2D (`--mode 2d`)** | **Structured Grid**: Bates et al. (2010) staggered-grid local-inertial SWE (matches `js/mini_icm_worker.js`) <br>**Unstructured TIN**: 2D Finite-Volume Method (FVM) with **HLLC** approximate Riemann flux & Audusse hydrostatic reconstruction | Wetting & drying ($h_{\min} = 0.002\text{ m}$), positive-depth flux limiter ($h \ge 0$), bidirectional coastal tide/surge boundary, rural SCS-CN vs. urban runoff loss, building-void blocking, and flood hazard $H = h(v + 0.5)$. |
| **1D/2D (`--mode 1d2d`)** | Bidirectional **Weir + Submerged Orifice** manhole coupling driven by $H_{1D} - H_{2D}$ | Surcharge overflow ($1\text{D} \to 2\text{D}$) and street gully capture ($2\text{D} \to 1\text{D}$), half-equalization anti-oscillation cap, and discrete millilitre exchange routed through `kernel::transfer_conserved` for exact global volume conservation. |

---

## Quick Start (Cross-Platform Verification — Zero Dependencies)

Because Anthropic's Rattle compiler currently targets **x86-64 Linux** only (and bootstrapping from source takes 4–6 hours), `rattle_icm/tools/` includes a **zero-dependency Python 3 data extractor + exact algorithmic reference runner** so you can immediately test against the real Hong Kong DSD pipes and LiDAR DTM in this repo on Windows, macOS, or Linux:

### 1. Run Built-in Benchmarks (1D, 2D, and 1D/2D Coupled)

```bash
python rattle_icm/tools/reference_icm.py bench
```

### 2. Extract & Simulate Real Hong Kong Districts (CSDI DSD Pipes + LandsD LiDAR)

Built-in presets: `wong_tai_sin`, `chai_wan`, `tai_o`, `central` (or any custom `--bbox west,south,east,north`):

```bash
# Extract coupled 1D/2D open model directly from data/stormwater_pipes.json + data/hk_lidar_flood.png
python rattle_icm/tools/extract_hk_model.py --preset wong_tai_sin --duration 1800 --out wts.ricm

# Run coupled 1D/2D simulation and export 1D HGL longitudinal SVG + QGIS 2D depth .asc
python rattle_icm/tools/reference_icm.py run wts.ricm --mode 1d2d \
  --out-json wts_result.json \
  --out-1d-svg wts_profile.svg \
  --out-2d-asc wts_depth.asc
```

Drag `wts_depth.asc` straight into **QGIS** to inspect 2D flood depths alongside DSD pipes, or open `wts_profile.svg` in any browser to view the 1D manhole invert / ground / Peak HGL profile.

---

## Building & Formally Proving with Rattle (x86-64 Linux)

Requires x86-64 Linux (AVX2), Bazelisk (`bazel` 9.3.1), and a bootstrapped checkout of [`anthropics/rattle`](https://github.com/anthropics/rattle) (see its `rattle/README.md` for `./bootstrap.sh`):

```bash
cd rattle_icm
ln -s /path/to/anthropics/rattle third_party/rattle

# 1. Prove the formal hydraulic kernel contracts in AnTT
bazel build //kernel

# 2. Build optimized static x86-64 Linux binary (proofs skipped for fast iteration)
bazel build //:rattle_icm

# 3. Full proved build (verifies kernel contracts + operator/index/float safety across src/)
bazel build //:rattle_icm_proved

# 4. Run CLI
./bazel-bin/rattle_icm bench
./bazel-bin/rattle_icm check wts.ricm
./bazel-bin/rattle_icm run wts.ricm --mode 1d2d --rain 158.1 --tide 2.3 \
  --out-1d-csv wts_1d.csv --out-2d-asc wts_2d.asc
```

> **Verification status transparency:** The Rattle `.rt` and AnTT `.antt` sources are authored against the `anthropics/rattle` specification and `Bndrwe/bob` Bazel/kernel idioms, while numerical accuracy, topology invariants, and Hong Kong district coupled runs below were executed and verified locally via `tools/reference_icm.py` and `tools/extract_hk_model.py` (Linux `bazel build` requires an x86-64 Linux host with a bootstrapped Rattle compiler).

---

## Verification Results

### Built-in Engineering Benchmarks (`tools/reference_icm.py bench`)

| Benchmark | Mode | 1D Nodes / Pipes | Peak 1D HGL / Q | Peak 2D Depth | 1D↔2D Exchange (m³) | Global Mass Error | Status |
|---|---|---|---|---|---|---|---|
| `bench_1d_swmm_trunk_flapgate` | `1d` | 5 / 4 (w/ box culvert + flap gate) | 5.29 mPD / 0.90 m³/s | — | — | **0.000000%** | PASS |
| `bench_2d_ea_depression_basin` | `2d` | — | — | 0.434 m | — | **0.000000%** | PASS |
| `bench_1d2d_urban_surcharge_reentry` | `1d2d` | 4 / 3 (300mm bottleneck) | 5.89 mPD / 0.32 m³/s | 0.095 m | 39.02 out / 75.24 in | **0.000000%** | PASS |

### Real Hong Kong CSDI DSD Pipes + LandsD LiDAR Coupled Test (`158.1 mm/hr` Black Rainstorm, 30 min)

- **Wong Tai Sin (`--preset wong_tai_sin`)**: Extracted **499 real DSD manholes**, **466 conduits**, **398 unique 1D–2D couplings** on a **36×30 (~34m) LiDAR DTM**. Surface gullies captured **7,009.5 m³** into the 1D pipe network (`5,931.3 m³` discharged via outfalls, peak conduit flow **2.07 m³/s**, peak 2D depth **1.49 m**), with **0.000000% global 1D+2D mass balance error**.
- **Chai Wan (`--preset chai_wan`, `+2.4 mPD` tide)**: Extracted **459 real DSD manholes**, **424 conduits**, **375 unique 1D–2D couplings**. Captured **10,412.9 m³** (2D→1D), **11 surcharged manholes** overflowing **66.7 m³** (1D→2D), **7,965.6 m³** discharged via 1D outfalls + **35.0 m³** coastal tide inflow, peak 2D depth **1.41 m** / speed **1.59 m/s**, with **0.000000% global 1D+2D mass balance error**.

---

## Disclaimer

Rattle ICM is an open-source research and screening hydraulic solver prototype. It is **not** a substitute for certified statutory drainage impact assessments (DIA) or RPE-signed engineering submissions under Hong Kong DSD Stormwater Drainage Manual guidelines.
