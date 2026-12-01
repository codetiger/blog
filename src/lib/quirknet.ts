// Client-side QuirkNet inference and visualization helpers.
// Mirrors QuirkNet/Web/model.js and QuirkNet/Web/viz.js.
import rawModel from '../data/quirknet-model.json';

export const MNIST_MEAN = 0.1307;
export const MNIST_STD = 0.3081;

export interface QuirkNetArch {
  c1: number;
  c2: number;
  c3: number;
  carrier: number;
  classes: number;
}

export interface QuirkNetWeights {
  conv1_w: Float32Array;
  conv1_b: Float32Array;
  conv2_w: Float32Array;
  conv2_b: Float32Array;
  conv3_w: Float32Array;
  conv3_b: Float32Array;
  carrier_w: Float32Array;
  carrier_b: Float32Array;
  head_w: Float32Array;
  head_b: Float32Array;
}

export interface QuirkNetModel {
  arch: QuirkNetArch;
  accuracy: number;
  params: number;
  w: QuirkNetWeights;
}

export interface FeatureMap {
  data: Float32Array;
  side: number;
  channels: number;
}

export interface TraceResult {
  image: Float32Array;
  conv1: FeatureMap;
  pool1: FeatureMap;
  conv2: FeatureMap;
  pool2: FeatureMap;
  g: Float32Array;
  z: Float32Array;
  logits: Float32Array;
  probs: number[];
}

function decodeFloats(b64: string): Float32Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Float32Array(bytes.buffer);
}

let cachedModel: QuirkNetModel | null = null;

export function getModel(): QuirkNetModel {
  if (cachedModel) return cachedModel;
  const w = {} as Record<string, Float32Array>;
  for (const [name, b64] of Object.entries(rawModel.weights)) {
    w[name] = decodeFloats(b64);
  }
  cachedModel = {
    arch: rawModel.arch,
    accuracy: rawModel.accuracy,
    params: rawModel.params,
    w: w as unknown as QuirkNetWeights,
  };
  return cachedModel;
}

export function normalize(pixels: ArrayLike<number>): Float32Array {
  const out = new Float32Array(784);
  for (let i = 0; i < 784; i++) out[i] = (pixels[i] - MNIST_MEAN) / MNIST_STD;
  return out;
}

export function denormalize(value: number): number {
  return value * MNIST_STD + MNIST_MEAN;
}

function conv(
  input: Float32Array,
  inCh: number,
  outCh: number,
  side: number,
  k: number,
  pad: number,
  weight: Float32Array,
  bias: Float32Array
): FeatureMap {
  const os = side + 2 * pad - k + 1;
  const out = new Float32Array(outCh * os * os);
  for (let oc = 0; oc < outCh; oc++) {
    const wBase = oc * inCh * k * k;
    for (let y = 0; y < os; y++) {
      for (let x = 0; x < os; x++) {
        let sum = bias[oc];
        for (let ic = 0; ic < inCh; ic++) {
          const inBase = ic * side * side;
          const wcBase = wBase + ic * k * k;
          for (let ky = 0; ky < k; ky++) {
            const iy = y + ky - pad;
            if (iy < 0 || iy >= side) continue;
            for (let kx = 0; kx < k; kx++) {
              const ix = x + kx - pad;
              if (ix < 0 || ix >= side) continue;
              sum += input[inBase + iy * side + ix] * weight[wcBase + ky * k + kx];
            }
          }
        }
        out[(oc * os + y) * os + x] = sum > 0 ? sum : 0;
      }
    }
  }
  return { data: out, side: os, channels: outCh };
}

function maxPool(input: Float32Array, channels: number, side: number): FeatureMap {
  const os = side >> 1;
  const out = new Float32Array(channels * os * os);
  for (let c = 0; c < channels; c++) {
    const inBase = c * side * side;
    const outBase = c * os * os;
    for (let y = 0; y < os; y++) {
      for (let x = 0; x < os; x++) {
        let m = -Infinity;
        for (let dy = 0; dy < 2; dy++) {
          for (let dx = 0; dx < 2; dx++) {
            m = Math.max(m, input[inBase + (y * 2 + dy) * side + (x * 2 + dx)]);
          }
        }
        out[outBase + y * os + x] = m;
      }
    }
  }
  return { data: out, side: os, channels };
}

function softmax(values: Float32Array): number[] {
  let max = -Infinity;
  for (let i = 0; i < values.length; i++) if (values[i] > max) max = values[i];
  const exps = new Array<number>(values.length);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    exps[i] = Math.exp(values[i] - max);
    sum += exps[i];
  }
  return exps.map((v) => v / sum);
}

