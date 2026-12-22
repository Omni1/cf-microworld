import { FL, OP, clamp, pack3, unpack3 } from './protocol';
import {
  crossoverGenome,
  decodeGenome,
  defaultGenomeForArchetype,
  isValidGenome,
  mutateGenome,
} from './genome';
import type { DecodedGenome } from './genome';

export interface NodeRow {
  id: number;
  state: number;
  energy: number;
  xp: number;
  complexity: number;
  monotony: number;
  op_mask: number;
  ch_mask: number;
  base_thresh: number;
  bypass_thresh: number;
  drer_bias: number;
  last_pkt: number;
  last_in_pkt: number;
  inbox_pkt: number;
  silent_ticks: number;
  gen: number;
  parent_id: number;
  lineage_id: number;
  age_ticks: number;
  dormant_streak: number;
  fitness: number;
  genome: string;
  mem4: number;
}

export interface EdgeRow {
  src_id: number;
  dst_id: number;
  allowed_ops: number;
  allowed_ch: number;
  min_trust: number;
  trust: number;
  weight: number;
  energy_cost: number;
  cooldown: number;
  kind: number;
}

export interface PulseRow {
  id?: number;
  origin_id: number;
  ch: number;
  signed_amp: number;
  ttl: number;
  created_tick: number;
}

export interface EnvState {
  tick_seq: number;
  rng_seed: number;
  diversity_ema: number;
  last_run_ts: number;
  last_rep_ts: number;
}

export interface PopulationOpts {
  minNodes: number;
  maxNodes: number;
  canGrow: boolean;
  mustShrink: boolean;
  protectedIds?: number[];
}

export interface BiomeSpec {
  id: number;
  key: string;
  label: string;
  upkeep: number;
  acceptGain: number;
  novelGain: number;
  okGain: number;
  drerMult: number;
  mutRate: number;
  ageBonus: number;
  errTrustDrop: number;
}

export const BIOMES: BiomeSpec[] = [
  { id: 0, key: 'oasis', label: 'Оазис', upkeep: 1, acceptGain: 2, novelGain: 0, okGain: 1, drerMult: 0.75, mutRate: 0.12, ageBonus: 120, errTrustDrop: 5 },
  { id: 1, key: 'frontier', label: 'Фронтир', upkeep: 2, acceptGain: 3, novelGain: 2, okGain: 2, drerMult: 1.0, mutRate: 0.16, ageBonus: 0, errTrustDrop: 6 },
  { id: 2, key: 'archive', label: 'Архив', upkeep: 1, acceptGain: 2, novelGain: 1, okGain: 1, drerMult: 0.65, mutRate: 0.08, ageBonus: 320, errTrustDrop: 3 },
  { id: 3, key: 'storm', label: 'Шторм', upkeep: 2, acceptGain: 2, novelGain: 1, okGain: 1, drerMult: 1.5, mutRate: 0.26, ageBonus: -160, errTrustDrop: 7 },
];

export function biomeOf(nodeId: number): BiomeSpec {
  const idx = Math.floor((nodeId % 64) / 16);
  return BIOMES[clamp(idx, 0, 3)];
}

export function computeBiomeFertility(nodes: Array<{ id: number; state: number }>): number[] {
  const active = [0, 0, 0, 0];
  const total = [0, 0, 0, 0];
  for (const n of nodes) {
    const bid = biomeOf(Number(n.id)).id;
    total[bid] += 1;
    if (Number(n.state) === 1) active[bid] += 1;
  }
  return [0, 1, 2, 3].map((bid) => {
    const load = total[bid] > 0 ? active[bid] / total[bid] : 0;
    return Number(clamp(1.35 - 0.55 * load, 0.75, 1.35).toFixed(2));
  });
}

function popcount16(m: number): number {
  let x = m & 0xFFFF;
  let c = 0;
  while (x !== 0) {
    c += x & 1;
    x >>>= 1;
  }
  return c;
}

function analyzeMem4(mem4: number): { errStreak: number; repeatStreak: number } {
  const ops = [mem4 & 0xF, (mem4 >>> 4) & 0xF, (mem4 >>> 8) & 0xF, (mem4 >>> 12) & 0xF];
  let errStreak = 0;
  let repeatStreak = 0;
  for (let i = 0; i < 4; i++) {
    if (ops[i] === OP.ERR) errStreak += 1;
    if (ops[i] !== 0 && ops[i] === ops[0]) repeatStreak += 1;
  }
  return { errStreak, repeatStreak };
}

export interface LineageStat {
  lineage_id: number;
  count: number;
  max_gen: number;
  avg_fit: number;
  sample_genome: string;
}

