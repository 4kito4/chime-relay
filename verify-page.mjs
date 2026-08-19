/*
 * verify-page.mjs - proves that the detector embedded in index.html is byte-for-byte
 * the phase-1 detector.js, that the embedded params are the phase-1 params (only the
 * production cooldown differs), that every <script> block parses, and that the
 * embedded engine still passes the phase-1 acceptance test on the three recordings.
 *
 *   node verify-page.mjs                     # uses ./test-assets
 *   node verify-page.mjs --assets <dir>      # WAVs + reference detector.js/params.json
 *
 * Dependency-free: WAV parsing, the radix-2 FFT and the AnalyserNode emulation
 * (Blackman window, fftSize 4096, 50 ms hop) are all implemented here.
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const assetsIdx = argv.indexOf('--assets');
const ASSETS = assetsIdx >= 0 ? path.resolve(argv[assetsIdx + 1]) : path.join(here, 'test-assets');
const HTML_PATH = path.join(here, 'index.html');

const failures = [];
function check(label, ok, detail) {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  -- ' + detail : ''}`);
  if (!ok) failures.push(label);
}
const norm = (s) => s.replace(/\r\n/g, '\n');

/* ============================================================ 1. extraction */

console.log('='.repeat(74));
console.log('1. index.html から埋め込みエンジンを抽出');
console.log('='.repeat(74));

const html = norm(readFileSync(HTML_PATH, 'utf8'));

const BEGIN = '/* ===== BEGIN detector.js (verbatim copy of phase 1 - DO NOT EDIT HERE) ===== */\n';
const END = '\n/* ===== END detector.js ===== */';
const b = html.indexOf(BEGIN), e = html.indexOf(END);
if (b < 0 || e < 0 || e < b) {
  console.error('FATAL: detector のマーカーが見つかりません');
  process.exit(1);
}
const embeddedDetector = html.slice(b + BEGIN.length, e);

const pm = html.match(/<script type="application\/json" id="chime-params">\n([\s\S]*?)\n<\/script>/);
if (!pm) {
  console.error('FATAL: chime-params ブロックが見つかりません');
  process.exit(1);
}
const embeddedParamsText = pm[1];
let embeddedParams;
try {
  embeddedParams = JSON.parse(embeddedParamsText);
  check('埋め込み params が有効な JSON', true);
} catch (err) {
  check('埋め込み params が有効な JSON', false, err.message);
  console.error('以降のテストを継続できません');
  process.exit(1);
}
console.log(`  detector ${embeddedDetector.length} bytes / params ${embeddedParamsText.length} bytes を抽出`);

/* ================================================== 2. verbatim / equality */

console.log('\n' + '='.repeat(74));
console.log('2. フェーズ1 の原本との一致');
console.log('='.repeat(74));

const refDetPath = path.join(ASSETS, 'detector.js');
const refParPath = path.join(ASSETS, 'params.json');

if (existsSync(refDetPath)) {
  const ref = norm(readFileSync(refDetPath, 'utf8')).replace(/\n+$/, '');
  const got = embeddedDetector.replace(/\n+$/, '');
  let firstDiff = -1;
  for (let i = 0; i < Math.max(ref.length, got.length); i++) {
    if (ref[i] !== got[i]) { firstDiff = i; break; }
  }
  check('埋め込み detector がフェーズ1 detector.js と一字一句一致', firstDiff === -1,
    firstDiff === -1 ? `${got.length} bytes 完全一致`
      : `${firstDiff} バイト目から相違: ref=${JSON.stringify(ref.slice(firstDiff, firstDiff + 40))} got=${JSON.stringify(got.slice(firstDiff, firstDiff + 40))}`);
} else {
  check('参照 detector.js が存在', false, refDetPath + ' が見つかりません');
}

