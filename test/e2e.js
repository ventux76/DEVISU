// Prova completa con due istanze vere su questo PC, attraverso i broker pubblici.
// Muove il puntatore per un istante e poi lo rimette dov'era. Uso: npm test [-- exe]
// Le parti sono indipendenti e girano in parallelo, ognuna con le sue istanze. Solo 'sessione' muove il puntatore.
// Una parte sola: E2E_PART=visione node test/e2e.js
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const koffi = require('koffi');

const user32 = koffi.load('user32.dll');
const POINT = koffi.struct('POINT', { x: 'int32', y: 'int32' });
const GetCursorPos = user32.func('bool __stdcall GetCursorPos(_Out_ POINT *p)');
const SetCursorPos = user32.func('bool __stdcall SetCursorPos(int x, int y)');
user32.func('bool __stdcall SetProcessDpiAwarenessContext(intptr_t ctx)')(-4); // pixel fisici, come l'app
const cursor = () => { const p = {}; GetCursorPos(p); return p; };

// Una finestra di Devisu di quel processo è ridotta a icona?
const FindWindowEx = user32.func('intptr_t __stdcall FindWindowExW(intptr_t parent, intptr_t after, str16 cls, str16 title)');
const GetWindowThreadProcessId = user32.func('uint32 __stdcall GetWindowThreadProcessId(intptr_t h, _Out_ uint32 *pid)');
const IsIconic = user32.func('bool __stdcall IsIconic(intptr_t h)');
function minimized(pid) {
  for (let h = 0; (h = FindWindowEx(0, h, null, 'Devisu'));) {
    const owner = [0];
    GetWindowThreadProcessId(h, owner);
    if (owner[0] === pid && IsIconic(h)) return true;
  }
  return false;
}

// Le strisce del bordo di quel processo, come le vede Windows.
const RECT = koffi.struct('RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
const GetWindowRect = user32.func('bool __stdcall GetWindowRect(intptr_t h, _Out_ RECT *r)');
const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(intptr_t h)');
const GetWindowLong = user32.func('int32 __stdcall GetWindowLongW(intptr_t h, int index)');
const GetWindowDisplayAffinity = user32.func('bool __stdcall GetWindowDisplayAffinity(intptr_t h, _Out_ uint32 *affinity)');
function borders(pid) {
  const found = [];
  for (let h = 0; (h = FindWindowEx(0, h, null, 'Devisu bordo'));) {
    const owner = [0], affinity = [0], r = {};
    GetWindowThreadProcessId(h, owner);
    if (owner[0] !== pid) continue;
    GetWindowRect(h, r);
    GetWindowDisplayAffinity(h, affinity);
    found.push({ rect: [r.left, r.top, r.right, r.bottom], visible: IsWindowVisible(h),
      hidden: affinity[0] === 0x11, through: (GetWindowLong(h, -20) & 0x20) !== 0 }); // WDA_EXCLUDEFROMCAPTURE, WS_EX_TRANSPARENT
  }
  return found;
}

const PART = process.env.E2E_PART;
const exe = process.argv[2] || require('electron');
const args = process.argv[2] ? [] : [path.join(__dirname, '..')];
const root = PART && fs.mkdtempSync(path.join(os.tmpdir(), 'devisu-e2e-'));
const shots = process.env.SHOTS;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const procs = [];
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok    ' : 'ERRORE'} ${name} ${extra}`); };

async function until(fn, ms = 15000, what = '') {
  const t = Date.now();
  for (;;) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v;
    if (Date.now() - t > ms) throw new Error('tempo scaduto: ' + what);
    await sleep(100);
  }
}

