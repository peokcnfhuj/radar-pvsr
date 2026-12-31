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

  // Zoom inteligente: aproxima em curva/manobra e baixa velocidade; afasta em reta e velocidade alta
  function calcularZoomInteligente({ distanciaManobraM, velocidadeKmh, emCurva }) {
    const v = Number.isFinite(velocidadeKmh) ? Math.max(0, velocidadeKmh) : 30;
    const d = Number.isFinite(distanciaManobraM) ? Math.max(0, distanciaManobraM) : 250;

    if (d <= 80) return emCurva ? 18.2 : 17.8;
    if (d <= 180 && emCurva) return 17.6;
    if (v <= 18) return 17.5;
    if (v >= 80 && d > 400) return 15.4;
    if (v >= 60 && d > 300) return 16.0;
    if (d > 500 && !emCurva) return 16.3;
    return 17.0;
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
    formatarDistanciaCurta,
    formatarDuracao,
    formatarHoraChegada,
    setaManobra,
    traduzirManobraPT,
    processarPassosOSRM,
    calcularProgressoNavegacao,
    calcularZoomInteligente,
    fraseVozInstrucao
  };
});
