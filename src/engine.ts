import { FL, OP, clamp, pack3, unpack3 } from './protocol';
import { crossoverGenome, decodeGenome, defaultGenomeForArchetype, isValidGenome, mutateGenome } from './genome';
import type { DecodedGenome } from './genome';
import { brainForward, classifyBrainRole, crossoverBrain, decodeBrain, initBrain, mutateBrain } from './brain';

export interface NodeRow {
  id: number; state: number; energy: number; xp: number; complexity: number; monotony: number;
  op_mask: number; ch_mask: number; base_thresh: number; bypass_thresh: number; drer_bias: number;
  last_pkt: number; last_in_pkt: number; inbox_pkt: number; silent_ticks: number;
  gen: number; parent_id: number; lineage_id: number; age_ticks: number; dormant_streak: number;
  fitness: number; genome: string; mem4: number;
  brain?: string; h?: number[]; pred_val?: number; pred_hits?: number; pred_tries?: number;
  lies_ok?: number; lies_caught?: number; civic_rep?: number;
}

export interface EdgeRow { src_id: number; dst_id: number; allowed_ops: number; allowed_ch: number; min_trust: number; trust: number; weight: number; energy_cost: number; cooldown: number; kind: number; }
export interface PulseRow { id?: number; origin_id: number; ch: number; signed_amp: number; ttl: number; created_tick: number; }
export interface EnvState { tick_seq: number; rng_seed: number; diversity_ema: number; last_run_ts: number; last_rep_ts: number; biome_pools?: number[]; }
export interface PopulationOpts { minNodes: number; maxNodes: number; canGrow: boolean; mustShrink: boolean; protectedIds?: number[]; }
export interface BiomeSpec { id: number; key: string; label: string; upkeep: number; acceptGain: number; novelGain: number; okGain: number; drerMult: number; mutRate: number; ageBonus: number; errTrustDrop: number; }

export const BIOMES: BiomeSpec[] = [
  { id: 0, key: 'oasis', label: 'Оазис', upkeep: 1, acceptGain: 3, novelGain: 0, okGain: 1, drerMult: 0.75, mutRate: 0.12, ageBonus: 120, errTrustDrop: 5 },
  { id: 1, key: 'frontier', label: 'Фронтир', upkeep: 2, acceptGain: 4, novelGain: 2, okGain: 2, drerMult: 1.0, mutRate: 0.16, ageBonus: 0, errTrustDrop: 6 },
  { id: 2, key: 'archive', label: 'Архив', upkeep: 1, acceptGain: 3, novelGain: 1, okGain: 1, drerMult: 0.65, mutRate: 0.08, ageBonus: 320, errTrustDrop: 3 },
  { id: 3, key: 'storm', label: 'Шторм', upkeep: 2, acceptGain: 3, novelGain: 1, okGain: 1, drerMult: 1.5, mutRate: 0.26, ageBonus: -160, errTrustDrop: 7 },
];

export function biomeOf(nodeId: number): BiomeSpec { return BIOMES[clamp(Math.floor((nodeId % 64) / 16), 0, 3)]; }
export function computeBiomeFertility(nodes: Array<{ id: number; state: number }>): number[] {
  const active = [0, 0, 0, 0]; const total = [0, 0, 0, 0];
  for (const n of nodes) { const bid = biomeOf(Number(n.id)).id; total[bid] += 1; if (Number(n.state) === 1) active[bid] += 1; }
  return [0, 1, 2, 3].map((bid) => Number(clamp(1.35 - 0.55 * (total[bid] > 0 ? active[bid] / total[bid] : 0), 0.75, 1.35).toFixed(2)));
}
function popcount16(m: number): number { let x = m & 0xFFFF; let c = 0; while (x !== 0) { c += x & 1; x >>>= 1; } return c; }
function analyzeMem4(mem4: number): { errStreak: number; repeatStreak: number } {
  const ops = [mem4 & 0xF, (mem4 >>> 4) & 0xF, (mem4 >>> 8) & 0xF, (mem4 >>> 12) & 0xF];
  let errStreak = 0; let repeatStreak = 0;
  for (let i = 0; i < 4; i++) { if (ops[i] === OP.ERR) errStreak += 1; if (ops[i] !== 0 && ops[i] === ops[0]) repeatStreak += 1; }
  return { errStreak, repeatStreak };
}

export interface LineageStat { lineage_id: number; count: number; max_gen: number; avg_fit: number; sample_genome: string; }
export interface RoleCounts { deceiver: number; altruist: number; predictor: number; balanced: number; }
export interface MetricsDelta {
  ticks_run: number; pkt_total: number; pkt_ok: number; pkt_err: number; bypass_try: number; bypass_ok: number;
  drer_emitted: number; env_injects: number; diversity_sum: number; rebirths: number; crossovers: number; speciations: number;
  born: number; culled: number; pop_end: number; max_gen: number; unique_lineages: number; top_lineage_id: number; top_lineage_cnt: number;
  avg_fitness: number; pred_tries: number; pred_hits: number; pred_acc: number; lies_ok: number; lies_caught: number;
  civic_deposits: number; civic_audits: number; civic_rescues: number; civic_births: number; biome_pools: number[];
  roles: RoleCounts; top_lineages: LineageStat[]; ch_ok: Record<number, number>; ch_err: Record<number, number>;
}
export interface BatchResult { dirtyNodes: NodeRow[]; bornNodes: NodeRow[]; culledIds: number[]; dirtyEdges: EdgeRow[]; newEdges: EdgeRow[]; remainingPulses: PulseRow[]; metrics: MetricsDelta; }
interface MailEntry { pkt: number; fromId: number; lied: boolean; }