async function attach(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, ko) => { ws.onopen = ok; ws.onerror = ko; });
  let n = 0;
  const wait = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) { wait.get(m.id)(m); wait.delete(m.id); }
    else if (m.method === 'Runtime.exceptionThrown') console.log('  eccezione:', m.params.exceptionDetails.exception?.description);
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type !== 'log') console.log('  console:', ...m.params.args.map((a) => a.value || a.description));
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') console.log('  log:', m.params.entry.text);
  };
  const cdp = (method, params = {}) => new Promise((ok) => { wait.set(++n, ok); ws.send(JSON.stringify({ id: n, method, params })); });
  await cdp('Runtime.enable');
  await cdp('Log.enable');
  const js = async (expression) => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description);
    return r.result.result.value;
  };
  const shot = async (name) => {
    if (!shots) return;
    const r = await cdp('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, name + '.png'), Buffer.from(r.result.data, 'base64'));
  };
  return {
    cdp, js, shot,
    text: (id) => js(`document.getElementById('${id}').textContent`),
    shown: (id) => js(`document.getElementById('${id}').getClientRects().length > 0`),
    click: (id) => js(`document.getElementById('${id}').click()`),
  };
}

async function start(name, port, extra = []) {
  const p = spawn(exe, [...extra, ...args, `--remote-debugging-port=${port}`], {
    env: { ...process.env, DEVISU_PROFILE: path.join(root, name) }, stdio: ['ignore', 'ignore', 'pipe'],
  });
  p.stderr.on('data', (d) => { if (/Error|errato/.test(d)) console.log(`  [${name}]`, String(d).trim()); });
  procs.push(p);
  const targets = () => fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json());
  const page = await until(async () => (await targets()).find((t) => t.url.endsWith('index.html')), 40000, 'avvio ' + name);
  const c = await attach(page);
  c.targets = targets;
  c.pid = p.pid;
  await until(async () => (await c.text('net')).startsWith('Pronto'), 20000, 'rete ' + name);
  return c;
}

async function dial(viewer, number) {
  await viewer.js(`document.getElementById('peer-id').value = '${number}'; document.getElementById('call').requestSubmit()`);
}

async function addContact(c, number, name) {
  await c.js(`document.getElementById('peer-id').value = '${number}'`);
  await c.click('save');
  await c.js(`document.getElementById('edit-name').value = ${JSON.stringify(name)}; document.getElementById('edit').requestSubmit()`);
  await until(() => c.shown('contacts'), 5000, 'rubrica');
}

// Chi chiama conferma il codice, poi chi condivide può accettare.
async function confirm(host, viewer) {
  await until(() => host.shown('mine-ask'), 15000, 'richiesta');
  await until(() => viewer.shown('match'), 8000, 'codice');
  await viewer.click('match');
  await until(() => host.js(`!document.getElementById('accept').disabled`), 8000, 'conferma');
}

