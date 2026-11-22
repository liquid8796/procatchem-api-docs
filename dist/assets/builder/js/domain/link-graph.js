/**
 * PROCatchem LinkGraph v2: directed observed warp cells and destination spawns.
 * v1 cells are importable but unverified and NEVER used for routing.
 * Same-map cave warps require collision/position-aware navigation, so map-name
 * only scripts deliberately refuse to choose an arbitrary exit.
 */
import { t } from '../core/i18n.js';
export const LINK_GRAPH_HEADER = 'PROCATCHEM-LINKGRAPH';
const LEGACY = 'legacy-unknown';
const SPACED_V1 = /^(.+?)\s{2,}(-?\d+)\s+(-?\d+)\s{2,}(.+)$/;
const normalise = (name) => String(name ?? '').trim().toLowerCase();
const cellKey = (x, y) => x + '\t' + y;
const sortCell = (a, b) => a.x - b.x || a.y - b.y;
const validTimestamp = (value) => !value || (!Number.isNaN(Date.parse(value)) && /(?:Z|[+-]\d\d:\d\d)$/i.test(value));
/** @typedef {{x:number,y:number}} Cell */
/** @typedef {{from:string,x:number,y:number,to:string,toX:number,toY:number,confirmed:boolean,lastObservedUtc:string}} WarpEdge */
/** @typedef {WarpEdge} Hop */

export class LinkGraph {
  constructor() {
    /** @type {Map<string, Map<string, WarpEdge>>} */
    this._records = new Map();
    /** @type {Map<string, Map<string, WarpEdge[]>>} */
    this._edges = new Map();
    this._displayNames = new Map();
    this._edgeCount = 0;
    this._cellCount = 0;
    /** v3: NPC transports, keyed by source map then npc|answers. @type {Map<string, Map<string, NpcEdge>>} */
    this._npc = new Map();
    /** v3: walk areas per map. @type {Map<string, WalkArea[]>} */
    this._areas = new Map();
  }
  get isEmpty() { return this._cellCount === 0 && this._npc.size === 0; }
  get edgeCount() { return this._edgeCount; }
  get cellCount() { return this._cellCount; }

  static parse(text) {
    const graph = new LinkGraph();
    let skipped = 0;
    for (const raw of String(text ?? '').split(/\r?\n/)) {
      if (!raw.trim() || raw.trim().toUpperCase().startsWith(LINK_GRAPH_HEADER)) continue;
      let parts = raw.split('\t').map((v) => v.trim());
      if (parts.length === 1) {
        const relaxed = raw.match(SPACED_V1);
        if (relaxed) parts = [relaxed[1].trim(), relaxed[2], relaxed[3], relaxed[4].trim()];
      }
      if (parts[0] === 'npc' && parts.length >= 11) {
        if (!graph._parseNpc(parts)) skipped += 1;
        continue;
      }
      if (parts[0] === 'area' && parts.length >= 7) {
        if (!graph._parseArea(parts)) skipped += 1;
        continue;
      }
      if (parts.length === 8) {
        const [from,sx,sy,to,dx,dy,status,stamp] = parts;
        if ([sx,sy,dx,dy].some((v) => !/^-?\d+$/.test(v)) ||
            !['confirmed',LEGACY].includes(status) ||
            !graph.addLink(from,Number(sx),Number(sy),to,Number(dx),Number(dy),
              status === 'confirmed',stamp)) skipped += 1;
      } else if (parts.length === 4) {
        const [from,sx,sy,to] = parts;
        if (!/^-?\d+$/.test(sx) || !/^-?\d+$/.test(sy) ||
            !graph.addLink(from,Number(sx),Number(sy),to)) skipped += 1;
      } else skipped += 1;
    }
    return { graph, stats: { ...graph.stats(), skipped } };
  }

