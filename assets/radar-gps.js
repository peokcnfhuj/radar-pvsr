// Radar PVSR — Navegador GPS 3D imersivo (MapLibre GL JS + OpenFreeMap/OSM) com fallback 2D (Leaflet/OSM),
// roteamento OSRM público, modo direção tela cheia, recálculo automático, voz PT-BR e Wake Lock.
// Zero chaves pagas; 100% compatível com deploy estático na Vercel.
(function () {
  const G = window.RadarGPSCore;
  if (!G) return;

  const MAPLIBRE_JS = 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js';
  const MAPLIBRE_CSS = 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css';
  const LEAFLET_JS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
  const LEAFLET_CSS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
  const ESTILOS_3D = [
    'https://tiles.openfreemap.org/styles/liberty',
    'https://tiles.openfreemap.org/styles/bright'
  ];
  const OSRM_SERVIDORES = [
    'https://router.project-osrm.org/route/v1/driving',
    'https://routing.openstreetmap.de/routed-car/route/v1/driving'
  ];
  const OVERPASS_SEMAFOROS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter'
  ];

  const estado = {
    aberto: false,
    dirigindo: false,
    modoMapa: '3d', // '3d' | '2d'
    vozAtiva: true,
    seguirCamera: true,
    destino: null,
    origemAtual: null,
    usandoGpsReal: false,
    ultimaPos: null,
    headingAtual: 0,
    velocidadeKmh: null,
    rota: null, // { coords, distanciaTotalM, duracaoTotalS, passos, linhaDireta }
    passoAtualIdx: 0,
    falados: new Set(),
    watchId: null,
    wakeLock: null,
    ultimoRecalculoMs: 0,
    timerRetryRota: null,
    mapGL: null,
    mapLeaf: null,
    markerUsuarioGL: null,
    markerDestinoGL: null,
    markersSemaforoGL: [],
    layerRotaLeaf: null,
    markerUsuarioLeaf: null,
    markerDestinoLeaf: null,
    markersSemaforoLeaf: [],
    chegou: false,
    rotaSeq: 0,
    abortRota: null
  };

  const carregados = new Map();
  function carregarCSS(href) {
    if (document.querySelector(`link[href="${href}"]`)) return;
    const l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = href;
    document.head.appendChild(l);
  }
  function carregarScript(src, globalCheck, timeoutMs) {
    if (globalCheck()) return Promise.resolve(true);
    if (carregados.has(src)) return carregados.get(src);
    const p = new Promise(ok => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      const timer = setTimeout(() => ok(globalCheck()), timeoutMs || 9000);
      s.onload = () => { clearTimeout(timer); ok(globalCheck()); };
      s.onerror = () => { clearTimeout(timer); ok(false); };
      document.head.appendChild(s);
    });
    carregados.set(src, p);
    return p;
  }

  function suportaWebGL() {
    try {
      const c = document.createElement('canvas');
      return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl') || c.getContext('experimental-webgl')));
    } catch (e) {
      return false;
    }
  }

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  async function copiarTexto(texto, botaoEl) {
    let ok = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(texto);
        ok = true;
      }
    } catch (e) {}
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = texto;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        ta.remove();
      } catch (e) {}
    }
    if (botaoEl) {
      const orig = botaoEl.dataset.origLabel || botaoEl.textContent;
      botaoEl.dataset.origLabel = orig;
      botaoEl.textContent = ok ? '✓ Endereço copiado' : 'Não foi possível copiar';
      botaoEl.classList.add('copiado');
      clearTimeout(botaoEl._copyTimer);
      botaoEl._copyTimer = setTimeout(() => {
        botaoEl.textContent = orig;
        botaoEl.classList.remove('copiado');
      }, 2400);
    }
    return ok;
  }

  /* ===== Voz PT-BR ===== */
  let vozPT = null;
  function selecionarVozPT() {
    if (!window.speechSynthesis) return null;
    const lista = window.speechSynthesis.getVoices() || [];
    vozPT = lista.find(v => /pt[-_]BR/i.test(v.lang)) || lista.find(v => /^pt/i.test(v.lang)) || null;
    return vozPT;
  }
  if (window.speechSynthesis && window.speechSynthesis.onvoiceschanged !== undefined) {
    window.speechSynthesis.onvoiceschanged = selecionarVozPT;
  }
  function falar(texto, forcar) {
    if (!texto || !window.speechSynthesis) return;
    if (!estado.vozAtiva && !forcar) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(texto);
      u.lang = 'pt-BR';
      u.rate = 1.03;
      const v = vozPT || selecionarVozPT();
      if (v) u.voice = v;
      window.speechSynthesis.speak(u);
    } catch (e) {}
  }

  /* ===== Wake Lock (tela acesa) ===== */
  async function ativarWakeLock() {
    if (!('wakeLock' in navigator) || !navigator.wakeLock || !navigator.wakeLock.request) return;
    try {
      if (estado.wakeLock) return;
      estado.wakeLock = await navigator.wakeLock.request('screen');
      estado.wakeLock.addEventListener('release', () => { estado.wakeLock = null; });
    } catch (e) {}
  }
  async function liberarWakeLock() {
    try {
      if (estado.wakeLock) { await estado.wakeLock.release(); estado.wakeLock = null; }
    } catch (e) { estado.wakeLock = null; }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && estado.dirigindo) ativarWakeLock();
  });

  /* ===== UI do Modal GPS ===== */
  function garantirModal() {
    if ($('gpsModal')) return $('gpsModal');
    const div = document.createElement('div');
    div.id = 'gpsModal';
    div.className = 'gpsModal';
    div.setAttribute('role', 'dialog');
    div.setAttribute('aria-modal', 'true');
    div.setAttribute('aria-label', 'Navegação GPS 3D');
    div.innerHTML = `
      <div class="gpsSheet">
        <div class="gpsTopBar">
          <div class="gpsManobraBox" id="gpsManobraBox">
            <span class="gpsSeta" id="gpsSeta" aria-hidden="true">🧭</span>
            <div class="gpsManobraTexto">
              <div class="gpsDistManobra" id="gpsDistManobra">Calculando rota…</div>
              <div class="gpsInstrucao" id="gpsInstrucao">Aguarde enquanto buscamos o melhor trajeto.</div>
              <div class="gpsRua" id="gpsRua"></div>
            </div>
          </div>
          <div class="gpsTopAcoes">
            <span class="gpsVel" id="gpsVel" title="Velocidade GPS">-- km/h</span>
            <button type="button" class="gpsBtnMini" id="gpsBtnVoz" aria-label="Ligar ou desligar voz">🔊 Voz</button>
            <button type="button" class="gpsBtnMini" id="gpsBtnRepetir" aria-label="Repetir instrução">🔁 Repetir</button>
            <button type="button" class="gpsBtnSair" id="gpsBtnFechar">✕ Sair</button>
          </div>
        </div>

        <div class="gpsAvisoFaixa" id="gpsAvisoFaixa" hidden>
          <span id="gpsAvisoTexto"></span>
          <button type="button" class="gpsBtnInline" id="gpsBtnTentarGPS">📍 Tentar GPS</button>
        </div>

        <div class="gpsChegou" id="gpsChegou" hidden>
          <span>🏁 Você chegou ao destino!</span>
          <button type="button" class="gpsBtnInline" id="gpsBtnEncerrarChegou">Encerrar navegação</button>
        </div>

        <div class="gpsMapaWrap">
          <div id="gpsMapaCanvas" class="gpsMapaCanvas" data-testid="gps-map-canvas"></div>
          <div class="gpsMapaBadges">
            <span class="gpsModoBadge" id="gpsModoBadge">Mapa 3D</span>
            <button type="button" class="gpsBtnFlutuante" id="gpsBtnCentralizar" hidden>🎯 Centralizar</button>
            <button type="button" class="gpsBtnFlutuante" id="gpsBtnAlternar2D3D" title="Alternar visão 3D / 2D">2D / 3D</button>
          </div>
        </div>

        <div class="gpsPainelInf">
          <div class="gpsProgressoTrilha" aria-label="Progresso da rota"><i id="gpsProgressoBarra"></i></div>
          <div class="gpsResumoLinha">
            <div class="gpsDestinoInfo">
              <strong id="gpsDestinoNome">Destino</strong>
              <span id="gpsResumoMetricas">Calculando distância e tempo…</span>
            </div>
            <div class="gpsBotoesDir">
              <button type="button" class="gpsBtnIniciar" id="gpsBtnIniciar">🧭 Iniciar direção</button>
              <button type="button" class="gpsBtnPassos" id="gpsBtnPassos" aria-expanded="false">📋 Passos</button>
            </div>
          </div>

          <div class="gpsPassosLista" id="gpsPassosLista" hidden></div>

          <div class="gpsReservaLinha" id="gpsReservaLinha">
            <button type="button" class="gpsBtnExt gpsBtnCopiar" id="gpsBtnCopiar">📋 Copiar endereço</button>
            <a class="gpsBtnExt" id="gpsLinkApple" target="_blank" rel="noopener">Apple Maps</a>
            <a class="gpsBtnExt" id="gpsLinkWaze" target="_blank" rel="noopener">Waze</a>
            <a class="gpsBtnExt" id="gpsLinkGoogle" target="_blank" rel="noopener">Google Maps</a>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(div);

    $('gpsBtnFechar').onclick = fechar;
    $('gpsBtnEncerrarChegou').onclick = fechar;
    $('gpsBtnIniciar').onclick = () => {
      if (estado.dirigindo) pararDirecao();
      else iniciarDirecao();
    };
    $('gpsBtnVoz').onclick = () => {
      estado.vozAtiva = !estado.vozAtiva;
      atualizarBotaoVoz();
      if (!estado.vozAtiva && window.speechSynthesis) window.speechSynthesis.cancel();
      else falar('Voz de navegação ativada.', true);
    };
    $('gpsBtnRepetir').onclick = () => {
      const passo = estado.rota && estado.rota.passos[estado.passoAtualIdx];
      if (passo) falar(passo.texto + '.', true);
      else falar('Rota ainda sendo calculada.', true);
    };
    $('gpsBtnTentarGPS').onclick = () => tentarObterGPS(true);
    $('gpsBtnCentralizar').onclick = () => {
      estado.seguirCamera = true;
      $('gpsBtnCentralizar').hidden = true;
      if (estado.ultimaPos) atualizarCameraNavegacao(estado.ultimaPos, estado.headingAtual, true);
    };
    $('gpsBtnAlternar2D3D').onclick = async () => {
      if (estado.modoMapa === '3d') {
        await montarMapa2D();
        redesenharTudoNoMapa();
      } else {
        const ok = await montarMapa3D();
        if (!ok) await montarMapa2D();
        redesenharTudoNoMapa();
      }
    };
    $('gpsBtnPassos').onclick = () => {
      const lista = $('gpsPassosLista');
      const abrir = lista.hidden;
      lista.hidden = !abrir;
      $('gpsBtnPassos').setAttribute('aria-expanded', abrir ? 'true' : 'false');
    };
    $('gpsBtnCopiar').onclick = () => {
      if (!estado.destino) return;
      copiarTexto(G.textoCopiarEndereco(estado.destino), $('gpsBtnCopiar'));
    };

    return div;
  }

  function atualizarBotaoVoz() {
    const b = $('gpsBtnVoz');
    if (!b) return;
    b.textContent = estado.vozAtiva ? '🔊 Voz' : '🔇 Mudo';
    b.classList.toggle('desligado', !estado.vozAtiva);
  }

  function mostrarAviso(texto, mostrarBotaoGPS) {
    const faixa = $('gpsAvisoFaixa');
    if (!faixa) return;
    if (!texto) { faixa.hidden = true; return; }
    $('gpsAvisoTexto').textContent = texto;
    $('gpsBtnTentarGPS').hidden = !mostrarBotaoGPS;
    faixa.hidden = false;
  }

  function atualizarLinksExternos() {
    if (!estado.destino) return;
    const origemRef = estado.ultimaPos || estado.origemAtual;
    const links = G.montarLinksNavegacao(estado.destino, origemRef);
    $('gpsLinkApple').href = links.appleMaps;
    $('gpsLinkWaze').href = links.waze;
    $('gpsLinkGoogle').href = links.googleMaps;
  }

  function criarSvgSetaUsuario() {
    const el = document.createElement('div');
    el.className = 'gpsPuckUsuario';
    el.innerHTML = `<div class="gpsPuckHalo"></div><svg viewBox="0 0 48 48" width="44" height="44" aria-hidden="true">
      <circle cx="24" cy="24" r="20" fill="#1a73e8" stroke="#ffffff" stroke-width="4"/>
      <path d="M24 9 L35 34 L24 28 L13 34 Z" fill="#ffffff"/>
    </svg>`;
    return el;
  }

  function criarPinDestino(nome) {
    const el = document.createElement('div');
    el.className = 'gpsPinDestino';
    el.innerHTML = `<div class="gpsPinRotulo">${esc(nome)}</div><div class="gpsPinPonto">📍</div>`;
    return el;
  }

  function destruirMapas() {
    try { if (estado.mapGL) { estado.mapGL.remove(); estado.mapGL = null; } } catch (e) { estado.mapGL = null; }
    try { if (estado.mapLeaf) { estado.mapLeaf.remove(); estado.mapLeaf = null; } } catch (e) { estado.mapLeaf = null; }
    estado.markerUsuarioGL = null;
    estado.markerDestinoGL = null;
    estado.markersSemaforoGL = [];
    estado.layerRotaLeaf = null;
    estado.markerUsuarioLeaf = null;
    estado.markerDestinoLeaf = null;
    estado.markersSemaforoLeaf = [];
    const cont = $('gpsMapaCanvas');
    if (cont) cont.innerHTML = '';
  }

  /* ===== Camada 3D de prédios no MapLibre ===== */
  function adicionarPredios3D(map) {
    try {
      const style = map.getStyle();
      if (!style || !style.sources) return;
      const jaTemExtrusion = (style.layers || []).some(l => l.type === 'fill-extrusion');
      if (jaTemExtrusion) return;
      const fonteVetorial = Object.keys(style.sources).find(k => style.sources[k].type === 'vector');
      if (!fonteVetorial) return;
      const camadaRotulo = (style.layers || []).find(l => l.type === 'symbol' && l.layout && l.layout['text-field']);
      map.addLayer({
        id: 'radar-3d-buildings',
        source: fonteVetorial,
        'source-layer': 'building',
        type: 'fill-extrusion',
        minzoom: 13.5,
        paint: {
          'fill-extrusion-color': [
            'interpolate', ['linear'],
            ['coalesce', ['get', 'render_height'], ['get', 'height'], 10],
            0, '#ebe5d8',
            25, '#dcd3c0',
            60, '#c8bca5'
          ],
          'fill-extrusion-height': [
            'coalesce',
            ['get', 'render_height'],
            ['get', 'height'],
            ['*', ['to-number', ['get', 'building:levels'], 2], 3.2],
            9
          ],
          'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
          'fill-extrusion-opacity': 0.88
        }
      }, camadaRotulo ? camadaRotulo.id : undefined);
    } catch (e) {}
  }

  function adicionarCamadasRotaGL(map) {
    if (map.getSource('radar-rota')) return;
    map.addSource('radar-rota', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] }
    });
    map.addLayer({
      id: 'radar-rota-contorno',
      type: 'line',
      source: 'radar-rota',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': '#102454',
        'line-width': ['interpolate', ['linear'], ['zoom'], 12, 8, 16, 13, 18, 18],
        'line-opacity': 0.92
      }
    });
    map.addLayer({
      id: 'radar-rota-linha',
      type: 'line',
      source: 'radar-rota',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': '#1d74f5',
        'line-width': ['interpolate', ['linear'], ['zoom'], 12, 5, 16, 8.5, 18, 12],
        'line-opacity': 0.98
      }
    });
    map.addLayer({
      id: 'radar-rota-brilho',
      type: 'line',
      source: 'radar-rota',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': '#93c5fd',
        'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1.5, 16, 2.5, 18, 3.5],
        'line-dasharray': [2, 2],
        'line-opacity': 0.9
      }
    });
  }

  async function montarMapa3D() {
    if (!suportaWebGL()) return false;
    carregarCSS(MAPLIBRE_CSS);
    const okLib = await carregarScript(MAPLIBRE_JS, () => !!window.maplibregl, 8000);
    if (!okLib || !window.maplibregl) return false;

    destruirMapas();
    const centro = estado.ultimaPos || estado.origemAtual || estado.destino || { lat: -23.5505, lon: -46.6333 };

    for (const estiloUrl of ESTILOS_3D) {
      const ok = await new Promise(resolve => {
        let finalizado = false;
        const concluir = v => { if (!finalizado) { finalizado = true; clearTimeout(t); resolve(v); } };
        const t = setTimeout(() => concluir(false), 6500);
        try {
          const map = new window.maplibregl.Map({
            container: 'gpsMapaCanvas',
            style: estiloUrl,
            center: [Number(centro.lon), Number(centro.lat)],
            zoom: 16.5,
            pitch: 58,
            bearing: estado.headingAtual || 0,
            antialias: true,
            attributionControl: true
          });
          map.addControl(new window.maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
          map.on('dragstart', () => {
            if (estado.dirigindo) {
              estado.seguirCamera = false;
              $('gpsBtnCentralizar').hidden = false;
            }
          });
          map.on('load', () => {
            adicionarPredios3D(map);
            adicionarCamadasRotaGL(map);
            estado.mapGL = map;
            estado.modoMapa = '3d';
            $('gpsModoBadge').textContent = 'Mapa 3D · OSM';
            concluir(true);
          });
          map.on('error', ev => {
            // Se falhou antes de carregar o estilo inicial, cai para o próximo estilo ou 2D
            if (!finalizado && ev && ev.error) {
              try { map.remove(); } catch (e) {}
              concluir(false);
            }
          });
        } catch (e) {
          concluir(false);
        }
      });
      if (ok) return true;
    }
    destruirMapas();
    return false;
  }

  async function montarMapa2D() {
    carregarCSS(LEAFLET_CSS);
    const okLib = await carregarScript(LEAFLET_JS, () => !!window.L, 8000);
    destruirMapas();
    const cont = $('gpsMapaCanvas');
    if (!okLib || !window.L) {
      cont.innerHTML = '<div class="gpsMapaFallbackTxt">Mapa interativo indisponível neste dispositivo agora — use as instruções passo a passo ou abra a rota no Apple Maps, Waze ou Google Maps abaixo.</div>';
      estado.modoMapa = '2d';
      $('gpsModoBadge').textContent = 'Modo texto';
      return false;
    }
    const centro = estado.ultimaPos || estado.origemAtual || estado.destino || { lat: -23.5505, lon: -46.6333 };
    const map = window.L.map(cont, { zoomControl: true }).setView([Number(centro.lat), Number(centro.lon)], 16);
    window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap'
    }).addTo(map);
    map.on('dragstart', () => {
      if (estado.dirigindo) {
        estado.seguirCamera = false;
        $('gpsBtnCentralizar').hidden = false;
      }
    });
    estado.mapLeaf = map;
    estado.modoMapa = '2d';
    $('gpsModoBadge').textContent = 'Mapa 2D · OSM';
    setTimeout(() => { try { map.invalidateSize(); } catch (e) {} }, 150);
    return true;
  }

  function desenharRotaNoMapa() {
    if (!estado.rota || !estado.rota.coords || !estado.rota.coords.length) return;
    const coords = estado.rota.coords;

    if (estado.modoMapa === '3d' && estado.mapGL) {
      const src = estado.mapGL.getSource('radar-rota');
      if (src) {
        src.setData({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: coords }
        });
      }
      if (!estado.dirigindo && coords.length >= 2) {
        const bounds = new window.maplibregl.LngLatBounds(coords[0], coords[0]);
        for (const c of coords) bounds.extend(c);
        estado.mapGL.fitBounds(bounds, { padding: { top: 90, bottom: 90, left: 40, right: 40 }, pitch: 55, maxZoom: 17, duration: 700 });
      }
    } else if (estado.modoMapa === '2d' && estado.mapLeaf && window.L) {
      if (estado.layerRotaLeaf) { try { estado.mapLeaf.removeLayer(estado.layerRotaLeaf); } catch (e) {} }
      const latlngs = coords.map(c => [c[1], c[0]]);
      const contorno = window.L.polyline(latlngs, { color: '#102454', weight: 10, opacity: 0.85 });
      const linha = window.L.polyline(latlngs, {
        color: '#1d74f5',
        weight: 6,
        opacity: 0.96,
        dashArray: estado.rota.linhaDireta ? '10, 10' : null
      });
      estado.layerRotaLeaf = window.L.layerGroup([contorno, linha]).addTo(estado.mapLeaf);
      if (!estado.dirigindo) {
        estado.mapLeaf.fitBounds(linha.getBounds(), { padding: [40, 40], maxZoom: 17 });
      }
    }
  }

  function atualizarMarcadores() {
    const pos = estado.ultimaPos || estado.origemAtual;
    const dest = estado.destino;

    if (estado.modoMapa === '3d' && estado.mapGL && window.maplibregl) {
      if (dest && dest.lat != null && dest.lon != null) {
        if (!estado.markerDestinoGL) {
          estado.markerDestinoGL = new window.maplibregl.Marker({ element: criarPinDestino(dest.nome), anchor: 'bottom' })
            .setLngLat([Number(dest.lon), Number(dest.lat)])
            .addTo(estado.mapGL);
        } else {
          estado.markerDestinoGL.setLngLat([Number(dest.lon), Number(dest.lat)]);
        }
      }
      if (pos && pos.lat != null && pos.lon != null) {
        if (!estado.markerUsuarioGL) {
          estado.markerUsuarioGL = new window.maplibregl.Marker({ element: criarSvgSetaUsuario(), rotationAlignment: 'map' })
            .setLngLat([Number(pos.lon), Number(pos.lat)])
            .addTo(estado.mapGL);
        } else {
          estado.markerUsuarioGL.setLngLat([Number(pos.lon), Number(pos.lat)]);
        }
        estado.markerUsuarioGL.setRotation(estado.headingAtual || 0);
      }
    } else if (estado.modoMapa === '2d' && estado.mapLeaf && window.L) {
      if (dest && dest.lat != null && dest.lon != null) {
        if (!estado.markerDestinoLeaf) {
          const ic = window.L.divIcon({ className: '', html: `<div class="gpsPinDestino"><div class="gpsPinRotulo">${esc(dest.nome)}</div><div class="gpsPinPonto">📍</div></div>`, iconSize: [140, 44], iconAnchor: [70, 44] });
          estado.markerDestinoLeaf = window.L.marker([Number(dest.lat), Number(dest.lon)], { icon: ic }).addTo(estado.mapLeaf);
        } else {
          estado.markerDestinoLeaf.setLatLng([Number(dest.lat), Number(dest.lon)]);
        }
      }
      if (pos && pos.lat != null && pos.lon != null) {
        const rot = Math.round(estado.headingAtual || 0);
        const icU = window.L.divIcon({
          className: '',
          html: `<div class="gpsPuckUsuario" style="transform:rotate(${rot}deg)"><div class="gpsPuckHalo"></div><svg viewBox="0 0 48 48" width="38" height="38"><circle cx="24" cy="24" r="20" fill="#1a73e8" stroke="#ffffff" stroke-width="4"/><path d="M24 9 L35 34 L24 28 L13 34 Z" fill="#ffffff"/></svg></div>`,
          iconSize: [38, 38],
          iconAnchor: [19, 19]
        });
        if (!estado.markerUsuarioLeaf) {
          estado.markerUsuarioLeaf = window.L.marker([Number(pos.lat), Number(pos.lon)], { icon: icU }).addTo(estado.mapLeaf);
        } else {
          estado.markerUsuarioLeaf.setLatLng([Number(pos.lat), Number(pos.lon)]);
          estado.markerUsuarioLeaf.setIcon(icU);
        }
      }
    }
  }

  function atualizarCameraNavegacao(pos, bearing, forcar) {
    if (!pos || (!estado.seguirCamera && !forcar)) return;
    const passo = estado.rota && estado.rota.passos[estado.passoAtualIdx];
    const prog = estado.rota ? G.calcularProgressoNavegacao(pos, estado.rota) : null;
    const zoom = G.calcularZoomInteligente({
      distanciaManobraM: prog ? prog.distAteManobraM : 250,
      velocidadeKmh: estado.velocidadeKmh,
      emCurva: !!(passo && passo.ehCurva)
    });

    if (estado.modoMapa === '3d' && estado.mapGL) {
      estado.mapGL.easeTo({
        center: [Number(pos.lon), Number(pos.lat)],
        bearing: Number.isFinite(bearing) ? bearing : estado.headingAtual,
        pitch: estado.dirigindo ? 62 : 56,
        zoom,
        duration: 650
      });
    } else if (estado.modoMapa === '2d' && estado.mapLeaf) {
      estado.mapLeaf.setView([Number(pos.lat), Number(pos.lon)], Math.round(zoom), { animate: true });
    }
  }

  function redesenharTudoNoMapa() {
    desenharRotaNoMapa();
    atualizarMarcadores();
    if (estado.ultimaPos && estado.dirigindo) {
      atualizarCameraNavegacao(estado.ultimaPos, estado.headingAtual, true);
    }
  }

  /* ===== Semáforos reais do OSM na área (não-bloqueante) ===== */
  async function carregarSemaforosOSM(centro) {
    if (!centro || centro.lat == null || centro.lon == null) return;
    const q = `[out:json][timeout:6];node["highway"="traffic_signals"](around:1000,${centro.lat},${centro.lon});out body 50;`;
    for (const url of OVERPASS_SEMAFOROS) {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 4500);
      try {
        const r = await fetch(url, {
          method: 'POST',
          signal: ctrl.signal,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
          body: 'data=' + encodeURIComponent(q)
        });
        clearTimeout(t);
        if (!r.ok) continue;
        const j = await r.json();
        const pontos = (j && j.elements || []).filter(e => e.lat != null && e.lon != null).slice(0, 40);
        exibirSemaforos(pontos);
        return;
      } catch (e) {
        clearTimeout(t);
      }
    }
  }

  function exibirSemaforos(pontos) {
    estado.markersSemaforoGL.forEach(m => { try { m.remove(); } catch (e) {} });
    estado.markersSemaforoGL = [];
    estado.markersSemaforoLeaf.forEach(m => { try { m.remove(); } catch (e) {} });
    estado.markersSemaforoLeaf = [];

    if (estado.modoMapa === '3d' && estado.mapGL && window.maplibregl) {
      for (const p of pontos) {
        const el = document.createElement('div');
        el.className = 'gpsSemaforoPin';
        el.title = 'Semáforo (OpenStreetMap)';
        el.textContent = '🚦';
        const mk = new window.maplibregl.Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(estado.mapGL);
        estado.markersSemaforoGL.push(mk);
      }
    } else if (estado.modoMapa === '2d' && estado.mapLeaf && window.L) {
      for (const p of pontos) {
        const ic = window.L.divIcon({ className: 'gpsSemaforoPin', html: '🚦', iconSize: [18, 18], iconAnchor: [9, 9] });
        estado.markersSemaforoLeaf.push(window.L.marker([p.lat, p.lon], { icon: ic }).addTo(estado.mapLeaf));
      }
    }
  }

  /* ===== Roteamento OSRM público com retry e espelho ===== */
  async function buscarRotaOSRM(origemPos, destinoPos) {
    if (estado.abortRota) { try { estado.abortRota.abort(); } catch (e) {} }
    const ctrl = new AbortController();
    estado.abortRota = ctrl;
    const tentativas = [
      { base: OSRM_SERVIDORES[0], espera: 0 },
      { base: OSRM_SERVIDORES[1], espera: 400 },
      { base: OSRM_SERVIDORES[0], espera: 900 }
    ];
    let ultimoErro = 'serviço de rotas indisponível';
    for (const tent of tentativas) {
      if (ctrl.signal.aborted) throw new Error('cancelado');
      if (tent.espera) await new Promise(ok => setTimeout(ok, tent.espera));
      const url = `${tent.base}/${Number(origemPos.lon).toFixed(6)},${Number(origemPos.lat).toFixed(6)};${Number(destinoPos.lon).toFixed(6)},${Number(destinoPos.lat).toFixed(6)}?overview=full&geometries=geojson&steps=true`;
      const timer = setTimeout(() => ctrl.abort(), 8500);
      try {
        const r = await fetch(url, { signal: ctrl.signal });
        clearTimeout(timer);
        if (!r.ok) { ultimoErro = `OSRM respondeu ${r.status}`; continue; }
        const j = await r.json();
        const route = j && j.routes && j.routes[0];
        if (!route || !route.geometry || !Array.isArray(route.geometry.coordinates)) {
          ultimoErro = 'rota não encontrada';
          continue;
        }
        return {
          coords: route.geometry.coordinates,
          distanciaTotalM: Number(route.distance) || 0,
          duracaoTotalS: Number(route.duration) || 0,
          passos: G.processarPassosOSRM(route),
          linhaDireta: false
        };
      } catch (e) {
        clearTimeout(timer);
        if (e.name === 'AbortError' && !estado.aberto) throw e;
        ultimoErro = e.name === 'AbortError' ? 'tempo esgotado' : (e.message || 'falha de rede');
      }
    }
    throw new Error(ultimoErro);
  }

  function renderListaPassos() {
    const lista = $('gpsPassosLista');
    if (!lista) return;
    const passos = (estado.rota && estado.rota.passos) || [];
    if (!passos.length) {
      lista.innerHTML = '<div class="gpsPassoItem">Nenhuma instrução passo a passo disponível ainda.</div>';
      return;
    }
    lista.innerHTML = passos.map((p, i) => `
      <div class="gpsPassoItem ${i === estado.passoAtualIdx ? 'ativo' : ''}">
        <span class="gpsPassoSeta">${esc(p.seta)}</span>
        <div class="gpsPassoCorpo">
          <div class="gpsPassoTxt">${esc(p.texto)}</div>
          <div class="gpsPassoMeta">${p.tipo === 'arrive' ? esc((estado.destino && estado.destino.nome) || 'Destino') : `${esc(p.rua)} · ${esc(G.formatarDistanciaCurta(p.distanciaM))}`}</div>
        </div>
      </div>
    `).join('');
  }

  function atualizarHUDNavegacao(pos) {
    if (!estado.rota) return;
    const refPos = pos || estado.ultimaPos || estado.origemAtual;
    const prog = G.calcularProgressoNavegacao(refPos, estado.rota);
    estado.passoAtualIdx = prog.passoIdx;

    const passo = prog.passoAtual;
    if (passo) {
      $('gpsSeta').textContent = passo.seta;
      $('gpsDistManobra').textContent = prog.chegou
        ? 'Destino alcançado'
        : `Em ${G.formatarDistanciaCurta(prog.distAteManobraM)}`;
      $('gpsInstrucao').textContent = passo.texto;
      $('gpsRua').textContent = passo.rua;
    }

    const totalTxt = G.formatarDistanciaCurta(prog.restanteM);
    const durTxt = G.formatarDuracao(prog.restanteS);
    const chegadaTxt = G.formatarHoraChegada(prog.restanteS);
    const notaSemTransito = estado.rota.linhaDireta
      ? 'linha direta estimada (OSRM indisponível)'
      : `chegada prevista ~${chegadaTxt} (sem trânsito ao vivo)`;
    $('gpsResumoMetricas').textContent = `${totalTxt} · ${durTxt} · ${notaSemTransito}`;
    $('gpsProgressoBarra').style.width = `${prog.progressoPct}%`;

    const velEl = $('gpsVel');
    if (estado.velocidadeKmh != null && Number.isFinite(estado.velocidadeKmh)) {
      velEl.textContent = `${Math.round(estado.velocidadeKmh)} km/h`;
    } else {
      velEl.textContent = '-- km/h';
    }

    if (prog.chegou && !estado.chegou) {
      estado.chegou = true;
      $('gpsChegou').hidden = false;
      falar('Você chegou ao seu destino.', false);
    }

    if (estado.dirigindo && passo) {
      const frase = G.fraseVozInstrucao({
        passo,
        passoIdx: prog.passoIdx,
        distM: prog.distAteManobraM,
        chegou: prog.chegou,
        faladosSet: estado.falados
      });
      if (frase) falar(frase, false);
    }

    renderListaPassos();
  }

  async function calcularEExibirRota(origemPos, silencioso) {
    if (!estado.destino || !origemPos) return;
    const seq = ++estado.rotaSeq;
    clearTimeout(estado.timerRetryRota);
    if (!silencioso) {
      $('gpsDistManobra').textContent = 'Calculando rota…';
      $('gpsInstrucao').textContent = 'Consultando trajeto real via OSRM…';
    }
    try {
      const rota = await buscarRotaOSRM(origemPos, estado.destino);
      if (!estado.aberto || seq !== estado.rotaSeq) return;
      estado.rota = rota;
      estado.falados.clear();
      estado.ultimoRecalculoMs = Date.now();
      if (rota.coords.length >= 2) {
        estado.headingAtual = G.calcularBearing(
          { lon: rota.coords[0][0], lat: rota.coords[0][1] },
          { lon: rota.coords[1][0], lat: rota.coords[1][1] }
        );
      }
      if (estado.usandoGpsReal) mostrarAviso('', false);
      desenharRotaNoMapa();
      atualizarMarcadores();
      atualizarHUDNavegacao(origemPos);
      if (estado.dirigindo) atualizarCameraNavegacao(origemPos, estado.headingAtual, false);
      // Carrega semáforos do OSM de forma assíncrona sem travar nada
      const meio = rota.coords[Math.floor(rota.coords.length / 2)];
      if (meio) carregarSemaforosOSM({ lat: meio[1], lon: meio[0] });
    } catch (e) {
      if (!estado.aberto || seq !== estado.rotaSeq) return;
      const distM = G.haversineMetros(origemPos, estado.destino);
      const durEstS = Number.isFinite(distM) ? Math.max(60, (distM / 1000) / 30 * 3600) : 0;
      estado.rota = {
        coords: [[Number(origemPos.lon), Number(origemPos.lat)], [Number(estado.destino.lon), Number(estado.destino.lat)]],
        distanciaTotalM: distM,
        duracaoTotalS: durEstS,
        passos: [
          { texto: `Siga em direção a ${estado.destino.nome}`, rua: estado.destino.endereco || 'Destino', seta: '🧭', tipo: 'depart', mod: 'straight', ehCurva: false, distanciaM: distM, duracaoS: durEstS, local: { lat: Number(origemPos.lat), lon: Number(origemPos.lon) } },
          { texto: 'Você chegou ao destino', rua: estado.destino.nome, seta: '🏁', tipo: 'arrive', mod: '', ehCurva: false, distanciaM: 0, duracaoS: 0, local: { lat: Number(estado.destino.lat), lon: Number(estado.destino.lon) } }
        ],
        linhaDireta: true
      };
      desenharRotaNoMapa();
      atualizarMarcadores();
      atualizarHUDNavegacao(origemPos);
      mostrarAviso(`Roteador OSRM instável (${e.message || 'falha'}) — tentando de novo em 15s. Você também pode abrir no Waze, Google Maps ou Apple Maps abaixo.`, !estado.usandoGpsReal);
      estado.timerRetryRota = setTimeout(() => {
        if (estado.aberto) calcularEExibirRota(estado.ultimaPos || estado.origemAtual, true);
      }, 15000);
    }
  }

  /* ===== Geolocalização em tempo real ===== */
  function aplicarPosicaoGPS(p) {
    if (!estado.aberto || !p || !p.coords) return;
    const novaPos = { lat: p.coords.latitude, lon: p.coords.longitude };
    const anterior = estado.ultimaPos;

    if (p.coords.heading != null && Number.isFinite(p.coords.heading) && p.coords.heading >= 0) {
      estado.headingAtual = p.coords.heading;
    } else if (anterior && G.haversineMetros(anterior, novaPos) >= 4) {
      estado.headingAtual = G.calcularBearing(anterior, novaPos);
    }

    if (p.coords.speed != null && Number.isFinite(p.coords.speed) && p.coords.speed >= 0) {
      estado.velocidadeKmh = p.coords.speed * 3.6;
    } else {
      estado.velocidadeKmh = null;
    }

    const primeiraVezGPS = !estado.usandoGpsReal;
    estado.usandoGpsReal = true;
    estado.ultimaPos = novaPos;
    estado.origemAtual = novaPos;
    atualizarLinksExternos();
    atualizarMarcadores();

    if (primeiraVezGPS || !estado.rota || estado.rota.linhaDireta) {
      mostrarAviso('', false);
      calcularEExibirRota(novaPos, false);
      return;
    }

    atualizarHUDNavegacao(novaPos);
    if (estado.dirigindo) {
      atualizarCameraNavegacao(novaPos, estado.headingAtual, false);
      // Recálculo automático ao sair da rota (>40m) com intervalo mínimo de 12s
      const desvioM = G.distanciaParaRotaMetros(novaPos, estado.rota.coords);
      const agora = Date.now();
      if (desvioM > 40 && agora - estado.ultimoRecalculoMs > 12000) {
        mostrarAviso('Fora do trajeto — recalculando rota automaticamente…', false);
        falar('Recalculando a rota.', false);
        calcularEExibirRota(novaPos, true);
      }
    }
  }

  function tratarErroGPS(err) {
    if (!estado.aberto) return;
    const motivo = err && err.code === 1
      ? 'Permissão de localização negada.'
      : 'GPS indisponível ou demorou para responder.';
    const nomeOrigem = (estado.origemAtual && estado.origemAtual.nome) || 'a cidade da busca';
    mostrarAviso(`${motivo} Usando ${nomeOrigem} como ponto de partida.`, true);
  }

  function tentarObterGPS(explicito) {
    if (!navigator.geolocation) {
      tratarErroGPS({ code: 2 });
      return;
    }
    if (explicito) mostrarAviso('Tentando obter sua localização exata via GPS…', false);
    navigator.geolocation.getCurrentPosition(
      aplicarPosicaoGPS,
      tratarErroGPS,
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 3000 }
    );
  }

  function iniciarWatchGPS() {
    pararWatchGPS();
    if (!navigator.geolocation) {
      tratarErroGPS({ code: 2 });
      return;
    }
    estado.watchId = navigator.geolocation.watchPosition(
      aplicarPosicaoGPS,
      tratarErroGPS,
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 2000 }
    );
  }

  function pararWatchGPS() {
    if (estado.watchId != null && navigator.geolocation) {
      try { navigator.geolocation.clearWatch(estado.watchId); } catch (e) {}
    }
    estado.watchId = null;
  }

  async function iniciarDirecao() {
    const modal = garantirModal();
    estado.dirigindo = true;
    estado.seguirCamera = true;
    estado.chegou = false;
    $('gpsChegou').hidden = true;
    $('gpsBtnCentralizar').hidden = true;
    $('gpsPassosLista').hidden = true;
    $('gpsBtnPassos').setAttribute('aria-expanded', 'false');
    modal.classList.add('dirigindo');
    $('gpsBtnIniciar').textContent = '⏹ Parar direção';
    $('gpsBtnIniciar').classList.add('ativo');

    // Tela cheia (quando permitido pelo navegador) + Wake Lock
    try {
      if (modal.requestFullscreen && !document.fullscreenElement) {
        await modal.requestFullscreen();
      }
    } catch (e) {}
    ativarWakeLock();
    iniciarWatchGPS();

    const pos = estado.ultimaPos || estado.origemAtual;
    if (pos) atualizarCameraNavegacao(pos, estado.headingAtual, true);
    if (estado.mapGL) setTimeout(() => { try { estado.mapGL.resize(); } catch (e) {} }, 200);
    if (estado.mapLeaf) setTimeout(() => { try { estado.mapLeaf.invalidateSize(); } catch (e) {} }, 200);

    const passo = estado.rota && estado.rota.passos[estado.passoAtualIdx];
    if (passo) falar(`Iniciando navegação para ${estado.destino.nome}. ${passo.texto}.`, false);
  }

  function pararDirecao() {
    estado.dirigindo = false;
    pararWatchGPS();
    liberarWakeLock();
    if (window.speechSynthesis) { try { window.speechSynthesis.cancel(); } catch (e) {} }
    const modal = $('gpsModal');
    if (modal) modal.classList.remove('dirigindo');
    const btn = $('gpsBtnIniciar');
    if (btn) {
      btn.textContent = '🧭 Iniciar direção';
      btn.classList.remove('ativo');
    }
    try {
      if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen();
    } catch (e) {}
    if (estado.mapGL) setTimeout(() => { try { estado.mapGL.resize(); } catch (e) {} }, 200);
    if (estado.mapLeaf) setTimeout(() => { try { estado.mapLeaf.invalidateSize(); } catch (e) {} }, 200);
  }

  function fechar() {
    pararDirecao();
    estado.aberto = false;
    clearTimeout(estado.timerRetryRota);
    if (estado.abortRota) { try { estado.abortRota.abort(); } catch (e) {} }
    destruirMapas();
    const modal = $('gpsModal');
    if (modal) {
      modal.classList.remove('aberto');
      modal.setAttribute('aria-hidden', 'true');
    }
    document.body.style.overflow = '';
    document.body.classList.remove('gpsAberto');
  }

  async function abrir(lugar, origemFallback) {
    if (!lugar || lugar.lat == null || lugar.lon == null) return;
    const modal = garantirModal();
    estado.aberto = true;
    estado.dirigindo = false;
    estado.seguirCamera = true;
    estado.chegou = false;
    estado.usandoGpsReal = false;
    estado.ultimaPos = null;
    estado.velocidadeKmh = null;
    estado.rota = null;
    estado.passoAtualIdx = 0;
    estado.falados.clear();
    estado.destino = lugar;
    estado.origemAtual = (origemFallback && origemFallback.lat != null && origemFallback.lon != null)
      ? { lat: Number(origemFallback.lat), lon: Number(origemFallback.lon), nome: origemFallback.nome || 'cidade da busca' }
      : { lat: Number(lugar.lat) - 0.008, lon: Number(lugar.lon) - 0.008, nome: 'região próxima' };

    $('gpsDestinoNome').textContent = lugar.nome;
    $('gpsResumoMetricas').textContent = 'Calculando distância e tempo…';
    $('gpsDistManobra').textContent = 'Preparando mapa GPS…';
    $('gpsInstrucao').textContent = `Destino: ${lugar.nome}`;
    $('gpsRua').textContent = lugar.endereco && !/^não (informado|divulgado)$/i.test(lugar.endereco) ? lugar.endereco : '';
    $('gpsProgressoBarra').style.width = '0%';
    $('gpsChegou').hidden = true;
    $('gpsPassosLista').hidden = true;
    $('gpsBtnPassos').setAttribute('aria-expanded', 'false');
    $('gpsBtnCentralizar').hidden = true;
    $('gpsBtnIniciar').textContent = '🧭 Iniciar direção';
    $('gpsBtnIniciar').classList.remove('ativo');
    atualizarBotaoVoz();
    atualizarLinksExternos();
    mostrarAviso('Buscando sua localização GPS… usando a cidade da busca enquanto localiza.', true);

    modal.classList.add('aberto');
    modal.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    document.body.classList.add('gpsAberto');

    // Inicia mapa 3D (com fallback automático para 2D Leaflet se WebGL/tiles falharem)
    const ok3D = await montarMapa3D();
    if (!estado.aberto) return;
    if (!ok3D) await montarMapa2D();
    if (!estado.aberto) return;

    atualizarMarcadores();
    // Calcula rota imediata a partir da origem conhecida e tenta GPS real em paralelo
    calcularEExibirRota(estado.origemAtual, false);
    tentarObterGPS(false);
  }

  window.RadarGPS = {
    abrir,
    fechar,
    iniciarDirecao,
    pararDirecao,
    copiarEndereco: copiarTexto
  };
})();
