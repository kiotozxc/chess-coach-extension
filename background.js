const OFFSCREEN_URL = 'offscreen.html';

async function hasOffscreen() {
  if (!chrome.runtime.getContexts) return false;
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT']
  });
  return contexts.length > 0;
}

async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['WORKERS'],
    justification: 'Запуск локального шахматного движка Stockfish (WASM Worker) для анализа позиции.'
  });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'coach-live') {
    if (msg.tabId) {
      chrome.tabs.sendMessage(msg.tabId, { type: 'coach-live', fen: msg.fen, lines: msg.lines }).catch(() => {});
    }
    return false;
  }
  if (msg && msg.type === 'coach-inject') {
    const tabId = sender.tab && sender.tab.id;
    if (tabId) {
      chrome.scripting.executeScript({
        target: { tabId },
        files: ['content/inject.js'],
        world: 'MAIN'
      }).catch(() => {});
    }
    return false;
  }
  if (msg && (msg.type === 'coach-analyze' || msg.type === 'coach-status' || msg.type === 'coach-warmup' || msg.type === 'coach-idle')) {
    const tabId = sender.tab && sender.tab.id;
    ensureOffscreen()
      .then(() => chrome.runtime.sendMessage({ ...msg, from: 'background', tabId }))
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ error: String(err && err.message || err) }));
    return true;
  }
  return false;
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-coach') return;
  const { enabled } = await chrome.storage.sync.get({ enabled: true });
  await chrome.storage.sync.set({ enabled: !enabled });
});