  /** Record a directed source cell. Unknown destination means NOT confirmed. */
  addLink(from,x,y,to,toX=-1,toY=-1,confirmed=false,lastObservedUtc='') {
    const fk = normalise(from), tk = normalise(to);
    if (!fk || !tk || ![x,y,toX,toY].every(Number.isInteger) ||
        typeof confirmed !== 'boolean' || !validTimestamp(lastObservedUtc) ||
        (confirmed && (toX < 0 || toY < 0))) return false;
    const edge = {
      from:String(from).trim(),x,y,to:String(to).trim(),toX,toY,confirmed,
      lastObservedUtc:String(lastObservedUtc ?? ''),
    };
    const entries = this._records.get(fk) ?? new Map();
    const old = entries.get(cellKey(x,y));
    if (old?.confirmed && !confirmed) return true; // no v1 downgrade
    if (old && old.confirmed === confirmed && normalise(old.to) === tk &&
        old.toX === toX && old.toY === toY &&
        (!lastObservedUtc || old.lastObservedUtc === lastObservedUtc)) return true;
    entries.set(cellKey(x,y),edge);
    this._records.set(fk,entries);
    this._rebuild();
    return true;
  }

  _rebuild() {
    this._edges.clear(); this._displayNames.clear();
    const pairs = new Set();
    let count = 0;
    for (const [fk,entries] of this._records) {
      for (const edge of entries.values()) {
        count += 1;
        const tk = normalise(edge.to);
        this._displayNames.set(fk,edge.from);
        this._displayNames.set(tk,edge.to);
        pairs.add(fk + '\t' + tk);
        if (!edge.confirmed || fk === tk) continue;
        const targets = this._edges.get(fk) ?? new Map();
        const list = targets.get(tk) ?? [];
        list.push(edge);
        targets.set(tk,list);
        this._edges.set(fk,targets);
      }
    }
    for (const entries of this._npc?.values() ?? []) {
      for (const e of entries.values()) {
        this._displayNames.set(normalise(e.from), e.from);
        if (!this._displayNames.has(normalise(e.to))) this._displayNames.set(normalise(e.to), e.to);
      }
    }
    for (const targets of this._edges.values()) for (const list of targets.values()) list.sort(sortCell);
    this._cellCount = count; this._edgeCount = pairs.size;
  }

  allEdges() {
    return [...this._records.values()].flatMap((m) => [...m.values()].map((v) => ({...v})));
  }
  stats() {
    const records = this.allEdges();
    const confirmed = records.filter((v) => v.confirmed).length;
    return {
      maps:this.mapNames().length,edges:this.edgeCount,cells:this.cellCount,
      confirmed,unverified:records.length-confirmed,
      sameMap:records.filter((v) => normalise(v.from) === normalise(v.to)).length,
      npc:this.allNpcEdges().length,
      splitMaps:[...this._areas.values()].filter((list) => list.length > 1).length,
      areas:[...this._areas.values()].reduce((n, list) => n + list.length, 0),
      skipped:0,
    };
  }
  hasSameMapWarp(name) {
    const key = normalise(name);
    return [...(this._records.get(key)?.values() ?? [])].some(
      (v) => normalise(v.to) === key);
  }
  mapNames() { return [...this._displayNames.values()].sort((a,b) => a.localeCompare(b)); }
  resolveName(name) { return this._displayNames.get(normalise(name)) ?? null; }
  hasMap(name) { return this._displayNames.has(normalise(name)); }
  neighbours(from) {
    return [...(this._edges.get(normalise(from))?.keys() ?? [])]
      .map((key) => this.resolveName(key)).sort((a,b) => a.localeCompare(b));
  }

