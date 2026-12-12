'use strict';

const $ = (id) => document.getElementById(id);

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
      setLine('diagEngine', 'Движок Stockfish 19 (lite): готов \u2713' + (res.analyzing ? ' (считает…)' : ''), 'ok');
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
  } catch (e) {
    setLine('diagEngine', 'Движок: недоступен — ' + e.message, 'bad');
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
    $('diagLog').textContent = 'лог пуст';
    return;
  }
  try {
    const res = await chrome.tabs.sendMessage(tab.id, { type: 'coach-debug' });
    const gate = res.botGame ? 'игра с ботом \u2713' : 'НЕ бот-игра — тренер отключён';
    setLine('diagPage',
      'Страница: ' + gate +
      ' | доска: ' + (res.boardFound ? 'найдена \u2713' : 'не найдена \u2717') +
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
      setLine('diagEngine', 'Тест: OK \u2713 — лучший ход ' + res.lines[0].uci, 'ok');
    } else {
      setLine('diagEngine', 'Тест: ответ без ходов — ' + JSON.stringify(res), 'bad');
    }
  } catch (e) {
    setLine('diagEngine', 'Тест: недоступен — ' + e.message, 'bad');
  }
});

$('closeBtn').addEventListener('click', () => window.close());

setInterval(refreshDiag, 1000);
refreshDiag();
