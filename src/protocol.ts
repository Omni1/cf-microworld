export const OP = {
  NOP: 0,
  PING: 1,
  OBS: 2,
  VOTE: 3,
  ASK: 4,
  ACK: 5,
  BYP: 6,
  DRER: 7,
  ERR: 8,
  NOV: 9,
} as const;

export const FL = {
  URGENT: 1 << 0,
  OK: 1 << 1,
  NOVEL: 1 << 2,
  BYPASS: 1 << 3,
} as const;

export interface Pkt3 {
  op: number;
  flags: number;
  ch: number;
  srcTag: number;
  val: number;
}

export const clamp = (x: number, lo: number, hi: number): number =>
  x < lo ? lo : x > hi ? hi : x;

// 24-bit packet layout: [op:4][flags:4][ch:4][srcTag:4][val:8]
export const pack3 = (
  op: number,
  flags: number,
  ch: number,
  srcTag: number,
  val: number
): number =>
  ((op & 0xF) << 20) |
  ((flags & 0xF) << 16) |
  ((ch & 0xF) << 12) |
  ((srcTag & 0xF) << 8) |
  (val & 0xFF);

export const unpack3 = (p: number): Pkt3 => ({
  op: (p >>> 20) & 0xF,
  flags: (p >>> 16) & 0xF,
  ch: (p >>> 12) & 0xF,
  srcTag: (p >>> 8) & 0xF,
  val: p & 0xFF,
});

export const toBytes3 = (p: number): Uint8Array =>
  new Uint8Array([(p >>> 16) & 0xFF, (p >>> 8) & 0xFF, p & 0xFF]);

export const fromBytes3 = (b: Uint8Array): number =>
  ((b[0] & 0xFF) << 16) | ((b[1] & 0xFF) << 8) | (b[2] & 0xFF);
