// Calibrate the render-parity metric: compare (a) a good render frame vs its preview and
// (b) a preview with the text font substituted vs the real preview, across metric settings.
// usage: node tests/calibrate-parity.mjs <goodRenderFrame> <preview> <fontSwappedPreview>
import { diffRatio } from '../pipeline/verify.mjs';
const [good, preview, swapped] = process.argv.slice(2);
for (const [blk, tol] of [[4, 20], [8, 20], [8, 28], [12, 24], [16, 16], [16, 24]]) {
  const g = diffRatio(good, preview, blk, tol), s = diffRatio(swapped, preview, blk, tol);
  console.log(`block ${String(blk).padStart(2)} tol ${tol}: good render ${(g * 100).toFixed(3)}%   font swap ${(s * 100).toFixed(3)}%   separation ${(s / Math.max(g, 1e-6)).toFixed(1)}x`);
}
