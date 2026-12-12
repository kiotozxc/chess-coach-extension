'use strict';

const DEFAULTS = {
  enabled: true,
  arrowCount: 1,
  movetimeMs: 600,
  skill: 20,
  showDelaySec: 0,
  autoMove: false,
  autoMoveDelayMs: 300,
  liveUpdateMs: 333,
  arrowHoldMs: 1000,
  bestColor: '#81b64c',
  altColor: '#f7c631',
  otherColor: '#95918c',
  thickness: 6,
  opacity: 90,
  showEval: true
};

let settings = { ...DEFAULTS };

let lastRequestedFen = null;
let renderTimer = null;

function extValid() {
  try {
    return !!(chrome.runtime && chrome.runtime.id);
  } catch (e) {
    return false;
  }
}

function safeSend(msg) {
  if (!extValid()) return Promise.resolve(null);
  return chrome.runtime.sendMessage(msg).catch(() => null);
}

chrome.storage.sync.get(DEFAULTS).then((s) => {
  settings = { ...DEFAULTS, ...s };
});
const VISUAL_KEYS = ['thickness', 'opacity', 'bestColor', 'altColor', 'showEval'];
let lastLines = null;
let lastLinesFen = null;

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync' || !extValid()) return;
  const changed = Object.keys(changes).filter((key) => key in DEFAULTS);
  for (const key of changed) {
    settings[key] = changes[key].newValue;
  }
  const visualOnly = changed.length > 0 && changed.every((key) => VISUAL_KEYS.includes(key));
  const curFen = pageFenFresh() ? pageFen.fen : null;
  const cacheFresh = lastLines && lastLinesFen && (curFen ? curFen === lastLinesFen : lastLinesFen === lastAnalyzedFen);
  if (visualOnly && cacheFresh && settings.enabled && isBotGame()) {
    renderResult(lastLines, lastLinesFen);
    return;
  }
  clearArrows();
  lastRequestedFen = null;
  if (boardState || pageFenFresh()) scheduleAnalysis();
});

/* ------------------------------------------------------------------ */
/* Доступ только к партиям против ботов                                */
/* ------------------------------------------------------------------ */

const BOT_URL_RE = /^\/(play|game)\/computer(\/|$)/;

function isBotGame() {
  return BOT_URL_RE.test(location.pathname);
}

/* ------------------------------------------------------------------ */
/* Диагностика                                                         */
/* ------------------------------------------------------------------ */

const debugLog = [];

function dlog(msg) {
  debugLog.push({ t: new Date().toTimeString().slice(0, 8), msg });
  if (debugLog.length > 40) debugLog.shift();
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'coach-live') {
    if (
      msg.fen === lastAnalyzedFen &&
      Array.isArray(msg.lines) &&
      msg.lines.length
    ) {
      lastLines = msg.lines;
      lastLinesFen = msg.fen;
      if (settings.enabled && isBotGame()) {
        tryAutoMove(msg.lines, msg.fen);
        if (!(settings.showDelaySec | 0)) {
          const hold = Math.max(0, settings.arrowHoldMs | 0);
          const key = msg.lines.map((l) => l.uci).join(',');
          if (hold && key !== shownArrowKey && Date.now() < holdUntil) {
            return false;
          }
          lastRenderedFen = msg.fen;
          renderResult(msg.lines, msg.fen);
        }
      }
    }
    return false;
  }
  if (msg && msg.type === 'coach-debug') {
    sendResponse({
      url: location.href,
      botGame: isBotGame(),
      boardFound: !!findBoardEl(),
      fenSource: pageFenFresh() ? 'game API' : 'DOM',
      pieces: pageFenFresh() ? countPieces(pageFen.fen) : (boardState ? boardState.pieces.size : 0),
      fen: lastAnalyzedFen,
      enabled: settings.enabled,
      log: debugLog.slice(-20)
    });
    return false;
  }
  return false;
});

/* ------------------------------------------------------------------ */
/* Позиция из мира страницы (обход Shadow DOM)                         */
/* ------------------------------------------------------------------ */

let pageFen = null;
let injectRequestedAt = 0;
let injectLogCount = 0;

function normPlayingAs(v) {
  if (v === 'w' || v === 'white' || v === 1 || v === '1') return 'w';
  if (v === 'b' || v === 'black' || v === 2 || v === '2') return 'b';
  return null;
}

