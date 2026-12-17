/**
 * Puts the orb in `host`: raw WebGL, or a thinner canvas 2D cloud when WebGL
 * is missing, fails to compile or fails to come back. Each renderer owns its
 * canvas, since a canvas that handed out WebGL can't give a 2D context.
 */
/* eslint-disable @typescript-eslint/no-non-null-assertion -- indexes into typed arrays of fixed length */
import { BINS, buildPoints, STRIDE } from "./geometry.js";
import { createMotion, type OrbFrame, type OrbInput } from "./motion.js";
import { FRAGMENT, VERTEX } from "./shaders.js";

export const GL_POINTS = 10000;
export const FALLBACK_POINTS = 2200;
const MAX_DPR = 2;

export type RendererKind = "webgl" | "2d" | "none";

export interface Orb {
  /** Stop drawing while the orb is out of sight. */
  setActive(active: boolean): void;
  dispose(): void;
}

interface Painter {
  kind: RendererKind;
  canvas: HTMLCanvasElement;
  draw(frame: OrbFrame): void;
  dispose(): void;
}

function newCanvas(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.cssText = "display:block;width:100%;height:100%";
  return canvas;
}

/** Match the backing store to the element, DPR capped. Returns false at zero size. */
function fit(canvas: HTMLCanvasElement): boolean {
  const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
  const w = Math.round(canvas.clientWidth * dpr);
  const h = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  return w > 0 && h > 0;
}

/** Small orbs draw fewer, relatively larger points so they don't clog. */
function density(cssSize: number) {
  const small = cssSize < 200;
  return { count: small ? 6500 : GL_POINTS, size: small ? 1.6 : 1, alpha: small ? 0.66 : 1 };
}

