// Deterministic layered layout for graph nodes that come without x/y.
// Columns follow forward edges (longest path from the sources); rows are spread evenly in each column;
// two barycenter sweeps reduce crossings. Ties break on the order components are listed, so the same
// spec always gives the same positions.
const NODE = new Set(['param-node', 'op-node', 'data-node', 'loss-node']);
export const DEFAULT_REGION = { x: 140, y: 270, w: 1640, h: 480 };

const halfW = (c) => c.type === 'param-node' ? c.r : c.w / 2;

export function autoLayout(scene, comps) {
  const nodes = comps.filter(c => NODE.has(c.type));
  if (!nodes.length || nodes.every(n => n.x !== undefined && n.y !== undefined)) return comps;
  const region = { ...DEFAULT_REGION, ...(scene.layout?.region || {}) };
  const ids = nodes.map(n => n.id), index = new Map(ids.map((id, i) => [id, i]));
  const out = new Map(ids.map(id => [id, []])), inc = new Map(ids.map(id => [id, []]));
  for (const e of comps) {
    if (e.type !== 'edge' || e.kind !== 'forward' || !index.has(e.from) || !index.has(e.to)) continue;
    out.get(e.from).push(e.to); inc.get(e.to).push(e.from);
  }

  // layer = longest path from a source (cycles are cut where they're found)
  const layer = new Map(), visiting = new Set();
  const depth = (id) => {
    if (layer.has(id)) return layer.get(id);
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const d = inc.get(id).length ? Math.max(...inc.get(id).map(p => depth(p) + 1)) : 0;
    visiting.delete(id); layer.set(id, d); return d;
  };
  ids.forEach(depth);
  const L = Math.max(...layer.values()) + 1;
  const cols = Array.from({ length: L }, (_, l) => ids.filter(id => layer.get(id) === l));

  // crossing reduction: order each column by the mean row of its neighbours in the previous column
  const rowOf = () => new Map(cols.flatMap(col => col.map((id, i) => [id, (i + 0.5) / col.length])));
  for (let sweep = 0; sweep < 2; sweep++) {
    let rows = rowOf();
    for (let l = 1; l < L; l++) {
      const key = (id) => inc.get(id).length ? inc.get(id).reduce((a, p) => a + rows.get(p), 0) / inc.get(id).length : rows.get(id);
      cols[l] = [...cols[l]].sort((a, b) => key(a) - key(b) || index.get(a) - index.get(b));
      rows = rowOf();
    }
  }

  const colW = region.w / L;
  const pos = new Map();
  cols.forEach((col, l) => col.forEach((id, i) => {
    pos.set(id, { x: Math.round(region.x + colW * (l + 0.5)), y: Math.round(region.y + (region.h / col.length) * (i + 0.5)) });
  }));
  return comps.map(c => {
    if (!NODE.has(c.type)) return c;
    const p = pos.get(c.id);
    const maxHalf = colW / 2 - 24;
    const shrunk = c.type !== 'param-node' && halfW(c) > maxHalf ? { w: Math.max(140, Math.floor(maxHalf * 2)) } : {};
    return { ...c, ...shrunk, x: p.x, y: p.y };
  });
}

// Op-node width from its label when none is given (monospace, ~14px per character at the theme size).
export function autoWidth(label) { return Math.max(150, Math.min(420, Math.round(String(label).length * 14 + 48))); }
