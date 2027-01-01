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
    camSeguindoCarro: false,
    ultimaCamPos: null,
    paddingCacheH: 0,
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

    // 4) Cabine de vidro escuro panorâmico (para-brisa + laterais + vidro traseiro)
    const vidroPerfil = new THREE.Shape();
    vidroPerfil.moveTo(1.02, 0.96);
    vidroPerfil.lineTo(0.40, 1.40);
    vidroPerfil.lineTo(-0.88, 1.40);
    vidroPerfil.lineTo(-1.62, 1.00);
    vidroPerfil.closePath();
    const vidroGeo = new THREE.ExtrudeGeometry(vidroPerfil, {
      depth: 1.66,
      bevelEnabled: true,
      bevelThickness: 0.05,
      bevelSize: 0.04,
      bevelSegments: 2
    });
    vidroGeo.translate(0, 0, -0.83);
    vidroGeo.rotateY(-Math.PI / 2);
    const cabineVidro = new THREE.Mesh(vidroGeo, matVidro);
    cabineVidro.scale.set(1.02, 1.0, 1.0);
    grupo.add(cabineVidro);

    // 5) Painel de teto dourado-champagne sobre o vidro panorâmico (bem visível de cima/trás)
    const teto = new THREE.Mesh(new THREE.BoxGeometry(1.52, 0.11, 1.38), matOuroClaro);
    teto.position.set(0, 1.49, -0.24);
    grupo.add(teto);

    // 6) Barra luminosa traseira vermelha (assinatura de navegação 3D vista de trás) + detalhe dourado
    const faixaTraseira = new THREE.Mesh(new THREE.BoxGeometry(1.74, 0.18, 0.10), matLanterna);
    faixaTraseira.position.set(0, 0.80, -2.24);
    grupo.add(faixaTraseira);

    const difusorTraseiro = new THREE.Mesh(new THREE.BoxGeometry(1.66, 0.24, 0.10), matDetalheEscuro);
    difusorTraseiro.position.set(0, 0.38, -2.23);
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

  // Semáforo 3D real (poste + caixa + luzes vermelha/amarela/verde) somente onde OSM registra highway=traffic_signals
  function construirSemaforo3D(THREE) {
    const g = new THREE.Group();
    const matPoste = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.45, metalness: 0.65 });
    const matCaixa = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.4, metalness: 0.35 });

    const poste = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.18, 5.2, 8), matPoste);
    poste.position.y = 2.6;
    const caixa = new THREE.Mesh(new THREE.BoxGeometry(0.86, 2.15, 0.64), matCaixa);
    caixa.position.y = 5.4;

    const lenteGeo = new THREE.SphereGeometry(0.24, 10, 8);
    const lVerm = new THREE.Mesh(lenteGeo, new THREE.MeshBasicMaterial({ color: 0xef4444 }));
    lVerm.position.set(0, 6.02, 0.24);
    const lAmar = new THREE.Mesh(lenteGeo, new THREE.MeshBasicMaterial({ color: 0xf59e0b }));
    lAmar.position.set(0, 5.40, 0.24);
    const lVerd = new THREE.Mesh(lenteGeo, new THREE.MeshBasicMaterial({ color: 0x22c55e }));
    lVerd.position.set(0, 4.78, 0.24);

    // Lentes também na face oposta para visibilidade em qualquer rumo de aproximação
    const lVermB = lVerm.clone(); lVermB.position.z = -0.24;
    const lAmarB = lAmar.clone(); lAmarB.position.z = -0.24;
    const lVerdB = lVerd.clone(); lVerdB.position.z = -0.24;

    g.add(poste, caixa, lVerm, lAmar, lVerd, lVermB, lAmarB, lVerdB);
    g.traverse(obj => { obj.frustumCulled = false; });
    return g;
  }

  // Camada customizada WebGL/Three.js integrada ao MapLibre GL JS (carro 3D + semáforos 3D + árvores 3D em parques reais)
  function criarCamada3DThree(map, ancoraPos) {
    const THREE = window.THREE;
    if (!THREE || !window.maplibregl) return null;

    const originMerc = window.maplibregl.MercatorCoordinate.fromLngLat(
      [Number(ancoraPos.lon), Number(ancoraPos.lat)],
      0
    );
    const meterScale = originMerc.meterInMercatorCoordinateUnits();

    const sceneAmbiente = new THREE.Scene();
    const sceneCarro = new THREE.Scene();
    const camera = new THREE.Camera();

    // Iluminação 360° de estúdio diurno para destacar o carro dourado e o ambiente em qualquer rumo
    function adicionarLuzes(destinoScene, ehCarro) {
      destinoScene.add(new THREE.AmbientLight(ehCarro ? 0xfff6dc : 0xf8fafc, ehCarro ? 1.25 : 0.75));
      destinoScene.add(new THREE.HemisphereLight(0xfffaf0, ehCarro ? 0x8a6116 : 0x475569, ehCarro ? 1.15 : 1.1));
      const sun = new THREE.DirectionalLight(0xfff8e1, ehCarro ? 1.35 : 1.3);
      sun.position.set(45, 110, 55);
      destinoScene.add(sun);
      const fill = new THREE.DirectionalLight(0xffe8a3, ehCarro ? 1.05 : 0.55);
      fill.position.set(-45, 70, -55);
      destinoScene.add(fill);
    }
    adicionarLuzes(sceneAmbiente, false);
    adicionarLuzes(sceneCarro, true);

    const carroGrupo = construirCarro3D(THREE);
    sceneCarro.add(carroGrupo);

    const grupoSemaforos = new THREE.Group();
    sceneAmbiente.add(grupoSemaforos);

    const grupoArvores = new THREE.Group();
    sceneAmbiente.add(grupoArvores);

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

    function lngLatParaLocalMetros(lon, lat) {
      const m = window.maplibregl.MercatorCoordinate.fromLngLat([Number(lon), Number(lat)], 0);
      return {
        x: (m.x - originMerc.x) / meterScale,
        z: -(m.y - originMerc.y) / meterScale
      };
    }

    function limparGrupo(g) {
      while (g.children.length) {
        const ch = g.children[0];
        g.remove(ch);
        ch.traverse(obj => {
          if (obj.geometry) obj.geometry.dispose();
          if (obj.material) {
            if (Array.isArray(obj.material)) obj.material.forEach(m => m.dispose());
            else obj.material.dispose();
          }
        });
      }
    }

    function atualizarSemaforos3D(pontos) {
      limparGrupo(grupoSemaforos);
      if (!Array.isArray(pontos) || !pontos.length) return;
      for (const p of pontos.slice(0, 40)) {
        const sem = construirSemaforo3D(THREE);
        const loc = lngLatParaLocalMetros(p.lon, p.lat);
        sem.position.set(loc.x, 0, loc.z);
        sem.scale.setScalar(1.35);
        grupoSemaforos.add(sem);
      }
      map.triggerRepaint();
    }

    // Árvores 3D em InstancedMesh (2 draw calls no total) SOMENTE onde há árvore/parque real do OSM
    function atualizarArvores3D(pontos) {
      limparGrupo(grupoArvores);
      if (!Array.isArray(pontos) || !pontos.length) return;
      const count = Math.min(pontos.length, 80);

      const troncoGeo = new THREE.CylinderGeometry(0.22, 0.36, 2.4, 7);
      troncoGeo.translate(0, 1.2, 0);
      const troncoMat = new THREE.MeshStandardMaterial({ color: 0x6b4f35, roughness: 0.92, metalness: 0.02 });
      const instTroncos = new THREE.InstancedMesh(troncoGeo, troncoMat, count);

      const copaGeo = new THREE.IcosahedronGeometry(1.85, 1);
      copaGeo.scale(1.0, 1.15, 1.0);
      copaGeo.translate(0, 3.85, 0);
      const copaMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.78, metalness: 0.02 });
      const instCopas = new THREE.InstancedMesh(copaGeo, copaMat, count);

      const copaTopoGeo = new THREE.IcosahedronGeometry(1.25, 1);
      copaTopoGeo.translate(0.25, 5.15, -0.15);
      const instCopasTopo = new THREE.InstancedMesh(copaTopoGeo, copaMat, count);

      const tons = [0x47a851, 0x56ba5e, 0x3b9647, 0x68c76c, 0x4ca14e];
      const dummy = new THREE.Object3D();
      const cor = new THREE.Color();

      for (let i = 0; i < count; i++) {
        const pt = pontos[i];
        const loc = lngLatParaLocalMetros(pt.lon, pt.lat);
        const s = (pt.escala || 1) * 1.15;
        dummy.position.set(loc.x, 0, loc.z);
        dummy.rotation.set(0, (i * 1.7) % (Math.PI * 2), 0);
        dummy.scale.setScalar(s);
        dummy.updateMatrix();
        instTroncos.setMatrixAt(i, dummy.matrix);
        instCopas.setMatrixAt(i, dummy.matrix);
        instCopasTopo.setMatrixAt(i, dummy.matrix);

        cor.setHex(tons[i % tons.length]);
        instCopas.setColorAt(i, cor);
        cor.offsetHSL(0.01, 0.04, 0.05);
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

    const baseTransform = new THREE.Matrix4()
      .makeTranslation(originMerc.x, originMerc.y, originMerc.z)
      .scale(new THREE.Vector3(meterScale, meterScale, meterScale))
      .multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2));
    const tmpMat = new THREE.Matrix4();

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

        // No modo direção seguindo a câmera, trava o carro 3D no EXATO centro/rumo nativo do frame do MapLibre
        // (uníssono perfeito em 60fps sem dois loops competindo e sem travar GPU de celular!)
        let carLat = posVisual.lat;
        let carLon = posVisual.lon;
        let carHead = posVisual.heading;
        let precisaProximoFrame = false;

        if (estado.dirigindo && estado.seguirCamera && estado.camSeguindoCarro && map.getCenter) {
          const c = map.getCenter();
          carLat = c.lat;
          carLon = c.lng;
          carHead = ((map.getBearing() % 360) + 360) % 360;
          posVisual.lat = carLat;
          posVisual.lon = carLon;
          posVisual.heading = carHead;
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
        carroGrupo.rotation.y = (carHead * Math.PI) / 180;

        // Escala grande e imponente do carro dourado conforme zoom (sempre protagonista sobre a rota)
        const zoom = map.getZoom ? map.getZoom() : 18.8;
        const escalaCarro = Math.max(2.9, Math.min(6.4, Math.pow(2, 18.85 - zoom) * 3.15));
        carroGrupo.scale.setScalar(escalaCarro);

        tmpMat.fromArray(matrix).multiply(baseTransform);
        camera.projectionMatrix.copy(tmpMat);
        renderer.resetState();
        // 1) Semáforos e árvores 3D respeitam profundidade real dos prédios do MapLibre
        renderer.render(sceneAmbiente, camera);
        // 2) Carro 3D limpa apenas o depth buffer para manter autoprofundidade perfeita sem sumir atrás de arranha-céus
        renderer.clearDepth();
        renderer.render(sceneCarro, camera);

        if (precisaProximoFrame) {
          map.triggerRepaint();
        }
      },
      onRemove() {
        disposed = true;
        limparGrupo(grupoSemaforos);
        limparGrupo(grupoArvores);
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
        posAlvo.lat = Number(pos.lat);
        posAlvo.lon = Number(pos.lon);
        if (Number.isFinite(heading)) posAlvo.heading = heading;
        if (imediato) {
          posVisual.lat = posAlvo.lat;
          posVisual.lon = posAlvo.lon;
          posVisual.heading = posAlvo.heading;
        }
        map.triggerRepaint();
      },
      setSemaforos: atualizarSemaforos3D,
      setArvores: atualizarArvores3D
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
    estado.prediosLocalSeq++;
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

  /* ===== Estilização 3D imersiva do MapLibre: cores vivas de cidade real, prédios cheios nos dois lados e ruas com faixas ===== */
  function aprimorarEstilo3D(map) {
    try {
      // 1) Iluminação direcional diurna forte para dar sombra arquitetônica nítida nas paredes e telhados 3D
      if (typeof map.setLight === 'function') {
        map.setLight({
          anchor: 'viewport',
          color: '#ffffff',
          intensity: 0.78,
          position: [1.5, 200, 32]
        });
      }
    } catch (e) {}

    try {
      // 2) Céu azul vivo com horizonte limpo igual às referências de navegação 3D
      if (typeof map.setSky === 'function') {
        map.setSky({
          'sky-color': '#5fa4fa',
          'sky-horizon-blend': 0.48,
          'horizon-color': '#dbeafe',
          'horizon-fog-blend': 0.42,
          'fog-color': '#dce7f5',
          'fog-ground-blend': 0.22
        });
      }
    } catch (e) {}

    try {
      const style = map.getStyle();
      if (!style || !style.sources) return;
      const layers = style.layers || [];
      const fonteVetorial = Object.keys(style.sources).find(k => style.sources[k].type === 'vector');
      const camadaRotulo = layers.find(l => l.type === 'symbol' && l.layout && l.layout['text-field']);
      const alturaPrediosExpressao = [
        'max', 4.5,
        [
          'case',
          ['all', ['has', 'render_height'], ['>', ['to-number', ['coalesce', ['get', 'render_height'], 0]], 0]],
          ['to-number', ['coalesce', ['get', 'render_height'], 7.2]],
          ['all', ['has', 'height'], ['>', ['to-number', ['coalesce', ['get', 'height'], 0]], 0]],
          ['to-number', ['coalesce', ['get', 'height'], 7.2]],
          ['all', ['has', 'building:levels'], ['>', ['to-number', ['coalesce', ['get', 'building:levels'], 0]], 0]],
          ['*', ['to-number', ['coalesce', ['get', 'building:levels'], 2]], 3.3],
          7.2
        ]
      ];
      const corPrediosExpressao = [
        'interpolate', ['linear'],
        alturaPrediosExpressao,
        4.5, '#f5f8fc',
        12, '#e4edf7',
        26, '#cfddef',
        55, '#b6cae2',
        100, '#9cb6d6'
      ];
      const basePrediosExpressao = [
        'case',
        ['has', 'render_min_height'], ['to-number', ['coalesce', ['get', 'render_min_height'], 0]],
        0
      ];
      estado.corPrediosExpr = corPrediosExpressao;
      estado.alturaPrediosBaseExpr = alturaPrediosExpressao;

      // 3) Paleta viva de cidade diurna (padrão das referências): chão urbano azul-acinzentado contrastado, parques verde-menta vivos e água azul
      for (const l of layers) {
        if (l.type === 'background') {
          try { map.setPaintProperty(l.id, 'background-color', '#d7e3f0'); } catch (e) {}
        } else if (l.type === 'fill' && /park/i.test(l.id)) {
          try {
            map.setPaintProperty(l.id, 'fill-color', '#86e29c');
            map.setPaintProperty(l.id, 'fill-opacity', 0.96);
            map.setPaintProperty(l.id, 'fill-outline-color', '#5ec878');
          } catch (e) {}
        } else if (l.type === 'fill' && /wood|forest/i.test(l.id)) {
          try {
            map.setPaintProperty(l.id, 'fill-color', '#6bd484');
            map.setPaintProperty(l.id, 'fill-opacity', 0.96);
          } catch (e) {}
        } else if (l.type === 'fill' && /grass|green|pitch|cemetery|meadow/i.test(l.id)) {
          try {
            map.setPaintProperty(l.id, 'fill-color', '#9ee9ae');
            map.setPaintProperty(l.id, 'fill-opacity', 0.94);
          } catch (e) {}
        } else if (l.type === 'fill' && /^water$/i.test(l.id)) {
          try { map.setPaintProperty(l.id, 'fill-color', '#62b8fb'); } catch (e) {}
        } else if (l.type === 'line' && /waterway/i.test(l.id)) {
          try { map.setPaintProperty(l.id, 'line-color', '#62b8fb'); } catch (e) {}
        } else if (l.type === 'fill' && /landuse_hospital|landuse_school|landuse-hospital|landuse-school/i.test(l.id)) {
          try { map.setPaintProperty(l.id, 'fill-color', '#c9d9eb'); } catch (e) {}
        } else if (l.type === 'fill' && /^building(-top)?$/i.test(l.id)) {
          try {
            map.setLayerZoomRange(l.id, 12, 13.5);
            map.setPaintProperty(l.id, 'fill-color', '#c2d2e4');
            map.setPaintProperty(l.id, 'fill-outline-color', '#9cb2ca');
          } catch (e) {}
        } else if (l.type === 'symbol' && /^poi/i.test(l.id) && !/park|transit|rail|metro|station/i.test(l.id)) {
          try { map.setLayoutProperty(l.id, 'visibility', 'none'); } catch (e) {}
        }
      }

      // 3b) Quarteirões urbanos em zoom alto (evita chão branco lavado em bairros/avenidas no zoom 15..20)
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
                'commercial', '#c4d4e6',
                'retail', '#c4d4e6',
                'industrial', '#c2d0e1',
                '#cbd9e9'
              ],
              'fill-opacity': 0.86
            }
          }, camadaPark ? camadaPark.id : undefined);
        } catch (e) {}
      }

      // 4) Prédios e casas 3D cheios nos dois lados da rota e perto do carro (sólidos 0.95) + camada gêmea de transparência SÓ pro prédio que tampar a câmera
      const extrusoes = layers.filter(l => l.type === 'fill-extrusion');
      estado.camadasPrediosGL = [];
      const filtroNunca = ['==', ['get', '__radar_none__'], 1];

      const registrarParPredios = (mainId, sourceId, sourceLayer, baseFilter, beforeId) => {
        const ghostId = `${mainId}-occluder`;
        if (!map.getLayer(ghostId)) {
          const def = {
            id: ghostId,
            source: sourceId,
            type: 'fill-extrusion',
            minzoom: 13,
            filter: filtroNunca,
            paint: {
              'fill-extrusion-color': corPrediosExpressao,
              'fill-extrusion-height': alturaPrediosExpressao,
              'fill-extrusion-base': basePrediosExpressao,
              'fill-extrusion-opacity': 0.14,
              'fill-extrusion-vertical-gradient': true
            }
          };
          if (sourceLayer) def['source-layer'] = sourceLayer;
          map.addLayer(def, beforeId);
        }
        estado.camadasPrediosGL.push({ mainId, ghostId, baseFilter });
      };

      if (extrusoes.length) {
        for (const ext of extrusoes) {
          try {
            const baseFilter = ['!', ['has', 'hide_3d']];
            map.setLayerZoomRange(ext.id, 13, 24);
            map.setFilter(ext.id, baseFilter);
            map.setPaintProperty(ext.id, 'fill-extrusion-color', corPrediosExpressao);
            map.setPaintProperty(ext.id, 'fill-extrusion-height', alturaPrediosExpressao);
            map.setPaintProperty(ext.id, 'fill-extrusion-base', basePrediosExpressao);
            map.setPaintProperty(ext.id, 'fill-extrusion-opacity', 0.95);
            map.setPaintProperty(ext.id, 'fill-extrusion-vertical-gradient', true);
            registrarParPredios(ext.id, ext.source, ext['source-layer'], baseFilter, camadaRotulo ? camadaRotulo.id : undefined);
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
            minzoom: 13,
            filter: baseFilter,
            paint: {
              'fill-extrusion-color': corPrediosExpressao,
              'fill-extrusion-height': alturaPrediosExpressao,
              'fill-extrusion-base': basePrediosExpressao,
              'fill-extrusion-opacity': 0.95,
              'fill-extrusion-vertical-gradient': true
            }
          }, camadaRotulo ? camadaRotulo.id : undefined);
          registrarParPredios('radar-3d-buildings', fonteVetorial, 'building', baseFilter, camadaRotulo ? camadaRotulo.id : undefined);
        } catch (e) {}
      }

      // 4b) Camada suplementar prioritária para prédios reais do OSM quando os tiles vetoriais tiverem cobertura parcial ao redor do carro
      try {
        if (!map.getSource('radar-osm-buildings-src')) {
          map.addSource('radar-osm-buildings-src', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: [] }
          });
          const baseLocal = ['==', ['geometry-type'], 'Polygon'];
          const alturaLocal = ['*', alturaPrediosExpressao, 0.985];
          map.addLayer({
            id: 'radar-osm-buildings-local',
            source: 'radar-osm-buildings-src',
            type: 'fill-extrusion',
            minzoom: 13,
            filter: baseLocal,
            paint: {
              'fill-extrusion-color': corPrediosExpressao,
              'fill-extrusion-height': alturaLocal,
              'fill-extrusion-base': basePrediosExpressao,
              'fill-extrusion-opacity': 0.95,
              'fill-extrusion-vertical-gradient': true
            }
          }, camadaRotulo ? camadaRotulo.id : undefined);
          registrarParPredios('radar-osm-buildings-local', 'radar-osm-buildings-src', null, baseLocal, camadaRotulo ? camadaRotulo.id : undefined);
        }
      } catch (e) {}

      // 5) Ruas com asfalto contrastado, bordas brancas nítidas e faixas tracejadas reais (padrão das referências)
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
                'line-color': '#ffffff',
                'line-width': ['interpolate', ['exponential', 1.7], ['zoom'], 14.0, 5.5, 16.5, 17, 18.5, 38],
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
                  'motorway', '#586c86',
                  'trunk', '#60748f',
                  'primary', '#6a7e99',
                  'secondary', '#778ba5',
                  '#8397b0'
                ],
                'line-width': ['interpolate', ['exponential', 1.7], ['zoom'], 14.0, 4.5, 16.5, 14.5, 18.5, 33],
                'line-opacity': ['interpolate', ['linear'], ['zoom'], 13.5, 0, 14.4, 0.98]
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
                'line-color': '#8ca0b8',
                'line-width': ['interpolate', ['exponential', 1.7], ['zoom'], 14.2, 3.8, 16.8, 11.5, 18.5, 23],
                'line-opacity': ['interpolate', ['linear'], ['zoom'], 13.8, 0, 14.8, 0.95]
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
                'line-color': '#ffffff',
                'line-width': ['interpolate', ['linear'], ['zoom'], 14.5, 1.0, 17, 2.1, 18.5, 3.2],
                'line-dasharray': [2.2, 2.6],
                'line-opacity': ['interpolate', ['linear'], ['zoom'], 14.2, 0, 15.0, 0.95]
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
    // Desenha a rota azul destacada SOBRE o asfalto/faixas e ABAIXO dos prédios 3D e do carro 3D
    const layers = (map.getStyle && map.getStyle() && map.getStyle().layers) || [];
    const primeiraExtrusao = layers.find(l => l.type === 'fill-extrusion');
    const camadaAntes = (primeiraExtrusao && primeiraExtrusao.id)
      || (map.getLayer('radar-3d-three-scene') ? 'radar-3d-three-scene' : undefined);
    map.addLayer({
      id: 'radar-rota-contorno',
      type: 'line',
      source: 'radar-rota',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': '#0b328a',
        'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 13, 10, 16, 18, 18.5, 29],
        'line-opacity': 0.96
      }
    }, camadaAntes);
    map.addLayer({
      id: 'radar-rota-linha',
      type: 'line',
      source: 'radar-rota',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': '#1d63ff',
        'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 13, 7, 16, 13, 18.5, 22],
        'line-opacity': 0.99
      }
    }, camadaAntes);
    map.addLayer({
      id: 'radar-rota-brilho',
      type: 'line',
      source: 'radar-rota',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': '#7dd3fc',
        'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 13, 2.5, 16, 4.5, 18.5, 7.5],
        'line-opacity': 0.92
      }
    }, camadaAntes);
  }

  // Transparência cirúrgica SOMENTE no prédio que ficar literalmente entre a câmera e o carro tampando a visão.
  // Todos os prédios/casas dos dois lados da rota e à frente ficam 100% sólidos em altura total, e sem lag de setPaintProperty!
  function atualizarOclusaoPredioCamera(pos, bearing, forcar) {
    if (estado.modoMapa !== '3d' || !estado.mapGL || !estado.camadasPrediosGL.length) return;
    if (!pos || !G.criarRaioOclusaoCamera) return;
    const agora = Date.now();
    if (!forcar && agora - estado.ultimaOclusaoMs < 800) return;
    estado.ultimaOclusaoMs = agora;

    const map = estado.mapGL;
    const canvas = map.getCanvas && map.getCanvas();
    if (!canvas || !canvas.clientHeight) return;

    // Sondagem leve ao longo do eixo central da lente da câmera até o carro (e logo acima dele se um prédio estiver colado na lente)
    let bloqueando = false;
    try {
      const ptCarro = map.project([Number(pos.lon), Number(pos.lat)]);
      const h = canvas.clientHeight;
      const w = canvas.clientWidth;
      if (ptCarro && Number.isFinite(ptCarro.x) && Number.isFinite(ptCarro.y) && ptCarro.x >= 0 && ptCarro.x <= w) {
        const yAcima = Math.max(24, ptCarro.y - 36);
        const yCarro = Math.min(h - 24, Math.max(24, ptCarro.y));
        const yMeio = Math.min(h - 20, yCarro + (h - yCarro) * 0.45);
        const yBase = Math.max(yMeio, h - 26);
        const camadasConsulta = [];
        for (const par of estado.camadasPrediosGL) {
          if (map.getLayer(par.mainId)) camadasConsulta.push(par.mainId);
          if (map.getLayer(par.ghostId)) camadasConsulta.push(par.ghostId);
        }
        if (camadasConsulta.length) {
          for (const yP of [yAcima, yCarro, yMeio, yBase]) {
            const feats = map.queryRenderedFeatures(
              [[ptCarro.x - 6, yP - 6], [ptCarro.x + 6, yP + 6]],
              { layers: camadasConsulta }
            );
            if (feats && feats.some(f => {
              const p = f.properties || {};
              const alt = Number(p.render_height ?? p.height ?? 10);
              return !Number.isFinite(alt) || alt >= 7;
            })) {
              bloqueando = true;
              break;
            }
          }
        }
      }
    } catch (e) {}

    const filtroNunca = ['==', ['get', '__radar_none__'], 1];
    if (!bloqueando) {
      if (!estado.oclusaoAtiva) return; // Zero chamadas de filtro na direção normal = 60fps puro!
      for (const par of estado.camadasPrediosGL) {
        try {
          if (map.getLayer(par.mainId)) map.setFilter(par.mainId, par.baseFilter);
          if (map.getLayer(par.ghostId)) map.setFilter(par.ghostId, filtroNunca);
        } catch (e) {}
      }
      estado.oclusaoAtiva = false;
      estado.ultimaOclusaoPos = null;
      return;
    }

    // Só atualiza o filtro do raio estreito se acabou de entrar ou se o carro deslocou > 8m / girou > 8°
    if (estado.oclusaoAtiva && estado.ultimaOclusaoPos) {
      const distM = G.haversineMetros(estado.ultimaOclusaoPos, pos);
      const dAng = Math.abs((((bearing - estado.ultimaOclusaoBrg) + 540) % 360) - 180);
      if (!forcar && distM < 8 && dAng < 8) return;
    }

    // Posição real da lente da câmera 3D no MapLibre para o raio cobrir exatamente da câmera até o carro
    let camPos = null;
    try {
      if (typeof map.getFreeCameraOptions === 'function') {
        const opt = map.getFreeCameraOptions();
        const ll = opt && opt.position && opt.position.toLngLat && opt.position.toLngLat();
        if (ll && Number.isFinite(ll.lat) && Number.isFinite(ll.lng)) {
          camPos = { lat: ll.lat, lon: ll.lng };
        }
      }
    } catch (e) {}

    const raio = G.criarRaioOclusaoCamera(pos, bearing, camPos);
    if (!raio) return;
    for (const par of estado.camadasPrediosGL) {
      try {
        if (map.getLayer(par.mainId)) {
          map.setFilter(par.mainId, ['all', par.baseFilter, ['>=', ['distance', raio], 11]]);
        }
        if (map.getLayer(par.ghostId)) {
          map.setFilter(par.ghostId, ['all', par.baseFilter, ['<', ['distance', raio], 11]]);
        }
      } catch (e) {}
    }
    estado.oclusaoAtiva = true;
    estado.ultimaOclusaoPos = { lat: Number(pos.lat), lon: Number(pos.lon) };
    estado.ultimaOclusaoBrg = bearing;
  }

  // Prioridade de carregamento ao redor do carro: se os tiles vetoriais tiverem cobertura parcial de prédios perto da rota,
  // busca polígonos REAIS de prédios/casas do OSM ao redor do carro sem travar a renderização
  async function verificarECarregarPrediosLocais(pos) {
    if (estado.modoMapa !== '3d' || !estado.mapGL || !pos || !G.extrairPrediosOSMParaGeoJSON) return;
    if (estado.prediosLocalPos && G.haversineMetros(estado.prediosLocalPos, pos) < 300) return;
    const agora = Date.now();
    if (estado.prediosLocalTentativaMs && agora - estado.prediosLocalTentativaMs < 12000) return;

    const map = estado.mapGL;
    const srcLocal = map.getSource('radar-osm-buildings-src');
    if (!srcLocal) return;

    // Verifica se os tiles vetoriais já renderizaram boa densidade de prédios ao redor do carro
    let qtdVetorial = 0;
    try {
      const camadasVet = estado.camadasPrediosGL
        .map(p => p.mainId)
        .filter(id => id !== 'radar-osm-buildings-local' && map.getLayer(id));
      const canvas = map.getCanvas && map.getCanvas();
      if (camadasVet.length && canvas) {
        const w = canvas.clientWidth || 400;
        const h = canvas.clientHeight || 600;
        const feats = map.queryRenderedFeatures(
          [[w * 0.12, h * 0.28], [w * 0.88, h * 0.92]],
          { layers: camadasVet }
        );
        qtdVetorial = feats ? feats.length : 0;
      }
    } catch (e) {}

    // Se a cobertura vetorial perto do carro já está cheia, não duplica nem gasta dados no celular
    if (qtdVetorial >= 22) {
      estado.prediosLocalPos = { lat: Number(pos.lat), lon: Number(pos.lon) };
      return;
    }

    estado.prediosLocalTentativaMs = agora;
    const seq = ++estado.prediosLocalSeq;
    const lat = Number(pos.lat).toFixed(5);
    const lon = Number(pos.lon).toFixed(5);
    const q = `[out:json][timeout:6];way["building"](around:380,${lat},${lon});out body geom 220;`;

    for (const url of OVERPASS_AMBIENTE) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5500);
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
        if (!estado.aberto || !estado.mapGL || seq !== estado.prediosLocalSeq) return;
        const fc = G.extrairPrediosOSMParaGeoJSON(j && j.elements, 220);
        if (fc && fc.features && fc.features.length) {
          const s = estado.mapGL.getSource('radar-osm-buildings-src');
          if (s) s.setData(fc);
          estado.prediosLocalPos = { lat: Number(pos.lat), lon: Number(pos.lon) };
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
  }

  function calcularPaddingCamera(ratio) {
    if (!estado.paddingCacheH) atualizarCacheAlturaMapa();
    return { top: Math.round(estado.paddingCacheH * (ratio || 0.38)), bottom: 0, left: 0, right: 0 };
  }

  async function montarMapa3D() {
    const seq = ++estado.mapaSeq;
    if (!suportaWebGL()) return false;
    carregarCSS(MAPLIBRE_CSS);
    const [okLib] = await Promise.all([
      carregarScript(MAPLIBRE_JS, () => !!window.maplibregl, 8000),
      carregarScript(THREE_CDN, () => !!window.THREE, 6500)
    ]);
    if (seq !== estado.mapaSeq || !estado.aberto) return false;
    if (!okLib || !window.maplibregl) return false;

    destruirMapas();
    atualizarCacheAlturaMapa();
    const centro = estado.ultimaPos || estado.origemAtual || estado.destino || { lat: -23.5505, lon: -46.6333 };

    for (const estiloUrl of ESTILOS_3D) {
      if (seq !== estado.mapaSeq || !estado.aberto) return false;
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
        const t = setTimeout(() => concluir(false), 12000);
        try {
          map = new window.maplibregl.Map({
            container: 'gpsMapaCanvas',
            style: estiloUrl,
            center: [Number(centro.lon), Number(centro.lat)],
            zoom: 18.8,
            pitch: 70,
            maxPitch: 78,
            bearing: estado.headingAtual || 0,
            antialias: true,
            pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
            maxTileCacheSize: 96,
            refreshExpiredTiles: false,
            fadeDuration: 120,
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
          map.on('moveend', () => {
            if (!estado.aberto || !estado.dirigindo || !estado.seguirCamera) return;
            const pRef = obterPosicaoNaVia(estado.ultimaPos || estado.origemAtual);
            if (pRef) atualizarOclusaoPredioCamera(pRef, obterBearingAlinhado(pRef, estado.headingAtual), false);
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
            aprimorarEstilo3D(map);
            adicionarCamadasRotaGL(map);
            estado.cena3D = criarCamada3DThree(map, centro);
            estado.usandoCarro3D = !!estado.cena3D;
            estado.mapGL = map;
            estado.modoMapa = '3d';
            $('gpsModoBadge').textContent = estado.usandoCarro3D ? 'Mapa 3D · Carro' : 'Mapa 3D · OSM';
            // Já posiciona câmera baixa e próxima atrás do carro no terço inferior
            map.jumpTo({
              center: [Number(centro.lon), Number(centro.lat)],
              zoom: 18.8,
              pitch: 70,
              bearing: estado.headingAtual || 0,
              padding: calcularPaddingCamera(0.32)
            });
            map.once('idle', () => {
              if (!estado.aberto || estado.mapGL !== map) return;
              const pRef = obterPosicaoNaVia(estado.ultimaPos || estado.origemAtual) || centro;
              atualizarOclusaoPredioCamera(pRef, estado.headingAtual || 0, true);
              verificarECarregarPrediosLocais(pRef);
            });
            concluir(true);
          };
          // style.load dispara assim que o JSON do estilo carrega (<1s), sem congelar esperando 50 tiles do horizonte
          map.once('style.load', inicializarCena3D);
          map.once('load', inicializarCena3D);
          map.on('error', ev => {
            // Só aborta se o próprio estilo falhou antes de carregar (ignora ícones/tiles individuais)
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
      if (!estado.dirigindo && coords.length >= 2) {
        const inicio = obterPosicaoNaVia(estado.ultimaPos || estado.origemAtual) || { lat: coords[0][1], lon: coords[0][0], bearing: estado.headingAtual || 0 };
        const cam = G.calcularCameraInteligente({
          distanciaManobraM: 180,
          velocidadeKmh: estado.velocidadeKmh,
          emCurva: false,
          dirigindo: false
        });
        const brg = Number.isFinite(inicio.bearing) ? inicio.bearing : (estado.headingAtual || 0);
        const zoomAlvo = Math.min(cam.zoom, 18.8);
        estado.mapGL.easeTo({
          center: [Number(inicio.lon), Number(inicio.lat)],
          bearing: brg,
          pitch: cam.pitch,
          zoom: zoomAlvo,
          padding: calcularPaddingCamera(cam.lookAheadPaddingRatio),
          duration: 600
        });
        setTimeout(() => {
          if (!estado.aberto || !estado.mapGL) return;
          atualizarOclusaoPredioCamera(inicio, brg, true);
          verificarECarregarPrediosLocais(inicio);
        }, 680);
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
      // Projeta na linha azul da rota (até 65m); antes de sair do ponto inicial ou sem GPS vivo, fixa no início exato da rota
      const snap = G.projetarPontoNaRota(pos, estado.rota.coords, 65);
      if (snap) return { ...snap, naRota: true };
      if (!estado.usandoGpsReal) {
        const c0 = { lat: estado.rota.coords[0][1], lon: estado.rota.coords[0][0] };
        const snapInicio = G.projetarPontoNaRota(c0, estado.rota.coords, 20);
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
    const cam = G.calcularCameraInteligente({
      distanciaManobraM: prog ? prog.distAteManobraM : 250,
      velocidadeKmh: estado.velocidadeKmh,
      emCurva: !!(passo && passo.ehCurva),
      dirigindo: estado.dirigindo
    });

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
        atualizarOclusaoPredioCamera(alvo, rumoAlvo, !!forcar);
        verificarECarregarPrediosLocais(alvo);
      } else {
        estado.camSeguindoCarro = false;
        estado.mapGL.easeTo({
          center: [Number(alvo.lon), Number(alvo.lat)],
          bearing: rumoAlvo,
          pitch: cam.pitch,
          zoom: cam.zoom,
          padding: calcularPaddingCamera(cam.lookAheadPaddingRatio),
          duration: 600,
          easing: t => 1 - Math.pow(1 - t, 3)
        });
        atualizarOclusaoPredioCamera(alvo, rumoAlvo, !!forcar);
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
        estado.cena3D.setArvores(estado.arvoresOSM);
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
        estado.headingAtual = G.calcularBearing(
          { lon: rota.coords[0][0], lat: rota.coords[0][1] },
          { lon: rota.coords[1][0], lat: rota.coords[1][1] }
        );
      }
      if (estado.usandoGpsReal) mostrarAviso('', false);
      desenharRotaNoMapa();
      atualizarMarcadores(true);
      atualizarHUDNavegacao(origemPos);
      if (estado.dirigindo) atualizarCameraNavegacao(origemPos, estado.headingAtual, false);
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
    estado.usandoGpsReal = true;
    estado.ultimaPos = novaPos;
    estado.ultimoGpsMs = agoraMs;
    estado.origemAtual = novaPos;
    atualizarLinksExternos();
    atualizarMarcadores(false);

    if (primeiraVezGPS || !estado.rota || estado.rota.linhaDireta) {
      mostrarAviso('', false);
      calcularEExibirRota(novaPos, false);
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
    if (estado.mapGL) setTimeout(() => { try { estado.mapGL.resize(); atualizarCacheAlturaMapa(); } catch (e) {} }, 200);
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

    // Inicia mapa 3D imersivo (com fallback automático para 2D Leaflet se WebGL/tiles falharem)
    const ok3D = await montarMapa3D();
    if (!estado.aberto) return;
    if (!ok3D) await montarMapa2D();
    if (!estado.aberto) return;

    atualizarMarcadores(true);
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