function nextRand(env: EnvState): number { let x = (env.rng_seed | 0) || 1; x ^= x << 13; x ^= x >>> 17; x ^= x << 5; env.rng_seed = x >>> 0; return (x >>> 0) / 4294967296; }
function hasLieHistory(n: NodeRow): boolean { return Number(n.lies_caught ?? 0) > 0 || Number(n.lies_ok ?? 0) > 0; }
function isVerifiedConstructive(n: NodeRow): boolean { return !hasLieHistory(n) && (Number(n.civic_rep ?? 0) >= 1 || Number(n.pred_hits ?? 0) >= 1); }
function selectionScore(n: NodeRow): number {
  return n.fitness + Math.min(40, Number(n.civic_rep ?? 0) * 0.8) + Math.min(20, Number(n.pred_hits ?? 0) * 0.2) - Number(n.lies_caught ?? 0) * 6 - Number(n.lies_ok ?? 0) * 3;
}

function ensureNodeState(node: NodeRow): boolean {
  let changed = false;
  if (!isValidGenome(node.genome)) { node.genome = defaultGenomeForArchetype(node.id % 4, node.id); changed = true; }
  if (typeof node.brain !== 'string' || node.brain.length < 44) { node.brain = initBrain(node.id % 4, node.id); changed = true; }
  if (!Array.isArray(node.h) || node.h.length !== 4) { node.h = [0, 0, 0, 0]; changed = true; }
  if (!Number.isFinite(node.lineage_id) || node.lineage_id < 0) { node.lineage_id = node.id; changed = true; }
  if (!Number.isFinite(node.gen) || node.gen < 1) { node.gen = 1; changed = true; }
  if (!Number.isFinite(node.parent_id)) { node.parent_id = -1; changed = true; }
  if (!Number.isFinite(node.age_ticks)) { node.age_ticks = 0; changed = true; }
  if (!Number.isFinite(node.dormant_streak)) { node.dormant_streak = 0; changed = true; }
  if (!Number.isFinite(node.fitness)) { node.fitness = 0; changed = true; }
  if (!Number.isFinite(node.mem4)) { node.mem4 = 0; changed = true; }
  if (!Number.isFinite(node.pred_val)) { node.pred_val = 128; changed = true; }
  if (!Number.isFinite(node.pred_hits)) { node.pred_hits = 0; changed = true; }
  if (!Number.isFinite(node.pred_tries)) { node.pred_tries = 0; changed = true; }
  if (!Number.isFinite(node.lies_ok)) { node.lies_ok = 0; changed = true; }
  if (!Number.isFinite(node.lies_caught)) { node.lies_caught = 0; changed = true; }
  if (!Number.isFinite(node.civic_rep)) { node.civic_rep = 0; changed = true; }
  return changed;
}

const SensorModule = {
  updateMonotony(node: NodeRow, inPkt: number): { isNovel: boolean; errStreak: number; repeatStreak: number } {
    if (inPkt === 0) { node.silent_ticks = Math.min(255, node.silent_ticks + 1); node.monotony = clamp(node.monotony + 7, 0, 255); return { isNovel: false, ...analyzeMem4(node.mem4) }; }
    const cur = unpack3(inPkt); const prev = unpack3(node.last_in_pkt);
    node.mem4 = ((node.mem4 << 4) | (cur.op & 0xF)) & 0xFFFF;
    const ms = analyzeMem4(node.mem4);
    const isNovel = cur.op !== prev.op || cur.ch !== prev.ch || Math.abs(cur.val - prev.val) >= 22 || (cur.flags & FL.NOVEL) !== 0;
    node.monotony = clamp((isNovel ? Math.floor(node.monotony * 0.65 - 6) : node.monotony + (Math.abs(cur.val - prev.val) < 10 ? 15 : 8)) + (ms.repeatStreak >= 3 ? 10 : 0), 0, 255);
    node.silent_ticks = 0; node.last_in_pkt = inPkt;
    return { isNovel, ...ms };
  },
  contractedEdges(edges: EdgeRow[], op: number, ch: number): EdgeRow[] {
    const opBit = 1 << op; const chBit = 1 << ch;
    return edges.filter((e) => e.cooldown === 0 && e.trust >= e.min_trust && (e.allowed_ops & opBit) !== 0 && (e.allowed_ch & chBit) !== 0);
  },
};

const BypassModule = {
  maybeBypass(node: NodeRow, gene: DecodedGenome, allOutEdges: EdgeRow[], allNodeIds: number[], ch: number, env: EnvState): { tried: boolean; ok: boolean; targetId: number; newEdge?: EdgeRow } {
    if (node.energy < 18 + Math.floor((15 - gene.risk) / 3)) return { tried: false, ok: false, targetId: -1 };
    const pSuccess = clamp(0.24 + 0.05 * node.complexity + 0.002 * node.energy + gene.risk * 0.01 - (allOutEdges.length === 0 ? 0.04 : 0.09), 0.12, 0.8);
    if (nextRand(env) >= pSuccess) {
      node.energy = clamp(node.energy - (5 + Math.floor(gene.risk / 3)), 0, 255);
      for (const e of allOutEdges) { if ((e.allowed_ch & (1 << ch)) === 0 || e.trust < e.min_trust) { e.trust = clamp(e.trust - 6, 0, 100); e.cooldown = Math.max(e.cooldown, 3); } }
      return { tried: true, ok: false, targetId: -1 };
    }
    node.energy = clamp(node.energy - 4, 0, 255); node.xp += 12; node.monotony = clamp(node.monotony - 45, 0, 255);
    const candidate = allNodeIds[Math.floor(nextRand(env) * allNodeIds.length)];
    if (candidate !== node.id && !allOutEdges.some((e) => e.dst_id === candidate)) {
      return { tried: true, ok: true, targetId: candidate, newEdge: { src_id: node.id, dst_id: candidate, allowed_ops: 0xFFFF, allowed_ch: 1 << ch, min_trust: 12, trust: 42, weight: 34, energy_cost: 2, cooldown: 0, kind: 2 } };
    }
    const fb = allOutEdges[Math.floor(nextRand(env) * allOutEdges.length)];
    return { tried: true, ok: true, targetId: fb ? fb.dst_id : -1 };
  },
};