export interface MetricsDelta {
  ticks_run: number;
  pkt_total: number;
  pkt_ok: number;
  pkt_err: number;
  bypass_try: number;
  bypass_ok: number;
  drer_emitted: number;
  env_injects: number;
  diversity_sum: number;
  rebirths: number;
  crossovers: number;
  speciations: number;
  born: number;
  culled: number;
  pop_end: number;
  max_gen: number;
  unique_lineages: number;
  top_lineage_id: number;
  top_lineage_cnt: number;
  avg_fitness: number;
  top_lineages: LineageStat[];
  ch_ok: Record<number, number>;
  ch_err: Record<number, number>;
}

export interface BatchResult {
  dirtyNodes: NodeRow[];
  bornNodes: NodeRow[];
  culledIds: number[];
  dirtyEdges: EdgeRow[];
  newEdges: EdgeRow[];
  remainingPulses: PulseRow[];
  metrics: MetricsDelta;
}

function nextRand(env: EnvState): number {
  let x = (env.rng_seed | 0) || 1;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  env.rng_seed = x >>> 0;
  return (x >>> 0) / 4294967296;
}

function ensureNodeGenome(node: NodeRow): boolean {
  let changed = false;
  if (!isValidGenome(node.genome)) {
    node.genome = defaultGenomeForArchetype(node.id % 4, node.id);
    changed = true;
  }
  if (!Number.isFinite(node.lineage_id) || node.lineage_id < 0) { node.lineage_id = node.id; changed = true; }
  if (!Number.isFinite(node.gen) || node.gen < 1) { node.gen = 1; changed = true; }
  if (!Number.isFinite(node.parent_id)) { node.parent_id = -1; changed = true; }
  if (!Number.isFinite(node.age_ticks)) { node.age_ticks = 0; changed = true; }
  if (!Number.isFinite(node.dormant_streak)) { node.dormant_streak = 0; changed = true; }
  if (!Number.isFinite(node.fitness)) { node.fitness = 0; changed = true; }
  if (!Number.isFinite(node.mem4)) { node.mem4 = 0; changed = true; }
  return changed;
}

const SensorModule = {
  updateMonotony(node: NodeRow, inPkt: number): { isNovel: boolean; errStreak: number; repeatStreak: number } {
    if (inPkt === 0) {
      node.silent_ticks = Math.min(255, node.silent_ticks + 1);
      node.monotony = clamp(node.monotony + 7, 0, 255);
      const ms = analyzeMem4(node.mem4);
      return { isNovel: false, errStreak: ms.errStreak, repeatStreak: ms.repeatStreak };
    }
    const cur = unpack3(inPkt);
    const prev = unpack3(node.last_in_pkt);
    node.mem4 = ((node.mem4 << 4) | (cur.op & 0xF)) & 0xFFFF;
    const ms = analyzeMem4(node.mem4);
    const sameOpCh = cur.op === prev.op && cur.ch === prev.ch;
    const valDiff = Math.abs(cur.val - prev.val);
    const isNovel = !sameOpCh || valDiff >= 22 || (cur.flags & FL.NOVEL) !== 0;
    let mono = isNovel ? Math.floor(node.monotony * 0.65 - 6) : node.monotony + (valDiff < 10 ? 15 : 8);
    if (ms.repeatStreak >= 3) mono += 10;
    node.monotony = clamp(mono, 0, 255);
    node.silent_ticks = 0;
    node.last_in_pkt = inPkt;
    return { isNovel, errStreak: ms.errStreak, repeatStreak: ms.repeatStreak };
  },

  contractedEdges(edges: EdgeRow[], op: number, ch: number): EdgeRow[] {
    const opBit = 1 << op;
    const chBit = 1 << ch;
    return edges.filter((e) => e.cooldown === 0 && e.trust >= e.min_trust && (e.allowed_ops & opBit) !== 0 && (e.allowed_ch & chBit) !== 0);
  },
};

