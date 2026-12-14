/**
 * 建置 GitHub Pages 展示版：
 *   1. 以 Vite 建置前端（VITE_DEMO=1、子路徑 PAGES_BASE）到 frontend/dist-pages
 *   2. 以 esbuild 把 backend/src 連同瀏覽器替身模組打包成 sw.js（Service Worker）
 *   3. 產生 404.html（深層連結重新整理時仍載入 SPA）與 .nojekyll
 *
 * 用法（需先在 backend/ 與 frontend/ 執行 npm install）：
 *   node pages/build.mjs                    # 子路徑預設 /focusflow-ai/
 *   PAGES_BASE=/my-repo/ node pages/build.mjs
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const frontendDir = path.join(root, 'frontend');
const outDir = path.join(frontendDir, 'dist-pages');
let base = process.env.PAGES_BASE || '/focusflow-ai/';
if (!base.startsWith('/')) base = `/${base}`;
if (!base.endsWith('/')) base = `${base}/`;

console.log(`[pages] 子路徑：${base}`);

// 1. 前端
execFileSync(process.execPath, [path.join(frontendDir, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--base', base, '--outDir', 'dist-pages', '--emptyOutDir'], {
  cwd: frontendDir,
  stdio: 'inherit',
  env: { ...process.env, VITE_DEMO: '1' },
});

// 2. Service Worker（後端）
const esbuild = createRequire(path.join(frontendDir, 'package.json'))('esbuild');
const shims = path.join(here, 'shims');
const SHIM_MAP = {
  fs: 'fs.js', path: 'path.js', crypto: 'crypto.js', os: 'os.js', events: 'events.js', buffer: 'buffer.js',
  child_process: 'child_process.js', sqlite: 'sqlite.js',
  express: 'express.js', cors: 'cors.js', multer: 'multer.js', jsonwebtoken: 'jsonwebtoken.js', nodemailer: 'nodemailer.js',
};
const shimPlugin = {
  name: 'focusflow-node-shims',
  setup(b) {
    b.onResolve({ filter: /^(node:)?[a-z_]+$/ }, (args) => {
      const name = args.path.replace(/^node:/, '');
      if (SHIM_MAP[name]) return { path: path.join(shims, SHIM_MAP[name]) };
      if (args.path.startsWith('node:')) return { errors: [{ text: `缺少瀏覽器替身模組：${args.path}` }] };
      return undefined;
    });
  },
};

const result = await esbuild.build({
  entryPoints: [path.join(here, 'sw', 'entry.js')],
  outfile: path.join(outDir, 'sw.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
  plugins: [shimPlugin],
  define: { __dirname: '"/app/src/config"', 'require.main': 'undefined' },
  logLevel: 'warning',
  metafile: true,
});
const swSize = fs.statSync(path.join(outDir, 'sw.js')).size;
console.log(`[pages] sw.js ${(swSize / 1024).toFixed(0)} KB（${Object.keys(result.metafile.inputs).length} 個模組）`);

// 3. SPA 深層連結與 Jekyll
fs.copyFileSync(path.join(outDir, 'index.html'), path.join(outDir, '404.html'));
fs.writeFileSync(path.join(outDir, '.nojekyll'), '');

// 4. 示範課程的動畫影片：由 GitHub Pages 直接提供（不經過 Service Worker，才能分段下載、跳轉）
const mediaSrc = path.join(root, 'backend', 'demo-media');
if (fs.existsSync(mediaSrc)) {
  const mediaOut = path.join(outDir, 'demo-media');
  fs.mkdirSync(mediaOut, { recursive: true });
  let bytes = 0;
  const files = fs.readdirSync(mediaSrc).filter((f) => /\.(mp4|jpg)$/.test(f));
  for (const f of files) {
    fs.copyFileSync(path.join(mediaSrc, f), path.join(mediaOut, f));
    bytes += fs.statSync(path.join(mediaOut, f)).size;
  }
  console.log(`[pages] 示範影片 ${files.filter((f) => f.endsWith('.mp4')).length} 支與封面圖（${(bytes / 1048576).toFixed(1)} MB）`);
}

// 5. 30 秒展示影片：GitHub 網頁不能預覽這麼大的檔案，放在這裡才有可以直接播放的網址
fs.copyFileSync(path.join(root, 'docs', 'focusflow-demo-30s.mp4'), path.join(outDir, 'focusflow-demo-30s.mp4'));

console.log(`[pages] 完成：${path.relative(root, outDir)}`);
