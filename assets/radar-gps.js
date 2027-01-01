// Radar PVSR — Navegador GPS 3D imersivo (MapLibre GL JS + Three.js WebGL custom layer + OpenFreeMap/OSM)
// com carro 3D real na rota, câmera baixa atrás do carro, prédios com sombreamento e profundidade,
// ruas com faixas, semáforos e árvores/parques reais do OSM, limite de velocidade real (maxspeed),
// fallback automático 2D (Leaflet/OSM), roteamento OSRM público, voz PT-BR e Wake Lock.
// Zero chaves pagas; 100% compatível com deploy estático na Vercel.
(function () {
  const G = window.RadarGPSCore;
  if (!G) return;

  const MAPLIBRE_JS = 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js';
  const MAPLIBRE_CSS = 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css';
  const LEAFLET_JS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
  const LEAFLET_CSS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
  const THREE_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/three.js/0.160.0/three.min.js';
  const ESTILOS_3D = [
    'https://tiles.openfreemap.org/styles/liberty',
    'https://tiles.openfreemap.org/styles/bright'
  ];
  const OSRM_SERVIDORES = [
    'https://router.project-osrm.org/route/v1/driving',
    'https://routing.openstreetmap.de/routed-car/route/v1/driving'
  ];
  const OVERPASS_AMBIENTE = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter'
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
    ultimoGpsMs: 0,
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
    camadasPrediosGL: [], // [{ mainId, ghostId, baseFilter }]
    corPrediosExpr: null,
    alturaPrediosBaseExpr: null,
    oclusaoAtiva: false,
    ultimaOclusaoPos: null,
    ultimaOclusaoBrg: 0,
    ultimaOclusaoMs: 0,
    prediosLocalPos: null,
    prediosLocalSeq: 0,
    prediosLocalTentativaMs: 0,
    fonteVetorialGL: null,
    edificacoes3D: [],
    edificacoesReaisOSM: [],
    corredorEdificacoes: [],
    arvoresCorredor: [],
    corredorCentroPos: null,
    filtroDistanciaPrediosPos: null,
    ultimaAssinaturaCena: '',
    camSeguindoCarro: false,
    ultimaCamPos: null,
    paddingCacheH: 0,
    camBasePitch: 71.5,
    camBasePaddingRatio: 0.50,
    camBaseZoom: 19.8,
    zoomOutAtivo: false,
    ajustandoZoomOut: false,
    horizonteOpacidade: -1,
    ultimoPassoRenderIdx: -1,
    ultimoPassosRotaSeq: -1,
    cena3D: null, // controlador da camada custom Three.js no MapLibre
    usandoCarro3D: false,
    markerUsuarioGL: null, // fallback caso Three.js não carregue
    markerDestinoGL: null,
    markersSemaforoGL: [],
    layerRotaLeaf: null,
    markerUsuarioLeaf: null,
    markerDestinoLeaf: null,
    markersSemaforoLeaf: [],
    viasOSM: [], // [{ nome, limiteKmh, coords }]
    semaforosOSM: [], // [{ lat, lon }]
    arvoresOSM: [], // [{ lat, lon, escala }]
    chegou: false,
    rotaSeq: 0,
    mapaSeq: 0,
    envSeq: 0,
    abortRota: null
  };

  const carregados = new Map();
  const estiloCache = new Map();
  const perf = { abrirStartMs: 0, mapaProntoMs: null, rotaProntaMs: null, cidade3DProntaMs: null, osmRealProntoMs: null, edificacoesCount: 0 };
  window.__radarGpsPerf = perf;

  function registrarMarcoPerf(campo, extra) {
    if (!perf.abrirStartMs) return;
    if (perf[campo] == null) perf[campo] = Math.round(performance.now() - perf.abrirStartMs);
    if (extra && typeof extra === 'object') Object.assign(perf, extra);
  }

  function preaquecerConexao(href) {
    try {
      if (document.querySelector(`link[rel="preconnect"][href="${href}"]`)) return;
      const l = document.createElement('link');
      l.rel = 'preconnect';
      l.href = href;
      l.crossOrigin = 'anonymous';
      document.head.appendChild(l);
    } catch (e) {}
  }

  function preaquecerArquivo(href, asTipo) {
    try {
      if (document.querySelector(`link[rel="prefetch"][href="${href}"]`)) return;
      const l = document.createElement('link');
      l.rel = 'prefetch';
      l.href = href;
      if (asTipo) l.as = asTipo;
      l.crossOrigin = 'anonymous';
      document.head.appendChild(l);
    } catch (e) {}
  }

  function precarregarEstiloJSON(url) {
    if (estiloCache.has(url)) return Promise.resolve(estiloCache.get(url));
    const p = fetch(url, { mode: 'cors' })
      .then(r => (r.ok ? r.json() : null))
      .then(j => {
        if (j && j.version && j.sources) { estiloCache.set(url, j); return j; }
        estiloCache.delete(url);
        return null;
      })
      .catch(() => { estiloCache.delete(url); return null; });
    estiloCache.set(url, p);
    return p;
  }

  // Aquecimento silencioso em tempo ocioso: abre TLS e aquece cache de MapLibre/Three/estilo sem atrapalhar a página inicial
  function aquecerRecursosGPS() {
    if (!suportaWebGL()) return;
    preaquecerConexao('https://unpkg.com');
    preaquecerConexao('https://cdnjs.cloudflare.com');
    preaquecerConexao('https://tiles.openfreemap.org');
    preaquecerConexao('https://router.project-osrm.org');
    preaquecerArquivo(MAPLIBRE_CSS, 'style');
    preaquecerArquivo(MAPLIBRE_JS, 'script');
    preaquecerArquivo(THREE_CDN, 'script');
    precarregarEstiloJSON(ESTILOS_3D[0]);
  }
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(aquecerRecursosGPS, { timeout: 2200 });
  } else {
    setTimeout(aquecerRecursosGPS, 1400);
  }

  function carregarCSS(href) {
    if (document.querySelector(`link[rel="stylesheet"][href="${href}"]`)) return;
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

  function ehSoftwareWebGL() {
    try {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl2') || c.getContext('webgl');
      if (!gl) return false;
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const rendererStr = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '') : String(gl.getParameter(gl.RENDERER) || '');
      return /SwiftShader|llvmpipe|Software|Mesa/i.test(rendererStr);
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
            <button type="button" class="gpsBtnMini" id="gpsBtnVoz" aria-label="Ligar ou desligar voz" aria-pressed="true"></button>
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
          <div class="gpsHorizonte" aria-hidden="true"></div>
          <div id="gpsMapaCanvas" class="gpsMapaCanvas" data-testid="gps-map-canvas"></div>
          <div class="gpsMapaBadges">
            <span class="gpsModoBadge" id="gpsModoBadge">Mapa 3D</span>
            <button type="button" class="gpsBtnFlutuante" id="gpsBtnCentralizar" hidden>🎯 Centralizar</button>
            <button type="button" class="gpsBtnFlutuante" id="gpsBtnAlternar2D3D" title="Alternar visão 3D / 2D">2D / 3D</button>
          </div>
          <div class="gpsHudMapaInferior">
            <div class="gpsHudEsquerda">
              <div class="gpsLimitePlaca" id="gpsLimitePlaca" hidden title="Limite de velocidade registrado no OpenStreetMap">
                <span id="gpsLimiteValor">60</span>
              </div>
              <div class="gpsVelCard" title="Velocidade real do GPS">
                <strong id="gpsVelValor">--</strong>
                <span>km/h</span>
              </div>
            </div>
            <div class="gpsRuaAtualPlaca" id="gpsRuaAtualPlaca" hidden>
              <span id="gpsRuaAtualTexto"></span>
            </div>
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
      if (estado.ultimaPos || estado.origemAtual) {
        atualizarCameraNavegacao(estado.ultimaPos || estado.origemAtual, estado.headingAtual, true);
      }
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
      if (abrir) renderListaPassos(true);
    };
    $('gpsBtnCopiar').onclick = () => {
      if (!estado.destino) return;
      copiarTexto(G.textoCopiarEndereco(estado.destino), $('gpsBtnCopiar'));
    };

    return div;
  }

  const SVG_VOZ_ON = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;margin-right:4px" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a9.5 9.5 0 0 1 0 14"/></svg>';
  const SVG_VOZ_OFF = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;margin-right:4px" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>';

  function atualizarBotaoVoz() {
    const b = $('gpsBtnVoz');
    if (!b) return;
    b.innerHTML = estado.vozAtiva ? `${SVG_VOZ_ON}Voz` : `${SVG_VOZ_OFF}Mudo`;
    b.setAttribute('aria-pressed', estado.vozAtiva ? 'true' : 'false');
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

  // Fallback digno de carro visto de cima/traseira caso Three.js não esteja disponível (ou no modo 2D)
  function criarSvgCarroFallback() {
    const el = document.createElement('div');
    el.className = 'gpsCarroFallback';
    el.innerHTML = `<div class="gpsPuckHalo"></div><svg viewBox="0 0 48 64" width="38" height="50" aria-hidden="true">
      <ellipse cx="24" cy="34" rx="16" ry="24" fill="rgba(15,23,42,0.34)"/>
      <rect x="11" y="7" width="26" height="48" rx="10" fill="#f8fafc" stroke="#94a3b8" stroke-width="2"/>
      <path d="M15 20 Q24 14 33 20 L31 39 Q24 43 17 39 Z" fill="#1e293b"/>
      <rect x="17" y="25" width="14" height="10" rx="3" fill="#e2e8f0"/>
      <rect x="14" y="51" width="20" height="3.2" rx="1.6" fill="#ef4444"/>
      <rect x="14" y="9" width="6" height="2.4" rx="1.2" fill="#fef08a"/>
      <rect x="28" y="9" width="6" height="2.4" rx="1.2" fill="#fef08a"/>
    </svg>`;
    return el;
  }

  function criarPinDestino(nome) {
    const el = document.createElement('div');
    el.className = 'gpsPinDestino';
    el.innerHTML = `<div class="gpsPinRotulo">${esc(nome)}</div><div class="gpsPinPonto">📍</div>`;
    return el;
  }

  /* ===== Modelos 3D procedurais (Three.js r160 compartilhado com WebGL do MapLibre) ===== */
  function criarTexturaSombraCarro(THREE) {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 256;
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(64, 128, 14, 64, 128, 62);
    g.addColorStop(0, 'rgba(15,23,42,0.52)');
    g.addColorStop(0.55, 'rgba(15,23,42,0.28)');
    g.addColorStop(1, 'rgba(15,23,42,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 256);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  // Carro 3D composto (10+ peças): chassi esculpido com chanfro, cabine vidro escuro, teto, lanternas traseiras vermelhas,
  // faróis dianteiros, retrovisores, 4 rodas com calotas metálicas e sombra de contato no asfalto.
  // Orientação local: +Z = frente, -Z = traseira, +Y = cima, base apoiada em y = 0.
  function construirCarro3D(THREE) {
    const grupo = new THREE.Group();

    // 1) Sombra suave de contato + anel luminoso dourado sutil sobre a linha da rota
    const sombraTex = criarTexturaSombraCarro(THREE);
    const sombra = new THREE.Mesh(
      new THREE.PlaneGeometry(3.2, 5.9),
      new THREE.MeshBasicMaterial({ map: sombraTex, transparent: true, depthWrite: false })
    );
    sombra.rotation.x = -Math.PI / 2;
    sombra.position.y = 0.03;
    grupo.add(sombra);

    const anelHalo = new THREE.Mesh(
      new THREE.RingGeometry(2.15, 2.55, 32),
      new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.42, side: THREE.DoubleSide, depthWrite: false })
    );
    anelHalo.rotation.x = -Math.PI / 2;
    anelHalo.position.y = 0.05;
    grupo.add(anelHalo);

    // Materiais Lambert (independentes de camera.matrixWorldInverse) em ouro metálico premium brilhante em qualquer rumo
    const matPintura = new THREE.MeshLambertMaterial({
      color: 0xffd257,
      emissive: 0x7c5308
    });
    const matOuroClaro = new THREE.MeshLambertMaterial({
      color: 0xffea9f,
      emissive: 0x996b10
    });
    const matPinturaBase = new THREE.MeshLambertMaterial({
      color: 0xc98a12,
      emissive: 0x4f3204
    });
    const matVidro = new THREE.MeshLambertMaterial({
      color: 0x1a2840,
      emissive: 0x0a1324
    });
    const matPneu = new THREE.MeshLambertMaterial({
      color: 0x111827,
      emissive: 0x06090f
    });
    const matRoda = new THREE.MeshLambertMaterial({
      color: 0xf5cb5c,
      emissive: 0x6b4706
    });
    const matDetalheEscuro = new THREE.MeshLambertMaterial({
      color: 0x1e293b,
      emissive: 0x0b111c
    });
    const matLanterna = new THREE.MeshBasicMaterial({ color: 0xff1f38 });
    const matFarol = new THREE.MeshBasicMaterial({ color: 0xfff8dc });

    // 2) Perfil lateral esculpido do chassi (ExtrudeGeometry com bevel suave)
    const perfil = new THREE.Shape();
    perfil.moveTo(-2.15, 0.30);
    perfil.lineTo(2.15, 0.30);
    perfil.lineTo(2.22, 0.58);
    perfil.quadraticCurveTo(2.18, 0.86, 1.75, 0.92); // capô dianteiro aerodinâmico
    perfil.lineTo(1.05, 0.98);
    perfil.lineTo(0.42, 1.44); // para-brisa inclinado
    perfil.lineTo(-0.92, 1.44); // teto
    perfil.lineTo(-1.72, 1.02); // vidro traseiro fastback
    perfil.lineTo(-2.16, 0.94); // porta-malas
    perfil.lineTo(-2.20, 0.52);
    perfil.closePath();

    const chassiGeo = new THREE.ExtrudeGeometry(perfil, {
      depth: 1.78,
      bevelEnabled: true,
      bevelThickness: 0.14,
      bevelSize: 0.10,
      bevelSegments: 3
    });
    chassiGeo.translate(0, 0, -0.89);
    // Perfil foi desenhado em XY (+X=frente, +Y=cima, Z=largura); rotaciona para +Z=frente!
    chassiGeo.rotateY(-Math.PI / 2);
    const chassi = new THREE.Mesh(chassiGeo, matPintura);
    grupo.add(chassi);

    // 3) Saia inferior / para-choques esportivos dourado-escuro + vinco brilhante no capô e porta-malas
    const baseInferior = new THREE.Mesh(new THREE.BoxGeometry(1.98, 0.24, 4.38), matPinturaBase);
    baseInferior.position.set(0, 0.34, 0);
    grupo.add(baseInferior);

    const capoBrilho = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.08, 1.12), matOuroClaro);
    capoBrilho.position.set(0, 0.98, 1.48);
    const malaBrilho = new THREE.Mesh(new THREE.BoxGeometry(1.66, 0.09, 0.52), matOuroClaro);
    malaBrilho.position.set(0, 0.98, -1.90);
    grupo.add(capoBrilho, malaBrilho);

    // 4) Cabine de vidro escuro panorâmico (saliente no vidro traseiro, para-brisa e laterais para silhueta esportiva inconfundível vista de trás)
    const vidroPerfil = new THREE.Shape();
    vidroPerfil.moveTo(1.04, 0.98);
    vidroPerfil.lineTo(0.42, 1.44);
    vidroPerfil.lineTo(-0.92, 1.44);
    vidroPerfil.lineTo(-1.74, 1.00);
    vidroPerfil.closePath();
    const vidroGeo = new THREE.ExtrudeGeometry(vidroPerfil, {
      depth: 1.72,
      bevelEnabled: true,
      bevelThickness: 0.05,
      bevelSize: 0.04,
      bevelSegments: 2
    });
    vidroGeo.translate(0, 0, -0.86);
    vidroGeo.rotateY(-Math.PI / 2);
    const cabineVidro = new THREE.Mesh(vidroGeo, matVidro);
    cabineVidro.scale.set(1.04, 1.03, 1.03);
    grupo.add(cabineVidro);

    // Vidro traseiro fastback inclinado escuro e nítido voltado para a câmera de perseguição (-Z)
    const vidroTraseiro = new THREE.Mesh(new THREE.BoxGeometry(1.52, 0.42, 0.72), matVidro);
    vidroTraseiro.position.set(0, 1.24, -1.42);
    vidroTraseiro.rotation.x = 0.56;
    grupo.add(vidroTraseiro);

    // 5) Painel de teto dourado-champagne esportivo sobre a cabine (com vinco traseiro)
    const teto = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.10, 1.30), matOuroClaro);
    teto.position.set(0, 1.54, -0.22);
    grupo.add(teto);

    // 6) Traseira esportiva premium: lanternas LED vermelhas duplas + faixa central + placa escura + difusor
    const faixaTraseira = new THREE.Mesh(new THREE.BoxGeometry(1.76, 0.15, 0.10), matLanterna);
    faixaTraseira.position.set(0, 0.84, -2.26);
    const blocoLanternaE = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.22, 0.11), matLanterna);
    blocoLanternaE.position.set(-0.66, 0.84, -2.27);
    const blocoLanternaD = blocoLanternaE.clone();
    blocoLanternaD.position.x = 0.66;
    const placaTraseira = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.18, 0.08), matDetalheEscuro);
    placaTraseira.position.set(0, 0.62, -2.26);
    grupo.add(faixaTraseira, blocoLanternaE, blocoLanternaD, placaTraseira);

    const difusorTraseiro = new THREE.Mesh(new THREE.BoxGeometry(1.70, 0.22, 0.10), matDetalheEscuro);
    difusorTraseiro.position.set(0, 0.36, -2.25);
    grupo.add(difusorTraseiro);

    // 7) Faróis dianteiros + grade frontal
    const farolE = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.14, 0.09), matFarol);
    farolE.position.set(-0.62, 0.72, 2.24);
    const farolD = farolE.clone();
    farolD.position.x = 0.62;
    const gradeF = new THREE.Mesh(new THREE.BoxGeometry(1.14, 0.22, 0.09), matDetalheEscuro);
    gradeF.position.set(0, 0.48, 2.24);
    grupo.add(farolE, farolD, gradeF);

    // 8) Retrovisores laterais
    const retroGeo = new THREE.BoxGeometry(0.24, 0.11, 0.18);
    const retroE = new THREE.Mesh(retroGeo, matPintura);
    retroE.position.set(-1.05, 1.03, 0.52);
    const retroD = new THREE.Mesh(retroGeo, matPintura);
    retroD.position.set(1.05, 1.03, 0.52);
    grupo.add(retroE, retroD);

    // 9) 4 Rodas completas (pneu + aro metálico) apoiadas em y = 0
    const pneuGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.26, 14);
    pneuGeo.rotateZ(Math.PI / 2);
    const aroGeo = new THREE.CylinderGeometry(0.21, 0.21, 0.28, 10);
    aroGeo.rotateZ(Math.PI / 2);
    const posRodas = [
      [-0.93, 0.36, 1.32],
      [0.93, 0.36, 1.32],
      [-0.93, 0.36, -1.32],
      [0.93, 0.36, -1.32]
    ];
    for (const [rx, ry, rz] of posRodas) {
      const pneu = new THREE.Mesh(pneuGeo, matPneu);
      pneu.position.set(rx, ry, rz);
      const aro = new THREE.Mesh(aroGeo, matRoda);
      aro.position.set(rx, ry, rz);
      grupo.add(pneu, aro);
    }

    // Desabilita frustum culling em todos os meshes (câmera custom Mercator do MapLibre)
    grupo.traverse(obj => { obj.frustumCulled = false; });
    return grupo;
  }

  /* ===== Texturas procedurais leves (Canvas 2D em memória, ZERO 404) para casas, prédios e comércios 3D ===== */
  function criarTexturasArquitetura3D(THREE) {
    const configurarTex = (canvas, repX, repY) => {
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      if (repX || repY) tex.repeat.set(repX || 1, repY || 1);
      tex.needsUpdate = true;
      return tex;
    };

    // 1) Fachada de prédio (256x256): andares bem definidos, janelas azul-celeste com reflexo, hall térreo e sombra de apoio no chão
    const cPred = document.createElement('canvas');
    cPred.width = 256;
    cPred.height = 256;
    const pCtx = cPred.getContext('2d');
    pCtx.fillStyle = '#f6f8fb';
    pCtx.fillRect(0, 0, 256, 256);
    for (let row = 0; row < 6; row++) {
      const y = 12 + row * 34;
      pCtx.fillStyle = '#dce5f0';
      pCtx.fillRect(0, y + 26, 256, 4);
      for (let col = 0; col < 5; col++) {
        const x = 14 + col * 47;
        pCtx.fillStyle = '#2d4663';
        pCtx.fillRect(x, y, 34, 21);
        const g = pCtx.createLinearGradient(x, y, x + 34, y + 21);
        g.addColorStop(0, '#8ad0ff');
        g.addColorStop(0.5, '#4c96dc');
        g.addColorStop(1, '#2b66a3');
        pCtx.fillStyle = g;
        pCtx.fillRect(x + 3, y + 3, 28, 15);
        pCtx.fillStyle = 'rgba(255,255,255,0.42)';
        pCtx.fillRect(x + 5, y + 4, 8, 12);
      }
    }
    // Térreo envidraçado + base de apoio
    pCtx.fillStyle = '#cbd7e6';
    pCtx.fillRect(0, 218, 256, 38);
    for (let col = 0; col < 3; col++) {
      const x = 18 + col * 78;
      pCtx.fillStyle = '#263f5c';
      pCtx.fillRect(x, 224, 62, 26);
      pCtx.fillStyle = '#7ac5f8';
      pCtx.fillRect(x + 3, 227, 56, 20);
    }
    pCtx.fillStyle = 'rgba(28,44,64,0.28)';
    pCtx.fillRect(0, 246, 256, 10);

    // 2) Fachada de casa (256x256): paredes aconchegantes com janelas simétricas de esquadria branca e rodapé firme (sem porta esticada)
    const cCasa = document.createElement('canvas');
    cCasa.width = 256;
    cCasa.height = 256;
    const hCtx = cCasa.getContext('2d');
    hCtx.fillStyle = '#fdfaf4';
    hCtx.fillRect(0, 0, 256, 256);
    // Friso superior sob o beiral do telhado
    hCtx.fillStyle = 'rgba(90,72,56,0.14)';
    hCtx.fillRect(0, 0, 256, 14);
    // 2 pavimentos leves de janelas residenciais nítidas com moldura branca
    for (const ry of [44, 134]) {
      for (let col = 0; col < 3; col++) {
        const wx = 22 + col * 78;
        // Sombra sutil do peitoril
        hCtx.fillStyle = 'rgba(55,65,81,0.22)';
        hCtx.fillRect(wx - 4, ry + 56, 64, 6);
        // Moldura branca
        hCtx.fillStyle = '#ffffff';
        hCtx.fillRect(wx - 3, ry - 3, 62, 60);
        // Vidro azul-celeste suave
        const gw = hCtx.createLinearGradient(wx, ry, wx + 56, ry + 54);
        gw.addColorStop(0, '#8dd0ff');
        gw.addColorStop(1, '#4c8ec9');
        hCtx.fillStyle = gw;
        hCtx.fillRect(wx, ry, 56, 54);
        // Esquadria interna em cruz
        hCtx.fillStyle = '#ffffff';
        hCtx.fillRect(wx + 26, ry, 4, 54);
        hCtx.fillRect(wx, ry + 25, 56, 4);
        hCtx.fillStyle = 'rgba(255,255,255,0.38)';
        hCtx.fillRect(wx + 4, ry + 4, 14, 18);
      }
    }
    // Rodapé de pedra + sombra de contato no chão
    hCtx.fillStyle = '#c8c0b4';
    hCtx.fillRect(0, 224, 256, 20);
    hCtx.fillStyle = 'rgba(35,45,58,0.30)';
    hCtx.fillRect(0, 244, 256, 12);

    // 3) Fachada de estabelecimento/comércio (256x256): vitrine ampla iluminada, porta de entrada central, placa superior e acabamento nítido
    const cCom = document.createElement('canvas');
    cCom.width = 256;
    cCom.height = 256;
    const mCtx = cCom.getContext('2d');
    mCtx.fillStyle = '#fcf8f2';
    mCtx.fillRect(0, 0, 256, 256);
    // Andar superior com janelas comerciais
    mCtx.fillStyle = '#edf3fa';
    mCtx.fillRect(0, 0, 256, 84);
    for (let i = 0; i < 4; i++) {
      mCtx.fillStyle = '#253c56';
      mCtx.fillRect(14 + i * 59, 18, 46, 46);
      const gu = mCtx.createLinearGradient(0, 18, 0, 64);
      gu.addColorStop(0, '#9bd8ff');
      gu.addColorStop(1, '#3b82c4');
      mCtx.fillStyle = gu;
      mCtx.fillRect(18 + i * 59, 22, 38, 38);
    }
    // Sombra projetada pelo toldo sobre a fachada
    mCtx.fillStyle = 'rgba(20,30,48,0.22)';
    mCtx.fillRect(0, 84, 256, 26);
    // Vitrine comercial esquerda e direita + porta de vidro central bem legíveis
    mCtx.fillStyle = '#1b314b';
    mCtx.fillRect(10, 112, 236, 130);
    // Luz quente convidativa dentro das vitrines
    const gv = mCtx.createLinearGradient(10, 112, 246, 242);
    gv.addColorStop(0, '#fff7d6');
    gv.addColorStop(0.38, '#b5e8ff');
    gv.addColorStop(1, '#4ca2e8');
    mCtx.fillStyle = gv;
    mCtx.fillRect(16, 118, 76, 114);
    mCtx.fillRect(164, 118, 76, 114);
    // Porta central da loja com puxador
    const gp = mCtx.createLinearGradient(98, 118, 158, 238);
    gp.addColorStop(0, '#6bc2fa');
    gp.addColorStop(1, '#245d9c');
    mCtx.fillStyle = gp;
    mCtx.fillRect(98, 118, 60, 120);
    mCtx.fillStyle = '#f8fafc';
    mCtx.fillRect(126, 118, 4, 120);
    mCtx.fillStyle = '#fde047';
    mCtx.fillRect(118, 174, 5, 18);
    mCtx.fillRect(133, 174, 5, 18);
    // Reflexo diagonal nítido nas vitrines + base
    mCtx.fillStyle = 'rgba(255,255,255,0.52)';
    mCtx.fillRect(24, 126, 18, 92);
    mCtx.fillRect(172, 126, 18, 92);
    mCtx.fillStyle = 'rgba(20,34,52,0.34)';
    mCtx.fillRect(0, 242, 256, 14);

    // 4) Telhado de telhas cerâmicas/ardósia com relevo horizontal nítido
    const cTel = document.createElement('canvas');
    cTel.width = 128;
    cTel.height = 128;
    const tCtx = cTel.getContext('2d');
    tCtx.fillStyle = '#f6efe8';
    tCtx.fillRect(0, 0, 128, 128);
    for (let y = 0; y < 128; y += 12) {
      tCtx.fillStyle = 'rgba(55,24,10,0.20)';
      tCtx.fillRect(0, y, 128, 3);
      tCtx.fillStyle = 'rgba(255,255,255,0.22)';
      tCtx.fillRect(0, y + 3, 128, 2);
    }

    // 5) Toldo listrado clássico de comércio (listras alternadas claras/coloridas para leitura instantânea!)
    const cTol = document.createElement('canvas');
    cTol.width = 128;
    cTol.height = 64;
    const aCtx = cTol.getContext('2d');
    aCtx.fillStyle = '#ffffff';
    aCtx.fillRect(0, 0, 128, 64);
    for (let x = 0; x < 128; x += 16) {
      aCtx.fillStyle = (x % 32 === 0) ? '#ffffff' : '#d6dce5';
      aCtx.fillRect(x, 0, 16, 64);
    }
    aCtx.fillStyle = 'rgba(15,23,42,0.22)';
    aCtx.fillRect(0, 56, 128, 8);

    return {
      predio: configurarTex(cPred, 1, 1),
      casa: configurarTex(cCasa, 1, 1),
      comercio: configurarTex(cCom, 1, 1),
      telhado: configurarTex(cTel, 2, 2),
      toldo: configurarTex(cTol, 1, 1)
    };
  }

  // Geometria de telhado inclinado de duas águas (prisma triangular com beiral, apoiado em y=0..1, largura X=-0.56..+0.56, prof Z=-0.56..+0.56)
  function criarGeometriaTelhadoDuasAguas(THREE) {
    const hw = 0.56;
    const hd = 0.56;
    const h = 1.0;
    // 2 águas inclinadas + 2 oitões triangulares (não-indexado para normais planas nítidas em cada água do telhado)
    const verts = new Float32Array([
      // Água frontal (+Z)
      -hw, 0, hd,   hw, 0, hd,   hw, h, 0,
      -hw, 0, hd,   hw, h, 0,   -hw, h, 0,
      // Água traseira (-Z)
       hw, 0, -hd, -hw, 0, -hd, -hw, h, 0,
       hw, 0, -hd, -hw, h, 0,    hw, h, 0,
      // Oitão direito (+X)
       hw, 0, hd,   hw, 0, -hd,  hw, h, 0,
      // Oitão esquerdo (-X)
      -hw, 0, -hd, -hw, 0, hd,  -hw, h, 0
    ]);
    const uvs = new Float32Array([
      0, 0, 1, 0, 1, 1,   0, 0, 1, 1, 0, 1,
      0, 0, 1, 0, 1, 1,   0, 0, 1, 1, 0, 1,
      0, 0, 1, 0, 0.5, 1,
      0, 0, 1, 0, 0.5, 1
    ]);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.computeVertexNormals();
    return geo;
  }

  // Semáforo 3D compacto na calçada (poste + caixa + luzes) somente onde OSM registra highway=traffic_signals
  function construirSemaforo3D(THREE) {
    const g = new THREE.Group();
    const matPoste = new THREE.MeshLambertMaterial({ color: 0x475569, emissive: 0x111827 });
    const matCaixa = new THREE.MeshLambertMaterial({ color: 0x1e293b, emissive: 0x090d16 });

    const poste = new THREE.Mesh(new THREE.CylinderGeometry(0.10, 0.13, 4.4, 8), matPoste);
    poste.position.y = 2.2;
    const caixa = new THREE.Mesh(new THREE.BoxGeometry(0.56, 1.48, 0.42), matCaixa);
    caixa.position.y = 4.65;

    const lenteGeo = new THREE.SphereGeometry(0.16, 8, 6);
    const lVerm = new THREE.Mesh(lenteGeo, new THREE.MeshBasicMaterial({ color: 0xef4444 }));
    lVerm.position.set(0, 5.06, 0.18);
    const lAmar = new THREE.Mesh(lenteGeo, new THREE.MeshBasicMaterial({ color: 0xf59e0b }));
    lAmar.position.set(0, 4.65, 0.18);
    const lVerd = new THREE.Mesh(lenteGeo, new THREE.MeshBasicMaterial({ color: 0x22c55e }));
    lVerd.position.set(0, 4.24, 0.18);

    const lVermB = lVerm.clone(); lVermB.position.z = -0.18;
    const lAmarB = lAmar.clone(); lAmarB.position.z = -0.18;
    const lVerdB = lVerd.clone(); lVerdB.position.z = -0.18;

    g.add(poste, caixa, lVerm, lAmar, lVerd, lVermB, lAmarB, lVerdB);
    g.traverse(obj => { obj.frustumCulled = false; });
    return g;
  }

  // Camada customizada WebGL/Three.js integrada ao MapLibre GL JS:
  // carro 3D dourado + faixa 3D azul luminosa da rota + casas com telhado + prédios com janelas/cobertura +
  // estabelecimentos com vitrine/toldo + árvores 3D + postes + semáforos + oclusão cirúrgica em tempo real
  function criarCamada3DThree(map, ancoraPos) {
    const THREE = window.THREE;
    if (!THREE || !window.maplibregl) return null;

    let ancoraLatLon = { lat: Number(ancoraPos.lat), lon: Number(ancoraPos.lon) };
    let originMerc = window.maplibregl.MercatorCoordinate.fromLngLat(
      [ancoraLatLon.lon, ancoraLatLon.lat],
      0
    );
    let meterScale = originMerc.meterInMercatorCoordinateUnits();
    const ultimosDados = {
      rota: null,
      edificacoes: null,
      semaforos: null,
      arvores: null,
      postes: null
    };

    const sceneRota = new THREE.Scene();
    const sceneAmbiente = new THREE.Scene();
    const sceneFaixaGuia = new THREE.Scene();
    const sceneCarro = new THREE.Scene();
    const camera = new THREE.Camera();

    // Iluminação diurna 360° rica e equilibrada: NENHUMA parede jamais fica preta ou sem contraste!
    function adicionarLuzes(destinoScene, ehCarro) {
      destinoScene.add(new THREE.AmbientLight(ehCarro ? 0xfff6dc : 0xf4f8ff, ehCarro ? 1.25 : 0.85));
      destinoScene.add(new THREE.HemisphereLight(0xf8fbff, ehCarro ? 0x8a6116 : 0xa3b7cc, ehCarro ? 1.15 : 1.05));
      const sun = new THREE.DirectionalLight(0xfff9e8, ehCarro ? 1.35 : 0.92);
      sun.position.set(55, 120, 65);
      destinoScene.add(sun);
      const fill = new THREE.DirectionalLight(0xdbeafe, ehCarro ? 1.05 : 0.55);
      fill.position.set(-55, 75, -55);
      destinoScene.add(fill);
    }
    adicionarLuzes(sceneAmbiente, false);
    adicionarLuzes(sceneCarro, true);

    const texturasArq = criarTexturasArquitetura3D(THREE);

    // Geometrias base compartilhadas (pivotadas no chão y = 0 para assentamento perfeito e zero realocação na GPU)
    const geoCaixaUnit = new THREE.BoxGeometry(1, 1, 1);
    geoCaixaUnit.translate(0, 0.5, 0);
    const geoTelhadoUnit = criarGeometriaTelhadoDuasAguas(THREE);
    const geoToldoUnit = new THREE.BoxGeometry(1.02, 0.30, 1.95);
    geoToldoUnit.rotateX(0.32);
    const geoTroncoUnit = new THREE.CylinderGeometry(0.22, 0.34, 2.5, 6);
    geoTroncoUnit.translate(0, 1.25, 0);
    const geoCopaUnit = new THREE.IcosahedronGeometry(1.9, 1);
    geoCopaUnit.scale(1.0, 1.15, 1.0);
    geoCopaUnit.translate(0, 4.0, 0);
    const geoCopaTopoUnit = new THREE.IcosahedronGeometry(1.28, 1);
    geoCopaTopoUnit.translate(0.22, 5.25, -0.14);
    const geoPosteHasteUnit = new THREE.CylinderGeometry(0.09, 0.13, 6.2, 6);
    geoPosteHasteUnit.translate(0, 3.1, 0);
    const geoPosteLampUnit = new THREE.BoxGeometry(0.52, 0.18, 1.15);
    geoPosteLampUnit.translate(0, 6.18, 0.52);

    const geometriasCompartilhadas = [
      geoCaixaUnit, geoTelhadoUnit, geoToldoUnit,
      geoTroncoUnit, geoCopaUnit, geoCopaTopoUnit,
      geoPosteHasteUnit, geoPosteLampUnit
    ];

    // Materiais arquitetônicos compartilhados (sólidos leves, zero passes fantasmas ociosos na GPU; topo liso sem janelas)
    const matPredioLadoS = new THREE.MeshLambertMaterial({ color: 0xffffff, map: texturasArq.predio });
    const matTopoLisoS = new THREE.MeshLambertMaterial({ color: 0xe6edf5 });
    const matPredioSolido = [matPredioLadoS, matPredioLadoS, matTopoLisoS, matTopoLisoS, matPredioLadoS, matPredioLadoS];

    const matLajeSolido = new THREE.MeshLambertMaterial({ color: 0xe8eff7 });
    const matCoberturaSolido = new THREE.MeshLambertMaterial({ color: 0xcbd8e6 });

    const matCasaLadoS = new THREE.MeshLambertMaterial({ color: 0xffffff, map: texturasArq.casa });
    const matCasaSolido = [matCasaLadoS, matCasaLadoS, matTopoLisoS, matTopoLisoS, matCasaLadoS, matCasaLadoS];

    const matTelhadoSolido = new THREE.MeshLambertMaterial({ color: 0xffffff, map: texturasArq.telhado });

    const matComLadoS = new THREE.MeshLambertMaterial({ color: 0xffffff, map: texturasArq.comercio });
    const matComercioSolido = [matComLadoS, matComLadoS, matTopoLisoS, matTopoLisoS, matComLadoS, matComLadoS];
    const matToldoSolido = new THREE.MeshLambertMaterial({ color: 0xffffff, map: texturasArq.toldo });
    const matTesteiraSolido = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const matJardimSolido = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const matCalcadaSolido = new THREE.MeshLambertMaterial({ color: 0xdbe6f0 });
    const matTroncoSolido = new THREE.MeshLambertMaterial({ color: 0x7a5738 });
    const matCopaSolido = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const matPosteHasteSolido = new THREE.MeshLambertMaterial({ color: 0x64748b });
    const matPosteLampSolido = new THREE.MeshBasicMaterial({ color: 0xfff3b0 });

    const materiaisCompartilhados = [
      matPredioLadoS, matTopoLisoS,
      matLajeSolido, matCoberturaSolido,
      matCasaLadoS, matTelhadoSolido,
      matComLadoS, matToldoSolido,
      matTesteiraSolido, matJardimSolido, matCalcadaSolido,
      matTroncoSolido, matCopaSolido, matPosteHasteSolido, matPosteLampSolido
    ];

    const carroGrupo = construirCarro3D(THREE);
    sceneCarro.add(carroGrupo);

    const grupoRota3D = new THREE.Group();
    sceneRota.add(grupoRota3D);

    const grupoFaixaGuia = new THREE.Group();
    sceneFaixaGuia.add(grupoFaixaGuia);

    const grupoArquitetura = new THREE.Group();
    sceneAmbiente.add(grupoArquitetura);

    const grupoSemaforos = new THREE.Group();
    sceneAmbiente.add(grupoSemaforos);

    const grupoArvores = new THREE.Group();
    sceneAmbiente.add(grupoArvores);

    const grupoPostes = new THREE.Group();
    sceneAmbiente.add(grupoPostes);

    const posVisual = {
      lat: Number(ancoraPos.lat),
      lon: Number(ancoraPos.lon),
      heading: estado.headingAtual || 0
    };
    const posAlvo = {
      lat: Number(ancoraPos.lat),
      lon: Number(ancoraPos.lon),
      heading: estado.headingAtual || 0
    };

    // Registro leve de instâncias arquitetônicas para oclusão cirúrgica em tempo real (<0.05ms, zero setFilter)
    let registroArq = null;
    let ultimaOclusaoArqMs = 0;
    const matZero = new THREE.Matrix4().makeScale(0, 0, 0);

    function lngLatParaLocalMetros(lon, lat) {
      const m = window.maplibregl.MercatorCoordinate.fromLngLat([Number(lon), Number(lat)], 0);
      return {
        x: (m.x - originMerc.x) / meterScale,
        z: (m.y - originMerc.y) / meterScale
      };
    }

    function limparGrupo(g, preservarCompartilhados) {
      while (g.children.length) {
        const ch = g.children[0];
        g.remove(ch);
        ch.traverse(obj => {
          if (obj.geometry && (!preservarCompartilhados || !geometriasCompartilhadas.includes(obj.geometry))) {
            obj.geometry.dispose();
          }
          if (obj.material) {
            const arr = Array.isArray(obj.material) ? obj.material : [obj.material];
            for (const m of arr) {
              if (preservarCompartilhados && materiaisCompartilhados.includes(m)) continue;
              m.dispose();
            }
          }
        });
      }
    }

    // Constrói faixa 3D luminosa AZUL da rota + chevrons direcionais brancos sobre o asfalto (visível à frente inclusive em curvas e sem deformar no zoom!)
    function atualizarRota3D(coords) {
      ultimosDados.rota = Array.isArray(coords) ? coords : null;
      if (Array.isArray(coords) && coords.length >= 2) {
        const p0 = { lat: Number(coords[0][1]), lon: Number(coords[0][0]) };
        if (Number.isFinite(p0.lat) && Number.isFinite(p0.lon) && G.haversineMetros(ancoraLatLon, p0) > 900) {
          reancorarOrigem(p0, true);
          return;
        }
      }
      limparGrupo(grupoRota3D, false);
      limparGrupo(grupoFaixaGuia, false);
      if (!Array.isArray(coords) || coords.length < 2) return;

      const coordsSub = G.subdividirRotaMetros ? G.subdividirRotaMetros(coords, 12) : coords;
      const ptsBrutos = [];
      let distAcumRota = 0;
      for (const c of coordsSub) {
        if (!Array.isArray(c) || c.length < 2) continue;
        const loc = lngLatParaLocalMetros(c[0], c[1]);
        if (ptsBrutos.length) {
          const prev = ptsBrutos[ptsBrutos.length - 1];
          const segL = Math.hypot(loc.x - prev.x, loc.z - prev.z);
          if (segL < 0.85) continue;
          distAcumRota += segL;
        }
        ptsBrutos.push(loc);
        // Mantém a fita 3D leve nos próximos ~1950m (além disso a camada vetorial do MapLibre assume com suavidade)
        if (distAcumRota > 1950) break;
      }
      if (ptsBrutos.length < 2) return;

      // Suaviza vértices em curvas fechadas (arcos de ~7.2m) para largura 100% uniforme sem estrangular nem dobrar a pista!
      const pts = G.suavizarCurvasRotaLocal ? G.suavizarCurvasRotaLocal(ptsBrutos, 7.2) : ptsBrutos;
      if (pts.length < 2) return;

      const criarFaixa = (pontosLista, meiaLargura, yAlt, corHex, opacidade, ordemRender, ignorarProfundidade) => {
        const posArr = [];
        const idxArr = [];
        let lastNx = 1;
        let lastNz = 0;
        for (let i = 0; i < pontosLista.length; i++) {
          const p = pontosLista[i];
          const prev = i > 0 ? pontosLista[i - 1] : null;
          const next = i < pontosLista.length - 1 ? pontosLista[i + 1] : null;
          let ux1 = 0, uz1 = 0, has1 = false;
          let ux2 = 0, uz2 = 0, has2 = false;
          if (prev) {
            const d1 = Math.hypot(p.x - prev.x, p.z - prev.z);
            if (d1 > 0.05) { ux1 = (p.x - prev.x) / d1; uz1 = (p.z - prev.z) / d1; has1 = true; }
          }
          if (next) {
            const d2 = Math.hypot(next.x - p.x, next.z - p.z);
            if (d2 > 0.05) { ux2 = (next.x - p.x) / d2; uz2 = (next.z - p.z) / d2; has2 = true; }
          }
          let dx = (has1 ? ux1 : 0) + (has2 ? ux2 : 0);
          let dz = (has1 ? uz1 : 0) + (has2 ? uz2 : 0);
          const len = Math.hypot(dx, dz);
          let nx = lastNx;
          let nz = lastNz;
          let miter = 1.0;
          if (len > 0.15) {
            dx /= len;
            dz /= len;
            nx = -dz;
            nz = dx;
            if (has1 && has2) {
              const cosHalf = Math.max(0.72, ux1 * dx + uz1 * dz);
              miter = Math.min(1.36, 1 / cosHalf);
            }
          } else if (has2) {
            nx = -uz2;
            nz = ux2;
          } else if (has1) {
            nx = -uz1;
            nz = ux1;
          }
          lastNx = nx;
          lastNz = nz;
          const halfW = meiaLargura * miter;
          posArr.push(
            p.x + nx * halfW, yAlt, p.z + nz * halfW,
            p.x - nx * halfW, yAlt, p.z - nz * halfW
          );
          if (i < pontosLista.length - 1) {
            const b = i * 2;
            idxArr.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
          }
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
        geo.setIndex(idxArr);
        const mat = new THREE.MeshBasicMaterial({
          color: corHex,
          transparent: opacidade < 1,
          opacity: opacidade,
          side: THREE.DoubleSide,
          depthTest: !ignorarProfundidade,
          depthWrite: false
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.frustumCulled = false;
        if (Number.isFinite(ordemRender)) mesh.renderOrder = ordemRender;
        return mesh;
      };

      // Estende o leito asfaltado 140m ATRÁS do carro (cobre até a borda inferior em qualquer celular/tablet alto sem nunca mostrar ponta magra!)
      // e inicia a faixa azul 1.2m sob o carro para sair limpa do para-choque dianteiro
      const ptsAsfalto = pts.slice();
      const ptsRota = pts.slice();
      const d0x = pts[1].x - pts[0].x;
      const d0z = pts[1].z - pts[0].z;
      const d0L = Math.hypot(d0x, d0z);
      if (d0L > 0.1) {
        const ux = d0x / d0L;
        const uz = d0z / d0L;
        ptsAsfalto.unshift(
          { x: pts[0].x - ux * 140, z: pts[0].z - uz * 140 },
          { x: pts[0].x - ux * 104, z: pts[0].z - uz * 104 },
          { x: pts[0].x - ux * 70, z: pts[0].z - uz * 70 },
          { x: pts[0].x - ux * 38, z: pts[0].z - uz * 38 },
          { x: pts[0].x - ux * 16, z: pts[0].z - uz * 16 }
        );
        ptsRota.unshift({ x: pts[0].x - ux * 1.2, z: pts[0].z - uz * 1.2 });
      }

      // Camada 0 (opaca, renderOrder 1..3): calçada + guias brancas + leito asfaltado escuro contínuo e uniforme de ponta a ponta
      grupoRota3D.add(criarFaixa(ptsAsfalto, 6.20, 0.01, 0xcad7e4, 1.0, 1, false));
      grupoRota3D.add(criarFaixa(ptsAsfalto, 5.45, 0.03, 0xf1f5f9, 1.0, 2, false));
      grupoRota3D.add(criarFaixa(ptsAsfalto, 5.00, 0.05, 0x455a75, 1.0, 3, false));

      // Camada 1-3 (y=0.20..0.26, acima de asfalto e calçadas): faixa AZUL elétrica larga, contínua e luminosa saindo da frente do carro até o horizonte
      grupoRota3D.add(criarFaixa(ptsRota, 2.12, 0.20, 0x082e9c, 0.99, 5, false));
      grupoRota3D.add(criarFaixa(ptsRota, 1.70, 0.23, 0x1474ff, 1.0, 6, false));
      grupoRota3D.add(criarFaixa(ptsRota, 0.66, 0.26, 0x7ee6ff, 0.96, 7, false));

      // Guia translúcida de continuidade nos próximos 95m: mantém a curva próxima visível mesmo atrás de prédio de esquina sem riscar prédios distantes
      const ptsGuia = [ptsRota[0]];
      let distGuia = 0;
      for (let i = 1; i < ptsRota.length; i++) {
        const segG = Math.hypot(ptsRota[i].x - ptsRota[i - 1].x, ptsRota[i].z - ptsRota[i - 1].z);
        if (distGuia + segG >= 95) {
          const f = segG > 0 ? (95 - distGuia) / segG : 1;
          ptsGuia.push({
            x: ptsRota[i - 1].x + (ptsRota[i].x - ptsRota[i - 1].x) * f,
            z: ptsRota[i - 1].z + (ptsRota[i].z - ptsRota[i - 1].z) * f
          });
          break;
        }
        ptsGuia.push(ptsRota[i]);
        distGuia += segG;
      }
      if (ptsGuia.length >= 2) {
        grupoFaixaGuia.add(criarFaixa(ptsGuia, 1.48, 0.24, 0x1474ff, 0.30, 1, true));
        grupoFaixaGuia.add(criarFaixa(ptsGuia, 0.52, 0.27, 0x90ebff, 0.24, 2, true));
      }

      // Faixas tracejadas brancas laterais nas pistas + chevrons direcionais brancos sobre a rota azul
      const chevrons = [];
      const tracejados = [];
      let acum = 5.0;
      let acumTr = 4;
      for (let i = 0; i < ptsAsfalto.length - 1 && tracejados.length < 130; i++) {
        const a = ptsAsfalto[i], b = ptsAsfalto[i + 1];
        const seg = Math.hypot(b.x - a.x, b.z - a.z);
        if (seg < 1) continue;
        const ux = (b.x - a.x) / seg;
        const uz = (b.z - a.z) / seg;
        const nx = -uz;
        const nz = ux;
        const ang = Math.atan2(ux, uz);
        let cur = acumTr;
        while (cur <= seg && tracejados.length < 130) {
          const f = cur / seg;
          const px = a.x + (b.x - a.x) * f;
          const pz = a.z + (b.z - a.z) * f;
          tracejados.push({ x: px + nx * 3.15, z: pz + nz * 3.15, ang });
          tracejados.push({ x: px - nx * 3.15, z: pz - nz * 3.15, ang });
          cur += 9.5;
        }
        acumTr = cur - seg;
      }
      if (tracejados.length) {
        const trGeo = new THREE.PlaneGeometry(0.24, 3.8);
        trGeo.rotateX(-Math.PI / 2);
        const trMat = new THREE.MeshBasicMaterial({ color: 0xf1f5f9, transparent: true, opacity: 0.78, side: THREE.DoubleSide, depthWrite: false });
        const instTr = new THREE.InstancedMesh(trGeo, trMat, tracejados.length);
        const dTr = new THREE.Object3D();
        for (let i = 0; i < tracejados.length; i++) {
          dTr.position.set(tracejados[i].x, 0.075, tracejados[i].z);
          dTr.rotation.set(0, tracejados[i].ang, 0);
          dTr.scale.setScalar(1);
          dTr.updateMatrix();
          instTr.setMatrixAt(i, dTr.matrix);
        }
        instTr.instanceMatrix.needsUpdate = true;
        instTr.frustumCulled = false;
        instTr.renderOrder = 4;
        grupoRota3D.add(instTr);
      }

      for (let i = 0; i < pts.length - 1 && chevrons.length < 75; i++) {
        const a = pts[i], b = pts[i + 1];
        const seg = Math.hypot(b.x - a.x, b.z - a.z);
        if (seg < 1) continue;
        const ang = Math.atan2(b.x - a.x, b.z - a.z);
        let cur = acum;
        while (cur <= seg && chevrons.length < 75) {
          const f = cur / seg;
          chevrons.push({ x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f, ang });
          cur += 13;
        }
        acum = cur - seg;
      }
      if (chevrons.length) {
        const shp = new THREE.Shape();
        shp.moveTo(0, 1.38);
        shp.lineTo(1.08, -0.50);
        shp.lineTo(0.58, -0.50);
        shp.lineTo(0, 0.40);
        shp.lineTo(-0.58, -0.50);
        shp.lineTo(-1.08, -0.50);
        shp.closePath();
        const chevGeo = new THREE.ShapeGeometry(shp);
        chevGeo.rotateX(Math.PI / 2); // plano XZ apontando para +Z
        const chevMat = new THREE.MeshBasicMaterial({
          color: 0xffffff,
          transparent: true,
          opacity: 0.96,
          side: THREE.DoubleSide,
          depthWrite: false
        });
        const instChev = new THREE.InstancedMesh(chevGeo, chevMat, chevrons.length);
        const dummy = new THREE.Object3D();
        for (let i = 0; i < chevrons.length; i++) {
          dummy.position.set(chevrons[i].x, 0.29, chevrons[i].z);
          dummy.rotation.set(0, chevrons[i].ang, 0);
          dummy.scale.setScalar(1);
          dummy.updateMatrix();
          instChev.setMatrixAt(i, dummy.matrix);
        }
        instChev.instanceMatrix.needsUpdate = true;
        instChev.frustumCulled = false;
        instChev.renderOrder = 8;
        grupoRota3D.add(instChev);
      }
      map.triggerRepaint();
    }

    // Constrói arquitetura 3D real por InstancedMesh (casas com telhado + quintal verde, prédios com janelas/cobertura + calçada, comércios com vitrine/toldo + calçada)
    function atualizarEdificacoes3D(itens) {
      ultimosDados.edificacoes = Array.isArray(itens) ? itens : null;
      limparGrupo(grupoArquitetura, true);
      registroArq = null;
      if (!Array.isArray(itens) || !itens.length) {
        map.triggerRepaint();
        return;
      }

      const casas = [];
      const predios = [];
      const comercios = [];
      for (const it of itens) {
        if (it.tipo === 'casa') casas.push(it);
        else if (it.tipo === 'comercio') comercios.push(it);
        else predios.push(it);
      }

      const dummy = new THREE.Object3D();
      const cor = new THREE.Color();
      const criarInst = (geo, matS, count) => {
        const s = new THREE.InstancedMesh(geo, matS, count);
        s.frustumCulled = false;
        grupoArquitetura.add(s);
        return s;
      };

      const registros = []; // [{ x, z, raio, oculto, camadas: [{ s, idx, mat }] }]

      // 1) CASAS: base de gramado verde vivo + paredes quentes coloridas com janelas + telhado inclinado de duas águas (terracota/telha/ardósia)
      if (casas.length) {
        const instJardim = criarInst(geoCaixaUnit, matJardimSolido, casas.length);
        const instCorpo = criarInst(geoCaixaUnit, matCasaSolido, casas.length);
        const instTelhado = criarInst(geoTelhadoUnit, matTelhadoSolido, casas.length);
        const tonsParede = [0xffe4b5, 0xffcfb8, 0xc7ebd4, 0xcbe4ff, 0xffea9f, 0xf7d0e4];
        const tonsTelhado = [0xd94626, 0xc2410c, 0x2563eb, 0x15803d, 0xb91c1c, 0x7c3aed];
        const tonsJardim = [0x6fd97f, 0x5fce70, 0x7be08a];

        for (let i = 0; i < casas.length; i++) {
          const it = casas[i];
          const loc = lngLatParaLocalMetros(it.lon, it.lat);
          const altCorpo = Math.max(3.6, it.altura * 0.72);
          const altTelh = Math.max(1.9, Math.min(3.5, it.profundidade * 0.27));
          const rotY = it.rotRad;

          dummy.position.set(loc.x, 0.02, loc.z);
          dummy.rotation.set(0, rotY, 0);
          dummy.scale.set(it.largura * 1.18, 0.16, it.profundidade * 1.18);
          dummy.updateMatrix();
          const mJardim = dummy.matrix.clone();
          instJardim.setMatrixAt(i, mJardim);
          cor.setHex(tonsJardim[it.semente % tonsJardim.length]);
          instJardim.setColorAt(i, cor);

          dummy.position.set(loc.x, 0.16, loc.z);
          dummy.rotation.set(0, rotY, 0);
          dummy.scale.set(it.largura, altCorpo, it.profundidade);
          dummy.updateMatrix();
          const mCorpo = dummy.matrix.clone();
          instCorpo.setMatrixAt(i, mCorpo);

          dummy.position.set(loc.x, altCorpo + 0.16, loc.z);
          dummy.rotation.set(0, rotY, 0);
          dummy.scale.set(it.largura, altTelh, it.profundidade);
          dummy.updateMatrix();
          const mTelh = dummy.matrix.clone();
          instTelhado.setMatrixAt(i, mTelh);

          cor.setHex(tonsParede[it.semente % tonsParede.length]);
          instCorpo.setColorAt(i, cor);
          cor.setHex(tonsTelhado[(it.semente >> 2) % tonsTelhado.length]);
          instTelhado.setColorAt(i, cor);

          registros.push({
            x: loc.x,
            z: loc.z,
            raio: Math.max(it.largura, it.profundidade) * 0.55,
            oculto: false,
            camadas: [
              { s: instJardim, idx: i, mat: mJardim },
              { s: instCorpo, idx: i, mat: mCorpo },
              { s: instTelhado, idx: i, mat: mTelh }
            ]
          });
        }
        for (const m of [instJardim, instCorpo, instTelhado]) {
          m.instanceMatrix.needsUpdate = true;
          if (m.instanceColor) m.instanceColor.needsUpdate = true;
        }
      }

      // 2) PRÉDIOS: calçada limpa + torres coloridas vivas com janelas + platibanda + cobertura (zero cinza/bege lavado!)
      if (predios.length) {
        const instCalcP = criarInst(geoCaixaUnit, matCalcadaSolido, predios.length);
        const instTorre = criarInst(geoCaixaUnit, matPredioSolido, predios.length);
        const instLaje = criarInst(geoCaixaUnit, matLajeSolido, predios.length);
        const instCob = criarInst(geoCaixaUnit, matCoberturaSolido, predios.length);
        const tonsTorre = [0x82b8ee, 0xf7c986, 0x86d6a9, 0xf5a98f, 0xa8baf0, 0xf0cf76, 0x86cedf, 0xefa8c0];

        for (let i = 0; i < predios.length; i++) {
          const it = predios[i];
          const loc = lngLatParaLocalMetros(it.lon, it.lat);
          const rotY = it.rotRad;

          dummy.position.set(loc.x, 0.02, loc.z);
          dummy.rotation.set(0, rotY, 0);
          dummy.scale.set(it.largura * 1.12, 0.16, it.profundidade * 1.12);
          dummy.updateMatrix();
          const mCalcP = dummy.matrix.clone();
          instCalcP.setMatrixAt(i, mCalcP);

          dummy.position.set(loc.x, 0, loc.z);
          dummy.rotation.set(0, rotY, 0);
          dummy.scale.set(it.largura, it.altura, it.profundidade);
          dummy.updateMatrix();
          const mTorre = dummy.matrix.clone();
          instTorre.setMatrixAt(i, mTorre);

          dummy.position.set(loc.x, it.altura, loc.z);
          dummy.rotation.set(0, rotY, 0);
          dummy.scale.set(it.largura * 1.03, 0.55, it.profundidade * 1.03);
          dummy.updateMatrix();
          const mLaje = dummy.matrix.clone();
          instLaje.setMatrixAt(i, mLaje);

          const altCob = it.altura >= 12 ? 2.4 : 1.3;
          dummy.position.set(loc.x, it.altura + 0.55, loc.z);
          dummy.rotation.set(0, rotY, 0);
          dummy.scale.set(it.largura * 0.42, altCob, it.profundidade * 0.38);
          dummy.updateMatrix();
          const mCob = dummy.matrix.clone();
          instCob.setMatrixAt(i, mCob);

          cor.setHex(tonsTorre[it.semente % tonsTorre.length]);
          instTorre.setColorAt(i, cor);

          registros.push({
            x: loc.x,
            z: loc.z,
            raio: Math.max(it.largura, it.profundidade) * 0.55,
            oculto: false,
            camadas: [
              { s: instCalcP, idx: i, mat: mCalcP },
              { s: instTorre, idx: i, mat: mTorre },
              { s: instLaje, idx: i, mat: mLaje },
              { s: instCob, idx: i, mat: mCob }
            ]
          });
        }
        for (const m of [instCalcP, instTorre, instLaje, instCob]) {
          m.instanceMatrix.needsUpdate = true;
          if (m.instanceColor) m.instanceColor.needsUpdate = true;
        }
      }

      // 3) ESTABELECIMENTOS / COMÉRCIO: calçada limpa + fachada com vitrine iluminada + toldo listrado colorido + letreiro no topo
      if (comercios.length) {
        const instCalcC = criarInst(geoCaixaUnit, matCalcadaSolido, comercios.length);
        const instCom = criarInst(geoCaixaUnit, matComercioSolido, comercios.length);
        const instToldo = criarInst(geoToldoUnit, matToldoSolido, comercios.length);
        const instTesteira = criarInst(geoCaixaUnit, matTesteiraSolido, comercios.length);
        const tonsCom = [0xfff4de, 0xe8f3ff, 0xffe8dc, 0xe4faec];
        const tonsToldo = [0xe11d48, 0x2563eb, 0x16a34a, 0xea580c, 0x0d9488, 0x9333ea];

        for (let i = 0; i < comercios.length; i++) {
          const it = comercios[i];
          const loc = lngLatParaLocalMetros(it.lon, it.lat);
          const rotY = it.rotRad;
          const sinR = Math.sin(rotY);
          const cosR = Math.cos(rotY);

          dummy.position.set(loc.x, 0.02, loc.z);
          dummy.rotation.set(0, rotY, 0);
          dummy.scale.set(it.largura * 1.14, 0.16, it.profundidade * 1.14);
          dummy.updateMatrix();
          const mCalcC = dummy.matrix.clone();
          instCalcC.setMatrixAt(i, mCalcC);

          dummy.position.set(loc.x, 0, loc.z);
          dummy.rotation.set(0, rotY, 0);
          dummy.scale.set(it.largura, it.altura, it.profundidade);
          dummy.updateMatrix();
          const mCom = dummy.matrix.clone();
          instCom.setMatrixAt(i, mCom);

          // Toldo listrado saliente na frente da loja voltado para a rua (bem visível e legível!)
          const offZ = it.profundidade * 0.5 + 0.84;
          dummy.position.set(loc.x + sinR * offZ, Math.min(3.5, it.altura * 0.58), loc.z + cosR * offZ);
          dummy.rotation.set(0, rotY, 0);
          dummy.scale.set(it.largura * 0.96, 1.0, 1.0);
          dummy.updateMatrix();
          const mToldo = dummy.matrix.clone();
          instToldo.setMatrixAt(i, mToldo);

          // Faixa/testeira colorida reconhecível no topo da fachada
          dummy.position.set(loc.x, it.altura, loc.z);
          dummy.rotation.set(0, rotY, 0);
          dummy.scale.set(it.largura * 1.03, 0.72, it.profundidade * 1.03);
          dummy.updateMatrix();
          const mTest = dummy.matrix.clone();
          instTesteira.setMatrixAt(i, mTest);

          cor.setHex(tonsCom[it.semente % tonsCom.length]);
          instCom.setColorAt(i, cor);
          cor.setHex(tonsToldo[(it.semente >> 1) % tonsToldo.length]);
          instToldo.setColorAt(i, cor);
          instTesteira.setColorAt(i, cor);

          registros.push({
            x: loc.x,
            z: loc.z,
            raio: Math.max(it.largura, it.profundidade) * 0.55,
            oculto: false,
            camadas: [
              { s: instCalcC, idx: i, mat: mCalcC },
              { s: instCom, idx: i, mat: mCom },
              { s: instToldo, idx: i, mat: mToldo },
              { s: instTesteira, idx: i, mat: mTest }
            ]
          });
        }
        for (const m of [instCalcC, instCom, instToldo, instTesteira]) {
          m.instanceMatrix.needsUpdate = true;
          if (m.instanceColor) m.instanceColor.needsUpdate = true;
        }
      }

      registroArq = registros;
      ultimaOclusaoArqMs = 0;
      try {
        atualizarOclusaoArquitetura3D(lngLatParaLocalMetros(posVisual.lon, posVisual.lat));
      } catch (e) {}
      map.triggerRepaint();
    }

    // Oclusão cirúrgica em tempo real (<0.05ms): remove APENAS prédio/semáforo entre a lente da câmera e o carro (nunca esconde cidade à frente nos dois lados!)
    function atualizarOclusaoArquitetura3D(carLoc) {
      if (!G.estaNoConeCameraCarro || !carLoc) return;
      const agora = performance.now();
      if (agora - ultimaOclusaoArqMs < 45) return;
      ultimaOclusaoArqMs = agora;

      let camLocFree = null;
      try {
        if (typeof map.getFreeCameraOptions === 'function') {
          const opt = map.getFreeCameraOptions();
          const ll = opt && opt.position && opt.position.toLngLat && opt.position.toLngLat();
          if (ll && Number.isFinite(ll.lat) && Number.isFinite(ll.lng)) {
            camLocFree = lngLatParaLocalMetros(ll.lng, ll.lat);
          }
        }
      } catch (e) {}

      // Raio determinístico de perseguição atrás do carro (bearing + 180°) garante captura mesmo sob padding alto ou esquina em T
      const brgRad = ((typeof map.getBearing === 'function' ? map.getBearing() : posVisual.heading) || 0) * Math.PI / 180;
      const camLocTras = {
        x: carLoc.x - Math.sin(brgRad) * 68,
        z: carLoc.z + Math.cos(brgRad) * 68
      };

      if (registroArq && registroArq.length) {
        const sujos = new Set();
        for (const reg of registroArq) {
          const bloquear = (camLocFree ? G.estaNoConeCameraCarro(reg, carLoc, camLocFree, reg.raio) : false)
            || G.estaNoConeCameraCarro(reg, carLoc, camLocTras, reg.raio);
          if (bloquear !== reg.oculto) {
            reg.oculto = bloquear;
            for (const cam of reg.camadas) {
              cam.s.setMatrixAt(cam.idx, bloquear ? matZero : cam.mat);
              sujos.add(cam.s);
            }
          }
        }
        for (const mesh of sujos) {
          mesh.instanceMatrix.needsUpdate = true;
        }
      }

      // Semáforo atrás do carro ou colado na lente da câmera também fica invisível para nunca tampar a tela no zoom
      if (grupoSemaforos && grupoSemaforos.children.length) {
        for (const sem of grupoSemaforos.children) {
          const ud = sem.userData;
          if (!ud) continue;
          const distCar = Math.hypot(ud.x - carLoc.x, ud.z - carLoc.z);
          const distCam = camLocFree ? Math.hypot(ud.x - camLocFree.x, ud.z - camLocFree.z) : 999;
          const noCone = (camLocFree ? G.estaNoConeCameraCarro(ud, carLoc, camLocFree, 4) : false)
            || G.estaNoConeCameraCarro(ud, carLoc, camLocTras, 4);
          sem.visible = !(noCone || distCar < 9 || distCam < 18);
        }
      }
    }

    function atualizarSemaforos3D(pontos) {
      ultimosDados.semaforos = Array.isArray(pontos) ? pontos : null;
      limparGrupo(grupoSemaforos, false);
      if (!Array.isArray(pontos) || !pontos.length) return;
      const coordsRota = ultimosDados.rota;
      for (const p of pontos.slice(0, 36)) {
        // Desloca o semáforo real do cruzamento 5.6m para a calçada lateral (nunca no meio do asfalto na frente da lente)
        let posFinal = { lat: p.lat, lon: p.lon };
        if (coordsRota && coordsRota.length >= 2 && G.projetarPontoNaRota && G.deslocarPontoMetros) {
          const proj = G.projetarPontoNaRota(p, coordsRota, 24);
          if (proj && Number.isFinite(proj.bearing)) {
            posFinal = G.deslocarPontoMetros(p, (proj.bearing + 90) % 360, 5.6);
          }
        }
        const sem = construirSemaforo3D(THREE);
        const loc = lngLatParaLocalMetros(posFinal.lon, posFinal.lat);
        sem.position.set(loc.x, 0, loc.z);
        sem.scale.setScalar(0.85);
        sem.userData = { x: loc.x, z: loc.z };
        grupoSemaforos.add(sem);
      }
      ultimaOclusaoArqMs = 0;
      map.triggerRepaint();
    }

    // Árvores 3D em InstancedMesh (3 draw calls no total, geometrias e materiais reutilizados sem realocar na GPU)
    function atualizarArvores3D(pontos) {
      ultimosDados.arvores = Array.isArray(pontos) ? pontos : null;
      limparGrupo(grupoArvores, true);
      if (!Array.isArray(pontos) || !pontos.length) return;
      const count = Math.min(pontos.length, 96);

      const instTroncos = new THREE.InstancedMesh(geoTroncoUnit, matTroncoSolido, count);
      const instCopas = new THREE.InstancedMesh(geoCopaUnit, matCopaSolido, count);
      const instCopasTopo = new THREE.InstancedMesh(geoCopaTopoUnit, matCopaSolido, count);

      const tons = [0x3eb452, 0x4ec45d, 0x35a147, 0x5fd168, 0x45b04f];
      const dummy = new THREE.Object3D();
      const cor = new THREE.Color();

      for (let i = 0; i < count; i++) {
        const pt = pontos[i];
        const loc = lngLatParaLocalMetros(pt.lon, pt.lat);
        const s = (pt.escala || 1) * 1.18;
        dummy.position.set(loc.x, 0, loc.z);
        dummy.rotation.set(0, (i * 1.7) % (Math.PI * 2), 0);
        dummy.scale.setScalar(s);
        dummy.updateMatrix();
        instTroncos.setMatrixAt(i, dummy.matrix);
        instCopas.setMatrixAt(i, dummy.matrix);
        instCopasTopo.setMatrixAt(i, dummy.matrix);

        cor.setHex(tons[i % tons.length]);
        instCopas.setColorAt(i, cor);
        cor.offsetHSL(0.01, 0.05, 0.07);
        instCopasTopo.setColorAt(i, cor);
      }
      instTroncos.instanceMatrix.needsUpdate = true;
      instCopas.instanceMatrix.needsUpdate = true;
      instCopasTopo.instanceMatrix.needsUpdate = true;
      if (instCopas.instanceColor) instCopas.instanceColor.needsUpdate = true;
      if (instCopasTopo.instanceColor) instCopasTopo.instanceColor.needsUpdate = true;

      instTroncos.frustumCulled = false;
      instCopas.frustumCulled = false;
      instCopasTopo.frustumCulled = false;
      grupoArvores.add(instTroncos, instCopas, instCopasTopo);
      map.triggerRepaint();
    }

    // Postes de iluminação 3D leves em InstancedMesh (2 draw calls no total, geometrias e materiais reutilizados)
    function atualizarPostes3D(pontos) {
      ultimosDados.postes = Array.isArray(pontos) ? pontos : null;
      limparGrupo(grupoPostes, true);
      if (!Array.isArray(pontos) || !pontos.length) return;
      const count = Math.min(pontos.length, 36);

      const instHastes = new THREE.InstancedMesh(geoPosteHasteUnit, matPosteHasteSolido, count);
      const instLamps = new THREE.InstancedMesh(geoPosteLampUnit, matPosteLampSolido, count);

      const dummy = new THREE.Object3D();
      for (let i = 0; i < count; i++) {
        const p = pontos[i];
        const loc = lngLatParaLocalMetros(p.lon, p.lat);
        dummy.position.set(loc.x, 0, loc.z);
        dummy.rotation.set(0, Math.PI - ((p.bearing || 0) * Math.PI) / 180, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        instHastes.setMatrixAt(i, dummy.matrix);
        instLamps.setMatrixAt(i, dummy.matrix);
      }
      instHastes.instanceMatrix.needsUpdate = true;
      instLamps.instanceMatrix.needsUpdate = true;
      instHastes.frustumCulled = false;
      instLamps.frustumCulled = false;
      grupoPostes.add(instHastes, instLamps);
      map.triggerRepaint();
    }

    // Escala Y negativa padrão MapLibre+Three.js + re-ancoragem dinâmica: mantém precisão float32 perfeita
    // mesmo quando o GPS salta de outra cidade e evita espigões/deformação no zoom!
    let baseTransform = new THREE.Matrix4()
      .makeTranslation(originMerc.x, originMerc.y, originMerc.z)
      .scale(new THREE.Vector3(meterScale, -meterScale, meterScale))
      .multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2));
    const tmpMat = new THREE.Matrix4();

    function reancorarOrigem(novoPos, reconstruirAgora) {
      if (!novoPos || !Number.isFinite(Number(novoPos.lat)) || !Number.isFinite(Number(novoPos.lon))) return;
      ancoraLatLon = { lat: Number(novoPos.lat), lon: Number(novoPos.lon) };
      originMerc = window.maplibregl.MercatorCoordinate.fromLngLat([ancoraLatLon.lon, ancoraLatLon.lat], 0);
      meterScale = originMerc.meterInMercatorCoordinateUnits();
      baseTransform = new THREE.Matrix4()
        .makeTranslation(originMerc.x, originMerc.y, originMerc.z)
        .scale(new THREE.Vector3(meterScale, -meterScale, meterScale))
        .multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2));
      if (reconstruirAgora) {
        if (ultimosDados.rota) atualizarRota3D(ultimosDados.rota);
        if (ultimosDados.edificacoes) atualizarEdificacoes3D(ultimosDados.edificacoes);
        if (ultimosDados.semaforos) atualizarSemaforos3D(ultimosDados.semaforos);
        if (ultimosDados.arvores) atualizarArvores3D(ultimosDados.arvores);
        if (ultimosDados.postes) atualizarPostes3D(ultimosDados.postes);
      }
    }

    let renderer = null;
    let disposed = false;
    let ultimoRenderMs = 0;

    const customLayer = {
      id: 'radar-3d-three-scene',
      type: 'custom',
      renderingMode: '3d',
      onAdd(mapInstance, gl) {
        renderer = new THREE.WebGLRenderer({
          canvas: mapInstance.getCanvas(),
          context: gl,
          antialias: true
        });
        renderer.autoClear = false;
        renderer.outputColorSpace = THREE.SRGBColorSpace;
      },
      render(gl, matrix) {
        if (disposed || !renderer) return;

        let carLat = posVisual.lat;
        let carLon = posVisual.lon;
        let carHead = posVisual.heading;
        let precisaProximoFrame = false;

        if (estado.dirigindo && estado.seguirCamera && estado.camSeguindoCarro && map.getCenter) {
          const c = map.getCenter();
          const distCentroAlvo = G.haversineMetros({ lat: c.lat, lon: c.lng }, posAlvo);
          if (distCentroAlvo <= 65) {
            carLat = c.lat;
            carLon = c.lng;
            carHead = ((map.getBearing() % 360) + 360) % 360;
            posVisual.lat = carLat;
            posVisual.lon = carLon;
            posVisual.heading = carHead;
          } else {
            carLat = posAlvo.lat;
            carLon = posAlvo.lon;
            carHead = posAlvo.heading;
            posVisual.lat = carLat;
            posVisual.lon = carLon;
            posVisual.heading = carHead;
          }
        } else {
          const agora = performance.now();
          const dt = ultimoRenderMs ? Math.min(0.45, Math.max(0.012, (agora - ultimoRenderMs) / 1000)) : 0.05;
          ultimoRenderMs = agora;
          const fatorPos = 1 - Math.exp(-8.5 * dt);
          const fatorAng = 1 - Math.exp(-9.0 * dt);

          const dLat = posAlvo.lat - posVisual.lat;
          const dLon = posAlvo.lon - posVisual.lon;
          const distGraus = Math.hypot(dLat, dLon);
          if (distGraus > 0.005 || distGraus < 5e-6) {
            posVisual.lat = posAlvo.lat;
            posVisual.lon = posAlvo.lon;
          } else {
            posVisual.lat += dLat * fatorPos;
            posVisual.lon += dLon * fatorPos;
          }
          const angRestanteAntes = Math.abs((((posAlvo.heading - posVisual.heading) + 540) % 360) - 180);
          if (distGraus > 0.005 || angRestanteAntes < 1.2) {
            posVisual.heading = posAlvo.heading;
          } else {
            posVisual.heading = G.interpolarAnguloGraus(posVisual.heading, posAlvo.heading, fatorAng);
          }
          carLat = posVisual.lat;
          carLon = posVisual.lon;
          carHead = posVisual.heading;

          const distApos = Math.hypot(posAlvo.lat - posVisual.lat, posAlvo.lon - posVisual.lon);
          const angRestante = Math.abs((((posAlvo.heading - posVisual.heading) + 540) % 360) - 180);
          precisaProximoFrame = distApos > 5e-6 || angRestante > 1.2;
        }

        const locCarro = lngLatParaLocalMetros(carLon, carLat);
        carroGrupo.position.set(locCarro.x, 0.16, locCarro.z);
        carroGrupo.rotation.y = Math.PI - (carHead * Math.PI) / 180;

        // Oclusão cirúrgica em tempo real (transparência SÓ no prédio entre câmera e carro)
        atualizarOclusaoArquitetura3D(locCarro);

        const zoom = map.getZoom ? map.getZoom() : 19.8;
        const escalaCarro = G.calcularEscalaCarro3D
          ? G.calcularEscalaCarro3D(zoom, estado.paddingCacheW, estado.paddingCacheH)
          : Math.max(0.95, Math.min(6.2, Math.pow(2, 19.65 - zoom) * 2.68));
        // Mantém o carro dourado largo e imponente, reduzindo levemente a altura relativa para o teto nunca tampar a faixa azul à frente
        carroGrupo.scale.set(escalaCarro, escalaCarro * 0.76, escalaCarro);

        tmpMat.fromArray(matrix).multiply(baseTransform);
        camera.projectionMatrix.copy(tmpMat);
        renderer.resetState();
        // 1) Leito asfaltado + faixa azul luminosa 3D + chevrons brancos (sempre acima do asfalto)
        renderer.render(sceneRota, camera);
        // 2) Arquitetura 3D (casas com telhado, prédios com janelas, comércios com toldo, árvores, postes e semáforos)
        renderer.render(sceneAmbiente, camera);
        // 3) Guia translúcida da faixa azul (mantém a curva da rota visível mesmo atrás de prédio de esquina)
        renderer.render(sceneFaixaGuia, camera);
        // 4) Carro 3D dourado sempre nítido em primeiro plano sobre a rota azul
        renderer.clearDepth();
        renderer.render(sceneCarro, camera);

        if (precisaProximoFrame) {
          map.triggerRepaint();
        }
      },
      onRemove() {
        disposed = true;
        limparGrupo(grupoRota3D, false);
        limparGrupo(grupoFaixaGuia, false);
        limparGrupo(grupoArquitetura, true);
        limparGrupo(grupoSemaforos, false);
        limparGrupo(grupoArvores, true);
        limparGrupo(grupoPostes, true);
        geometriasCompartilhadas.forEach(g => g.dispose());
        materiaisCompartilhados.forEach(m => m.dispose());
        Object.values(texturasArq).forEach(t => t.dispose());
        carroGrupo.traverse(obj => {
          if (obj.geometry) obj.geometry.dispose();
          if (obj.material) {
            if (Array.isArray(obj.material)) obj.material.forEach(m => { if (m.map) m.map.dispose(); m.dispose(); });
            else { if (obj.material.map) obj.material.map.dispose(); obj.material.dispose(); }
          }
        });
        if (renderer) {
          try { renderer.dispose(); } catch (e) {}
          renderer = null;
        }
      }
    };

    try {
      map.addLayer(customLayer);
    } catch (e) {
      return null;
    }

    return {
      setCarro(pos, heading, imediato) {
        if (!pos || pos.lat == null || pos.lon == null) return;
        const pNovo = { lat: Number(pos.lat), lon: Number(pos.lon) };
        if (G.haversineMetros(ancoraLatLon, pNovo) > 900) {
          reancorarOrigem(pNovo, true);
        }
        posAlvo.lat = pNovo.lat;
        posAlvo.lon = pNovo.lon;
        if (Number.isFinite(heading)) posAlvo.heading = heading;
        if (imediato) {
          posVisual.lat = posAlvo.lat;
          posVisual.lon = posAlvo.lon;
          posVisual.heading = posAlvo.heading;
        }
        map.triggerRepaint();
      },
      setRota: atualizarRota3D,
      setEdificacoes: atualizarEdificacoes3D,
      setSemaforos: atualizarSemaforos3D,
      setArvores: atualizarArvores3D,
      setPostes: atualizarPostes3D
    };
  }

  function destruirMapas() {
    estado.camSeguindoCarro = false;
    estado.ultimaCamPos = null;
    estado.cena3D = null;
    estado.usandoCarro3D = false;
    estado.camadasPrediosGL = [];
    estado.corPrediosExpr = null;
    estado.alturaPrediosBaseExpr = null;
    estado.oclusaoAtiva = false;
    estado.ultimaOclusaoPos = null;
    estado.ultimaOclusaoMs = 0;
    estado.prediosLocalPos = null;
    estado.prediosLocalTentativaMs = 0;
    estado.prediosLocalSeq++;
    estado.fonteVetorialGL = null;
    estado.edificacoes3D = [];
    estado.edificacoesReaisOSM = [];
    estado.corredorEdificacoes = [];
    estado.arvoresCorredor = [];
    estado.corredorCentroPos = null;
    estado.filtroDistanciaPrediosPos = null;
    estado.ultimaAssinaturaCena = '';
    try { if (estado.mapGL) { estado.mapGL.remove(); estado.mapGL = null; } } catch (e) { estado.mapGL = null; }
    try {
      if (estado.mapLeaf) {
        try { estado.mapLeaf.stop(); } catch (e) {}
        estado.mapLeaf.remove();
        estado.mapLeaf = null;
      }
    } catch (e) { estado.mapLeaf = null; }
    estado.markerUsuarioGL = null;
    estado.markerDestinoGL = null;
    estado.markersSemaforoGL = [];
    estado.layerRotaLeaf = null;
    estado.markerUsuarioLeaf = null;
    estado.markerDestinoLeaf = null;
    estado.markersSemaforoLeaf = [];
    const cont = $('gpsMapaCanvas');
    if (cont) {
      cont.innerHTML = '';
      try { delete cont._leaflet_id; } catch (e) {}
    }
  }

  /* ===== Estilização 3D imersiva do MapLibre: céu azul amplo, zero neblina lavada, cores vivas e ruas com faixas ===== */
  function aprimorarEstilo3D(map) {
    try {
      // 1) Iluminação diurna equilibrada para o horizonte distante (nunca gera faces pretas)
      if (typeof map.setLight === 'function') {
        map.setLight({
          anchor: 'viewport',
          color: '#ffffff',
          intensity: 0.48,
          position: [1.35, 195, 42]
        });
      }
    } catch (e) {}

    try {
      // 2) Base de céu uniforme no MapLibre (#49a4ff) — elimina 100% qualquer linha horizontal dividindo o céu no zoom out; o degradê suave único vem de .gpsHorizonte!
      if (typeof map.setSky === 'function') {
        map.setSky({
          'sky-color': '#49a4ff',
          'sky-horizon-blend': 0.0,
          'horizon-color': '#49a4ff',
          'horizon-fog-blend': 0.0,
          'fog-color': '#49a4ff',
          'fog-ground-blend': 0.0
        });
      }
    } catch (e) {}

    try {
      const style = map.getStyle();
      if (!style || !style.sources) return;
      const layers = style.layers || [];
      const fonteVetorial = Object.keys(style.sources).find(k => style.sources[k].type === 'vector');
      estado.fonteVetorialGL = fonteVetorial || null;
      const camadaRotulo = layers.find(l => l.type === 'symbol' && l.layout && l.layout['text-field']);
      const alturaPrediosExpressao = [
        'max', 4.5,
        [
          'case',
          ['>', ['to-number', ['get', 'render_height'], 0], 0],
          ['to-number', ['get', 'render_height'], 7.2],
          ['>', ['to-number', ['get', 'height'], 0], 0],
          ['to-number', ['get', 'height'], 7.2],
          ['>', ['to-number', ['get', 'building:levels'], 0], 0],
          ['*', ['to-number', ['get', 'building:levels'], 2], 3.2],
          7.2
        ]
      ];
      const corPrediosExpressao = [
        'interpolate', ['linear'],
        alturaPrediosExpressao,
        4.5, '#f5be6b',
        8, '#f29579',
        12, '#68c992',
        17, '#6baee8',
        25, '#f0c659',
        36, '#e888a8',
        52, '#8da4eb',
        80, '#64bfd6'
      ];
      const basePrediosExpressao = ['to-number', ['get', 'render_min_height'], 0];
      estado.corPrediosExpr = corPrediosExpressao;
      estado.alturaPrediosBaseExpr = alturaPrediosExpressao;

      // 3) Paleta viva de cidade diurna (solo verde-parque fresco sem tom claro lavado, parques vibrantes, água azul e rótulos nítidos)
      for (const l of layers) {
        if (l.type === 'background') {
          try { map.setPaintProperty(l.id, 'background-color', '#c4dfb5'); } catch (e) {}
        } else if (l.type === 'fill' && /park/i.test(l.id)) {
          try {
            map.setPaintProperty(l.id, 'fill-color', '#56d973');
            map.setPaintProperty(l.id, 'fill-opacity', 0.99);
            map.setPaintProperty(l.id, 'fill-outline-color', '#34b550');
          } catch (e) {}
        } else if (l.type === 'fill' && /wood|forest/i.test(l.id)) {
          try {
            map.setPaintProperty(l.id, 'fill-color', '#3cbd59');
            map.setPaintProperty(l.id, 'fill-opacity', 0.99);
          } catch (e) {}
        } else if (l.type === 'fill' && /grass|green|pitch|cemetery|meadow/i.test(l.id)) {
          try {
            map.setPaintProperty(l.id, 'fill-color', '#7ee890');
            map.setPaintProperty(l.id, 'fill-opacity', 0.98);
          } catch (e) {}
        } else if (l.type === 'fill' && /^water$/i.test(l.id)) {
          try { map.setPaintProperty(l.id, 'fill-color', '#35adff'); } catch (e) {}
        } else if (l.type === 'line' && /waterway/i.test(l.id)) {
          try { map.setPaintProperty(l.id, 'line-color', '#35adff'); } catch (e) {}
        } else if (l.type === 'fill' && /landuse_hospital|landuse_school|landuse-hospital|landuse-school/i.test(l.id)) {
          try { map.setPaintProperty(l.id, 'fill-color', '#d4e4f7'); } catch (e) {}
        } else if (l.type === 'fill' && /^building(-top)?$/i.test(l.id)) {
          try {
            map.setLayerZoomRange(l.id, 13.5, 14.8);
            map.setPaintProperty(l.id, 'fill-color', '#d2dfee');
            map.setPaintProperty(l.id, 'fill-outline-color', '#b0c3da');
          } catch (e) {}
        } else if (l.type === 'symbol' && /^poi/i.test(l.id) && !/park|transit|rail|metro|station/i.test(l.id)) {
          try { map.setLayoutProperty(l.id, 'visibility', 'none'); } catch (e) {}
        } else if (l.type === 'symbol' && /road|street|highway|motorway|label/i.test(l.id)) {
          try {
            map.setPaintProperty(l.id, 'text-color', '#1e293b');
            map.setPaintProperty(l.id, 'text-halo-color', '#ffffff');
            map.setPaintProperty(l.id, 'text-halo-width', 2.2);
          } catch (e) {}
        }
      }

      // 3b) Quarteirões urbanos distintos (residenciais verde-fresco, comerciais azul-claro)
      if (fonteVetorial && !map.getLayer('radar-quarteiroes-urbanos')) {
        const camadaPark = layers.find(l => l.id === 'park');
        try {
          map.addLayer({
            id: 'radar-quarteiroes-urbanos',
            type: 'fill',
            source: fonteVetorial,
            'source-layer': 'landuse',
            minzoom: 12,
            filter: ['in', ['get', 'class'], ['literal', ['residential', 'commercial', 'retail', 'industrial', 'suburb', 'neighbourhood']]],
            paint: {
              'fill-color': [
                'match', ['get', 'class'],
                'commercial', '#d2e3f5',
                'retail', '#d2e3f5',
                'industrial', '#d4dfe8',
                '#cfe5d0'
              ],
              'fill-opacity': 0.94
            }
          }, camadaPark ? camadaPark.id : undefined);
        } catch (e) {}
      }

      // 4) Skyline distante leve (MapLibre fill-extrusion acima de 245m do carro); perto do carro (0..245m) entra a cidade 3D detalhada do Three.js!
      const extrusoes = layers.filter(l => l.type === 'fill-extrusion');
      estado.camadasPrediosGL = [];

      if (extrusoes.length) {
        for (const ext of extrusoes) {
          try {
            const baseFilter = ['!', ['has', 'hide_3d']];
            map.setLayerZoomRange(ext.id, 15.2, 24);
            map.setFilter(ext.id, baseFilter);
            map.setPaintProperty(ext.id, 'fill-extrusion-color', corPrediosExpressao);
            map.setPaintProperty(ext.id, 'fill-extrusion-height', alturaPrediosExpressao);
            map.setPaintProperty(ext.id, 'fill-extrusion-base', basePrediosExpressao);
            map.setPaintProperty(ext.id, 'fill-extrusion-opacity', 0.90);
            map.setPaintProperty(ext.id, 'fill-extrusion-vertical-gradient', true);
            estado.camadasPrediosGL.push({ mainId: ext.id, baseFilter });
          } catch (e) {}
        }
      } else if (fonteVetorial) {
        try {
          const baseFilter = ['!', ['has', 'hide_3d']];
          map.addLayer({
            id: 'radar-3d-buildings',
            source: fonteVetorial,
            'source-layer': 'building',
            type: 'fill-extrusion',
            minzoom: 15.2,
            filter: baseFilter,
            paint: {
              'fill-extrusion-color': corPrediosExpressao,
              'fill-extrusion-height': alturaPrediosExpressao,
              'fill-extrusion-base': basePrediosExpressao,
              'fill-extrusion-opacity': 0.90,
              'fill-extrusion-vertical-gradient': true
            }
          }, camadaRotulo ? camadaRotulo.id : undefined);
          estado.camadasPrediosGL.push({ mainId: 'radar-3d-buildings', baseFilter });
        } catch (e) {}
      }

      // 5) Ruas com largura uniforme ("gorda") proporcional em metros até zoom 21, asfalto escuro coeso com o 3D e guias/faixas brancas contínuas
      try {
        if (fonteVetorial) {
          const camadaTransporte = layers.find(l => l['source-layer'] === 'transportation');
          const camadaAntesPredios = (extrusoes[0] && extrusoes[0].id) || (map.getLayer('radar-3d-buildings') ? 'radar-3d-buildings' : (camadaRotulo && camadaRotulo.id));
          if (camadaTransporte && !map.getLayer('radar-vias-asfalto')) {
            const filtroArteriais = ['in', 'class', 'motorway', 'trunk', 'primary', 'secondary', 'tertiary'];
            const filtroLocais = ['in', 'class', 'minor', 'service'];

            map.addLayer({
              id: 'radar-vias-borda',
              type: 'line',
              source: fonteVetorial,
              'source-layer': 'transportation',
              minzoom: 13.5,
              filter: ['in', 'class', 'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor'],
              layout: { 'line-join': 'round', 'line-cap': 'round' },
              paint: {
                'line-color': '#f1f5f9',
                'line-width': ['interpolate', ['exponential', 2], ['zoom'], 14.0, 6.5, 16.0, 16, 18.0, 50, 19.5, 136, 21.0, 360],
                'line-opacity': ['interpolate', ['linear'], ['zoom'], 13.5, 0, 14.4, 0.96]
              }
            }, camadaAntesPredios || undefined);

            map.addLayer({
              id: 'radar-vias-asfalto',
              type: 'line',
              source: fonteVetorial,
              'source-layer': 'transportation',
              minzoom: 13.5,
              filter: filtroArteriais,
              layout: { 'line-join': 'round', 'line-cap': 'round' },
              paint: {
                'line-color': [
                  'match', ['get', 'class'],
                  'motorway', '#435771',
                  'trunk', '#455a75',
                  'primary', '#455a75',
                  'secondary', '#4c627e',
                  '#526985'
                ],
                'line-width': ['interpolate', ['exponential', 2], ['zoom'], 14.0, 5.5, 16.0, 14, 18.0, 44, 19.5, 120, 21.0, 320],
                'line-opacity': ['interpolate', ['linear'], ['zoom'], 13.5, 0, 14.4, 0.99]
              }
            }, camadaAntesPredios || undefined);

            map.addLayer({
              id: 'radar-vias-locais',
              type: 'line',
              source: fonteVetorial,
              'source-layer': 'transportation',
              minzoom: 13.8,
              filter: filtroLocais,
              layout: { 'line-join': 'round', 'line-cap': 'round' },
              paint: {
                'line-color': '#566d8a',
                'line-width': ['interpolate', ['exponential', 2], ['zoom'], 14.2, 4.2, 16.5, 12, 18.0, 32, 19.5, 86, 21.0, 225],
                'line-opacity': ['interpolate', ['linear'], ['zoom'], 13.8, 0, 14.8, 0.96]
              }
            }, camadaAntesPredios || undefined);

            map.addLayer({
              id: 'radar-vias-faixas',
              type: 'line',
              source: fonteVetorial,
              'source-layer': 'transportation',
              minzoom: 14.2,
              filter: filtroArteriais,
              layout: { 'line-join': 'round', 'line-cap': 'butt' },
              paint: {
                'line-color': '#f1f5f9',
                'line-width': ['interpolate', ['exponential', 2], ['zoom'], 14.5, 1.1, 17.0, 2.2, 19.0, 4.8, 21.0, 12],
                'line-dasharray': [2.2, 2.6],
                'line-opacity': ['interpolate', ['linear'], ['zoom'], 14.2, 0, 15.0, 0.94]
              }
            }, camadaAntesPredios || undefined);

            map.addLayer({
              id: 'radar-vias-faixas-locais',
              type: 'line',
              source: fonteVetorial,
              'source-layer': 'transportation',
              minzoom: 16.2,
              filter: ['==', 'class', 'minor'],
              layout: { 'line-join': 'round', 'line-cap': 'butt' },
              paint: {
                'line-color': '#f1f5f9',
                'line-width': ['interpolate', ['exponential', 2], ['zoom'], 16.2, 1.0, 18.5, 2.6, 20.5, 6.2],
                'line-dasharray': [2.0, 3.0],
                'line-opacity': ['interpolate', ['linear'], ['zoom'], 16.2, 0, 17.0, 0.78]
              }
            }, camadaAntesPredios || undefined);
          }
        }
      } catch (e) {}
    } catch (e) {}
  }

  function adicionarCamadasRotaGL(map) {
    if (map.getSource('radar-rota')) return;
    map.addSource('radar-rota', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] }
    });
    // Desenha a rota AZUL acima do asfalto e das extrusões distantes (e logo abaixo da cena Three.js/rótulos) para NUNCA sumir em curvas ou avenidas
    const layers = (map.getStyle && map.getStyle() && map.getStyle().layers) || [];
    const camadaRotulo = layers.find(l => l.type === 'symbol' && l.layout && l.layout['text-field']);
    const camadaAntes = (map.getLayer('radar-3d-three-scene') ? 'radar-3d-three-scene' : (camadaRotulo && camadaRotulo.id));
    map.addLayer({
      id: 'radar-rota-contorno',
      type: 'line',
      source: 'radar-rota',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': '#082f8a',
        'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 13, 8, 16, 13, 18.5, 24, 20.5, 42],
        'line-opacity': 0.94
      }
    }, camadaAntes);
    map.addLayer({
      id: 'radar-rota-linha',
      type: 'line',
      source: 'radar-rota',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': '#1a6bff',
        'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 13, 5.5, 16, 9.5, 18.5, 18, 20.5, 32],
        'line-opacity': 0.98
      }
    }, camadaAntes);
    map.addLayer({
      id: 'radar-rota-brilho',
      type: 'line',
      source: 'radar-rota',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': '#80dbff',
        'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 13, 2, 16, 3.5, 18.5, 6.5, 20.5, 11],
        'line-opacity': 0.92
      }
    }, camadaAntes);
  }

  // Separação limpa entre a cidade 3D arquitetônica detalhada (raio ~505m no Three.js)
  // e o skyline colorido distante no MapLibre (>410m): elimina o deserto verde vazio no meio e blocos cinza sem cor!
  function atualizarFiltroSkylineDistante(pos, forcar) {
    if (estado.modoMapa !== '3d' || !estado.mapGL || !estado.camadasPrediosGL.length || !pos) return;
    if (estado.edificacoes3D.length < 6) return;
    if (!forcar && estado.filtroDistanciaPrediosPos && G.haversineMetros(estado.filtroDistanciaPrediosPos, pos) < 85) return;

    const map = estado.mapGL;
    const ponto = { type: 'Point', coordinates: [Number(pos.lon), Number(pos.lat)] };
    for (const par of estado.camadasPrediosGL) {
      try {
        if (map.getLayer(par.mainId)) {
          map.setFilter(par.mainId, ['all', par.baseFilter, ['>=', ['distance', ponto], 410]]);
        }
      } catch (e) {}
    }
    estado.filtroDistanciaPrediosPos = { lat: Number(pos.lat), lon: Number(pos.lon) };
  }

  // Coleta TODOS os trechos de vias reais (incluindo avenidas longas cujo primeiro vértice está longe!) nos tiles vetoriais em até 680m do carro
  function coletarViasTransversaisProximas(pos) {
    if (!estado.mapGL || !estado.fonteVetorialGL || !pos) return [];
    const vias = [];
    const cosLat = Math.cos((Number(pos.lat) * Math.PI) / 180);
    const kLon = 111320 * cosLat;
    const kLat = 111320;
    const raioMax = 680;
    const meiaLargPorClasse = cls => {
      if (cls === 'motorway' || cls === 'trunk' || cls === 'primary') return 9.6;
      if (cls === 'secondary' || cls === 'tertiary') return 8.2;
      if (cls === 'service') return 4.8;
      return 6.6;
    };

    try {
      const feats = estado.mapGL.querySourceFeatures(estado.fonteVetorialGL, { sourceLayer: 'transportation' });
      if (!Array.isArray(feats) || !feats.length) return vias;
      for (const f of feats) {
        const cls = f && f.properties && f.properties.class;
        if (cls === 'path' || cls === 'footway' || cls === 'track' || cls === 'rail' || cls === 'transit') continue;
        const g = f && f.geometry;
        if (!g) continue;
        const halfW = meiaLargPorClasse(cls);
        const linhas = g.type === 'LineString' ? [g.coordinates] : (g.type === 'MultiLineString' ? g.coordinates : []);
        for (const l of linhas) {
          if (!Array.isArray(l) || l.length < 2) continue;
          let trechoAtual = [];
          for (let i = 0; i < l.length - 1; i++) {
            const a = l[i], b = l[i + 1];
            if (!Array.isArray(a) || !Array.isArray(b)) continue;
            const ax = (a[0] - pos.lon) * kLon;
            const az = (a[1] - pos.lat) * kLat;
            const bx = (b[0] - pos.lon) * kLon;
            const bz = (b[1] - pos.lat) * kLat;
            const perto = Math.max(Math.abs(ax), Math.abs(az)) <= raioMax
              || Math.max(Math.abs(bx), Math.abs(bz)) <= raioMax
              || (Math.min(ax, bx) <= raioMax && Math.max(ax, bx) >= -raioMax && Math.min(az, bz) <= raioMax && Math.max(az, bz) >= -raioMax);
            if (perto) {
              if (!trechoAtual.length) trechoAtual.push(a);
              trechoAtual.push(b);
            } else if (trechoAtual.length >= 2) {
              vias.push({ coords: trechoAtual, halfW });
              trechoAtual = [];
              if (vias.length >= 220) return vias;
            } else {
              trechoAtual = [];
            }
          }
          if (trechoAtual.length >= 2) {
            vias.push({ coords: trechoAtual, halfW });
            if (vias.length >= 220) return vias;
          }
        }
      }
    } catch (e) {}
    return vias;
  }

  // Extração instantânea (0ms de rede) de edificações reais dos tiles vetoriais já carregados perto do carro
  function extrairEdificacoesDeTilesVetoriais(pos) {
    if (estado.modoMapa !== '3d' || !estado.mapGL || !estado.cena3D || !estado.fonteVetorialGL || !pos || !G.extrairEdificacoes3DOSM) return;
    if (estado.edificacoesReaisOSM.length >= 18) return;
    const map = estado.mapGL;
    try {
      const feats = map.querySourceFeatures(estado.fonteVetorialGL, { sourceLayer: 'building' });
      if (!Array.isArray(feats) || !feats.length) return;
      const elems = [];
      const vistos = new Set();
      for (const f of feats) {
        const geom = f && f.geometry;
        if (!geom || (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon')) continue;
        const anel = geom.type === 'Polygon' ? (geom.coordinates && geom.coordinates[0]) : (geom.coordinates && geom.coordinates[0] && geom.coordinates[0][0]);
        if (!Array.isArray(anel) || anel.length < 4) continue;
        const p0 = anel[0];
        if (!Array.isArray(p0) || p0.length < 2) continue;
        const chave = `${Math.round(p0[0] * 10000)},${Math.round(p0[1] * 10000)}`;
        if (vistos.has(chave)) continue;
        vistos.add(chave);
        const dist = G.haversineMetros(pos, { lat: p0[1], lon: p0[0] });
        if (dist > 260) continue;
        const props = f.properties || {};
        elems.push({
          type: 'way',
          id: `vt_${chave}`,
          tags: {
            building: props.building || 'yes',
            height: props.render_height || props.height || '',
            'building:levels': props['building:levels'] || ''
          },
          geometry: anel.map(pt => ({ lon: pt[0], lat: pt[1] }))
        });
        if (elems.length >= 140) break;
      }
      if (!elems.length) return;
      const itens = G.extrairEdificacoes3DOSM(elems, pos, 120);
      if (itens.length > estado.edificacoesReaisOSM.length) {
        estado.edificacoesReaisOSM = itens;
      }
    } catch (e) {}
  }

  // Composição híbrida instantânea (0ms): valida 100% dos prédios/casas/árvores/postes contra TODAS as ruas reais + rota
  // (zero prédio no meio da rua nem bloqueando cruzamento!) e preenche todo o entorno visível (0..505m) com arquitetura colorida!
  function comporCenaCidade3D(pos, forcarCorredor) {
    if (estado.modoMapa !== '3d' || !estado.mapGL || !estado.cena3D || !pos) return;
    extrairEdificacoesDeTilesVetoriais(pos);

    const coordsRota = estado.rota && Array.isArray(estado.rota.coords) && estado.rota.coords.length >= 2
      ? estado.rota.coords
      : null;

    const viasProx = coletarViasTransversaisProximas(pos);
    const indiceVias = G.construirIndiceSegmentosVias
      ? G.construirIndiceSegmentosVias(viasProx, coordsRota, pos, 680)
      : null;

    // 1) Valida TODOS os prédios reais (OSM + vector tiles) contra TODAS as ruas e a rota: descarta qualquer invasão viária!
    const reaisLivres = indiceVias && G.filtrarEdificacoesForaDasVias
      ? G.filtrarEdificacoesForaDasVias(estado.edificacoesReaisOSM, indiceVias)
      : estado.edificacoesReaisOSM;

    // Assinatura leve evita reconstruir InstancedMeshes idênticos em eventos repetidos (idle/moveend/520ms)
    const celulaKey = `${Math.round(Number(pos.lat) * 1800)},${Math.round(Number(pos.lon) * 1800)}`;
    const assinatura = `${estado.rotaSeq}|${celulaKey}|${reaisLivres.length}|${viasProx.length}|${estado.arvoresOSM.length}`;
    if (!forcarCorredor && assinatura === estado.ultimaAssinaturaCena && estado.edificacoes3D.length > 0) {
      atualizarFiltroSkylineDistante(pos, false);
      return;
    }

    if (coordsRota && G.gerarCenarioCorredorRota3D) {
      const precisava = forcarCorredor
        || !estado.corredorCentroPos
        || assinatura !== estado.ultimaAssinaturaCena
        || G.haversineMetros(estado.corredorCentroPos, pos) > 95;
      if (precisava) {
        const headingRef = Number.isFinite(pos.bearing) ? pos.bearing : (estado.headingAtual || 0);
        const cenaCor = G.gerarCenarioCorredorRota3D({
          coordsRota,
          centro: pos,
          headingAtual: headingRef,
          reaisExistentes: reaisLivres,
          viasProximas: viasProx,
          indiceVias,
          maxEdificacoes: 340,
          maxArvores: 96
        });
        estado.corredorEdificacoes = cenaCor.edificacoes || [];
        estado.arvoresCorredor = cenaCor.arvores || [];
        estado.corredorCentroPos = { lat: Number(pos.lat), lon: Number(pos.lon) };
      }
    }

    const todasEdif = [...reaisLivres, ...estado.corredorEdificacoes];
    estado.edificacoes3D = todasEdif;
    estado.ultimaAssinaturaCena = assinatura;
    estado.cena3D.setEdificacoes(todasEdif);
    if (todasEdif.length) {
      registrarMarcoPerf('cidade3DProntaMs', { edificacoesCount: todasEdif.length });
    } else {
      perf.edificacoesCount = 0;
    }

    // 2) Árvores reais + corredor também validadas contra todas as vias (nenhuma árvore no meio da pista!)
    const mapaArv = new Map();
    for (const a of [...estado.arvoresOSM, ...estado.arvoresCorredor]) {
      if (indiceVias && G.pontoColideComVias && G.pontoColideComVias(a, 1.5, indiceVias, 0.5)) continue;
      const k = `${Math.round(a.lat * 20000)},${Math.round(a.lon * 20000)}`;
      if (!mapaArv.has(k)) mapaArv.set(k, a);
    }
    estado.cena3D.setArvores(Array.from(mapaArv.values()).slice(0, 96));

    // 3) Postes apenas nas calçadas livres, nunca no meio de rua transversal
    if (coordsRota && G.gerarPostesAoLongoDaRota) {
      const postesBrutos = G.gerarPostesAoLongoDaRota(coordsRota, 36, pos);
      const postesLivres = indiceVias && G.pontoColideComVias
        ? postesBrutos.filter(p => !G.pontoColideComVias(p, 0.9, indiceVias, 0.1))
        : postesBrutos;
      estado.cena3D.setPostes(postesLivres);
    }
    atualizarFiltroSkylineDistante(pos, !!forcarCorredor);
  }

  // Carregamento progressivo leve ao redor do carro (célula de ~220m): traz prédios reais + lojas/restaurantes/estabelecimentos + árvores + semáforos do OSM
  // e atualiza a cena híbrida imediatamente quando chegam, sem congelar o celular!
  async function carregarCidadeProgressivaAoRedor(pos, forcar) {
    if (estado.modoMapa !== '3d' || !estado.mapGL || !estado.cena3D || !pos || !G.extrairEdificacoes3DOSM) return;
    if (!forcar && estado.prediosLocalPos && G.haversineMetros(estado.prediosLocalPos, pos) < 145) return;
    const agora = Date.now();
    if (!forcar && estado.prediosLocalTentativaMs && agora - estado.prediosLocalTentativaMs < 12000) return;

    estado.prediosLocalTentativaMs = agora;
    const seq = ++estado.prediosLocalSeq;
    const lat = Number(pos.lat).toFixed(5);
    const lon = Number(pos.lon).toFixed(5);
    const q = `[out:json][timeout:5];
      way["building"](around:220,${lat},${lon});out body geom 110;
      (node["shop"](around:220,${lat},${lon});node["amenity"](around:220,${lat},${lon});node["tourism"](around:220,${lat},${lon});node["office"](around:220,${lat},${lon}););out body 50;
      node["natural"="tree"](around:220,${lat},${lon});out body 32;
      node["highway"="traffic_signals"](around:220,${lat},${lon});out body 12;`;

    for (const url of OVERPASS_AMBIENTE) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5800);
      try {
        const r = await fetch(url, {
          method: 'POST',
          signal: ctrl.signal,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
          body: 'data=' + encodeURIComponent(q)
        });
        clearTimeout(timer);
        if (!r.ok) continue;
        const j = await r.json();
        if (!estado.aberto || !estado.mapGL || !estado.cena3D || seq !== estado.prediosLocalSeq) return;
        const elems = (j && Array.isArray(j.elements)) ? j.elements : [];

        const itens = G.extrairEdificacoes3DOSM(elems, pos, 145);
        if (itens.length) {
          estado.edificacoesReaisOSM = itens;
          estado.prediosLocalPos = { lat: Number(pos.lat), lon: Number(pos.lon) };
          comporCenaCidade3D(pos, true);
          registrarMarcoPerf('osmRealProntoMs', { edificacoesReaisCount: itens.length });
        }

        // Mescla árvores e semáforos locais reais
        const arvLocais = elems
          .filter(e => e.type === 'node' && e.tags && e.tags.natural === 'tree' && e.lat != null && e.lon != null)
          .map(e => ({ lat: e.lat, lon: e.lon, escala: 1.0 }));
        if (arvLocais.length) {
          const mapaArv = new Map();
          for (const a of [...estado.arvoresOSM, ...arvLocais]) {
            const k = `${Math.round(a.lat * 20000)},${Math.round(a.lon * 20000)}`;
            if (!mapaArv.has(k)) mapaArv.set(k, a);
          }
          estado.arvoresOSM = Array.from(mapaArv.values()).slice(0, 96);
          comporCenaCidade3D(pos, false);
        }

        const semLocais = elems
          .filter(e => e.type === 'node' && e.tags && e.tags.highway === 'traffic_signals' && e.lat != null && e.lon != null)
          .map(e => ({ lat: e.lat, lon: e.lon }));
        if (semLocais.length) {
          const mapaSem = new Map();
          for (const s of [...estado.semaforosOSM, ...semLocais]) {
            const k = `${Math.round(s.lat * 20000)},${Math.round(s.lon * 20000)}`;
            if (!mapaSem.has(k)) mapaSem.set(k, s);
          }
          estado.semaforosOSM = Array.from(mapaSem.values()).slice(0, 45);
          estado.cena3D.setSemaforos(estado.semaforosOSM);
        }
        return;
      } catch (e) {
        clearTimeout(timer);
      }
    }
  }

  function atualizarCacheAlturaMapa() {
    const wrap = document.querySelector('.gpsMapaWrap');
    estado.paddingCacheH = wrap && wrap.clientHeight ? wrap.clientHeight : 520;
    estado.paddingCacheW = wrap && wrap.clientWidth ? wrap.clientWidth : (window.innerWidth || 390);
  }

  function calcularPaddingCamera(ratio) {
    if (!estado.paddingCacheH || !estado.paddingCacheW) atualizarCacheAlturaMapa();
    return { top: Math.round(estado.paddingCacheH * (ratio != null ? ratio : 0.48)), bottom: 0, left: 0, right: 0 };
  }

  function atualizarHorizontePorPitch(map) {
    const el = document.querySelector('.gpsHorizonte');
    if (!el || !map || typeof map.getPitch !== 'function') return;
    const p = map.getPitch();
    const op = Math.max(0, Math.min(1, (p - 54) / 14));
    if (Math.abs(op - estado.horizonteOpacidade) > 0.02) {
      estado.horizonteOpacidade = op;
      el.style.opacity = op.toFixed(2);
    }
  }

  function aplicarAjusteZoomOut(map) {
    if (!map || estado.modoMapa !== '3d' || estado.ajustandoZoomOut || !G.calcularCameraParaZoomOut) return;
    const z = map.getZoom();
    const adj = G.calcularCameraParaZoomOut(z, estado.camBasePitch, estado.camBasePaddingRatio, estado.camBaseZoom);
    if (!adj.reduzido && !estado.zoomOutAtivo) {
      atualizarHorizontePorPitch(map);
      return;
    }
    const padAlvo = calcularPaddingCamera(adj.paddingRatio);
    const padAtual = map.getPadding ? map.getPadding() : null;
    const mudouPitch = Math.abs(map.getPitch() - adj.pitch) > 0.45;
    const mudouPad = !padAtual || Math.abs((padAtual.top || 0) - padAlvo.top) > 4;
    estado.zoomOutAtivo = adj.reduzido;
    if (!mudouPitch && !mudouPad) {
      atualizarHorizontePorPitch(map);
      return;
    }
    estado.ajustandoZoomOut = true;
    try {
      map.easeTo({
        pitch: adj.pitch,
        padding: padAlvo,
        duration: 180,
        easing: t => 1 - Math.pow(1 - t, 3)
      });
    } catch (e) {}
    setTimeout(() => {
      estado.ajustandoZoomOut = false;
      atualizarHorizontePorPitch(map);
    }, 210);
  }

  async function montarMapa3D() {
    const seq = ++estado.mapaSeq;
    if (!suportaWebGL()) return false;
    carregarCSS(MAPLIBRE_CSS);
    const [okLib] = await Promise.all([
      carregarScript(MAPLIBRE_JS, () => !!window.maplibregl, 8000),
      carregarScript(THREE_CDN, () => !!window.THREE, 6500),
      precarregarEstiloJSON(ESTILOS_3D[0])
    ]);
    if (seq !== estado.mapaSeq || !estado.aberto) return false;
    if (!okLib || !window.maplibregl) return false;

    destruirMapas();
    atualizarCacheAlturaMapa();
    const camInicial = G.calcularCameraInteligente({
      distanciaManobraM: 180,
      velocidadeKmh: 0,
      emCurva: false,
      dirigindo: false,
      larguraPx: estado.paddingCacheW,
      alturaPx: estado.paddingCacheH
    });
    const centro = estado.ultimaPos || estado.origemAtual || estado.destino || { lat: -23.5505, lon: -46.6333 };
    const softwareGL = ehSoftwareWebGL();
    const pixelRatioAlvo = softwareGL ? 1 : Math.min(window.devicePixelRatio || 1, 1.5);

    for (const estiloUrl of ESTILOS_3D) {
      if (seq !== estado.mapaSeq || !estado.aberto) return false;
      const cacheado = estiloCache.get(estiloUrl);
      const estiloObj = (cacheado && typeof cacheado.then !== 'function' && cacheado.sources)
        ? JSON.parse(JSON.stringify(cacheado))
        : estiloUrl;
      const ok = await new Promise(resolve => {
        let finalizado = false;
        let map = null;
        const concluir = v => {
          if (finalizado) return;
          finalizado = true;
          clearTimeout(t);
          if (!v && map) {
            try { map.remove(); } catch (e) {}
            map = null;
          }
          resolve(v);
        };
        const t = setTimeout(() => concluir(false), 11000);
        try {
          map = new window.maplibregl.Map({
            container: 'gpsMapaCanvas',
            style: estiloObj,
            center: [Number(centro.lon), Number(centro.lat)],
            zoom: camInicial.zoom,
            minZoom: 13.5,
            maxZoom: 21.8,
            pitch: camInicial.pitch,
            maxPitch: 81,
            bearing: estado.headingAtual || 0,
            antialias: !softwareGL,
            pixelRatio: pixelRatioAlvo,
            maxTileCacheSize: 44,
            refreshExpiredTiles: false,
            fadeDuration: 80,
            attributionControl: false
          });
          map.addControl(new window.maplibregl.AttributionControl({ compact: true }), 'bottom-right');
          map.addControl(new window.maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
          // Evita avisos de ícones ausentes do sprite do OpenFreeMap e agiliza renderização dos símbolos
          const pixelVazio = { width: 1, height: 1, data: new Uint8Array([0, 0, 0, 0]) };
          map.on('styleimagemissing', ev => {
            if (!ev || !ev.id) return;
            try { if (!map.hasImage(ev.id)) map.addImage(ev.id, pixelVazio); } catch (e) {}
          });
          map.on('resize', atualizarCacheAlturaMapa);
          map.on('zoom', () => atualizarHorizontePorPitch(map));
          map.on('zoomend', () => aplicarAjusteZoomOut(map));
          map.on('pitch', () => atualizarHorizontePorPitch(map));
          map.on('moveend', () => {
            atualizarHorizontePorPitch(map);
            if (!estado.aberto || !estado.dirigindo || !estado.seguirCamera) return;
            const pRef = obterPosicaoNaVia(estado.ultimaPos || estado.origemAtual);
            if (pRef) {
              comporCenaCidade3D(pRef, false);
              carregarCidadeProgressivaAoRedor(pRef, false);
            }
          });
          map.on('dragstart', () => {
            estado.camSeguindoCarro = false;
            if (estado.dirigindo) {
              estado.seguirCamera = false;
              $('gpsBtnCentralizar').hidden = false;
            }
          });
          const inicializarCena3D = () => {
            if (finalizado) return;
            if (seq !== estado.mapaSeq || !estado.aberto) {
              concluir(false);
              return;
            }
            atualizarCacheAlturaMapa();
            const camAgora = G.calcularCameraInteligente({
              distanciaManobraM: 180,
              velocidadeKmh: 0,
              emCurva: false,
              dirigindo: estado.dirigindo,
              larguraPx: estado.paddingCacheW,
              alturaPx: estado.paddingCacheH
            });
            estado.camBasePitch = camAgora.pitch;
            estado.camBasePaddingRatio = camAgora.lookAheadPaddingRatio;
            estado.camBaseZoom = camAgora.zoom;
            estado.zoomOutAtivo = false;
            aprimorarEstilo3D(map);
            adicionarCamadasRotaGL(map);
            estado.cena3D = criarCamada3DThree(map, centro);
            estado.usandoCarro3D = !!estado.cena3D;
            estado.mapGL = map;
            estado.modoMapa = '3d';
            $('gpsModoBadge').textContent = estado.usandoCarro3D ? 'Mapa 3D · Carro' : 'Mapa 3D · OSM';
            // Já posiciona câmera BAIXA e colada atrás do carro dourado GRANDE na parte inferior central (responsiva para celular e desktop!)
            map.jumpTo({
              center: [Number(centro.lon), Number(centro.lat)],
              zoom: camAgora.zoom,
              pitch: camAgora.pitch,
              bearing: estado.headingAtual || 0,
              padding: calcularPaddingCamera(camAgora.lookAheadPaddingRatio)
            });
            atualizarHorizontePorPitch(map);
            // Se a rota já chegou antes do estilo, desenha imediatamente a fita azul 3D + cidade 3D nos dois lados!
            if (estado.rota && estado.rota.coords && estado.rota.coords.length) {
              desenharRotaNoMapa();
            }
            if (estado.semaforosOSM.length || estado.arvoresOSM.length) {
              exibirAmbienteOSMNoMapa();
            }
            // Dispara composição 0ms imediata e adia Overpass em 380ms para não competir com o primeiro quadro do mapa/rota
            const pIni = obterPosicaoNaVia(estado.ultimaPos || estado.origemAtual) || centro;
            comporCenaCidade3D(pIni, true);
            setTimeout(() => {
              if (!estado.aberto || estado.mapGL !== map) return;
              const pAtu = obterPosicaoNaVia(estado.ultimaPos || estado.origemAtual) || pIni;
              carregarCidadeProgressivaAoRedor(pAtu, true);
            }, 380);
            registrarMarcoPerf('mapaProntoMs');
            map.once('idle', () => {
              if (!estado.aberto || estado.mapGL !== map) return;
              const pRef = obterPosicaoNaVia(estado.ultimaPos || estado.origemAtual) || centro;
              comporCenaCidade3D(pRef, false);
            });
            concluir(true);
          };
          // style.load dispara assim que o JSON do estilo carrega (<1s), sem congelar esperando dezenas de tiles
          map.once('style.load', inicializarCena3D);
          map.once('load', inicializarCena3D);
          map.on('error', ev => {
            const msg = String((ev && ev.error && ev.error.message) || '');
            if (!finalizado && /style|Failed to fetch|NetworkError/i.test(msg)) {
              concluir(false);
            }
          });
        } catch (e) {
          concluir(false);
        }
      });
      if (ok) return true;
    }
    if (seq === estado.mapaSeq) destruirMapas();
    return false;
  }

  async function montarMapa2D() {
    const seq = ++estado.mapaSeq;
    carregarCSS(LEAFLET_CSS);
    const okLib = await carregarScript(LEAFLET_JS, () => !!window.L, 8000);
    if (seq !== estado.mapaSeq || !estado.aberto) return false;
    destruirMapas();
    const cont = $('gpsMapaCanvas');
    if (!okLib || !window.L) {
      cont.innerHTML = '<div class="gpsMapaFallbackTxt">Mapa interativo indisponível neste dispositivo agora — use as instruções passo a passo ou abra a rota no Apple Maps, Waze ou Google Maps abaixo.</div>';
      estado.modoMapa = '2d';
      $('gpsModoBadge').textContent = 'Modo texto';
      return false;
    }
    const centro = estado.ultimaPos || estado.origemAtual || estado.destino || { lat: -23.5505, lon: -46.6333 };
    const map = window.L.map(cont, { zoomControl: true, zoomAnimation: false, fadeAnimation: false }).setView([Number(centro.lat), Number(centro.lon)], 16);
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
      const inicio = obterPosicaoNaVia(estado.ultimaPos || estado.origemAtual) || { lat: coords[0][1], lon: coords[0][0], bearing: estado.headingAtual || 0 };
      if (estado.cena3D) {
        estado.cena3D.setRota(coords);
        comporCenaCidade3D(inicio, true);
      }
      if (!estado.dirigindo && coords.length >= 2) {
        atualizarCacheAlturaMapa();
        const cam = G.calcularCameraInteligente({
          distanciaManobraM: 180,
          velocidadeKmh: estado.velocidadeKmh,
          emCurva: false,
          dirigindo: false,
          larguraPx: estado.paddingCacheW,
          alturaPx: estado.paddingCacheH
        });
        estado.camBasePitch = cam.pitch;
        estado.camBasePaddingRatio = cam.lookAheadPaddingRatio;
        estado.camBaseZoom = cam.zoom;
        estado.zoomOutAtivo = false;
        const brg = Number.isFinite(inicio.bearing) ? inicio.bearing : (estado.headingAtual || 0);
        estado.mapGL.easeTo({
          center: [Number(inicio.lon), Number(inicio.lat)],
          bearing: brg,
          pitch: cam.pitch,
          zoom: cam.zoom,
          padding: calcularPaddingCamera(cam.lookAheadPaddingRatio),
          duration: 450
        });
        setTimeout(() => {
          if (!estado.aberto || !estado.mapGL) return;
          comporCenaCidade3D(inicio, false);
          carregarCidadeProgressivaAoRedor(inicio, false);
        }, 520);
      }
    } else if (estado.modoMapa === '2d' && estado.mapLeaf && window.L) {
      if (estado.layerRotaLeaf) { try { estado.mapLeaf.removeLayer(estado.layerRotaLeaf); } catch (e) {} }
      const latlngs = coords.map(c => [c[1], c[0]]);
      const contorno = window.L.polyline(latlngs, { color: '#0b2559', weight: 10, opacity: 0.85 });
      const linha = window.L.polyline(latlngs, {
        color: '#1d6cf5',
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

  function obterPosicaoNaVia(pos) {
    if (!pos) return null;
    if (estado.rota && Array.isArray(estado.rota.coords) && estado.rota.coords.length >= 2 && G.projetarPontoNaRota) {
      // Projeta na linha azul da rota (até 110m); quando parado/abrindo longe da via, ancora no início da rota olhando reto à frente
      const snap = G.projetarPontoNaRota(pos, estado.rota.coords, 110);
      if (snap) return { ...snap, naRota: true };
      if (!estado.usandoGpsReal || !estado.dirigindo || !estado.velocidadeKmh || estado.velocidadeKmh < 5) {
        const c0 = { lat: estado.rota.coords[0][1], lon: estado.rota.coords[0][0] };
        const snapInicio = G.projetarPontoNaRota(c0, estado.rota.coords, 30);
        if (snapInicio) return { ...snapInicio, naRota: true };
      }
    }
    return { lat: Number(pos.lat), lon: Number(pos.lon), bearing: estado.headingAtual || 0, naRota: false };
  }

  function obterBearingAlinhado(posSnap, bearingInformado) {
    // Quando o carro está sobre a rota azul, prioriza o rumo da própria via/rota para alinhar carro e câmera ao trajeto
    if (posSnap && posSnap.naRota && Number.isFinite(posSnap.bearing)) {
      return posSnap.bearing;
    }
    if (Number.isFinite(bearingInformado)) return bearingInformado;
    return estado.headingAtual || 0;
  }

  function atualizarMarcadores(imediato) {
    const posRaw = estado.ultimaPos || estado.origemAtual;
    const posSnap = obterPosicaoNaVia(posRaw);
    const pos = posSnap || posRaw;
    const headingVisual = obterBearingAlinhado(posSnap, estado.headingAtual);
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
        if (estado.cena3D) {
          estado.cena3D.setCarro(pos, headingVisual, !!imediato);
          if (estado.markerUsuarioGL) {
            try { estado.markerUsuarioGL.remove(); } catch (e) {}
            estado.markerUsuarioGL = null;
          }
        } else {
          // Fallback digno se Three.js falhou
          if (!estado.markerUsuarioGL) {
            estado.markerUsuarioGL = new window.maplibregl.Marker({ element: criarSvgCarroFallback(), rotationAlignment: 'map' })
              .setLngLat([Number(pos.lon), Number(pos.lat)])
              .addTo(estado.mapGL);
          } else {
            estado.markerUsuarioGL.setLngLat([Number(pos.lon), Number(pos.lat)]);
          }
          estado.markerUsuarioGL.setRotation(headingVisual);
        }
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
        const rot = Math.round(headingVisual);
        const icU = window.L.divIcon({
          className: '',
          html: `<div class="gpsCarroFallback" style="transform:rotate(${rot}deg)">${criarSvgCarroFallback().innerHTML}</div>`,
          iconSize: [38, 50],
          iconAnchor: [19, 25]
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

  function atualizarCameraNavegacao(pos, bearing, forcar, dtSegundos) {
    if (!pos || (!estado.seguirCamera && !forcar)) return;
    const posSnap = obterPosicaoNaVia(pos);
    const alvo = posSnap || pos;
    const rumoAlvo = obterBearingAlinhado(posSnap, bearing);
    const passo = estado.rota && estado.rota.passos[estado.passoAtualIdx];
    const prog = estado.rota ? G.calcularProgressoNavegacao(alvo, estado.rota) : null;
    atualizarCacheAlturaMapa();
    const cam = G.calcularCameraInteligente({
      distanciaManobraM: prog ? prog.distAteManobraM : 250,
      velocidadeKmh: estado.velocidadeKmh,
      emCurva: !!(passo && passo.ehCurva),
      dirigindo: estado.dirigindo,
      larguraPx: estado.paddingCacheW,
      alturaPx: estado.paddingCacheH
    });
    estado.camBasePitch = cam.pitch;
    estado.camBasePaddingRatio = cam.lookAheadPaddingRatio;
    estado.camBaseZoom = cam.zoom;
    estado.zoomOutAtivo = false;

    if (estado.modoMapa === '3d' && estado.mapGL) {
      const distM = estado.ultimaCamPos ? G.haversineMetros(estado.ultimaCamPos, alvo) : 0;
      estado.ultimaCamPos = { lat: Number(alvo.lat), lon: Number(alvo.lon) };

      if (estado.dirigindo && estado.seguirCamera) {
        estado.camSeguindoCarro = true;
        // Ease linear contínuo nativo do MapLibre: velocidade constante entre leituras GPS (zero trancos, zero freios)
        const duracaoMs = forcar
          ? 450
          : (G.calcularDuracaoCameraSuave ? G.calcularDuracaoCameraSuave(dtSegundos, distM) : 1050);
        estado.mapGL.easeTo({
          center: [Number(alvo.lon), Number(alvo.lat)],
          bearing: rumoAlvo,
          pitch: cam.pitch,
          zoom: cam.zoom,
          padding: calcularPaddingCamera(cam.lookAheadPaddingRatio),
          duration: duracaoMs,
          easing: forcar ? (t => 1 - Math.pow(1 - t, 3)) : (t => t)
        });
        comporCenaCidade3D(alvo, !!forcar);
        carregarCidadeProgressivaAoRedor(alvo, false);
      } else {
        estado.camSeguindoCarro = false;
        estado.mapGL.easeTo({
          center: [Number(alvo.lon), Number(alvo.lat)],
          bearing: rumoAlvo,
          pitch: cam.pitch,
          zoom: cam.zoom,
          padding: calcularPaddingCamera(cam.lookAheadPaddingRatio),
          duration: 550,
          easing: t => 1 - Math.pow(1 - t, 3)
        });
        comporCenaCidade3D(alvo, !!forcar);
      }
    } else if (estado.modoMapa === '2d' && estado.mapLeaf) {
      estado.mapLeaf.setView([Number(alvo.lat), Number(alvo.lon)], Math.round(cam.zoom), { animate: false });
    }
  }

  function exibirAmbienteOSMNoMapa() {
    estado.markersSemaforoGL.forEach(m => { try { m.remove(); } catch (e) {} });
    estado.markersSemaforoGL = [];
    estado.markersSemaforoLeaf.forEach(m => { try { m.remove(); } catch (e) {} });
    estado.markersSemaforoLeaf = [];

    if (estado.modoMapa === '3d' && estado.mapGL) {
      if (estado.cena3D) {
        estado.cena3D.setSemaforos(estado.semaforosOSM);
        const mapaArv = new Map();
        for (const a of [...estado.arvoresOSM, ...estado.arvoresCorredor]) {
          const k = `${Math.round(a.lat * 20000)},${Math.round(a.lon * 20000)}`;
          if (!mapaArv.has(k)) mapaArv.set(k, a);
        }
        estado.cena3D.setArvores(Array.from(mapaArv.values()).slice(0, 96));
      } else if (window.maplibregl) {
        for (const p of estado.semaforosOSM) {
          const el = document.createElement('div');
          el.className = 'gpsSemaforoPin';
          el.title = 'Semáforo (OpenStreetMap)';
          el.textContent = '🚦';
          const mk = new window.maplibregl.Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(estado.mapGL);
          estado.markersSemaforoGL.push(mk);
        }
      }
    } else if (estado.modoMapa === '2d' && estado.mapLeaf && window.L) {
      for (const p of estado.semaforosOSM) {
        const ic = window.L.divIcon({ className: 'gpsSemaforoPin', html: '🚦', iconSize: [18, 18], iconAnchor: [9, 9] });
        estado.markersSemaforoLeaf.push(window.L.marker([p.lat, p.lon], { icon: ic }).addTo(estado.mapLeaf));
      }
    }
  }

  function redesenharTudoNoMapa() {
    desenharRotaNoMapa();
    atualizarMarcadores(true);
    exibirAmbienteOSMNoMapa();
    if ((estado.ultimaPos || estado.origemAtual) && estado.dirigindo) {
      atualizarCameraNavegacao(estado.ultimaPos || estado.origemAtual, estado.headingAtual, true);
    }
  }

  /* ===== Dados reais do OSM ao longo da rota: limites maxspeed, semáforos e parques/árvores ===== */
  async function carregarAmbienteRealOSM(coordsRota) {
    const bbox = G.calcularBBoxRota(coordsRota, 0.004);
    if (!bbox) return;
    const seq = ++estado.envSeq;
    const boxStr = bbox.join(',');
    // Orçamentos separados no Overpass QL para que árvores/nós NUNCA trunquem as vias reais com maxspeed
    const q = `[out:json][timeout:8];
      (way["highway"]["maxspeed"](${boxStr}); way["highway"]["maxspeed:forward"](${boxStr}); way["highway"]["maxspeed:backward"](${boxStr});); out body geom 120;
      node["highway"="traffic_signals"](${boxStr}); out body 45;
      (way["leisure"~"^(park|garden)$"](${boxStr}); way["landuse"~"^(forest|wood)$"](${boxStr});); out body geom 25;
      node["natural"="tree"](${boxStr}); out body 40;`;

    for (const url of OVERPASS_AMBIENTE) {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 6500);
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
        if (!estado.aberto || seq !== estado.envSeq) return;
        const elems = (j && Array.isArray(j.elements)) ? j.elements : [];

        // 1) Semáforos reais (highway=traffic_signals)
        estado.semaforosOSM = elems
          .filter(e => e.type === 'node' && e.tags && e.tags.highway === 'traffic_signals' && e.lat != null && e.lon != null)
          .slice(0, 45)
          .map(e => ({ lat: e.lat, lon: e.lon }));

        // 2) Árvores reais (natural=tree) + amostra apenas dentro de parques/bosques reais do OSM
        estado.arvoresOSM = G.extrairArvoresDeParquesOSM(elems, 72);

        // 3) Vias reais com maxspeed (ou maxspeed:forward/backward) registrado no OSM — nunca inventa
        estado.viasOSM = elems
          .filter(e => e.type === 'way' && e.tags && e.tags.highway && Array.isArray(e.geometry) && e.geometry.length >= 2)
          .map(e => ({
            nome: e.tags.name || e.tags.ref || '',
            limiteKmh: G.extrairLimiteVelocidadeOSM(e.tags.maxspeed || e.tags['maxspeed:forward'] || e.tags['maxspeed:backward']),
            coords: e.geometry.map(pt => [pt.lon, pt.lat])
          }))
          .filter(v => v.limiteKmh != null || v.nome);

        exibirAmbienteOSMNoMapa();
        atualizarHUDNavegacao(estado.ultimaPos || estado.origemAtual);
        return;
      } catch (e) {
        clearTimeout(t);
      }
    }
  }

  /* ===== Roteamento OSRM público com retry rápido e espelho independente ===== */
  async function buscarRotaOSRM(origemPos, destinoPos) {
    if (estado.abortRota) { try { estado.abortRota.abort(); } catch (e) {} }
    const mestreCtrl = new AbortController();
    estado.abortRota = mestreCtrl;
    const tentativas = [
      { base: OSRM_SERVIDORES[0], espera: 0, timeoutMs: 4800 },
      { base: OSRM_SERVIDORES[1], espera: 150, timeoutMs: 5500 },
      { base: OSRM_SERVIDORES[0], espera: 450, timeoutMs: 7000 }
    ];
    let ultimoErro = 'serviço de rotas indisponível';
    for (const tent of tentativas) {
      if (mestreCtrl.signal.aborted) throw new Error('cancelado');
      if (tent.espera) await new Promise(ok => setTimeout(ok, tent.espera));
      if (mestreCtrl.signal.aborted) throw new Error('cancelado');
      const url = `${tent.base}/${Number(origemPos.lon).toFixed(6)},${Number(origemPos.lat).toFixed(6)};${Number(destinoPos.lon).toFixed(6)},${Number(destinoPos.lat).toFixed(6)}?overview=full&geometries=geojson&steps=true`;
      const tentCtrl = new AbortController();
      const repassarAbort = () => tentCtrl.abort();
      mestreCtrl.signal.addEventListener('abort', repassarAbort, { once: true });
      const timer = setTimeout(() => tentCtrl.abort(), tent.timeoutMs);
      try {
        const r = await fetch(url, { signal: tentCtrl.signal });
        clearTimeout(timer);
        mestreCtrl.signal.removeEventListener('abort', repassarAbort);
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
        mestreCtrl.signal.removeEventListener('abort', repassarAbort);
        if (mestreCtrl.signal.aborted && !estado.aberto) throw e;
        ultimoErro = e.name === 'AbortError' ? 'tempo esgotado' : (e.message || 'falha de rede');
      }
    }
    throw new Error(ultimoErro);
  }

  function renderListaPassos(forcar) {
    const lista = $('gpsPassosLista');
    if (!lista) return;
    // Evita reconstruir innerHTML durante a direção enquanto o painel de passos está oculto
    if (!forcar && lista.hidden) return;
    if (!forcar && estado.ultimoPassoRenderIdx === estado.passoAtualIdx && estado.ultimoPassosRotaSeq === estado.rotaSeq) return;
    estado.ultimoPassoRenderIdx = estado.passoAtualIdx;
    estado.ultimoPassosRotaSeq = estado.rotaSeq;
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
    const refRaw = pos || estado.ultimaPos || estado.origemAtual;
    const posSnap = obterPosicaoNaVia(refRaw);
    const refPos = posSnap || refRaw;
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

    // Placa da rua atual + limite de velocidade real (somente quando registrado no OSM)
    const viaOSM = G.encontrarViaAtualOSM(refPos, estado.viasOSM);
    const ruaAtual = G.obterNomeRuaAtual({ rota: estado.rota, passoIdx: prog.passoIdx, viaOSM });
    const placaRua = $('gpsRuaAtualPlaca');
    if (placaRua) {
      if (ruaAtual) {
        $('gpsRuaAtualTexto').textContent = ruaAtual;
        placaRua.hidden = false;
      } else {
        placaRua.hidden = true;
      }
    }

    const placaLim = $('gpsLimitePlaca');
    if (placaLim) {
      if (viaOSM && viaOSM.limiteKmh != null) {
        $('gpsLimiteValor').textContent = String(viaOSM.limiteKmh);
        placaLim.hidden = false;
      } else {
        placaLim.hidden = true;
      }
    }

    const velEl = $('gpsVelValor');
    if (velEl) {
      velEl.textContent = (estado.velocidadeKmh != null && Number.isFinite(estado.velocidadeKmh))
        ? String(Math.round(estado.velocidadeKmh))
        : '--';
    }

    const totalTxt = G.formatarDistanciaCurta(prog.restanteM);
    const durTxt = G.formatarDuracao(prog.restanteS);
    const chegadaTxt = G.formatarHoraChegada(prog.restanteS);
    const notaSemTransito = estado.rota.linhaDireta
      ? 'linha direta estimada (OSRM indisponível)'
      : `chegada prevista ~${chegadaTxt} (sem trânsito ao vivo)`;
    $('gpsResumoMetricas').textContent = `${totalTxt} · ${durTxt} · ${notaSemTransito}`;
    $('gpsProgressoBarra').style.width = `${prog.progressoPct}%`;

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
        const snapInit = G.projetarPontoNaRota
          ? G.projetarPontoNaRota({ lon: rota.coords[0][0], lat: rota.coords[0][1] }, rota.coords, 30)
          : null;
        estado.headingAtual = (snapInit && Number.isFinite(snapInit.bearing))
          ? snapInit.bearing
          : G.calcularBearing(
            { lon: rota.coords[0][0], lat: rota.coords[0][1] },
            { lon: rota.coords[1][0], lat: rota.coords[1][1] }
          );
      }
      if (estado.usandoGpsReal) mostrarAviso('', false);
      desenharRotaNoMapa();
      registrarMarcoPerf('rotaProntaMs');
      atualizarMarcadores(true);
      atualizarHUDNavegacao(origemPos);
      if (estado.dirigindo) atualizarCameraNavegacao(origemPos, estado.headingAtual, true);
      // Carrega semáforos, parques/árvores e maxspeed reais do OSM sem travar nada
      carregarAmbienteRealOSM(rota.coords);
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
      atualizarMarcadores(true);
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
    const agoraMs = Number.isFinite(p.timestamp) ? p.timestamp : Date.now();
    const dtSegundos = estado.ultimoGpsMs ? (agoraMs - estado.ultimoGpsMs) / 1000 : null;

    if (p.coords.heading != null && Number.isFinite(p.coords.heading) && p.coords.heading >= 0) {
      estado.headingAtual = p.coords.heading;
    } else if (anterior && G.haversineMetros(anterior, novaPos) >= 4) {
      estado.headingAtual = G.calcularBearing(anterior, novaPos);
    }

    // Velocidade real do GPS (usa coords.speed ou calcula por deslocamento/tempo quando navegador devolve speed=null)
    const velCalc = G.calcularVelocidadeRealGPS
      ? G.calcularVelocidadeRealGPS({ speedMs: p.coords.speed, anterior, atual: novaPos, dtSegundos })
      : (p.coords.speed != null && Number.isFinite(p.coords.speed) && p.coords.speed >= 0 ? p.coords.speed * 3.6 : 0);
    if (velCalc != null && Number.isFinite(velCalc)) {
      estado.velocidadeKmh = velCalc;
    }

    const primeiraVezGPS = !estado.usandoGpsReal;
    const puloGrandeGPS = primeiraVezGPS || (anterior && G.haversineMetros(anterior, novaPos) > 280);
    if (puloGrandeGPS) {
      estado.prediosLocalTentativaMs = 0;
      estado.prediosLocalPos = null;
      estado.edificacoesReaisOSM = [];
      estado.corredorEdificacoes = [];
      estado.arvoresCorredor = [];
      estado.corredorCentroPos = null;
      estado.filtroDistanciaPrediosPos = null;
    }
    estado.usandoGpsReal = true;
    estado.ultimaPos = novaPos;
    estado.ultimoGpsMs = agoraMs;
    estado.origemAtual = novaPos;
    atualizarLinksExternos();
    atualizarMarcadores(puloGrandeGPS);

    if (primeiraVezGPS || !estado.rota || estado.rota.linhaDireta) {
      mostrarAviso('', false);
      calcularEExibirRota(novaPos, false);
      carregarCidadeProgressivaAoRedor(novaPos, true);
      return;
    }

    atualizarHUDNavegacao(novaPos);
    if (estado.dirigindo) {
      atualizarCameraNavegacao(novaPos, estado.headingAtual, false, dtSegundos);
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
    atualizarCacheAlturaMapa();
    if (pos) atualizarCameraNavegacao(pos, estado.headingAtual, true);
    if (estado.mapGL) {
      setTimeout(() => {
        if (!estado.aberto || !estado.mapGL) return;
        try {
          estado.mapGL.resize();
          atualizarCacheAlturaMapa();
          const pNow = estado.ultimaPos || estado.origemAtual;
          if (pNow && estado.dirigindo && estado.seguirCamera) {
            atualizarCameraNavegacao(pNow, estado.headingAtual, true);
          }
        } catch (e) {}
      }, 220);
    }
    if (estado.mapLeaf) setTimeout(() => { try { estado.mapLeaf.invalidateSize(); } catch (e) {} }, 200);

    const passo = estado.rota && estado.rota.passos[estado.passoAtualIdx];
    if (passo) falar(`Iniciando navegação para ${estado.destino.nome}. ${passo.texto}.`, false);
  }

  function pararDirecao() {
    estado.dirigindo = false;
    estado.camSeguindoCarro = false;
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
    if (estado.mapGL) setTimeout(() => { try { estado.mapGL.resize(); atualizarCacheAlturaMapa(); } catch (e) {} }, 200);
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
    estado.ultimoGpsMs = 0;
    estado.velocidadeKmh = null;
    estado.rota = null;
    estado.passoAtualIdx = 0;
    estado.falados.clear();
    estado.viasOSM = [];
    estado.semaforosOSM = [];
    estado.arvoresOSM = [];
    estado.destino = lugar;
    estado.origemAtual = (origemFallback && origemFallback.lat != null && origemFallback.lon != null)
      ? { lat: Number(origemFallback.lat), lon: Number(origemFallback.lon), nome: origemFallback.nome || 'cidade da busca' }
      : { lat: Number(lugar.lat) - 0.008, lon: Number(lugar.lon) - 0.008, nome: 'região próxima' };

    $('gpsDestinoNome').textContent = lugar.nome;
    $('gpsResumoMetricas').textContent = 'Calculando distância e tempo…';
    $('gpsDistManobra').textContent = 'Preparando mapa GPS 3D…';
    $('gpsInstrucao').textContent = `Destino: ${lugar.nome}`;
    $('gpsRua').textContent = lugar.endereco && !/^não (informado|divulgado)$/i.test(lugar.endereco) ? lugar.endereco : '';
    $('gpsProgressoBarra').style.width = '0%';
    $('gpsVelValor').textContent = '--';
    $('gpsLimitePlaca').hidden = true;
    $('gpsRuaAtualPlaca').hidden = true;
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

    perf.abrirStartMs = performance.now();
    perf.mapaProntoMs = null;
    perf.rotaProntaMs = null;
    perf.cidade3DProntaMs = null;
    perf.osmRealProntoMs = null;
    perf.edificacoesCount = 0;

    // Dispara GPS + rota OSRM + mapa 3D EM PARALELO (zero fila em cascata — abre e mostra a cidade muito mais rápido!)
    tentarObterGPS(false);
    calcularEExibirRota(estado.origemAtual, false);

    const ok3D = await montarMapa3D();
    if (!estado.aberto) return;
    if (!ok3D) await montarMapa2D();
    if (!estado.aberto) return;

    atualizarMarcadores(true);
    if (estado.rota && estado.rota.coords && estado.rota.coords.length) {
      desenharRotaNoMapa();
    }
  }

  window.RadarGPS = {
    abrir,
    fechar,
    iniciarDirecao,
    pararDirecao,
    copiarEndereco: copiarTexto
  };
})();