const EgoMaskModule = {
  filterAndEmit(node: NodeRow, gene: DecodedGenome, inPkt: number, isNovel: boolean, errStreak: number): { accept: boolean; outPkt: number; sameClan: boolean; specialistHit: boolean } {
    if (inPkt === 0) {
      const ch = (node.id + (node.age_ticks & 3)) & 0xF;
      const op = node.silent_ticks >= 6 ? OP.ASK : OP.PING;
      const val = clamp(85 + Math.floor(node.monotony / 3) + gene.valShift, 20, 255);
      return { accept: false, outPkt: pack3(op, 0, ch, gene.hue, val), sameClan: false, specialistHit: false };
    }
    const p = unpack3(inPkt);
    const urgent = (p.flags & FL.URGENT) !== 0;
    const sameClan = p.srcTag === gene.hue;
    const chMatch = (node.ch_mask & (1 << p.ch)) !== 0;
    const maskOk = urgent || ((node.op_mask & (1 << p.op)) !== 0 && chMatch);
    const specialistHit = chMatch && popcount16(node.ch_mask) <= 8;
    const kinBonus = sameClan ? Math.floor(gene.coop * 1.8) : -Math.floor((15 - gene.coop) * 0.8);
    const errGuard = errStreak >= 2 ? 12 : 0;
    const monotonyDrop = Math.floor(node.monotony / 7) + Math.floor(node.silent_ticks / 4);
    const effThresh = clamp(node.base_thresh + errGuard - monotonyDrop - node.drer_bias - kinBonus, 12, 245);
    const score = p.val + (isNovel ? 26 : 0) + (urgent ? 38 : 0);
    if (!maskOk || score < effThresh) return { accept: false, outPkt: 0, sameClan, specialistHit: false };
    const mappedOp = gene.ops[p.op % 10] ?? OP.ACK;
    let outFlags = (p.flags & (FL.OK | FL.NOVEL)) | (isNovel ? FL.NOVEL : 0);
    if ((gene.flagBias & 1) !== 0 && mappedOp === OP.ERR) outFlags |= FL.URGENT;
    if ((gene.flagBias & 2) !== 0 && isNovel) outFlags |= FL.NOVEL;
    if ((gene.flagBias & 4) !== 0 && mappedOp === OP.ERR) outFlags &= ~FL.OK;
    if (mappedOp === OP.ACK || mappedOp === OP.VOTE) outFlags |= FL.OK;
    const outVal = clamp(Math.floor(p.val * 0.82 + node.complexity * 4 + gene.valShift), 1, 255);
    return { accept: true, outPkt: mappedOp === OP.NOP ? 0 : pack3(mappedOp, outFlags, p.ch, gene.hue, outVal), sameClan, specialistHit };
  },
};

const BypassModule = {
  maybeBypass(node: NodeRow, gene: DecodedGenome, allOutEdges: EdgeRow[], allNodeIds: number[], ch: number, env: EnvState): { tried: boolean; ok: boolean; targetId: number; newEdge?: EdgeRow } {
    const minEnergy = 16 + Math.floor((15 - gene.risk) / 3);
    if (node.energy < minEnergy) return { tried: false, ok: false, targetId: -1 };
    const riskPenalty = allOutEdges.length === 0 ? 0.04 : 0.1;
    const pSuccess = clamp(0.22 + 0.05 * node.complexity + 0.002 * node.energy + gene.risk * 0.01 - riskPenalty, 0.1, 0.78);
    const ok = nextRand(env) < pSuccess;
    if (!ok) {
      const loss = 6 + Math.floor(gene.risk / 3);
      node.energy = clamp(node.energy - loss, 0, 255);
      for (const e of allOutEdges) {
        if ((e.allowed_ch & (1 << ch)) === 0 || e.trust < e.min_trust) {
          e.trust = clamp(e.trust - 6, 0, 100);
          e.cooldown = Math.max(e.cooldown, 3);
        }
      }
      return { tried: true, ok: false, targetId: -1 };
    }
    node.energy = clamp(node.energy - 5, 0, 255);
    node.xp += 12;
    node.monotony = clamp(node.monotony - 45, 0, 255);
    const candidate = allNodeIds[Math.floor(nextRand(env) * allNodeIds.length)];
    if (candidate !== node.id && !allOutEdges.some((e) => e.dst_id === candidate)) {
      const edge: EdgeRow = { src_id: node.id, dst_id: candidate, allowed_ops: 0xFFFF, allowed_ch: 1 << ch, min_trust: 12, trust: 40, weight: 34, energy_cost: 2, cooldown: 0, kind: 2 };
      return { tried: true, ok: true, targetId: candidate, newEdge: edge };
    }
    const fallback = allOutEdges[Math.floor(nextRand(env) * allOutEdges.length)];
    return { tried: true, ok: true, targetId: fallback ? fallback.dst_id : -1 };
  },
};

const GrowthModule = {
  step(node: NodeRow, energyDelta: number, significant: boolean): { leveledUp: boolean } {
    node.energy = clamp(node.energy + energyDelta, 0, 255);
    if (significant) node.xp += 3;
    if (node.energy <= 0) { node.state = 0; node.drer_bias = 0; return { leveledUp: false }; }
    const needXp = node.complexity * 45;
    if (node.complexity < 8 && node.xp >= needXp) {
      node.xp -= needXp;
      node.complexity += 1;
      node.bypass_thresh = clamp(node.bypass_thresh - 3, 105, 225);
      node.ch_mask = (node.ch_mask | (1 << ((node.id + node.complexity) & 0xF))) & 0xFFFF;
      return { leveledUp: true };
    }
    return { leveledUp: false };
  },
};