  // Never choose the first of several exits to the same named map, and never
  // mistake a self-warp for reaching a new map. Both require position semantics.
  hopCell(from,to) {
    if (normalise(from) === normalise(to) || this.hasSameMapWarp(from)) return null;
    const variants = this._edges.get(normalise(from))?.get(normalise(to));
    return variants?.length === 1 ? {x:variants[0].x,y:variants[0].y} : null;
  }
  hopEdge(from,to) {
    return this.hopCell(from,to)
      ? { ...this._edges.get(normalise(from)).get(normalise(to))[0] } : null;
  }
  _safeNeighbours(from) {
    if (this.hasSameMapWarp(from)) return [];
    return [...(this._edges.get(normalise(from))?.keys() ?? [])]
      .filter((to) => this.hopCell(from,to));
  }
  findRoute(from,to) {
    const start=normalise(from),goal=normalise(to);
    if (!start || !goal || !this.hasMap(start) || !this.hasMap(goal) ||
        this.hasSameMapWarp(start) || this.hasSameMapWarp(goal)) return null;
    if (start === goal) return [this.resolveName(start)];
    const cameFrom=new Map([[start,null]]);
    const queue=[start];
    for (let i=0;i<queue.length;i+=1) {
      for (const next of this._safeNeighbours(queue[i])) {
        if (cameFrom.has(next)) continue;
        cameFrom.set(next,queue[i]);
        if (next === goal) return this._reconstruct(cameFrom,goal);
        queue.push(next);
      }
    }
    return null;
  }
  hopsFor(path) {
    const hops=[];
    for(let i=0;i<path.length-1;i+=1) {
      const edge=this.hopEdge(path[i],path[i+1]);
      if(!edge) throw new Error(t('No warp cell recorded for "{from}" -> "{to}"',{
        from:path[i],to:path[i+1],
      }));
      hops.push(edge);
    }
    return hops;
  }
  hopsToward(destination) {
    const goal=normalise(destination);
    if (!this.hasMap(goal) || this.hasSameMapWarp(goal)) return [];
    const seen=new Set([goal]);
    let frontier=[goal];
    const hops=[];
    while(frontier.length) {
      const next=[];
      for(const target of frontier) {
        for(const from of this._edges.keys()) {
          if(seen.has(from) || !this._safeNeighbours(from).includes(target)) continue;
          const edge=this.hopEdge(from,target);
          if(!edge) continue;
          seen.add(from); next.push(from); hops.push(edge);
        }
      }
      frontier=next.sort();
    }
    return hops;
  }
  toText() {
    const rows=this.allEdges().sort((a,b) =>
      normalise(a.from).localeCompare(normalise(b.from)) || sortCell(a,b))
      .map((e)=>[e.from,e.x,e.y,e.to,e.toX,e.toY,
        e.confirmed?'confirmed':LEGACY,
        e.lastObservedUtc||'0001-01-01T00:00:00.0000000Z'].join('\t'));
    if (!this.hasV3Data()) return rows.length?LINK_GRAPH_HEADER+'\tv2\n'+rows.join('\n')+'\n':'';
    for (const e of this.allNpcEdges().sort((a,b) => normalise(a.from).localeCompare(normalise(b.from))
      || sortCell(a,b) || a.answersKey.localeCompare(b.answersKey))) {
      rows.push(['npc',e.from,e.x,e.y,e.npcId,e.answersKey,e.to,e.toX,e.toY,
        e.confirmed?'confirmed':'unverified',e.lastObservedUtc||'0001-01-01T00:00:00.0000000Z',
        e.standX,e.standY,e.answerTexts.length?e.answerTexts.join('|'):'-'].join('\t'));
    }
    for (const list of this._areas.values()) {
      for (const a of list) {
        rows.push(['area',a.map,a.width,a.height,a.seeds.map((s)=>s.x+','+s.y).join(' '),a.stamp,a.rle].join('\t'));
      }
    }
    return LINK_GRAPH_HEADER+'\tv3\n'+rows.join('\n')+'\n';
  }
  // ------------------------------------------------------------------ v3

  /** True when the graph carries NPC transports or walk areas (link_graph_v3.txt). */
  hasV3Data() { return this._npc.size > 0 || this._areas.size > 0; }

