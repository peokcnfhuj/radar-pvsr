// Radar PVSR — lógica pura de navegação GPS, links externos, tradução OSRM PT-BR e geometria de rota.
// Compatível com navegador (window.RadarGPSCore) e testes em Node (module.exports), sem bundler.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.RadarGPSCore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  const R_TERRA_M = 6371000;

  function numeroValido(n) {
    return typeof n === 'number' ? Number.isFinite(n) : (n !== null && n !== '' && Number.isFinite(Number(n)));
  }

  function montarLinksNavegacao(destino, origem) {
    const dLat = numeroValido(destino && destino.lat) ? Number(destino.lat).toFixed(6) : '';
    const dLon = numeroValido(destino && destino.lon) ? Number(destino.lon).toFixed(6) : '';
    const temOrigem = !!(origem && numeroValido(origem.lat) && numeroValido(origem.lon));
    const oLat = temOrigem ? Number(origem.lat).toFixed(6) : '';
    const oLon = temOrigem ? Number(origem.lon).toFixed(6) : '';

    if (!dLat || !dLon) {
      const q = encodeURIComponent([destino && destino.nome, destino && destino.endereco].filter(Boolean).join(', '));
      return {
        googleMaps: `https://www.google.com/maps/dir/?api=1&destination=${q}&travelmode=driving`,
        waze: `https://waze.com/ul?q=${q}&navigate=yes`,
        appleMaps: `https://maps.apple.com/?daddr=${q}&dirflg=d`
      };
    }

    const googleMaps = `https://www.google.com/maps/dir/?api=1&destination=${dLat},${dLon}&travelmode=driving`
      + (temOrigem ? `&origin=${oLat},${oLon}` : '');
    const waze = `https://waze.com/ul?ll=${dLat},${dLon}&navigate=yes`;
    const appleMaps = `https://maps.apple.com/?daddr=${dLat},${dLon}&dirflg=d`
      + (temOrigem ? `&saddr=${oLat},${oLon}` : '');

    return { googleMaps, waze, appleMaps };
  }

  function textoCopiarEndereco(lugar) {
    if (!lugar) return '';
    const nome = String(lugar.nome || '').trim();
    const endRaw = String(lugar.endereco || '').trim();
    const temEnd = endRaw && !/^n[aã]o (informado|divulgado)$/i.test(endRaw) && !/^endere[cç]o n[aã]o informado$/i.test(endRaw);
    const coords = (numeroValido(lugar.lat) && numeroValido(lugar.lon))
      ? `${Number(lugar.lat).toFixed(6)}, ${Number(lugar.lon).toFixed(6)}`
      : '';
    const partes = [];
    if (nome) partes.push(nome);
    if (temEnd) partes.push(endRaw);
    if (coords) partes.push(`(${coords})`);
    return partes.join(' — ');
  }

  function haversineMetros(a, b) {
    if (!a || !b || !numeroValido(a.lat) || !numeroValido(a.lon) || !numeroValido(b.lat) || !numeroValido(b.lon)) {
      return Infinity;
    }
    const lat1 = Number(a.lat) * Math.PI / 180;
    const lat2 = Number(b.lat) * Math.PI / 180;
    const dLat = (Number(b.lat) - Number(a.lat)) * Math.PI / 180;
    const dLon = (Number(b.lon) - Number(a.lon)) * Math.PI / 180;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
    return 2 * R_TERRA_M * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  function calcularBearing(a, b) {
    if (!a || !b || !numeroValido(a.lat) || !numeroValido(a.lon) || !numeroValido(b.lat) || !numeroValido(b.lon)) {
      return 0;
    }
    const lat1 = Number(a.lat) * Math.PI / 180;
    const lat2 = Number(b.lat) * Math.PI / 180;
    const dLon = (Number(b.lon) - Number(a.lon)) * Math.PI / 180;
    const y = Math.sin(dLon) * Math.cos(lat2);
    const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }

  // Projeção plana local (muito precisa em escalas urbanas/rodoviárias) para distância ponto -> segmento
  function distanciaPontoSegmentoMetros(p, a, b) {
    const lat0 = Number(p.lat) * Math.PI / 180;
    const kx = R_TERRA_M * Math.cos(lat0) * Math.PI / 180;
    const ky = R_TERRA_M * Math.PI / 180;
    const ax = (Number(a.lon) - Number(p.lon)) * kx;
    const ay = (Number(a.lat) - Number(p.lat)) * ky;
    const bx = (Number(b.lon) - Number(p.lon)) * kx;
    const by = (Number(b.lat) - Number(p.lat)) * ky;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) return Math.hypot(ax, ay);
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
    const px = ax + t * dx;
    const py = ay + t * dy;
    return Math.hypot(px, py);
  }

  // coordsGeoJSON: array de [lon, lat]
  function distanciaParaRotaMetros(pos, coordsGeoJSON) {
    if (!pos || !Array.isArray(coordsGeoJSON) || coordsGeoJSON.length < 2) return Infinity;
    let menor = Infinity;
    for (let i = 0; i < coordsGeoJSON.length - 1; i++) {
      const a = { lon: coordsGeoJSON[i][0], lat: coordsGeoJSON[i][1] };
      const b = { lon: coordsGeoJSON[i + 1][0], lat: coordsGeoJSON[i + 1][1] };
      const d = distanciaPontoSegmentoMetros(pos, a, b);
      if (d < menor) menor = d;
    }
    return menor;
  }

  // Projeta a posição GPS no ponto mais próximo da rota (map-matching) e calcula o rumo olhando ~18m à frente na rota
  function projetarPontoNaRota(pos, coordsGeoJSON, maxDistM) {
    const limite = maxDistM != null ? maxDistM : 65;
    if (!pos || !Array.isArray(coordsGeoJSON) || coordsGeoJSON.length < 2) return null;
    const lat0 = Number(pos.lat) * Math.PI / 180;
    const kx = R_TERRA_M * Math.cos(lat0) * Math.PI / 180;
    const ky = R_TERRA_M * Math.PI / 180;
    let melhor = null;
    let menorDist = limite;
    let melhorIdx = 0;
    let melhorT = 0;
    for (let i = 0; i < coordsGeoJSON.length - 1; i++) {
      const aLon = coordsGeoJSON[i][0], aLat = coordsGeoJSON[i][1];
      const bLon = coordsGeoJSON[i + 1][0], bLat = coordsGeoJSON[i + 1][1];
      const ax = (aLon - Number(pos.lon)) * kx;
      const ay = (aLat - Number(pos.lat)) * ky;
      const bx = (bLon - Number(pos.lon)) * kx;
      const by = (bLat - Number(pos.lat)) * ky;
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
      const d = Math.hypot(ax + t * dx, ay + t * dy);
      if (d < menorDist) {
        menorDist = d;
        melhorIdx = i;
        melhorT = t;
        melhor = {
          lat: aLat + t * (bLat - aLat),
          lon: aLon + t * (bLon - aLon),
          bearing: calcularBearing({ lat: aLat, lon: aLon }, { lat: bLat, lon: bLon }),
          distanciaM: d,
          segmentoIdx: i
        };
      }
    }
    if (!melhor) return null;

    // Calcula ponto à frente (~18m ao longo da rota) para rumo estável sem tremor em vértices curtos
    let acumulado = 0;
    let prev = { lat: melhor.lat, lon: melhor.lon };
    let alvoFrente = null;
    for (let j = melhorIdx + 1; j < coordsGeoJSON.length; j++) {
      const prox = { lat: coordsGeoJSON[j][1], lon: coordsGeoJSON[j][0] };
      const segM = haversineMetros(prev, prox);
      if (acumulado + segM >= 18) {
        const frac = segM > 0 ? (18 - acumulado) / segM : 1;
        alvoFrente = {
          lat: prev.lat + (prox.lat - prev.lat) * frac,
          lon: prev.lon + (prox.lon - prev.lon) * frac
        };
        break;
      }
      acumulado += segM;
      prev = prox;
    }
    if (!alvoFrente && melhorIdx + 1 < coordsGeoJSON.length) {
      alvoFrente = { lat: coordsGeoJSON[coordsGeoJSON.length - 1][1], lon: coordsGeoJSON[coordsGeoJSON.length - 1][0] };
    }
    if (alvoFrente && haversineMetros(melhor, alvoFrente) >= 1.5) {
      melhor.bearing = calcularBearing(melhor, alvoFrente);
    }
    return melhor;
  }

  // Gera um ponto deslocado em metros a partir de (lat, lon) e rumo (graus)
  function deslocarPontoMetros(pos, bearingGraus, distMetros) {
    const latRad = Number(pos.lat) * Math.PI / 180;
    const brgRad = Number(bearingGraus) * Math.PI / 180;
    const dLat = (distMetros * Math.cos(brgRad)) / R_TERRA_M;
    const dLon = (distMetros * Math.sin(brgRad)) / (R_TERRA_M * Math.max(0.1, Math.cos(latRad)));
    return {
      lat: Number(pos.lat) + (dLat * 180) / Math.PI,
      lon: Number(pos.lon) + (dLon * 180) / Math.PI
    };
  }

  // Constrói corredor GeoJSON da câmera atrás do carro até a pista à frente para afastar/achatar prédios que tampam o carro/rua
  function criarCorredorVisaoCamera(pos, bearingGraus, coordsRota) {
    if (!pos || !numeroValido(pos.lat) || !numeroValido(pos.lon)) return null;
    const brg = Number.isFinite(bearingGraus) ? bearingGraus : 0;
    const atras = deslocarPontoMetros(pos, (brg + 180) % 360, 68);
    const meioAtras = deslocarPontoMetros(pos, (brg + 180) % 360, 32);
    const frente1 = deslocarPontoMetros(pos, brg, 36);
    const frente2 = deslocarPontoMetros(pos, brg, 78);
    const linha = [
      [atras.lon, atras.lat],
      [meioAtras.lon, meioAtras.lat],
      [Number(pos.lon), Number(pos.lat)],
      [frente1.lon, frente1.lat],
      [frente2.lon, frente2.lat]
    ];
    return {
      type: 'LineString',
      coordinates: linha
    };
  }

  // Velocidade real em km/h: prioriza coords.speed do GPS; se vier null no navegador, calcula por deslocamento real/tempo
  function calcularVelocidadeRealGPS({ speedMs, anterior, atual, dtSegundos }) {
    if (speedMs != null && Number.isFinite(speedMs) && speedMs >= 0) {
      const kmh = speedMs * 3.6;
      return kmh <= 220 ? kmh : null;
    }
    if (anterior && atual && Number.isFinite(dtSegundos) && dtSegundos >= 0.7 && dtSegundos <= 20) {
      const distM = haversineMetros(anterior, atual);
      if (!Number.isFinite(distM)) return null;
      if (distM < 2.2) return 0;
      const kmh = (distM / dtSegundos) * 3.6;
      return kmh <= 200 ? kmh : null;
    }
    return 0;
  }

  function formatarDistanciaCurta(metros) {
    if (!Number.isFinite(metros) || metros < 0) return '—';
    if (metros === 0) return '0 m';
    if (metros < 1000) {
      const arred = metros < 50 ? Math.max(5, Math.round(metros / 5) * 5) : Math.round(metros / 10) * 10;
      return `${arred} m`;
    }
    const km = metros / 1000;
    return km >= 10 ? `${km.toFixed(0)} km` : `${km.toFixed(1).replace('.', ',')} km`;
  }

  function formatarDuracao(segundos) {
    if (!Number.isFinite(segundos) || segundos < 0) return '—';
    const minTotal = Math.max(1, Math.round(segundos / 60));
    if (minTotal < 60) return `${minTotal} min`;
    const h = Math.floor(minTotal / 60);
    const m = minTotal % 60;
    return m ? `${h} h ${m} min` : `${h} h`;
  }

  function formatarHoraChegada(segundos, agoraMs) {
    if (!Number.isFinite(segundos) || segundos < 0) return '—';
    const dt = new Date((agoraMs || Date.now()) + segundos * 1000);
    const hh = String(dt.getHours()).padStart(2, '0');
    const mm = String(dt.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  }

  function setaManobra(tipo, mod) {
    if (tipo === 'arrive') return '🏁';
    if (tipo === 'roundabout' || tipo === 'rotary' || tipo === 'roundabout turn' || tipo === 'exit roundabout') return '↻';
    if (mod === 'uturn') return '↩';
    if (mod === 'sharp right') return '↱';
    if (mod === 'right') return '↱';
    if (mod === 'slight right') return '↗';
    if (mod === 'sharp left') return '↰';
    if (mod === 'left') return '↰';
    if (mod === 'slight left') return '↖';
    return '⬆';
  }

  function textoModificador(mod) {
    switch (mod) {
      case 'left': return 'à esquerda';
      case 'right': return 'à direita';
      case 'slight left': return 'levemente à esquerda';
      case 'slight right': return 'levemente à direita';
      case 'sharp left': return 'fechado à esquerda';
      case 'sharp right': return 'fechado à direita';
      case 'uturn': return 'o retorno';
      case 'straight': return 'em frente';
      default: return 'em frente';
    }
  }

  function traduzirManobraPT(step) {
    const m = (step && step.maneuver) || {};
    const tipo = String(m.type || 'continue').toLowerCase();
    const mod = String(m.modifier || '').toLowerCase();
    const rua = String((step && (step.name || step.ref)) || '').trim();
    const emRua = rua ? ` na ${rua}` : '';
    const paraRua = rua ? ` para ${rua}` : '';
    const seta = setaManobra(tipo, mod);
    const ehCurva = ['left', 'right', 'sharp left', 'sharp right', 'uturn'].includes(mod)
      || ['roundabout', 'rotary', 'roundabout turn'].includes(tipo);

    let texto = '';
    if (tipo === 'depart') {
      texto = rua ? `Siga pela ${rua}` : 'Inicie o trajeto em frente';
    } else if (tipo === 'arrive') {
      texto = mod === 'left'
        ? 'Chegada ao destino à esquerda'
        : mod === 'right'
          ? 'Chegada ao destino à direita'
          : 'Você chegou ao destino';
    } else if (tipo === 'roundabout' || tipo === 'rotary' || tipo === 'roundabout turn') {
      const saida = m.exit ? `${m.exit}ª saída` : 'saída indicada';
      texto = `Na rotatória, pegue a ${saida}${paraRua}`;
    } else if (tipo === 'exit roundabout' || tipo === 'exit rotary') {
      texto = `Saia da rotatória${paraRua}`;
    } else if (mod === 'uturn') {
      texto = `Faça o retorno${emRua}`;
    } else if (tipo === 'turn' || tipo === 'end of road') {
      texto = mod === 'straight' ? `Siga em frente${emRua}` : `Vire ${textoModificador(mod)}${emRua}`;
    } else if (tipo === 'fork') {
      texto = `Mantenha-se ${textoModificador(mod)} na bifurcação${paraRua}`;
    } else if (tipo === 'merge') {
      texto = `Entre ${textoModificador(mod)}${emRua}`;
    } else if (tipo === 'on ramp' || tipo === 'off ramp') {
      texto = `Pegue a saída ${textoModificador(mod)}${paraRua}`;
    } else if (tipo === 'new name' || tipo === 'continue') {
      texto = mod && mod !== 'straight'
        ? `Continue ${textoModificador(mod)}${emRua}`
        : `Siga em frente${emRua}`;
    } else {
      texto = rua ? `Continue pela ${rua}` : 'Siga pela rota';
    }

    return {
      texto,
      rua: rua || 'Via sem nome no mapa',
      seta,
      tipo,
      mod,
      ehCurva,
      distanciaM: Number(step && step.distance) || 0,
      duracaoS: Number(step && step.duration) || 0,
      local: Array.isArray(m.location) ? { lon: m.location[0], lat: m.location[1] } : null
    };
  }

  function processarPassosOSRM(route) {
    const legs = (route && route.legs) || [];
    const passos = [];
    for (const leg of legs) {
      for (const st of (leg.steps || [])) {
        passos.push(traduzirManobraPT(st));
      }
    }
    return passos;
  }

  // Determina o próximo passo relevante, distância até ele, distância restante e progresso %
  function calcularProgressoNavegacao(pos, rota) {
    const passos = (rota && rota.passos) || [];
    const totalM = Number(rota && rota.distanciaTotalM) || 0;
    const duracaoTotalS = Number(rota && rota.duracaoTotalS) || 0;
    if (!passos.length || !pos) {
      return {
        passoIdx: 0,
        passoAtual: passos[0] || null,
        distAteManobraM: totalM,
        restanteM: totalM,
        restanteS: duracaoTotalS,
        progressoPct: 0,
        chegou: false
      };
    }

    const destinoLoc = passos[passos.length - 1].local;
    const distDestinoM = destinoLoc ? haversineMetros(pos, destinoLoc) : Infinity;
    if (distDestinoM <= 35) {
      return {
        passoIdx: passos.length - 1,
        passoAtual: passos[passos.length - 1],
        distAteManobraM: Math.round(distDestinoM),
        restanteM: Math.round(distDestinoM),
        restanteS: 0,
        progressoPct: 100,
        chegou: true
      };
    }

    // Procura o passo mais próximo ao usuário; a próxima manobra é o passo imediatamente à frente
    let melhorIdx = 0;
    let menorDist = Infinity;
    for (let i = 0; i < passos.length; i++) {
      if (!passos[i].local) continue;
      const d = haversineMetros(pos, passos[i].local);
      if (d < menorDist) {
        menorDist = d;
        melhorIdx = i;
      }
    }

    let proxIdx = melhorIdx;
    if (proxIdx < passos.length - 1 && menorDist < 30) {
      proxIdx = melhorIdx + 1;
    } else if (proxIdx === 0 && passos.length > 1) {
      proxIdx = 1;
    }

    const passoAtual = passos[proxIdx];
    const distAteManobraM = passoAtual && passoAtual.local
      ? haversineMetros(pos, passoAtual.local)
      : (passoAtual ? passoAtual.distanciaM : 0);

    let restanteM = distAteManobraM;
    let restanteS = 0;
    for (let i = proxIdx; i < passos.length; i++) {
      if (i > proxIdx) restanteM += passos[i].distanciaM;
      restanteS += passos[i].duracaoS;
    }
    if (totalM > 0 && restanteS === 0 && duracaoTotalS > 0) {
      restanteS = duracaoTotalS * Math.min(1, restanteM / totalM);
    }
    const progressoPct = totalM > 0
      ? Math.max(0, Math.min(99, Math.round(((totalM - restanteM) / totalM) * 100)))
      : 0;

    return {
      passoIdx: proxIdx,
      passoAtual,
      distAteManobraM,
      restanteM: Math.max(0, restanteM),
      restanteS: Math.max(0, restanteS),
      progressoPct,
      chegou: false
    };
  }

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function lerp(a, b, t) {
    return a + (b - a) * clamp(t, 0, 1);
  }

  function interpolarAnguloGraus(atual, alvo, fator) {
    const a = ((Number(atual) || 0) % 360 + 360) % 360;
    const b = ((Number(alvo) || 0) % 360 + 360) % 360;
    let diff = b - a;
    if (diff > 180) diff -= 360;
    if (diff < -180) diff += 360;
    return (a + diff * clamp(fator, 0, 1) + 360) % 360;
  }

  // Câmera 3D inteligente de perseguição colada atrás do carro (transição contínua por velocidade e manobra)
  function calcularCameraInteligente({ distanciaManobraM, velocidadeKmh, emCurva, dirigindo } = {}) {
    const v = Number.isFinite(velocidadeKmh) ? clamp(velocidadeKmh, 0, 130) : 22;
    const d = Number.isFinite(distanciaManobraM) ? Math.max(0, distanciaManobraM) : 260;

    // Câmera próxima colada atrás do carro na cidade e abrindo suavemente em avenidas/rodovias
    let zoomBase;
    if (v <= 20) {
      zoomBase = lerp(19.55, 19.2, v / 20);
    } else if (v <= 60) {
      zoomBase = lerp(19.2, 18.35, (v - 20) / 40);
    } else if (v <= 100) {
      zoomBase = lerp(18.35, 17.2, (v - 60) / 40);
    } else {
      zoomBase = lerp(17.2, 16.75, (v - 100) / 30);
    }

    // Aproximação suave ao chegar em curva/manobra (< 180 m)
    const fatorManobra = d < 180 ? (1 - d / 180) : 0;
    const bonusManobra = fatorManobra * (emCurva ? 0.55 : 0.3);
    const zoom = Number(clamp(zoomBase + bonusManobra, 16.5, 19.9).toFixed(2));

    // Pitch bem baixo e imersivo colado atrás do carro (~73° urbano até ~65° rodovia)
    const pitchBase = dirigindo === false
      ? 68
      : lerp(73.5, 65.5, clamp(v / 110, 0, 1)) + fatorManobra * 1.5;
    const pitch = Number(clamp(pitchBase, 64, 75).toFixed(1));

    // Padding superior posiciona o carro 3D grande no terço inferior com a pista longa à frente
    const lookAheadPaddingRatio = dirigindo === false ? 0.28 : 0.38;
    return { zoom, pitch, lookAheadPaddingRatio };
  }

  // Compatibilidade com assinatura anterior
  function calcularZoomInteligente(opcoes) {
    return calcularCameraInteligente(opcoes).zoom;
  }

  // Extrai limite de velocidade real das tags maxspeed do OSM; nunca inventa quando ausente/ambíguo
  function extrairLimiteVelocidadeOSM(maxspeedTag) {
    if (maxspeedTag == null) return null;
    const raw = String(maxspeedTag).trim().toLowerCase();
    if (!raw) return null;
    // Se vier no formato "60;50" ou "50|60", usa o primeiro valor numérico real
    const s = raw.split(/[;|]/)[0].trim();
    const mMph = s.match(/^(\d{1,3})\s*mph$/);
    if (mMph) {
      const kmh = Math.round(Number(mMph[1]) * 1.60934);
      return kmh >= 10 && kmh <= 140 ? kmh : null;
    }
    const mKmh = s.match(/^(\d{1,3})(?:\s*(?:km\/h|kmh|kph))?$/);
    if (mKmh) {
      const kmh = Number(mKmh[1]);
      return kmh >= 10 && kmh <= 140 ? kmh : null;
    }
    return null;
  }

  // Localiza a via real do OSM mais próxima da posição atual (até 55 m), priorizando vias que tenham maxspeed real
  function encontrarViaAtualOSM(pos, viasOSM) {
    if (!pos || !Array.isArray(viasOSM) || !viasOSM.length) return null;
    let melhorComLimite = null;
    let menorDistComLimite = 55;
    let melhorGeral = null;
    let menorDistGeral = 55;
    for (const via of viasOSM) {
      if (!via || !Array.isArray(via.coords) || via.coords.length < 2) continue;
      const d = distanciaParaRotaMetros(pos, via.coords);
      if (d < menorDistGeral) {
        menorDistGeral = d;
        melhorGeral = {
          nome: via.nome || '',
          limiteKmh: via.limiteKmh != null ? via.limiteKmh : null,
          distanciaM: d
        };
      }
      if (via.limiteKmh != null && d < menorDistComLimite) {
        menorDistComLimite = d;
        melhorComLimite = {
          nome: via.nome || '',
          limiteKmh: via.limiteKmh,
          distanciaM: d
        };
      }
    }
    if (melhorComLimite && (!melhorGeral || menorDistComLimite <= menorDistGeral + 16)) {
      return melhorComLimite;
    }
    return melhorGeral;
  }

  function obterNomeRuaAtual({ rota, passoIdx, viaOSM } = {}) {
    if (viaOSM && viaOSM.nome && viaOSM.nome.trim()) return viaOSM.nome.trim();
    const passos = (rota && rota.passos) || [];
    if (!passos.length) return '';
    const idx = clamp(Number(passoIdx) || 0, 0, passos.length - 1);
    const candidatos = [];
    if (idx > 0) candidatos.push(passos[idx - 1]);
    candidatos.push(passos[idx]);
    for (const p of candidatos) {
      if (p && p.rua && !/^via sem nome/i.test(p.rua)) return p.rua;
    }
    return '';
  }

  function pontoNoPoligono(lon, lat, anel) {
    let dentro = false;
    for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) {
      const xi = anel[i].lon, yi = anel[i].lat;
      const xj = anel[j].lon, yj = anel[j].lat;
      const inter = ((yi > lat) !== (yj > lat))
        && (lon < (xj - xi) * (lat - yi) / ((yj - yi) || 1e-12) + xi);
      if (inter) dentro = !dentro;
    }
    return dentro;
  }

  // Extrai árvores reais (natural=tree) e distribui árvores simples SOMENTE dentro de parques/áreas verdes reais do OSM
  function extrairArvoresDeParquesOSM(elements, maxArvores) {
    const limite = maxArvores || 72;
    const arvores = [];
    const vistos = new Set();
    const addArvore = (lat, lon, escala) => {
      if (arvores.length >= limite || !numeroValido(lat) || !numeroValido(lon)) return;
      const chave = `${Number(lat).toFixed(4)},${Number(lon).toFixed(4)}`;
      if (vistos.has(chave)) return;
      vistos.add(chave);
      arvores.push({ lat: Number(lat), lon: Number(lon), escala: escala || 1 });
    };

    const lista = Array.isArray(elements) ? elements : [];
    // 1) Primeiro, nós reais de árvores cadastrados no OSM
    for (const el of lista) {
      if (el && el.type === 'node' && el.tags && el.tags.natural === 'tree') {
        addArvore(el.lat, el.lon, 0.9 + ((el.id % 5) * 0.06));
      }
    }
    // 2) Depois, amostra determinística estritamente DENTRO de polígonos reais de parques/bosques/jardins do OSM
    for (const el of lista) {
      if (arvores.length >= limite) break;
      if (!el || el.type !== 'way' || !Array.isArray(el.geometry) || el.geometry.length < 4) continue;
      const t = el.tags || {};
      const ehVerde = ['park', 'garden', 'nature_reserve'].includes(t.leisure)
        || ['forest', 'wood', 'village_green'].includes(t.landuse)
        || t.natural === 'wood';
      if (!ehVerde) continue;

      const anel = el.geometry;
      let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
      for (const pt of anel) {
        if (pt.lat < minLat) minLat = pt.lat;
        if (pt.lat > maxLat) maxLat = pt.lat;
        if (pt.lon < minLon) minLon = pt.lon;
        if (pt.lon > maxLon) maxLon = pt.lon;
      }
      // Passo de ~28m (0.00026 grau) — máx 10 árvores por parque para manter leveza e fidelidade
      const passo = 0.00026;
      let noParque = 0;
      for (let lat = minLat + passo * 0.5; lat < maxLat && noParque < 10 && arvores.length < limite; lat += passo) {
        for (let lon = minLon + passo * 0.5; lon < maxLon && noParque < 10 && arvores.length < limite; lon += passo) {
          // Pequeno deslocamento determinístico para não parecer grade artificial
          const hash = Math.abs(Math.sin(lat * 12989 + lon * 78233));
          const jLat = lat + (hash - 0.5) * passo * 0.45;
          const jLon = lon + (((hash * 17) % 1) - 0.5) * passo * 0.45;
          if (pontoNoPoligono(jLon, jLat, anel)) {
            addArvore(jLat, jLon, 0.85 + (hash % 0.35));
            noParque++;
          }
        }
      }
    }
    return arvores;
  }

  function calcularBBoxRota(coordsGeoJSON, margemGraus) {
    const m = margemGraus != null ? margemGraus : 0.004;
    if (!Array.isArray(coordsGeoJSON) || !coordsGeoJSON.length) return null;
    let s = Infinity, w = Infinity, n = -Infinity, e = -Infinity;
    for (const c of coordsGeoJSON) {
      if (!Array.isArray(c) || c.length < 2) continue;
      if (c[1] < s) s = c[1];
      if (c[1] > n) n = c[1];
      if (c[0] < w) w = c[0];
      if (c[0] > e) e = c[0];
    }
    if (!Number.isFinite(s)) return null;
    // Limita a janela para ~8 km ao redor do centro se a rota for muito longa (mantém Overpass rápido)
    const cLat = (s + n) / 2, cLon = (w + e) / 2;
    const maxSpan = 0.045;
    s = Math.max(s - m, cLat - maxSpan);
    n = Math.min(n + m, cLat + maxSpan);
    w = Math.max(w - m, cLon - maxSpan);
    e = Math.min(e + m, cLon + maxSpan);
    return [Number(s.toFixed(5)), Number(w.toFixed(5)), Number(n.toFixed(5)), Number(e.toFixed(5))];
  }

  function fraseVozInstrucao({ passo, passoIdx, distM, chegou, faladosSet }) {
    if (!passo) return '';
    if (chegou) {
      const k = 'arrive';
      if (faladosSet && faladosSet.has(k)) return '';
      if (faladosSet) faladosSet.add(k);
      return 'Você chegou ao seu destino.';
    }
    let faixa = '';
    let prefixo = '';
    if (distM <= 40) {
      faixa = 'agora';
      prefixo = 'Agora, ';
    } else if (distM <= 120) {
      faixa = '100m';
      prefixo = `Em ${formatarDistanciaCurta(distM)}, `;
    } else if (distM <= 350 && distM >= 220) {
      faixa = '300m';
      prefixo = `Em ${formatarDistanciaCurta(distM)}, `;
    } else {
      return '';
    }
    const chave = `${passoIdx}:${faixa}`;
    if (faladosSet && faladosSet.has(chave)) return '';
    if (faladosSet) faladosSet.add(chave);
    const corpo = passo.texto.charAt(0).toLowerCase() + passo.texto.slice(1);
    return `${prefixo}${corpo}.`;
  }

  return {
    montarLinksNavegacao,
    textoCopiarEndereco,
    haversineMetros,
    calcularBearing,
    distanciaPontoSegmentoMetros,
    distanciaParaRotaMetros,
    projetarPontoNaRota,
    deslocarPontoMetros,
    criarCorredorVisaoCamera,
    calcularVelocidadeRealGPS,
    formatarDistanciaCurta,
    formatarDuracao,
    formatarHoraChegada,
    setaManobra,
    traduzirManobraPT,
    processarPassosOSRM,
    calcularProgressoNavegacao,
    calcularCameraInteligente,
    calcularZoomInteligente,
    interpolarAnguloGraus,
    extrairLimiteVelocidadeOSM,
    encontrarViaAtualOSM,
    obterNomeRuaAtual,
    pontoNoPoligono,
    extrairArvoresDeParquesOSM,
    calcularBBoxRota,
    fraseVozInstrucao
  };
});