const DRERHook = {
  DECAY: 0.55,
  MIN_AMP: 6,
  maybeEmit(node: NodeRow, deltaE: number, leveledUp: boolean, bypassOk: boolean, ch: number, tick: number): PulseRow | null {
    if (Math.abs(deltaE) < 10 && !leveledUp && !bypassOk) return null;
    const biome = biomeOf(node.id);
    const base = leveledUp ? 44 : bypassOk ? 32 : clamp(Math.round(deltaE * 1.9), -58, 58);
    const raw = clamp(Math.round(base * biome.drerMult), -64, 64);
    if (Math.abs(raw) < this.MIN_AMP) return null;
    return { origin_id: node.id, ch, signed_amp: raw, ttl: 2, created_tick: tick };
  },
  propagate(pulses: PulseRow[], outEdgesBySrc: Map<number, EdgeRow[]>, nodesById: Map<number, NodeRow>, geneById: Map<number, DecodedGenome>, tick: number): PulseRow[] {
    const next: PulseRow[] = [];
    for (const pl of pulses) {
      const edges = outEdgesBySrc.get(pl.origin_id) ?? [];
      for (const e of edges) {
        const dst = nodesById.get(e.dst_id);
        if (!dst) continue;
        const g = geneById.get(dst.id);
        const b = biomeOf(dst.id);
        const sens = (g ? 0.35 + (g.drerSens / 15) * 1.15 : 0.8) * b.drerMult;
        const eff = Math.round(pl.signed_amp * sens * (0.5 + e.weight / 510));
        dst.drer_bias = clamp(dst.drer_bias + Math.trunc(eff / 3), -48, 48);
        dst.monotony = clamp(dst.monotony - Math.abs(Math.trunc(eff / 5)), 0, 255);
      }
      const decayed = Math.round(pl.signed_amp * this.DECAY);
      if (pl.ttl > 1 && Math.abs(decayed) >= this.MIN_AMP && next.length < 48) {
        for (const e of edges.slice(0, 2)) {
          next.push({ origin_id: e.dst_id, ch: pl.ch, signed_amp: decayed, ttl: pl.ttl - 1, created_tick: tick });
          if (next.length >= 48) break;
        }
      }
    }
    return next;
  },
};

function pickTournamentParent(pool: NodeRow[], excludeId: number, env: EnvState): NodeRow {
  let best = pool[Math.floor(nextRand(env) * pool.length)];
  for (let i = 0; i < 3; i++) {
    const cand = pool[Math.floor(nextRand(env) * pool.length)];
    if (cand.id === excludeId) continue;
    if (best.id === excludeId || cand.fitness > best.fitness) best = cand;
  }
  return best;
}

