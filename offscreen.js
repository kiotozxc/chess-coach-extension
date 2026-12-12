'use strict';

const ENGINE_URL = chrome.runtime.getURL('engine/stockfish-19-lite-single.js');
const INIT_RETRY_MS = 5000;

let worker = null;
let engineReady = false;
let initPromise = null;
let initFailedUntil = 0;
let lastError = null;

let current = null;
let pending = null;
let analyzing = false;
let safetyTimer = null;
let idleTimer = null;
let deepenPaused = false;
const IDLE_GAP_MS = 350;
const DEEPEN_CAP_MS = 8000;

let multipvLines = new Map();
let currentMultiPv = 1;
let currentSkill = null;
let lastLiveAt = 0;
const waiters = new Map();

const engLog = [];
function elog(msg) {
  engLog.push({ t: new Date().toTimeString().slice(0, 8), msg });
  if (engLog.length > 40) engLog.shift();
}

function post(str) {
  if (worker) worker.postMessage(str);
}

function killWorker() {
  if (worker) {
    worker.onmessage = null;
    worker.onerror = null;
    worker.terminate();
    worker = null;
  }
}

function spawnWorker() {
  if (engineReady) return Promise.resolve();
  if (initPromise) return initPromise;
  if (Date.now() < initFailedUntil) {
    return Promise.reject(new Error(lastError || 'engine init failed, retrying later'));
  }

  killWorker();
  initPromise = new Promise((resolve, reject) => {
    try {
      worker = new Worker(ENGINE_URL);
    } catch (err) {
      reject(err);
      return;
    }
    let settled = false;
    worker.onmessage = (ev) => handleEngineLine(String(ev.data), (ok, msg) => {
      if (settled) return;
      settled = true;
      if (ok) {
        engineReady = true;
        lastError = null;
        resolve();
      } else {
        reject(new Error(msg));
      }
    });
    worker.onerror = (err) => {
      if (settled) return;
      settled = true;
      reject(new Error('engine worker error: ' + (err.message || 'unknown')));
    };
    post('uci');
    setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('engine init timeout'));
      }
    }, 15000);
  });

  return initPromise.then(
    (res) => { initPromise = null; return res; },
    (err) => {
      initPromise = null;
      engineReady = false;
      killWorker();
      lastError = String(err && err.message || err);
      initFailedUntil = Date.now() + INIT_RETRY_MS;
      elog('init failed: ' + lastError);
      throw err;
    }
  );
}

function handleEngineLine(line, resolveInit) {
  if (line.startsWith('uciok')) {
    post('setoption name MultiPV value 1');
    post('isready');
    return;
  }
  if (line.startsWith('readyok')) {
    elog('движок готов');
    resolveInit(true);
    return;
  }
  if (line.startsWith('info')) {
    const pvMatch = line.match(/\bpv ([a-h][1-8][a-h][1-8][qrbn]?)/);
    if (!pvMatch) return;
    const mpMatch = line.match(/\bmultipv (\d+)/);
    const pvIndex = mpMatch ? parseInt(mpMatch[1], 10) : 1;
    let score = null;
    const cpMatch = line.match(/\bscore cp (-?\d+)/);
    const mateMatch = line.match(/\bscore mate (-?\d+)/);
    if (mateMatch) {
      score = { type: 'mate', value: parseInt(mateMatch[1], 10) };
    } else if (cpMatch) {
      score = { type: 'cp', value: parseInt(cpMatch[1], 10) };
    }
    if (current && score && pvIndex <= current.multipv) {
      multipvLines.set(pvIndex, { uci: pvMatch[1], score });
      const now = Date.now();
      if (now - lastLiveAt >= (current.liveMs || 333)) {
        lastLiveAt = now;
        const lines = [];
        for (let i = 1; i <= current.multipv; i++) {
          const l = multipvLines.get(i);
          if (l) lines.push(l);
        }
        if (lines.length) {
          chrome.runtime.sendMessage({ type: 'coach-live', fen: current.fen, lines, tabId: current.tabId }).catch(() => {});
        }
      }
    }
    return;
  }
  if (line.startsWith('bestmove')) {
    if (safetyTimer) { clearTimeout(safetyTimer); safetyTimer = null; }
    analyzing = false;
    const move = line.split(/\s+/)[1];
    elog('bestmove ' + move);
    const fin = current;
    finishCurrent(move === '(none)' ? [] : undefined);
    if (pending) {
      const next = pending;
      pending = null;
      startAnalysis(next);
      return;
    }
    if (fin && fin.fen && move !== '(none)' && !fin.noDeepen) {
      scheduleDeepening(fin);
    }
  }
}

