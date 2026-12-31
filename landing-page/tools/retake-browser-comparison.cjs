const { app, BrowserWindow, nativeImage } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const site = path.resolve(__dirname, '..');
const review = path.join(site, 'captures-review');
const evidence = path.join(review, 'browser-comparison');
const output = path.join(site, 'artifacts/browser-comparison-retake');
const manifestPath = path.join(review, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const priorPath = path.join(evidence, 'retake.json');
const prior = fs.existsSync(priorPath) ? JSON.parse(fs.readFileSync(priorPath, 'utf8')) : null;
const before = manifest.scenes.find(scene => scene.id === '05-browser-comments-before');
const after = manifest.scenes.find(scene => scene.id === '06-browser-comments-after');
const themes = ['light', 'dark'];
const originals = prior?.originalAfter ?? structuredClone(after.variants);
const bounds = before.variants.light.surfaces[0].bounds;
const scale = before.variants.light.height / before.variants.light.logicalViewport[1];
const source = path.join(evidence, 'workshop-report-after.html');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const publish = process.argv.includes('--publish');
fs.mkdirSync(output, { recursive: true });
app.setPath('userData', path.join(output, 'profile'));
app.commandLine.appendSwitch('force-device-scale-factor', String(scale));
const timer = setTimeout(() => { console.error('Native capture exceeded 30 seconds.'); app.exit(1); }, 30_000);
timer.unref();

function headerError(parent, surface) {
  const rect = { x: 60, y: 54, width: 540, height: 23 };
  const parentSize = parent.getSize(), surfaceSize = surface.getSize();
  const parentPixels = parent.toBitmap(), surfacePixels = surface.toBitmap();
  const origin = { x: Math.round(bounds.x * scale), y: Math.round(bounds.y * scale) };
  let error = 0;
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    for (let x = rect.x; x < rect.x + rect.width; x++) {
      const a = ((origin.y + y) * parentSize.width + origin.x + x) * 4;
      const b = (y * surfaceSize.width + x) * 4;
      for (let channel = 0; channel < 3; channel++) error += Math.abs(parentPixels[a + channel] - surfacePixels[b + channel]);
    }
  }
  return { rect, meanAbsoluteError: error / (rect.width * rect.height * 3) };
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: bounds.width, height: bounds.height, frame: false, show: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  win.setContentSize(bounds.width, bounds.height);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.session.webRequest.onBeforeRequest((request, done) => done({ cancel: !request.url.startsWith('file://') }));
  win.webContents.setZoomFactor(1);
  await win.loadFile(source);
  await win.webContents.insertCSS('html, body, * { scrollbar-width: none !important; } ::-webkit-scrollbar { width: 0 !important; height: 0 !important; }', { cssOrigin: 'user' });
  const pageState = await win.webContents.executeJavaScript(`(async () => {
    await document.fonts.ready;
    window.scrollTo(0, 0);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const style = selector => { const element = document.querySelector(selector), css = getComputedStyle(element); return { fontSize: css.fontSize, zoom: css.zoom, transform: css.transform }; };
    return { viewport: [innerWidth, innerHeight], devicePixelRatio, scroll: [scrollX, scrollY],
      styles: { body: style('body'), title: style('h1'), intro: style('.intro'), number: style('.number'), label: style('.label'), eyebrow: style('.eyebrow') },
      title: document.querySelector('h1').textContent, intro: document.querySelector('.intro').textContent };
  })()`);
  pageState.zoomFactor = win.webContents.getZoomFactor();
  assert.deepEqual(pageState.viewport, [bounds.width, bounds.height]);
  assert.equal(pageState.devicePixelRatio, scale);
  assert.equal(pageState.zoomFactor, 1);
  assert.deepEqual(pageState.scroll, [0, 0]);
  for (const [name, fontSize] of Object.entries({ body: '17px', title: '40px', intro: '19px', number: '30px', label: '13px', eyebrow: '12px' })) {
    assert.deepEqual(pageState.styles[name], { fontSize, zoom: '1', transform: 'none' });
  }
  const surface = await win.webContents.capturePage();
  const surfaceSize = surface.getSize(), surfaceBytes = surface.toPNG();
  assert.deepEqual(surfaceSize, { width: before.variants.light.surfaces[0].width, height: before.variants.light.surfaces[0].height });
  const staged = { schemaVersion: 1, method: 'Native edited-page recapture at 100% zoom, composited at original native bounds into unchanged reviewed app chrome. No image scaling or new model calls.',
    source: 'workshop-report-after.html', sourceOrigin: '.pi/capture-workspace/workshop-report.html', sourceSha256: hash(fs.readFileSync(source)),
    nativeSurface: 'native-page.png', nativeSurfaceSha256: hash(surfaceBytes), pageState, originalAfter: originals, captures: {}, verification: {} };
  const candidates = {};
  for (const theme of themes) {
    const reference = before.variants[theme], original = originals[theme];
    assert.deepEqual(reference.surfaces[0].bounds, bounds);
    assert.deepEqual(original.surfaces[0], reference.surfaces[0]);
    const archive = path.join(evidence, 'originals', original.file);
    const parentBytes = fs.readFileSync(fs.existsSync(archive) ? archive : path.join(review, original.file));
    assert.equal(hash(parentBytes), original.sha256, 'Original reviewed chrome must be unchanged.');
    const parent = nativeImage.createFromBuffer(parentBytes);
    const beforeBytes = fs.readFileSync(path.join(review, reference.file));
    assert.equal(hash(beforeBytes), reference.sha256);
    const calibration = headerError(nativeImage.createFromBuffer(beforeBytes), surface);
    assert.ok(calibration.meanAbsoluteError < 0.25, `Native text scale/origin does not match the before capture: ${JSON.stringify(calibration)}`);
    const size = parent.getSize(), bitmap = parent.toBitmap(), originalPixels = parent.toBitmap(), pixels = surface.toBitmap();
    const x = Math.round(bounds.x * scale), y = Math.round(bounds.y * scale);
    for (let row = 0; row < surfaceSize.height; row++) {
      pixels.copy(bitmap, ((y + row) * size.width + x) * 4, row * surfaceSize.width * 4, (row + 1) * surfaceSize.width * 4);
    }
    let unchangedChrome = true;
    for (let row = 0; row < size.height; row++) {
      const start = row * size.width * 4, end = start + size.width * 4;
      const ranges = row < y || row >= y + surfaceSize.height ? [[start, end]] : [[start, start + x * 4], [start + (x + surfaceSize.width) * 4, end]];
      for (const [from, to] of ranges) if (!bitmap.subarray(from, to).equals(originalPixels.subarray(from, to))) unchangedChrome = false;
    }
    assert.ok(unchangedChrome);
    const bytes = nativeImage.createFromBitmap(bitmap, size).toPNG();
    const capture = { ...structuredClone(original), capturedAt: new Date().toISOString(), sha256: hash(bytes),
      stagedState: { ...original.stagedState, comparisonPageCapture: { zoomFactor: 1, viewport: pageState.viewport, devicePixelRatio: scale,
        source: 'browser-comparison/workshop-report-after.html', sourceSha256: staged.sourceSha256,
        nativeSurface: 'browser-comparison/native-page.png', nativeSurfaceSha256: staged.nativeSurfaceSha256,
        originalParent: 'browser-comparison/originals/' + original.file, originalParentSha256: original.sha256,
        referenceBefore: reference.file, referenceBeforeSha256: reference.sha256, calibration, unchangedChrome, resized: false } } };
    staged.captures[theme] = capture;
    staged.verification[theme] = { matchedBeforeHeader: calibration, unchangedChrome, originalBeforeSha256: reference.sha256 };
    candidates[theme] = { bytes, parentBytes, archive };
    fs.writeFileSync(path.join(output, 'browser-after-' + theme + '.png'), bytes);
  }
  fs.writeFileSync(path.join(output, 'native-page.png'), surfaceBytes);
  fs.writeFileSync(path.join(output, 'retake.json'), JSON.stringify(staged, null, 2) + '\n');
  if (publish) {
    fs.mkdirSync(path.join(evidence, 'originals'), { recursive: true });
    for (const theme of themes) {
      const { bytes, parentBytes, archive } = candidates[theme], capture = staged.captures[theme];
      if (!fs.existsSync(archive)) fs.writeFileSync(archive, parentBytes);
      fs.writeFileSync(path.join(review, capture.file), bytes);
      after.variants[theme] = capture;
      manifest.captures = manifest.captures.map(record => record.file === capture.file ? { ...record, ...capture } : record);
      fs.appendFileSync(path.join(review, 'paired-captures.jsonl'), JSON.stringify(capture) + '\n');
      fs.appendFileSync(path.join(review, 'captures.jsonl'), JSON.stringify(capture) + '\n');
    }
    fs.writeFileSync(path.join(evidence, 'native-page.png'), surfaceBytes);
    fs.writeFileSync(priorPath, JSON.stringify(staged, null, 2) + '\n');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  }
  console.log(JSON.stringify({ published: publish, verification: staged.verification, pageState, output }, null, 2));
  clearTimeout(timer); win.destroy(); app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
