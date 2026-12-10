// Bundle bộ vẽ thật của app Clawzy (repo nail-studio, CHỈ ĐỌC) thành app-dist/clawzy-app.cjs.
// Chạy: CLAWZY_APP=<.../apps/nail-studio/app> node build-app.mjs
import * as esbuild from 'esbuild';
import { execSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
const here = path.dirname(fileURLToPath(import.meta.url));
const A = (process.env.CLAWZY_APP || 'C:/Users/ADMIN/orca/workspaces/2Brain/REA/apps/nail-studio/app').split(path.sep).join('/');
const SK = A + '/node_modules/@shopify/react-native-skia/lib/module';
const rev = execSync('git rev-parse --short HEAD', { cwd: A }).toString().trim();
const skiaShim = `export * from "${SK}/skia/types/index.js"; export * from "${SK}/skia/core/index.js"; export { Skia } from "${SK}/skia/Skia.web.js"; export const loadData = () => null;`;
await esbuild.build({
  entryPoints: [path.join(here, 'src/app.ts')], bundle: true, platform: 'node', format: 'cjs', minify: true,
  outfile: path.join(here, 'app-dist/clawzy-app.cjs'), tsconfig: A + '/tsconfig.json',
  nodePaths: [A + '/node_modules', path.join(here, 'node_modules')], external: ['canvaskit-wasm'],
  resolveExtensions: ['.web.ts', '.web.tsx', '.web.js', '.ts', '.tsx', '.js', '.mjs', '.cjs', '.json'],
  define: { global: 'globalThis', __DEV__: 'false', 'process.env.NODE_ENV': '"production"' },
  loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty' }, logLevel: 'error',
  banner: { js: `/* clawzy-app: bundle từ nail-studio@${rev} — đừng sửa tay, chạy lại build-app.mjs */` },
  plugins: [{ name: 'shims', setup(b) {
    b.onResolve({ filter: /^@shopify\/react-native-skia$/ }, () => ({ path: 'skia-shim', namespace: 'shim' }));
    b.onLoad({ filter: /^skia-shim$/, namespace: 'shim' }, () => ({ contents: skiaShim, resolveDir: here, loader: 'js' }));
    b.onResolve({ filter: /^(react-native\/.*|react-native|react|react-native-reanimated|react-native-worklets|expo|expo-.*|@expo\/.*)$/ }, () => ({ path: path.join(here, 'src/rn-shim.cjs') }));
    b.onResolve({ filter: /^@nailstudio\/([^/]+)$/ }, (a) => ({ path: A + '/../packages/' + a.path.split('/')[1] + '/src/index.ts' }));
  } }],
});
console.log('built app-dist/clawzy-app.cjs from nail-studio@' + rev);