function scheduleDeepening(req) {
  clearTimeout(idleTimer);
  if (deepenPaused) return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (pending) {
      const next = pending;
      pending = null;
      startAnalysis(next);
      return;
    }
    const nextMovetime = Math.min(DEEPEN_CAP_MS, Math.max(600, (req.movetime | 0) * 2));
    elog('углубление: ' + nextMovetime + 'мс');
    startAnalysis({
      fen: req.fen,
      movetime: nextMovetime,
      multipv: req.multipv,
      skill: req.skill,
      tabId: req.tabId
    });
  }, IDLE_GAP_MS);
}

function finishCurrent(noMoves) {
  const req = current;
  current = null;
  if (!req) return;
  const resolve = waiters.get(req.fen);
  waiters.delete(req.fen);
  let lines = [];
  if (noMoves === undefined) {
    for (let i = 1; i <= req.multipv; i++) {
      const l = multipvLines.get(i);
      if (l) lines.push(l);
    }
  }
  multipvLines = new Map();
  if (resolve) resolve({ fen: req.fen, lines });
}

function startAnalysis(req) {
  clearTimeout(idleTimer);
  idleTimer = null;
  current = req;
  multipvLines = new Map();
  analyzing = true;
  lastLiveAt = 0;
  const movetime = Math.max(50, req.movetime | 0);
  if (req.multipv !== currentMultiPv) {
    currentMultiPv = req.multipv;
    post('setoption name MultiPV value ' + req.multipv);
  }
  if (req.skill !== currentSkill) {
    currentSkill = req.skill;
    post('setoption name Skill Level value ' + req.skill);
  }
  elog('go: ' + req.fen.split(' ').slice(0, 2).join(' ') + ' (' + movetime + 'мс)');
  post('position fen ' + req.fen);
  post('go movetime ' + movetime);
  safetyTimer = setTimeout(() => {
    if (current !== req) return;
    elog('страховочный таймер');
    if (analyzing) post('stop');
    analyzing = false;
    finishCurrent(undefined);
    if (pending) {
      const next = pending;
      pending = null;
      startAnalysis(next);
    }
  }, movetime * 2 + 2000);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return false;

  if (msg.type === 'coach-status') {
    spawnWorker().catch(() => {});
    sendResponse({ ready: engineReady, analyzing, error: lastError, log: engLog.slice(-15) });
    return false;
  }

  if (msg.type === 'coach-warmup') {
    spawnWorker().catch(() => {});
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'coach-idle') {
    if (msg.from !== 'background') return false;
    clearTimeout(idleTimer);
    idleTimer = null;
    deepenPaused = true;
    if (analyzing) post('stop');
    if (pending) {
      const p = pending;
      pending = null;
      const w = waiters.get(p.fen);
      waiters.delete(p.fen);
      if (w) w({ fen: p.fen, lines: [], superseded: true });
    }
    elog('пауза углубления');
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'coach-analyze') {
    if (msg.from !== 'background') return false;
    deepenPaused = false;
    const req = {
      fen: msg.fen,
      movetime: Math.min(20000, Math.max(1, msg.movetime | 0 || 600)),
      multipv: Math.min(7, Math.max(1, msg.multipv | 0 || 1)),
      skill: Math.min(20, Math.max(0, msg.skill == null ? 20 : msg.skill | 0)),
      liveMs: Math.min(2000, Math.max(100, msg.liveMs | 0 || 333)),
      tabId: msg.tabId | 0 || undefined
    };
    const stale = waiters.get(req.fen);
    if (stale) stale({ fen: req.fen, lines: [], superseded: true });
    waiters.set(req.fen, sendResponse);

    spawnWorker()
      .then(() => {
        if (analyzing) {
          if (pending && pending.fen !== req.fen) {
            const replaced = waiters.get(pending.fen);
            waiters.delete(pending.fen);
            if (replaced) replaced({ fen: pending.fen, lines: [], superseded: true });
          }
          pending = req;
          post('stop');
        } else {
          startAnalysis({ ...req, movetime: Math.min(300, req.movetime) });
        }
      })
      .catch((err) => {
        const resolve = waiters.get(req.fen);
        waiters.delete(req.fen);
        if (resolve) resolve({ fen: req.fen, lines: [], error: String(err && err.message || err) });
      });
    return true;
  }

  return false;
});