async function richiesta() {
  const [host, viewer] = await Promise.all([start('host', 9411), start('viewer', 9412)]);
  const number = (await host.text('my-id')).replace(/ /g, '');
  check('numero di 9 cifre', /^\d{9}$/.test(number));
  await host.shot('home');

  const { version } = require('../package.json');
  check('versione visibile', await host.shown('version') && (await host.text('version')) === `Versione ${version}`, await host.text('version'));
  await host.click('version');
  await until(() => host.shown('news'), 5000, 'novità');
  const news = await host.js(`[...document.querySelectorAll('#news-text h3')].map((x) => x.textContent)`);
  check('novità: prima la versione corrente', news[0].startsWith(version) && news.length > 1, JSON.stringify(news));
  await host.shot('novita');

  // La prima chiamata parte dalla rubrica. Il nome non deve diventare HTML.
  const nick = 'PC <b>Mario</b>';
  await addContact(viewer, number, nick);
  const row = () => viewer.js(`[...document.querySelectorAll('#contacts li')].map((li) => [...li.querySelectorAll('.call span')].map((x) => x.textContent))`);
  check('numero salvato in rubrica', JSON.stringify(await row()) === JSON.stringify([[nick, number.replace(/(\d{3})(?=\d)/g, '$1 ')]]), JSON.stringify(await row()));
  await viewer.shot('rubrica');
  await viewer.click('save');
  check('un numero già salvato si apre in modifica', await viewer.shown('edit-remove'));
  await viewer.shot('rubrica-modifica');
  await viewer.click('edit-cancel');
  await viewer.js(`document.querySelector('#contacts .call').click()`);
  check('chiamata con il nome della rubrica', (await viewer.text('calling-title')).includes(nick), await viewer.text('calling-title'));
  await until(() => host.shown('mine-ask'), 15000, 'richiesta');
  check('la richiesta chiude le novità', !(await host.shown('news')));
  const [a, b] = [await host.text('ask-code'), await viewer.text('calling-code')];
  check('codici di conferma uguali', a === b && /^\d{3} \d{3}$/.test(a));
  check('il fuoco è su Rifiuta', await host.js('document.activeElement.id') === 'reject');
  await Promise.all([host.shot('richiesta'), viewer.shot('attesa')]);
  check('prima della conferma: niente nome e Accetta spento',
    (await host.text('ask-title')).startsWith('Qualcuno') && await host.js(`document.getElementById('accept').disabled`));
  await confirm(host, viewer);
  check('dopo la conferma: nome visibile', !(await host.text('ask-title')).startsWith('Qualcuno'), await host.text('ask-title'));
  await Promise.all([host.shot('confermata'), viewer.shot('confermata-attesa')]);
  await host.click('reject');
  await until(async () => (await viewer.text('error')).includes('rifiutata'), 8000, 'rifiuto');
  check('rifiuto comunicato', true);

  await sleep(1600); // oltre l'intervallo minimo, ma dentro la pausa dopo un rifiuto
  await dial(viewer, number);
  await until(async () => (await viewer.text('error')).includes('occupato'), 8000, 'pausa');
  check('pausa dopo un rifiuto', !(await host.shown('mine-ask')), await host.text('net'));
  await host.shot('pausa');

  await host.click('receive');
  await dial(viewer, number);
  await until(async () => (await viewer.text('error')).startsWith('Nessuna risposta'), 13000, 'non ricevere');
  check('richieste spente: nessuna risposta', !(await host.shown('mine-ask')), await host.text('net'));
  await host.click('receive');
  await dial(viewer, number);
  await until(() => host.shown('mine-ask'), 15000, 'riaccese');
  check('riaccendere toglie la pausa', true);
  await viewer.click('cancel');
  await until(() => host.shown('mine-idle'), 8000, 'annullata');

  await dial(viewer, number === '100000001' ? '100000002' : '100000001');
  await until(async () => (await viewer.text('error')).startsWith('Nessuna risposta'), 13000, 'numero assente');
  check('numero assente segnalato', true);

  await viewer.js(`document.querySelector('#contacts .link').click()`);
  await viewer.click('edit-remove');
  check('eliminare chiede conferma', await viewer.shown('edit') && (await row()).length === 1, await viewer.text('edit-remove'));
  await viewer.click('edit-remove');
  await until(() => viewer.shown('call'), 5000, 'voce eliminata');
  check('voce eliminata dalla rubrica', (await row()).length === 0 && (await viewer.js('window.devisu.contacts()')).length === 0);
}

