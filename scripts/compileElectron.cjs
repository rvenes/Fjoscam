const { createHash } = require('node:crypto');
const { existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync, writeFileSync } = require('node:fs');
const { join, resolve, relative, sep } = require('node:path');
const ts = require('typescript');

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function compile(root, emit) {
  const config = ts.getParsedCommandLineOfConfigFile(join(root, 'tsconfig.electron.json'), {}, {
    ...ts.sys, onUnRecoverableConfigFileDiagnostic: error => { throw new Error(String(error.messageText)); },
  });
  const program = ts.createProgram(config.fileNames, config.options);
  const diagnostics = [...config.errors, ...ts.getPreEmitDiagnostics(program)];
  if (diagnostics.length) throw new Error(ts.formatDiagnostics(diagnostics, {
    getCanonicalFileName: name => name, getCurrentDirectory: () => root, getNewLine: () => '\n',
  }));
  const files = new Map();
  const result = program.emit(undefined, (file, source) => {
    const path = relative(root, file).split(sep).join('/');
    if (!/^dist-electron\/(main|shared|preload)\/[\w-]+\.js$/.test(path)) throw new Error('Unexpected compiler output: ' + path);
    files.set(path, digest(source));
    emit?.(path, source);
  });
  if (result.emitSkipped || !files.has('dist-electron/main/main.js')) throw new Error('Incomplete Electron build.');
  return files;
}

function verifyArchive(root, resources) {
  const asar = require('@electron/asar');
  const archive = join(resources, 'app.asar');
  const expected = compile(root);
  const entries = asar.listPackage(archive).map(name => name.replaceAll('\\', '/').replace(/^\//, ''));
  for (const name of entries.filter(name => name.startsWith('dist-electron/'))) {
    if (/^dist-electron\/(main|shared|preload)$/.test(name)) continue;
    if (!expected.has(name) || digest(asar.extractFile(archive, name.split('/').join(sep))) !== expected.get(name)) {
      throw new Error('Unexpected or stale Electron archive entry: ' + name);
    }
    expected.delete(name);
  }
  if (expected.size) throw new Error('Missing Electron archive entries: ' + [...expected].join(', '));
  console.log('Electron archive matches compiler output.');
}

module.exports = { verifyArchive };
if (require.main === module) {
  const root = resolve(__dirname, '..');
  const dest = join(root, 'dist-electron');
  const out = join(root, 'out');
  mkdirSync(out, { recursive: true });
  if (!lstatSync(out).isDirectory()) throw new Error('Unexpected build directory type.');
  const staging = mkdtempSync(join(out, 'electron-build-'));
  compile(root, (file, source) => {
    const path = join(staging, file);
    mkdirSync(require('node:path').dirname(path), { recursive: true });
    writeFileSync(path, source, { flag: 'wx' });
  });
  if (existsSync(dest)) {
    if (!lstatSync(dest).isDirectory()) throw new Error('Unexpected Electron output directory type.');
    renameSync(dest, join(staging, 'previous'));
  }
  try { renameSync(join(staging, 'dist-electron'), dest); }
  catch (error) {
    if (!existsSync(dest) && existsSync(join(staging, 'previous'))) renameSync(join(staging, 'previous'), dest);
    throw error;
  }
}