if (existsSync(refParPath)) {
  const refParams = JSON.parse(norm(readFileSync(refParPath, 'utf8')));
  // コメント（_ 始まり）と cooldownMs を除いた意味的な内容を比較する
  const strip = (o) => {
    if (Array.isArray(o)) return o.map(strip);
    if (o && typeof o === 'object') {
      const out = {};
      for (const k of Object.keys(o).sort()) {
        if (k.startsWith('_') || k === 'cooldownMs') continue;
        out[k] = strip(o[k]);
      }
      return out;
    }
    return o;
  };
  const a = JSON.stringify(strip(refParams));
  const c = JSON.stringify(strip(embeddedParams));
  check('埋め込み params が cooldownMs 以外すべてフェーズ1 と一致', a === c,
    a === c ? 'tones / しきい値 / タイミング窓すべて同一' : 'params が改変されています');
  check('cooldownMs が本番値 30000',
    embeddedParams.detection.cooldownMs === 30000, String(embeddedParams.detection.cooldownMs));
  check('フェーズ1 の cooldownMs は 10000 のままである（原本を改変していない）',
    refParams.detection.cooldownMs === 10000, String(refParams.detection.cooldownMs));
} else {
  check('参照 params.json が存在', false, refParPath + ' が見つかりません');
}

/* ================================================= 3. 要件どおりの設定確認 */

console.log('\n' + '='.repeat(74));
console.log('3. 要件の確認（getUserMedia 制約・fftSize・smoothing・クロック）');
console.log('='.repeat(74));

check('getUserMedia に echoCancellation:false', /echoCancellation:\s*false/.test(html));
check('getUserMedia に noiseSuppression:false', /noiseSuppression:\s*false/.test(html));
check('getUserMedia に autoGainControl:false', /autoGainControl:\s*false/.test(html));
check('fftSize は params.frame.fftSize（=4096）から設定', /analyser\.fftSize\s*=\s*PARAMS\.frame\.fftSize/.test(html),
  'params.frame.fftSize = ' + embeddedParams.frame.fftSize);
check('smoothingTimeConstant は params から設定（=0）',
  /analyser\.smoothingTimeConstant\s*=\s*PARAMS\.frame\.smoothingTimeConstant/.test(html),
  'params.frame.smoothingTimeConstant = ' + embeddedParams.frame.smoothingTimeConstant);
