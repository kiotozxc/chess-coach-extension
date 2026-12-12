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

const $ = (id) => document.getElementById(id);

async function load() {
  const s = { ...DEFAULTS, ...(await chrome.storage.sync.get(DEFAULTS)) };
  $('enabled').checked = s.enabled;
  $('arrowCount').value = String(s.arrowCount);
  $('skill').value = s.skill;
  $('movetime').value = s.movetimeMs;
  $('showDelaySec').value = s.showDelaySec;
  $('thickness').value = s.thickness;
  $('opacity').value = s.opacity;
  $('bestColor').value = s.bestColor;
  $('altColor').value = s.altColor;
  $('otherColor').value = s.otherColor;
  $('showEval').checked = s.showEval;
  $('autoMove').checked = s.autoMove;
  $('autoMoveDelay').value = s.autoMoveDelayMs;
  $('liveUpdate').value = s.liveUpdateMs;
  $('arrowHold').value = s.arrowHoldMs;
  refreshLabels(s);
}

function refreshLabels(s) {
  $('skillVal').textContent = s.skill >= 20 ? '20 (макс)' : s.skill;
  $('movetimeVal').textContent = s.movetimeMs < 1000
    ? s.movetimeMs + ' мс'
    : (s.movetimeMs / 1000).toFixed(1).replace(/\.0$/, '') + ' с';
  $('showDelayVal').textContent = s.showDelaySec ? s.showDelaySec + ' с' : 'выкл';
  $('autoMoveDelayVal').textContent = s.autoMoveDelayMs
    ? (s.autoMoveDelayMs < 1000
      ? s.autoMoveDelayMs + ' мс'
      : (s.autoMoveDelayMs / 1000).toFixed(1).replace(/\.0$/, '') + ' с')
    : 'мгновенно';
  $('liveUpdateVal').textContent = s.liveUpdateMs + ' мс';
  $('arrowHoldVal').textContent = s.arrowHoldMs
    ? (s.arrowHoldMs < 1000
      ? s.arrowHoldMs + ' мс'
      : (s.arrowHoldMs / 1000).toFixed(1).replace(/\.0$/, '') + ' с')
    : 'выкл';
  $('thicknessVal').textContent = s.thickness;
  $('opacityVal').textContent = s.opacity + '%';
}

function save() {
  const s = {
    enabled: $('enabled').checked,
    arrowCount: parseInt($('arrowCount').value, 10),
    skill: parseInt($('skill').value, 10),
    movetimeMs: parseInt($('movetime').value, 10),
    showDelaySec: parseInt($('showDelaySec').value, 10),
    thickness: parseInt($('thickness').value, 10),
    opacity: parseInt($('opacity').value, 10),
    bestColor: $('bestColor').value,
    altColor: $('altColor').value,
    otherColor: $('otherColor').value,
    showEval: $('showEval').checked,
    autoMove: $('autoMove').checked,
    autoMoveDelayMs: parseInt($('autoMoveDelay').value, 10),
    liveUpdateMs: parseInt($('liveUpdate').value, 10),
    arrowHoldMs: parseInt($('arrowHold').value, 10)
  };
  refreshLabels(s);
  chrome.storage.sync.set(s);
}

for (const id of ['enabled', 'arrowCount', 'skill', 'movetime', 'showDelaySec', 'liveUpdate', 'arrowHold', 'thickness', 'opacity', 'bestColor', 'altColor', 'otherColor', 'showEval', 'autoMove', 'autoMoveDelay']) {
  $(id).addEventListener('input', save);
  $(id).addEventListener('change', save);
}

$('openDiag').addEventListener('click', () => {
  chrome.windows.create({
    url: 'diag.html',
    type: 'popup',
    width: 480,
    height: 620
  });
});

$('openWindow').addEventListener('click', () => {
  chrome.windows.create({
    url: chrome.runtime.getURL('popup.html'),
    type: 'popup',
    width: 340,
    height: 780
  });
});

/* ------------------------------------------------------------------ */
/* Диагностика                                                         */
/* ------------------------------------------------------------------ */

function setLine(id, text, cls) {
  const el = $(id);
  el.textContent = text;
  el.className = 'line' + (cls ? ' ' + cls : '');
}

let engineLogShown = '';

async function refreshEngineStatus() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'coach-status' });
    if (res && res.error) {
      setLine('diagEngine', 'Движок: ошибка — ' + res.error, 'bad');
    } else if (res && res.ready) {
      setLine('diagEngine', 'Движок Stockfish 19 (lite): готов ✓', 'ok');
    } else if (res) {
      setLine('diagEngine', 'Движок: запускается…');
    } else {
      setLine('diagEngine', 'Движок: ещё не запущен (запустится при первом ходе)');
    }
    if (res && res.log && res.log.length) {
      const txt = res.log.map((l) => l.t + ' ' + l.msg).join('\n');
      if (txt !== engineLogShown) {
        engineLogShown = txt;
        $('diagEngineLog').textContent = txt;
        $('diagEngineLog').scrollTop = $('diagEngineLog').scrollHeight;
      }
    }
    return res;
  } catch (e) {
    setLine('diagEngine', 'Движок: недоступен — ' + e.message, 'bad');
    return null;
  }
}

async function refreshPageStatus() {
  let tab;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch (e) {
    setLine('diagPage', 'Страница: вкладка недоступна', 'bad');
    return;
  }
  if (!tab || !tab.url || !tab.url.includes('chess.com')) {
    setLine('diagPage', 'Страница: не chess.com (открой вкладку с игрой)');
    return;
  }
  try {
    const res = await chrome.tabs.sendMessage(tab.id, { type: 'coach-debug' });
    const gate = res.botGame ? 'игра с ботом ✓' : 'НЕ бот-игра — тренер отключён';
    setLine('diagPage',
      'Страница: ' + gate +
      ' | доска: ' + (res.boardFound ? 'найдена ✓' : 'не найдена ✗') +
      ' | фигур: ' + res.pieces + ' (' + (res.fenSource || '?') + ')' +
      ' | вкл: ' + (res.enabled ? 'да' : 'нет'),
      res.botGame && res.boardFound ? 'ok' : '');
    const log = (res.log || []).map((l) => l.t + ' ' + l.msg).join('\n');
    $('diagLog').textContent = log || 'лог пуст';
    $('diagLog').scrollTop = $('diagLog').scrollHeight;
  } catch (e) {
    setLine('diagPage', 'Страница: content-скрипт не отвечает — обнови вкладку', 'bad');
  }
}

async function refreshDiag() {
  await Promise.all([refreshEngineStatus(), refreshPageStatus()]);
}

$('testEngine').addEventListener('click', async () => {
  setLine('diagEngine', 'Тест: анализ стартовой позиции (0.3 с)…');
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'coach-analyze',
      fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      movetime: 300,
      multipv: 1
    });
    if (res && res.error) {
      setLine('diagEngine', 'Тест: ОШИБКА — ' + res.error, 'bad');
    } else if (res && res.lines && res.lines.length) {
      setLine('diagEngine', 'Тест: OK ✓ — лучший ход ' + res.lines[0].uci, 'ok');
    } else {
      setLine('diagEngine', 'Тест: ответ без ходов — ' + JSON.stringify(res), 'bad');
    }
  } catch (e) {
    setLine('diagEngine', 'Тест: недоступен — ' + e.message, 'bad');
  }
});

setInterval(refreshDiag, 1000);
refreshDiag();
load();
