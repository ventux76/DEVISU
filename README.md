# Devisu

Desktop remoto essenziale per Windows: due PC, la stessa app, un numero di 9 cifre.

## Uso

1. Apri `Devisu.exe` su entrambi i PC (non serve installazione).
2. Chi deve farsi vedere detta il proprio numero.
3. L'altro lo scrive e preme **Collegati**.
4. Sui due PC compare un codice di conferma: confrontatelo a voce. Se è uguale, chi si collega preme
   **Il codice coincide**, poi chi condivide preme **Accetta**.

Serve la 1.1 o una versione successiva su entrambi i PC: la 1.0 non è compatibile. La versione è scritta in basso a destra;
un clic mostra le novità, le stesse di [CHANGELOG.md](CHANGELOG.md).

Chi condivide può lasciare solo la visione e vede sempre una barra ambra con **Interrompi**: chiuderla ferma la condivisione.
Un bordo ambra segna lo schermo che l'altra persona sta vedendo; compare solo a chi condivide e non intralcia i clic.
Dopo ogni richiesta non accettata le successive restano in pausa, da 5 secondi fino a 10 minuti; vale per chiunque,
perché chi chiama è anonimo. Togliendo la spunta a **Ricevi richieste di collegamento** il PC non risponde a nessuno
(alla riapertura la spunta torna attiva).

### Parlarsi

Durante il collegamento ognuno può premere **Attiva microfono**: chi guarda nella barra in alto, chi condivide nella barra ambra.
Il microfono parte sempre spento, e **Disattiva microfono** lo chiude del tutto. Accanto al pulsante si legge se l'altra persona ha il suo acceso.
Chi controlla il PC a distanza può spegnere il microfono di chi condivide, ma i suoi clic su **Attiva microfono** vengono ignorati.
Si usano il microfono e le casse predefiniti di Windows. Serve la 1.3 su entrambi i PC; se vi stavate parlando al telefono, riagganciate per evitare l'eco.

### Schermo intero

A schermo intero anche Alt+Tab, Esc e il tasto Windows vanno all'altro PC; per uscire tieni premuto Esc.

### Rubrica

**Salva in rubrica** conserva il numero scritto con un nome a scelta; un clic sul nome avvia il collegamento.
**Modifica** cambia nome o numero, oppure elimina la voce. La rubrica sta solo su questo PC, in `%APPDATA%\Devisu\rubrica.json`.
Il nome aiuta a ritrovare il numero ma non prova chi risponde: il codice di conferma va confrontato ogni volta.

## Come funziona

- **Incontro**: i PC si trovano tramite due broker MQTT pubblici (EMQX e HiveMQ), usati insieme.
  Sono servizi gratuiti e senza garanzie, e vedono i numeri a 9 cifre in uso.
  Essendo pubblici, anche altri potrebbero vederli o rispondere al posto dell'altro PC: per questo il codice si conferma da entrambe le parti.
- **Cifratura dell'incontro**: chiavi ECDH P-256 effimere e AES-GCM. Il codice di conferma deriva dalle chiavi:
  se qualcuno si mette in mezzo, i due codici non coincidono. Per questo va confrontato a voce.
- **Schermo, comandi e voce**: WebRTC, cifrato, direttamente da PC a PC.
- Nome del PC e indirizzi IP vengono inviati solo dopo la conferma del codice: chi si collega li invia dopo
  **Il codice coincide** (gli IP solo dopo che l'altro ha accettato), chi condivide dopo **Accetta**.

## Limiti

- Solo Windows.
- Non c'è un relay incluso: con alcune reti (hotspot mobili, reti aziendali, CGNAT) il collegamento diretto può non riuscire.
- Le finestre avviate come amministratore non accettano i comandi, a meno di avviare come amministratore anche Devisu.
  Le richieste UAC e Ctrl+Alt+Canc restano comunque solo sul PC locale.
- Viene inviato il tasto fisico: con layout di tastiera diversi il carattere lo decide il PC controllato.
- Niente suoni dell'altro PC (solo la voce), appunti condivisi o trasferimento file.
- L'eseguibile non è firmato: SmartScreen può mostrare un avviso.

## Configurazione facoltativa

`%APPDATA%\Devisu\config.json` contiene il numero del PC. Si possono indicare un relay TURN
(basta su uno dei due PC) e altri broker. `iceServers` e `brokers` **sostituiscono** i valori predefiniti: per aggiungere
un broker vanno riscritti anche quelli pubblici, come qui sotto. I due PC devono averne almeno uno in comune, altrimenti non si trovano.

```json
{
  "id": "123456789",
  "iceServers": [
    { "urls": "stun:stun.l.google.com:19302" },
    { "urls": "turn:turn.example.com:3478", "username": "utente", "credential": "password" }
  ],
  "brokers": [
    "wss://broker.emqx.io:8084/mqtt",
    "wss://broker.hivemq.com:8884/mqtt",
    "wss://mqtt.example.com:8084/mqtt"
  ]
}
```

## Sviluppo

```
npm install
npm start
npm run test:unit  # cifratura, incontro e rubrica: pochi secondi, senza rete né finestre
npm test        # tutto, con istanze vere e una prova di mouse e tastiera: non usare il PC per un paio di minuti
npm run dist    # crea dist/Devisu.exe
```

Per una nuova versione: `npm version 1.4.0 --no-git-tag-version` e una voce in cima a `CHANGELOG.md`.
Una prova di `npm run test:unit` controlla che le due coincidano.
