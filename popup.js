'use strict';

const DEFAULTS = {
  enabled: true,
  arrowCount: 1,
  movetimeMs: 600,
  bestColor: '#81b64c',
  altColor: '#f7c631',
  thickness: 8,
  opacity: 90,
  showEval: true
};

const $ = (id) => document.getElementById(id);

async function load() {
  const s = { ...DEFAULTS, ...(await chrome.storage.sync.get(DEFAULTS)) };
  $('enabled').checked = s.enabled;
  $('arrowCount').value = String(s.arrowCount);
  $('movetime').value = s.movetimeMs;
  $('thickness').value = s.thickness;
  $('opacity').value = s.opacity;
  $('bestColor').value = s.bestColor;
  $('altColor').value = s.altColor;
  $('showEval').checked = s.showEval;
  refreshLabels(s);
}

function refreshLabels(s) {
  $('movetimeVal').textContent = (s.movetimeMs / 1000).toFixed(1) + ' с';
  $('thicknessVal').textContent = s.thickness;
  $('opacityVal').textContent = s.opacity + '%';
}

function save() {
  const s = {
    enabled: $('enabled').checked,
    arrowCount: parseInt($('arrowCount').value, 10),
    movetimeMs: parseInt($('movetime').value, 10),
    thickness: parseInt($('thickness').value, 10),
    opacity: parseInt($('opacity').value, 10),
    bestColor: $('bestColor').value,
    altColor: $('altColor').value,
    showEval: $('showEval').checked
  };
  refreshLabels(s);
  chrome.storage.sync.set(s);
}

for (const id of ['enabled', 'arrowCount', 'movetime', 'thickness', 'opacity', 'bestColor', 'altColor', 'showEval']) {
  $(id).addEventListener('input', save);
  $(id).addEventListener('change', save);
}

chrome.runtime.sendMessage({ type: 'coach-status' }).then((res) => {
  const el = $('engineStatus');
  if (res && res.error) {
    el.textContent = 'Движок: ошибка — ' + res.error;
  } else if (!res) {
    el.textContent = 'Движок: ещё не запущен (запустится при первом ходе)';
  } else {
    el.textContent = 'Движок Stockfish 19 (lite): ' + (res.ready ? 'готов' : 'загружается…');
  }
}).catch(() => {
  $('engineStatus').textContent = 'Движок: недоступен';
});

load();
