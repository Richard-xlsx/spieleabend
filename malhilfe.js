// Gemeinsame Malhilfen für Pinselpost, Malalarm und Umschreiben:
// eine feste Farbleiste (nach Farbkreis sortiert) und Zoomen mit zwei Fingern auf Mal- und Anzeigeflächen.
// Striche speichern den Farbcode (#RRGGBB); alte Striche mit Farbnummer zeichnet jedes Spiel mit seiner alten Liste.
(function () {
  const FARBEN = [
    ["#F2B705", "Gelb"], ["#F97316", "Orange"], ["#E23B2E", "Rot"], ["#E86FB0", "Rosa"], ["#8B5CF6", "Lila"],
    ["#2F6FDE", "Blau"], ["#38BDF8", "Hellblau"], ["#2E9B4F", "Grün"], ["#84CC16", "Hellgrün"], ["#8B5A2B", "Braun"],
    ["#F1C27D", "Beige"], ["#9CA3AF", "Grau"], ["#16161D", "Schwarz"], ["#FFFFFF", "Radiergummi"]];
  const STANDARD = "#16161D";
  // Radiergummi-Symbol: schräger Gummi, vorne rosa, hinten blau, mit Krümeln
  const RADIERER = `<svg viewBox="2 2 20 20" width="28" height="28" aria-hidden="true" style="display:block;margin:auto"><g transform="rotate(-35 12 12)" stroke="#16161D" stroke-width="1.6" stroke-linejoin="round"><rect x="3" y="8" width="18" height="8" rx="2" fill="#7FB2FF"/><path d="M5 8h6v8H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2z" fill="#F4A6B8"/></g><path d="M5 21h4M11 21h2" stroke="#16161D" stroke-width="1.6" stroke-linecap="round"/></svg>`;
  const esc = s => String(s).replace(/"/g, "&quot;");

  let stilDa = false;
  function stil() {
    if (stilDa) return; stilDa = true;
    const s = document.createElement("style");
    s.textContent = `.farbleiste{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:8px;justify-items:center}
.farbleiste .farbe{width:38px;height:38px;max-width:100%}
.zoombar{position:relative;overflow:hidden}
.zoombar canvas{touch-action:none}
.ganzesbild{position:absolute;right:8px;top:8px;z-index:2;appearance:none;border:0;border-radius:999px;padding:6px 12px;font:600 .8rem system-ui,sans-serif;background:rgba(22,22,29,.78);color:#fff;cursor:pointer}
.ganzesbild[hidden]{display:none}`;
    document.head.appendChild(s);
  }

  // Farbknöpfe; aktiv = gewählter Farbcode
  function farbKnoepfe(aktiv) {
    stil();
    return `<div class="farbleiste">${FARBEN.map(([f, n]) => `<button type="button" class="farbe ${String(aktiv).toUpperCase() === f ? "an" : ""}" data-farbe="${f}" style="background:${f}" aria-label="${esc(n)}" title="${esc(n)}">${n === "Radiergummi" ? RADIERER : ""}</button>`).join("")}</div>`;
  }
  // Klicks auf die Farbknöpfe verbinden; waehle(f) bekommt den Farbcode
  function farbenBinden(waehle) {
    document.querySelectorAll(".farbleiste [data-farbe]").forEach(b => b.onclick = () => {
      document.querySelectorAll(".farbleiste [data-farbe]").forEach(x => x.classList.toggle("an", x === b));
      waehle(b.dataset.farbe);
    });
  }

  // Zoomen: zwei Finger vergrößern und verschieben. Auf reinen Anzeigeflächen (malen: false) verschiebt ein Finger
  // das vergrößerte Bild; ist es nicht vergrößert, scrollt ein Finger die Seite wie gewohnt.
  // o.key: Ansicht bleibt für dieses Bild erhalten, auch wenn die Fläche neu gebaut wird
  // o.neu(): Bild in der aktuellen Leinwandgröße neu zeichnen; o.abbrechen(): angefangenen Strich verwerfen
  const ansichten = new Map();
  function zoom(box, cv, o) {
    stil();
    o = o || {};
    const key = String(o.key || "");
    let a = ansichten.get(key);
    if (!a) { a = { z: 1, x: 0, y: 0 }; ansichten.set(key, a); if (ansichten.size > 30) ansichten.delete(ansichten.keys().next().value); }
    const breite = parseFloat(cv.style.width) || cv.clientWidth, hoehe = parseFloat(cv.style.height) || cv.clientHeight;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    box.classList.add("zoombar");
    let knopf = box.querySelector(".ganzesbild");
    if (!knopf) { knopf = document.createElement("button"); knopf.type = "button"; knopf.className = "ganzesbild"; knopf.textContent = "Ganzes Bild"; box.appendChild(knopf); }
    cv.style.transformOrigin = "0 0";
    const begrenzen = () => {
      a.x = Math.min(0, Math.max(breite - breite * a.z, a.x));
      a.y = Math.min(0, Math.max(hoehe - hoehe * a.z, a.y));
    };
    const zeigen = () => { cv.style.transform = `translate(${a.x}px,${a.y}px) scale(${a.z})`; knopf.hidden = a.z <= 1.01; };
    const schaerfen = () => {                  // nach dem Zoomen in passender Auflösung neu zeichnen
      const f = Math.min(4, dpr * a.z), w = Math.round(breite * f), h = Math.round(hoehe * f);
      if (cv.width !== w) { cv.width = w; cv.height = h; if (o.neu) o.neu(); }
    };
    knopf.onclick = ev => { ev.stopPropagation(); a.z = 1; a.x = 0; a.y = 0; zeigen(); schaerfen(); };
    const finger = new Map(); let zwick = null, schieben = null, gesperrt = false;
    const mitte = () => {
      const [p, q] = [...finger.values()], r = box.getBoundingClientRect();
      return { x: (p.x + q.x) / 2 - r.left, y: (p.y + q.y) / 2 - r.top, d: Math.hypot(p.x - q.x, p.y - q.y) || 1 };
    };
    const zuruecksetzen = () => { finger.clear(); if (zwick) { zwick = null; schaerfen(); } schieben = null; gesperrt = false; };
    box.addEventListener("gesturestart", ev => ev.preventDefault());
    cv.addEventListener("pointerdown", ev => {
      if (ev.pointerType === "mouse") return;
      // Erster Finger einer neuen Berührung: Reste von Fingern, deren Loslassen verloren ging, wegräumen.
      // (Sonst zählt jeder neue Finger als „zweiter“, man kann nicht mehr malen und das Zoomen springt.)
      if (ev.isPrimary) zuruecksetzen();
      try { cv.setPointerCapture(ev.pointerId); } catch (e) {}   // Loslassen auch außerhalb der Fläche mitbekommen
      finger.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (finger.size === 2) {
        ev.preventDefault();
        if (o.abbrechen) o.abbrechen();
        zwick = { m: mitte(), z: a.z, x: a.x, y: a.y }; schieben = null; gesperrt = true;
      } else if (finger.size === 1 && !o.malen) {
        schieben = { sx: ev.clientX, sy: ev.clientY, x: a.x, y: a.y, scroll: window.scrollY };
      }
    });
    cv.addEventListener("pointermove", ev => {
      if (!finger.has(ev.pointerId)) return;
      finger.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (zwick && finger.size >= 2) {
        ev.preventDefault();
        const m = mitte(), z = Math.max(1, Math.min(4, zwick.z * m.d / zwick.m.d));
        const cx = (zwick.m.x - zwick.x) / zwick.z, cy = (zwick.m.y - zwick.y) / zwick.z;   // Punkt unter den Fingern bleibt dort
        a.z = z < 1.08 ? 1 : z; a.x = m.x - cx * a.z; a.y = m.y - cy * a.z; begrenzen(); zeigen();   // knapp über 1: einrasten
      } else if (schieben && finger.size === 1) {
        ev.preventDefault();
        const dx = ev.clientX - schieben.sx, dy = ev.clientY - schieben.sy;
        if (a.z > 1.01) { a.x = schieben.x + dx; a.y = schieben.y + dy; begrenzen(); zeigen(); }
        else window.scrollTo(0, schieben.scroll - dy);   // nicht vergrößert: Seite scrollen wie sonst
      }
    });
    const ende = ev => {
      if (!finger.has(ev.pointerId)) return;
      finger.delete(ev.pointerId);
      if (zwick && finger.size < 2) { zwick = null; schaerfen(); }
      if (!finger.size) { gesperrt = false; schieben = null; }
    };
    cv.addEventListener("pointerup", ende); cv.addEventListener("pointercancel", ende); cv.addEventListener("lostpointercapture", ende);
    // Doppeltipp mit zwei Fingern: zurück zum ganzen Bild
    let zweiTipp = 0;
    cv.addEventListener("touchend", ev => {
      if (ev.touches.length || ev.changedTouches.length < 2 || a.z <= 1.01) return;
      const t = Date.now(); if (t - zweiTipp < 400) { knopf.onclick(ev); zweiTipp = 0; } else zweiTipp = t;
    });
    document.addEventListener("visibilitychange", zuruecksetzen);
    window.addEventListener("blur", zuruecksetzen);
    seitenzoomSperre();
    zeigen(); schaerfen();
    return { gesperrt: () => gesperrt || finger.size > 1, get z() { return a.z; } };
  }

  // Seitenzoom: Liegt beim Zoomen ein Finger auf der Malfläche und einer daneben, vergrößert der Browser die ganze Seite.
  // Danach füllt die Fläche den Bildschirm, nimmt jede Geste selbst und man kommt nicht mehr heraus. Darum: Solange
  // eine Mal- oder Bildfläche zu sehen ist, wird die Seite nicht mit zwei Fingern gezoomt. Ist sie doch vergrößert
  // (älteres Handy, Doppeltipp …), erscheint unten „Seite zurücksetzen“.
  let sperreDa = false;
  function seitenzoomSperre() {
    if (sperreDa) return; sperreDa = true;
    const aktiv = () => !!document.querySelector(".zoombar");
    document.addEventListener("gesturestart", ev => { if (aktiv()) ev.preventDefault(); });
    document.addEventListener("touchmove", ev => { if (ev.touches.length > 1 && aktiv() && ev.cancelable) ev.preventDefault(); }, { passive: false });
    const vv = window.visualViewport; if (!vv) return;
    const knopf = document.createElement("button");
    knopf.type = "button"; knopf.className = "seitezurueck"; knopf.textContent = "Seite zurücksetzen"; knopf.hidden = true;
    const css = document.createElement("style");
    css.textContent = `.seitezurueck{position:fixed;left:0;top:0;transform-origin:0 0;z-index:2147483000;appearance:none;border:0;border-radius:999px;padding:10px 18px;font:700 .95rem system-ui,sans-serif;white-space:nowrap;background:#16161D;color:#fff;box-shadow:0 4px 14px rgba(0,0,0,.35);cursor:pointer}.seitezurueck[hidden]{display:none}`;
    document.head.appendChild(css); document.body.appendChild(knopf);
    const meta = document.querySelector('meta[name="viewport"]');
    knopf.onclick = () => {
      if (meta) {                                  // Trick: kurz „maximum-scale=1“ setzt den Zoom zurück
        const alt = meta.getAttribute("content");
        meta.setAttribute("content", alt.replace(/,?\s*maximum-scale=[^,]*/g, "") + ",maximum-scale=1");
        setTimeout(() => meta.setAttribute("content", alt), 400);
      }
      window.scrollTo(0, window.scrollY);
      setTimeout(pruefen, 500);
    };
    // Der Knopf sitzt unten mittig im sichtbaren Ausschnitt und bleibt trotz Seitenzoom gleich groß
    function pruefen() {
      const gross = vv.scale > 1.05 && aktiv();
      knopf.hidden = !gross;
      if (gross) knopf.style.transform = `translate(${vv.offsetLeft + vv.width / 2}px,${vv.offsetTop + vv.height - 16 / vv.scale}px) scale(${1 / vv.scale}) translate(-50%,-100%)`;
    }
    vv.addEventListener("resize", pruefen); vv.addEventListener("scroll", pruefen);
  }

  // ---------- Bild zeichnen (alle drei Malspiele) ----------
  // Striche: { f: Farbe, d: Dicke 1..3, p: [x0,y0,x1,y1,…] } in 0..1000 × 0..750.
  // d: 0 heißt Füllen (Farbeimer) am Punkt p[0], p[1]: füllt die zusammenhängende Fläche gleicher Farbe.
  // stil(s) liefert { farbe, breite } (breite in 0..1000-Einheiten); bis = nur so viele Punkte (für Animationen).
  // Füllen braucht die Pixel: Damit das bei jedem Neuzeichnen nicht neu gerechnet wird, merkt sich jede Leinwand
  // das Bild bis zum letzten Füllen und zeichnet nur die Striche danach neu.
  const zwischen = new WeakMap();
  const pruef = (striche, bis) => { let h = bis; for (let i = 0; i <= bis; i++) { const p = striche[i].p; h = (h * 31 + p.length * 7 + (p[0] | 0) + (p[p.length - 1] | 0) * 3 + (striche[i].d | 0)) % 1e9; } return h; };
  function bild(ctx, w, h, striche, stil, bis) {
    striche = striche || [];
    let rest = bis == null ? Infinity : bis;
    // letztes Füllen, das noch innerhalb von „bis“ liegt
    let letzte = -1, zaehl = 0;
    for (let i = 0; i < striche.length; i++) { zaehl += striche[i].p.length / 2; if (zaehl > rest) break; if (striche[i].d === 0) letzte = i; }
    const cache = zwischen.get(ctx.canvas);
    let ab = 0;
    if (letzte >= 0 && cache && cache.w === w && cache.h === h && cache.bis === letzte && cache.pruef === pruef(striche, letzte)) {
      ctx.putImageData(cache.daten, 0, 0); ab = letzte + 1;
      for (let i = 0; i < ab; i++) rest -= striche[i].p.length / 2;
    } else { ctx.fillStyle = "#FFFFFF"; ctx.fillRect(0, 0, w, h); }
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    const sx = w / 1000, sy = h / 750;
    for (let i = ab; i < striche.length; i++) {
      const s = striche[i];
      if (rest <= 0) break;
      const st = stil(s);
      if (s.d === 0) {
        rest -= 1;
        fuellen(ctx, w, h, s.p[0] * sx, s.p[1] * sy, st.farbe);
        if (i === letzte) zwischen.set(ctx.canvas, { w, h, bis: i, pruef: pruef(striche, i), daten: ctx.getImageData(0, 0, w, h) });
        continue;
      }
      ctx.strokeStyle = st.farbe; ctx.fillStyle = st.farbe; ctx.lineWidth = st.breite * sx;
      const n = Math.min(s.p.length / 2, rest); rest -= n;
      if (n === 1) { ctx.beginPath(); ctx.arc(s.p[0] * sx, s.p[1] * sy, ctx.lineWidth / 2, 0, 7); ctx.fill(); continue; }
      ctx.beginPath(); ctx.moveTo(s.p[0] * sx, s.p[1] * sy);
      for (let k = 1; k < n; k++) ctx.lineTo(s.p[2 * k] * sx, s.p[2 * k + 1] * sy);
      ctx.stroke();
    }
  }
  // Farbeimer: Fläche um (x, y) mit ähnlicher Farbe füllen. Die Kanten der Linien sind weichgezeichnet (Mischfarben);
  // darum wird die Fläche danach um 1–2 Pixel unter die Linien erweitert, sonst bliebe ein heller Saum.
  function fuellen(ctx, w, h, x, y, farbe) {
    x = Math.floor(x); y = Math.floor(y);
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const bildDaten = ctx.getImageData(0, 0, w, h), d = bildDaten.data;
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(farbe) || [0, "16", "16", "1d"];
    const fr = parseInt(m[1], 16), fg = parseInt(m[2], 16), fb = parseInt(m[3], 16);
    const i0 = (y * w + x) * 4, zr = d[i0], zg = d[i0 + 1], zb = d[i0 + 2];
    if (Math.abs(zr - fr) + Math.abs(zg - fg) + Math.abs(zb - fb) < 12) return;     // ist schon diese Farbe
    const TOL = 120;
    const gleich = i => Math.abs(d[i] - zr) + Math.abs(d[i + 1] - zg) + Math.abs(d[i + 2] - zb) <= TOL;
    const maske = new Uint8Array(w * h);
    const stapel = [x, y];
    while (stapel.length) {
      const sy0 = stapel.pop(); let sx0 = stapel.pop();
      let p = sy0 * w + sx0;
      while (sx0 > 0 && !maske[p - 1] && gleich((p - 1) * 4)) { sx0--; p--; }
      let oben = false, unten = false;
      for (; sx0 < w && !maske[p] && gleich(p * 4); sx0++, p++) {
        maske[p] = 1;
        if (sy0 > 0) { const q = p - w; if (!maske[q] && gleich(q * 4)) { if (!oben) { stapel.push(sx0, sy0 - 1); oben = true; } } else oben = false; }
        if (sy0 < h - 1) { const q = p + w; if (!maske[q] && gleich(q * 4)) { if (!unten) { stapel.push(sx0, sy0 + 1); unten = true; } } else unten = false; }
      }
    }
    // erweitern: Rand der Fläche um r Pixel nach außen (r wächst mit der Auflösung)
    const r = w > 1400 ? 2 : 1;
    let rand = maske;
    for (let k = 0; k < r; k++) {
      const neu = rand.slice();
      for (let yy = 0; yy < h; yy++) for (let xx = 0, p = yy * w; xx < w; xx++, p++) {
        if (rand[p]) continue;
        if ((xx > 0 && rand[p - 1]) || (xx < w - 1 && rand[p + 1]) || (yy > 0 && rand[p - w]) || (yy < h - 1 && rand[p + w])) neu[p] = 1;
      }
      rand = neu;
    }
    for (let p = 0, i = 0; p < rand.length; p++, i += 4) if (rand[p]) { d[i] = fr; d[i + 1] = fg; d[i + 2] = fb; d[i + 3] = 255; }
    ctx.putImageData(bildDaten, 0, 0);
  }
  // Knopf „Füllen“ für die Werkzeugleiste
  const EIMER = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" style="vertical-align:-3px;margin-right:4px"><path d="M4 11l7-7 8 8-7 7a2 2 0 0 1-2.8 0L4 13.8a2 2 0 0 1 0-2.8z" fill="currentColor" opacity=".25" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M4 12h15" stroke="currentColor" stroke-width="1.8"/><path d="M20 15s2 2.4 2 3.6a2 2 0 0 1-4 0c0-1.2 2-3.6 2-3.6z" fill="currentColor"/></svg>`;
  const fuellKnopf = an => `<button class="klein ${an ? "an" : ""}" data-fuellen="1" aria-pressed="${!!an}">${EIMER}Füllen</button>`;

  window.MALHILFE = { FARBEN, STANDARD, farbKnoepfe, farbenBinden, zoom, bild, fuellen, fuellKnopf };
})();
