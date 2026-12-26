// Bordo ambra attorno allo schermo condiviso. Quattro strisce e non una finestra trasparente a tutto schermo,
// che Windows scambierebbe per un'app a schermo intero. Nessuna pagina dentro: basta il colore di sfondo.
const { BaseWindow, screen } = require('electron');
const koffi = require('koffi');

const SetWindowPos = koffi.load('user32.dll')
  .func('bool __stdcall SetWindowPos(intptr_t h, intptr_t after, int x, int y, int w, int h2, uint32 flags)');
const FLAGS = 0x0004 | 0x0010 | 0x0400; // NOZORDER, NOACTIVATE, NOSENDCHANGING

const THICKNESS = 6;
let strips = [];
let current = '';

function edges({ x, y, width, height }, t) {
  return [
    { x, y, width, height: t },
    { x, y: y + height - t, width, height: t },
    { x, y: y + t, width: t, height: height - 2 * t },
    { x: x + width - t, y: y + t, width: t, height: height - 2 * t },
  ];
}

function strip(display, r) {
  const w = new BaseWindow({
    x: display.bounds.x, y: display.bounds.y, width: 50, height: 50, frame: false, thickFrame: false,
    hasShadow: false, roundedCorners: false, resizable: false, movable: false, minimizable: false, maximizable: false,
    focusable: false, skipTaskbar: true, show: false, title: 'Devisu bordo', backgroundColor: '#f2a93b',
  });
  w.setAlwaysOnTop(true, 'screen-saver');
  w.setIgnoreMouseEvents(true); // i clic, anche quelli da remoto, vanno a ciò che sta sotto
  w.setContentProtection(true); // chi guarda non lo vede
  // Windows impone a ogni finestra una misura minima ben più spessa del bordo: NOSENDCHANGING la evita.
  SetWindowPos(w.getNativeWindowHandle().readBigInt64LE(), 0, r.x, r.y, r.width, r.height, FLAGS);
  w.showInactive();
  return w;
}

// `display` è lo schermo da segnalare, oppure null per togliere il bordo.
function show(display) {
  const key = display ? JSON.stringify([display.id, display.bounds, display.scaleFactor]) : '';
  if (key === current) return;
  current = key;
  for (const w of strips) if (!w.isDestroyed()) w.destroy();
  strips = display
    ? edges(screen.dipToScreenRect(null, display.bounds), Math.round(THICKNESS * display.scaleFactor)).map((r) => strip(display, r))
    : [];
}

module.exports = { show };