function countPieces(fen) {
  return ((fen.split(' ')[0] || '').match(/[a-zA-Z]/g) || []).length;
}

function pageFenFresh() {
  return !!(pageFen && Date.now() - pageFen.t < 5000);
}

window.addEventListener('message', (ev) => {
  if (ev.origin !== location.origin) return;
  const d = ev.data;
  if (!d || d.source !== 'chess-coach-inject' || typeof d.fen !== 'string') return;
  const prev = pageFen && pageFen.fen;
  pageFen = { fen: d.fen, playingAs: normPlayingAs(d.playingAs), t: Date.now() };
  if (d.fen !== prev) {
    dlog('FEN из игры: ' + d.fen.split(' ').slice(0, 2).join(' '));
    scheduleAnalysis();
  }
});

function ensureInjector() {
  if (!isBotGame() || pageFenFresh()) return;
  const now = Date.now();
  if (now - injectRequestedAt < 2500) return;
  injectRequestedAt = now;
  if (injectLogCount < 3) {
    injectLogCount++;
    dlog('запрос инъекции в страницу…');
  }
  safeSend({ type: 'coach-inject' });
}

/* ------------------------------------------------------------------ */
/* Отслеживание состояния доски                                        */
/* ------------------------------------------------------------------ */

const START_PLACEMENT = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';

let boardState = null;

function newBoardState(pieces) {
  const st = {
    pieces,
    lastMove: null,
    rights: { K: true, Q: true, k: true, q: true }
  };
  refreshRightsByPresence(st);
  if (placementToFen(st.pieces) !== START_PLACEMENT) {
    st.rights = { K: false, Q: false, k: false, q: false };
  }
  return st;
}

function refreshRightsByPresence(st) {
  const has = (sq, c, p) => {
    const pc = st.pieces.get(sq);
    return pc && pc.c === c && pc.p === p;
  };
  st.rights.K = has('e1', 'w', 'k') && has('h1', 'w', 'r');
  st.rights.Q = has('e1', 'w', 'k') && has('a1', 'w', 'r');
  st.rights.k = has('e8', 'b', 'k') && has('h8', 'b', 'r');
  st.rights.q = has('e8', 'b', 'k') && has('a8', 'b', 'r');
}

function placementToFen(pieces) {
  const rows = [];
  for (let rank = 8; rank >= 1; rank--) {
    let row = '';
    let empty = 0;
    for (const file of 'abcdefgh') {
      const pc = pieces.get(file + rank);
      if (!pc) {
        empty++;
        continue;
      }
      if (empty) {
        row += empty;
        empty = 0;
      }
      const letter = pc.p;
      row += pc.c === 'w' ? letter.toUpperCase() : letter;
    }
    if (empty) row += empty;
    rows.push(row);
  }
  return rows.join('/');
}

function parseDomPieces(boardEl) {
  const pieces = new Map();
  for (const el of boardEl.querySelectorAll('.piece')) {
    const m = el.className.match(/(?:^|\s)piece\s+([wb])([pnbrqk])\s+square-([a-h][1-8])(?:\s|$)/);
    if (!m) continue;
    if (/\b(?:dragging|ghost|fading)\b/.test(el.className)) continue;
    pieces.set(m[3], { c: m[1], p: m[2] });
  }
  return pieces;
}

function diffMove(st, next) {
  const moves = [];
  for (const [sq, pc] of st.pieces) {
    const np = next.get(sq);
    if (np && np.c === pc.c && np.p === pc.p) continue;
    moves.push({ type: 'gone', sq, pc });
  }
  for (const [sq, pc] of next) {
    const op = st.pieces.get(sq);
    if (op && op.c === pc.c && op.p === pc.p) continue;
    moves.push({ type: 'new', sq, pc });
  }
  const gone = moves.filter((m) => m.type === 'gone');
  const added = moves.filter((m) => m.type === 'new');
  for (const a of added) {
    const g = gone.find((m) => m.pc.c === a.pc.c && m.pc.p === a.pc.p && m.sq !== a.sq);
    if (g) return { from: g.sq, to: a.sq, pc: a.pc };
  }
  return null;
}

