// Verification-only main entry, included only by checkPackagedDependencies.cjs.
// The production package main and application code are not modified.
const { app, BrowserWindow, safeStorage } = require('electron');
const { mkdtempSync, readFileSync, readdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { createServer } = require('node:http');
const childProcess = require('node:child_process');
const assert = require('node:assert/strict');

assert(app.isPackaged, 'Expected a packaged Electron runtime.');
const mode = process.argv.find((arg) => arg.startsWith('--dependency-smoke='))?.split('=')[1];
assert.equal(process.versions.electron, process.argv.find(arg => arg.startsWith('--expected-electron='))?.split('=')[1],
  'Packaged Electron version differs from the lockfile.');
let spawnedBridge = false;
const ownedChildren = new Set();
process.on('exit', () => { for (const child of ownedChildren) child.kill(); });
const spawn = childProcess.spawn;
childProcess.spawn = function (executable, ...args) {
  const isBridge = /(?:^|[\\/])go2rtc(?:\.exe)?$/.test(String(executable));
  if (isBridge) {
    assert(String(executable).startsWith(join(process.resourcesPath, 'app.asar.unpacked', 'vendor', 'go2rtc')), 'go2rtc did not load from the package.');
    spawnedBridge = true;
  }
  const child = spawn.call(this, executable, ...args);
  if (isBridge) { ownedChildren.add(child); child.once('close', () => ownedChildren.delete(child)); }
  return child;
};
if (mode === 'tls') require('./smokeCameraTls.cjs');
else if (mode === 'playback') require('./smokeLocalPlayback.cjs');
else if (mode === 'app') {
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-background-timer-throttling');
  app.setPath('userData', mkdtempSync(join(tmpdir(), 'fjoscam-packaged-dependency-smoke-')));
  let server;
  let window;
  const timeout = setTimeout(() => { console.error('Packaged app check timed out.'); app.exit(1); }, 60000);
  (async () => {
    await app.whenReady();
    assert(safeStorage.isEncryptionAvailable());
    const vendorPath = join(process.resourcesPath, 'app.asar.unpacked/vendor/go2rtc');
    const vendorManifest = JSON.parse(readFileSync(join(vendorPath, 'manifest.json'), 'utf8'));
    assert.equal(vendorManifest.version, '1.9.15');
    assert(readFileSync(join(vendorPath, 'LICENSE'), 'utf8').includes('Copyright (c) 2022 Alexey Khit'));
    const { vendorTarget, verifyPackagedVendor } = require('./verifyVendor.cjs');
    const binary = vendorTarget(process.platform, process.arch);
    let vendorCheck;
    if (process.platform === 'darwin') {
      // Signing changes Mach-O bytes. First require the repository's actual
      // native signature/identity gate; never pretend source SHA matches a signed file.
      await require('./verifyMacSignature.cjs')({ electronPlatformName: 'darwin',
        appOutDir: resolve(process.resourcesPath, '../../..'), packager: { appInfo: { productFilename: 'Fjoscam' } } });
      const directories = readdirSync(vendorPath, { withFileTypes: true }).filter((item) => item.isDirectory()).map((item) => item.name).sort();
      assert.deepEqual(directories, [binary.split('/')[0], 'notices', 'player'].sort());
      const build = require('./readGoBuildInfo.cjs').readGoBuildInfo(readFileSync(join(vendorPath, binary)));
      assert.equal(build.settings.GOARCH, process.arch === 'x64' ? 'amd64' : 'arm64');
      assert.equal(build.settings.GOOS, 'darwin');
      assert.equal(build.settings['vcs.revision'], vendorManifest.sourceCommit);
      assert.equal(build.version, `v${vendorManifest.version}`);
      vendorCheck = await require('./verifyGoNotices.cjs').verifyGoNotices(vendorPath, [build]);
    } else {
      vendorCheck = await verifyPackagedVendor(vendorPath, process.platform, process.arch);
      assert.deepEqual(vendorCheck.verified, [binary]);
    }
    assert.equal(vendorCheck.modules, 36);
    assert(vendorCheck.notices >= 36);
    const { CameraStore } = require('../dist-electron/main/store.js');
    const store = new CameraStore();
    const streamUrl = 'rtsp://test:synthetic-password@127.0.0.1:9/private-token?enableSrtp';
    const state = await store.saveCamera({ kind: 'generic', name: 'Packaged synthetic camera', host: '127.0.0.1',
      protocol: 'http', httpPort: 80, rtspPort: 554, username: '', password: '', channel: 0,
      streamChannel: 0, lowLatency: false, streamUrl });
    const id = state.cameras[0].id;
    const loaded = new Promise((resolveLoaded, reject) => app.once('browser-window-created', (_event, win) => {
      window = win; win.webContents.setBackgroundThrottling(false); win.hide();
      win.webContents.once('did-finish-load', resolveLoaded);
      win.webContents.once('did-fail-load', (_event, code) => reject(new Error(`Packaged renderer failed: ${code}`)));
    }));
    // Run the actual production main, preload and bundled React renderer.
    process.env.VITE_DEV_SERVER_URL = 'http://127.0.0.1:5173';
    require('../dist-electron/main/main.js');
    await loaded;
    assert(window.webContents.getURL().startsWith('file:'), 'Packaged app loaded a development origin');
    const result = await window.webContents.executeJavaScript(`(async () => ({
      state: await window.fjoscam.getState(), version: await window.fjoscam.getVersion(),
      stream: await window.fjoscam.getWebRtcStream(${JSON.stringify(id)}),
      text: document.body.textContent, isolated: typeof window.require === 'undefined'
    }))()`);
    assert.equal(result.version, require('../package.json').version);
    assert.equal(result.state.cameras[0].hasStreamUrl, true);
    assert(!JSON.stringify(result.state).includes('synthetic-password'));
    assert(!JSON.stringify(result.state).includes('private-token'));
    assert(result.isolated); assert(result.text.includes('Fjoscam')); assert(spawnedBridge);
    const { autoUpdater } = require('electron-updater');
    let feedRequests = 0;
    let invalid = false;
    const feedName = process.platform === 'darwin' ? 'latest-mac.yml' : 'latest.yml';
    const dummyArtifact = process.platform === 'darwin' ? 'never-download-mac.zip' : 'never-download.exe';
    server = createServer((req, res) => {
      feedRequests += 1;
      if (!req.url.startsWith(`/${feedName}`)) { res.writeHead(404).end(); return; }
      res.end(invalid ? 'version: [invalid' : `version: ${app.getVersion()}\nfiles:\n  - url: ${dummyArtifact}\n    sha512: ${Buffer.alloc(64).toString('base64')}\n    size: 1\n`);
    });
    await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    autoUpdater.logger = null;
    autoUpdater.setFeedURL({ provider: 'generic', url: `http://127.0.0.1:${server.address().port}/` });
    assert.equal(autoUpdater.autoDownload, false); assert.equal(autoUpdater.autoInstallOnAppQuit, false);
    const update = await autoUpdater.checkForUpdates();
    assert.equal(update.isUpdateAvailable, false);
    assert.equal(update.updateInfo.version, app.getVersion());
    invalid = true;
    await assert.rejects(autoUpdater.checkForUpdates(), /parse|YAML|end|flow/i);
    assert.equal(feedRequests, 2, 'Unexpected download or extra feed request.');
    // Exercise production IPC and real child release, with an entirely fake
    // installer. Never invoke the original quitAndInstall in this test.
    await assert.rejects(window.webContents.executeJavaScript('window.fjoscam.quitAndInstallUpdate()'), /No downloaded update/);
    let installCalls = 0;
    autoUpdater.quitAndInstall = () => {
      assert.equal(ownedChildren.size, 0, 'Installer was invoked before the owned bridge exited.');
      installCalls += 1;
    };
    if (process.platform === 'win32') {
      autoUpdater.emit('update-downloaded', { version: '99.0.0-smoke', downloadedFile: join(vendorPath, binary) });
      await assert.rejects(window.webContents.executeJavaScript('window.fjoscam.quitAndInstallUpdate()'), /Could not prepare/);
      assert.equal(installCalls, 0, 'Unsigned update accepted.');
      // Only the verification bootstrap fakes a successful signature, with a fake installer.
      require('../dist-electron/main/verifyInstaller.js').verifyInstaller = async () => {};
    }
    autoUpdater.emit('update-downloaded', { version: '99.0.0-smoke' });
    await window.webContents.executeJavaScript('window.fjoscam.quitAndInstallUpdate()');
    assert.equal(installCalls, 1, 'Explicit synthetic installer was not invoked exactly once.');
    autoUpdater.emit('error', new Error('Synthetic installer refused to start.'));
    const recovered = await window.webContents.executeJavaScript(`(async () => ({
      state: await window.fjoscam.getState(), stream: await window.fjoscam.getWebRtcStream(${JSON.stringify(id)})
    }))()`);
    assert.equal(recovered.state.cameras.length, 1);
    assert(recovered.stream.pageUrl && ownedChildren.size === 1, 'App could not reopen playback after installer failure.');
    await checkCameraWarnings(window, store);
    // A --dir build does not generate app-update.yml, and builder strips the
    // build field from packaged package.json. Feed generation belongs to the
    // separate installer/release checks; this test covers the updater runtime.
    console.log(JSON.stringify({ result: 'PASS', electron: process.versions.electron, platform: process.platform, arch: process.arch, checks: [
      'packaged production main/preload/renderer', 'TLS warning during playback', 'full-screen frozen video and verified reconnect', 'explicit MJPEG release with an attached image', 'isolated OS-encrypted user data', 'go2rtc from asar.unpacked',
      'only matching platform go2rtc packaged, with Go inventory and notice hashes',
      'updater local generic feed', 'malformed YAML rejected', 'no automatic download/install',
      'synthetic installer waits for owned child exit', 'reconnect after installer failure',
    ] }));
    await new Promise((resolveClose) => server.close(resolveClose));
    clearTimeout(timeout); app.quit();
  })().catch(async (error) => {
    console.error(error.message); clearTimeout(timeout);
    server?.close(); window?.destroy(); app.exit(1);
  });
} else { console.error('Unknown verification mode.'); app.exit(1); }

// Exercise real main, adapter, TLS, IPC, preload and React against loopback only.
async function checkCameraWarnings(window, store) {
  const { promisify } = require('node:util');
  const { execFile } = childProcess;
  const { readFile } = require('node:fs/promises');
  const dir = app.getPath('userData');
  const openssl = process.platform === 'win32' ? join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'usr', 'bin', 'openssl.exe') : 'openssl';
  await promisify(execFile)(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=Fjoscam synthetic smoke', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { windowsHide: true, timeout: 15000 });
  let requests = 0;
  let snapshots = 0;
  const jpeg = Buffer.from(await window.webContents.executeJavaScript(
    "document.createElement('canvas').toDataURL('image/jpeg').split(',')[1]"
  ), 'base64');
  const camera = require('node:https').createServer({
    key: await readFile(join(dir, 'key.pem')), cert: await readFile(join(dir, 'cert.pem')),
  }, (req, res) => {
    requests++;
    const cmd = new URL(req.url, 'https://localhost').searchParams.get('cmd');
    if (cmd === 'Snap') {
      snapshots++;
      req.resume();
      res.writeHead(200, { 'content-type': 'image/jpeg' });
      res.end(jpeg);
      return;
    }
    const value = cmd === 'Login' ? { Token: { name: 'synthetic' } } :
      cmd === 'GetDevInfo' ? { DevInfo: { name: 'Synthetic test device' } } : {};
    req.resume();
    res.end(JSON.stringify([{ cmd, code: 0, value }]));
  });
  await new Promise(resolve => camera.listen(0, '127.0.0.1', resolve));
  const contents = window.webContents;
  contents.setBackgroundThrottling(false);
  const evaluate = script => contents.executeJavaScript(script);
  async function until(predicate, message, timeout = 7000) {
    const deadline = Date.now() + timeout;
    do {
      if (await predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 120));
    } while (Date.now() < deadline);
    throw new Error(message);
  }
  try {
    const input = { name: 'Test camera', kind: 'reolink', host: '127.0.0.1', protocol: 'https',
      httpPort: camera.address().port, rtspPort: 9, username: 'synthetic', password: 'synthetic',
      channel: 0, streamChannel: 0, lowLatency: false };
    const saved = await store.saveCamera(input);
    const id = saved.cameras.find(item => item.kind === 'reolink').id;
    await store.setActiveCamera(id);
    const loaded = require('node:events').once(contents, 'did-finish-load');
    contents.reload();
    await loaded;
    await until(() => evaluate("!!document.querySelector('.certificate-problem')"), 'Missing TLS warning');
    assert.equal(requests, 0, 'Unapproved TLS sent credentials.');
    // This smoke window is deliberately hidden. Exercise the same resume
    // path as a visible window without interrupting the desktop.
    await evaluate("if (document.hidden) { Object.defineProperty(document, 'hidden', { value: false }); document.dispatchEvent(new Event('visibilitychange')); }");
    const player = () => contents.mainFrame.framesInSubtree.find(f => f.url.includes('/stream.html'));
    await until(() => player() && player().executeJavaScript("!!document.querySelector('video')"), 'Missing camera player');
    const frame = player();
    await frame.executeJavaScript(`(async () => {
      document.body.replaceChildren();
      const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 64;
      const video = document.createElement('video'); video.muted = true; video.autoplay = true;
      document.body.append(canvas, video);
      video.srcObject = canvas.captureStream(10);
      let tick = 0;
      window.fixtureTimer = setInterval(() => {
        const context = canvas.getContext('2d'); context.fillStyle = ++tick % 2 ? 'red' : 'blue'; context.fillRect(0, 0, 64, 64);
      }, 100);
      await video.play();
    })()`, true);
    await until(() => evaluate("document.querySelector('.stream-detail')?.textContent.includes('Video playing')"), 'Synthetic video not live').catch(async error => {
      const diagnostics = await evaluate("({hidden: document.hidden, status: document.querySelector('.stream-detail')?.textContent})");
      const video = await frame.executeJavaScript("({ready: document.querySelector('video')?.readyState, frames: window.__fjoscamPlayerHealth?.frames})");
      throw new Error(error.message + JSON.stringify({ diagnostics, video }));
    });
    contents.send('app:fullscreen-changed', true);
    await until(() => evaluate("document.querySelector('.viewer-fullscreen .certificate-problem')?.getBoundingClientRect().width > 0"), 'Fullscreen TLS warning hidden');
    await frame.executeJavaScript('clearInterval(window.fixtureTimer); document.querySelector("video").pause()');
    await until(() => evaluate("document.querySelector('.viewer-fullscreen .playback-alert')?.textContent.includes('No new video frame')"), 'Fullscreen stall not reported', 16000);
    assert(await evaluate("document.querySelector('.playback-alert button').getBoundingClientRect().height > 0"));
    const pin = { origin: 'https://127.0.0.1:' + input.httpPort,
      fingerprint256: new (require('node:crypto').X509Certificate)(await readFile(join(dir, 'cert.pem'))).fingerprint256 };
    const updated = { ...input, password: '', httpsTrust: pin };
    const result = await evaluate('(async () => { await window.fjoscam.saveCamera(' + JSON.stringify(updated) + ', ' +
      JSON.stringify(id) + '); return window.fjoscam.getProfile(' + JSON.stringify(id) + '); })()');
    assert.equal(result.device.name, 'Synthetic test device');
    assert(requests > 0);

    // Leave the image attached so only the production IPC path can stop the
    // server. Removing the element alone can leave Chromium fetching frames.
    const mjpeg = await evaluate('window.fjoscam.getMjpegUrl(' + JSON.stringify(id) + ')');
    const src = mjpeg + '?r=2&lens=0&q=high';
    await evaluate('window.testImage = new Image(); document.body.append(testImage); testImage.src = ' + JSON.stringify(src));
    await until(() => snapshots >= 3 && evaluate('testImage.naturalWidth > 0'), 'Packaged MJPEG failed to decode');
    await evaluate('window.fjoscam.releaseMjpeg(' + JSON.stringify(mjpeg) + ')');
    const afterRelease = snapshots;
    await new Promise(resolve => setTimeout(resolve, 850));
    assert.equal(snapshots, afterRelease, 'MJPEG continued to fetch after explicit release.');
    assert(await evaluate('window.fjoscam.getPlaybackHealth(' + JSON.stringify(src) + ').then(sample => sample.ended)'));
    await evaluate('testImage.remove()');
  } finally {
    camera.closeAllConnections();
    camera.close();
  }
}
