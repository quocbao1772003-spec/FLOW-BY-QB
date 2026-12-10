/**
 * CLI: node clawzy-app.cjs <spec.json | ->           -> PNG tại spec.out (+ spec.doc_out = StudioDocument JSON)
 *      node clawzy-app.cjs --catalog                 -> JSON lựa chọn hợp lệ
 * In stdout 1 dòng JSON {ok, out, notes}.
 */
import CanvasKitInit from 'canvaskit-wasm';
import * as fs from 'fs';

(async () => {
  (globalThis as any).CanvasKit = await CanvasKitInit();
  const m = await import('./app-core');
  const arg = process.argv[2] || '-';
  if (arg === '--catalog') { process.stdout.write(JSON.stringify(m.catalog())); return; }
  const spec = JSON.parse(arg === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(arg, 'utf8'));
  const { doc, notes } = m.buildDocument(spec);
  const png = m.render(doc, Math.max(512, Math.min(2048, Number(spec.size_px) || 1600)));
  fs.writeFileSync(spec.out, png);
  if (spec.doc_out) fs.writeFileSync(spec.doc_out, JSON.stringify(doc));
  process.stdout.write(JSON.stringify({ ok: true, out: spec.out, notes }) + '\n');
})().catch((e) => { process.stderr.write(String(e?.stack || e) + '\n'); process.exit(1); });
