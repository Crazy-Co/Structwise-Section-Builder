/**
 * Shear areas and classical (Jourawski) transverse shear stresses.
 *
 * Shear area from the strain-energy definition
 *     As = V² / ∫ (τ²) dA        with τ from Jourawski
 * is evaluated on a strip idealisation of the section:
 *     Asy = Ix² / ∫ [ Sx(y)² / b(y) ] dy
 *     Asx = Iy² / ∫ [ Sy(x)² / h(x) ] dx
 * This is exact for a solid rectangle (Asy = 5/6 A) and for a circle
 * (Asy = 0.9 A); for thin-walled open sections it is an approximation because
 * shear lag across the flange is not represented. The method is reported with
 * every result so the assumption is visible.
 */
import type { PolySet } from '../types';
import type { GeoProps } from './properties';
import { firstMomentAbove, widthAt } from './properties';

export interface ShearAreaResult {
  Asx: number;
  Asy: number;
  method: string;
  slices: number;
}

export function shearAreas(ps: PolySet, props: GeoProps, slices = 240): ShearAreaResult {
  const bb = props.bbox;
  const dy = (bb.ymax - bb.ymin) / slices;
  const dx = (bb.xmax - bb.xmin) / slices;
  let intY = 0;
  let intX = 0;
  for (let i = 0; i < slices; i++) {
    const y = bb.ymin + (i + 0.5) * dy;
    const b = widthAt(ps, 'x', y);
    if (b > 1e-6) {
      const S = firstMomentAbove(ps, 'x', y, props.cy);
      intY += (S * S) / b;
    }
    const x = bb.xmin + (i + 0.5) * dx;
    const hgt = widthAt(ps, 'y', x);
    if (hgt > 1e-6) {
      const S = firstMomentAbove(ps, 'y', x, props.cx);
      intX += (S * S) / hgt;
    }
  }
  intY *= dy;
  intX *= dx;
  const Asy = intY > 1e-9 ? (props.Ix * props.Ix) / intY : 0;
  const Asx = intX > 1e-9 ? (props.Iy * props.Iy) / intX : 0;
  return {
    Asx,
    Asy,
    method: 'Strip (Jourawski) strain-energy integration — exact for solid rectangles and circles, approximate for thin-walled open sections',
    slices,
  };
}

export interface ShearAtPoint {
  tauX: number;
  tauY: number;
  b: number;
  h: number;
  Sx: number;
  Sy: number;
}

/**
 * Transverse shear stress at a point for shear forces Vx, Vy (N).
 * tau_y = Vy Sx(y) / (Ix b(y)),  tau_x = Vx Sy(x) / (Iy h(x)).
 */
export function shearStressAt(ps: PolySet, props: GeoProps, x: number, y: number, Vx: number, Vy: number): ShearAtPoint {
  const b = widthAt(ps, 'x', y);
  const hgt = widthAt(ps, 'y', x);
  const Sx = firstMomentAbove(ps, 'x', y, props.cy);
  const Sy = firstMomentAbove(ps, 'y', x, props.cx);
  const tauY = b > 1e-6 ? (Vy * Sx) / (props.Ix * b) : 0;
  const tauX = hgt > 1e-6 ? (Vx * Sy) / (props.Iy * hgt) : 0;
  return { tauX, tauY, b, h: hgt, Sx, Sy };
}
