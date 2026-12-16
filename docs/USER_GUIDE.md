# Structwise Section Builder — User Manual & Engineering Reference

- **Complete Local PDF Manual:** [`Structwise_User_Manual.pdf`](./Structwise_User_Manual.pdf) (also served inside the running application at `./Structwise_User_Manual.pdf` from `Help & Documentation` and the left sidebar footer).

---

## 1. Quick-Start Workflow

1. **Create or Import Geometry** *(Left Sidebar)*
   - Choose one of **18 parametric Section Templates** (`Rectangle`, `Square`, `RHS`, `SHS`, `Circle`, `CHS`, `I-Beam` with `r₁`/`r₂`/flange slope `α`, `T-Beam`, `Equal/Unequal/Double Angle`, `Channel`, `Double Channel`, `Bulb Plate` with `A`/`t`/`d`/`r₁`/`r₂`, `Triangle`, `Rhombus`, `Parallelogram`, `Box Girder`).
   - Browse the **4,003-section Standard Database** (`AISC v15.0`, `EN`, `IS 808`) with case-insensitive strict designation search, table header sorting, 50-row pagination, cross-section thickness preview, or custom CSV/JSON library import.
   - Sketch directly with **Freehand Draw (`D`)** (auto-recognizes Circle, Square, Rectangle, Rhombus, Parallelogram, L-Angle, and Plate), paste **Custom Vertices** (`Global` / `Relative` via `Shift+Alt`), trace thickened **Line Paths**, insert **7 Built-Up Presets** (`Double I`, `Plate Girder`, `Box`, `Cellular Beam`, `Star Column`, `Crane Girder`, `RCC Beam`), or **Import DXF**.
2. **Edit, Snap, Align & Combine** *(CAD Canvas & Right Sidebar)*
   - Switch selection mode via **Right-Click** or keys **`1` Object / `2` Node / `3` Edge** (`Shift+Right-Click` cycles modes).
   - Drag edges in **Edge mode (`3`)** or click an edge to push thickness inward/outward cleanly; select a vertex in **Node mode (`2`)** or **`Shift+Click` two adjacent edges** in Edge mode to apply a corner **Fillet** or **Chamfer**.
   - **Measure Tool (`M`)** inspects node-to-node (`Δx`, `Δy`, `L`, angle) or any two selected lines (`d⊥` / `d`, angle `θ`, and dashed extension lines) in **Auto**, **Nodes**, or **Lines** sub-mode.
   - **Viewport Auto-Snap (`Snap ▾`)** auto-detects visible nodes, midpoints, edges, centroid & origin, X/Y alignment, and adaptive grid only within the active zoomed viewport (toggle individual targets in the top bar or *Canvas display*; hold `Alt` to temporarily bypass). Adjust display stroke thickness anytime from the bottom-right **Lines** (`Thin / Norm / Thick`) viewport control.
   - Click any dimension pill on the canvas (`b`, `h`, `tf`, `tw`, `r₁`, `r₂`, center-to-center `x₀/y₀`, `Δx/Δy`) — all inputs evaluate math expressions (`200+50`, `(300-24)/2`, `sqrt(2)*50`).
   - Apply **Union**, **Intersection**, **Difference** (first selected = base), **Exclude**, **Split**, **Flip X/Y**, **Group (`Ctrl+G`)**, and **6-way MS Office-style Align**.
3. **Materials, Composite Sections & Design Settings**
   - Click any material in the Left Sidebar or **Configure Materials…** to edit `E`, `ν`, `G`, `fy`, `fu`, density, or add custom grades.
   - Enable **Multi-Material (Transformed)** and select a Reference Material for modular-ratio (`n = E / E_ref`) analysis (stiffer inserts such as rebar automatically claim their area over the host matrix).
   - Open **Project Settings** to adjust display units (`mm/cm/m/in`), allowable stress reduction factors (`0.60·fy` axial, `0.66·fy` bending, `0.40·fy` shear/torsion, `0.90·fy` von Mises, AISC LRFD/ASD, or custom MPa limits), and **PDF Report Customization**.
4. **Mesh, Analyze, Interpret & Export**
   - Choose **Triangular (T3)** or **Quadrilateral (Q4)** mesh, target element size, and optional boundary refinement, then click **Run Analysis**.
   - Inspect **7 Bottom Tabs** (`Geometric`, `Section Properties`, `Principal Axes`, `Stress Analysis`, `Torsional Properties`, `FEA Results`, `Warnings & Validation`) or open the dedicated **FEA Preview Window** (`All stress plots`, Jet contours, Neutral Axis, `T`/`C` markers, point probing).
   - Export **PDF Report**, **Excel (`.xlsx`)**, **CSV**, **DXF**, or **`.structwise.json`** projects.

---

## 2. Governing Structural Mechanics

