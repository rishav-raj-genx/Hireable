import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const directory = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.dirname(directory);
const artifactDirectory = path.resolve(frontend, '../demo');

try {
  const bundle = await build({
    absWorkingDir: frontend,
    entryPoints: [path.join(directory, 'main.tsx')],
    outdir: 'offline-bundle',
    bundle: true,
    write: false,
    metafile: true,
    jsx: 'automatic',
    format: 'iife',
    platform: 'browser',
    target: ['es2020'],
    minify: true,
    sourcemap: false,
    legalComments: 'inline',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const inputs = Object.keys(bundle.metafile.inputs);
  for (const input of inputs) {
    const relative = path.relative(frontend, path.resolve(frontend, input)).split(path.sep).join('/');
    if (!/^(constructed-demo\/main\.tsx|components\/constructed\/|lib\/constructed\/|node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?(react|react-dom|scheduler)\/)/u.test(relative)) {
      throw new Error(`Unexpected standalone dependency: ${relative}`);
    }
  }
  const javascript = bundle.outputFiles.find(file => file.path.endsWith('.js'))?.text;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))?.text;
  if (!javascript || !css) throw new Error('The lesson must emit both JavaScript and CSS.');
  if (/<\/script/iu.test(javascript) || /<\/style/iu.test(css)) {
    throw new Error('Unsafe inline closing tag in the generated bundle.');
  }
  const scriptHash = createHash('sha256').update(javascript).digest('base64');
  const template = await readFile(path.join(directory, 'index.html'), 'utf8');
  const html = template
    .replace('<!-- DEMO_CSP -->', () => `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${scriptHash}'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'" />`)
    .replace('<!-- DEMO_CSS -->', () => `<style>${css}</style>`)
    .replace('<!-- DEMO_JS -->', () => `<script>${javascript}</script>`);
  await mkdir(artifactDirectory, { recursive: true });
  const artifact = path.join(artifactDirectory, 'Explain-It-Twice.html');
  await writeFile(artifact, html);
  const deployment = await mkdtemp(path.join(tmpdir(), 'explain-it-twice-'));
  await writeFile(path.join(deployment, 'index.html'), html);
  await writeFile(path.join(deployment, '.nojekyll'), '');
  process.stdout.write(`Offline lesson: ${artifact}\nDeploy directory: ${deployment}\nBundled inputs: ${inputs.length} (lesson, React and scheduler only)\n`);

  if (process.argv.includes('--serve')) {
    const server = createServer((request, response) => {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.writeHead(405); response.end(); return;
      }
      if (!request.url?.split('?')[0].endsWith('/') && !request.url?.split('?')[0].endsWith('/index.html')) {
        response.writeHead(404); response.end('Not found'); return;
      }
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(request.method === 'HEAD' ? undefined : html);
    });
    server.on('error', error => {
      process.stderr.write(`Demo preview failed: ${error.message}\n`);
      process.exitCode = 1;
    });
    server.listen(4183, '127.0.0.1', () => {
      process.stdout.write('Standalone lesson: http://127.0.0.1:4183/ (also accepts project subpaths)\n');
    });
  }
} catch (error) {
  process.stderr.write(`Standalone build failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