export function runTickBatch(
  nodes: NodeRow[],
  edges: EdgeRow[],
  initialPulses: PulseRow[],
  env: EnvState,
  microTicks = 8,
  popOpts?: PopulationOpts
): BatchResult {
  const pop: PopulationOpts = popOpts ?? { minNodes: 64, maxNodes: 128, canGrow: false, mustShrink: false };
  const protectedSet = new Set<number>(pop.protectedIds ?? []);
  const nodesById = new Map<number, NodeRow>(nodes.map((n) => [n.id, n]));
  const usedIds = new Set<number>(nodes.map((n) => n.id));
  const allIds = nodes.map((n) => n.id);
  const outBySrc = new Map<number, EdgeRow[]>();
  const dirtyNodeIds = new Set<number>();
  const bornNodeIds = new Set<number>();
  const bornNodes: NodeRow[] = [];
  const culledIds: number[] = [];
  const dirtyEdgeKeys = new Set<string>();
  const newEdges: EdgeRow[] = [];
  const edgeKey = (e: EdgeRow) => e.src_id + ':' + e.dst_id;
  const geneById = new Map<number, DecodedGenome>();

  for (const n of nodes) {
    if (ensureNodeGenome(n)) dirtyNodeIds.add(n.id);
    geneById.set(n.id, decodeGenome(n.genome));
  }
  for (const e of edges) {
    let arr = outBySrc.get(e.src_id);
    if (!arr) { arr = []; outBySrc.set(e.src_id, arr); }
    arr.push(e);
  }

  const metrics: MetricsDelta = {
    ticks_run: microTicks, pkt_total: 0, pkt_ok: 0, pkt_err: 0,
    bypass_try: 0, bypass_ok: 0, drer_emitted: 0, env_injects: 0,
    diversity_sum: 0, rebirths: 0, crossovers: 0, speciations: 0,
    born: 0, culled: 0, pop_end: nodes.length,
    max_gen: 1, unique_lineages: 0, top_lineage_id: 0, top_lineage_cnt: 0,
    avg_fitness: 0, top_lineages: [], ch_ok: {}, ch_err: {},
  };

  let activePulses = initialPulses.slice(0, 48);
  let mailbox = new Map<number, number>();
  for (const n of nodes) {
    if (n.inbox_pkt !== 0) { mailbox.set(n.id, n.inbox_pkt); n.inbox_pkt = 0; dirtyNodeIds.add(n.id); }
  }
  const rand = () => nextRand(env);

  for (let t = 0; t < microTicks; t++) {
    env.tick_seq += 1;
    const nextMailbox = new Map<number, number>();
    const emittedPulses: PulseRow[] = [];
    const uniqueOut = new Set<number>();
    let outCount = 0;
    const biomeFert = computeBiomeFertility(nodes);

    if (activePulses.length > 0) activePulses = DRERHook.propagate(activePulses, outBySrc, nodesById, geneById, env.tick_seq);
    for (const e of edges) { if (e.cooldown > 0) { e.cooldown -= 1; dirtyEdgeKeys.add(edgeKey(e)); } }

    const lineageCounts = new Map<number, number>();
    for (const n of nodes) lineageCounts.set(n.lineage_id, (lineageCounts.get(n.lineage_id) ?? 0) + 1);
    const activePool = nodes.filter((n) => n.state === 1);

    for (const node of nodes) {
      const biome = biomeOf(node.id);
      const fert = biomeFert[biome.id];
      const gene = geneById.get(node.id) ?? decodeGenome(node.genome);
      node.age_ticks += 1;
      node.fitness *= 0.994;

      const maxDormant = 14 + (node.id % 6);
      const maxAge = 880 + biome.ageBonus + ((node.id * 37) % 260);
      const needsRebirth = activePool.length >= 4 && (node.dormant_streak >= maxDormant || node.age_ticks >= maxAge);

      if (needsRebirth) {
        const parentA = pickTournamentParent(activePool, node.id, env);
        let childGenome = parentA.genome;
        if (rand() < 0.28) {
          const parentB = pickTournamentParent(activePool, parentA.id, env);
          if (parentB.id !== parentA.id) { childGenome = crossoverGenome(parentA.genome, parentB.genome, rand); metrics.crossovers += 1; }
        }
        const dominantShare = (lineageCounts.get(parentA.lineage_id) ?? 0) / Math.max(1, nodes.length);
        let childLineage = parentA.lineage_id;
        let mutRate = biome.mutRate;
        if (dominantShare >= 0.4) { childLineage = ((env.tick_seq * 131 + node.id * 17) % 899999) + 100000; mutRate = 0.36; metrics.speciations += 1; }
        node.genome = mutateGenome(childGenome, rand, mutRate);
        node.lineage_id = childLineage; node.parent_id = parentA.id; node.gen = Math.max(1, parentA.gen) + 1;
        node.base_thresh = clamp(parentA.base_thresh + Math.round((rand() - 0.5) * 20), 25, 220);
        node.bypass_thresh = clamp(parentA.bypass_thresh + Math.round((rand() - 0.5) * 20), 95, 230);
        let mask = parentA.ch_mask || 0xFFFF;
        if (rand() < 0.35) { mask ^= 1 << Math.floor(rand() * 16); if ((mask & 0xFFFF) === 0) mask = 1 << (node.id & 0xF); }
        node.ch_mask = mask & 0xFFFF; node.state = 1; node.energy = 68; node.xp = 0; node.complexity = 1;
        node.monotony = 15; node.silent_ticks = 0; node.dormant_streak = 0; node.age_ticks = 0; node.fitness = 0; node.drer_bias = 0; node.mem4 = 0;
        geneById.set(node.id, decodeGenome(node.genome));
        for (const e of outBySrc.get(node.id) ?? []) { e.trust = Math.max(18, Math.floor(e.trust * 0.65)); e.cooldown = 0; dirtyEdgeKeys.add(edgeKey(e)); }
        lineageCounts.set(childLineage, (lineageCounts.get(childLineage) ?? 0) + 1);
        metrics.rebirths += 1; dirtyNodeIds.add(node.id);
        continue;
      }

      if (node.state === 0) {
        node.dormant_streak += 1; node.energy = clamp(node.energy + 2, 0, 255); node.fitness = clamp(node.fitness - 0.4, -50, 500);
        if (node.energy >= 26 + (node.id % 14)) { node.state = 1; node.dormant_streak = 0; }
        dirtyNodeIds.add(node.id);
        continue;
      }

      node.dormant_streak = 0; node.fitness = clamp(node.fitness + 0.12, -50, 500);
      if (node.drer_bias !== 0) node.drer_bias -= Math.sign(node.drer_bias);
      const inPkt = mailbox.get(node.id) ?? 0;
      const startEnergy = node.energy;
      const { isNovel, errStreak, repeatStreak } = SensorModule.updateMonotony(node, inPkt);
      const { accept, outPkt, sameClan, specialistHit } = EgoMaskModule.filterAndEmit(node, gene, inPkt, isNovel, errStreak);
      const complexityTax = Math.floor(node.complexity / 3);
      const loudTax = gene.valShift > 18 ? 1 : 0;
      const crowdTax = fert <= 0.85 ? 1 : 0;
      const sparseBonus = fert >= 1.15 ? 1 : 0;
      let energyDelta = -(biome.upkeep + complexityTax + loudTax + crowdTax) + sparseBonus;

      if (accept) {
        energyDelta += biome.acceptGain + (isNovel ? biome.novelGain : 0) + (specialistHit ? 1 : 0);
        node.fitness = clamp(node.fitness + (isNovel ? 1.0 : 0.6) + (specialistHit ? 0.5 : 0), -50, 500);
      }
      if (inPkt !== 0) {
        const inp = unpack3(inPkt);
        if ((inp.flags & FL.OK) !== 0 && accept) {
          energyDelta += biome.okGain;
          node.fitness = clamp(node.fitness + (biome.id === 1 ? 0.9 : 0.45), -50, 500);
          if (inp.op === OP.OBS && (inp.flags & FL.URGENT) !== 0) { energyDelta += 2; node.fitness = clamp(node.fitness + 1.5, -50, 500); }
        } else if (inp.op === OP.ERR) { energyDelta -= 1; node.fitness = clamp(node.fitness - 0.6, -50, 500); }
      }
      if (sameClan && accept) node.fitness = clamp(node.fitness + 0.2, -50, 500);

      let outEdges = outBySrc.get(node.id) ?? [];
      let bypassOk = false;
      const targetCh = outPkt !== 0 ? unpack3(outPkt).ch : node.id & 0xF;
      let delivered = false;
      if (outPkt !== 0) {
        const opOut = unpack3(outPkt).op;
        const flOut = unpack3(outPkt).flags;
        const allowed = SensorModule.contractedEdges(outEdges, opOut, targetCh);
        metrics.pkt_total += 1;
        if ((flOut & FL.OK) !== 0) { metrics.pkt_ok += 1; metrics.ch_ok[targetCh] = (metrics.ch_ok[targetCh] ?? 0) + 1; }
        else if (opOut === OP.ERR) { metrics.pkt_err += 1; metrics.ch_err[targetCh] = (metrics.ch_err[targetCh] ?? 0) + 1; }
        if (allowed.length > 0) {
          allowed.sort((a, b) => b.weight * b.trust - a.weight * a.trust);
          const chosen = allowed[0];
          nextMailbox.set(chosen.dst_id, outPkt); energyDelta -= chosen.energy_cost;
          let trustGain = 1;
          if (gene.coop >= 10 && node.energy > 18) { energyDelta -= 1; trustGain = 2; node.fitness = clamp(node.fitness + 0.35, -50, 500); }
          if ((flOut & FL.OK) !== 0) { chosen.trust = clamp(chosen.trust + trustGain, 0, 100); chosen.weight = clamp(chosen.weight + 2, 0, 255); }
          else if (opOut === OP.ERR) {
            chosen.trust = clamp(chosen.trust - (biome.errTrustDrop + (errStreak >= 2 ? 3 : 0)), 0, 100);
            chosen.weight = clamp(chosen.weight - 4, 0, 255);
            if (chosen.trust < 15) chosen.cooldown = 4;
          }
          dirtyEdgeKeys.add(edgeKey(chosen)); node.last_pkt = outPkt; uniqueOut.add(outPkt); outCount += 1; delivered = true;
          node.fitness = clamp(node.fitness + 0.2, -50, 500);
        }
      }

      const blockedContract = outPkt !== 0 && !delivered;
      const boredTrigger = (node.monotony >= Math.min(node.bypass_thresh, 140) || repeatStreak >= 3) && rand() < 0.22 + gene.risk / 40 + (biome.id === 3 ? 0.1 : 0);
      if (blockedContract || boredTrigger) {
        const br = BypassModule.maybeBypass(node, gene, outEdges, allIds, targetCh, env);
        if (br.tried) {
          metrics.bypass_try += 1;
          if (br.ok) {
            metrics.bypass_ok += 1; bypassOk = true; node.fitness = clamp(node.fitness + 1.8, -50, 500);
            if (br.newEdge) {
              edges.push(br.newEdge); newEdges.push(br.newEdge);
              let arr = outBySrc.get(br.newEdge.src_id); if (!arr) { arr = []; outBySrc.set(br.newEdge.src_id, arr); } arr.push(br.newEdge); outEdges = arr;
            }
            if (br.targetId >= 0) {
              const bpkt = pack3(OP.BYP, FL.BYPASS | FL.NOVEL | FL.OK, targetCh, gene.hue, clamp(node.energy, 0, 255));
              nextMailbox.set(br.targetId, bpkt); node.last_pkt = bpkt; uniqueOut.add(bpkt); outCount += 1;
            }
          } else { node.fitness = clamp(node.fitness - 0.8, -50, 500); }
        }
      }

      const { leveledUp } = GrowthModule.step(node, energyDelta, accept || bypassOk);
      if (leveledUp) node.fitness = clamp(node.fitness + 4.0, -50, 500);
      const pulse = DRERHook.maybeEmit(node, node.energy - startEnergy, leveledUp, bypassOk, targetCh, env.tick_seq);
      if (pulse && emittedPulses.length < 16) { emittedPulses.push(pulse); metrics.drer_emitted += 1; }
      dirtyNodeIds.add(node.id);
    }

    const diversity = outCount > 0 ? uniqueOut.size / outCount : 0;
    metrics.diversity_sum += diversity; env.diversity_ema = env.diversity_ema * 0.8 + diversity * 0.2;
    if (diversity < 0.35 && nodes.length >= 2) {
      const target = nodes[Math.floor(rand() * nodes.length)];
      const novCh = Math.floor(rand() * 16);
      nextMailbox.set(target.id, pack3(OP.NOV, FL.NOVEL | FL.URGENT | FL.OK, novCh, 0xF, 180 + Math.floor(rand() * 70)));
      metrics.env_injects += 1;
      const src = nodes[Math.floor(rand() * nodes.length)];
      const dst = nodes[Math.floor(rand() * nodes.length)];
      if (src.id !== dst.id && !(outBySrc.get(src.id) ?? []).some((e) => e.dst_id === dst.id)) {
        const weak: EdgeRow = { src_id: src.id, dst_id: dst.id, allowed_ops: 0xFFFF, allowed_ch: 1 << novCh, min_trust: 10, trust: 30, weight: 22, energy_cost: 1, cooldown: 0, kind: 1 };
        edges.push(weak); newEdges.push(weak);
        let arr = outBySrc.get(src.id); if (!arr) { arr = []; outBySrc.set(src.id, arr); } arr.push(weak);
      }
    }
    activePulses = activePulses.concat(emittedPulses).slice(-48);
    mailbox = nextMailbox;
  }

  for (const [id, pkt] of mailbox) {
    const n = nodesById.get(id);
    if (n) { n.inbox_pkt = pkt; dirtyNodeIds.add(id); }
  }

  // Dynamic population regulation: grow up to maxNodes on prosperity, cull down to minNodes (never below 64) on stress/D1 limit
  const endActive = nodes.filter((n) => n.state === 1);
  const endAvgE = nodes.reduce((s, n) => s + n.energy, 0) / Math.max(1, nodes.length);
  const endActiveRatio = endActive.length / Math.max(1, nodes.length);
  const divBatch = metrics.diversity_sum / Math.max(1, metrics.ticks_run);

  const shouldCull = nodes.length > pop.minNodes && (pop.mustShrink || endAvgE < 42 || endActiveRatio < 0.55);
  if (shouldCull) {
    const maxCull = pop.mustShrink ? Math.min(4, nodes.length - pop.minNodes) : Math.min(2, nodes.length - pop.minNodes);
    const candidates = nodes
      .filter((n) => n.id >= pop.minNodes && !protectedSet.has(n.id))
      .sort((a, b) => b.dormant_streak - a.dormant_streak || a.fitness - b.fitness || a.energy - b.energy);
    for (const victim of candidates.slice(0, maxCull)) {
      if (nodes.length <= pop.minNodes) break;
      culledIds.push(victim.id);
      dirtyNodeIds.delete(victim.id);
      nodesById.delete(victim.id);
      usedIds.delete(victim.id);
      const idx = nodes.findIndex((x) => x.id === victim.id);
      if (idx >= 0) nodes.splice(idx, 1);
      metrics.culled += 1;
    }
  } else if (pop.canGrow && !pop.mustShrink && nodes.length < pop.maxNodes && endActiveRatio >= 0.68 && endAvgE >= 66 && divBatch >= 0.45) {
    const maxBirths = Math.min(2, pop.maxNodes - nodes.length);
    const fitParents = endActive.filter((n) => n.energy >= 90 && n.fitness >= 10).sort((a, b) => b.fitness - a.fitness || b.energy - a.energy);
    for (let b = 0; b < maxBirths && b < fitParents.length; b++) {
      const parent = fitParents[b];
      let newId = pop.minNodes;
      while (usedIds.has(newId) && newId < pop.maxNodes + 64) newId += 1;
      if (usedIds.has(newId)) break;
      usedIds.add(newId);
      let childGenome = parent.genome;
      if (rand() < 0.3 && fitParents.length >= 2) {
        const partner = fitParents[(b + 1) % fitParents.length];
        if (partner.id !== parent.id) { childGenome = crossoverGenome(parent.genome, partner.genome, rand); metrics.crossovers += 1; }
      }
      parent.energy = clamp(parent.energy - 34, 20, 255);
      parent.fitness = clamp(parent.fitness - 3, -50, 500);
      dirtyNodeIds.add(parent.id);

      const child: NodeRow = {
        id: newId, state: 1, energy: 56, xp: 0, complexity: 1, monotony: 12,
        op_mask: parent.op_mask || 0xFFFF, ch_mask: parent.ch_mask || 0xFFFF,
        base_thresh: clamp(parent.base_thresh + Math.round((rand() - 0.5) * 16), 25, 220),
        bypass_thresh: clamp(parent.bypass_thresh + Math.round((rand() - 0.5) * 16), 95, 230),
        drer_bias: 0, last_pkt: 0, last_in_pkt: 0, inbox_pkt: 0, silent_ticks: 0,
        gen: Math.max(1, parent.gen) + 1, parent_id: parent.id, lineage_id: parent.lineage_id,
        age_ticks: 0, dormant_streak: 0, fitness: 0,
        genome: mutateGenome(childGenome, rand, biomeOf(newId).mutRate), mem4: 0,
      };
      nodes.push(child); nodesById.set(newId, child); geneById.set(newId, decodeGenome(child.genome));
      bornNodes.push(child); bornNodeIds.add(newId); metrics.born += 1;

      const backEdge: EdgeRow = { src_id: newId, dst_id: parent.id, allowed_ops: 0xFFFF, allowed_ch: 0xFFFF, min_trust: 10, trust: 45, weight: 36, energy_cost: 1, cooldown: 0, kind: 1 };
      const fwdEdge: EdgeRow = { src_id: parent.id, dst_id: newId, allowed_ops: 0xFFFF, allowed_ch: 0xFFFF, min_trust: 10, trust: 45, weight: 36, energy_cost: 1, cooldown: 0, kind: 1 };
      newEdges.push(backEdge, fwdEdge); edges.push(backEdge, fwdEdge);
    }
  }

  const byLin = new Map<number, { count: number; maxGen: number; fitSum: number; sample: string }>();
  let fitTotal = 0; let maxGen = 1;
  for (const n of nodes) {
    fitTotal += n.fitness; if (n.gen > maxGen) maxGen = n.gen;
    const cur = byLin.get(n.lineage_id);
    if (!cur) byLin.set(n.lineage_id, { count: 1, maxGen: n.gen, fitSum: n.fitness, sample: n.genome });
    else { cur.count += 1; if (n.gen > cur.maxGen) cur.maxGen = n.gen; cur.fitSum += n.fitness; if (n.fitness > cur.fitSum / cur.count) cur.sample = n.genome; }
  }
  const topLineages: LineageStat[] = Array.from(byLin.entries())
    .map(([lineage_id, s]) => ({ lineage_id, count: s.count, max_gen: s.maxGen, avg_fit: Number((s.fitSum / s.count).toFixed(1)), sample_genome: s.sample }))
    .sort((a, b) => b.count - a.count || b.avg_fit - a.avg_fit)
    .slice(0, 6);

  metrics.pop_end = nodes.length; metrics.max_gen = maxGen; metrics.unique_lineages = byLin.size;
  metrics.top_lineage_id = topLineages[0]?.lineage_id ?? 0; metrics.top_lineage_cnt = topLineages[0]?.count ?? 0;
  metrics.avg_fitness = Number((fitTotal / Math.max(1, nodes.length)).toFixed(1)); metrics.top_lineages = topLineages;

  return {
    dirtyNodes: nodes.filter((n) => dirtyNodeIds.has(n.id) && !bornNodeIds.has(n.id)),
    bornNodes,
    culledIds,
    dirtyEdges: edges.filter((e) => dirtyEdgeKeys.has(edgeKey(e))),
    newEdges,
    remainingPulses: activePulses.slice(0, 48),
    metrics,
  };
}