export function trace(model: QuirkNetModel, image: Float32Array, carrierOverride?: Float32Array): TraceResult {
  const { arch, w } = model;
  const carrierW = carrierOverride ?? w.carrier_w;

  const conv1 = conv(image, 1, arch.c1, 28, 3, 1, w.conv1_w, w.conv1_b);
  const pool1 = maxPool(conv1.data, conv1.channels, conv1.side);
  const conv2 = conv(pool1.data, arch.c1, arch.c2, pool1.side, 3, 1, w.conv2_w, w.conv2_b);
  const pool2 = maxPool(conv2.data, conv2.channels, conv2.side);
  const conv3 = conv(pool2.data, arch.c2, arch.c3, pool2.side, 1, 0, w.conv3_w, w.conv3_b);

  const g = new Float32Array(arch.c3);
  for (let ch = 0; ch < arch.c3; ch++) {
    let sum = 0;
    for (let i = 0; i < 49; i++) sum += conv3.data[ch * 49 + i];
    g[ch] = sum / 49;
  }

  const z = new Float32Array(arch.carrier);
  for (let i = 0; i < arch.carrier; i++) {
    let sum = w.carrier_b[i];
    for (let j = 0; j < arch.carrier; j++) sum += g[j] * carrierW[j * arch.carrier + i];
    z[i] = sum > 0 ? sum : 0;
  }

  const logits = new Float32Array(arch.classes);
  for (let o = 0; o < arch.classes; o++) {
    let sum = w.head_b[o];
    for (let i = 0; i < arch.carrier; i++) sum += z[i] * w.head_w[i * arch.classes + o];
    logits[o] = sum;
  }

  return { image, conv1, pool1, conv2, pool2, g, z, logits, probs: softmax(logits) };
}

// ---------------------------------------------------------------- palettes

const INFERNO: [number, number, number][] = [
  [0, 0, 4], [22, 11, 57], [66, 10, 104], [106, 23, 110], [147, 38, 103], [188, 55, 84],
  [221, 81, 58], [243, 120, 25], [252, 165, 10], [246, 215, 70], [252, 255, 164],
];
const NEGATIVE_ZERO = 0.35;
const POSITIVE_ZERO = 0.85;

const ACTIVITY: [number, number, number][] = [
  [30, 19, 46], [96, 34, 72], [190, 72, 42], [246, 140, 20], [252, 205, 90], [252, 255, 190],
];

const BASE: [number, number, number] = [30, 19, 46];
const LOWER: [number, number, number] = [178, 120, 255];
const RAISE: [number, number, number] = [252, 180, 30];

export const PALETTE = {
  baseCss: `rgb(${BASE[0]},${BASE[1]},${BASE[2]})`,
  raise: RAISE,
  lower: LOWER,
};

function ramp(stops: [number, number, number][], t: number): [number, number, number] {
  const x = Math.max(0, Math.min(0.9999, t)) * (stops.length - 1);
  const i = Math.floor(x);
  const f = x - i;
  const a = stops[i];
  const b = stops[i + 1];
  return [
    a[0] + (b[0] - a[0]) * f,
    a[1] + (b[1] - a[1]) * f,
    a[2] + (b[2] - a[2]) * f,
  ];
}

function mix(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

export function weightColor(v: number, max: number): [number, number, number] {
  if (v === 0) return [120, 120, 128];
  const t = max > 0 ? Math.min(1, Math.abs(v) / max) : 0;
  return ramp(INFERNO, v < 0 ? NEGATIVE_ZERO * (1 - t) : POSITIVE_ZERO + (1 - POSITIVE_ZERO) * t);
}

export function activityColor(v: number, max: number): [number, number, number] {
  return ramp(ACTIVITY, max > 0 ? Math.sqrt(Math.max(0, v) / max) : 0);
}

export function bwSignColor(v: number): [number, number, number] {
  if (v === 0) return [210, 60, 80];
  return v < 0 ? [12, 12, 16] : [248, 248, 245];
}

export function signedColor(v: number, max: number): [number, number, number] {
  const t = max > 0 ? Math.min(1, Math.abs(v) / max) : 0;
  return mix(BASE, v < 0 ? LOWER : RAISE, Math.sqrt(t));
}

export function maxAbs(values: ArrayLike<number>): number {
  let m = 0;
  for (let i = 0; i < values.length; i++) m = Math.max(m, Math.abs(values[i]));
  return m;
}

export function robustMax(values: ArrayLike<number>, q = 0.95): number {
  if (!values.length) return 0;
  const abs = Array.from(values, (v) => Math.abs(v)).sort((a, b) => a - b);
  return abs[Math.min(abs.length - 1, Math.floor(q * abs.length))] || maxAbs(values);
}

export function paintRect(
  canvas: HTMLCanvasElement,
  values: ArrayLike<number> | null,
  w: number,
  h: number,
  colorFn: (v: number, max: number) => [number, number, number],
  max: number,
  offset = 0
) {
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const img = ctx.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const [r, g, b] = colorFn(values ? values[offset + i] : 0, max);
    img.data[i * 4] = r;
    img.data[i * 4 + 1] = g;
    img.data[i * 4 + 2] = b;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

export function paintMatrix(
  canvas: HTMLCanvasElement,
  values: ArrayLike<number>,
  size: number,
  colorFn: (v: number, max: number) => [number, number, number],
  maxOverride?: number
) {
  paintRect(canvas, values, size, size, colorFn, maxOverride ?? maxAbs(values), 0);
}
