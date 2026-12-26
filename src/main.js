const {
  app, BrowserWindow, Menu, clipboard, desktopCapturer, ipcMain, powerSaveBlocker, screen, session,
} = require('electron');
const { randomInt } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const border = require('./border');
const input = require('./input');
const { Contacts } = require('./contacts');

// Un secondo profilo permette di aprire due istanze sullo stesso PC (test).
if (process.env.DEVISU_PROFILE) app.setPath('userData', path.resolve(process.env.DEVISU_PROFILE));
// Indirizzi locali reali invece dei nomi .local: necessari per collegarsi in LAN.
// Viaggiano solo nei messaggi cifrati e solo dopo che la richiesta è stata accettata.
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');

const DEFAULTS = {
  brokers: ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'],
  iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }],
};

let win = null;
let bar = null;
let hosting = null; // { name, control, live, voice }
let lastRemote = 0; // ultima volta che l'altro PC può aver premuto un pulsante
const PRESS_KEYS = new Set(['Enter', 'NumpadEnter', 'Space']);
let sharedDisplay = null;
let blocker = null;

function loadConfig() {
  const file = path.join(app.getPath('userData'), 'config.json');
  let cfg = {};
  if (fs.existsSync(file)) {
    try { cfg = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (e) {
      fs.copyFileSync(file, file + '.errato'); // non perdere una configurazione scritta a mano
      console.error('config.json non leggibile, copiato in config.json.errato:', e.message);
    }
  }
  if (!/^\d{9}$/.test(cfg.id || '')) {
    cfg.id = String(randomInt(100_000_000, 1_000_000_000));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
  }
  return { ...DEFAULTS, ...cfg };
}

function createWindow() {
  win = new BrowserWindow({
    width: 900, height: 620, minWidth: 760, minHeight: 560, title: 'Devisu', show: false,
    backgroundColor: '#0f4c5c',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, backgroundThrottling: false },
  });
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => { win = null; app.quit(); });
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
}

function updateArea() {
  const d = screen.getAllDisplays().find((x) => String(x.id) === sharedDisplay);
  input.setArea(d ? screen.dipToScreenRect(null, d.bounds) : null);
  border.show(hosting?.live && d ? d : null); // solo quando l'altro vede davvero
}

const showBar = () => { if (hosting) bar?.webContents.send('bar', hosting); };

function openBar() {
  const { workArea } = screen.getPrimaryDisplay();
  const width = 680, height = 48;
  const b = new BrowserWindow({
    width, height, x: Math.round(workArea.x + (workArea.width - width) / 2), y: workArea.y,
    frame: false, resizable: false, maximizable: false, minimizable: false, skipTaskbar: true,
    alwaysOnTop: true, show: false, title: 'Devisu', backgroundColor: '#f2a93b',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true },
  });
  bar = b;
  b.setAlwaysOnTop(true, 'screen-saver');
  // Niente condivisione senza barra: se qualcuno la chiude (Alt+F4, anche da remoto) la sessione finisce.
  b.on('closed', () => {
    if (bar !== b) return;
    stopHosting();
    win?.webContents.send('stop');
  });
  b.webContents.on('did-finish-load', showBar);
  b.once('ready-to-show', () => { if (bar === b) b.showInactive(); });
  b.loadFile(path.join(__dirname, 'ui', 'bar.html')).catch(() => {}); // interrotto dalla chiusura
}

function stopHosting() {
  input.releaseAll();
  hosting = null;
  sharedDisplay = null;
  updateArea();
  const b = bar;
  bar = null; // prima di destroy: così 'closed' sa che la chiusura è voluta
  b?.destroy();
  if (blocker !== null) powerSaveBlocker.stop(blocker);
  blocker = null;
}

// Solo la finestra principale può usare i comandi sensibili.
const fromMain = (e) => win && e.sender === win.webContents;
const handle = (name, fn) => ipcMain.handle(name, (e, ...a) => {
  if (!fromMain(e)) throw new Error('non consentito');
  return fn(...a);
});
const on = (name, fn) => ipcMain.on(name, (e, ...a) => { if (fromMain(e)) fn(...a); });

