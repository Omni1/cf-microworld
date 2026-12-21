import { OP, clamp } from './protocol';

const HEX = '0123456789abcdef';

export interface DecodedGenome {
  ops: number[];
  coop: number;
  risk: number;
  drerSens: number;
  valShift: number;
  flagBias: number;
  hue: number;
}

export function readNibble(genome: string, idx: number): number {
  if (!genome || idx >= genome.length) return 0;
  const v = parseInt(genome[idx], 16);
  return Number.isFinite(v) ? v & 0xF : 0;
}

export function setNibble(genome: string, idx: number, val: number): string {
  const ch = HEX[val & 0xF];
  return genome.slice(0, idx) + ch + genome.slice(idx + 1);
}

export function isValidGenome(g: string | undefined | null): boolean {
  return typeof g === 'string' && g.length === 16;
}

// 16 hex chars (8 bytes): slots 0..9 = op reaction map, 10=coop, 11=risk, 12=drerSens, 13=valShift, 14=flagBias, 15=hue
export function defaultGenomeForArchetype(archetype: number, nodeId: number): string {
  const hue = nodeId & 0xF;
  const a = archetype & 3;
  // Base op reactions for NOP,PING,OBS,VOTE,ASK,ACK,BYP,DRER,ERR,NOV
  let ops: number[];
  let coop: number;
  let risk: number;
  let drerSens: number;
  let valShift: number;
  let flagBias: number;

  if (a === 0) {
    // Scout: cooperative observer
    ops = [OP.PING, OP.ACK, OP.VOTE, OP.ACK, OP.OBS, OP.ACK, OP.ACK, OP.VOTE, OP.ASK, OP.VOTE];
    coop = 11; risk = 6; drerSens = 11; valShift = 9; flagBias = 2;
  } else if (a === 1) {
    // Filter: cautious gatekeeper
    ops = [OP.NOP, OP.ACK, OP.ACK, OP.VOTE, OP.PING, OP.ACK, OP.ERR, OP.ACK, OP.ASK, OP.OBS];
    coop = 8; risk = 3; drerSens = 5; valShift = 6; flagBias = 4;
  } else if (a === 2) {
    // Conservative: stoic loyalist
    ops = [OP.NOP, OP.ACK, OP.OBS, OP.ACK, OP.PING, OP.ACK, OP.ERR, OP.ACK, OP.ERR, OP.OBS];
    coop = 13; risk = 2; drerSens = 3; valShift = 7; flagBias = 0;
  } else {
    // Mutator: bold rebel / amplifier
    ops = [OP.ASK, OP.OBS, OP.VOTE, OP.VOTE, OP.BYP, OP.OBS, OP.BYP, OP.NOV, OP.BYP, OP.NOV];
    coop = 5; risk = 13; drerSens = 10; valShift = 12; flagBias = 3;
  }

  const traits = [coop, risk, drerSens, valShift, flagBias, hue];
  return ops.concat(traits).map((v) => HEX[v & 0xF]).join('');
}

export function decodeGenome(genome: string): DecodedGenome {
  const g = isValidGenome(genome) ? genome : defaultGenomeForArchetype(0, 0);
  const ops: number[] = [];
  for (let i = 0; i < 10; i++) {
    ops.push(readNibble(g, i) % 10);
  }
  return {
    ops,
    coop: readNibble(g, 10),
    risk: readNibble(g, 11),
    drerSens: readNibble(g, 12),
    valShift: (readNibble(g, 13) - 7) * 6,
    flagBias: readNibble(g, 14),
    hue: readNibble(g, 15),
  };
}

export function crossoverGenome(a: string, b: string, rand: () => number): string {
  const ga = isValidGenome(a) ? a : defaultGenomeForArchetype(0, 0);
  const gb = isValidGenome(b) ? b : defaultGenomeForArchetype(3, 1);
  const cut = 3 + Math.floor(rand() * 10);
  return ga.slice(0, cut) + gb.slice(cut);
}

export function mutateGenome(genome: string, rand: () => number, rate = 0.14): string {
  let out = isValidGenome(genome) ? genome : defaultGenomeForArchetype(0, 0);
  // Always mutate at least 1 locus so generations diverge
  const forced = Math.floor(rand() * 16);
  const forcedVal = forced < 10
    ? Math.floor(rand() * 10)
    : clamp(readNibble(out, forced) + (rand() < 0.5 ? -2 : 2) + (rand() < 0.35 ? 1 : 0), 0, 15);
  out = setNibble(out, forced, forcedVal);

  for (let i = 0; i < 16; i++) {
    if (i === forced || rand() >= rate) continue;
    if (i < 10) {
      out = setNibble(out, i, Math.floor(rand() * 10));
    } else if (i === 15) {
      out = setNibble(out, i, Math.floor(rand() * 16));
    } else {
      const step = rand() < 0.5 ? -1 : 1;
      const jump = rand() < 0.25 ? 2 : 1;
      out = setNibble(out, i, clamp(readNibble(out, i) + step * jump, 0, 15));
    }
  }
  return out;
}

export function describeGenome(genome: string): string {
  const d = decodeGenome(genome);
  const obsRole = ['silent', 'pinger', 'observer', 'voter', 'asker', 'acker', 'rebel', 'resonator', 'alarmist', 'noveler'][d.ops[OP.OBS]] || 'voter';
  return obsRole + ' | coop=' + d.coop + ' risk=' + d.risk + ' drer=' + d.drerSens + ' hue=' + HEX[d.hue];
}