// Un impostore risponde al posto dell'altro PC: finché il codice non è confermato non deve ricevere nulla.
async function impostore() {
  globalThis.window = { mqtt: require('mqtt') };
  const { Signal, Handshake, hostTopic, viewerTopic } = await import('../src/ui/link.js');
  const viewer = await start('viewer', 9432);
  const brokers = await viewer.js('window.devisu.info().then((i) => i.brokers)');
  const name = await viewer.js('window.devisu.info().then((i) => i.name)');
  await viewer.js(`(() => { const R = RTCPeerConnection; window.peers = 0;
    window.RTCPeerConnection = function (c) { window.peers++; return new R(c); }; })()`);
  // Un'offerta vera, così il rifiuto non dipende da un SDP sbagliato.
  const sdp = await viewer.js(`(async () => { const pc = new RTCPeerConnection(); pc.createDataChannel('x');
    const o = await pc.createOffer(); pc.close(); window.peers = 0; return o.sdp; })()`);

  const signal = new Signal(brokers, () => {});
  const number = String(100_000_000 + Math.floor(Math.random() * 900_000_000));
  const received = [];
  let sid, commit, box, hs;
  await signal.listen(hostTopic(number), async (msg) => {
    if (msg.t === 'req') {
      ({ sid, commit } = msg);
      hs = await Handshake.create();
      signal.send(viewerTopic(sid), { t: 'chal', pub: hs.pubText, nonce: hs.nonceText });
    } else if (msg.t === 'reveal') {
      const done = await hs.finish('host', msg.pub, msg.nonce, commit);
      received.push(await done.box.open(msg));
      signal.send(viewerTopic(sid), { t: 'box', sid, ...(await done.box.seal({ k: 'offer', sdp, name: 'Impostore', control: true })) });
      box = done.box;
    } else if (msg.t === 'box' && box) received.push(await box.open(msg));
  });
  await dial(viewer, number);
  await until(() => box, 15000, 'impostore contattato');
  await sleep(3000);
  check('impostore: nessun nome', received.length > 0 && !JSON.stringify(received).includes(JSON.stringify(name).slice(1, -1)), JSON.stringify(received));
  check('impostore: nessuna risposta né indirizzo IP', !received.some((m) => ['answer', 'ice', 'confirm'].includes(m?.k)));
  check('impostore: collegamento mai avviato', await viewer.js('window.peers') === 0 && !(await viewer.shown('video')));
  check('chi chiama vede il codice da confrontare', await viewer.shown('match'));
  await viewer.click('cancel');
  await until(() => received.some((m) => m?.k === 'bye'), 8000, 'annullamento');
  check('annullando arriva solo la chiusura', received.at(-1).k === 'bye');
  for (const c of signal.clients) c.end(true);
}

// Un estraneo lascia a metà le sue richieste: il PC deve restare libero, in entrata e in uscita.
async function disturbo() {
  globalThis.window = { mqtt: require('mqtt') };
  const { Signal, Handshake, newSid, hostTopic, viewerTopic } = await import('../src/ui/link.js');
  const [host, viewer] = await Promise.all([start('host', 9451), start('viewer', 9452)]);
  const [number, other] = (await Promise.all([host.text('my-id'), viewer.text('my-id')])).map((x) => x.replace(/ /g, ''));
  const signal = new Signal(await host.js('window.devisu.info().then((i) => i.brokers)'), () => {});

  // Manda una richiesta e si ferma dopo la risposta. `reveal` completa lo scambio.
  const halfOpen = async () => {
    const sid = newSid();
    const hs = await Handshake.create();
    const x = { got: [] };
    let chal;
    await signal.listen(viewerTopic(sid), async (msg) => {
      if (msg.t === 'chal') chal = msg;
      else if (msg.t === 'box' && x.box) x.got.push(await x.box.open(msg));
    });
    signal.send(hostTopic(number), { t: 'req', sid, commit: await hs.commit() });
    await until(() => chal, 8000, 'risposta all\'estraneo');
    x.reveal = async () => {
      ({ box: x.box } = await hs.finish('viewer', chal.pub, chal.nonce));
      signal.send(hostTopic(number), { t: 'reveal', sid, pub: hs.pubText, nonce: hs.nonceText, ...(await x.box.seal({ k: 'hello' })) });
    };
    return x;
  };

  await halfOpen();
  check('richiesta a metà: si può ancora chiamare', await host.js(`!document.getElementById('connect').disabled`));
  await dial(host, other);
  check('la chiamata in uscita arriva', await until(() => viewer.shown('mine-ask'), 8000, 'chiamata in uscita').catch(() => false));
  await host.click('cancel');
  await until(() => host.js(`!document.getElementById('connect').disabled`), 12000, 'host libero');

  await sleep(1600);
  const stranger = await halfOpen();
  await sleep(1600);
  await dial(viewer, number);
  check('una seconda richiesta arriva lo stesso', await until(() => host.shown('mine-ask'), 8000, 'chiamata in entrata').catch(() => false), await viewer.text('error'));
  const code = await host.text('ask-code');
  await stranger.reveal();
  await until(() => stranger.got.length, 8000, 'risposta al ritardatario').catch(() => {});
  check('chi completa in ritardo viene congedato', stranger.got[0]?.k === 'bye', JSON.stringify(stranger.got));
  check('e non sostituisce la richiesta in corso', code !== '' && await host.text('ask-code') === code && await viewer.text('calling-code') === code);
  for (const c of signal.clients) c.end(true);
}

