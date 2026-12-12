/* Miami Ready dashboard: polls /api/state, renders MIA, flights, alerts and monitor events. */
(function () {
  'use strict';
  var reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var CH = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  var $ = function (s) { return document.querySelector(s); };
  var state = { kind: 'departures', since: 0, snap: null, events: [] };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  // ── split-flap: set text; tiles spin only when the text changes ──
  function flap(el, text, nivel) {
    text = String(text).toUpperCase();
    if (nivel) el.dataset.nivel = nivel; else delete el.dataset.nivel;
    el.setAttribute('aria-label', text);
    if (el.dataset.actual === text) return;
    el.dataset.actual = text;
    el.textContent = '';
    var tiles = text.split('').map(function (c) {
      var s = document.createElement('span');
      s.className = 't' + (c === ' ' ? ' sp' : '');
      s.setAttribute('aria-hidden', 'true');
      s.textContent = c === ' ' ? '' : c;
      el.appendChild(s);
      return [s, c];
    });
    if (reduce) return;
    tiles.forEach(function (t, i) {
      if (t[1] === ' ') return;
      var n = 3 + i * 2, k = 0;
      (function paso() {
        t[0].classList.remove('gira'); void t[0].offsetWidth; t[0].classList.add('gira');
        t[0].textContent = k < n ? CH[Math.floor(Math.random() * CH.length)] : t[1];
        if (k++ < n) setTimeout(paso, 45);
      })();
    });
  }
  document.querySelectorAll('.flap[data-flap]').forEach(function (b) { flap(b, b.dataset.flap); });
  var marca = $('.marca .flap'); marca.addEventListener('mouseenter', function () { marca.dataset.actual = ''; flap(marca, 'MIAMI READY'); });

  // ── clock in Miami time ──
  var fmtHora = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'America/New_York' });
  setInterval(function () { $('#reloj').textContent = fmtHora.format(new Date()); }, 1000);

  function to24(c) { var m = /(\d{1,2}):(\d{2})([AP])/.exec(c); return m ? String(+m[1] % 12 + (m[3] === 'P' ? 12 : 0)).padStart(2, '0') + ':' + m[2] : c; }
  function hhmm(iso) { return iso ? iso.slice(11, 16) : '--:--'; }
  function miamiNow() {
    var p = {}; new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
      .formatToParts(new Date()).forEach(function (x) { p[x.type] = x.value; });
    return p.year + '-' + p.month + '-' + p.day + 'T' + (p.hour === '24' ? '00' : p.hour) + ':' + p.minute;
  }

  var NIVEL = { 'ON TIME': 'ok', DELAYED: 'important', 'GROUND DELAY': 'important', 'GROUND STOP': 'urgent', RESTRICTED: '' };

  function renderMia(s) {
    var mia = s.airports && s.airports.MIA;
    if (mia) {
      flap($('#mia-estado'), mia.status, NIVEL[mia.status]);
      $('#mia-detalle').textContent = mia.details.length
        ? 'FAA: ' + mia.details.map(function (d) { return d.text; }).join(' · ')
        : 'FAA reports no delays, ground stops or closures at MIA.';
    } else if (s.errors && s.errors.faa) {
      flap($('#mia-estado'), 'NO DATA', 'important');
      $('#mia-detalle').textContent = 'FAA feed unavailable right now.';
    }
    if (s.flights) {
      [['dep', 'departures'], ['arr', 'arrivals']].forEach(function (k) {
        var sum = s.flights[k[1]].summary;
        ['scheduled', 'on_time', 'delayed', 'cancelled'].forEach(function (f) {
          var b = document.querySelector('[data-c="' + k[0] + '-' + f + '"]'); if (b) b.textContent = sum[f];
        });
      });
    }
    var w = s.weather;
    if (w) {
      $('#clima-temp').textContent = w.temp_f != null ? w.temp_f + '°F' : '--°';
      $('#clima-cond').textContent = (w.conditions || 'Weather') + ' at MIA';
      var extra = [];
      if (w.heat_index_f != null && w.heat_index_f - (w.temp_f || 0) >= 3) extra.push('feels like ' + w.heat_index_f + '°F');
      if (w.wind_mph != null) extra.push('wind ' + w.wind_mph + ' mph' + (w.gust_mph ? ', gusts ' + w.gust_mph : ''));
      if (w.humidity != null) extra.push(w.humidity + '% humidity');
      extra.push('NWS station KMIA');
      $('#clima-extra').textContent = extra.join(' · ');
    }
  }

  function renderAeropuertos(s) {
    var ul = $('#aeropuertos'); if (!s.airports) return;
    if (!ul.children.length) {
      Object.keys(s.airports).forEach(function (code) {
        var li = document.createElement('li'); li.dataset.code = code;
        li.innerHTML = '<span class="ap-cod">' + esc(code) + '</span><span class="ap-nom"></span><span class="flap flap-xs"></span>';
        ul.appendChild(li);
      });
    }
    Object.keys(s.airports).forEach(function (code) {
      var a = s.airports[code], li = ul.querySelector('[data-code="' + code + '"]'); if (!li) return;
      var det = a.details.map(function (d) { return d.text; }).join(' · ');
      li.querySelector('.ap-nom').innerHTML = esc(a.name) + (det ? '<small>' + esc(det.length > 110 ? det.slice(0, 108) + '…' : det) + '</small>' : '');
      flap(li.querySelector('.flap'), a.status, NIVEL[a.status]);
    });
  }

  function renderAlertas(s) {
    var ul = $('#alertas'), al = s.alerts || [];
    ul.innerHTML = al.length ? al.map(function (a) {
      return '<li class="' + esc((a.severity || '').toLowerCase()) + '"><b>' + esc(a.event) + '</b><small>' + esc(a.headline || '') + '</small></li>';
    }).join('') : '<li class="vacio">No active NWS alerts for Miami-Dade.</li>';
  }

  var ESTADO = { 'ON TIME': ['ON TIME', 'ok'], DELAYED: ['DELAYED', 'important'], CANCELLED: ['CANCELLED', 'urgent'], DEPARTED: ['DEPARTED', ''], ARRIVED: ['ARRIVED', ''] };

  function renderVuelos(s) {
    if (!s.flights) return;
    var lista = s.flights[state.kind].flights.slice(), ahora = miamiNow();
    var soloDemoras = $('#solo-demoras').checked;
    lista = lista.filter(function (f) {
      if (soloDemoras) return f.state === 'DELAYED' || f.state === 'CANCELLED';
      return f.scheduled >= ahora.slice(0, 11) + String(Math.max(0, +ahora.slice(11, 13) - 1)).padStart(2, '0') + ahora.slice(13) && f.state !== 'DEPARTED' && f.state !== 'ARRIVED';
    }).sort(function (a, b) { return soloDemoras ? b.delay_min - a.delay_min : a.scheduled.localeCompare(b.scheduled); }).slice(0, 14);
    var ol = $('#vuelos');
    if (!lista.length) { ol.innerHTML = '<li class="vacio">No flights to show.</li>'; return; }
    ol.innerHTML = lista.map(function (f) {
      var nueva = /\d{1,2}:\d{2}[AP]/.exec(f.status);
      var hora = f.delay_min >= 15 && nueva ? '<s>' + hhmm(f.scheduled) + '</s>' + to24(nueva[0]) : hhmm(f.scheduled);
      return '<li data-id="' + esc(f.flight + f.scheduled) + '"><span class="h">' + hora + '</span><span class="f">' + esc(f.flight) + '</span>' +
        '<span class="cd">' + esc(f.city) + '<small>' + esc(f.airline) + (f.terminal ? ' · Terminal ' + esc(f.terminal) : '') + '</small></span>' +
        '<span class="g">' + esc(f.gate || '—') + '</span><span class="e"><span class="flap flap-xs"></span></span></li>';
    }).join('');
    ol.querySelectorAll('li[data-id]').forEach(function (li, i) {
      var f = lista[i], e = ESTADO[f.state] || [f.state, ''];
      var txt = f.state === 'DELAYED' && f.delay_min ? 'LATE ' + (f.delay_min >= 60 ? Math.floor(f.delay_min / 60) + 'H' + String(f.delay_min % 60).padStart(2, '0') : f.delay_min + 'M') : e[0];
      flap(li.querySelector('.flap'), txt, e[1]);
    });
  }

  function hora(t) { return new Date(t * 1000).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/New_York' }); }

  function renderEventos() {
    var ol = $('#eventos');
    if (!state.events.length) { ol.innerHTML = '<li class="vacio">No changes yet. The monitor checks every minute.</li>'; return; }
    ol.innerHTML = state.events.slice(-40).reverse().map(function (e) {
      var txt = esc(e.text) + (e.url ? ' <a href="' + esc(e.url) + '" target="_blank" rel="noopener">source</a>' : '');
      return '<li class="' + esc(e.level) + '"><span class="h">' + hora(e.t) + '</span><span class="src">' + esc(e.source) + '</span><span class="tx"><b>' + esc(e.status) + '</b>' + txt + '</span></li>';
    }).join('');
  }

  function pintar() {
    var s = state.snap; if (!s) return;
    $('#demo').hidden = !s.simulated;
    renderMia(s); renderAeropuertos(s); renderAlertas(s); renderVuelos(s); renderEventos();
  }

  function sondear() {
    fetch('/api/state?since=' + state.since, { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) {
      if (!d.ok) throw new Error(d.texto);
      (d.events || []).forEach(function (e) { state.events.push(e); state.since = Math.max(state.since, e.id); });
      if (d.snapshot) state.snap = d.snapshot;
      $('#led').className = 'led on';
      var t = state.snap && state.snap.t;
      $('#actualizado').textContent = t ? 'live · checked ' + hora(t) : 'live';
      pintar();
    }).catch(function () { $('#led').className = 'led err'; $('#actualizado').textContent = 'server unreachable'; });
  }
  sondear(); setInterval(sondear, 15000);

  // ── storm button (simulated thunderstorm over MIA) ──
  var bt = $('#tormenta');
  function pintarTormenta(on) { bt.setAttribute('aria-pressed', on ? 'true' : 'false'); bt.textContent = on ? 'End storm' : 'Simulate storm'; }
  fetch('/api/storm', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) { pintarTormenta(d.on); }).catch(function () {});
  bt.addEventListener('click', function () {
    var on = bt.getAttribute('aria-pressed') !== 'true';
    bt.disabled = true;
    fetch('/api/storm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on: on }) })
      .then(function (r) { return r.json(); }).then(function (d) { pintarTormenta(d.on); setTimeout(sondear, 2500); })
      .catch(function () {}).then(function () { bt.disabled = false; });
  });

  // ── board controls ──
  document.querySelectorAll('.pild').forEach(function (b) {
    b.addEventListener('click', function () {
      document.querySelectorAll('.pild').forEach(function (x) { x.classList.toggle('on', x === b); });
      state.kind = b.dataset.kind;
      $('#tab-nombre').textContent = state.kind === 'departures' ? 'Departures' : 'Arrivals';
      $('#col-ciudad').textContent = state.kind === 'departures' ? 'Destination' : 'Origin';
      if (state.snap) renderVuelos(state.snap);
    });
  });
  $('#solo-demoras').addEventListener('change', function () { if (state.snap) renderVuelos(state.snap); });

  // ── ask: streams each source the agent checks, then the answer ──
  function inline(t) {
    var h = esc(t);
    h = h.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    h = h.replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:])/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
    h = h.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    h = h.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>');
    return h.replace(/`([^`]+)`/g, '<code>$1</code>');
  }
  // Small markdown renderer for the answers Claude writes: headings, paragraphs, bullet and numbered lists.
  function md(text) {
    var out = [], para = [], list = null;
    function flushPara() { if (para.length) { out.push('<p>' + inline(para.join(' ')) + '</p>'); para = []; } }
    function flushList() { if (list) { out.push('<' + list.tag + '>' + list.items.join('') + '</' + list.tag + '>'); list = null; } }
    String(text || '').split('\n').forEach(function (raw) {
      var line = raw.replace(/\s+$/, ''), m;
      if (!line.trim()) { flushPara(); flushList(); return; }
      if ((m = /^#{1,6}\s+(.*)$/.exec(line.trim()))) { flushPara(); flushList(); out.push('<h4>' + inline(m[1]) + '</h4>'); return; }
      if ((m = /^(\s*)([-*•]|\d+[.)])\s+(.*)$/.exec(line))) {
        flushPara();
        var tag = /\d/.test(m[2]) ? 'ol' : 'ul', sub = m[1].length >= 2;
        if (!list || (list.tag !== tag && !sub)) { flushList(); list = { tag: tag, items: [] }; }
        list.items.push('<li' + (sub ? ' class="sub"' : '') + '>' + inline(m[3]) + '</li>');
        return;
      }
      if (list && /^\s{2,}/.test(line)) { list.items[list.items.length - 1] = list.items[list.items.length - 1].replace(/<\/li>$/, ' ' + inline(line.trim()) + '</li>'); return; }
      flushList(); para.push(line.trim());
    });
    flushPara(); flushList();
    return out.join('');
  }

  var PASO = { mia_airport_status: 'FAA airport status', weather_alerts: 'NWS alerts', search_official: 'Search official sites', read_page: 'Read official pages' };
  function host(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return u; } }

  var form = $('#form-ask'), q = $('#pregunta'), out = $('#respuesta'), boton = form.querySelector('.flap');
  document.querySelectorAll('.sugerencias button').forEach(function (b) {
    b.addEventListener('click', function () { var tag = b.querySelector('i'); q.value = (tag ? b.textContent.slice(tag.textContent.length) : b.textContent).trim(); form.requestSubmit(); });
  });
  q.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var pregunta = q.value.trim(); if (!pregunta || boton.disabled) return;
    boton.disabled = true; flap(boton, 'ASKING');
    out.innerHTML = '<ol class="pasos-vivo" aria-label="Sources checked"></ol>' +
      '<div class="cuerpo"><span class="pensando"><i></i><i></i><i></i> Checking official sources with Claude + Tavily…</span></div>' +
      '<div class="leidas" hidden><p class="eti">Official pages read</p><ul></ul></div>';
    var pasos = out.querySelector('.pasos-vivo'), cuerpo = out.querySelector('.cuerpo'), leidas = out.querySelector('.leidas'), vistas = {};

    function evento(ev) {
      if (ev.type === 'tool') {
        var a = ev.args || {}, det = a.query ? '“' + a.query + '”' + (a.topic ? ' · ' + a.topic : '') : a.urls ? a.urls.length + ' page(s)' : '';
        pasos.insertAdjacentHTML('beforeend', '<li><b>' + esc(PASO[ev.name] || ev.name) + '</b><span>' + esc(det) +
          (det && ev.summary ? ' → ' : '') + esc(ev.summary) + '</span></li>');
        (ev.urls || []).forEach(function (u) {
          if (vistas[u]) return; vistas[u] = 1; leidas.hidden = false;
          leidas.querySelector('ul').insertAdjacentHTML('beforeend', '<li><a href="' + esc(u) + '" target="_blank" rel="noopener" title="' + esc(u) + '">' + esc(host(u)) + '</a></li>');
        });
      } else if (ev.type === 'answer') {
        cuerpo.innerHTML = md(ev.text || '_No answer._') + '<p class="meta">' + esc(ev.tool_calls) + ' source checks · ' + esc(ev.seconds) + 's · ' + esc(ev.model) + '</p>';
      } else if (ev.type === 'error') {
        cuerpo.innerHTML = '<p class="error">' + esc(ev.texto) + '</p>';
      }
    }

    fetch('/ask/stream', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: pregunta }) })
      .then(function (r) {
        if (!r.ok) return r.json().then(function (d) { throw new Error(d.texto || 'HTTP ' + r.status); });
        var lector = r.body.getReader(), dec = new TextDecoder(), buf = '';
        return (function leer() {
          return lector.read().then(function (x) {
            if (x.done) return;
            buf += dec.decode(x.value, { stream: true });
            var nl;
            while ((nl = buf.indexOf('\n')) >= 0) { var l = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1); if (l) evento(JSON.parse(l)); }
            return leer();
          });
        })();
      })
      .catch(function (err) { cuerpo.innerHTML = '<p class="error">' + esc(err && err.message || 'Miami Ready server did not respond.') + '</p>'; })
      .then(function () { boton.disabled = false; flap(boton, 'ASK'); });
  });
})();