| Quantity | Mathematical Formulation | Interpretation Notes |
|---|---|---|
| Area & Centroid | $A = \frac{1}{2}\sum(x_i y_{i+1}-x_{i+1}y_i)$, Green's theorem around every outer ring & hole | Exact for arbitrary shapes; holes subtract automatically |
| Second Moments & Principal Axes | $I_{1,2} = \frac{I_x+I_y}{2} \pm \sqrt{(\frac{I_x-I_y}{2})^2 + I_{xy}^2}$, $\tan 2\alpha = \frac{-2I_{xy}}{I_x-I_y}$ | Check invariant: $I_1 + I_2 = I_x + I_y$ |
| Plastic Moduli $Z_x, Z_y$ | Equal-area PNA via bisection ($A_+ = A_- = A/2$); $Z = \sum \|\int y_{\text{PNA}}\,dA\|$ | Gives full plastic moment capacity $M_p = f_y Z$ |
| Composite Properties | $n_i = E_i / E_{\text{ref}}$, $A^* = \sum n_i A_i$, $I^* = \sum n_i(I_i + A_i d_i^2)$ | Component stresses scale by $\sigma_i = n_i \sigma_{\text{ref}}$ |
| Torsion $J$, $C_w$, Shear Centre $S$ | $\nabla^2 w = 0$ on T3/Q4 mesh with $\partial w/\partial n = y n_x - x n_y$ (Jacobi-CG); $J = \int(x^2+y^2+x w_y - y w_x)dA$ | Exact on multiply-connected hollow sections; never uses $J_p = I_x + I_y$ |
| Transverse Shear | Jourawski 240-slice strips: $\tau_y = \frac{V_y Q_x}{I_x b(y)}$, $\tau_x = \frac{V_x Q_y}{I_y h(x)}$ | Shear areas $A_{sx}, A_{sy}$ match exact $5/6\,A$ (rect) & $0.9\,A$ (circle) |
| Combined 3D Stress & UC | $\sigma_{\text{eff}} = \frac{N}{A} + b y + a x$, $\tau_{\text{eff}} = \sqrt{\tau_x^2+\tau_y^2+\tau_T^2}$, $\sigma_{\text{vM}} = \sqrt{\sigma_{\text{eff}}^2+3\tau_{\text{eff}}^2}$ | Integrates Net $T$, Net $C$, lever arm $z$, check $T+C=N$ and $\text{UC} \le 1.0$ |

**Sign Conventions:** `+x` right (`+My` causes tension at `+x`), `+y` up (`+Mx` causes tension at `+y`), `+N` tension, `+T` counter-clockwise torque.

---

## 3. Worked Sample Problem Verification (Hand Calculation vs. Software)

**Problem 1 — Welded Steel I-Beam (`b = 200 mm`, `h = 300 mm`, `tf = 16 mm`, `tw = 10 mm`, `r = 0 mm`):**
S355 Steel (`E = 200,000 MPa`, `fy = 355 MPa`), T3 8 mm mesh with boundary refine (`525 nodes`, `794 elements`).
Loads: `N = -200 kN`, `Mx = +80 kNm`, `My = +12 kNm`, `Vx = 40 kN`, `Vy = 90 kN`, `T = 4 kNm`.

| Parameter | Hand Calculation | Structwise Output | Diff / UC |
|---|---:|---:|---:|
| Area $A$ | $9,080.00\text{ mm}^2$ | $9,080.00\text{ mm}^2$ | `0.0000%` |
| $I_{xx}$ | $145,226,693\text{ mm}^4$ | $145,226,827\text{ mm}^4$ | `0.0001%` |
| $I_{yy}$ | $21,355,667\text{ mm}^4$ | $21,355,667\text{ mm}^4$ | `0.0000%` |
| $S_x / Z_x$ | $968,178 / 1,088,360\text{ mm}^3$ | $968,179 / 1,088,360\text{ mm}^3$ | `0.0001%` |
| Torsion Constant $J$ | $635,467\text{ mm}^4$ ($\sum bt^3/3$) | $800,229\text{ mm}^4$ (FE warping) | Includes junction stiffening |
| Direct Axial $\sigma_a = N/A$ | $-22.026\text{ MPa}$ | $-22.026\text{ MPa}$ | `UC = 0.10 OK` |
| Flexural $\pm\sigma_{bx} / \pm\sigma_{by}$ | $\pm 82.629 / \pm 56.191\text{ MPa}$ | $\pm 82.629 / \pm 56.191\text{ MPa}$ | `UC = 0.35 / 0.24 OK` |
| Effective Normal $\sigma_{\text{eff}}$ max / min | $+116.794 / -160.847\text{ MPa}$ | $+116.794 / -160.847\text{ MPa}$ | `UC = 0.69 OK` |
| Peak Web Vertical Shear $\tau_{y,\max}$ | $33.724\text{ MPa}$ | $33.724\text{ MPa}$ | `UC = 0.24 OK` |
| Induced $M_x$ Couple $T_{bx} / C_{bx}$ | $+299.768 / -299.768\text{ kN}$ | $+299.768 / -299.768\text{ kN}$ | `0.000%` |
| Force Balance ($T + C = N$) | $-200.000\text{ kN}$ | $+204.24 - 404.24 = -200.00\text{ kN}$ | Exact |
| Torsion / Eff Shear / von Mises | FE 2D Warping | $103.91 / 108.07 / 209.02\text{ MPa}$ | Governing `UC = 0.76 OK` |

**Problem 2 — Composite RCC Beam (`300×500` M30 Concrete `E = 27,386 MPa` + `3×Ø20` S355 Rebars `E = 200,000 MPa` at `y = -200 mm`):**
Modular ratio $n = 200,000 / 27,386 = 7.3030$. Hand $A^* = 155,930.9\text{ mm}^2$, $\bar{y}^* = -7.607\text{ mm}$, $I_{xx}^* = 3.3534 \times 10^9\text{ mm}^4$ match Structwise output identically (`0.00%`).

For illustrated UI screenshots, step-by-step derivations, and shortcuts, open [`Structwise_User_Manual.pdf`](./Structwise_User_Manual.pdf).