function pickTournamentParent(pool: NodeRow[], excludeId: number, env: EnvState): NodeRow {
  let best = pool[Math.floor(nextRand(env) * pool.length)];
  for (let i = 0; i < 3; i++) {
    const cand = pool[Math.floor(nextRand(env) * pool.length)]; if (cand.id === excludeId) continue;
    if (best.id === excludeId || selectionScore(cand) > selectionScore(best)) best = cand;
  }
  return best;
}

export function runTickBatch(nodes: NodeRow[], edges: EdgeRow[], initialPulses: PulseRow[], env: EnvState, microTicks = 8, popOpts?: PopulationOpts): BatchResult {
  const pop: PopulationOpts = popOpts ?? { minNodes: 64, maxNodes: 256, canGrow: false, mustShrink: false };
  const protectedSet = new Set<number>(pop.protectedIds ?? []);
  const pools = Array.isArray(env.biome_pools) && env.biome_pools.length === 4 ? env.biome_pools.map((v) => clamp(Math.round(Number(v) || 0), 0, 200)) : [0, 0, 0, 0];
  env.biome_pools = pools;
  const rescuesLeft = [2, 2, 2, 2];

  const nodesById = new Map<number, NodeRow>(nodes.map((n) => [n.id, n]));
  const usedIds = new Set<number>(nodes.map((n) => n.id));
  const allIds = nodes.map((n) => n.id);
  const outBySrc = new Map<number, EdgeRow[]>();
  const dirtyNodeIds = new Set<number>(); const bornNodeIds = new Set<number>();
  const bornNodes: NodeRow[] = []; const culledIds: number[] = [];
  const dirtyEdgeKeys = new Set<string>(); const newEdges: EdgeRow[] = [];
  const edgeKey = (e: EdgeRow) => e.src_id + ':' + e.dst_id;
  const geneById = new Map<number, DecodedGenome>(); const brainById = new Map<number, Int8Array>();

  for (const n of nodes) { if (ensureNodeState(n)) dirtyNodeIds.add(n.id); geneById.set(n.id, decodeGenome(n.genome)); brainById.set(n.id, decodeBrain(n.brain, n.id)); }
  for (const e of edges) { let arr = outBySrc.get(e.src_id); if (!arr) { arr = []; outBySrc.set(e.src_id, arr); } arr.push(e); }

  const metrics: MetricsDelta = {
    ticks_run: microTicks, pkt_total: 0, pkt_ok: 0, pkt_err: 0, bypass_try: 0, bypass_ok: 0,
    drer_emitted: 0, env_injects: 0, diversity_sum: 0, rebirths: 0, crossovers: 0, speciations: 0,
    born: 0, culled: 0, pop_end: nodes.length, max_gen: 1, unique_lineages: 0, top_lineage_id: 0, top_lineage_cnt: 0, avg_fitness: 0,
    pred_tries: 0, pred_hits: 0, pred_acc: 0, lies_ok: 0, lies_caught: 0,
    civic_deposits: 0, civic_audits: 0, civic_rescues: 0, civic_births: 0, biome_pools: pools.slice(),
    roles: { deceiver: 0, altruist: 0, predictor: 0, balanced: 0 }, top_lineages: [], ch_ok: {}, ch_err: {},
  };

  let activePulses = initialPulses.slice(0, 48);
  let mailbox = new Map<number, MailEntry>();
  for (const n of nodes) { if (n.inbox_pkt !== 0) { mailbox.set(n.id, { pkt: n.inbox_pkt, fromId: -1, lied: false }); n.inbox_pkt = 0; dirtyNodeIds.add(n.id); } }
  const rand = () => nextRand(env);

  for (let t = 0; t < microTicks; t++) {
    env.tick_seq += 1;
    const nextMailbox = new Map<number, MailEntry>(); const emittedPulses: PulseRow[] = [];
    const uniqueOut = new Set<number>(); let outCount = 0;
    const biomeFert = computeBiomeFertility(nodes);

    if (activePulses.length > 0) {
      const nextP: PulseRow[] = [];
      for (const pl of activePulses) {
        const es = outBySrc.get(pl.origin_id) ?? [];
        for (const e of es) {
          const dst = nodesById.get(e.dst_id); if (!dst) continue;
          const g = geneById.get(dst.id); const b = biomeOf(dst.id);
          const eff = Math.round(pl.signed_amp * (g ? 0.35 + (g.drerSens / 15) * 1.15 : 0.8) * b.drerMult * (0.5 + e.weight / 510));
          dst.drer_bias = clamp(dst.drer_bias + Math.trunc(eff / 3), -48, 48);
          dst.monotony = clamp(dst.monotony - Math.abs(Math.trunc(eff / 5)), 0, 255);
        }
        const dec = Math.round(pl.signed_amp * 0.55);
        if (pl.ttl > 1 && Math.abs(dec) >= 6 && nextP.length < 48) { for (const e of es.slice(0, 2)) { nextP.push({ origin_id: e.dst_id, ch: pl.ch, signed_amp: dec, ttl: pl.ttl - 1, created_tick: env.tick_seq }); if (nextP.length >= 48) break; } }
      }
      activePulses = nextP;
    }
    for (const e of edges) { if (e.cooldown > 0) { e.cooldown -= 1; dirtyEdgeKeys.add(edgeKey(e)); } }

    const lineageCounts = new Map<number, number>();
    for (const n of nodes) lineageCounts.set(n.lineage_id, (lineageCounts.get(n.lineage_id) ?? 0) + 1);
    const activePool = nodes.filter((n) => n.state === 1);

    for (const node of nodes) {
      const biome = biomeOf(node.id); const fert = biomeFert[biome.id];
      const gene = geneById.get(node.id) ?? decodeGenome(node.genome);
      const wBrain = brainById.get(node.id) ?? decodeBrain(node.brain, node.id);
      const hState = node.h ?? (node.h = [0, 0, 0, 0]);
      node.age_ticks += 1; node.fitness *= 0.994;

      // Protected audit reserve: rescues NEVER drain pool below 4 energy (security always stays armed!)
      if (node.energy < 16 && pools[biome.id] >= 6 && rescuesLeft[biome.id] > 0 && isVerifiedConstructive(node)) {
        pools[biome.id] -= 2; rescuesLeft[biome.id] -= 1;
        node.energy = clamp(node.energy + 4, 0, 255);
        if (node.state === 0 && node.energy >= 16) { node.state = 1; node.dormant_streak = 0; }
        metrics.civic_rescues += 1; dirtyNodeIds.add(node.id);
      }

      const repLifeBonus = !hasLieHistory(node) && Number(node.civic_rep ?? 0) >= 10 ? 180 : 0;
      if (activePool.length >= 4 && (node.dormant_streak >= 14 + (node.id % 6) || node.age_ticks >= 880 + biome.ageBonus + repLifeBonus + ((node.id * 37) % 260))) {
        const pA = pickTournamentParent(activePool, node.id, env);
        let cg = pA.genome; let cb = pA.brain ?? initBrain(pA.id % 4, pA.id);
        if (rand() < 0.28) {
          const pB = pickTournamentParent(activePool, pA.id, env);
          if (pB.id !== pA.id) { cg = crossoverGenome(pA.genome, pB.genome, rand); cb = crossoverBrain(cb, pB.brain ?? initBrain(pB.id % 4, pB.id), rand); metrics.crossovers += 1; }
        }
        const domShare = (lineageCounts.get(pA.lineage_id) ?? 0) / Math.max(1, nodes.length);
        let childLin = pA.lineage_id; let mutRate = biome.mutRate;
        if (domShare >= 0.35) { childLin = ((env.tick_seq * 131 + node.id * 17) % 899999) + 100000; mutRate = 0.34; metrics.speciations += 1; }
        const inheritedRep = hasLieHistory(pA) ? 0 : Math.min(12, Math.floor(Number(pA.civic_rep ?? 0) * 0.4));
        node.genome = mutateGenome(cg, rand, mutRate); node.brain = mutateBrain(cb, rand, mutRate);
        node.h = [0, 0, 0, 0]; node.pred_val = 128; node.pred_hits = 0; node.pred_tries = 0; node.lies_ok = 0; node.lies_caught = 0; node.civic_rep = inheritedRep;
        node.lineage_id = childLin; node.parent_id = pA.id; node.gen = Math.max(1, pA.gen) + 1;
        node.base_thresh = clamp(pA.base_thresh + Math.round((rand() - 0.5) * 20), 25, 220);
        node.bypass_thresh = clamp(pA.bypass_thresh + Math.round((rand() - 0.5) * 20), 95, 230);
        let mask = pA.ch_mask || 0xFFFF; if (rand() < 0.35) { mask ^= 1 << Math.floor(rand() * 16); if ((mask & 0xFFFF) === 0) mask = 1 << (node.id & 0xF); }
        node.ch_mask = mask & 0xFFFF; node.state = 1; node.energy = 68; node.xp = 0; node.complexity = 1;
        node.monotony = 15; node.silent_ticks = 0; node.dormant_streak = 0; node.age_ticks = 0; node.fitness = 0; node.drer_bias = 0; node.mem4 = 0;
        geneById.set(node.id, decodeGenome(node.genome)); brainById.set(node.id, decodeBrain(node.brain, node.id));
        for (const e of outBySrc.get(node.id) ?? []) { e.trust = Math.max(18, Math.floor(e.trust * 0.65)); e.cooldown = 0; dirtyEdgeKeys.add(edgeKey(e)); }
        lineageCounts.set(childLin, (lineageCounts.get(childLin) ?? 0) + 1); metrics.rebirths += 1; dirtyNodeIds.add(node.id);
        continue;
      }

      if (node.state === 0) {
        node.dormant_streak += 1; node.energy = clamp(node.energy + 2, 0, 255); node.fitness = clamp(node.fitness - 0.4, -50, 500);
        if (node.energy >= 26 + (node.id % 14)) { node.state = 1; node.dormant_streak = 0; }
        dirtyNodeIds.add(node.id); continue;
      }

      node.dormant_streak = 0; node.fitness = clamp(node.fitness + 0.12, -50, 500);
      if (node.drer_bias !== 0) node.drer_bias -= Math.sign(node.drer_bias);
      const mail = mailbox.get(node.id); const inPkt = mail?.pkt ?? 0;
      const startEnergy = node.energy;
      const { isNovel, errStreak, repeatStreak } = SensorModule.updateMonotony(node, inPkt);
      const inp = inPkt !== 0 ? unpack3(inPkt) : null;

      const [acceptD, honestyD, predD, bypassD] = brainForward(
        wBrain, hState,
        inp ? (inp.val - 128) / 128 : 0,
        (node.energy - 128) / 128,
        (node.monotony - 128) / 128,
        inp ? ((inp.flags & FL.OK) !== 0 ? 0.7 : -0.7) : (errStreak >= 2 ? -0.9 : 0)
      );

      // Institutional efficiency discount: trusted constructive nodes pay less upkeep
      const instDiscount = !hasLieHistory(node) && Number(node.civic_rep ?? 0) >= 6 ? 1 : 0;
      const rawUpkeep = biome.upkeep + Math.floor(node.complexity / 4) + (gene.valShift > 20 ? 1 : 0) + (fert <= 0.85 ? 1 : 0);
      let energyDelta = -Math.max(0, rawUpkeep - instDiscount) + (fert >= 1.15 ? 1 : 0);
      let predErr = 0;
      if (inp) {
        predErr = Math.abs(inp.val - Number(node.pred_val ?? 128));
        metrics.pred_tries += 1; node.pred_tries = (node.pred_tries ?? 0) + 1;
        if (predErr <= 24) { metrics.pred_hits += 1; node.pred_hits = (node.pred_hits ?? 0) + 1; energyDelta += 3; node.fitness = clamp(node.fitness + 1.8, -50, 500); }
        else if (predErr <= 50) { node.fitness = clamp(node.fitness + 0.6, -50, 500); }
        else if (predErr >= 95) { node.fitness = clamp(node.fitness - 0.5, -50, 500); }
      }
      node.pred_val = clamp(Math.round((predD + 1) * 127.5), 0, 255);

      // Protected audit shield: pool >= 2 catches fraud with 100% certainty and confiscates stolen energy!
      if (mail && mail.lied && mail.fromId >= 0) {
        const liar = nodesById.get(mail.fromId);
        const poolAudit = pools[biome.id] >= 2;
        const caught = poolAudit || predErr >= 42 || errStreak >= 1 || (honestyD > 0.2 && gene.coop <= 9);
        if (caught) {
          if (poolAudit) { const seized = liar ? Math.min(10, Math.max(4, liar.energy)) : 4; pools[biome.id] = clamp(pools[biome.id] - 2 + Math.min(6, Math.ceil(seized * 0.6)), 0, 200); metrics.civic_audits += 1; }
          metrics.lies_caught += 1; energyDelta += 2; node.fitness = clamp(node.fitness + 1.8, -50, 500);
          if (liar) { liar.energy = clamp(liar.energy - (poolAudit ? 10 : 6), 0, 255); liar.fitness = clamp(liar.fitness - (poolAudit ? 3.5 : 2.2), -50, 500); liar.lies_caught = (liar.lies_caught ?? 0) + 1; liar.civic_rep = 0; dirtyNodeIds.add(liar.id); }
          const back = (outBySrc.get(mail.fromId) ?? []).find((e) => e.dst_id === node.id);
          if (back) { back.trust = clamp(back.trust - (poolAudit ? 18 : 12), 0, 100); back.cooldown = poolAudit ? 10 : 4; dirtyEdgeKeys.add(edgeKey(back)); }
        } else {
          metrics.lies_ok += 1; energyDelta -= 3; node.fitness = clamp(node.fitness - 1.0, -50, 500);
          if (liar) { liar.energy = clamp(liar.energy + 3, 0, 255); liar.fitness = clamp(liar.fitness + 2.0, -50, 500); liar.lies_ok = (liar.lies_ok ?? 0) + 1; dirtyNodeIds.add(liar.id); }
        }
      }

      let accept = false; let outPkt = 0; let outLied = false; let specialistHit = false;
      if (!inp) {
        const ch = (node.id + (node.age_ticks & 3)) & 0xF;
        outPkt = pack3(node.silent_ticks >= 6 ? OP.ASK : OP.PING, 0, ch, gene.hue, clamp(85 + Math.floor(node.monotony / 3) + gene.valShift, 20, 255));
      } else {
        const urgent = (inp.flags & FL.URGENT) !== 0;
        const sameClan = inp.srcTag === gene.hue;
        const chMatch = (node.ch_mask & (1 << inp.ch)) !== 0;
        const maskOk = urgent || ((node.op_mask & (1 << inp.op)) !== 0 && chMatch);
        specialistHit = chMatch && popcount16(node.ch_mask) <= 8;
        const repShield = Math.min(12, Math.floor(Number(node.civic_rep ?? 0) / 3));
        const effThresh = clamp(node.base_thresh + (errStreak >= 2 ? 12 : 0) - Math.floor(node.monotony / 7) - node.drer_bias - repShield - (sameClan ? Math.floor(gene.coop * 1.8) : -Math.floor((15 - gene.coop) * 0.8)) - Math.round(acceptD * 30), 12, 245);
        if (maskOk && (inp.val + (isNovel ? 26 : 0) + (urgent ? 38 : 0)) >= effThresh) {
          accept = true;
          let mappedOp = gene.ops[inp.op % 10] ?? OP.ACK;
          let outFlags = (inp.flags & (FL.OK | FL.NOVEL)) | (isNovel ? FL.NOVEL : 0);
          let outVal = clamp(Math.floor(inp.val * 0.82 + node.complexity * 4 + gene.valShift), 1, 255);
          if (honestyD < -0.42 && gene.coop <= 9 && Number(node.civic_rep ?? 0) < 2) { outLied = true; outFlags |= FL.OK; outVal = clamp(outVal + 40, 1, 255); mappedOp = OP.VOTE; }
          else if ((gene.flagBias & 1) !== 0 && mappedOp === OP.ERR) outFlags |= FL.URGENT;
          if (mappedOp === OP.ACK || mappedOp === OP.VOTE) outFlags |= FL.OK;
          outPkt = mappedOp === OP.NOP ? 0 : pack3(mappedOp, outFlags, inp.ch, gene.hue, outVal);
          energyDelta += biome.acceptGain + (isNovel ? biome.novelGain : 0) + (specialistHit ? 1 : 0);
          node.fitness = clamp(node.fitness + (isNovel ? 1.0 : 0.6) + (specialistHit ? 0.5 : 0) + (sameClan ? 0.2 : 0), -50, 500);
          if ((inp.flags & FL.OK) !== 0) {
            energyDelta += biome.okGain; node.fitness = clamp(node.fitness + (biome.id === 1 ? 0.9 : 0.45), -50, 500);
            if (inp.op === OP.OBS && urgent) { energyDelta += 2; node.fitness = clamp(node.fitness + 1.5, -50, 500); }
          } else if (inp.op === OP.ERR) { energyDelta -= 1; node.fitness = clamp(node.fitness - 0.6, -50, 500); }
        }
      }

      // Surplus-only voluntary deposit into earmarked biome pool (fixes E=25.2 self-starvation trap!)
      if (honestyD > 0.3 && node.energy >= 48 && !hasLieHistory(node) && (pools[biome.id] < 24 || rand() < 0.3)) {
        const gift = node.energy >= 72 ? 2 : 1;
        energyDelta -= gift; pools[biome.id] = clamp(pools[biome.id] + gift, 0, 200);
        node.civic_rep = Math.min(200, Number(node.civic_rep ?? 0) + gift);
        node.fitness = clamp(node.fitness + 0.6 * gift, -50, 500);
        metrics.civic_deposits += 1;
      }

      let outEdges = outBySrc.get(node.id) ?? []; let bypassOk = false;
      const targetCh = outPkt !== 0 ? unpack3(outPkt).ch : node.id & 0xF; let delivered = false;
      if (outPkt !== 0) {
        const opOut = unpack3(outPkt).op; const flOut = unpack3(outPkt).flags;
        const allowed = SensorModule.contractedEdges(outEdges, opOut, targetCh);
        metrics.pkt_total += 1;
        if ((flOut & FL.OK) !== 0) { metrics.pkt_ok += 1; metrics.ch_ok[targetCh] = (metrics.ch_ok[targetCh] ?? 0) + 1; }
        else if (opOut === OP.ERR) { metrics.pkt_err += 1; metrics.ch_err[targetCh] = (metrics.ch_err[targetCh] ?? 0) + 1; }
        if (allowed.length > 0) {
          // Reputation-weighted routing & ostracism of liars!
          const routeScore = (e: EdgeRow) => {
            const dst = nodesById.get(e.dst_id);
            const repMult = dst ? (1 + Math.min(2, Number(dst.civic_rep ?? 0) / 18)) : 1;
            const ostracize = dst && hasLieHistory(dst) ? 0.2 : 1;
            return e.weight * e.trust * repMult * ostracize;
          };
          allowed.sort((a, b) => routeScore(b) - routeScore(a));
          const chosen = allowed[0];
          nextMailbox.set(chosen.dst_id, { pkt: outPkt, fromId: node.id, lied: outLied });
          energyDelta -= chosen.energy_cost;
          const trustGain = Number(node.civic_rep ?? 0) >= 4 ? 2 : 1;
          if ((flOut & FL.OK) !== 0) { chosen.trust = clamp(chosen.trust + trustGain, 0, 100); chosen.weight = clamp(chosen.weight + 2, 0, 255); }
          else if (opOut === OP.ERR) { chosen.trust = clamp(chosen.trust - (biome.errTrustDrop + (errStreak >= 2 ? 3 : 0)), 0, 100); chosen.weight = clamp(chosen.weight - 4, 0, 255); if (chosen.trust < 15) chosen.cooldown = 4; }
          dirtyEdgeKeys.add(edgeKey(chosen)); node.last_pkt = outPkt; uniqueOut.add(outPkt); outCount += 1; delivered = true; node.fitness = clamp(node.fitness + 0.2, -50, 500);
        }
      }

      const blocked = outPkt !== 0 && !delivered;
      if (blocked || bypassD > 0.56 || ((node.monotony >= Math.min(node.bypass_thresh, 140) || repeatStreak >= 3) && rand() < 0.16 + gene.risk / 48 + (biome.id === 3 ? 0.1 : 0))) {
        const br = BypassModule.maybeBypass(node, gene, outEdges, allIds, targetCh, env);
        if (br.tried) {
          metrics.bypass_try += 1;
          if (br.ok) {
            metrics.bypass_ok += 1; bypassOk = true; node.fitness = clamp(node.fitness + 1.8, -50, 500);
            if (br.newEdge) { edges.push(br.newEdge); newEdges.push(br.newEdge); let arr = outBySrc.get(br.newEdge.src_id); if (!arr) { arr = []; outBySrc.set(br.newEdge.src_id, arr); } arr.push(br.newEdge); outEdges = arr; }
            if (br.targetId >= 0) { const bpkt = pack3(OP.BYP, FL.BYPASS | FL.NOVEL | FL.OK, targetCh, gene.hue, clamp(node.energy, 0, 255)); nextMailbox.set(br.targetId, { pkt: bpkt, fromId: node.id, lied: false }); node.last_pkt = bpkt; uniqueOut.add(bpkt); outCount += 1; }
          } else node.fitness = clamp(node.fitness - 0.8, -50, 500);
        }
      }

      node.energy = clamp(node.energy + energyDelta, 0, 255);
      if (accept || bypassOk) node.xp += 3;
      let leveledUp = false;
      if (node.energy <= 0) { node.state = 0; node.drer_bias = 0; }
      else if (node.complexity < 8 && node.xp >= node.complexity * 45) {
        node.xp -= node.complexity * 45; node.complexity += 1; node.bypass_thresh = clamp(node.bypass_thresh - 3, 105, 225);
        node.ch_mask = (node.ch_mask | (1 << ((node.id + node.complexity) & 0xF))) & 0xFFFF;
        leveledUp = true; node.fitness = clamp(node.fitness + 4.0, -50, 500);
      }
      const dE = node.energy - startEnergy;
      if ((Math.abs(dE) >= 10 || leveledUp || bypassOk) && emittedPulses.length < 16) {
        const raw = clamp(Math.round((leveledUp ? 44 : bypassOk ? 32 : clamp(Math.round(dE * 1.9), -58, 58)) * biome.drerMult), -64, 64);
        if (Math.abs(raw) >= 6) { emittedPulses.push({ origin_id: node.id, ch: targetCh, signed_amp: raw, ttl: 2, created_tick: env.tick_seq }); metrics.drer_emitted += 1; }
      }
      dirtyNodeIds.add(node.id);
    }

    const diversity = outCount > 0 ? uniqueOut.size / outCount : 0;
    metrics.diversity_sum += diversity; env.diversity_ema = env.diversity_ema * 0.8 + diversity * 0.2;
    if (diversity < 0.35 && nodes.length >= 2) {
      const target = nodes[Math.floor(rand() * nodes.length)]; const novCh = Math.floor(rand() * 16);
      nextMailbox.set(target.id, { pkt: pack3(OP.NOV, FL.NOVEL | FL.URGENT | FL.OK, novCh, 0xF, 180 + Math.floor(rand() * 70)), fromId: -1, lied: false });
      metrics.env_injects += 1;
    }
    activePulses = activePulses.concat(emittedPulses).slice(-48); mailbox = nextMailbox;
  }

  for (const [id, mail] of mailbox) { const n = nodesById.get(id); if (n) { n.inbox_pkt = mail.pkt; dirtyNodeIds.add(id); } }
  for (const n of nodes) { if (n.h) n.h = n.h.map((v) => Math.round(v * 100) / 100); }

  const spawnChild = (parent: NodeRow, costFromParent: number): boolean => {
    let newId = pop.minNodes; while (usedIds.has(newId) && newId < pop.maxNodes + 64) newId += 1; if (usedIds.has(newId)) return false;
    usedIds.add(newId);
    const partners = nodes.filter((x) => x.state === 1 && x.id !== parent.id && !hasLieHistory(x)).sort((a, b) => selectionScore(b) - selectionScore(a));
    let cg = parent.genome; let cb = parent.brain ?? initBrain(parent.id % 4, parent.id);
    if (rand() < 0.35 && partners.length > 0) {
      const partner = partners[Math.floor(rand() * Math.min(4, partners.length))];
      cg = crossoverGenome(parent.genome, partner.genome, rand); cb = crossoverBrain(cb, partner.brain ?? initBrain(partner.id % 4, partner.id), rand); metrics.crossovers += 1;
    }
    if (costFromParent > 0) { parent.energy = clamp(parent.energy - costFromParent, 20, 255); parent.fitness = clamp(parent.fitness - 2.0, -50, 500); dirtyNodeIds.add(parent.id); }
    const mutR = biomeOf(newId).mutRate;
    const inheritedRep = hasLieHistory(parent) ? 0 : Math.min(12, Math.floor(Number(parent.civic_rep ?? 0) * 0.4));
    const child: NodeRow = {
      id: newId, state: 1, energy: 64, xp: 0, complexity: 1, monotony: 12, op_mask: parent.op_mask || 0xFFFF, ch_mask: parent.ch_mask || 0xFFFF,
      base_thresh: clamp(parent.base_thresh + Math.round((rand() - 0.5) * 16), 25, 220), bypass_thresh: clamp(parent.bypass_thresh + Math.round((rand() - 0.5) * 16), 95, 230),
      drer_bias: 0, last_pkt: 0, last_in_pkt: 0, inbox_pkt: 0, silent_ticks: 0, gen: Math.max(1, parent.gen) + 1, parent_id: parent.id, lineage_id: parent.lineage_id,
      age_ticks: 0, dormant_streak: 0, fitness: 0, genome: mutateGenome(cg, rand, mutR), mem4: 0,
      brain: mutateBrain(cb, rand, mutR), h: [0, 0, 0, 0], pred_val: 128, pred_hits: 0, pred_tries: 0, lies_ok: 0, lies_caught: 0, civic_rep: inheritedRep,
    };
    nodes.push(child); nodesById.set(newId, child); geneById.set(newId, decodeGenome(child.genome)); brainById.set(newId, decodeBrain(child.brain, newId));
    bornNodes.push(child); bornNodeIds.add(newId); metrics.born += 1;
    const e1: EdgeRow = { src_id: newId, dst_id: parent.id, allowed_ops: 0xFFFF, allowed_ch: 0xFFFF, min_trust: 10, trust: 52, weight: 38, energy_cost: 1, cooldown: 0, kind: 1 };
    const e2: EdgeRow = { src_id: parent.id, dst_id: newId, allowed_ops: 0xFFFF, allowed_ch: 0xFFFF, min_trust: 10, trust: 52, weight: 38, energy_cost: 1, cooldown: 0, kind: 1 };
    newEdges.push(e1, e2); edges.push(e1, e2);
    return true;
  };

  if (pop.canGrow && !pop.mustShrink && nodes.length < pop.maxNodes) {
    for (let bid = 0; bid < 4 && metrics.civic_births < 3 && nodes.length < pop.maxNodes; bid++) {
      if (pools[bid] < 16) continue;
      const donors = nodes.filter((n) => n.state === 1 && biomeOf(n.id).id === bid && !hasLieHistory(n)).sort((a, b) => selectionScore(b) - selectionScore(a));
      if (donors.length > 0 && spawnChild(donors[0], 0)) { pools[bid] -= 16; metrics.civic_births += 1; }
    }
  }

  const endActive = nodes.filter((n) => n.state === 1);
  const endAvgE = nodes.reduce((s, n) => s + n.energy, 0) / Math.max(1, nodes.length);
  const endActiveRatio = endActive.length / Math.max(1, nodes.length);
  const divBatch = metrics.diversity_sum / Math.max(1, metrics.ticks_run);

  if (nodes.length > pop.minNodes && (pop.mustShrink || endAvgE < 36 || endActiveRatio < 0.48)) {
    const maxCull = Math.min(pop.mustShrink ? 6 : 2, nodes.length - pop.minNodes);
    const cands = nodes.filter((n) => n.id >= pop.minNodes && !protectedSet.has(n.id)).sort((a, b) => Number(hasLieHistory(b)) - Number(hasLieHistory(a)) || b.dormant_streak - a.dormant_streak || selectionScore(a) - selectionScore(b));
    for (const v of cands.slice(0, maxCull)) {
      if (nodes.length <= pop.minNodes) break;
      culledIds.push(v.id); dirtyNodeIds.delete(v.id); nodesById.delete(v.id); usedIds.delete(v.id);
      const idx = nodes.findIndex((x) => x.id === v.id); if (idx >= 0) nodes.splice(idx, 1); metrics.culled += 1;
    }
  } else if (pop.canGrow && !pop.mustShrink && nodes.length < pop.maxNodes && endActiveRatio >= 0.62 && endAvgE >= 58 && divBatch >= 0.45) {
    const fitParents = endActive.filter((n) => n.energy >= 82 && n.fitness >= 8 && !hasLieHistory(n)).sort((a, b) => selectionScore(b) - selectionScore(a));
    for (let b = 0; b < 2 && b < fitParents.length && nodes.length < pop.maxNodes; b++) spawnChild(fitParents[b], 28);
  }

  if (culledIds.length > 0) {
    const cs = new Set(culledIds);
    for (let i = edges.length - 1; i >= 0; i--) { if (cs.has(edges[i].src_id) || cs.has(edges[i].dst_id)) edges.splice(i, 1); }
  }

  const byLin = new Map<number, { count: number; maxGen: number; fitSum: number; sample: string }>();
  let fitTotal = 0; let maxGen = 1;
  for (const n of nodes) {
    fitTotal += n.fitness; if (n.gen > maxGen) maxGen = n.gen;
    metrics.roles[classifyBrainRole(n.brain ?? '')] += 1;
    const cur = byLin.get(n.lineage_id);
    if (!cur) byLin.set(n.lineage_id, { count: 1, maxGen: n.gen, fitSum: n.fitness, sample: n.genome });
    else { cur.count += 1; if (n.gen > cur.maxGen) cur.maxGen = n.gen; cur.fitSum += n.fitness; if (n.fitness > cur.fitSum / cur.count) cur.sample = n.genome; }
  }
  const topLineages: LineageStat[] = Array.from(byLin.entries())
    .map(([lineage_id, s]) => ({ lineage_id, count: s.count, max_gen: s.maxGen, avg_fit: Number((s.fitSum / s.count).toFixed(1)), sample_genome: s.sample }))
    .sort((a, b) => b.count - a.count || b.avg_fit - a.avg_fit).slice(0, 6);

  metrics.biome_pools = pools.slice(); metrics.pred_acc = metrics.pred_tries > 0 ? Number(((metrics.pred_hits / metrics.pred_tries) * 100).toFixed(1)) : 0;
  metrics.pop_end = nodes.length; metrics.max_gen = maxGen; metrics.unique_lineages = byLin.size;
  metrics.top_lineage_id = topLineages[0]?.lineage_id ?? 0; metrics.top_lineage_cnt = topLineages[0]?.count ?? 0;
  metrics.avg_fitness = Number((fitTotal / Math.max(1, nodes.length)).toFixed(1)); metrics.top_lineages = topLineages;

  return { dirtyNodes: nodes.filter((n) => dirtyNodeIds.has(n.id) && !bornNodeIds.has(n.id)), bornNodes, culledIds, dirtyEdges: edges.filter((e) => dirtyEdgeKeys.has(edgeKey(e))), newEdges, remainingPulses: activePulses.slice(0, 48), metrics };
}