function webglPainter(onRestoreFailed: () => void): Painter | null {
  const canvas = newCanvas();
  let gl: WebGLRenderingContext | null;
  try {
    gl = canvas.getContext("webgl", {
      alpha: true,
      antialias: false,
      depth: false,
      premultipliedAlpha: true,
    });
  } catch {
    return null;
  }
  if (!gl) return null;
  const g = gl;
  const points = buildPoints(GL_POINTS);
  let program: WebGLProgram | null = null;
  let buffer: WebGLBuffer | null = null;
  let uniforms: Record<string, WebGLUniformLocation | null> = {};

  const setup = (): boolean => {
    const compile = (type: number, source: string) => {
      const shader = g.createShader(type);
      if (!shader) return null;
      g.shaderSource(shader, source);
      g.compileShader(shader);
      if (g.getShaderParameter(shader, g.COMPILE_STATUS)) return shader;
      console.warn("Voice orb shader:", g.getShaderInfoLog(shader));
      return null;
    };
    const vs = compile(g.VERTEX_SHADER, VERTEX);
    const fs = compile(g.FRAGMENT_SHADER, FRAGMENT);
    program = g.createProgram();
    if (!vs || !fs || !program) return false;
    g.attachShader(program, vs);
    g.attachShader(program, fs);
    g.linkProgram(program);
    g.deleteShader(vs);
    g.deleteShader(fs);
    if (!g.getProgramParameter(program, g.LINK_STATUS)) return false;
    g.useProgram(program);
    buffer = g.createBuffer();
    g.bindBuffer(g.ARRAY_BUFFER, buffer);
    g.bufferData(g.ARRAY_BUFFER, points, g.STATIC_DRAW);
    const bytes = STRIDE * 4;
    for (const [name, size, offset] of [
      ["aA", 4, 0],
      ["aS", 3, 16],
    ] as const) {
      const location = g.getAttribLocation(program, name);
      g.enableVertexAttribArray(location);
      g.vertexAttribPointer(location, size, g.FLOAT, false, bytes, offset);
    }
    uniforms = {};
    for (const name of [
      "uAngle",
      "uDrift",
      "uTime",
      "uScale",
      "uMorph",
      "uMic",
      "uMotion",
      "uShimmer",
      "uPx",
      "uAlpha",
      "uColor",
      "uBins[0]",
    ]) {
      uniforms[name] = g.getUniformLocation(program, name);
    }
    g.enable(g.BLEND);
    g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA);
    g.clearColor(0, 0, 0, 0);
    return true;
  };

  if (!setup()) return null;
  let lost = false;
  const onLost = (e: Event) => {
    e.preventDefault(); // ask for the context back
    lost = true;
  };
  const onRestored = () => {
    lost = false;
    if (!setup()) onRestoreFailed();
  };
  canvas.addEventListener("webglcontextlost", onLost);
  canvas.addEventListener("webglcontextrestored", onRestored);

  return {
    kind: "webgl",
    canvas,
    draw(f) {
      if (lost || !fit(canvas)) return;
      const d = density(canvas.clientWidth);
      g.viewport(0, 0, canvas.width, canvas.height);
      g.clear(g.COLOR_BUFFER_BIT);
      const u = (name: string, value: number) => g.uniform1f(uniforms[name]!, value);
      u("uAngle", f.angle);
      u("uDrift", f.drift);
      u("uTime", f.motion ? f.time : 0);
      u("uScale", f.scale);
      u("uMorph", f.morph);
      u("uMic", f.mic);
      u("uMotion", f.motion);
      u("uShimmer", f.shimmer);
      u("uPx", (canvas.width / 360) * d.size);
      u("uAlpha", f.alpha * d.alpha);
      g.uniform3f(uniforms.uColor!, ...f.color);
      g.uniform1fv(uniforms["uBins[0]"]!, f.bins);
      g.drawArrays(g.POINTS, 0, d.count);
    },
    dispose() {
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      g.deleteBuffer(buffer);
      g.deleteProgram(program);
      g.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

/** The same shape in plain JavaScript, with a fifth of the points. */
function canvasPainter(): Painter | null {
  const canvas = newCanvas();
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const points = buildPoints(FALLBACK_POINTS);
  return {
    kind: "2d",
    canvas,
    draw(f) {
      if (!fit(canvas)) return;
      const half = canvas.width / 2;
      const px = (canvas.width / 360) * 1.25;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = `rgb(${f.color.map((c) => Math.round(c * 255)).join(" ")})`;
      const cos = Math.cos(f.angle);
      const sin = Math.sin(f.angle);
      for (let i = 0; i < points.length; i += STRIDE) {
        const [a, b, c, kind, r1, r2, r3] = points.subarray(i, i + STRIDE) as unknown as number[];
        let x: number;
        let y: number;
        let alpha: number;
        let size: number;
        if (kind === 0) {
          const z = cos * c! - sin * a!;
          const depth = (z + 1) / 2;
          x = cos * a! + sin * c!;
          y = b!;
          alpha = 0.12 + 0.45 * depth * depth + 0.25 * (1 - Math.abs(z)) ** 4;
          size = 0.8 + 1.1 * depth;
        } else {
          const dir = kind === 2 ? -1 : 1;
          const th = a! + f.drift * dir * 0.11;
          const r =
            (kind === 3 ? 0.86 : 1) +
            0.036 * Math.sin(5 * th + kind! * 2.1 + f.drift * dir) +
            0.026 * Math.sin(9 * th - f.drift * dir * 0.6) +
            b! * (1 + f.mic);
          x = Math.cos(th) * r;
          y = Math.sin(th) * r;
          alpha = 0.25 + 0.65 * Math.exp(-Math.abs(b!) * 22);
          size = 1.2 + 1.5 * r1!;
        }
        x *= 0.66 * f.scale;
        y *= 0.66 * f.scale;
        if (f.morph > 0.001) {
          const bar = Math.floor(r1! * 36);
          const bin = Math.min(BINS - 1, Math.floor((Math.abs(bar - 17.5) / 18) * BINS));
          const h = 0.018 + (0.035 + 0.5 * f.bins[bin]!) * Math.sin((Math.PI * (bar + 0.5)) / 36);
          const loose = ((r1! * 36) % 1) - 0.5;
          const yy = r2! * 2 - 1;
          const column = (Math.floor(r3! * 3) - 1) * 0.0105 + loose * 0.007;
          const wx = ((bar + 0.5) / 36) * 1.86 - 0.93 + column;
          x += (wx - x) * f.morph;
          y += (yy * h + Math.sign(yy) * loose * loose * 0.16 - y) * f.morph;
          const tip = 1 - 0.6 * Math.max(0, (Math.abs(yy) - 0.55) / 0.45);
          const room = Math.min(1, Math.max(0.3, h / 0.2));
          alpha += ((0.4 + 0.55 * r2!) * room * tip - alpha) * f.morph;
        }
        ctx.globalAlpha = Math.max(0, Math.min(1, alpha * f.alpha));
        const s = Math.max(1, size * px);
        ctx.fillRect(half + x * half - s / 2, half - y * half - s / 2, s, s);
      }
    },
    dispose() {},
  };
}

export function createOrb(host: HTMLElement, input: () => OrbInput): Orb {
  const step = createMotion(input());
  let painter: Painter | null = null;
  let raf = 0;
  let last = 0;
  let active = true;
  let disposed = false;

  const mount = (next: Painter | null) => {
    painter?.dispose();
    painter?.canvas.remove();
    painter = next;
    host.dataset.renderer = next?.kind ?? "none";
    if (next) host.appendChild(next.canvas);
  };
  mount(webglPainter(() => mount(canvasPainter())) ?? canvasPainter());

  const tick = (now: number) => {
    const dt = last ? Math.min((now - last) / 1000, 0.05) : 1 / 60;
    last = now;
    painter?.draw(step(input(), dt));
    raf = requestAnimationFrame(tick);
  };
  const sync = () => {
    const run = active && !disposed && !document.hidden && painter !== null;
    if (run && !raf) {
      last = 0;
      raf = requestAnimationFrame(tick);
    } else if (!run && raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  };
  document.addEventListener("visibilitychange", sync);
  sync();

  return {
    setActive(next) {
      active = next;
      sync();
    },
    dispose() {
      disposed = true;
      sync();
      document.removeEventListener("visibilitychange", sync);
      mount(null);
    },
  };
}
