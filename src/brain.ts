import { clamp } from './protocol';

// 4 inputs -> 4 hidden (recurrent tanh) -> 4 outputs = 16 + 16 + 4 = 36 Int8 weights
export const BRAIN_LEN = 36;

function hashSeed(s: number): () => number {
  let x = (s | 0) || 1337;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

export function encodeBrain(weights: Int8Array): string {
  const bytes = new Uint8Array(weights.buffer, weights.byteOffset, BRAIN_LEN);
  let bin = '';
  for (let i = 0; i < BRAIN_LEN; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export function decodeBrain(b64: string | undefined | null, seed = 1): Int8Array {
  if (typeof b64 === 'string' && b64.length >= 44) {
    try {
      const bin = atob(b64);
      if (bin.length === BRAIN_LEN) {
        const u8 = new Uint8Array(BRAIN_LEN);
        for (let i = 0; i < BRAIN_LEN; i++) u8[i] = bin.charCodeAt(i);
        return new Int8Array(u8.buffer);
      }
    } catch {}
  }
  return buildInitialWeights(seed & 3, seed);
}

function buildInitialWeights(archetype: number, seed: number): Int8Array {
  const rand = hashSeed(seed * 7919 + archetype * 131 + 17);
  const w = new Int8Array(BRAIN_LEN);
  for (let i = 0; i < BRAIN_LEN; i++) {
    w[i] = Math.round((rand() - 0.5) * 44);
  }
  // W1 (0..15): input i -> hidden h (i*4 + h)
  // W2 (16..31): hidden h -> output o (16 + h*4 + o)
  // rec (32..35): hidden self-recurrence
  const a = archetype & 3;
  if (a === 0) {
    // Scout: strong signal follower & predictor
    w[0] = 68; w[12] = 52; w[16 + 2] = 74; w[16 + 0] = 48;
    w[32] = 36; w[33] = 28;
  } else if (a === 1) {
    // Filter: skeptical detector
    w[1] = -42; w[13] = 72; w[16 + 4 + 1] = 56; w[16 + 4 + 0] = -28;
    w[33] = 44;
  } else if (a === 2) {
    // Conservative: honest cooperator
    w[0] = 42; w[4] = 46; w[16 + 1] = 64; w[16 + 4 + 1] = 40;
    w[34] = 40;
  } else {
    // Mutator: bold explorer & potential deceiver
    w[8] = 64; w[16 + 8 + 3] = 68; w[16 + 8 + 1] = -58;
    w[35] = 48;
  }
  return w;
}

export function initBrain(archetype: number, seed: number): string {
  return encodeBrain(buildInitialWeights(archetype, seed));
}

// Returns [acceptDrive, honestyDrive, predDrive, bypassDrive] in [-1, 1]
export function brainForward(
  w: Int8Array,
  hState: number[],
  x0: number,
  x1: number,
  x2: number,
  x3: number
): [number, number, number, number] {
  const hNext = [0, 0, 0, 0];
  for (let h = 0; h < 4; h++) {
    const acc =
      (w[h] * x0 + w[4 + h] * x1 + w[8 + h] * x2 + w[12 + h] * x3 + w[32 + h] * (hState[h] ?? 0) * 64) / 64;
    hNext[h] = Math.tanh(acc);
  }
  for (let h = 0; h < 4; h++) hState[h] = hNext[h];

  const out: [number, number, number, number] = [0, 0, 0, 0];
  for (let o = 0; o < 4; o++) {
    const acc =
      (w[16 + o] * hNext[0] + w[20 + o] * hNext[1] + w[24 + o] * hNext[2] + w[28 + o] * hNext[3]) / 64;
    out[o] = Math.tanh(acc);
  }
  return out;
}

export function crossoverBrain(aB64: string, bB64: string, rand: () => number): string {
  const a = decodeBrain(aB64, 1);
  const b = decodeBrain(bB64, 2);
  const cut = 4 + Math.floor(rand() * (BRAIN_LEN - 8));
  const out = new Int8Array(BRAIN_LEN);
  for (let i = 0; i < BRAIN_LEN; i++) out[i] = i < cut ? a[i] : b[i];
  return encodeBrain(out);
}

export function mutateBrain(b64: string, rand: () => number, rate = 0.16): string {
  const w = decodeBrain(b64, 1);
  const forced = Math.floor(rand() * BRAIN_LEN);
  w[forced] = clamp(w[forced] + Math.round((rand() - 0.5) * 32), -127, 127);
  for (let i = 0; i < BRAIN_LEN; i++) {
    if (i === forced || rand() >= rate) continue;
    const delta = Math.round((rand() - 0.5) * (rand() < 0.25 ? 40 : 18));
    w[i] = clamp(w[i] + delta, -127, 127);
  }
  return encodeBrain(w);
}

export function classifyBrainRole(b64: string): 'deceiver' | 'altruist' | 'predictor' | 'balanced' {
  const w = decodeBrain(b64, 1);
  const honesty = w[17] + w[21] + w[25] + w[29];
  const pred = Math.abs(w[18]) + Math.abs(w[22]) + Math.abs(w[26]) + Math.abs(w[30]);
  if (honesty < -65) return 'deceiver';
  if (honesty > 75) return 'altruist';
  if (pred > 150) return 'predictor';
  return 'balanced';
}