function updateBoardState() {
  if (!settings.enabled || !isBotGame()) {
    if (boardState || lastAnalyzedFen) {
      boardState = null;
      clearArrows();
    }
    updateBadge();
    return;
  }
  const boardEl = findBoardEl();
  if (!boardEl) return;
  if (boardEl.querySelector('.piece.dragging')) return;
  const pieces = parseDomPieces(boardEl);
  if (pieces.size === 0) {
    if (pageFenFresh()) return;
    boardState = null;
    clearArrows();
    return;
  }

  if (!boardState) {
    boardState = newBoardState(pieces);
    dlog('доска найдена: ' + pieces.size + ' фигур');
    maybeWarmup();
    if (!pageFenFresh()) scheduleAnalysis();
    return;
  }

  const sameAsTracked = placementToFen(pieces) === placementToFen(boardState.pieces);
  if (sameAsTracked) return;

  const move = diffMove(boardState, pieces);
  boardState.pieces = pieces;

  if (move) {
    dlog('ход ' + move.from + '-' + move.to + ' (' + move.pc.c + move.pc.p + ')');
    boardState.lastMove = move;
    refreshRightsByPresence(boardState);
  } else {
    boardState = newBoardState(pieces);
  }
  if (!pageFenFresh()) scheduleAnalysis();
}

function detectTurn() {
  if (!boardState) return null;
  const lm = boardState.lastMove;
  if (lm) return lm.pc.c === 'w' ? 'b' : 'w';
  const hl = lastMoveFromHighlights();
  if (hl) {
    const toPiece = boardState.pieces.get(hl.to);
    if (toPiece) return toPiece.c === 'w' ? 'b' : 'w';
  }
  return null;
}

function lastMoveFromHighlights() {
  const boardEl = findBoardEl();
  if (!boardEl) return null;
  const squares = [];
  for (const el of boardEl.querySelectorAll('.highlight')) {
    const m = el.className.match(/square-([a-h][1-8])/);
    if (m) squares.push(m[1]);
  }
  const uniq = [...new Set(squares)];
  if (uniq.length !== 2) return null;
  const [a, b] = uniq;
  const pa = boardState && boardState.pieces.get(a);
  const pb = boardState && boardState.pieces.get(b);
  if (pa && pb) return pa.c !== pb.c ? { from: a, to: b } : { from: b, to: a };
  if (pa) return { from: a, to: b };
  if (pb) return { from: b, to: a };
  return { from: a, to: b };
}

function buildFen() {
  if (!boardState) return null;
  const turn = detectTurn();
  if (!turn) return null;
  const lm = boardState.lastMove;
  let ep = '-';
  if (lm && lm.pc.p === 'p') {
    const fromRank = parseInt(lm.from[1], 10);
    const toRank = parseInt(lm.to[1], 10);
    if (Math.abs(toRank - fromRank) === 2) {
      const midRank = (fromRank + toRank) / 2;
      ep = lm.to[0] + midRank;
    }
  }
  const r = boardState.rights;
  let castling = '';
  if (r.K) castling += 'K';
  if (r.Q) castling += 'Q';
  if (r.k) castling += 'k';
  if (r.q) castling += 'q';
  return placementToFen(boardState.pieces) + ' ' + turn + ' ' + (castling || '-') + ' ' + ep + ' 0 1';
}

/* ------------------------------------------------------------------ */
/* Анализ                                                              */
/* ------------------------------------------------------------------ */

let analysisTimer = null;
let lastAnalyzedFen = null;

function scheduleAnalysis() {
  clearTimeout(analysisTimer);
  analysisTimer = setTimeout(requestAnalysis, 40);
}

let warmedUp = false;

function maybeWarmup() {
  if (warmedUp || !settings.enabled || !isBotGame() || !boardState) return;
  warmedUp = true;
  dlog('прогрев движка…');
  safeSend({ type: 'coach-warmup' });
}