  _parseNpc(p) {
    const ints = [p[2],p[3],p[4],p[7],p[8]];
    if (ints.some((v) => !/^-?\d+$/.test(v))) return false;
    const answers = p[5] === '-' || !p[5] ? [] : p[5].split(',').map((v) => Number(v.trim()));
    if (answers.some((v) => !Number.isInteger(v))) return false;
    return this.addNpc({
      from:p[1], x:Number(p[2]), y:Number(p[3]), npcId:Number(p[4]), answers,
      to:p[6], toX:Number(p[7]), toY:Number(p[8]), confirmed:p[9] === 'confirmed',
      lastObservedUtc:p[10] ?? '',
      standX:/^-?\d+$/.test(p[11] ?? '') ? Number(p[11]) : Number(p[2]),
      standY:/^-?\d+$/.test(p[12] ?? '') ? Number(p[12]) : Number(p[3]),
      answerTexts:p[13] && p[13] !== '-' ? p[13].split('|') : [],
    });
  }

  /** Record an NPC transport (talk to the NPC on x,y, answer, arrive on to/toX/toY). */
  addNpc(e) {
    const fk = normalise(e.from), tk = normalise(e.to);
    if (!fk || !tk || ![e.x,e.y,e.toX,e.toY].every(Number.isInteger)) return false;
    const edge = {
      kind:'npc', from:String(e.from).trim(), x:e.x, y:e.y, npcId:Number(e.npcId) || 0,
      standX:Number.isInteger(e.standX) ? e.standX : e.x, standY:Number.isInteger(e.standY) ? e.standY : e.y,
      answers:[...(e.answers ?? [])], answerTexts:[...(e.answerTexts ?? [])],
      to:String(e.to).trim(), toX:e.toX, toY:e.toY, confirmed:e.confirmed !== false,
      lastObservedUtc:String(e.lastObservedUtc ?? ''),
    };
    edge.answersKey = edge.answers.length ? edge.answers.join(',') : '-';
    const key = (edge.npcId > 0 ? edge.npcId : '@' + edge.x + ',' + edge.y) + '|' + edge.answersKey;
    const entries = this._npc.get(fk) ?? new Map();
    entries.set(key, edge);
    this._npc.set(fk, entries);
    this._rebuild();
    return true;
  }

