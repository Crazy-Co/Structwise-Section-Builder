# Structwise Section Builder

> **Browser-based CAD cross-section modeller, finite element warping torsion solver, and 3D combined stress analysis workstation.**

Structwise Section Builder combines interactive 2D structural CAD editing with pure TypeScript analytical and finite-element calculation engines. Everything executes client-side in the browser—no backend required—making it fast, offline-capable, and ready to host as a static web app.

- **Complete PDF User Manual:** [docs/Structwise_User_Manual.pdf](docs/Structwise_User_Manual.pdf) *(also accessible in-app via **Help (`F1`)** and the left sidebar)*
- **Quick Reference Guide:** [docs/USER_GUIDE.md](docs/USER_GUIDE.md)
- **Render Deployment Blueprint:** [render.yaml](render.yaml)

---

## Key Capabilities

### CAD Modeling, Profiles & Precision Tools
- **18 Parametric Section Templates:** Rectangle, Square, RHS, SHS, Circle, CHS, **I-Beam / Wide Flange** (with root radius `r₁`, toe radius `r₂`, and flange slope `α`), T-Beam, Equal/Unequal/Double Angle, Channel, Double Channel, **Shipbuilding Bulb Plate** (`A`, `t`, `d`, `r₁`, `r₂`), Triangle, Rhombus, Parallelogram, and Box Girder.
- **4,003 Bundled Steel Sections:** Searchable, sortable tables for **AISC v15.0** (`2,091`), **EN** (`1,792`), and **IS 808** (`120`) with cross-section SVG previews, thickness annotations, and *Published vs. Computed* property checks, plus runtime **CSV / JSON** library import.
- **Built-Up Assemblies & Custom Inputs:** 7 one-click presets (*Double I*, *Plate Girder*, *Box*, *Cellular Beam*, *Star Column*, *Crane Girder*, *RCC Beam*), **Freehand Draw (`D`)** with automatic shape recognition, **Global / Relative (`Shift+Alt`)** vertex tables, thickened line paths, and **DXF** import/export.
- **Direct Geometry Editing:** Object (`1`), Node/Vertex (`2`), and Edge/Thickness (`3`) modes; corner **Fillet (`R`) / Chamfer (`C`)** from selected nodes or `Shift+Click` adjacent edges; Booleans (*Union, Intersect, Subtract, Exclude, Split*), Flip X/Y, Grouping (`Ctrl+G`), and 6-way Align.
- **Viewport Auto-Snap (`Snap ▾`) & Lineweight:** Independent toggles for **Nodes**, **Midpoints**, **Edges**, **Centroid & Origin**, **X/Y Align**, and adaptive subdivided **Grid** scoped strictly to the visible viewport (`Alt` bypasses). Adjust canvas stroke thickness anytime via the **Lines** (`Thin / Norm / Thick`) viewport control.
- **Measure Tool (`M`) & Non-Overlapping Dimensions:** Measure node-to-node offsets (`Δx`, `Δy`, `L`, angle) or distance and angle (`d⊥`/`d`, `θ`) between any two edges (parallel, intersecting, or skew) with dashed extension lines; edit any dimension pill inline using math expressions (`200+50`, `(300-24)/2`, `sqrt(2)*50`).

### Structural Mechanics & Finite Element Engines
| Quantity | Method | Verification Basis |
|---|---|---|
| Area, centroid, perimeter, bbox | Closed-form Green's-theorem integrals (outer rings & holes) | Exact analytic shapes & hollow polygons |
| Moments of inertia `Ixx`, `Iyy`, `Ixy`, `Jp` | Centroid-shifted boundary integrals | `bh³/12`, `πd⁴/64` |
| Elastic & Plastic moduli (`S`, `Z`) | Extreme-fibre ratios; bisected equal-area PNA (`A+ = A−`) | `bh²/6`, `bh²/4`, I-section plastic formulas |
| Principal moments & orientation | Eigen-solution `I₁,₂` and principal angle `α` | Invariant `I₁ + I₂ = Ixx + Iyy` |
| Torsion `J`, warping `Cw`, shear centre `S` | 2D Saint-Venant warping FE (`∇²w = 0`, Neumann B.C.) on T3/Q4 mesh | `πd⁴/32`, Saint-Venant series, AISC `J`/`Cw`/`eo` |
| Transverse shear `τx`, `τy`, `Asx`, `Asy` | Classical Jourawski 240-strip strain-energy integration | `5/6·A` (rect), `0.9·A` (circle) |
| Combined stress & Utilization Check | Unsymmetric bending + axial + shear + torsion → von Mises (`σvM`) | Axial/Bending/Shear/vM (`0.60/0.66/0.40/0.90·fy`, AISC LRFD/ASD, Custom) |
| Multi-material composites | Overlap resolution + modular ratio transformation (`n = E / E_ref`) | Hand-calculated RCC & multi-plate benchmarks |

