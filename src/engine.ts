import { FL, OP, clamp, pack3, unpack3 } from './protocol';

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
  ch_ok: Record<number, number>;
  ch_err: Record<number, number>;
}

export interface BatchResult {
  dirtyNodes: NodeRow[];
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

const SensorModule = {
  updateMonotony(node: NodeRow, inPkt: number): boolean {
    if (inPkt === 0) {
      node.silent_ticks = Math.min(255, node.silent_ticks + 1);
      node.monotony = clamp(node.monotony + 6, 0, 255);
      return false;
    }
    const cur = unpack3(inPkt);
    const prev = unpack3(node.last_in_pkt);
    const sameOpCh = cur.op === prev.op && cur.ch === prev.ch;
    const valDiff = Math.abs(cur.val - prev.val);
    const isNovel = !sameOpCh || valDiff >= 24 || (cur.flags & FL.NOVEL) !== 0;

    node.monotony = isNovel
      ? clamp(Math.floor(node.monotony * 0.6 - 10), 0, 255)
      : clamp(node.monotony + (valDiff < 8 ? 14 : 6), 0, 255);
    node.silent_ticks = 0;
    node.last_in_pkt = inPkt;
    return isNovel;
  },

  contractedEdges(edges: EdgeRow[], op: number, ch: number): EdgeRow[] {
    const opBit = 1 << op;
    const chBit = 1 << ch;
    return edges.filter(
      (e) =>
        e.cooldown === 0 &&
        e.trust >= e.min_trust &&
        (e.allowed_ops & opBit) !== 0 &&
        (e.allowed_ch & chBit) !== 0
    );
  },
};

const EgoMaskModule = {
  filterAndEmit(
    node: NodeRow,
    inPkt: number,
    isNovel: boolean
  ): { accept: boolean; outPkt: number } {
    if (inPkt === 0) {
      const ch = node.id & 0xF;
      const op = node.silent_ticks >= 6 ? OP.ASK : OP.PING;
      const val = clamp(80 + Math.floor(node.monotony / 3), 0, 255);
      return { accept: false, outPkt: pack3(op, 0, ch, node.id & 0xF, val) };
    }

    const p = unpack3(inPkt);
    const urgent = (p.flags & FL.URGENT) !== 0;
    const maskOk =
      urgent ||
      ((node.op_mask & (1 << p.op)) !== 0 && (node.ch_mask & (1 << p.ch)) !== 0);

    const monotonyDrop =
      Math.floor(node.monotony / 8) + Math.floor(node.silent_ticks / 4);
    const effThresh = clamp(
      node.base_thresh - monotonyDrop - node.drer_bias,
      10,
      245
    );
    const score = p.val + (isNovel ? 30 : 0) + (urgent ? 40 : 0);

    if (!maskOk || score < effThresh) {
      return { accept: false, outPkt: 0 };
    }

    let outOp: number = p.op;
    let outFlags = (p.flags & (FL.OK | FL.NOVEL)) | (isNovel ? FL.NOVEL : 0);
    if (p.op === OP.OBS) {
      outOp = p.flags & FL.OK ? OP.VOTE : OP.ERR;
    } else if (p.op === OP.ERR) {
      outOp = OP.ASK;
      outFlags &= ~FL.OK;
    } else {
      outOp = OP.ACK;
      outFlags |= FL.OK;
    }

    const outVal = clamp(Math.floor(p.val * 0.85 + node.complexity * 4), 0, 255);
    return {
      accept: true,
      outPkt: pack3(outOp, outFlags, p.ch, node.id & 0xF, outVal),
    };
  },
};

const BypassModule = {
  maybeBypass(
    node: NodeRow,
    allOutEdges: EdgeRow[],
    allNodeIds: number[],
    ch: number,
    env: EnvState
  ): { tried: boolean; ok: boolean; targetId: number; newEdge?: EdgeRow } {
    if (node.energy < 14) return { tried: false, ok: false, targetId: -1 };

    const riskPenalty = allOutEdges.length === 0 ? 0.05 : 0.12;
    const pSuccess = clamp(
      0.18 + 0.055 * node.complexity + 0.002 * node.energy - riskPenalty,
      0.08,
      0.78
    );
    const ok = nextRand(env) < pSuccess;

    if (!ok) {
      node.energy = clamp(node.energy - 10, 0, 255);
      for (const e of allOutEdges) {
        if ((e.allowed_ch & (1 << ch)) === 0 || e.trust < e.min_trust) {
          e.trust = clamp(e.trust - 8, 0, 100);
          e.cooldown = Math.max(e.cooldown, 3);
        }
      }
      return { tried: true, ok: false, targetId: -1 };
    }

    node.energy = clamp(node.energy - 6, 0, 255);
    node.xp += 12;
    node.monotony = clamp(node.monotony - 45, 0, 255);

    const candidate = allNodeIds[Math.floor(nextRand(env) * allNodeIds.length)];
    if (
      candidate !== node.id &&
      !allOutEdges.some((e) => e.dst_id === candidate)
    ) {
      const edge: EdgeRow = {
        src_id: node.id,
        dst_id: candidate,
        allowed_ops: 0xFFFF,
        allowed_ch: 1 << ch,
        min_trust: 15,
        trust: 38,
        weight: 32,
        energy_cost: 2,
        cooldown: 0,
        kind: 2,
      };
      return { tried: true, ok: true, targetId: candidate, newEdge: edge };
    }
    const fallback = allOutEdges[Math.floor(nextRand(env) * allOutEdges.length)];
    return { tried: true, ok: true, targetId: fallback ? fallback.dst_id : -1 };
  },
};

const GrowthModule = {
  step(
    node: NodeRow,
    energyDelta: number,
    significant: boolean
  ): { leveledUp: boolean } {
    node.energy = clamp(node.energy + energyDelta, 0, 255);
    if (significant) node.xp += 3;

    if (node.energy <= 0) {
      node.state = 0;
      node.drer_bias = 0;
      return { leveledUp: false };
    }

    const needXp = node.complexity * 40;
    if (node.complexity < 8 && node.xp >= needXp) {
      node.xp -= needXp;
      node.complexity += 1;
      node.bypass_thresh = clamp(node.bypass_thresh - 4, 110, 220);
      node.ch_mask =
        (node.ch_mask | (1 << ((node.id + node.complexity) & 0xF))) & 0xFFFF;
      return { leveledUp: true };
    }
    return { leveledUp: false };
  },
};

const DRERHook = {
  DECAY: 0.55,
  MIN_AMP: 6,

  maybeEmit(
    node: NodeRow,
    deltaE: number,
    leveledUp: boolean,
    bypassOk: boolean,
    ch: number,
    tick: number
  ): PulseRow | null {
    if (Math.abs(deltaE) < 10 && !leveledUp && !bypassOk) return null;
    const raw = leveledUp
      ? 48
      : bypassOk
      ? 36
      : clamp(Math.round(deltaE * 2.2), -64, 64);
    if (Math.abs(raw) < this.MIN_AMP) return null;
    return {
      origin_id: node.id,
      ch,
      signed_amp: raw,
      ttl: 2,
      created_tick: tick,
    };
  },

  propagate(
    pulses: PulseRow[],
    outEdgesBySrc: Map<number, EdgeRow[]>,
    nodesById: Map<number, NodeRow>,
    tick: number
  ): PulseRow[] {
    const next: PulseRow[] = [];
    for (const pl of pulses) {
      const edges = outEdgesBySrc.get(pl.origin_id) ?? [];
      for (const e of edges) {
        const dst = nodesById.get(e.dst_id);
        if (!dst) continue;
        const eff = Math.round(pl.signed_amp * (0.5 + e.weight / 510));
        dst.drer_bias = clamp(dst.drer_bias + Math.trunc(eff / 3), -48, 48);
        dst.monotony = clamp(dst.monotony - Math.abs(Math.trunc(eff / 4)), 0, 255);
      }
      const decayed = Math.round(pl.signed_amp * this.DECAY);
      if (pl.ttl > 1 && Math.abs(decayed) >= this.MIN_AMP && next.length < 48) {
        for (const e of edges.slice(0, 2)) {
          next.push({
            origin_id: e.dst_id,
            ch: pl.ch,
            signed_amp: decayed,
            ttl: pl.ttl - 1,
            created_tick: tick,
          });
          if (next.length >= 48) break;
        }
      }
    }
    return next;
  },
};

export function runTickBatch(
  nodes: NodeRow[],
  edges: EdgeRow[],
  initialPulses: PulseRow[],
  env: EnvState,
  microTicks = 8
): BatchResult {
  const nodesById = new Map<number, NodeRow>(nodes.map((n) => [n.id, n]));
  const allIds = nodes.map((n) => n.id);
  const outBySrc = new Map<number, EdgeRow[]>();
  for (const e of edges) {
    let arr = outBySrc.get(e.src_id);
    if (!arr) {
      arr = [];
      outBySrc.set(e.src_id, arr);
    }
    arr.push(e);
  }

  const dirtyNodeIds = new Set<number>();
  const dirtyEdgeKeys = new Set<string>();
  const newEdges: EdgeRow[] = [];
  const edgeKey = (e: EdgeRow) => e.src_id + ':' + e.dst_id;

  const metrics: MetricsDelta = {
    ticks_run: microTicks,
    pkt_total: 0,
    pkt_ok: 0,
    pkt_err: 0,
    bypass_try: 0,
    bypass_ok: 0,
    drer_emitted: 0,
    env_injects: 0,
    diversity_sum: 0,
    ch_ok: {},
    ch_err: {},
  };

  let activePulses = initialPulses.slice(0, 48);
  let mailbox = new Map<number, number>();
  for (const n of nodes) {
    if (n.inbox_pkt !== 0) {
      mailbox.set(n.id, n.inbox_pkt);
      n.inbox_pkt = 0;
      dirtyNodeIds.add(n.id);
    }
  }

  for (let t = 0; t < microTicks; t++) {
    env.tick_seq += 1;
    const nextMailbox = new Map<number, number>();
    const emittedPulses: PulseRow[] = [];
    const uniqueOut = new Set<number>();
    let outCount = 0;

    if (activePulses.length > 0) {
      activePulses = DRERHook.propagate(
        activePulses,
        outBySrc,
        nodesById,
        env.tick_seq
      );
    }

    for (const e of edges) {
      if (e.cooldown > 0) {
        e.cooldown -= 1;
        dirtyEdgeKeys.add(edgeKey(e));
      }
    }

    for (const node of nodes) {
      if (node.state === 0) {
        node.energy = clamp(node.energy + 2, 0, 255);
        if (node.energy >= 24) node.state = 1;
        dirtyNodeIds.add(node.id);
        continue;
      }

      if (node.drer_bias !== 0) node.drer_bias -= Math.sign(node.drer_bias);

      const inPkt = mailbox.get(node.id) ?? 0;
      const startEnergy = node.energy;
      const isNovel = SensorModule.updateMonotony(node, inPkt);
      const { accept, outPkt } = EgoMaskModule.filterAndEmit(
        node,
        inPkt,
        isNovel
      );

      let energyDelta = -1;
      if (accept) energyDelta += 4;
      if (inPkt !== 0 && (unpack3(inPkt).flags & FL.OK) !== 0 && accept) {
        energyDelta += 3;
      }

      let outEdges = outBySrc.get(node.id) ?? [];
      let bypassOk = false;
      const targetCh = outPkt !== 0 ? unpack3(outPkt).ch : node.id & 0xF;
      let delivered = false;

      if (outPkt !== 0) {
        const opOut = unpack3(outPkt).op;
        const flOut = unpack3(outPkt).flags;
        const allowed = SensorModule.contractedEdges(outEdges, opOut, targetCh);
        metrics.pkt_total += 1;
        if ((flOut & FL.OK) !== 0) {
          metrics.pkt_ok += 1;
          metrics.ch_ok[targetCh] = (metrics.ch_ok[targetCh] ?? 0) + 1;
        } else if (opOut === OP.ERR) {
          metrics.pkt_err += 1;
          metrics.ch_err[targetCh] = (metrics.ch_err[targetCh] ?? 0) + 1;
        }

        if (allowed.length > 0) {
          allowed.sort((a, b) => b.weight * b.trust - a.weight * a.trust);
          const chosen = allowed[0];
          nextMailbox.set(chosen.dst_id, outPkt);
          energyDelta -= chosen.energy_cost;

          if ((flOut & FL.OK) !== 0) {
            chosen.trust = clamp(chosen.trust + 2, 0, 100);
            chosen.weight = clamp(chosen.weight + 3, 0, 255);
          } else if (opOut === OP.ERR) {
            chosen.trust = clamp(chosen.trust - 6, 0, 100);
            chosen.weight = clamp(chosen.weight - 5, 0, 255);
            if (chosen.trust < 15) chosen.cooldown = 4;
          }
          dirtyEdgeKeys.add(edgeKey(chosen));
          node.last_pkt = outPkt;
          uniqueOut.add(outPkt);
          outCount += 1;
          delivered = true;
        }
      }

      if (node.monotony >= node.bypass_thresh || !delivered) {
        const br = BypassModule.maybeBypass(
          node,
          outEdges,
          allIds,
          targetCh,
          env
        );
        if (br.tried) {
          metrics.bypass_try += 1;
          if (br.ok) {
            metrics.bypass_ok += 1;
            bypassOk = true;
            if (br.newEdge) {
              edges.push(br.newEdge);
              newEdges.push(br.newEdge);
              let arr = outBySrc.get(br.newEdge.src_id);
              if (!arr) {
                arr = [];
                outBySrc.set(br.newEdge.src_id, arr);
              }
              arr.push(br.newEdge);
              outEdges = arr;
            }
            if (br.targetId >= 0) {
              const bpkt = pack3(
                OP.BYP,
                FL.BYPASS | FL.NOVEL | FL.OK,
                targetCh,
                node.id & 0xF,
                clamp(node.energy, 0, 255)
              );
              nextMailbox.set(br.targetId, bpkt);
              node.last_pkt = bpkt;
              uniqueOut.add(bpkt);
              outCount += 1;
            }
          }
        }
      }

      const { leveledUp } = GrowthModule.step(
        node,
        energyDelta,
        accept || bypassOk
      );
      const pulse = DRERHook.maybeEmit(
        node,
        node.energy - startEnergy,
        leveledUp,
        bypassOk,
        targetCh,
        env.tick_seq
      );
      if (pulse && emittedPulses.length < 16) {
        emittedPulses.push(pulse);
        metrics.drer_emitted += 1;
      }

      dirtyNodeIds.add(node.id);
    }

    const diversity = outCount > 0 ? uniqueOut.size / outCount : 0;
    metrics.diversity_sum += diversity;
    env.diversity_ema = env.diversity_ema * 0.8 + diversity * 0.2;

    if (diversity < 0.35 && nodes.length >= 2) {
      const target = nodes[Math.floor(nextRand(env) * nodes.length)];
      const novCh = Math.floor(nextRand(env) * 16);
      const novPkt = pack3(
        OP.NOV,
        FL.NOVEL | FL.URGENT | FL.OK,
        novCh,
        0xF,
        180 + Math.floor(nextRand(env) * 70)
      );
      nextMailbox.set(target.id, novPkt);
      metrics.env_injects += 1;

      const src = nodes[Math.floor(nextRand(env) * nodes.length)];
      const dst = nodes[Math.floor(nextRand(env) * nodes.length)];
      if (
        src.id !== dst.id &&
        !(outBySrc.get(src.id) ?? []).some((e) => e.dst_id === dst.id)
      ) {
        const weak: EdgeRow = {
          src_id: src.id,
          dst_id: dst.id,
          allowed_ops: 0xFFFF,
          allowed_ch: 1 << novCh,
          min_trust: 10,
          trust: 30,
          weight: 22,
          energy_cost: 1,
          cooldown: 0,
          kind: 1,
        };
        edges.push(weak);
        newEdges.push(weak);
        let arr = outBySrc.get(src.id);
        if (!arr) {
          arr = [];
          outBySrc.set(src.id, arr);
        }
        arr.push(weak);
      }
    }

    activePulses = activePulses.concat(emittedPulses).slice(-48);
    mailbox = nextMailbox;
  }

  for (const [id, pkt] of mailbox) {
    const n = nodesById.get(id);
    if (n) {
      n.inbox_pkt = pkt;
      dirtyNodeIds.add(id);
    }
  }

  return {
    dirtyNodes: nodes.filter((n) => dirtyNodeIds.has(n.id)),
    dirtyEdges: edges.filter((e) => dirtyEdgeKeys.has(edgeKey(e))),
    newEdges,
    remainingPulses: activePulses.slice(0, 48),
    metrics,
  };
}
