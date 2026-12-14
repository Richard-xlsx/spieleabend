// Dungeons & Disappointments (früher Verlies der Helden): Verbindung (Handy des Spielleiters ist der Server, PeerJS) und Oberfläche.
// Verbindung wie bei Stille Post: Spielleiter hält den Zustand, alle anderen schicken nur Eingaben.
(function () {
  const V = window.VL, VB = window.VB;
  const app = document.getElementById("app");
  const PREFIX = "fmwvl-";
  const ZEICHEN = "ABCDEFGHJKLMNPRSTUVWXYZ23456789";
  const PEER_OPT = window.SPIELEABEND_PEER ? window.SPIELEABEND_PEER() : { debug: 0 };   // TURN-Server siehe ../netz.js
  const params = new URLSearchParams(location.search);
  const TEST = params.get("test");
  const T = TEST ? "-" + TEST : "";
  const ls = {
    get(k) { try { return JSON.parse(localStorage.getItem(k + T)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k + T, JSON.stringify(v)); } catch (e) {} },
    del(k) { try { localStorage.removeItem(k + T); } catch (e) {} }
  };
  const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  let PID = ls.get("slf:pid"); if (!PID) { PID = Math.random().toString(36).slice(2, 10); ls.set("slf:pid", PID); }
  let name = ls.get("slf:name") || "";
  let code = (params.get("raum") || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  let rolle = null, S = null, peer = null, hostConn = null, verbunden = false, offlineSeit = null, fehlerText = "";
  const conns = new Map();
  let retryTimer = null, token = 0, versuch = 0, letzteSig = "";
  let auswahl = null;            // gewählte Aktion, die noch ein Ziel braucht
  let zeigeFaehigkeiten = false; // eigener Bildschirm zum Verbessern (nur außerhalb des Kampfes)
  // Kampfbühne: jede ausgewertete Runde (S.letzte) wird einmal abgespielt. Beim ersten Stand nach dem Laden nicht,
  // damit nach Neuladen nichts doppelt läuft.
  let gespielt = null, wiedergabe = false, ueberspringen = false;
  let karteOffen = false;
  let talentAst = null, talentFokus = null;   // Talentbaum: angezeigter Ast und angetippter Knoten
  let tonAn = ls.get("vl:ton") !== false, schnell = !!ls.get("vl:schnell");

  const hostId = ep => PREFIX + code + "-" + ep;
  const link = () => location.origin + location.pathname + "?raum=" + code;
  const testTeil = () => (TEST ? "&test=" + TEST : "");

  // ---------- Bildschirm wach halten ----------
  let wake = null;
  async function wachHalten() { try { if (navigator.wakeLock && !wake) { wake = await navigator.wakeLock.request("screen"); wake.addEventListener("release", () => { wake = null; }); } } catch (e) {} }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { wachHalten(); if (rolle === "client" && !hostConn) verbindeZumHost(); } });
  document.addEventListener("click", wachHalten);

  // ---------- Spielleiter ----------
  function speichernHost() { ls.set("vl:host:" + code, { S }); }
  function sendeAlle(m) { for (const c of conns.values()) { try { c.send(m); } catch (e) {} } }
  function hostStarten(z) {
    rolle = "host"; S = z.S; S.host = PID;
    if (S.spieler[PID]) S.spieler[PID].name = name || S.spieler[PID].name;
    speichernHost(); oeffneHostPeer(); geaendert();
  }
  function anwenden(neuS) { if (neuS === S) return false; S = neuS; geaendert(); return true; }
  function oeffneHostPeer() {
    if (peer) { try { peer.destroy(); } catch (e) {} }
    verbunden = false;
    const p = peer = new Peer(hostId(S.epoch), PEER_OPT);
    p.on("open", () => { if (p !== peer) return; verbunden = true; fehlerText = ""; render(); });
    p.on("connection", c => {
      c.on("data", m => vonClient(c, m));
      c.on("close", () => { for (const [k, x] of conns) if (x === c) conns.delete(k); geaendert(); });
      c.on("error", () => {});
    });
    p.on("disconnected", () => { if (p !== peer) return; verbunden = false; render(); setTimeout(() => { try { if (!p.destroyed) p.reconnect(); } catch (e) {} }, 2000); });
    p.on("error", e => {
      if (p !== peer) return;
      verbunden = false;
      fehlerText = e.type === "unavailable-id" ? "Der Raum ist noch belegt, gleich geht es weiter …" : "Keine Verbindung zum Vermittlungsdienst, neuer Versuch …";
      render();
      if (["unavailable-id", "network", "server-error", "socket-error", "socket-closed"].includes(e.type)) setTimeout(() => { if (p === peer) oeffneHostPeer(); }, 3000);
    });
  }
  function vonClient(c, m) {
    if (!m || !m.pid) return;
    if (m.t === "hallo") conns.set(m.pid, c);
    if (!anwenden(V.aktion(S, m.pid, m))) geaendert();
  }
  // Umbenennen (✎ neben „du“, siehe abend.js): Spielleiter ändert direkt, Mitspieler melden sich mit neuem Namen erneut
  window.SPIELEABEND_NAME = n => {
    name = n;
    if (rolle === "host" && S && S.spieler && S.spieler[PID]) { S.spieler[PID].name = n; geaendert(); }
    else if (hostConn && hostConn.open) { try { hostConn.send({ t: "hallo", pid: PID, name }); } catch (e) {} }
  };
  function geaendert() {
    S.online = [PID].concat([...conns.keys()]);
    speichernHost();
    sendeAlle({ t: "zustand", s: S });
    render();
  }

  // ---------- Mitspieler ----------
  function clientStarten() {
    rolle = "client";
    const k = ls.get("vl:kopie:" + code); if (k) S = k.S;
    if (peer) { try { peer.destroy(); } catch (e) {} }
    const p = peer = new Peer(undefined, PEER_OPT);
    p.on("open", () => { if (p === peer && !hostConn) verbindeZumHost(); });
    p.on("disconnected", () => { if (p !== peer) return; setTimeout(() => { try { if (!p.destroyed) p.reconnect(); } catch (e) {} }, 2000); });
    p.on("error", e => {
      if (p !== peer) return;
      if (e.type === "peer-unavailable") fehlschlag(token);
      else if (["network", "server-error", "socket-error", "socket-closed"].includes(e.type)) verloren();
    });
    render();
  }
  function verbindeZumHost() {
    if (!peer || peer.destroyed || !peer.open || (hostConn && hostConn.open)) return;
    clearTimeout(retryTimer);
    const t = ++token;
    const basis = S ? S.epoch : 0, ep = basis + (versuch % 2);
    const c = peer.connect(hostId(ep), { serialization: "json", reliable: true });
    c.on("open", () => {
      if (t !== token) { try { c.close(); } catch (e) {} return; }
      hostConn = c; versuch = 0; verbunden = true; offlineSeit = null; fehlerText = "";
      c.send({ t: "hallo", pid: PID, name });
      render();
    });
    c.on("data", m => {
      if (!m || m.t !== "zustand") return;
      S = m.s; ls.set("vl:kopie:" + code, { S }); render();
    });
    c.on("close", () => { if (hostConn === c) { hostConn = null; verloren(); } });
    c.on("error", () => {});
    retryTimer = setTimeout(() => { if (t === token && hostConn !== c) { try { c.close(); } catch (e) {} fehlschlag(t); } }, window.SPIELEABEND_WARTEN || 12000);
  }
  function fehlschlag(t) {
    if (t !== token) return;
    token++; versuch++;
    if (!offlineSeit) offlineSeit = Date.now();
    verbunden = false; render();
    clearTimeout(retryTimer);
    retryTimer = setTimeout(verbindeZumHost, 2000);
  }
  function verloren() { verbunden = false; hostConn = null; if (!offlineSeit) offlineSeit = Date.now(); render(); fehlschlag(token); }
  function uebernehmen() {
    if (!S) return;
    const s = JSON.parse(JSON.stringify(S)); s.epoch += 1;
    ls.del("vl:kopie:" + code);
    clearTimeout(retryTimer); token++;
    if (hostConn) { try { hostConn.close(); } catch (e) {} hostConn = null; }
    hostStarten({ S: s });
  }
  function fortsetzenAlsHost(gespeichert) {
    rolle = "pruefen"; render();
    const probe = new Peer(undefined, PEER_OPT);
    let fertig = false;
    const ende = alsClient => {
      if (fertig) return; fertig = true;
      try { probe.destroy(); } catch (e) {}
      if (alsClient) { ls.del("vl:host:" + code); ls.set("vl:kopie:" + code, gespeichert); clientStarten(); }
      else hostStarten(gespeichert);
    };
    probe.on("open", () => { const c = probe.connect(hostId(gespeichert.S.epoch + 1), { serialization: "json" }); c.on("open", () => ende(true)); });
    probe.on("error", () => ende(false));
    setTimeout(() => ende(false), 4000);
  }

  // ---------- Aktionen ----------
  function tun(m) {
    if (rolle === "host") anwenden(V.aktion(S, PID, m));
    else if (hostConn && hostConn.open) { try { hostConn.send(Object.assign({ pid: PID }, m)); } catch (e) {} }
  }
  function neuesSpiel() {
    code = (window.ABEND && ABEND.neuerRaum()) || Array.from({ length: 4 }, () => ZEICHEN[Math.floor(Math.random() * ZEICHEN.length)]).join("");
    history.replaceState(null, "", "?raum=" + code + testTeil());
    hostStarten({ S: V.neu(code, PID, name, Math.floor(Math.random() * 4294967296)) });
  }
  function verlassen() {
    for (const k of ["vl:host:", "vl:kopie:"]) ls.del(k + code);
    location.href = location.pathname + (TEST ? "?test=" + TEST : "");
  }

  // ---------- Hilfen für die Oberfläche ----------
  const sp = p => (S && S.spieler[p]) || { name: "?" };
  const online = p => !!(S && S.online && S.online.includes(p));
  const ich = () => S && S.helden && S.helden[PID];
  const mitspieler = () => S && S.teilnehmer.includes(PID);

  function faehigkeitenKnopf() {
    if (!mitspieler()) return "";
    const h = ich(), n = h.punkte + (h.ruhm || 0);
    return `<button class="knopf ${n ? "" : "zweit"}" id="faehigkeiten">${n ? `Talentbaum (${n} ${n === 1 ? "Punkt" : "Punkte"} frei)` : `Stufe ${h.stufe} · Talentbaum ansehen`}</button>`;
  }
  function balken(hp, max) {
    const q = max ? hp / max : 0;
    return `<div class="balken ${q <= 0.3 ? "knapp" : q <= 0.6 ? "mittel" : ""}"><i style="width:${Math.max(0, Math.round(q * 100))}%"></i></div>`;
  }
  function fortschritt() {
    let h = "";
    const hier = S.entscheidung && S.entscheidung.art === "karte" ? S.raumNr + 1 : S.raumNr;
    for (let i = 1; i <= V.RAEUME; i++) h += `<i class="${i < hier ? "da" : i === hier ? "hier" : ""} ${i === V.RAEUME ? "boss" : ""}"></i>`;
    const sl = S.karte && S.karte.schluessel ? `<span class="marke schluessel">${S.karte.schluessel === 1 ? "1 Schlüssel" : S.karte.schluessel + " Schlüssel"}</span>` : "";
    const eb = V.endlos(S) ? `<span class="marke ebene">Tiefe ${S.ebene}</span>` : (S.ebenen || 1) > 1 ? `<span class="marke ebene">Ebene ${S.ebene}/${S.ebenen}</span>` : "";
    return `<div class="kopf">${eb}<div class="fortschritt" aria-label="Ebene ${S.ebene || 1}, Raum ${S.raumNr} von ${V.RAEUME}">${h}</div>${sl}<span class="gold">${mitspieler() ? ich().gold + " Gold" : V.goldSumme(S) + " Gold gesamt"}</span></div>`;
  }
  // Karte: zum Abstimmen groß, sonst zum Aufklappen
  const namen = () => Object.fromEntries(S.teilnehmer.map(p => [p, sp(p).name]));
  function karteAufklappen() {
    if (!S.karte) return "";
    return `<details class="kartenklapp" id="kartenklapp" ${karteOffen ? "open" : ""}><summary>Karte ansehen</summary><div class="seite kartenblatt">${VKarte.svg(S, { namen: namen() })}${VKarte.legende()}</div></details>`;
  }
  function bildschirmKarte() {
    const e = S.entscheidung, meine = e.stimmen[PID];
    const offen = S.teilnehmer.filter(p => e.stimmen[p] === undefined);
    const kuerzel = p => sp(p).name.slice(0, 2);
    const stimmen = {};
    e.optionen.forEach((o, i) => { const w = S.teilnehmer.filter(p => e.stimmen[p] === i).map(kuerzel); if (w.length) stimmen[o.knoten] = (stimmen[o.knoten] || []).concat(w); });
    let h = fortschritt();
    h += `<article class="seite kartenblatt"><h2>${esc(S.seite.titel)}</h2><p>${esc(S.seite.text[0])}</p>
      ${VKarte.svg(S, { optionen: e.optionen.map((o, i) => ({ knoten: o.knoten, i, gesperrt: o.gesperrt, geheim: o.geheim })), meine, stimmen, klickbar: mitspieler(), namen: namen() })}
      ${VKarte.legende()}</article>`;
    h += `<h2>${esc(e.frage)}</h2><p class="leise klein">Tippe auf der Karte auf einen Raum mit rotem Ring oder wähle hier.${V.sicht(S) > 2 ? " Dank eures Spähers seht ihr drei Reihen weit." : ""}</p>
      <div class="optionen">${e.optionen.map((o, i) => {
        const wer = S.teilnehmer.filter(p => e.stimmen[p] === i).map(p => esc(sp(p).name));
        return `<button class="option ${meine === i ? "meins" : ""} ${o.gesperrt ? "gesperrt" : ""}" data-stimme="${i}" ${mitspieler() && !o.gesperrt ? "" : "disabled"}><b>${esc(o.text)}</b>${o.hinweis ? `<i>${esc(o.hinweis)}</i>` : ""}<span class="stimmen">${wer.join(", ")}</span></button>`;
      }).join("")}</div>
      <p class="leise klein mitte">${offen.length ? "Warte auf: " + offen.map(p => esc(sp(p).name)).join(", ") : ""}${e.optionen.length > 1 ? " · Bei Gleichstand entscheidet das Los." : ""}</p>
      ${rolle === "host" && offen.length && Object.keys(e.stimmen).length ? `<button class="link" id="beenden">Nicht warten, jetzt entscheiden</button>` : ""}`;
    h += faehigkeitenKnopf() + `<h3>Gruppe</h3>${heldenLeiste(false, false)}`;
    return h;
  }
  function buchseite(seite) {
    if (!seite) return "";
    const [erster, ...rest] = seite.text;
    return `<article class="seite">${VB.bild(seite.bild)}<h2>${esc(seite.titel)}</h2><p>${esc(erster)}</p>${rest.map(t => `<p class="erg">${esc(t)}</p>`).join("")}</article>`;
  }

  // ---------- Bildschirme ----------
  function sig() {
    if (!rolle) return "start:" + (code ? "name" : "neu");
    if (rolle === "pruefen" || !S) return "warte";
    return [S.phase, S.spielNr, S.aenderung, auswahl ? auswahl.id : "", zeigeFaehigkeiten ? "f" : ""].join(":");
  }
  let letzteRunde = "";
  function render() {
    if (S && gespielt === null) gespielt = S.letzte ? S.letzte.id : "";
    if (wiedergabe) { aktualisiere(); return; }
    if (S && S.letzte && S.letzte.id !== gespielt && rolle && rolle !== "pruefen") { starteWiedergabe(S.letzte); return; }
    // wechselt die Runde (oder das Spiel), ist eine halb gewählte Aktion hinfällig
    const r = S && S.kampf ? S.spielNr + ":" + S.kampf.runde : "";
    if (r !== letzteRunde) { letzteRunde = r; auswahl = null; }
    if (S && S.phase !== "erkunden" && S.phase !== "lager") zeigeFaehigkeiten = false;
    tiefeMerken();
    const s = sig();
    if (s !== letzteSig) { letzteSig = s; baue(); }
    aktualisiere();
  }
  function statusZeile() {
    if (rolle === "host") return verbunden ? "" : (fehlerText || "Raum wird geöffnet …");
    if (rolle === "client" && !verbunden) return S ? "Verbindung zum Spielleiter weg, verbinde neu …" : (fehlerText || (window.ABEND && ABEND.aktiv ? "" : "Verbinde mit Raum " + code + " …"));
    return "";
  }
  function aktualisiere() {
    const st = document.getElementById("status");
    if (st) {
      const t = statusZeile(); st.hidden = !t; st.querySelector("span").textContent = t;
      st.querySelector("button").hidden = !(rolle === "client" && S && offlineSeit && Date.now() - offlineSeit > 20000);
    }
  }
  setInterval(aktualisiere, 1000);

  async function starteWiedergabe(Lz) {
    wiedergabe = true; ueberspringen = false;
    const nr = Lz.runde;
    app.innerHTML = `<div class="status" id="status" hidden><span></span><button id="uebernehmen" hidden>Spielleitung übernehmen</button></div>
      <div class="kopf"><h2>${esc(Lz.titel || "Kampf")} · Runde ${nr}</h2></div>
      <div class="buehne" id="buehne"></div>
      <div class="chronik" id="wchronik" aria-live="polite"><p>…</p></div>
      <button class="knopf zweit" id="ueberspringen">Überspringen</button>
      ${einstellungenHtml()}`;
    window.scrollTo(0, 0);
    document.getElementById("ueberspringen").onclick = () => { ueberspringen = true; };
    bindeEinstellungen();
    if ($("uebernehmen")) $("uebernehmen").onclick = uebernehmen;
    aktualisiere();
    try {
      await VBuehne.abspielen(document.getElementById("buehne"), Lz, {
        name: p => sp(p).name, rolle: p => (S.helden[p] || {}).rolle,
        get tempo() { return schnell ? .55 : 1; }, get ton() { return tonAn; },
        abbruch: () => ueberspringen,
        sag: t => { const c = document.getElementById("wchronik"); if (c) c.innerHTML = (t || []).map(x => `<p>${esc(x)}</p>`).join("") || "<p>…</p>"; }
      });
      if (!ueberspringen) await new Promise(r => setTimeout(r, 500));
    } catch (e) { if (window.console) console.error(e); }
    gespielt = Lz.id; wiedergabe = false; letzteSig = "";
    render();
  }
  const $ = id => document.getElementById(id);
  function einstellungenHtml() {
    return `<div class="einstellungen"><button id="e-ton" class="${tonAn ? "an" : ""}">${tonAn ? "Ton an" : "Ton aus"}</button><button id="e-schnell" class="${schnell ? "an" : ""}">${schnell ? "Animation schnell" : "Animation normal"}</button></div>`;
  }
  function bindeEinstellungen() {
    if ($("e-ton")) $("e-ton").onclick = e => { tonAn = !tonAn; ls.set("vl:ton", tonAn); e.target.classList.toggle("an", tonAn); e.target.textContent = tonAn ? "Ton an" : "Ton aus"; if (tonAn) VBuehne.audio(); };
    if ($("e-schnell")) $("e-schnell").onclick = e => { schnell = !schnell; ls.set("vl:schnell", schnell); e.target.classList.toggle("an", schnell); e.target.textContent = schnell ? "Animation schnell" : "Animation normal"; };
  }
  // Daten für die ruhende Bühne im Kampf
  function buehnenDaten(zielModus) {
    const k = S.kampf;
    return {
      gegner: S.gegner.map(g => ({ id: g.id, art: g.art, name: g.name, hp: g.hp, max: g.max, giftR: g.giftR, markiert: g.markiert, starr: g.starr, zustand: V.zustand(S, g), zusatz: g.zusatz, hexmal: g.hexmal || 0, kroete: g.kroete || 0, schlaf: g.schlaf || 0 })),
      helden: S.teilnehmer.map(p => { const x = S.helden[p];
        const m = [x.gefallen ? "gefallen" : x.hp <= 0 ? "bewusstlos" : k.wahl[p] ? "✓ bereit" : !online(p) ? "nicht verbunden" : "", x.giftR > 0 && x.hp > 0 ? (x.giftArt === "Brand" ? "brennt" : "vergiftet") : "", x.netz && x.hp > 0 ? "im Netz" : "", x.kokon ? "im Kokon" : "", x.stille > 0 && x.hp > 0 ? "verstummt" : "", x.wundbrand > 0 && x.hp > 0 ? "Wundbrand" : "", x.todesmal && x.hp > 0 ? "Todesmal" : "", x.rolle === "moench" && x.hp > 0 ? chiText(x) : "", x.rolle === "nekromant" ? seelenText(x) : "", x.hp > 0 && (x.lieder || []).length ? liedText(x) : "", x.hexentrank > 0 && x.hp > 0 ? "Hexentrank" : "", x.lebensbandR > 0 && x.hp > 0 ? "Lebensband" : "", x.lauer ? "lauert" : "", x.segen ? "gesegnet" : ""].filter(Boolean).join(" · ");
        return { id: p, rolle: x.rolle, name: sp(p).name, hp: x.hp, max: x.max, marken: m, lieder: x.hp > 0 ? x.lieder || [] : [] }; }),
      absicht: k.absicht || {}, ebene: S.ebene || 1,
      diener: (k.diener || []).filter(d => d.hp > 0).map(d => ({ id: d.id, art: d.art, herr: d.herr, name: d.name, hp: d.hp, max: d.max, titan: d.titan > 0 })),
      zielModus: zielModus === "anderer" ? "held" : zielModus,
      zielHelden: S.teilnehmer.filter(p => zielModus === "held" || (zielModus === "anderer" && p !== PID && S.helden[p].hp > 0))
    };
  }

  function baue() {
    let h = `<div class="status" id="status" hidden><span></span><button id="uebernehmen" hidden>Spielleitung übernehmen</button></div>`;
    if (!rolle) h += code ? bildschirmName() : bildschirmStart();
    else if (rolle === "pruefen" || !S) h += `<div class="mitte"><p class="leise">${window.ABEND ? ABEND.warten() : "Verbinde …"}</p></div>`;
    else if (zeigeFaehigkeiten && mitspieler() && (S.phase === "erkunden" || S.phase === "lager")) h += bildschirmFaehigkeiten();
    else h += ({ lobby: bildschirmLobby, erkunden: bildschirmErkunden, lager: bildschirmLager, kampf: bildschirmKampf, ende: bildschirmEnde }[S.phase] || (() => ""))();
    const y = window.scrollY;
    app.innerHTML = h;
    window.scrollTo(0, y);
    binden();
  }

  function bildschirmStart() {
    return `<header class="titel">${VBuehne.titelbild()}<h1 class="wortmarke">Dungeons &amp; Disappointments</h1><p class="leise">Zwei bis sechs Helden steigen gemeinsam hinab: durch den Kerker, die Spinnengrotte und den Glutschlund, mit Händlern, Schätzen und einem Endgegner auf jeder Ebene. Jeder spielt auf seinem Handy, gewonnen wird zusammen.</p></header>
      <label class="feld">Dein Name<input id="name" maxlength="20" value="${esc(name)}" autocomplete="nickname" placeholder="z. B. Richard"></label>
      <div class="karte"><h2>Neues Spiel</h2><p class="leise klein">Für 2 bis 6 Leute. Je nach Länge 30 bis 90 Minuten. Runde für Runde, ohne Zeitdruck.</p>
        <button class="knopf" id="neu">Raum erstellen</button></div>
      <div class="karte"><h2>Mitspielen</h2>
        <label class="feld">Raumcode<input id="code" maxlength="4" autocapitalize="characters" placeholder="z. B. K7M2"></label>
        <button class="knopf zweit" id="beitreten">Beitreten</button></div>
      <a class="link" href="../">Alle Spiele</a>`;
  }
  function bildschirmName() {
    return `<header class="titel">${VBuehne.titelbild()}<h1 class="wortmarke">Dungeons &amp; Disappointments</h1><p class="leise">Du wurdest in Raum <b>${esc(code)}</b> eingeladen.</p></header>
      <label class="feld">Dein Name<input id="name" maxlength="20" value="${esc(name)}" autocomplete="nickname" placeholder="z. B. Lena"></label>
      <button class="knopf" id="mitspielen">Mitspielen</button>`;
  }

  function rollenKarten() {
    const voll = Object.keys(S.rollen).filter(p => S.spieler[p] && (online(p) || p === PID)).length >= V.MAX_HELDEN;
    return `<div class="rollen">${V.ROLLEN_REIHE.map(r => {
      const R = V.ROLLEN[r];
      const wer = Object.keys(S.rollen).find(p => S.rollen[p] === r && S.spieler[p] && (online(p) || p === PID));
      const meins = wer === PID, belegt = wer && !meins, gesperrt = belegt || (!S.rollen[PID] && voll);
      return `<button class="rolle ${meins ? "meins" : ""} ${gesperrt ? "belegt" : ""}" data-rolle="${r}" ${gesperrt ? "disabled" : ""}>
        ${VB.held(r)}<b>${R.name}</b><small>${R.hp} Leben · ${R.kurz}</small>
        <span class="wer">${meins ? "Das bist du ✓" : belegt ? esc(sp(wer).name) : voll ? "" : "frei"}</span></button>`;
    }).join("")}</div>`;
  }
  function startbereit() {
    const da = Object.keys(S.rollen).filter(p => S.spieler[p] && online(p));
    return da.length >= (TEST ? 1 : 2);
  }
  // Partielänge: der Spielleiter wählt, alle sehen die Wahl
  function laengeHtml(host) {
    const DAUER = { 1: "1 Ebene, etwa 30 Minuten", 2: "2 Ebenen, etwa 1 Stunde", 3: "3 Ebenen, etwa 1½ Stunden", 4: "endlos: wie tief kommt ihr?" };
    const n = S.laenge || 2;
    const weg = n === 4 ? `${V.EBENEN.map(e => esc(e.name)).join(" → ")} → immer tiefer. Ab Ebene 4 wiederholen sich die Gegenden, stärker, mit gemischten Gegnern und einem Fluch je Ebene. Zwischen den Ebenen dürft ihr eure Talente kostenlos neu verteilen. Ab Stufe 20: Aufstieg und Ruhmespunkte.`
      : V.EBENEN.slice(0, n).map(e => esc(e.name)).join(" → ");
    return `<div class="karte"><h3>Partielänge</h3><div class="laengen vier">${[1, 2, 3, 4].map(i => `<button class="laenge ${i === n ? "an" : ""}" data-laenge="${i}" ${host ? "" : "disabled"} aria-pressed="${i === n}"><b>${V.LAENGEN[i]}</b><small>${DAUER[i]}</small></button>`).join("")}</div>
      <p class="leise klein">${weg}${host ? "" : ` · wählt ${esc(sp(S.host).name)}`}</p>${n === 4 ? bestenlisteHtml() : ""}</div>`;
  }
  // Bestenliste der Tiefe: liegt nur auf dem Handy des Spielleiters
  const bestenliste = () => (ls.get("vl:tiefe") || []).filter(x => x && x.ebene);
  function tiefeMerken() {
    if (rolle !== "host" || !S || S.phase !== "ende" || !V.endlos(S)) return;
    const l = bestenliste(), id = `${code}:${S.spielNr}`;
    if (l.some(x => x.id === id)) return;
    l.push({ id, ebene: S.ebene, raum: S.raumNr, namen: S.teilnehmer.map(p => sp(p).name), schwere: S.schwere || 2, flueche: (S.flueche || []).length, datum: Date.now() });
    l.sort((a, b) => b.ebene - a.ebene || b.raum - a.raum || a.datum - b.datum);
    ls.set("vl:tiefe", l.slice(0, 10));
  }
  function bestenlisteHtml() {
    const l = bestenliste();
    if (!l.length || rolle !== "host") return "";
    return `<h3>Bestenliste der Tiefe</h3><ol class="bestenliste">${l.slice(0, 5).map(x => `<li><b>Ebene ${x.ebene}</b>, Raum ${x.raum} · ${esc(x.namen.join(", "))} <span class="leise klein">· ${esc(V.SCHWERE[x.schwere].name)}${x.flueche ? ` · ${x.flueche} ☠` : ""} · ${new Date(x.datum).toLocaleDateString("de-DE")}</span></li>`).join("")}</ol>`;
  }
  // Schwierigkeit: ebenso vom Spielleiter gewählt
  function schwereHtml(host) {
    const n = S.schwere || 2, W = V.SCHWERE[n];
    const text = { 1: `Gegner schwächer, mehr Gold, die Rast heilt ${Math.round(V.SCHWERE[1].rast * 100)} %. Bewusstlose stehen nach dem Kampf mit halben Leben auf.`,
      2: "So wie bisher. Bewusstlose stehen nach dem Kampf mit 5 Leben auf.",
      3: `Gegner zäher und stärker, weniger Gold, mehr Elite-Räume, die Rast heilt nur ${Math.round(V.SCHWERE[3].rast * 100)} %.`,
      4: `Noch härter als Held: Gegner noch zäher und stärker, die Rast heilt nur ${Math.round(V.SCHWERE[4].rast * 100)} %. Bewusstlose stehen nach dem Kampf mit nur 1 Leben auf.` };
    return `<div class="karte"><h3>Schwierigkeit</h3><div class="laengen vier">${[1, 2, 3, 4].map(i => `<button class="laenge ${i === n ? "an" : ""}" data-schwere="${i}" ${host ? "" : "disabled"} aria-pressed="${i === n}"><b>${V.SCHWERE[i].name}</b><small>${esc(V.SCHWERE[i].kurz)}</small></button>`).join("")}</div>
      <p class="leise klein">${esc(W.name)}: ${text[n]}${host ? "" : ` · wählt ${esc(sp(S.host).name)}`}</p></div>`;
  }
  // Flüche: der Spielleiter wählt beliebig viele, sie machen nur die Gegner stärker
  function flucheHtml(host) {
    const an = S.flueche || [];
    return `<div class="karte"><h3>Flüche <small class="leise">${an.length ? an.length + " aktiv" : "keine"}</small></h3><p class="leise klein">Für mehr Herausforderung, beliebig kombinierbar. Sie machen nur die Gegner stärker. ☠ leicht, ☠☠ mittel, ☠☠☠ stark.</p>
      <div class="laengen vier">${Object.keys(V.FLUECHE).map(id => { const f = V.FLUECHE[id], ja = an.includes(id);
        return `<button class="laenge fluch ${ja ? "an" : ""}" data-fluch="${id}" ${host ? "" : "disabled"} aria-pressed="${ja}"><b>${esc(f.name)}</b><small class="totenkopf" aria-label="${["", "leicht", "mittel", "stark"][f.stufe]}">${"☠".repeat(f.stufe)}</small><small>${esc(f.text)}</small></button>`; }).join("")}</div>
      ${host ? "" : `<p class="leise klein">Wählt ${esc(sp(S.host).name)}.</p>`}</div>`;
  }
  function bildschirmLobby() {
    const host = rolle === "host";
    const leute = S.reihenfolge.filter(p => S.spieler[p] && (online(p) || p === PID));
    let qr = "";
    try { if (window.qrcode) { const q = qrcode(0, "M"); q.addData(link()); q.make(); qr = q.createSvgTag({ cellSize: 5, margin: 2, scalable: true }); } } catch (e) {}
    const ohneRolle = leute.filter(p => !S.rollen[p]);
    return `<header class="titel"><p class="etikett">Dungeons &amp; Disappointments · Raumcode</p><div class="code">${esc(code)}</div></header>
      ${qr ? `<div class="qr">${qr}</div>` : ""}
      <div class="reihe"><button class="knopf zweit" id="teilen">Link teilen</button><button class="knopf zweit" id="kopieren">Link kopieren</button></div>
      <div class="karte"><h2>Wähle deine Rolle</h2><p class="leise klein">Zehn Rollen, zwei bis sechs gehen hinab. Neue Fähigkeiten lernt jeder im Talentbaum.</p><p class="leise klein">Du spielst als <b>${esc(sp(PID).name)}</b><span data-du></span></p>${rollenKarten()}
        ${ohneRolle.length ? `<p class="leise klein">Noch ohne Rolle: ${ohneRolle.map(p => esc(sp(p).name)).join(", ")}${leute.length > V.MAX_HELDEN ? ". Wer keine Rolle hat, schaut zu." : ""}</p>` : ""}</div>
      ${laengeHtml(host)}
      ${schwereHtml(host)}
      ${flucheHtml(host)}
      <div class="karte"><h3>So geht's</h3><p class="leise klein">Auf der Karte stimmt ihr ab, welchen Raum ihr als Nächstes nehmt. Im Kampf wählt jeder in Ruhe seinen Zug, ausgeführt wird, wenn alle gewählt haben. Heilende Fähigkeiten holen Bewusstlose zurück. Beim Händler kauft jeder mit seinem eigenen Gold, Talentpunkte gibt es mit jeder Stufe. Am Ende jeder Ebene wartet ein Endgegner, danach ein Lager mit voller Heilung. Wenn alle fallen, ist das Spiel verloren.</p></div>
      ${host ? `<div class="unten"><button class="knopf" id="start" ${startbereit() ? "" : "disabled"}>${startbereit() ? "Abstieg beginnen" : "Mindestens 2 brauchen eine Rolle …"}</button></div>`
        : `<p class="leise mitte">Warte, bis ${esc(sp(S.host).name)} das Spiel startet.</p>`}
      <button class="link" id="verlassen">Raum verlassen</button>`;
  }

  const chiText = x => "Chi " + "●".repeat(x.chi || 0) + "○".repeat(Math.max(0, V.chiMax(x) - (x.chi || 0)));
  const liedText = x => (x.lieder || []).map(l => "♪ " + V.LIEDER[l]).join(" · ");
  const seelenText = x => "Seelen " + "●".repeat(x.seelen || 0) + "○".repeat(Math.max(0, V.seelenMax(x) - (x.seelen || 0)));
  // Diener des Nekromanten als kurze Zeile („Knochenkrieger 12/16“)
  const dienerText = p => ((S.kampf && S.kampf.diener) || []).filter(d => d.herr === p && d.hp > 0).map(d => `${d.name} ${d.hp}/${d.max}`).join(", ");
  // eine Zeile je Held; im Kampf mit Zustandsmarken und als Ziel antippbar
  function heldZeile(p, imKampf, ziel) {
    const x = S.helden[p], k = S.kampf;
    const marken = x.gefallen ? `<span class="marke">gefallen, schaut zu</span>` : imKampf ? [x.hp <= 0 ? `<span class="marke">bewusstlos</span>` : "", x.giftR > 0 && x.hp > 0 ? `<span class="marke gift">${x.giftArt === "Brand" ? "brennt" : "vergiftet"}</span>` : "", x.netz && x.hp > 0 ? `<span class="marke">im Netz</span>` : "", x.kokon ? `<span class="marke">im Kokon</span>` : "", x.stille > 0 && x.hp > 0 ? `<span class="marke">verstummt</span>` : "", x.wundbrand > 0 && x.hp > 0 ? `<span class="marke gift">Wundbrand</span>` : "", x.todesmal && x.hp > 0 ? `<span class="marke gift">Todesmal</span>` : "", x.rolle === "moench" && x.hp > 0 ? `<span class="marke">${chiText(x)}</span>` : "", x.rolle === "nekromant" ? `<span class="marke">${seelenText(x)}</span>` : "", x.rolle === "nekromant" && dienerText(p) ? `<span class="marke ok">${esc(dienerText(p))}</span>` : "", x.hp > 0 && (x.lieder || []).length ? `<span class="marke ok">${esc(liedText(x))}</span>` : "", x.hexentrank > 0 && x.hp > 0 ? `<span class="marke">Hexentrank</span>` : "", x.lebensbandR > 0 && x.hp > 0 ? `<span class="marke">Lebensband</span>` : "",
      x.wunden ? `<span class="marke">${x.wunden === 1 ? "Wunde" : x.wunden + " Wunden"} −${x.wundHp}</span>` : "", x.lauer ? `<span class="marke schatten">lauert</span>` : "", x.segen ? `<span class="marke">gesegnet</span>` : "",
      k && k.wahl[p] ? `<span class="marke ok">bereit</span>` : ""].join("") : (x.relikte || []).map(id => `<span class="marke relikt">${esc(V.RELIKTE[id].name)}</span>`).join("");
    const ast = V.hauptast(x);
    const unter = `${V.ROLLEN[x.rolle].name}${ast ? " · " + ast.name : ""} · Stufe ${x.stufe}${online(p) ? "" : " · nicht verbunden"}${imKampf ? "" : ` · ${x.gold} Gold · ${x.traenke} ${x.traenke === 1 ? "Trank" : "Tränke"}${x.wunden ? ` · ${x.wunden === 1 ? "Wunde" : x.wunden + " Wunden"} −${x.wundHp}` : ""}`}`;
    return `<button class="heldzeile ${x.hp <= 0 && !ziel ? "weg" : ""} ${ziel ? "ziel" : ""}" ${ziel ? `data-ziel="${p}"` : "disabled"}>
      ${VB.held(x.rolle)}<span class="mitte-sp"><span class="kopfzeile"><b>${esc(sp(p).name)}</b><small>${unter}</small></span>${balken(x.hp, x.max)}${marken ? `<span class="marken">${marken}</span>` : ""}</span>
      <span class="hp">${x.hp}<small>/${x.max}</small></span></button>`;
  }
  // zielArt: "held" (jeder), "anderer" (lebende andere) oder nichts
  function heldenLeiste(imKampf, zielArt) {
    const istZiel = p => zielArt === "held" || (zielArt === "anderer" && p !== PID && S.helden[p].hp > 0);
    return `<div class="heldenliste">${S.teilnehmer.map(p => heldZeile(p, imKampf, istZiel(p))).join("")}</div>`;
  }

  // Relikte des eigenen Helden: Fund wählen, Angebote annehmen, weitergeben, ablegen (nur außerhalb des Kampfes)
  function reliktKarte() {
    if (!mitspieler()) return "";
    const h = ich(), R = h.relikte || [], voll = R.length >= V.RELIKTE_MAX, RL = V.RELIKTE;
    const tauschbar = R.filter(r => !RL[r].fest);
    const andere = S.teilnehmer.filter(p => p !== PID);
    const meineAngebote = andere.filter(p => S.helden[p].angebot && S.helden[p].angebot.von === PID);
    if (!R.length && !(h.fund && h.fund.length) && !h.angebot && !meineAngebote.length) return "";
    let x = `<div class="karte"><div class="kopf"><h2>Deine Relikte</h2><span class="gold">${R.length}/${V.RELIKTE_MAX}</span></div>`;
    if (h.fund && h.fund.length) {
      x += `<div class="hinweis">${h.fund.length > 1 ? "Such dir eins aus" : "Das gehört jetzt dir"}${voll ? `. Deine ${V.RELIKTE_MAX} Plätze sind voll: Wähle, welches dafür liegen bleibt.` : "."}</div><div class="waren">`
        + h.fund.map(id => voll
          ? `<div class="ware relikt-ware"><b>${esc(RL[id].name)}</b><small>${esc(RL[id].text)}</small><span class="relikt-knoepfe">${tauschbar.map(r => `<button class="mini" data-rwahl="${id}" data-rab="${r}">statt ${esc(RL[r].name)}</button>`).join("")}</span></div>`
          : `<button class="ware" data-rwahl="${id}"><b>${esc(RL[id].name)}</b><span class="preis">nehmen</span><small>${esc(RL[id].text)}</small></button>`).join("")
        + `</div><button class="link" data-rverzicht="1">Keins nehmen</button>`;
    }
    if (h.angebot) {
      const a = h.angebot;
      x += `<div class="hinweis">${esc(sp(a.von).name)} bietet dir ${esc(RL[a.id].name)} an: ${esc(RL[a.id].text)}</div><div class="relikt-knoepfe">`
        + (voll ? tauschbar.map(r => `<button class="mini" data-rannehmen="1" data-rab="${r}">Tauschen gegen ${esc(RL[r].name)}</button>`).join("") : `<button class="mini" data-rannehmen="1">Annehmen</button>`)
        + `<button class="mini zweit" data-rablehnen="1">Ablehnen</button></div>`;
    }
    x += `<div class="waren">${R.map(id => {
      const an = meineAngebote.find(p => S.helden[p].angebot.id === id);
      return `<div class="ware relikt-ware"><b>${esc(RL[id].name)}</b><small>${esc(RL[id].text)}${id === "trophaeenkette" && S.kette ? ` Jetzt: +${S.kette}.` : ""}</small>
        <span class="relikt-knoepfe">${RL[id].fest ? "" : an ? `<span class="leise klein">angeboten an ${esc(sp(an).name)}</span><button class="mini zweit" data-rzurueck="${an}">zurücknehmen</button>`
          : andere.filter(p => !S.helden[p].angebot && !(S.helden[p].relikte || []).includes(id)).map(p => `<button class="mini" data-rgeben="${id}" data-ran="${p}">an ${esc(sp(p).name)}</button>`).join("") + `<button class="mini zweit" data-rablegen="${id}">ablegen</button>`}</span></div>`;
    }).join("")}</div>${R.length ? `<p class="leise klein">Weitergeben geht zwischen den Kämpfen. Der andere muss annehmen und kann dir dafür eins von seinen geben.</p>` : ""}</div>`;
    return x;
  }

  function bildschirmErkunden() {
    const e = S.entscheidung;
    if (e && e.art === "karte" && S.karte) return bildschirmKarte();
    let h = fortschritt() + buchseite(S.seite);
    if (e) {
      const meine = e.stimmen[PID];
      const offen = S.teilnehmer.filter(p => e.stimmen[p] === undefined);
      h += `${e.frage ? `<h2>${esc(e.frage)}</h2>` : ""}<div class="optionen">${e.optionen.map((o, i) => {
        const wer = S.teilnehmer.filter(p => e.stimmen[p] === i).map(p => esc(sp(p).name));
        return `<button class="option ${meine === i ? "meins" : ""}" data-stimme="${i}" ${mitspieler() ? "" : "disabled"}><b>${esc(o.text)}</b>${o.hinweis ? `<i>${esc(o.hinweis)}</i>` : ""}<span class="stimmen">${wer.join(", ")}</span></button>`;
      }).join("")}</div>
      <p class="leise klein mitte">${offen.length ? "Warte auf: " + offen.map(p => esc(sp(p).name)).join(", ") : ""}${e.optionen.length > 1 ? " · Bei Gleichstand entscheidet das Los." : ""}</p>
      ${rolle === "host" && offen.length && Object.keys(e.stimmen).length ? `<button class="link" id="beenden">Nicht warten, jetzt entscheiden</button>` : ""}`;
    }
    h += reliktKarte() + faehigkeitenKnopf() + karteAufklappen() + `<h3>Gruppe</h3>${heldenLeiste(false, false)}`;
    return h;
  }

  function bildschirmKampf() {
    const k = S.kampf, mh = ich(), lebt = mh && mh.hp > 0;
    const meineWahl = k.wahl[PID];
    const zielModus = auswahl && auswahl.ziel;
    let h = fortschritt();
    h += `<div class="kopf"><h2>${esc(S.seite.titel)} · Runde ${k.runde}</h2></div>`;
    if (k.runde === 1 && S.seite) h += `<div class="chronik"><p>${esc(S.seite.text[0])}</p></div>`;
    // Bühne: Gegner oben mit angekündigtem Zug, Helden unten; Ziele werden hier angetippt
    h += `<div class="buehne" id="buehne"></div>`;
    // Was die Gegner besonders macht (Erklärung zu den Schildern auf der Bühne)
    const zst = V.gegnerLebend(S).flatMap(g => V.zustand(S, g));
    const eig = [...new Set(V.gegnerLebend(S).flatMap(g => V.eigenschaften(g.art, g.zusatz)).concat(zst.includes("fliegt") ? ["fliegend"] : [], zst.includes("Wut") ? ["schnell"] : []))], schild = S.gegner.some(g => V.knochenschild(S, g));
    const fl = (S.flueche || []).concat(S.tiefenFluch && !(S.flueche || []).includes(S.tiefenFluch) ? [S.tiefenFluch] : []);
    if (eig.length || schild || fl.length) h += `<details class="chronik gegnerkunde"${k.runde === 1 || schild ? " open" : ""}><summary class="etikett">Gegner-Eigenschaften</summary>${schild ? `<p><b>Knochenschild:</b> Der Knochenkönig nimmt nur halben Schaden, solange ein Skelett steht.</p>` : ""}${eig.map(e => { const [n, t] = V.EIGENSCHAFTEN[e]; return `<p><b>${esc(n.charAt(0).toUpperCase() + n.slice(1))}:</b> ${esc(t)}</p>`; }).join("")}${fl.map(f => `<p><b>☠ Fluch ${esc(V.FLUECHE[f].name)}:</b> ${esc(V.FLUECHE[f].text)}</p>`).join("")}</details>`;
    // Große Züge, die sich mit genug Schaden in dieser Runde abbrechen lassen
    // Vernichtungsschlag: Wer schützt wen?
    for (const g of V.gegnerLebend(S)) { const x = (k.absicht || {})[g.id]; if (x && x.a === "vernichtung") { const n = (x.ziele || []).map(p => esc(sp(p).name)); h += `<div class="hinweis">💀 ${esc(g.name)} holt zum Vernichtungsschlag gegen ${n.join(" und ")} aus: fast alle Leben, Rüstung und Erstarren helfen nicht. Schützt ${n.length > 1 ? "sie" : n[0]} mit Schildwall, Spott, Obhut, Beschützen, Arkanem Schild oder Verstecken, oder heilt vorher voll.</div>`; } }
    for (const g of V.gegnerLebend(S)) { const x = (k.absicht || {})[g.id]; if (x && x.a === "todesmal") { const n = (x.ziele || []).map(p => esc(sp(p).name)).join(" und "); h += `<div class="hinweis">💀 Das Todesmal auf ${n} bricht diese Runde auf: fast alle Leben. Schützt ${n} mit Schildwall, Spott, Obhut, Beschützen, Arkanem Schild oder Verstecken, besiegt ${esc(g.name)} vorher oder heilt voll.</div>`; } }
    for (const g of V.gegnerLebend(S)) { const x = (k.absicht || {})[g.id]; if (x && x.schwelle) h += `<div class="hinweis">✋ ${esc(g.name)} holt aus: ${x.a === "ruf" ? "Verstärkung" : esc(x.name || "Flächenangriff")}. Macht ihm diese Runde zusammen ${x.schwelle} Schaden, dann bricht es ab.</div>`; }
    if (S.log && S.log.length) h += `<details class="chronik"><summary class="etikett">Was in Runde ${k.runde - 1} geschah</summary>${S.log.map(t => `<p>${esc(t)}</p>`).join("")}</details>`;
    // Eigene Wahl
    if (!mitspieler()) h += `<p class="leise mitte">Du schaust zu.</p>`;
    else if (!lebt) h += `<div class="hinweis">Du bist bewusstlos. Nur eine heilende Fähigkeit kann dich zurückholen.</div>`;
    else if (meineWahl && !auswahl) {
      const a0 = V.aktionenVon(mh).find(x => x.id === meineWahl.a), a = a0 ? { name: a0.name } : { name: meineWahl.a };
      const zn = meineWahl.ziel ? (S.gegner.find(g => g.id === meineWahl.ziel) || {}).name || sp(meineWahl.ziel).name : "";
      h += `<div class="karte"><p class="etikett">Dein Zug</p><h2>${esc(a.name)}${zn ? " → " + esc(zn) : ""}</h2><button class="knopf zweit" id="aendern">Ändern</button></div>`;
    } else {
      if (zielModus) h += `<div class="hinweis">${esc(auswahl.name)}: Tippe auf der Bühne auf ${zielModus === "gegner" ? "einen Gegner" : zielModus === "anderer" ? "einen anderen Helden" : "einen Helden"} (gelb umrandet).</div>`;
      h += `<p class="etikett">Dein Zug</p><div class="aktionen">${V.aktionenVon(mh).map(a => {
        const cd = mh.cd[a.id] || 0, meister = a.meister && cd > 50;
        const ohneZiel = a.ziel === "anderer" && !S.teilnehmer.some(p => p !== PID && S.helden[p].hp > 0);
        const brand = a.id === "trank" && mh.wundbrand > 0, chiFehlt = a.chi && (mh.chi || 0) < V.chiKosten(mh, a);
        const seele = V.seelenRufFrei(mh, a), gesperrt = V.sperre(S, PID, a), wartet = cd && !seele;
        const weckt = V.FLAECHE[a.id] ? V.gegnerLebend(S).filter(g => g.schlaf > 0).length : 0;
        return `<button class="aktion ${auswahl && auswahl.id === a.id ? "an" : ""}" data-aktion="${a.id}" ${wartet || ohneZiel || brand || chiFehlt || gesperrt ? "disabled" : ""}><b>${a.meister ? "★ " : ""}${esc(a.name)}${a.id === "trank" ? ` (${mh.traenke})` : ""}</b><small>${meister ? "Schon eingesetzt, im nächsten Kampf wieder" : brand ? "Wundbrand: Heilung wirkt gerade nicht" : chiFehlt ? `Braucht ${V.chiKosten(mh, a)} Chi, du hast ${mh.chi || 0}` : gesperrt ? esc(gesperrt) : seele ? `Kostet eine Seele (sonst bereit in ${cd} ${cd === 1 ? "Runde" : "Runden"})` : cd ? `Wieder bereit in ${cd} ${cd === 1 ? "Runde" : "Runden"}` : esc(a.text) + V.aktionZusatz(mh, a) + (weckt ? ` · ⚠ weckt ${weckt === 1 ? "einen Schlafenden" : weckt + " Schlafende"}` : "")}</small></button>`;
      }).join("")}</div>
      ${auswahl ? `<button class="link" id="abbrechen">Abbrechen</button>` : ""}`;
    }
    const fehlen = V.lebend(S).filter(p => !k.wahl[p]);
    if (fehlen.length) h += `<p class="leise klein mitte">Warte auf: ${fehlen.map(p => esc(sp(p).name)).join(", ")}</p>`;
    if (rolle === "host" && fehlen.some(p => !online(p))) h += `<button class="link" id="auto">Für nicht Verbundene automatisch ziehen</button>`;
    h += einstellungenHtml();
    return h;
  }

  // ---------- Talentbaum ----------
  // Oben der gezeichnete Baum (drei Äste, sechs Rauten), darunter der gewählte Ast als Liste.
  // Antippen einer Raute zeigt sie in der Liste, nochmal antippen lernt sie (wenn möglich).
  function talentBaumSvg(h) {
    const aeste = V.AESTE[h.rolle], X = [58, 165, 272], Y = i => 236 - i * 38;
    let s = `<svg class="talentbaum" viewBox="0 0 330 290" role="group" aria-label="Talentbaum">`;
    s += `<path d="M165 266V254" stroke="#2A2118" stroke-width="8" stroke-linecap="round"/><path d="M150 268q15-6 30 0" fill="none" stroke="#2A2118" stroke-width="3" stroke-linecap="round"/>`;
    X.forEach(x => { s += `<path d="M165 266Q165 252 ${x} 252V${Y(0)}" fill="none" stroke="#2A2118" stroke-width="${x === 165 ? 6 : 4.5}" stroke-linecap="round"/>`; });
    aeste.forEach((a, ai) => {
      const x = X[ai];
      for (let i = 1; i < 6; i++) { const an = V.hatKnoten(h, a.knoten[i - 1]) && V.hatKnoten(h, a.knoten[i]); s += `<path d="M${x} ${Y(i - 1)}V${Y(i)}" stroke="${an ? "#C99A2E" : "#8C7A6B"}" stroke-width="${an ? 4 : 2.5}" ${an ? "" : 'stroke-dasharray="4 4"'}/>`; }
      // Wahlknoten: zwei kleine Rauten nebeneinander
      a.knoten.flatMap((id, i) => V.TALENT[id].alt ? [[id, i, -13], [V.TALENT[id].alt, i, 13]] : [[id, i, 0]]).forEach(([id, i, dx]) => {
        const t = V.TALENT[id], hat = h.talente.includes(id), frei = !hat && V.talentWaehlbar(h, id), r = i === 5 ? 17 : dx ? 9 : 12;
        const fill = hat ? "#E8C24A" : frei ? "#FBF3E2" : "#D9CBB0", stroke = hat ? "#2A2118" : frei ? "#FF6B57" : "#8C7A6B";
        s += `<g class="t-knoten ${frei && h.punkte ? "t-frei" : ""} ${talentFokus === id ? "fokus" : ""}" data-tknoten="${id}" role="button" tabindex="0" aria-label="${esc(t.name)}${hat ? ", gelernt" : frei ? ", wählbar" : ", gesperrt"}" transform="translate(${x + dx} ${Y(i)})">
          <circle r="${r + 8}" fill="transparent"/>${talentFokus === id ? `<rect x="${-r - 6}" y="${-r - 6}" width="${2 * r + 12}" height="${2 * r + 12}" rx="3" transform="rotate(45)" fill="none" stroke="#2A2118" stroke-width="1.5" stroke-dasharray="3 3"/>` : ""}
          <rect x="${-r}" y="${-r}" width="${2 * r}" height="${2 * r}" rx="3" transform="rotate(45)" fill="${fill}" stroke="${stroke}" stroke-width="${frei ? 3 : 2}"/>
          ${i === 5 ? `<path d="M0-8l2.4 5 5.6.8-4 3.9 1 5.5L0 9.6l-5 2.6 1-5.5-4-3.9 5.6-.8z" fill="${hat ? "#B83A2A" : "#8C7A6B"}"/>` : hat ? `<path d="M-5 0l3.5 3.5L5-4" fill="none" stroke="#2A2118" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>` : ""}</g>`;
      });
      s += `<text x="${x}" y="282" text-anchor="middle" font-family="Alegreya, Georgia, serif" font-weight="700" font-size="14" fill="#2A2118">${esc(a.name)}</text>`;
    });
    return s + `</svg>`;
  }
  function bildschirmFaehigkeiten() {
    const h = ich(), st = h.stufe, naechste = V.epFuer(st + 1);
    const von = V.epFuer(st), q = (h.ep - von) / (naechste - von);
    const aeste = V.AESTE[h.rolle];
    if (talentAst === null) { const ha = V.hauptast(h); talentAst = ha ? Math.max(0, aeste.findIndex(a => a.name === ha.name)) : 0; }
    const ast = aeste[talentAst];
    const meisterGewaehlt = V.talenteVon(h).find(t => t.e.meister);
    const boni = Object.keys(V.STUFENBONUS).filter(x => st >= +x).map(x => V.STUFENBONUS[x]);
    return `<header class="titel"><p class="etikett">${V.ROLLEN[h.rolle].name} · ${esc(name)}</p><h1>Stufe ${st}</h1>
        <div class="balken"><i style="width:${Math.round(q * 100)}%"></i></div>
        <p class="leise klein">${h.ep} von ${naechste} Erfahrung bis Stufe ${st + 1} · Jede Stufe: +3 Höchstleben und ${st < V.AUFSTIEG_STUFE ? "1 Talentpunkt" : "1 Ruhmespunkt"}. Stufe 5, 10, 15 und 20 bringen noch etwas extra, ab Stufe 20 gibt es Ruhmespunkte.${boni.length ? " Du hast: " + boni.join(", ") + "." : ""}</p></header>
      <div class="hinweis">${h.punkte ? `Du hast ${h.punkte} ${h.punkte === 1 ? "Talentpunkt" : "Talentpunkte"}. Tippe eine Raute an, nochmal antippen lernt sie. Beim 2. und 4. Knoten jedes Asts wählst du eins von zwei Talenten.` : "Keine Punkte frei. Neue gibt es mit der nächsten Stufe oder beim Üben an der Rast."}</div>
      <div class="seite talentblatt">${talentBaumSvg(h)}</div>
      <div class="ast-reiter">${aeste.map((a, i) => `<button class="${i === talentAst ? "an" : ""}" data-tast="${i}">${esc(a.name)}<small>${a.knoten.filter(id => V.hatKnoten(h, id)).length}/6</small></button>`).join("")}</div>
      <p class="leise klein mitte">${esc(ast.kurz)}</p>
      <div class="waren">${ast.knoten.map((id0, i) => (V.TALENT[id0].alt ? [id0, V.TALENT[id0].alt] : [id0]).map((id, j, l) => {
        const t = V.TALENT[id], hat = h.talente.includes(id), frei = !hat && V.talentWaehlbar(h, id), andere = l.length > 1 && h.talente.includes(t.alt);
        const grund = hat ? "✓" : andere ? "andere gewählt" : frei ? (h.punkte ? "1 Punkt" : "kein Punkt") : i === 5 && meisterGewaehlt ? "nur eine" : "gesperrt";
        return `${l.length > 1 && j === 1 ? `<p class="oder">oder</p>` : ""}<button class="ware talent ${hat ? "gelernt" : ""} ${l.length > 1 ? "wahl" : ""} ${talentFokus === id ? "fokus" : ""} ${t.e.meister ? "meister" : ""}" data-talent="${id}" ${frei && h.punkte ? "" : "disabled"}>
          <b>${i + 1}${l.length > 1 ? "abc"[j] : ""}. ${t.e.meister ? "★ " : ""}${esc(t.name)}</b><span class="preis ${hat || (frei && h.punkte) ? "" : "leise-preis"}">${grund}</span><small>${esc(t.text)}${i === 5 && meisterGewaehlt && !hat ? ` Du hast schon ${esc(meisterGewaehlt.name)} als Meisterfähigkeit.` : ""}</small></button>`;
      }).join("")).join("")}</div>
      ${aufstiegHtml(h)}
      <h3>Deine Fähigkeiten</h3>
      <div class="faehigkeitsliste">${V.aktionenVon(h).filter(a => a.id !== "trank").map(a => `<p><b>${a.meister ? "★ " : ""}${esc(a.name)}</b> <span class="leise">${esc(a.text)}${esc(V.aktionZusatz(h, a))}</span></p>`).join("")}</div>
      ${(h.relikte || []).length ? `<h3>Deine Relikte</h3><div class="faehigkeitsliste">${h.relikte.map(id => `<p><b>${esc(V.RELIKTE[id].name)}</b> <span class="leise">${esc(V.RELIKTE[id].text)}</span></p>`).join("")}</div>` : ""}
      ${V.umverteilenPreis(S) !== null ? umverteilenHtml(h) : ""}
      <div class="unten"><button class="knopf" id="zurueck-f">Zurück</button></div>`;
  }
  // Aufstieg (ab Stufe 20, zwei Spezialisierungen, nur eine wählbar) und Ruhmesboni, bezahlt mit Ruhmespunkten
  function aufstiegHtml(h) {
    const spez = V.AUFSTIEG_AESTE[h.rolle], ab = h.stufe >= V.AUFSTIEG_STUFE, r = h.ruhm || 0;
    const gewaehlt = spez.find(a => a.knoten.some(id => h.talente.includes(id)));
    let x = `<div class="karte aufstieg"><h2>Aufstieg${ab ? ` <small class="leise">${r} ${r === 1 ? "Ruhmespunkt" : "Ruhmespunkte"}</small>` : ""}</h2>
      <p class="leise klein">${ab ? "Wähle eine Spezialisierung. Ihre Knoten kosten je 1 Ruhmespunkt, der letzte ist eine zweite Meisterfähigkeit." : `Ab Stufe ${V.AUFSTIEG_STUFE} wählst du eine von zwei Spezialisierungen. Jede Stufe danach bringt einen Ruhmespunkt.`}</p>`;
    for (const a of spez) {
      if (gewaehlt && gewaehlt !== a) continue;
      x += `<h3>${esc(a.name)} <small class="leise">${esc(a.kurz)}</small></h3><div class="waren">${a.knoten.map((id, i) => {
        const t = V.TALENT[id], hat = h.talente.includes(id), frei = !hat && V.talentWaehlbar(h, id);
        const grund = hat ? "✓" : frei ? (r ? "1 Ruhm" : "kein Punkt") : ab ? "gesperrt" : `ab Stufe ${V.AUFSTIEG_STUFE}`;
        return `<button class="ware talent ${hat ? "gelernt" : ""} ${t.e.meister ? "meister" : ""}" data-talent="${id}" ${frei && r ? "" : "disabled"}>
          <b>${i + 1}. ${t.e.meister ? "★ " : ""}${esc(t.name)}</b><span class="preis ${hat || (frei && r) ? "" : "leise-preis"}">${grund}</span><small>${esc(t.text)}</small></button>`;
      }).join("")}</div>`;
    }
    if (ab) {
      x += `<h3>Ruhmesboni</h3><p class="leise klein">Lassen sich mehrmals kaufen und bleiben für die ganze Partie.</p><div class="waren">${Object.keys(V.RUHM).map(id => {
        const R = V.RUHM[id], n = V.ruhmVon(h, id), voll = n >= R.max;
        return `<button class="ware" data-ruhm="${id}" ${!voll && r ? "" : "disabled"}><b>${esc(R.name)}${n ? ` ×${n}` : ""}</b><span class="preis ${!voll && r ? "" : "leise-preis"}">${voll ? "voll" : "1 Ruhm"}</span><small>${esc(R.text)}${R.max < 99 ? ` (höchstens ${R.max}×)` : ""}</small></button>`;
      }).join("")}</div>`;
    }
    return x + `</div>`;
  }
  function umverteilenHtml(h) {
    const vergeben = h.talente.length, preis = V.umverteilenPreis(S);
    return `<div class="karte"><h2>${preis ? "Am Schrein" : "Im Lager"}</h2><p class="leise klein">Alle Talente vergessen: Du bekommst deine ${vergeben} Punkte zurück und verteilst sie neu${preis ? "" : ". In der Tiefe kostet das zwischen zwei Ebenen nichts"}.</p>
      <button class="knopf zweit" id="umverteilen" ${vergeben && h.gold >= preis ? "" : "disabled"}>Punkte neu verteilen${preis ? ` (${preis} Gold)` : " (kostenlos)"}</button>
      ${!vergeben ? `<p class="leise klein">Du hast noch keine Punkte vergeben.</p>` : h.gold < preis ? `<p class="leise klein">Du hast nicht genug Gold.</p>` : ""}</div>`;
  }

  function bildschirmLager() {
    const L = S.lager, mh = ich(), fertig = L.fertig[PID];
    const offen = S.teilnehmer.filter(p => !L.fertig[p]);
    let h = fortschritt() + buchseite(S.seite);
    if (mitspieler()) {
      const gelernt = [];
      h += `<div class="karte"><div class="kopf"><h2>Dein Einkauf</h2><span class="gold">${mh.gold} Gold</span></div>
        <div class="ausruestung"><span class="marke">Waffe +${mh.waffe}</span><span class="marke">Rüstung −${mh.ruestung}</span><span class="marke">${mh.hp}/${mh.max} Leben</span><span class="marke">${mh.traenke} ${mh.traenke === 1 ? "Trank" : "Tränke"}</span>${gelernt.map(n => `<span class="marke schatten">${esc(n)}</span>`).join("")}</div>
        <div class="waren">${V.angebot(mh, S).map(w => `<button class="ware ${w.faehigkeit ? "faehigkeit" : ""} ${w.aus ? "aus" : ""}" data-kauf="${w.id}" ${w.aus || w.preis > mh.gold || fertig ? "disabled" : ""}>
          <b>${esc(w.name)}</b><span class="preis">${w.aus ? "✓" : w.preis + " G"}</span><small>${esc(w.text)}</small></button>`).join("")}</div>
        ${V.reliktAngebot(S, PID).length ? `<h3>Relikte</h3><div class="waren">${V.reliktAngebot(S, PID).map(w => `<button class="ware relikt-kauf" data-kauf="${w.id}" ${w.aus || w.preis > mh.gold || fertig ? "disabled" : ""}>
          <b>${esc(w.name)}</b><span class="preis">${w.preis} G</span><small>${esc(w.text)}${w.aus ? " (Deine Plätze sind voll.)" : ""}</small></button>`).join("")}</div>` : ""}</div>` + reliktKarte();
      h += `<div class="unten"><button class="knopf ${fertig ? "zweit" : ""}" id="fertig">${fertig ? "Doch noch einkaufen" : S.ebeneFertig ? "Fertig, weiter hinab" : "Fertig, weiterziehen"}</button>
        <p class="leise klein mitte">${offen.length ? "Noch beim Händler: " + offen.map(p => esc(sp(p).name)).join(", ") : ""}</p>
        ${rolle === "host" && offen.length && offen.length < S.teilnehmer.length ? `<button class="link" id="beenden">Nicht warten, weiterziehen</button>` : ""}</div>`;
    } else h += `<p class="leise mitte">Die Helden kaufen ein. Noch beim Händler: ${offen.map(p => esc(sp(p).name)).join(", ")}</p>`;
    h += faehigkeitenKnopf() + karteAufklappen();
    if (L.kaeufe.length) h += `<p class="kaeufe">${L.kaeufe.slice(-6).map(k => `${esc(sp(k.pid).name)}: ${esc(k.name)}`).join(" · ")}</p>`;
    h += `<h3>Gruppe</h3>${heldenLeiste(false, null)}`;
    return h;
  }

  function bildschirmEnde() {
    const sieg = S.ergebnis === "sieg";
    return `<p class="etikett mitte">${V.endlos(S) ? `Die Tiefe: bis Ebene ${S.ebene} gekommen, ` : `${sieg ? "Sieg" : "Niederlage"} · ${(S.ebenen || 1) > 1 ? `Ebene ${S.ebene} von ${S.ebenen}, ` : ""}`}Raum ${S.raumNr} von ${V.RAEUME} · ${V.SCHWERE[S.schwere || 2].name}${(S.flueche || []).length ? ` · Flüche: ${S.flueche.map(f => esc(V.FLUECHE[f].name)).join(", ")}` : ""}</p>${buchseite(S.seite)}${V.endlos(S) && rolle === "host" ? `<div class="karte">${bestenlisteHtml()}</div>` : ""}${karteAufklappen()}
      <div class="karte"><h2>Die Helden</h2>
        <table class="werte"><tr><th>Held</th><th>Schaden</th><th>Geheilt</th><th>K.&nbsp;o.</th><th>Gold</th></tr>
        ${S.teilnehmer.map(p => { const x = S.helden[p]; return `<tr><td>${esc(sp(p).name)}<br><span class="leise klein">${V.ROLLEN[x.rolle].name} · Stufe ${x.stufe}</span></td><td>${x.stats.schaden}</td><td>${x.stats.geheilt}</td><td>${x.stats.umgefallen}</td><td>${x.gold}</td></tr>`; }).join("")}</table></div>
      ${rolle === "host" ? laengeHtml(true) + schwereHtml(true) + flucheHtml(true) : ""}
      ${rolle === "host" ? `<div class="unten"><button class="knopf" id="nochmal">Nochmal hinab</button><button class="knopf zweit" id="lobby">Rollen neu wählen</button></div>` : `<p class="leise mitte">${esc(sp(S.host).name)} kann eine neue Runde starten.</p>`}
      <button class="link" id="verlassen">Raum verlassen</button>`;
  }

  function binden() {
    if ($("buehne") && S && S.phase === "kampf" && !wiedergabe) VBuehne.zeichne($("buehne"), buehnenDaten(auswahl && auswahl.ziel));
    bindeEinstellungen();
    const nameAus = () => { const n = ($("name").value || "").trim().slice(0, 20); if (!n) { $("name").focus(); return null; } name = n; ls.set("slf:name", n); return n; };
    if ($("uebernehmen")) $("uebernehmen").onclick = uebernehmen;
    if ($("neu")) $("neu").onclick = () => { if (nameAus()) neuesSpiel(); };
    if ($("beitreten")) $("beitreten").onclick = () => {
      if (!nameAus()) return;
      const c = ($("code").value || "").toUpperCase().replace(/[^A-Z0-9]/g, ""); if (c.length !== 4) { $("code").focus(); return; }
      code = c; location.replace("?raum=" + code + testTeil());   // neu laden: war ich hier Spielleiter, geht es als Spielleiter weiter
    };
    if ($("mitspielen")) $("mitspielen").onclick = () => { if (nameAus()) clientStarten(); };
    if ($("teilen")) $("teilen").onclick = () => { if (navigator.share) navigator.share({ title: "Dungeons & Disappointments", text: "Komm mit ins Verlies! Raum " + code, url: link() }).catch(() => {}); else kopieren(); };
    if ($("kopieren")) $("kopieren").onclick = kopieren;
    document.querySelectorAll("[data-rolle]").forEach(b => b.onclick = () => tun({ t: "rolle", rolle: S.rollen[PID] === b.dataset.rolle ? null : b.dataset.rolle }));
    const starten = () => tun({ t: "start", anwesend: S.reihenfolge.filter(p => online(p)), mindestens: TEST ? 1 : 2 });
    if ($("start")) $("start").onclick = starten;
    if ($("nochmal")) $("nochmal").onclick = starten;
    if ($("lobby")) $("lobby").onclick = () => tun({ t: "neustart" });
    document.querySelectorAll("[data-schwere]").forEach(b => b.onclick = () => tun({ t: "schwere", n: +b.dataset.schwere }));
    document.querySelectorAll("[data-fluch]").forEach(b => b.onclick = () => tun({ t: "fluch", id: b.dataset.fluch }));
    document.querySelectorAll("[data-laenge]").forEach(b => b.onclick = () => tun({ t: "laenge", n: +b.dataset.laenge }));
    if ($("verlassen")) $("verlassen").onclick = verlassen;
    document.querySelectorAll("[data-stimme]").forEach(b => {
      b.onclick = () => tun({ t: "stimme", i: +b.dataset.stimme, nr: S.spielNr });
      if (b.tagName !== "BUTTON") b.onkeydown = ev => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); b.onclick(); } };
    });
    if ($("beenden")) $("beenden").onclick = () => tun({ t: "beenden" });
    document.querySelectorAll("[data-kauf]").forEach(b => b.onclick = () => tun({ t: "kaufen", id: b.dataset.kauf, nr: S.spielNr }));
    const rel = (art, x) => tun(Object.assign({ t: "relikt", art, nr: S.spielNr }, x));
    document.querySelectorAll("[data-rwahl]").forEach(b => b.onclick = () => rel("waehlen", { id: b.dataset.rwahl, ab: b.dataset.rab }));
    document.querySelectorAll("[data-rverzicht]").forEach(b => b.onclick = () => { if (confirm("Wirklich kein Relikt nehmen?")) rel("verzichten"); });
    document.querySelectorAll("[data-rannehmen]").forEach(b => b.onclick = () => rel("annehmen", { ab: b.dataset.rab }));
    document.querySelectorAll("[data-rablehnen]").forEach(b => b.onclick = () => rel("ablehnen"));
    document.querySelectorAll("[data-rgeben]").forEach(b => b.onclick = () => rel("geben", { id: b.dataset.rgeben, an: b.dataset.ran }));
    document.querySelectorAll("[data-rzurueck]").forEach(b => b.onclick = () => rel("zuruecknehmen", { an: b.dataset.rzurueck }));
    document.querySelectorAll("[data-rablegen]").forEach(b => b.onclick = () => { if (confirm(V.RELIKTE[b.dataset.rablegen].name + " ablegen? Es ist dann weg.")) rel("ablegen", { id: b.dataset.rablegen }); });
    if ($("faehigkeiten")) $("faehigkeiten").onclick = () => { zeigeFaehigkeiten = true; talentAst = null; talentFokus = null; letzteSig = ""; window.scrollTo(0, 0); render(); };
    if ($("zurueck-f")) $("zurueck-f").onclick = () => { zeigeFaehigkeiten = false; letzteSig = ""; window.scrollTo(0, 0); render(); };
    const lernen = id => { tun({ t: "talent", id, nr: S.spielNr }); talentFokus = id; letzteSig = ""; render(); };
    document.querySelectorAll("[data-talent]").forEach(b => b.onclick = () => lernen(b.dataset.talent));
    document.querySelectorAll("[data-ruhm]").forEach(b => b.onclick = () => { tun({ t: "ruhm", id: b.dataset.ruhm, nr: S.spielNr }); letzteSig = ""; render(); });
    document.querySelectorAll("[data-tast]").forEach(b => b.onclick = () => { talentAst = +b.dataset.tast; talentFokus = null; letzteSig = ""; render(); });
    document.querySelectorAll("[data-tknoten]").forEach(b => {
      b.onclick = () => {
        const id = b.dataset.tknoten, h = ich();
        if (talentFokus === id && h.punkte && V.talentWaehlbar(h, id)) { lernen(id); return; }
        talentFokus = id; talentAst = V.AESTE[h.rolle].findIndex(a => a.id === V.TALENT[id].ast); letzteSig = ""; render();
        const z = document.querySelector(`[data-talent="${id}"]`); if (z) z.scrollIntoView({ block: "nearest", behavior: "smooth" });
      };
      b.onkeydown = ev => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); b.onclick(); } };
    });
    if ($("kartenklapp")) $("kartenklapp").ontoggle = e => { karteOffen = e.target.open; };
    if ($("umverteilen")) $("umverteilen").onclick = () => tun({ t: "umverteilen", nr: S.spielNr });
    if ($("fertig")) $("fertig").onclick = () => tun({ t: "fertig", wert: !S.lager.fertig[PID], nr: S.spielNr });
    if ($("auto")) $("auto").onclick = () => tun({ t: "auto" });
    // Kampf
    const waehlen = (a, ziel) => { auswahl = null; tun({ t: "wahl", runde: S.kampf.runde, a, ziel }); letzteSig = ""; render(); };
    document.querySelectorAll("[data-aktion]").forEach(b => b.onclick = () => {
      const a = V.aktionenVon(ich()).find(x => x.id === b.dataset.aktion);
      if (!a) return;
      if (!a.ziel) { waehlen(a.id, null); return; }
      const lebendeGegner = V.gegnerLebend(S);
      if (a.ziel === "gegner" && lebendeGegner.length === 1) { waehlen(a.id, lebendeGegner[0].id); return; }
      const andere = S.teilnehmer.filter(p => p !== PID && S.helden[p].hp > 0);
      if (a.ziel === "anderer" && andere.length === 1) { waehlen(a.id, andere[0]); return; }
      auswahl = a; letzteSig = ""; render();
    });
    document.querySelectorAll("[data-ziel]").forEach(b => b.onclick = () => { if (auswahl) waehlen(auswahl.id, b.dataset.ziel); });
    if ($("abbrechen")) $("abbrechen").onclick = () => { auswahl = null; letzteSig = ""; render(); };
    if ($("aendern")) $("aendern").onclick = () => { tun({ t: "wahl", runde: S.kampf.runde, a: null }); letzteSig = ""; render(); };
  }
  function kopieren() {
    const b = document.getElementById("kopieren");
    const fertig = () => { if (b) { b.textContent = "Kopiert"; setTimeout(() => { b.textContent = "Link kopieren"; }, 1500); } };
    try { navigator.clipboard.writeText(link()).then(fertig, () => prompt("Link kopieren:", link())); } catch (e) { prompt("Link kopieren:", link()); }
  }

  // ---------- Start ----------
  if (typeof Peer === "undefined") { app.innerHTML = `<div class="mitte"><p>Die Verbindungsbibliothek konnte nicht geladen werden. Bitte Internetverbindung prüfen und neu laden.</p></div>`; return; }
  if (code) {
    const gespeichert = ls.get("vl:host:" + code);
    if (gespeichert) fortsetzenAlsHost(gespeichert);
    else if (name) clientStarten();
    else render();
  } else render();
  window.__vl = { get S() { return S; }, get rolle() { return rolle; }, get verbunden() { return verbunden; }, PID, tun: TEST ? tun : undefined };
})();