function requestAnalysis() {
  if (!settings.enabled || !isBotGame()) {
    clearArrows();
    updateBadge();
    safeSend({ type: 'coach-idle' });
    return;
  }
  const fen = pageFenFresh() ? pageFen.fen : buildFen();
  if (!fen || (!pageFenFresh() && !boardState)) {
    dlog('анализ пропущен: не удалось собрать FEN');
    clearArrows();
    return;
  }
  if (fen === lastRequestedFen && lastAnalyzedFen === fen) {
    return;
  }
  lastAnalyzedFen = fen;
  lastRequestedFen = fen;
  updateBadge();
  dlog('анализ: ' + fen);
  safeSend({
    type: 'coach-analyze',
    fen,
    movetime: settings.movetimeMs,
    multipv: settings.arrowCount,
    skill: settings.skill,
    liveMs: settings.liveUpdateMs
  })
    .then((res) => {
      if (!res || res.error) {
        dlog('ошибка движка: ' + (res && res.error ? res.error : 'нет ответа'));
        lastRequestedFen = null;
        return;
      }
      if (res.superseded) {
        dlog('запрос устарел (заменён новым)');
        return;
      }
      if (res.fen !== lastAnalyzedFen) {
        dlog('ответ опоздал: позиция уже изменилась');
        return;
      }
      if (!settings.enabled || !isBotGame()) {
        dlog('ответ проигнорирован: тренер выключен');
        return;
      }
      dlog('результат: ' + res.lines.length + ' ход(ов)');
      lastRenderedFen = res.fen;
      lastLines = res.lines;
      lastLinesFen = res.fen;
      tryAutoMove(res.lines, res.fen);
      scheduleRender(res.lines, res.fen);
    })
    .catch((err) => dlog('ошибка отправки: ' + err.message));
  maybeWarmup();
}

let lastAutoMovedFen = null;
let autoMoveTimer = null;

function tryAutoMove(lines, fen) {
  if (!settings.autoMove || !settings.enabled || !isBotGame()) return;
  if (!lines || !lines.length || !fen) return;
  const uci = lines[0] && lines[0].uci;
  if (!uci || uci.length < 4) return;
  if (fen === lastAutoMovedFen) return;
  const turn = fen.split(' ')[1] === 'b' ? 'b' : 'w';
  const myColor = pageFenFresh() && pageFen.playingAs ? pageFen.playingAs : null;
  if (myColor && turn !== myColor) return;
  const curFen = pageFenFresh() ? pageFen.fen : lastAnalyzedFen;
  if (fen !== curFen) return;
  clearTimeout(autoMoveTimer);
  const delay = Math.max(0, settings.autoMoveDelayMs | 0);
  autoMoveTimer = setTimeout(() => {
    autoMoveTimer = null;
    if (fen === lastAutoMovedFen) return;
    if (pageFenFresh() && pageFen.fen !== fen) return;
    lastAutoMovedFen = fen;
    dlog('автоход: ' + uci);
    playMove(uci.slice(0, 2), uci.slice(2, 4), uci.slice(4, 5));
  }, delay);
}