  _parseArea(p) {
    const w = Number(p[2]), h = Number(p[3]);
    if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) return false;
    const seeds = String(p[4] ?? '').split(/\s+/).filter(Boolean).map((s) => s.split(',').map(Number))
      .filter((xy) => xy.length === 2 && xy.every(Number.isInteger)).map(([x,y]) => ({x,y}));
    const cells = decodeRle(p[6], w * h);
    if (!cells || !seeds.length) return false;
    const key = normalise(p[1]);
    const list = this._areas.get(key) ?? [];
    list.push({ map:String(p[1]).trim(), width:w, height:h, seeds, stamp:p[5] ?? '', rle:p[6], cells });
    this._areas.set(key, list);
    this._rebuild();
    return true;
  }

  allNpcEdges() {
    return [...this._npc.values()].flatMap((m) => [...m.values()].map((v) => ({...v, answers:[...v.answers]})));
  }
  npcEdgesFrom(map) {
    return [...(this._npc.get(normalise(map))?.values() ?? [])].filter((e) => e.confirmed);
  }
  areasOf(map) { return this._areas.get(normalise(map)) ?? []; }

  /** The walk area a seed (arrival cell) belongs to, or null when unknown. */
  areaFor(map, x, y) {
    return this.areasOf(map).find((a) => a.seeds.some((s) => s.x === x && s.y === y)) ?? null;
  }

  /** Every way out of a map: warp cells and NPC transports (confirmed only). */
  departures(map) {
    const links = [...(this._records.get(normalise(map))?.values() ?? [])].filter((e) => e.confirmed)
      .map((e) => ({ kind:'cell', from:e.from, x:e.x, y:e.y, to:e.to, toX:e.toX, toY:e.toY }));
    const npcs = this.npcEdgesFrom(map).map((e) => ({
      kind:'npc', from:e.from, x:e.x, y:e.y, to:e.to, toX:e.toX, toY:e.toY, npcId:e.npcId,
      answers:[...e.answers], answerTexts:[...e.answerTexts], standX:e.standX, standY:e.standY,
    }));
    return [...links, ...npcs];
  }

  /**
   * Can the player standing in `area` take `dep`? A warp cell must be in the area; an NPC needs a
   * neighbouring cell (or the cell it was talked from) in the area. Unknown area -> true (as v2).
   */
  static reaches(area, dep) {
    if (!area) return true;
    if (dep.kind === 'cell') return areaHas(area, dep.x, dep.y);
    return [[dep.x,dep.y-1],[dep.x,dep.y+1],[dep.x-1,dep.y],[dep.x+1,dep.y],[dep.standX,dep.standY]]
      .some(([x,y]) => areaHas(area, x, y));
  }

  /** Does a zone rectangle touch the area of this arrival cell? Unknown area -> true. */
  zoneReachable(map, seed, zone) {
    const area = seed ? this.areaFor(map, seed.x, seed.y) : null;
    if (!area) return true;
    for (let y = zone.y1; y <= zone.y2; y += 1)
      for (let x = zone.x1; x <= zone.x2; x += 1) if (areaHas(area, x, y)) return true;
    return false;
  }

  /**
   * Position-aware planning over (map, arrival cell) states, warps and NPC transports.
   *
   * @param {string} from  map the trip starts on (any position on it)
   * @param {string} to    destination map
   * @param {{zones?: Array<{x1:number,y1:number,x2:number,y2:number}>, everywhere?: boolean}} [options]
   *   zones: the destination state must reach one of them; everywhere: also list the way from
   *   states the trip itself never passes (recovery tables).
   * @returns {{ok:boolean, hops:object[], detour:object[], unknownAreas:string[], zoneUnreachable:boolean}}
   *   hops: candidates, each {from,...,dist}, ordered per map by remaining hops; detour: ways out of a
   *   wrong section of the destination map.
   */
  planTrip(from, to, options = {}) {
    const zones = options.zones ?? [];
    const goalKey = normalise(to);
    const states = new Map();
    const addState = (map, x, y, start = false) => {
      const key = start ? normalise(map) + '\t*' : normalise(map) + '\t' + x + '\t' + y;
      if (!states.has(key)) states.set(key, { key, map:this.resolveName(map) ?? map, x, y, start, out:[] });
      return states.get(key);
    };
    const start = addState(from, null, null, true);
    for (const e of this.allEdges()) if (e.confirmed) addState(e.to, e.toX, e.toY);
    for (const e of this.allNpcEdges()) if (e.confirmed) addState(e.to, e.toX, e.toY);
    const unknown = new Set();
    for (const s of states.values()) {
      const area = s.start ? null : this.areaFor(s.map, s.x, s.y);
      if (!s.start && !area && this.hasMap(s.map)) unknown.add(s.map);
      for (const dep of this.departures(s.map)) {
        if (!LinkGraph.reaches(area, dep)) continue;
        const target = states.get(normalise(dep.to) + '\t' + dep.toX + '\t' + dep.toY);
        if (target && target !== s) s.out.push({ dep, target });
      }
    }
    const isGoal = (s) => !s.start && normalise(s.map) === goalKey
      && (!zones.length || zones.some((z) => this.zoneReachable(s.map, s, z)));
    // Remaining hops to the goal (reverse BFS).
    const dist = new Map();
    const incoming = new Map();
    for (const s of states.values()) for (const o of s.out) {
      const list = incoming.get(o.target.key) ?? [];
      list.push(s);
      incoming.set(o.target.key, list);
    }
    const queue = [];
    for (const s of states.values()) if (isGoal(s)) { dist.set(s.key, 0); queue.push(s); }
    const zoneUnreachable = zones.length > 0 && !queue.length
      && [...states.values()].some((s) => !s.start && normalise(s.map) === goalKey);
    for (let i = 0; i < queue.length; i += 1) {
      for (const prev of incoming.get(queue[i].key) ?? []) {
        if (dist.has(prev.key)) continue;
        dist.set(prev.key, dist.get(queue[i].key) + 1);
        queue.push(prev);
      }
    }
    const startOnGoal = normalise(from) === goalKey;
    if (!dist.has(start.key) && !startOnGoal) {
      return { ok:false, hops:[], detour:[], unknownAreas:[...unknown], zoneUnreachable };
    }
    // States the trip can pass (forward from the start), or all of them for recovery.
    const used = new Set([start.key]);
    const fq = [start];
    for (let i = 0; i < fq.length; i += 1) for (const o of fq[i].out) {
      if (used.has(o.target.key) || !dist.has(o.target.key)) continue;
      used.add(o.target.key); fq.push(o.target);
    }
    const pick = [...states.values()].filter((s) => dist.get(s.key) > 0 && (options.everywhere || used.has(s.key)));
    const hops = [];
    const detour = [];
    const seen = new Set();
    for (const s of pick) {
      const d = dist.get(s.key);
      // Unknown walk area: the section is not known, so every exit that still leads to the target
      // is listed (nearest first) and walk() takes the first one the bot can reach.
      const unknownArea = !s.start && !this.areaFor(s.map, s.x, s.y);
      for (const o of s.out) {
        const left = dist.get(o.target.key);
        if (left === undefined || (!unknownArea && !s.start && left !== d - 1) || (s.start && left !== d - 1)) continue;
        const hop = { ...o.dep, dist:left + 1 };
        const id = normalise(hop.from) + '|' + hop.kind + '|' + hop.x + '|' + hop.y + '|' + (hop.answers ?? []).join(',');
        if (seen.has(id)) continue;
        seen.add(id);
        (normalise(s.map) === goalKey ? detour : hops).push(hop);
      }
    }
    // A detour must never be reachable from the right section of the destination map.
    const goalAreas = [...states.values()].filter(isGoal).map((s) => this.areaFor(s.map, s.x, s.y));
    const safeDetour = detour.filter((hop) => !goalAreas.some((a) => !a || LinkGraph.reaches(a, hop)));
    const order = (a, b) => normalise(a.from).localeCompare(normalise(b.from)) || a.dist - b.dist
      || (a.kind === b.kind ? 0 : a.kind === 'cell' ? -1 : 1) || sortCell(a, b);
    return {
      ok:true, hops:hops.sort(order), detour:safeDetour.sort(order),
      unsafeDetour:detour.length !== safeDetour.length, unknownAreas:[...unknown], zoneUnreachable:false,
    };
  }

  _reconstruct(cameFrom,goal) {
    const reverse=[];
    for(let x=goal;x!=null;x=cameFrom.get(x)) reverse.push(this.resolveName(x)??x);
    return reverse.reverse();
  }
}

/** Decode run lengths (alternating unreachable / reachable, row by row) into a bit array. */
export function decodeRle(rle, count) {
  if (!rle || !Number.isInteger(count) || count <= 0) return null;
  const cells = new Uint8Array(count);
  let index = 0, value = 0;
  for (const part of String(rle).split(',')) {
    if (!/^\d+$/.test(part)) return null;
    const run = Number(part);
    if (index + run > count) return null;
    if (value) cells.fill(1, index, index + run);
    index += run; value = 1 - value;
  }
  return index === count ? cells : null;
}

function areaHas(area, x, y) {
  return x >= 0 && y >= 0 && x < area.width && y < area.height && area.cells[y * area.width + x] === 1;
}