function wireIpc(config) {
  const contacts = new Contacts(path.join(app.getPath('userData'), 'rubrica.json'));
  handle('changelog', () => fs.promises.readFile(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8'));
  handle('contacts', () => contacts.list);
  handle('contact-save', (c) => contacts.save(c));
  handle('contact-remove', (id) => contacts.remove(id));
  handle('info', () => ({
    version: app.getVersion(), id: config.id, brokers: config.brokers, iceServers: config.iceServers,
    name: `${os.userInfo().username} su ${os.hostname()}`,
  }));
  handle('displays', () => {
    const primary = screen.getPrimaryDisplay().id;
    return screen.getAllDisplays()
      .sort((a, b) => (b.id === primary) - (a.id === primary))
      .map((d, i) => ({ id: String(d.id), label: `Schermo ${i + 1}` }));
  });
  handle('capture', async (displayId) => {
    if (!hosting) throw new Error('nessuna sessione');
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    const src = sources.find((s) => s.display_id === displayId) || (sources.length === 1 && sources[0]);
    if (!src) throw new Error('schermo non trovato');
    if (!hosting) throw new Error('sessione terminata');
    input.releaseAll();
    sharedDisplay = displayId;
    updateArea();
    return src.id;
  });
  handle('host-start', ({ name, control }) => {
    stopHosting();
    hosting = { name: String(name).slice(0, 80), control: control === true, live: false, voice: null };
    blocker = powerSaveBlocker.start('prevent-display-sleep');
    openBar();
    win.setAlwaysOnTop(false);
    win.flashFrame(false);
  });
  // La finestra si riduce solo a collegamento riuscito: prima deve poter mostrare un errore.
  on('host-connected', () => {
    if (!hosting || hosting.live) return;
    hosting.live = true;
    updateArea();
    showBar();
    win.minimize();
  });
  on('notice', () => { if (win.isMinimized()) win.restore(); win.show(); });
  on('host-stop', stopHosting);
  on('voice', (voice) => { if (hosting) { hosting.voice = voice; showBar(); } });
  on('input', (msg) => {
    if (!hosting?.control) return;
    if (msg[0] === 'b' || PRESS_KEYS.has(msg[1])) lastRemote = Date.now();
    input.handle(msg);
  });
  on('attention', (want) => {
    win.setAlwaysOnTop(!!want);
    win.flashFrame(!!want);
    if (want) { if (win.isMinimized()) win.restore(); win.show(); }
  });
  on('viewing', (yes) => { if (yes) win.maximize(); else win.unmaximize(); });
  on('copy', (text) => clipboard.writeText(String(text)));
  // Chi controlla il PC può cliccare anche sulla barra, ma da lì non deve accendere il microfono di chi condivide.
  ipcMain.on('bar-mic', (e) => {
    if (bar && e.sender === bar.webContents) win?.webContents.send('mic', Date.now() - lastRemote < 1000);
  });
  ipcMain.on('bar-stop', (e) => { if (bar && e.sender === bar.webContents) win?.webContents.send('stop'); });
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
  app.on('web-contents-created', (_, wc) => {
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  });
  app.on('will-quit', () => input.releaseAll());
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null); // niente scorciatoie locali: Ctrl+W, Ctrl+R... vanno all'altro PC
    const allowed = new Set(['media', 'display-capture', 'fullscreen', 'keyboardLock']);
    session.defaultSession.setPermissionRequestHandler((_, perm, cb) => cb(allowed.has(perm)));
    session.defaultSession.setPermissionCheckHandler((_, perm) => allowed.has(perm));
    for (const ev of ['display-metrics-changed', 'display-added', 'display-removed']) {
      screen.on(ev, () => {
        if (!hosting) return;
        updateArea();
        win?.webContents.send('displays-changed');
      });
    }
    wireIpc(loadConfig());
    createWindow();
  });
}
