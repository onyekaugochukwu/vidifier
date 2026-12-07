// Deterministic layered layout for graph nodes that come without x/y.
// Columns follow forward edges (longest path from the sources); rows are spread evenly in each column;
// two barycenter sweeps reduce crossings. Ties break on the order components are listed, so the same
// spec always gives the same positions.
const NODE = new Set(['param-node', 'op-node', 'data-node', 'loss-node']);
export const DEFAULT_REGION = { x: 140, y: 270, w: 1640, h: 480 };
// vertical (1080×1920): layers run top to bottom
export const DEFAULT_REGION_VERTICAL = { x: 40, y: 200, w: 640, h: 600 };

const halfW = (c) => c.type === 'param-node' ? c.r : c.w / 2;
// width a data-node's value takes beside the box (27px serif digits ≈ 14px each), 0 when it sits below
const sideValueW = (c, vertical) => c.type === 'data-node' && c.value !== undefined && (c.valueSide || (vertical ? 'below' : 'right')) !== 'below'
  ? 22 + String(c.value).length * 14 : 0;

export function autoLayout(scene, comps, { vertical = false } = {}) {
  const nodes = comps.filter(c => NODE.has(c.type));
  if (!nodes.length || nodes.every(n => n.x !== undefined && n.y !== undefined)) return comps;
  const region = { ...(vertical ? DEFAULT_REGION_VERTICAL : DEFAULT_REGION), ...(scene.layout?.region || {}) };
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

  const pos = new Map(), room = new Map();   // room: the width each node may take
  if (!vertical) {
    const colW = region.w / L;
    cols.forEach((col, l) => col.forEach((id, i) => {
      pos.set(id, { x: Math.round(region.x + colW * (l + 0.5)), y: Math.round(region.y + (region.h / col.length) * (i + 0.5)) });
      room.set(id, colW);
    }));
  } else {
    const rowH = region.h / L;
    cols.forEach((col, l) => col.forEach((id, i) => {
      const cellW = region.w / col.length;
      pos.set(id, { x: Math.round(region.x + cellW * (i + 0.5)), y: Math.round(region.y + rowH * (l + 0.5)) });
      room.set(id, cellW);
    }));
  }
  return comps.map(c => {
    if (!NODE.has(c.type)) return c;
    const p = pos.get(c.id);
    const side = sideValueW(c, vertical);
    const maxHalf = (room.get(c.id) - side) / 2 - 24;
    const shrunk = c.type !== 'param-node' && halfW(c) > maxHalf ? { w: Math.max(140, Math.floor(maxHalf * 2)) } : {};
    // centre box + side value together in the cell
    const shift = side ? Math.round(side / 2) * (c.valueSide === 'left' ? 1 : -1) : 0;
    return { ...c, ...shrunk, x: p.x + shift, y: p.y };
  });
}

// Op-node width from its label when none is given (monospace, ~14px per character at the theme size).
export function autoWidth(label) { return Math.max(150, Math.min(420, Math.round(String(label).length * 14 + 48))); }