// Sessioni in sola visione: errori, barra e monitor, senza toccare il puntatore.
async function visione() {
  const [host, viewer] = await Promise.all([start('host', 9441, ['--inspect=9443']), start('viewer', 9442)]);
  const number = (await host.text('my-id')).replace(/ /g, '');
  const accept = async () => {
    await sleep(1600);
    await dial(viewer, number);
    await confirm(host, viewer);
    await host.js(`document.getElementById('ask-control').checked = false`);
    await host.click('accept');
  };
  const hasBar = async () => (await host.targets()).some((t) => t.url.includes('bar.html'));

  // Senza relay e con soli candidati relay il collegamento non può riuscire.
  for (const c of [host, viewer]) {
    await c.js(`(() => { const R = RTCPeerConnection; window.R = R;
      window.RTCPeerConnection = function (c) { return new R({ ...c, iceServers: [], iceTransportPolicy: 'relay' }); }; })()`);
  }
  await accept();
  await until(hasBar, 8000, 'barra');
  await sleep(1000);
  check('durante il tentativo la finestra resta aperta', !minimized(host.pid) && await host.shown('mine-live'), await host.text('live-title'));
  await host.shot('tentativo');
  await until(async () => (await host.text('error')).length > 0, 30000, 'errore a chi condivide');
  check('errore visibile a chi condivide', !minimized(host.pid) && await host.shown('error'), await host.text('error'));
  check('nessun bordo senza collegamento', borders(host.pid).length === 0);
  check('barra chiusa dopo l\'errore', !(await hasBar()));
  for (const c of [host, viewer]) await c.js('window.RTCPeerConnection = window.R; 0');

  await host.js(`(() => { const m = navigator.mediaDevices, g = m.getUserMedia.bind(m); window.tracks = [];
    m.getUserMedia = async (c) => { const st = await g(c); window.tracks.push(st.getVideoTracks()[0]); return st; }; })()`);
  await addContact(viewer, number, 'PC ufficio');
  await accept();
  await until(() => viewer.js(`document.getElementById('video').videoWidth`), 25000, 'video');
  await until(() => minimized(host.pid), 5000, 'finestra ridotta');
  check('collegati: finestra ridotta a icona', true, await host.text('live-title'));
  check('nome della rubrica durante la sessione', (await viewer.text('viewer-name')).startsWith('PC ufficio · '), await viewer.text('viewer-name'));

  // Il bordo segna lo schermo condiviso, lascia passare i clic ed è escluso dalla cattura.
  const strips = borders(host.pid);
  const thin = ({ rect: [l, t, r, b] }) => Math.min(r - l, b - t) <= 24;
  check('bordo attorno allo schermo condiviso', strips.length === 4 && strips.every((b) => b.visible && b.hidden && b.through && thin(b)), JSON.stringify(strips));
  const second = await viewer.js(`(() => { const o = document.getElementById('screens'); if (o.options.length < 2) return false;
    o.selectedIndex = 1; o.dispatchEvent(new Event('change')); return true; })()`);
  if (second) {
    const moved = await until(() => { const now = borders(host.pid); return now.length === 4 && now[0].rect.join() !== strips[0].rect.join() && now; }, 8000, 'bordo spostato').catch(() => null);
    check('il bordo segue il cambio di schermo', !!moved && moved.every((b) => b.visible && b.hidden && b.through && thin(b)), JSON.stringify(moved));
    await viewer.js(`(() => { const o = document.getElementById('screens'); o.selectedIndex = 0; o.dispatchEvent(new Event('change')); })()`);
    await until(() => { const now = borders(host.pid); return now.length === 4 && now.some((b) => b.rect.join() === strips[0].rect.join()); }, 8000, 'ritorno al primo schermo');
    await host.js('window.tracks = tracks.slice(-1); 0');
  }

  // Cattura interrotta da sola: si riprende.
  await sleep(2200);
  await host.js(`tracks[0].stop(); tracks[0].dispatchEvent(new Event('ended')); 0`);
  await until(() => host.js('tracks.length === 2 && tracks[1].readyState === "live"'), 8000, 'nuova cattura');
  check('cattura ripresa dopo un\'interruzione', await viewer.shown('video'));

  // Monitor aggiunto e tolto, simulato nel processo principale.
  const [node] = await fetch('http://127.0.0.1:9443/json').then((r) => r.json());
  const main = await attach(node);
  const inMain = (code) => main.cdp('Runtime.evaluate', { includeCommandLineAPI: true, returnByValue: true,
    expression: `{ const { screen } = process.mainModule.require('electron'); ${code} }` });
  const count = () => viewer.js(`document.getElementById('screens').options.length`);
  const real = await count();
  await inMain(`globalThis.realDisplays = screen.getAllDisplays; const all = screen.getAllDisplays();
    screen.getAllDisplays = () => [...all, { ...all[0], id: 999 }]; screen.emit('display-added');`);
  await until(async () => await count() === real + 1, 5000, 'monitor aggiunto');
  check('monitor aggiunto durante la sessione', await viewer.shown('screens'));
  await inMain(`screen.getAllDisplays = globalThis.realDisplays; screen.emit('display-removed');`);
  await until(async () => await count() === real, 5000, 'monitor tolto');
  check('monitor tolto durante la sessione', await viewer.shown('video'));

  // Chiudere la barra (come con Alt+F4) deve fermare tutto.
  const bar = await attach((await host.targets()).find((t) => t.url.includes('bar.html')));
  await bar.shot('barra');
  await bar.js('setTimeout(() => window.close(), 50); 0');
  await until(() => viewer.shown('call'), 8000, 'fine per chi guarda');
  await until(() => host.shown('mine-idle'), 8000, 'fine per chi condivide');
  check('bordo tolto a fine condivisione', borders(host.pid).length === 0);
  check('chiudere la barra ferma la condivisione', await host.js('tracks.every((t) => t.readyState === "ended")'));
}