> **Note on Torsion (`J`):** Structwise never approximates torsion using polar moment `Jp = Ixx + Iyy` and uses natural Neumann warping B.C.s so multiply-connected hollow sections (RHS, CHS, box girders) stay exact.

### Reporting, Verification & Exports
- **Interactive Stress Visualization:** Live Jet-contour canvas & dedicated **FEA Preview Window** (*All stress plots*, Neutral Axis, Net `+T` / `−C` equilibrium centroids, and nodal stress probing).
- **In-App Verification Suite:** Open the flask icon in the top bar anytime to benchmark the live solver against closed-form & FE reference solutions.
- **Exports:** Customizable multi-section **PDF Engineering Report**, **Excel (`.xlsx`)**, **CSV**, **DXF**, and **`.structwise.json`** project files (with automatic `localStorage` persistence; all internal storage in `mm` with `mm/cm/m/in` display conversion).

---

## Quick Start

### Prerequisites
- Node.js 18+ and npm

### Local Development
```bash
npm install
npm run dev       # Start Vite dev server
npm run build     # Type-check (tsc --noEmit) + production build in dist/
npm run preview   # Preview built dist/ bundle locally
npm test          # Run Vitest unit & verification suite
```

*(Note: to rebuild the bundled steel section database JSON files from `scripts/raw/*.csv`, run `npm run db`.)*

---

## Deploying to Render

This repository includes [render.yaml](render.yaml) configured as a **Render Static Site** Blueprint:

- **Build Command:** `npm ci && npm run build`
- **Publish Directory:** `dist`
- **Routing:** SPA fallback rewrite `/* → /index.html`

### Deploy Steps
1. Push this repository to GitHub (`main` branch).
2. In the [Render Dashboard](https://dashboard.render.com/), choose **New → Blueprint** (or **New → Static Site**) and connect your GitHub repository.
3. Render automatically reads `render.yaml` and publishes `dist/`.

---

## Project Architecture

```text
src/core/                     Calculation engines (framework-free TypeScript)
  geometry/poly.ts            Ring/PolySet model, arcs, offsets, fillets, point tests
  geometry/shapes.ts          18 parametric templates & standard DB outline generators
  geometry/ops.ts             Booleans, fillet/chamfer, viewport auto-snap, node/line measure
  geometry/relativeDims.ts    Non-overlapping relative/origin dimension & badge layout
  geometry/recognize.ts       Freehand stroke shape recognition
  geometry/dxf.ts             DXF reader (LINE, LWPOLYLINE, POLYLINE, ARC, CIRCLE) & writer
  props/properties.ts         Green's-theorem properties, plastic moduli, scanlines
  props/torsion.ts            FE warping solver (J, Cw, shear centre)
  props/shear.ts              Jourawski shear stresses & shear areas
  mesh/mesh.ts                Conforming T3 triangular & Q4 quad mesh generator
  material/materials.ts       Material library, overlap resolution, composite transforms
  stress/stress.ts            Combined normal, shear, torsional & von Mises stress fields
  db/                         Standard section search engine & JSON data (AISC, EN, IS 808)
  report/report.ts            Customizable jsPDF engineering report builder
  verify/cases.ts             In-app closed-form & FE benchmark suite
src/ui/                       React + Zustand + Tailwind interface
scripts/build-db.mjs          Builds src/core/db/data/*.json from scripts/raw/*.csv
tests/                        Vitest unit, cross-check, geometry & report test suites
```

---

## Standard Section Database Sources

All bundled tables are generated at build time via `scripts/build-db.mjs` from upstream CSV sources:
- **AISC Shapes Database v15.0 (SI):** CSV transcription ([ambaker1/aisc-csv](https://github.com/ambaker1/aisc-csv), MIT).
- **European Profiles (EN 10365 / 10210 / 10219 / 10056 / 10058):** Geometry & published properties ([ulmewix/Steel_Section_Database](https://github.com/ulmewix/Steel_Section_Database)).
- **Indian Standard (IS 808):** Transcribed tables ([imrubinshao/steel-section-weights](https://github.com/imrubinshao/steel-section-weights)) — verify against current IS 808 / SP-6 before final design use.

---

## Scope & Engineering Limitations

- **Cross-Section Plane Only:** Member global buckling, lateral-torsional buckling, local plate slenderness, and connection design remain outside cross-sectional analysis scope.
- **Database Outlines:** Rolled-profile root/toe fillets and flange tapers are geometric approximations where standards omit full outline coordinates; always inspect *Published vs. Computed* values upon import.
- **Shear & Composite Models:** Transverse shear uses classical Jourawski strips (no shear lag); transformed composite analysis assumes linear-elastic full composite interaction.
- **Booleans:** Powered by `polygon-clipping`; invalid/self-intersecting inputs are flagged in *Warnings & Validation* rather than silently altered.

---

## License

Open-source under the [MIT License](LICENSE).
