/**
 * The point cloud, seeded so every run draws the same sphere. Each point has
 * 7 floats: a = (x, y, z, kind) and s = three random numbers.
 *
 * kind 0 is the sphere's surface (a unit direction). Kinds 1–3 are rim
 * particles: a = (angle, radial offset, depth offset, kind).
 */
/* eslint-disable @typescript-eslint/no-non-null-assertion -- indexes into typed arrays of fixed length */

/** Seeded RNG (mulberry32), seeded like Life Hub's, so it draws the same sphere. */
function createRng(seed: number) {
  let state = seed;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (min: number, max: number) => Math.floor(next() * (max - min + 1)) + min };
}

export const STRIDE = 7;
export const BINS = 32;

/** Share of points per kind: surface, rim, counter-rim, inner contour. */
const SHARES = [0.6, 0.22, 0.13, 0.05] as const;

export function buildPoints(count: number): Float32Array {
  const rng = createRng(0xb5a96819);
  const out = new Float32Array(count * STRIDE);
  const counts = SHARES.map((share) => Math.round(count * share));
  counts[0] = count - counts[1]! - counts[2]! - counts[3]!;
  const gauss = () => (rng.next() + rng.next() + rng.next() - 1.5) / 1.5;
  let i = 0;
  const push = (x: number, y: number, z: number, kind: number) => {
    out.set([x, y, z, kind, rng.next(), rng.next(), rng.next()], i * STRIDE);
    i++;
  };
  // Fibonacci lattice: the regular dot rows visible through the dark middle.
  const n = counts[0]!;
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let k = 0; k < n; k++) {
    const y = 1 - (2 * (k + 0.5)) / n;
    const r = Math.sqrt(1 - y * y);
    push(Math.cos(k * golden) * r, y, Math.sin(k * golden) * r, 0);
  }
  for (let kind = 1; kind <= 3; kind++) {
    const m = counts[kind]!;
    for (let k = 0; k < m; k++) {
      const angle = ((k + rng.next()) / m) * Math.PI * 2;
      // Mostly a tight band, with a tail thrown outward.
      const tail = Math.pow(rng.next(), 6) * (kind === 3 ? 0.04 : 0.13);
      push(angle, gauss() * (kind === 2 ? 0.05 : 0.032) + tail, gauss(), kind);
    }
  }
  // Shuffle, so drawing any prefix still gives the whole shape.
  const tmp = new Float32Array(STRIDE);
  for (let k = count - 1; k > 0; k--) {
    const j = rng.int(0, k);
    tmp.set(out.subarray(k * STRIDE, (k + 1) * STRIDE));
    out.copyWithin(k * STRIDE, j * STRIDE, (j + 1) * STRIDE);
    out.set(tmp, j * STRIDE);
  }
  return out;
}