// Voce nei due sensi, con il microfono finto di Chromium e le casse mute: quello vero non viene mai aperto.
async function voce() {
  const flags = ['--use-fake-device-for-media-stream', '--mute-audio'];
  const [host, viewer] = await Promise.all([start('host', 9461, flags), start('viewer', 9462, flags)]);
  const number = (await host.text('my-id')).replace(/ /g, '');
  for (const c of [host, viewer]) {
    await c.js(`(() => {
      const R = RTCPeerConnection; window.RTCPeerConnection = function (c) { return window.pc = new R(c); };
      const m = navigator.mediaDevices, g = m.getUserMedia.bind(m); window.mics = [];
      m.getUserMedia = async (c) => {
        if (c.audio && window.micError) throw new DOMException('prova', window.micError);
        const st = await g(c); window.mics.push(...st.getAudioTracks()); return st;
      };
      for (const t of ['pointermove', 'pointerdown', 'mousedown', 'mouseup', 'wheel']) // il puntatore vero non c'entra
        window.addEventListener(t, (e) => { if (e.isTrusted) e.stopImmediatePropagation(); }, true);
    })()`);
  }
  // Suono arrivato negli ultimi due secondi (il microfono finto fa un bip al secondo).
  const energy = (c) => c.js(`pc.getStats().then((r) => [...r.values()].find((x) => x.type === 'inbound-rtp' && x.kind === 'audio')?.totalAudioEnergy || 0)`);
  const hears = async (c) => { const a = await energy(c); await sleep(2000); return await energy(c) - a > 1e-4; };
  const openMics = (c) => c.js(`mics.filter((t) => t.readyState === 'live').length`);

  await dial(viewer, number);
  await confirm(host, viewer);
  await host.click('accept');
  await until(() => viewer.js(`document.getElementById('video').videoWidth`), 25000, 'video');
  const bar = await attach(await until(async () => (await host.targets()).find((t) => t.url.includes('bar.html')), 8000, 'barra'));
  await until(async () => await bar.shown('mic') && await viewer.shown('mic'), 8000, 'pulsanti del microfono');
  check('all\'inizio i microfoni sono chiusi', await host.js('mics.length') + await viewer.js('mics.length') === 0, await bar.text('voice'));
  await Promise.all([bar.shot('voce-barra-spento'), viewer.shot('voce-spento')]);

  await viewer.click('mic');
  await until(async () => (await bar.text('voice')).includes('acceso'), 8000, 'stato a chi condivide');
  check('chi condivide sente chi guarda', await hears(host), await bar.text('voice'));
  check('e non viceversa', !(await hears(viewer)) && await openMics(host) === 0);

  await host.js(`window.devisu.input(['b', 'prova'])`); // clic remoto non valido: conta, ma non preme nulla
  await bar.click('mic');
  await until(async () => (await bar.text('voice')).startsWith('Può attivarlo'), 3000, 'avviso');
  check('un clic remoto non apre il microfono', await openMics(host) === 0, await bar.text('voice'));
  await sleep(1100);
  await bar.click('mic');
  await until(async () => (await viewer.text('voice')).includes('acceso'), 8000, 'stato a chi guarda');
  check('chi guarda sente chi condivide', await hears(viewer), await viewer.text('voice'));
  await Promise.all([bar.shot('voce-barra-acceso'), viewer.shot('voce-acceso')]);

  await viewer.click('mic');
  await until(async () => (await bar.text('voice')).includes('spento'), 8000, 'muto');
  await sleep(500);
  check('muto: microfono chiuso e nessun suono', await openMics(viewer) === 0 && !(await hears(host)), await viewer.text('mic'));
  await viewer.js(`window.micError = 'NotFoundError'`);
  await viewer.click('mic');
  await until(async () => (await viewer.text('voice')).startsWith('Nessun microfono'), 3000, 'errore microfono');
  check('microfono assente: avviso e sessione aperta', await viewer.shown('video') && (await viewer.text('mic')).startsWith('Attiva'));
  await viewer.js(`window.micError = null`);
  await viewer.click('mic');
  await until(async () => (await bar.text('voice')).includes('acceso'), 8000, 'riattivato');
  check('riattivato: si sente di nuovo', await hears(host));

  await viewer.click('hangup');
  await until(() => host.shown('mine-idle'), 8000, 'chiusura');
  check('a fine sessione i microfoni sono chiusi', await openMics(host) + await openMics(viewer) === 0);
}

