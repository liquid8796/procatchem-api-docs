/**
 * LinkGraph v3: NPC transports (stones, burrows, Diglett holes) and walk areas of maps split into
 * sections. The fixture is a link_graph_v3.txt written by PROCatchem 1.0.450 for three real cases:
 * Trainers Valley <-> Pitch Black Cave (burrow + stones), the Indigo / Route 22 / Mt. Silver Exterior
 * Diglett holes, and Mt. Silver 1F whose (59,29) section is only reached through Lower Mountainside.
 * Run with: node --test tests/
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { normaliseConfig } from '../assets/builder/js/domain/config.js';
import { LinkGraph } from '../assets/builder/js/domain/link-graph.js';
import { generateScript } from '../assets/builder/js/generators/index.js';

const TEXT = readFileSync('tests/fixtures/link_graph_v3_sample.txt', 'utf8');
const { graph: GRAPH, stats: STATS } = LinkGraph.parse(TEXT);

const table = (lua, name) => lua.match(new RegExp(`local ${name} = \\{[\\s\\S]*?\\n\\}`))?.[0] ?? '';
const route = (extra) => generateScript(normaliseConfig({ route: { kind: 'route', ...extra } }), GRAPH);

test('v3 parse: links, NPC transports and walk areas', () => {
  assert.equal(STATS.skipped, 0);
  assert.equal(STATS.npc, 12);
  assert.equal(STATS.splitMaps, 2, 'Trainers Valley and Mt. Silver 1F');
  assert.ok(GRAPH.hasV3Data());
  const tunnel = GRAPH.npcEdgesFrom('Trainers Valley').find((e) => e.npcId === 3368);
  assert.deepEqual([tunnel.x, tunnel.y, tunnel.to, tunnel.toX, tunnel.toY, tunnel.answers],
    [63, 41, 'Trainers Valley', 76, 48, [1]]);
  const pcSide = GRAPH.areaFor('Trainers Valley', 34, 10);
  const stoneSide = GRAPH.areaFor('Trainers Valley', 86, 5);
  assert.ok(pcSide && stoneSide && pcSide !== stoneSide, 'two sections');
  assert.ok(LinkGraph.reaches(pcSide, { kind: 'npc', x: 63, y: 41, standX: 62, standY: 41 }));
  assert.ok(!LinkGraph.reaches(pcSide, { kind: 'npc', x: 86, y: 4, standX: 86, standY: 5 }));
});

test('v3 toText round-trips npc and area rows', () => {
  const again = LinkGraph.parse(GRAPH.toText());
  assert.equal(again.stats.npc, 12);
  assert.equal(again.stats.areas, STATS.areas);
  assert.match(GRAPH.toText(), /^PROCATCHEM-LINKGRAPH\tv3\n/);
});

test('Trainers Valley: burrow first, then the stone; back through the other burrow', () => {
  const { plan, lua } = route({ farmMap: 'Pitch Black Cave', pokecenterMap: 'Pokecenter Trainers Valley' });
  assert.deepEqual(plan.problems, []);
  const out = table(lua, 'TO_FARM');
  assert.match(out, /\["Pokecenter Trainers Valley"\] = \{\n {8}\{ 10, 20 \},/);
  assert.match(out, /\{ 85, 4, npc = \{ 1 \} \},[^\n]*\n {8}\{ 86, 4, npc = \{ 1 \} \},[^\n]*\n {8}\{ 63, 41, npc = \{ 1 \} \}, -- talk to NPC 3368 -> Trainers Valley \(76, 48\)/,
    'the stones (one hop left) before the burrow (two hops left)');
  const home = table(lua, 'TO_HEAL');
  assert.match(home, /\{ 34, 10 \},[^\n]*\n {8}\{ 75, 48, npc = \{ 1 \} \},/, 'door first, burrow 3369 when the door is out of reach');
  assert.match(home, /\["Pitch Black Cave"\] = \{\n {8}\{ 16, 33, npc = \{ 1 \} \},/);
  assert.match(lua, /if isNpcOnCell\(hop\[1\], hop\[2\]\) and talkToNpcOnCell\(hop\[1\], hop\[2\], hop\.npc\) then return true end/);
});

test('Diglett holes: the second option is answered', () => {
  const { plan, lua } = route({ farmMap: 'Mt. Silver Exterior', pokecenterMap: 'Indigo Plateau' });
  assert.deepEqual(plan.problems, []);
  assert.match(table(lua, 'TO_FARM'), /\["Indigo Plateau"\] = \{\n {8}\{ 14, 30, npc = \{ 2 \} \}, -- talk to NPC 41641 -> Mt\. Silver Exterior \(30, 6\)/);
  assert.match(table(lua, 'TO_HEAL'), /\["Mt\. Silver Exterior"\] = \{\n {8}\{ 30, 5, npc = \{ 1 \} \},/);
});

test('Mt. Silver 1F: a zone in the (59,29) section is reached through Lower Mountainside', () => {
  const { plan, lua } = route({
    farmMap: 'Mt. Silver 1F', pokecenterMap: 'Indigo Plateau', zones: ['54,21,60,31'],
  });
  assert.deepEqual(plan.problems, []);
  const out = table(lua, 'TO_FARM');
  assert.match(out, /\["Mt\. Silver Lower Mountainside"\] = \{\n {8}\{ 14, 12 \}, -- -> Mt\. Silver 1F spawn \(59, 29\)/);
  assert.ok(!/\["Mt\. Silver 1F"\]/.test(out), 'the hunting map is not walked out of by the outbound table');
  assert.match(table(lua, 'FARM_DETOUR'), /\["Mt\. Silver 1F"\] = \{\n {8}\{ 56, 47 \},/);
  assert.match(lua, /if walk\(FARM_DETOUR\) then return true end/);
});

test('a zone no known arrival cell can reach is reported', () => {
  const { plan } = route({ farmMap: 'Mt. Silver 1F', pokecenterMap: 'Indigo Plateau', zones: ['1,1,2,2'] });
  assert.ok(plan.problems.some((p) => /No hunting zone on "Mt\. Silver 1F"/.test(p)));
});

test('a missing NPC step is reported, not guessed', () => {
  const { graph } = LinkGraph.parse(TEXT.split('\n').filter((l) => !l.includes('\t3368\t')).join('\n'));
  const { plan } = generateScript(normaliseConfig({ route: {
    kind: 'route', farmMap: 'Pitch Black Cave', pokecenterMap: 'Pokecenter Trainers Valley',
  } }), graph);
  assert.ok(plan.problems.some((p) => /No confirmed path from "Pokecenter Trainers Valley" to "Pitch Black Cave"/.test(p)));
});
