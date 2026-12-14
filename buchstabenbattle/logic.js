// Spiellogik ohne Netzwerk und ohne Oberfläche. Der Spielleiter hält den Zustand und wendet Aktionen an.
(function () {
  // Pool: Jede Runde werden daraus 5 Kategorien gelost. Erst wenn alle dran waren, kommen Kategorien wieder.
  const POOL = ["Stadt", "Land", "Fluss oder See", "Tier", "Beruf", "Vorname", "Song", "Promi", "Film", "Serie",
    "Band oder Musiker", "Marke", "Essen oder Gericht", "Getränk", "Obst oder Gemüse", "Sportart", "Pflanze oder Blume",
    "Körperteil", "Kleidungsstück", "Spiel (Brett-, Karten- oder Videospiel)", "Fantasiefigur oder Comicheld",
    "Krankheit oder Wehwehchen", "Werkzeug", "Instrument", "Fahrzeug", "Etwas Rundes", "Schlechte Geschäftsidee",
    "Süßigkeit", "Möbelstück", "Adjektiv, das eine Person beschreibt", "Hobby"];
  const ANZAHL = 5;
  const KATEGORIEN = POOL;                                  // (alter Name, falls noch irgendwo benutzt)
  const BUCHSTABEN = "ABDEFGHIJKLMNOPRSTUVWZ".split("");   // ohne C, Q, X, Y
  const STOPP_SEKUNDEN = 10;

  function neu(code, hostPid, hostName, einst) {
    einst = einst || {};
    return {
      v: 1, code, epoch: 0, host: hostPid, phase: "lobby", spielNr: 1,
      runde: 0, runden: einst.runden || 5, rundenzeit: einst.rundenzeit || 180,
      kategorien: [], katBenutzt: [], buchstabe: null, benutzt: [],
      spieler: { [hostPid]: { name: hostName, punkte: 0 } }, reihenfolge: [hostPid],
      antworten: {}, stopp: null, rest: null, bewertung: {}, ergebnis: null, aenderung: Date.now()
    };
  }

  const kopie = s => JSON.parse(JSON.stringify(s));
  const leer = n => Array.from({ length: n }, () => "");

  function buchstabeZiehen(s, zufall) {
    const frei = BUCHSTABEN.filter(b => !s.benutzt.includes(b));
    const pool = frei.length ? frei : BUCHSTABEN;
    return pool[Math.floor((zufall ? zufall() : Math.random()) * pool.length)];
  }

  // 5 Kategorien losen, bevorzugt solche, die in diesem Raum noch nicht dran waren
  function kategorienZiehen(s, zufall) {
    const z = () => (zufall ? zufall() : Math.random());
    if (!Array.isArray(s.katBenutzt)) s.katBenutzt = [];
    let frei = POOL.filter(k => !s.katBenutzt.includes(k));
    if (frei.length < ANZAHL) { s.katBenutzt = []; frei = POOL.slice(); }
    const gezogen = [];
    while (gezogen.length < ANZAHL) gezogen.push(frei.splice(Math.floor(z() * frei.length), 1)[0]);
    s.katBenutzt.push(...gezogen);
    return gezogen;
  }

  // Aktion eines Spielers anwenden. Gibt den neuen Zustand zurück (oder den alten, wenn nichts passiert).
  function aktion(s0, pid, m, zufall) {
    const s = kopie(s0);
    const istHost = pid === s.host;
    switch (m.t) {
      case "hallo":
      case "join": {
        const name = String(m.name || "").trim().slice(0, 20) || "Gast";
        if (!s.spieler[pid]) { s.spieler[pid] = { name, punkte: 0 }; s.reihenfolge.push(pid); }
        else s.spieler[pid].name = name;
        if (m.t === "hallo" && m.runde === s.runde && (m.spielNr == null || m.spielNr === (s.spielNr || 1)) && Array.isArray(m.werte) && (s.phase === "spielen" || s.phase === "stopp"))
          s.antworten[pid] = m.werte.slice(0, s.kategorien.length).map(x => String(x || "").slice(0, 80));
        break;
      }
      case "einstellungen":
        if (!istHost || s.phase !== "lobby") return s0;
        if ([3, 5, 8].includes(m.runden)) s.runden = m.runden;
        if ([120, 180, 240].includes(m.rundenzeit)) s.rundenzeit = m.rundenzeit;
        break;
      case "start":
        if (!istHost || !(s.phase === "lobby" || s.phase === "rundenende")) return s0;
        if (s.phase === "rundenende" && s.runde >= s.runden) return s0;
        s.runde += 1; s.phase = "spielen";
        s.buchstabe = buchstabeZiehen(s, zufall); s.benutzt.push(s.buchstabe);
        s.kategorien = kategorienZiehen(s, zufall);
        s.antworten = {}; s.bewertung = {}; s.stopp = null; s.rest = s.rundenzeit; s.ergebnis = null;
        break;
      case "antwort":
        if (!(s.phase === "spielen" || s.phase === "stopp") || m.runde !== s.runde || !s.spieler[pid]) return s0;
        s.antworten[pid] = (m.werte || []).slice(0, s.kategorien.length).map(x => String(x || "").slice(0, 80));
        break;
      case "stopp": {
        if (s.phase !== "spielen" || m.runde !== s.runde) return s0;
        const w = m.werte || s.antworten[pid] || [];
        if (w.length < s.kategorien.length || w.some(x => !String(x || "").trim())) return s0;
        s.antworten[pid] = w.slice(0, s.kategorien.length).map(x => String(x).slice(0, 80));
        s.phase = "stopp"; s.stopp = pid; s.rest = STOPP_SEKUNDEN;
        break;
      }
      case "veto":
      case "halb":
      case "herz": {
        if (s.phase !== "bewerten" || m.ziel === pid || !s.spieler[m.ziel] || !(m.k >= 0 && m.k < s.kategorien.length)) return s0;
        const b = s.bewertung;
        if (m.t === "veto" || m.t === "halb") {         // 👎 und ½ schließen sich aus: wer eins drückt, nimmt das andere zurück
          const key = m.ziel + "|" + m.k, art = m.t, sonst = art === "veto" ? "halb" : "veto";
          b[art] = b[art] || {}; const l = b[art][key] || [];
          b[art][key] = l.includes(pid) ? l.filter(x => x !== pid) : l.concat(pid);
          if (b[sonst] && b[sonst][key]) b[sonst][key] = b[sonst][key].filter(x => x !== pid);
        } else {
          b.herz = b.herz || {}; const key = pid + "|" + m.k;     // ein Herz pro Kategorie und Spieler
          b.herz[key] = b.herz[key] === m.ziel ? null : m.ziel;
        }
        break;
      }
      case "weiter":
        if (!istHost || s.phase !== "bewerten") return s0;
        s.ergebnis = auswerten(s);
        for (const p in s.ergebnis.summe) if (s.spieler[p]) s.spieler[p].punkte += s.ergebnis.summe[p];
        s.phase = s.runde >= s.runden ? "ende" : "rundenende";
        break;
      case "neustart":
        if (!istHost) return s0;
        for (const p in s.spieler) s.spieler[p].punkte = 0;
        // Neue Spielnummer: Antworten werden je Spiel und Runde gespeichert, sonst stünden in Runde 1 die alten Antworten.
        // Gezogene Buchstaben bleiben gemerkt, damit das neue Spiel nicht mit denselben Buchstaben anfängt.
        Object.assign(s, { phase: "lobby", runde: 0, spielNr: (s.spielNr || 1) + 1, kategorien: [], buchstabe: null, antworten: {}, bewertung: {}, stopp: null, rest: null, ergebnis: null });
        break;
      default:
        return s0;
    }
    s.aenderung = Date.now();
    return s;
  }

  // Eine Sekunde Spielzeit (nur der Spielleiter ruft das auf, solange er da ist).
  function tick(s0) {
    if (!(s0.phase === "spielen" || s0.phase === "stopp")) return s0;
    const s = kopie(s0);
    s.rest = Math.max(0, (s.rest || 0) - 1);
    if (s.rest === 0) { s.phase = "bewerten"; s.rest = null; s.bewertung = {}; }
    return s;
  }

  const ohneAkzent = c => ({ "Ä": "A", "Ö": "O", "Ü": "U" }[c] || c);
  function ersterBuchstabe(text) {
    const m = String(text || "").toUpperCase().match(/[A-ZÄÖÜ]/);
    return m ? ohneAkzent(m[0]) : "";
  }
  function norm(text) {
    return String(text || "").toLowerCase().replace(/ß/g, "ss").normalize("NFD").replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, " ").trim();
  }

  // Ähnliche Antworten zählen wie doppelte: Tippfehler („Rolls Royce“/„Rolls Roice“), andere Leerzeichen
  // („Hot Dog“/„Hotdog“), Artikel („Der Pate“/„Pate“) oder Zusätze („Arzt“/„Arzt A“).
  const ARTIKEL = new Set(["der", "die", "das", "den", "dem", "des", "ein", "eine", "einen", "einer", "the", "a", "an", "le", "la", "il"]);
  function abstand(a, b, max) {                     // Levenshtein, bricht ab, sobald es mehr als max wird
    if (Math.abs(a.length - b.length) > max) return max + 1;
    let vor = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const akt = [i]; let min = i;
      for (let j = 1; j <= b.length; j++) {
        akt[j] = Math.min(vor[j] + 1, akt[j - 1] + 1, vor[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (akt[j] < min) min = akt[j];
      }
      if (min > max) return max + 1;
      vor = akt;
    }
    return vor[b.length];
  }
  const erlaubt = n => (n >= 9 ? 2 : n >= 5 ? 1 : 0);   // so viele Tippfehler gehen noch als „gleich“ durch
  const VOKAL = /[aeiou]/;
  function nurVokalTausch(a, b) {                    // Hamburg/Homburg, Rind/Rand: andere Wörter, kein Tippfehler
    if (a.length !== b.length) return false;
    const d = [...a].map((c, i) => i).filter(i => a[i] !== b[i]);
    return d.length > 0 && d.every(i => VOKAL.test(a[i]) && VOKAL.test(b[i]));
  }
  const fastGleich = (a, b) => a === b || (!nurVokalTausch(a, b) && abstand(a, b, erlaubt(Math.min(a.length, b.length))) <= erlaubt(Math.min(a.length, b.length)));
  // Klang statt Schreibweise: Elephant = Elefant, Royce = Roice, Schmitt = Schmidt
  const klang = w => w.replace(/ph/g, "f").replace(/th/g, "t").replace(/ck/g, "k").replace(/dt$/, "t").replace(/tz/g, "z")
    .replace(/y/g, "i").replace(/ie/g, "i").replace(/([a-z])\1+/g, "$1").replace(/(?<=.)h(?![aeiou])/g, "");
  function woerter(n) { const w = n.split(" ").filter(Boolean).map(klang); const ohne = w.filter(x => !ARTIKEL.has(x)); return ohne.length ? ohne : w; }
  function aehnlich(a, b) {                          // a, b: schon mit norm() bearbeitet
    if (!a || !b) return false;
    if (a === b) return true;
    const wa = woerter(a), wb = woerter(b);
    if (fastGleich(wa.join(""), wb.join(""))) return true;
    // Alle Wörter der kürzeren Antwort stecken (fast) gleich in der längeren
    const [kurz, lang] = wa.join("").length <= wb.join("").length ? [wa, wb] : [wb, wa];
    const kern = kurz.filter(w => w.length >= 2);
    if (!kern.length || kern.join("").length < 3) return false;
    return kern.every(w => lang.some(x => fastGleich(w, x)));
  }

  // Punkte: gültig und allein in der Kategorie 20, gültig und einzigartig 10, doppelt oder ähnlich 5, sonst 0.
  // Ungültig: leer, falscher Anfangsbuchstabe oder Mehrheit der anderen Spieler mit 👎 dagegen.
  // Halbiert (aufgerundet): Mehrheit der anderen mit 👎 oder ½ zusammen. Lieblingsantwort (meiste Herzen) +5.
  function auswerten(s) {
    const pids = s.reihenfolge.filter(p => s.spieler[p]);
    const andere = Math.max(1, pids.length - 1);
    const b = s.bewertung || {}, veto = b.veto || {}, halb = b.halb || {}, herz = b.herz || {};
    const det = {}, summe = {};
    pids.forEach(p => { det[p] = []; summe[p] = 0; });
    s.kategorien.forEach((_, k) => {
      const zeilen = pids.map(p => {
        const text = String(((s.antworten[p] || [])[k]) || "").trim();
        const v = (veto[p + "|" + k] || []).filter(x => x !== p).length;
        const h = (halb[p + "|" + k] || []).filter(x => x !== p).length;
        let grund = "";
        if (!text) grund = "leer";
        else if (ersterBuchstabe(text) !== s.buchstabe) grund = "falscher Buchstabe";
        else if (v * 2 > andere) grund = "abgelehnt";
        return { p, text, n: norm(text), gueltig: !grund, grund, veto: v, halb: h, halbiert: !grund && (v + h) * 2 > andere };
      });
      const gueltig = zeilen.filter(z => z.gueltig);
      const herzen = {};
      for (const key in herz) { const [von, kk] = key.split("|"); if (+kk === k && herz[key] && von !== herz[key]) herzen[herz[key]] = (herzen[herz[key]] || 0) + 1; }
      const maxHerz = Math.max(0, ...gueltig.map(z => herzen[z.p] || 0));
      zeilen.forEach(z => {
        let pkt = 0, doppelt = false, wie = [];
        if (z.gueltig) {
          const gleich = gueltig.filter(o => o !== z && o.n === z.n);
          const fast = gueltig.filter(o => o !== z && o.n !== z.n && aehnlich(o.n, z.n));
          doppelt = gleich.length > 0 || fast.length > 0;
          wie = fast.map(o => o.p);
          pkt = gueltig.length === 1 ? 20 : doppelt ? 5 : 10;
          if (z.halbiert) pkt = Math.ceil(pkt / 2);
        }
        const h = herzen[z.p] || 0, bonus = z.gueltig && maxHerz > 0 && h === maxHerz ? 5 : 0;
        det[z.p][k] = { text: z.text, gueltig: z.gueltig, grund: z.grund, doppelt, aehnlich: wie, halbiert: z.gueltig && z.halbiert, veto: z.veto, halb: z.halb, punkte: pkt, herz: h, bonus };
        summe[z.p] += pkt + bonus;
      });
    });
    return { runde: s.runde, buchstabe: s.buchstabe, det, summe };
  }

  window.SLF = { KATEGORIEN, POOL, ANZAHL, kategorienZiehen, BUCHSTABEN, STOPP_SEKUNDEN, neu, aktion, tick, auswerten, norm, ersterBuchstabe, aehnlich };
})();
