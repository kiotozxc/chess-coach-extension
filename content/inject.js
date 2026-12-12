(() => {
  if (window.__chessCoachInjected) return;
  window.__chessCoachInjected = true;

  let lastFen = null;
  let lastSent = 0;

  function tick() {
    try {
      const el = document.querySelector('wc-chess-board') || document.querySelector('chess-board');
      const game = el && el.game;
      if (!game || typeof game.getFEN !== 'function') return;
      const fen = game.getFEN();
      if (!fen || typeof fen !== 'string' || fen.split(' ').length < 4) return;
      let playingAs = null;
      try { playingAs = game.getPlayingAs(); } catch (e) {}
      const now = Date.now();
      if (fen !== lastFen || now - lastSent > 2000) {
        lastFen = fen;
        lastSent = now;
        window.postMessage({ source: 'chess-coach-inject', fen, playingAs }, location.origin);
      }
    } catch (e) {}
  }

  setInterval(tick, 150);
  tick();
})();
