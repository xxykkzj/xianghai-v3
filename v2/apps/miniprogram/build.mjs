import { build } from 'tsup';
import { readFile, readdir, mkdir, copyFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseUatSettings } from './src/uat/config.ts';
const root = path.dirname(fileURLToPath(import.meta.url));
const source = path.join(root, 'src');
let publicConfig;
try { publicConfig = JSON.parse(await readFile(path.join(root, 'project.config.json'), 'utf8')); }
catch { throw new Error('公共小程序配置无法读取，请恢复仓库中的默认配置。'); }
if (typeof publicConfig !== 'object' || publicConfig === null || publicConfig.appid !== 'touristappid') throw new Error('公共小程序 AppID 必须保留占位值；请将测试号仅保存在本机 private 配置，并恢复公共 touristappid。');
const args = process.argv.slice(2);
const uat = args.includes('--uat');
function option(name) { const i = args.indexOf(name); if (i < 0) return undefined; const value = args[i + 1]; if (!value || value.startsWith('--')) throw new Error('构建参数无效。'); return value; }
const configPath = option('--config');
if (configPath && !uat) throw new Error('默认构建不接受私有 UAT 配置。');
const testOutput = option('--test-output');
if (testOutput && (process.env.NODE_ENV !== 'test' || !path.resolve(testOutput).startsWith(path.resolve(tmpdir()) + path.sep + 'hms-mini-build-test-') || !/^hms-mini-build-test-[a-zA-Z0-9]+$/.test(path.basename(path.dirname(testOutput))) || !['uat', 'production'].includes(path.basename(testOutput)))) throw new Error('测试构建目录无效。');
const output = path.resolve(testOutput ?? path.join(root, uat ? 'dist-uat' : 'dist'));
if (output === root || output === source || source.startsWith(output + path.sep) || output.startsWith(source + path.sep)) throw new Error('构建目录不能覆盖源文件。');
let endpoint = process.env.V2_MINI_API_BASE_URL ?? '';
let uatKey = '';
if (uat) {
  let parsed;
  try { parsed = JSON.parse(await readFile(configPath ?? path.join(root, 'project.private.config.json'), 'utf8')); }
  catch { throw new Error('无法读取 UAT 私有配置，请按手册在本机创建配置文件；配置内容不会输出。'); }
  const settings = parseUatSettings(parsed);
  endpoint = settings.baseUrl; uatKey = settings.uatKey;
} else if (endpoint && !/^https:\/\/[^/?#]+(?:\/[^?#]*)?$/.test(endpoint)) throw new Error('Mini API URL must be HTTPS');
const app = JSON.parse(await readFile(path.join(source, 'app.json'), 'utf8'));
const entries = { app: path.join(source, 'app.ts') };
for (const page of app.pages) {
  if (!/^pages\/[a-z-]+\/index$/.test(page)) throw new Error('Unexpected page path');
  entries[page] = path.join(source, page + '.ts');
  for (const extension of ['.ts', '.wxml', '.json', '.wxss']) await readFile(path.join(source, page + extension));
}
await build({ entry: entries, outDir: output, format: ['cjs'], platform: 'neutral', target: 'es2020', bundle: true, splitting: false, clean: true, minify: true, sourcemap: false,
  noExternal: [/^@hms\/contracts(?:\/|$)/, 'zod'], outExtension: () => ({ js: '.js' }),
  esbuildOptions(options) { options.alias = { '#native-platform': path.join(source, uat ? 'uat/entry.ts' : 'core/platform.ts') }; },
  define: { __HMS_API_BASE__: JSON.stringify(endpoint), __HMS_UAT_KEY__: JSON.stringify(uatKey) }, silent: true });
async function copyStatic(relative = '') {
  for (const entry of await readdir(path.join(source, relative), { withFileTypes: true })) {
    const name = path.join(relative, entry.name);
    if (entry.isDirectory()) await copyStatic(name);
    else if (/\.(json|wxml|wxss)$/.test(name)) { await mkdir(path.dirname(path.join(output, name)), { recursive: true }); await copyFile(path.join(source, name), path.join(output, name)); }
  }
}
await copyStatic();
for (const entry of Object.keys(entries)) {
  const code = await readFile(path.join(output, entry + '.js'), 'utf8');
  if (/(?:require\(["'](?:node:|@hms\/|zod)|@hms\/(?:db|simulators|uat-data)|session_key|\/api\/dev\/)/.test(code)) throw new Error('Forbidden native production dependency');
  if (!uat && /(?:api\/mini-uat|x-hms-mini-uat-key|hms:mini-uat:installation|UAT 配置无效|__HMS_UAT_KEY__)/.test(code)) throw new Error('Forbidden UAT code in default native build');
}
await writeFile(path.join(output, 'build-check.json'), JSON.stringify({ format: 'native-source-package', profile: uat ? 'synthetic-local-uat' : 'production', pages: app.pages, typescriptBundled: true, staticResourcesChecked: true, officialNativeCompilation: false, apiConfigured: Boolean(endpoint) }, null, 2));
console.log(`Native source package built: ${app.pages.length} pages; profile=${uat ? 'synthetic-local-uat' : 'production'}; official native compilation not performed.`);