function playMove(from, to, promo) {
  const boardEl = findBoardEl();
  if (!boardEl) return;
  const rect = boardEl.getBoundingClientRect();
  if (rect.width < 100) return;
  const sq = rect.width / 8;
  const center = (s) => {
    let file = s.charCodeAt(0) - 97;
    let rank = parseInt(s[1], 10) - 1;
    if (isFlipped(boardEl)) {
      file = 7 - file;
      rank = 7 - rank;
    }
    return { x: rect.left + (file + 0.5) * sq, y: rect.top + (7 - rank + 0.5) * sq };
  };
  const evOpts = (pt) => ({
    bubbles: true,
    cancelable: true,
    view: window,
    clientX: pt.x,
    clientY: pt.y,
    button: 0,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true
  });
  const tap = (pt) => {
    const el = document.elementFromPoint(pt.x, pt.y);
    if (!el) return;
    el.dispatchEvent(new PointerEvent('pointerdown', evOpts(pt)));
    el.dispatchEvent(new PointerEvent('pointerup', evOpts(pt)));
    el.dispatchEvent(new MouseEvent('mousedown', evOpts(pt)));
    el.dispatchEvent(new MouseEvent('mouseup', evOpts(pt)));
    el.dispatchEvent(new MouseEvent('click', evOpts(pt)));
  };
  tap(center(from));
  setTimeout(() => {
    tap(center(to));
    if (promo) {
      setTimeout(() => {
        const root = boardEl.shadowRoot || boardEl;
        const q = root.querySelector('.promotion-piece.q') || root.querySelector('[data-piece="q"]');
        if (q) {
          const r = q.getBoundingClientRect();
          tap({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
        }
      }, 150);
    }
  }, 120);
}

function scheduleRender(lines, fen) {
  clearTimeout(renderTimer);
  const delay = Math.max(0, (settings.showDelaySec | 0) * 1000);
  if (!delay) {
    renderResult(lines, fen);
    return;
  }
  dlog('показ стрелок через ' + Math.round(delay / 1000) + ' с');
  renderTimer = setTimeout(() => {
    renderTimer = null;
    renderResult(lines, fen);
  }, delay);
}

/* ------------------------------------------------------------------ */
/* Стрелки                                                             */
/* ------------------------------------------------------------------ */

const SVG_NS = 'http://www.w3.org/2000/svg';
let svgEl = null;
let badgeEl = null;
let barEl = null;
let barWhiteEl = null;
let barTextEl = null;
let lastRenderedFen = null;

function findBoardEl() {
  return document.querySelector('wc-chess-board') || document.querySelector('div.board');
}

const overlayEls = new Set();

function ensureOverlay() {
  const boardEl = findBoardEl();
  if (!boardEl) return null;
  if (svgEl && svgEl.isConnected && boardEl.contains(svgEl)) return boardEl;

  if (getComputedStyle(boardEl).position === 'static') {
    boardEl.style.position = 'relative';
  }

  svgEl = document.createElementNS(SVG_NS, 'svg');
  svgEl.setAttribute('class', 'coach-arrows');
  svgEl.setAttribute('viewBox', '0 0 100 100');
  svgEl.setAttribute('preserveAspectRatio', 'none');
  boardEl.appendChild(svgEl);

  badgeEl = document.createElement('div');
  badgeEl.className = 'coach-badge';
  badgeEl.textContent = 'Coach';
  boardEl.appendChild(badgeEl);

  barEl = document.createElement('div');
  barEl.className = 'coach-bar';
  barWhiteEl = document.createElement('div');
  barWhiteEl.className = 'coach-bar-white';
  barTextEl = document.createElement('div');
  barTextEl.className = 'coach-bar-text';
  barEl.appendChild(barWhiteEl);
  barEl.appendChild(barTextEl);
  boardEl.appendChild(barEl);

  overlayEls.clear();
  overlayEls.add(svgEl);
  overlayEls.add(badgeEl);
  overlayEls.add(barEl);

  return boardEl;
}

function isFlipped(boardEl) {
  if (pageFenFresh() && pageFen.playingAs) return pageFen.playingAs === 'b';
  return boardEl.classList.contains('flipped');
}

function squareToXY(sq, flipped) {
  let file = sq.charCodeAt(0) - 97;
  let rank = parseInt(sq[1], 10) - 1;
  if (flipped) {
    file = 7 - file;
    rank = 7 - rank;
  }
  return { x: (file + 0.5) * 12.5, y: (7 - rank + 0.5) * 12.5 };
}

function drawArrow(g, from, to, color, width, opacity, flipped, isBest) {
  const a = squareToXY(from, flipped);
  const b = squareToXY(to, flipped);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.5) return;
  const ux = dx / len;
  const uy = dy / len;
  const headLen = Math.max(width * 2.2, 4);
  const headHalf = headLen * 0.6;
  const tipX = b.x - ux * 3;
  const tipY = b.y - uy * 3;
  const baseX = tipX - ux * headLen;
  const baseY = tipY - uy * headLen;
  const nx = -uy;
  const ny = ux;
  const lineEndX = baseX - ux * width * 0.2;
  const lineEndY = baseY - uy * width * 0.2;

  const line = document.createElementNS(SVG_NS, 'line');
  line.setAttribute('x1', a.x);
  line.setAttribute('y1', a.y);
  line.setAttribute('x2', lineEndX);
  line.setAttribute('y2', lineEndY);
  line.setAttribute('stroke', color);
  line.setAttribute('stroke-width', width);
  line.setAttribute('stroke-linecap', 'round');
  line.setAttribute('opacity', opacity);
  if (!isBest) line.setAttribute('stroke-dasharray', `${width * 0.9} ${width * 1.1}`);
  g.appendChild(line);

  const p1 = `${tipX},${tipY}`;
  const p2 = `${baseX + nx * headHalf},${baseY + ny * headHalf}`;
  const p3 = `${baseX - nx * headHalf},${baseY - ny * headHalf}`;
  const head = document.createElementNS(SVG_NS, 'polygon');
  head.setAttribute('points', `${p1} ${p2} ${p3}`);
  head.setAttribute('fill', color);
  head.setAttribute('opacity', opacity);
  g.appendChild(head);
}

function scoreText(score) {
  if (!score) return '';
  if (score.type === 'mate') {
    const m = score.value;
    return (m > 0 ? 'M' + m : '-M' + Math.abs(m));
  }
  const v = (score.value / 100).toFixed(2);
  return score.value >= 0 ? '+' + v : v;
}

let gArrows = null;
let gBadges = null;
let arrowsKey = '';
let badgeEls = [];
let shownArrowKey = '';
let holdUntil = 0;

function arrowStyle(line, i, width) {
  const isBest = i === 0;
  const color = isBest
    ? settings.bestColor
    : (i === 1 ? settings.altColor : (settings.otherColor || settings.altColor));
  const w = isBest
    ? width * 1.1
    : Math.max(0.6, width * (1 - 0.08 * i));
  const op = Math.max(0.4, (settings.opacity / 100) * (isBest ? 1 : 0.9 - 0.07 * i));
  return { isBest, color, w, op };
}

function lineCenter(uci, flipped) {
  const a = squareToXY(uci.slice(0, 2), flipped);
  const b = squareToXY(uci.slice(2, 4), flipped);
  return { mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
}

function ensureArrowGroups() {
  if (gArrows && gArrows.isConnected && gBadges && gBadges.isConnected) return;
  svgEl.innerHTML = '';
  gArrows = document.createElementNS(SVG_NS, 'g');
  gBadges = document.createElementNS(SVG_NS, 'g');
  svgEl.appendChild(gArrows);
  svgEl.appendChild(gBadges);
  arrowsKey = '';
  badgeEls = [];
}

function updateBadges(metas) {
  if (!gBadges) return;
  while (badgeEls.length > metas.length) {
    const b = badgeEls.pop();
    if (b) b.g.remove();
  }
  metas.forEach((meta, idx) => {
    if (!meta || !meta.txt) {
      if (badgeEls[idx]) {
        badgeEls[idx].g.remove();
        badgeEls[idx] = undefined;
      }
      return;
    }
    let b = badgeEls[idx];
    if (!b) {
      const g = document.createElementNS(SVG_NS, 'g');
      const rect = document.createElementNS(SVG_NS, 'rect');
      const label = document.createElementNS(SVG_NS, 'text');
      label.setAttribute('text-anchor', 'middle');
      label.setAttribute('font-family', 'Segoe UI, sans-serif');
      label.setAttribute('font-weight', '700');
      g.appendChild(rect);
      g.appendChild(label);
      gBadges.appendChild(g);
      b = { g, rect, label };
      badgeEls[idx] = b;
    }
    const bh = meta.w * 3;
    const fs = bh * 0.58;
    const bw = Math.max(bh * 1.4, meta.txt.length * fs * 0.62 + bh * 0.5);
    b.rect.setAttribute('x', (meta.mx - bw / 2).toFixed(2));
    b.rect.setAttribute('y', (meta.my - bh / 2).toFixed(2));
    b.rect.setAttribute('width', bw.toFixed(2));
    b.rect.setAttribute('height', bh.toFixed(2));
    b.rect.setAttribute('rx', (bh / 2).toFixed(2));
    b.rect.setAttribute('fill', 'rgba(20, 20, 20, 0.85)');
    b.rect.setAttribute('stroke', meta.color);
    b.rect.setAttribute('stroke-width', Math.max(0.5, meta.w * 0.3).toFixed(2));
    b.label.setAttribute('x', meta.mx.toFixed(2));
    b.label.setAttribute('y', (meta.my + fs * 0.36).toFixed(2));
    b.label.setAttribute('font-size', fs.toFixed(2));
    b.label.setAttribute('fill', meta.color);
    if (b.label.textContent !== meta.txt) b.label.textContent = meta.txt;
  });
}

function renderResult(lines, fen) {
  const boardEl = ensureOverlay();
  if (!boardEl || !svgEl) return;
  ensureArrowGroups();

  if (!lines.length) {
    if (gArrows.childNodes.length) gArrows.innerHTML = '';
    if (gBadges.childNodes.length) gBadges.innerHTML = '';
    badgeEls = [];
    arrowsKey = '';
    updateBadge();
    return;
  }
  const flipped = isFlipped(boardEl);
  const width = Math.max(0.5, settings.thickness * 0.5);
  const ordered = lines.map((line, i) => ({ line, i })).sort((a, b) => (b.i === 0) - (a.i === 0));

  const items = ordered.map(({ line, i }) => {
    const st = arrowStyle(line, i, width);
    const { mx, my } = lineCenter(line.uci, flipped);
    return {
      line,
      i,
      ...st,
      mx,
      my,
      txt: line.score ? scoreText(line.score) : ''
    };
  });

  const newKey = items
    .map((it) => it.line.uci + ':' + it.color + ':' + it.w.toFixed(2) + ':' + it.op.toFixed(2) + ':' + (flipped ? 1 : 0))
    .join('|');
  if (newKey !== arrowsKey) {
    gArrows.innerHTML = '';
    items.forEach((it) => {
      drawArrow(gArrows, it.line.uci.slice(0, 2), it.line.uci.slice(2, 4), it.color, it.w, it.op.toFixed(2), flipped, it.isBest);
    });
    arrowsKey = newKey;
  }
  updateBadges(items);

  const key = lines.map((l) => l.uci).join(',');
  if (key !== shownArrowKey) {
    holdUntil = Date.now() + Math.max(0, settings.arrowHoldMs | 0);
    shownArrowKey = key;
  }

  if (settings.showEval) updateEvalBar(lines[0].score, fen, flipped);
  updateBadge();
}

function updateEvalBar(score, fen, flipped) {
  if (!barEl) return;
  if (!score) {
    barTextEl.textContent = '';
    return;
  }
  const turn = (fen && fen.split(' ')[1] === 'b') ? 'b' : 'w';
  let whiteScore;
  if (score.type === 'mate') {
    whiteScore = { type: 'mate', value: turn === 'w' ? score.value : -score.value };
  } else {
    whiteScore = { type: 'cp', value: turn === 'w' ? score.value : -score.value };
  }
  let pct;
  if (whiteScore.type === 'mate') {
    pct = whiteScore.value > 0 ? 100 : 0;
    barTextEl.textContent = '#' + Math.abs(whiteScore.value || 0);
  } else {
    const cp = Math.max(-1000, Math.min(1000, whiteScore.value));
    pct = 100 / (1 + Math.exp(-cp / 400));
    barTextEl.textContent = scoreText(whiteScore);
  }
  barWhiteEl.style.height = pct.toFixed(1) + '%';
  barEl.classList.toggle('flipped', !!flipped);
}

function clearArrows() {
  clearTimeout(renderTimer);
  renderTimer = null;
  if (svgEl) svgEl.innerHTML = '';
  gArrows = null;
  gBadges = null;
  badgeEls = [];
  arrowsKey = '';
  shownArrowKey = '';
  holdUntil = 0;
}

function updateBadge() {
  if (!badgeEl) return;
  const bot = isBotGame();
  const on = settings.enabled && bot;
  badgeEl.classList.toggle('on', on);
  badgeEl.textContent = on ? 'Coach: боты' : 'Coach: off';
  badgeEl.style.display = bot ? '' : 'none';
  if (barEl) {
    barEl.style.display = (on && settings.showEval) ? '' : 'none';
  }
}

/* ------------------------------------------------------------------ */
/* Наблюдение за страницей                                             */
/* ------------------------------------------------------------------ */

let observer = null;
let observedBoardEl = null;

function isOwnMutation(m) {
  let node = m.target;
  while (node) {
    if (overlayEls.has(node)) return true;
    node = node.parentNode;
  }
  return false;
}

function observeBoard(boardEl) {
  if (observer) {
    observer.disconnect();
    observer = null;
  }
  observedBoardEl = boardEl;
  observer = new MutationObserver((mutations) => {
    if (mutations.every(isOwnMutation)) return;
    if (boardEl.querySelector('.piece.dragging')) return;
    updateBoardState();
  });
  observer.observe(boardEl, { attributes: true, subtree: true, childList: true, attributeFilter: ['class', 'style'] });
  ensureOverlay();
  updateBoardState();
}

function ensureWatching() {
  const boardEl = findBoardEl();
  if (!boardEl) {
    if (observer) {
      observer.disconnect();
      observer = null;
      observedBoardEl = null;
      boardState = null;
      clearArrows();
    }
    return;
  }
  if (observer && observedBoardEl === boardEl && boardEl.contains(svgEl)) return;
  ensureInjector();
  observeBoard(boardEl);
}

setInterval(() => {
  if (!extValid()) return;
  ensureWatching();
  ensureInjector();
  if (
    settings.enabled &&
    isBotGame() &&
    pageFenFresh() &&
    lastRenderedFen !== pageFen.fen &&
    !renderTimer
  ) {
    scheduleAnalysis();
  }
}, 1500);
ensureWatching();
updateBadge();
