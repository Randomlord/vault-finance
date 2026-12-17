import { BINS } from "./geometry.js";

/**
 * One draw call. Rotation, perspective, depth sizing, the drifting rim,
 * scatter and the morph into the waveform all happen per point here.
 */
export const VERTEX = `
precision highp float;
attribute vec4 aA;
attribute vec3 aS;
uniform float uAngle;   // sphere rotation
uniform float uDrift;   // phase of the folds and rim waves
uniform float uTime;
uniform float uScale;   // breathing and mic pulse
uniform float uMorph;   // 0 sphere, 1 waveform
uniform float uMic;
uniform float uMotion;  // 0 under reduced motion
uniform float uShimmer;
uniform float uPx;      // device pixels per design pixel (360px canvas)
uniform float uAlpha;
uniform float uBins[${BINS}];
varying float vAlpha;
varying float vHot;

const float R = 0.65;
const float CAMERA = 3.0;

void main() {
  float kind = aA.w;
  vec3 p;
  float alpha;
  float size;
  float hot = 0.0;

  if (kind < 0.5) {
    vec3 d = aA.xyz;
    float fold = sin(5.0 * d.x + 2.0 * d.y + uDrift) * sin(4.0 * d.y - 3.0 * d.z - uDrift * 0.7)
               + 0.6 * sin(8.0 * d.z + 5.0 * d.x * d.y + uDrift * 1.3);
    vec3 q = d * (1.0 + 0.055 * fold);
    float c = cos(uAngle), s = sin(uAngle);
    q = vec3(c * q.x + s * q.z, q.y, c * q.z - s * q.x);
    float ct = 0.943, st = 0.333;
    q = vec3(q.x, ct * q.y - st * q.z, st * q.y + ct * q.z);
    float depth = clamp((q.z + 1.0) * 0.5, 0.0, 1.0);
    float limb = pow(1.0 - min(abs(q.z), 1.0), 4.0);
    p = q;
    // Front larger and brighter, back small and dim; folds leave dark creases.
    alpha = (0.07 + 0.34 * depth * depth) * clamp(0.8 + 0.75 * fold, 0.12, 1.7) + 0.2 * limb;
    size = mix(0.6, 1.6, depth * depth);
    if (aS.x > 0.995) { alpha = (0.3 + 0.55 * aS.y) * depth; size *= 0.8 + 0.5 * aS.z; hot = depth; }
  } else {
    float dir = kind < 1.5 ? 1.0 : (kind < 2.5 ? -1.0 : 0.6);
    float th = aA.x + uDrift * dir * 0.11;
    float ph = kind * 2.1;
    float wave = 0.046 * sin(5.0 * th + ph + uDrift * dir * 0.9)
               + 0.032 * sin(9.0 * th - ph * 1.7 - uDrift * dir * 0.6)
               + 0.017 * sin(17.0 * th + ph + uDrift * 1.4);
    float base = kind < 2.5 ? 1.0 : 0.86;
    float off = aA.y * (1.0 + 1.1 * uMic);
    float flung = step(0.9, aS.z) * uMotion;
    float life = fract(aS.y + uTime * (0.045 + 0.05 * aS.x));
    off += flung * life * (0.17 + 0.12 * uMic);
    float r = base + wave * (kind < 2.5 ? 1.0 : 1.7) + off;
    float z = aA.z * 0.16 + 0.2 * sin(th * 2.0 + ph + uDrift * 0.5);
    p = vec3(cos(th) * r, sin(th) * r, z);
    // Bright patches travel round the edge in opposite directions.
    float patch = 0.62 + 0.38 * sin(3.0 * th - uDrift * dir * 0.8 + ph)
                + 0.2 * sin(7.0 * th + uDrift * 0.5);
    float tight = exp(-abs(aA.y) * 22.0);
    alpha = (0.16 + 0.72 * tight) * patch * (1.0 - flung * life * 0.85);
    if (kind > 2.5) alpha *= 0.42;
    size = 1.15 + 1.5 * aS.x * aS.x + 0.5 * z;
    hot = step(0.93, aS.x) * tight * patch;
  }

  float persp = CAMERA / (CAMERA - p.z * R);
  vec2 sphere = p.xy * persp * R * uScale;

  // Waveform target: the same points, stacked into bars driven by the spectrum.
  const float BARS = 36.0;
  float bar = floor(aS.x * BARS);
  float side = abs(bar - (BARS - 1.0) * 0.5) / (BARS * 0.5);
  int bin = int(min(side * ${BINS}.0, ${BINS - 1}.0));
  float envelope = pow(sin(3.14159265 * (bar + 0.5) / BARS), 0.8);
  float h = 0.018 + (0.035 + 0.5 * uBins[bin]) * envelope;
  float yy = aS.y * 2.0 - 1.0;
  float loose = fract(aS.x * BARS) - 0.5; // independent of which bar
  float column = floor(aS.z * 3.0) - 1.0;
  vec2 wave2 = vec2(
    (bar + 0.5) / BARS * 1.86 - 0.93 + column * 0.0105 + loose * 0.007,
    yy * h + sign(yy) * loose * loose * 0.16
  );
  float t = clamp(uMorph * 1.45 - aS.z * 0.45, 0.0, 1.0);
  t = t * t * (3.0 - 2.0 * t);
  // Short bars pack the same points into less room: thin them, and fade the tips.
  float room = clamp(h / 0.2, 0.16, 1.0);
  float waveAlpha = (0.3 + 0.6 * (0.5 + 0.5 * yy)) * room
                  * (1.0 - 0.6 * smoothstep(0.55, 1.0, abs(yy))) * (1.0 - 1.2 * abs(loose));

  gl_Position = vec4(mix(sphere, wave2, t), 0.0, 1.0);
  float twinkle = 1.0 + uShimmer * 0.65 * sin(uTime * (2.0 + 3.0 * aS.y) + aS.x * 40.0);
  vAlpha = clamp(mix(alpha * 1.2, waveAlpha, t) * twinkle * uAlpha * (1.0 + 0.35 * uMic), 0.0, 1.0);
  vHot = hot * (1.0 - t);
  gl_PointSize = max(1.0, mix(size * persp, 1.8, t) * uPx);
}
`;

/**
 * Square, pixel-like points, laid over each other (not added), so a dense patch
 * tops out at the tone's own colour instead of clipping to white.
 */
export const FRAGMENT = `
precision mediump float;
uniform vec3 uColor;
varying float vAlpha;
varying float vHot;
void main() {
  vec3 c = mix(uColor, vec3(1.0), clamp(vHot, 0.0, 1.0) * 0.45);
  gl_FragColor = vec4(c * vAlpha, vAlpha);
}
`;