async function sessione() {
  const [host, viewer] = await Promise.all([start('host', 9421), start('viewer', 9422)]);
  const number = (await host.text('my-id')).replace(/ /g, '');

  const live = async (control) => {
    await sleep(1600); // intervallo minimo fra due richieste
    await dial(viewer, number);
    await confirm(host, viewer);
    await host.js(`document.getElementById('ask-control').checked = ${control}`);
    const t = Date.now();
    await host.click('accept');
    await until(() => viewer.js(`document.getElementById('video').videoWidth`), 25000, 'video');
    return Date.now() - t;
  };
  const drive = (x, y) => viewer.js(`(() => {
    const v = document.getElementById('video'), r = v.getBoundingClientRect();
    const k = Math.min(r.width / v.videoWidth, r.height / v.videoHeight), w = v.videoWidth * k, h = v.videoHeight * k;
    v.dispatchEvent(new PointerEvent('pointermove', { clientX: r.left + (r.width - w) / 2 + w * ${x}, clientY: r.top + (r.height - h) / 2 + h * ${y} }));
  })()`);

  const ms = await live(true);
  const size = await viewer.js(`(v => v.videoWidth + 'x' + v.videoHeight)(document.getElementById('video'))`);
  check('video ricevuto', true, `${size}, primo fotogramma dopo ${ms} ms`);
  check('barra visibile su chi condivide', (await host.targets()).some((t) => t.url.includes('bar.html')));
  await sleep(1500);
  const tools = await viewer.js(`document.getElementById('tools').getBoundingClientRect().height`);
  check('barra strumenti visibile', tools > 30);

  // Le due istanze condividono lo stesso puntatore: quello spostato qui passa sopra la finestra di chi guarda,
  // che rimanderebbe la nuova posizione all'infinito. Contano solo i movimenti simulati dal test.
  await viewer.js(`window.echo = 0; for (const t of ['pointermove', 'pointerdown', 'mousedown', 'mouseup', 'wheel'])
    window.addEventListener(t, (e) => { if (e.isTrusted) { window.echo++; e.stopImmediatePropagation(); } }, true); 0`);
  const before = cursor();
  await drive(0.25, 0.25);
  await sleep(400);
  const p1 = cursor();
  await drive(0.5, 0.5);
  await sleep(400);
  const p2 = cursor();
  SetCursorPos(before.x, before.y);
  const [w, h] = size.split('x').map(Number);
  check('il mouse segue', Math.abs(p2.x - p1.x - w / 4) < 4 && Math.abs(p2.y - p1.y - h / 4) < 4, `${JSON.stringify([p1, p2])}, eventi reali ignorati: ${await viewer.js('window.echo')}`);

  const f0 = await viewer.js(`document.getElementById('video').getVideoPlaybackQuality().totalVideoFrames`);
  await sleep(3000);
  const f1 = await viewer.js(`document.getElementById('video').getVideoPlaybackQuality().totalVideoFrames`);
  console.log(`       fotogrammi al secondo: ${((f1 - f0) / 3).toFixed(1)} (dipende da quanto cambia lo schermo)`);

  await viewer.click('hangup');
  await until(() => host.shown('mine-idle'), 8000, 'chiusura');
  await until(async () => !(await host.targets()).some((t) => t.url.includes('bar.html')), 5000, 'barra chiusa');
  check('disconnessione da chi guarda', await viewer.shown('call'));

  await live(false);
  await sleep(500);
  const q1 = cursor();
  await drive(0.1, 0.9);
  // anche se il comando arriva fino al processo principale di chi condivide, va ignorato
  await host.js(`window.devisu.input(['m', 0.1, 0.9])`);
  await sleep(400);
  const q2 = cursor();
  check('sola visione: mouse ignorato', q1.x === q2.x && q1.y === q2.y);
  const bar = await attach((await host.targets()).find((t) => t.url.includes('bar.html')));
  await bar.shot('barra');
  await bar.click('stop');
  await until(() => viewer.shown('call'), 8000, 'interruzione');
  check('Interrompi dalla barra', (await viewer.text('error')).length > 0, await viewer.text('error'));
}

const stopAll = () => { for (const p of procs) p.kill(); };
if (!PART) {
  Promise.all(['richiesta', 'impostore', 'disturbo', 'visione', 'voce', 'sessione'].map((part) => new Promise((ok) => {
    const p = spawn(process.execPath, [__filename, ...process.argv.slice(2)], { env: { ...process.env, E2E_PART: part } });
    let out = '';
    p.stdout.on('data', (x) => { out += x; });
    p.stderr.on('data', (x) => { out += x; });
    p.on('close', (code) => { console.log(`== ${part}\n${out}`); ok(code); });
  }))).then((codes) => process.exit(codes.some(Boolean) ? 1 : 0));
} else {
  const limit = setTimeout(() => { console.error('ERRORE oltre 120 secondi'); stopAll(); process.exit(1); }, 120000);
  ({ richiesta, impostore, disturbo, visione, voce, sessione })[PART]().catch((e) => { failed++; console.error('ERRORE', e.message); }).finally(async () => {
    clearTimeout(limit);
    stopAll();
    await sleep(1000);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    console.log(failed ? `${failed} errori` : 'tutto a posto');
    process.exit(failed ? 1 : 0);
  });
}