check('params.frame.smoothingTimeConstant が 0', embeddedParams.frame.smoothingTimeConstant === 0);
check('AudioWorklet を Blob URL から addModule している',
  /audioWorklet\.addModule\(/.test(html) && /createObjectURL\(new Blob\(\[WORKLET_SRC\]/.test(html));
check('setInterval フォールバックがある', /setInterval\(onFrame,\s*PARAMS\.frame\.hopMs\)/.test(html));
check('二重処理ガードが 45ms', /FRAME_GUARD_MS\s*=\s*45/.test(html) && /now - lastFrameAt < FRAME_GUARD_MS/.test(html));
check('Screen Wake Lock を取得し visibilitychange で再取得',
  /navigator\.wakeLock\.request\('screen'\)/.test(html) &&
  /visibilitychange[\s\S]{0,600}acquireWakeLock\(\)/.test(html));
check('通知ヘッダに Priority:urgent / Tags:bell', /'Priority':\s*'urgent'/.test(html) && /'Tags':\s*'bell'/.test(html));
check('リトライ間隔が 2s / 5s / 15s', /RETRY_DELAYS_MS\s*=\s*\[2000,\s*5000,\s*15000\]/.test(html));
check('外部リソース参照が無い（単一ファイル完結）',
  !/<(script|link|img|iframe)[^>]*\s(src|href)\s*=\s*["']?(https?:)?\/\//i.test(html));

/* ============================================== 4. <script> の構文チェック */

console.log('\n' + '='.repeat(74));
console.log('4. すべての <script> ブロックの構文チェック');
console.log('='.repeat(74));

const scriptRe = /<script([^>]*)>([\s\S]*?)<\/script>/g;
let m, nJs = 0, nJson = 0, syntaxOk = true;
while ((m = scriptRe.exec(html)) !== null) {
  const attrs = m[1] || '';
  const code = m[2];
  if (/type\s*=\s*"application\/json"/.test(attrs)) {
    nJson++;
    try { JSON.parse(code); } catch (err) { syntaxOk = false; console.log('    JSON parse error: ' + err.message); }
    continue;
  }
  nJs++;
  try { new vm.Script(code, { filename: `index.html#script${nJs}` }); }
  catch (err) { syntaxOk = false; console.log('    SyntaxError in script #' + nJs + ': ' + err.message); }
}
check(`<script> ブロックがすべてパースできる（JS ${nJs} 個 / JSON ${nJson} 個）`, syntaxOk);

// AudioWorklet のプロセッサコードは文字列なので別途パースする
const wm = html.match(/var WORKLET_SRC = \[([\s\S]*?)\]\.join\('\\n'\);/);
if (wm) {
  const lines = [...wm[1].matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((x) => x[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\'));
  const src = lines.join('\n');
  let ok = true;
  try {
    // AudioWorkletProcessor / registerProcessor はワークレット専用のグローバル。
    // 構文が通ることだけを確認する。
    new vm.Script(src, { filename: 'chime-clock.worklet.js' });
  } catch (err) { ok = false; console.log('    SyntaxError in worklet: ' + err.message); }
  check('AudioWorklet プロセッサのコードがパースできる', ok);
  check('worklet が registerProcessor("chime-clock") を呼ぶ', /registerProcessor\("chime-clock"/.test(src));
} else {
  check('AudioWorklet のソースを抽出できる', false);
}

/* ============================= 5. 埋め込みエンジンで WAV 受け入れテスト再実行 */

console.log('\n' + '='.repeat(74));
console.log('5. 埋め込みエンジンでフェーズ1 の受け入れテストを再実行');
console.log('='.repeat(74));

// ブラウザ相当の素のサンドボックスで読み込む（Node の API を一切与えない）
const sandbox = { Math, Float32Array, Array, Object, Error, Infinity, isFinite, JSON };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
try {
  vm.runInContext(embeddedDetector, sandbox, { filename: 'index.html#detector' });
} catch (err) {
  check('埋め込み detector が素のサンドボックスで実行できる', false, err.message);
  finish();
}
check('埋め込み detector が素のサンドボックスで実行できる（Node API 不要＝ブラウザ互換）',
  !!sandbox.ChimeDetector && typeof sandbox.ChimeDetector.createChimeDetector === 'function');
const createChimeDetector = sandbox.ChimeDetector.createChimeDetector;

/* ---- WAV ---- */
function parseWav(buf) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a RIFF/WAVE file');
  }
  let pos = 12, fmt = null, data = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === 'fmt ') {
      fmt = { format: buf.readUInt16LE(body), channels: buf.readUInt16LE(body + 2),
              sampleRate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    } else if (id === 'data') {
      data = buf.subarray(body, Math.min(body + size, buf.length));
    }
    pos = body + size + (size & 1);
  }
  if (!fmt || !data) throw new Error('missing fmt/data chunk');
  if (fmt.format !== 1 || fmt.bits !== 16) throw new Error(`unsupported WAV ${fmt.format}/${fmt.bits}bit`);
  const ch = fmt.channels;
  const frames = Math.floor(data.length / (2 * ch));
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let s = 0;
    for (let c = 0; c < ch; c++) s += data.readInt16LE((i * ch + c) * 2) / 32768;
    out[i] = s / ch;
  }
  return { sampleRate: fmt.sampleRate, samples: out };
}

/* ---- FFT / AnalyserNode emulation ---- */
function makeFft(n) {
  const levels = Math.log2(n);
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) { let x = i, r = 0; for (let k = 0; k < levels; k++) { r = (r << 1) | (x & 1); x >>= 1; } rev[i] = r; }
  return function (re, im) {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = i, k = 0; j < i + half; j++, k += step) {
          const l = j + half;
          const tre = re[l] * cos[k] + im[l] * sin[k];
          const tim = -re[l] * sin[k] + im[l] * cos[k];
          re[l] = re[j] - tre; im[l] = im[j] - tim;
          re[j] += tre; im[j] += tim;
        }
      }
    }
  };
}
function blackman(n) {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.42 - 0.5 * Math.cos(2 * Math.PI * i / n) + 0.08 * Math.cos(4 * Math.PI * i / n);
  return w;
}
function* analyserFrames(samples, sampleRate, fftSize, hopMs) {
  const hop = Math.round(sampleRate * hopMs / 1000);
  const win = blackman(fftSize), fft = makeFft(fftSize);
  const re = new Float64Array(fftSize), im = new Float64Array(fftSize);
  const nBins = fftSize >> 1, db = new Float32Array(nBins);
  const n = Math.floor((samples.length - fftSize) / hop) + 1;
  for (let f = 0; f < Math.max(n, 0); f++) {
    const off = f * hop;
    for (let i = 0; i < fftSize; i++) { re[i] = samples[off + i] * win[i]; im[i] = 0; }
    fft(re, im);
    for (let k = 0; k < nBins; k++) {
      db[k] = 20 * Math.log10(Math.sqrt(re[k] * re[k] + im[k] * im[k]) / fftSize + 1e-30);
    }
    yield { db, timeMs: (off + fftSize / 2) / sampleRate * 1000 };
  }
}

const RAW_COOLDOWN_MS = 600, RING_GAP_MS = 2000;
function runFile(file, sampleRateOverride) {
  const { sampleRate, samples } = parseWav(readFileSync(path.join(ASSETS, file)));
  const det = createChimeDetector({
    params: embeddedParams, sampleRate, fftSize: embeddedParams.frame.fftSize, cooldownMs: RAW_COOLDOWN_MS
  });
  const events = [];
  for (const { db, timeMs } of analyserFrames(samples, sampleRate, embeddedParams.frame.fftSize, embeddedParams.frame.hopMs)) {
    const ev = det.processFrame(db, timeMs);
    if (ev) events.push(ev);
  }
  const rings = [];
  for (const ev of events) {
    const last = rings[rings.length - 1];
    if (last && last.pattern === ev.pattern && ev.startMs - last.lastMs <= RING_GAP_MS) { last.lastMs = ev.startMs; last.count++; }
    else rings.push({ pattern: ev.pattern, startMs: ev.startMs, lastMs: ev.startMs, count: 1 });
  }
  return { sampleRate, dur: samples.length / sampleRate, events, rings };
}

const EXPECTED = [
  ['entrance.wav', 'entrance', 3],
  ['door.wav', 'door', 3],
  ['ambient.wav', null, 0]
];

for (const [file, pattern, expRings] of EXPECTED) {
  if (!existsSync(path.join(ASSETS, file))) {
    check(`${file}: 検証用 WAV が存在`, false, path.join(ASSETS, file) + ' が見つかりません');
    continue;
  }
  const r = runFile(file);
  console.log(`\n  [${file}] ${r.sampleRate} Hz / ${r.dur.toFixed(2)} s  ` +
    `サイクル検知 ${r.events.length} 件, 鳴動 ${r.rings.length} 回`);
  for (const g of r.rings) {
    console.log(`     ${g.pattern}  ${(g.startMs / 1000).toFixed(2)}s .. ${(g.lastMs / 1000).toFixed(2)}s  (${g.count} サイクル)`);
  }
  check(`${file}: 鳴動回数 == ${expRings}`, r.rings.length === expRings, `検知 ${r.rings.length} 回`);
  if (pattern) {
    check(`${file}: 検知はすべて '${pattern}'`,
      r.events.length > 0 && r.events.every((x) => x.pattern === pattern),
      [...new Set(r.events.map((x) => x.pattern))].join(',') || 'なし');
  } else {
    check(`${file}: 誤検知ゼロ`, r.events.length === 0, `${r.events.length} 件`);
  }
}

/* --------------- 本番クールダウン（30 s）での通知数 ------------------- */
console.log('\n  本番クールダウン ' + embeddedParams.detection.cooldownMs + ' ms での通知数:');
for (const [file] of EXPECTED) {
  if (!existsSync(path.join(ASSETS, file))) continue;
  const { sampleRate, samples } = parseWav(readFileSync(path.join(ASSETS, file)));
  const det = createChimeDetector({ params: embeddedParams, sampleRate, fftSize: embeddedParams.frame.fftSize });
  let n = 0;
  for (const { db, timeMs } of analyserFrames(samples, sampleRate, embeddedParams.frame.fftSize, embeddedParams.frame.hopMs)) {
    if (det.processFrame(db, timeMs)) n++;
  }
  console.log(`     ${file.padEnd(14)} ${n} 通`);
}

finish();

function finish() {
  console.log('\n' + '='.repeat(74));
  if (failures.length === 0) console.log('結果: 全チェック PASS');
  else { console.log(`結果: ${failures.length} 件 FAIL`); for (const f of failures) console.log('   - ' + f); }
  console.log('='.repeat(74));
  process.exit(failures.length ? 1 : 0);
}
