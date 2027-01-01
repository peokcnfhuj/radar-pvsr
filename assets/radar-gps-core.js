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

    // Calcula ponto à frente (~18m ao longo da rota) para alinhar o carro e a câmera reto na pista à frente mesmo antes de curvas próximas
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

  // Constrói raio estreito estritamente ENTRE a lente da câmera e o carro (nunca na frente nem nos lados da pista)
  // para tornar transparente SOMENTE o prédio que ficar exatamente entre a câmera e o carro tampando a visão
  function criarRaioOclusaoCamera(pos, bearingGraus, camPos) {
    if (!pos || !numeroValido(pos.lat) || !numeroValido(pos.lon)) return null;
    const brg = Number.isFinite(bearingGraus) ? bearingGraus : 0;
    const brgAtras = (brg + 180) % 360;
    const pPerto = deslocarPontoMetros(pos, brgAtras, 6);

    let pFim = null;
    if (camPos && numeroValido(camPos.lat) && numeroValido(camPos.lon)) {
      const distCam = haversineMetros(pos, camPos);
      if (Number.isFinite(distCam) && distCam >= 14 && distCam <= 420) {
        const brgCam = calcularBearing(pos, camPos);
        // Estende 16m atrás da lente da câmera caso a própria lente entre na fachada de um prédio alto
        pFim = deslocarPontoMetros(camPos, brgCam, 16);
      }
    }
    if (!pFim) {
      pFim = deslocarPontoMetros(pos, brgAtras, 150);
    }
    const pMeio = {
      lat: (pPerto.lat + pFim.lat) / 2,
      lon: (pPerto.lon + pFim.lon) / 2
    };
    return {
      type: 'LineString',
      coordinates: [
        [pPerto.lon, pPerto.lat],
        [pMeio.lon, pMeio.lat],
        [pFim.lon, pFim.lat]
      ]
    };
  }

  // Alias de compatibilidade apontando para o raio estreito atrás do carro
  function criarCorredorVisaoCamera(pos, bearingGraus, camPos) {
    return criarRaioOclusaoCamera(pos, bearingGraus, camPos);
  }

  // Passo suave contínuo para unificar movimento do carro 3D e da câmera (60fps fluido sem trancos ou pulos)
  function avancarEstadoSuave(atual, alvo, dtSegundos) {
    if (!alvo) return { ...(atual || {}), settled: true };
    if (!atual) return { ...alvo, settled: true };
    const dt = clamp(Number.isFinite(dtSegundos) ? dtSegundos : 0.016, 0.004, 0.055);
    const fPos = 1 - Math.exp(-3.8 * dt);
    const fAng = 1 - Math.exp(-5.0 * dt);
    const fCam = 1 - Math.exp(-3.0 * dt);

    const dLat = Number(alvo.lat) - Number(atual.lat);
    const dLon = Number(alvo.lon) - Number(atual.lon);
    const distGraus = Math.hypot(dLat, dLon);
    // Salto muito grande (> ~150m): posiciona imediatamente sem atravessar o mapa inteiro
    if (distGraus > 0.0015) {
      return {
        lat: Number(alvo.lat),
        lon: Number(alvo.lon),
        heading: ((Number(alvo.heading) || 0) % 360 + 360) % 360,
        zoom: Number(alvo.zoom),
        pitch: Number(alvo.pitch),
        settled: true
      };
    }

    const proxLat = distGraus < 3e-6 ? Number(alvo.lat) : Number(atual.lat) + dLat * fPos;
    const proxLon = distGraus < 3e-6 ? Number(alvo.lon) : Number(atual.lon) + dLon * fPos;

    const angAtual = ((Number(atual.heading) || 0) % 360 + 360) % 360;
    const angAlvo = ((Number(alvo.heading) || 0) % 360 + 360) % 360;
    const angDiff = Math.abs((((angAlvo - angAtual) + 540) % 360) - 180);
    const proxHeading = angDiff < 0.25 ? angAlvo : interpolarAnguloGraus(angAtual, angAlvo, fAng);

    const dZoom = Number(alvo.zoom) - Number(atual.zoom);
    const proxZoom = Math.abs(dZoom) < 0.006 ? Number(alvo.zoom) : Number(atual.zoom) + dZoom * fCam;

    const dPitch = Number(alvo.pitch) - Number(atual.pitch);
    const proxPitch = Math.abs(dPitch) < 0.06 ? Number(alvo.pitch) : Number(atual.pitch) + dPitch * fCam;

    const settled = Math.hypot(Number(alvo.lat) - proxLat, Number(alvo.lon) - proxLon) < 3e-6
      && Math.abs((((angAlvo - proxHeading) + 540) % 360) - 180) < 0.25
      && Math.abs(Number(alvo.zoom) - proxZoom) < 0.006
      && Math.abs(Number(alvo.pitch) - proxPitch) < 0.06;

    return {
      lat: proxLat,
      lon: proxLon,
      heading: proxHeading,
      zoom: proxZoom,
      pitch: proxPitch,
      settled
    };
  }

  // Calcula duração ideal do ease linear da câmera com base no intervalo real entre leituras GPS (evita frear e pular)
  function calcularDuracaoCameraSuave(dtSegundos, distMetros) {
    if (Number.isFinite(distMetros) && distMetros > 160) return 450;
    if (Number.isFinite(dtSegundos) && dtSegundos >= 0.3 && dtSegundos <= 4.0) {
      return Math.round(clamp(dtSegundos * 1080, 650, 1450));
    }
    return 1050;
  }

  // Classifica uma edificação real do OSM em 'casa' (telhado inclinado), 'comercio' (vitrine + toldo) ou 'predio' (torre com janelas e laje)
  function classificarEdificacaoOSM(tags, alturaM, areaM2) {
    const t = tags || {};
    const b = String(t.building || '').toLowerCase();
    const temComercio = !!(t.shop || t.amenity || t.tourism || /^(retail|commercial|supermarket|kiosk|shop|store|service|hotel|motel)$/i.test(b));
    if (temComercio && (!Number.isFinite(alturaM) || alturaM <= 14)) {
      return 'comercio';
    }
    if (/^(house|detached|semidetached_house|terrace|bungalow|villa|cabin|farm|chalet|shed|garage)$/i.test(b)) {
      return 'casa';
    }
    if (/^(apartments|office|tower|skyscraper|hospital|university|hotel|dormitory|public|civic)$/i.test(b)) {
      return 'predio';
    }
    if (Number.isFinite(alturaM) && alturaM >= 10.5) return 'predio';
    if (Number.isFinite(areaM2) && areaM2 <= 210 && (!Number.isFinite(alturaM) || alturaM <= 8.5)) {
      return 'casa';
    }
    if (temComercio) return 'predio';
    return (Number.isFinite(alturaM) && alturaM <= 7.8) ? 'casa' : 'predio';
  }

  // Converte elementos reais do Overpass/OSM (way["building"] + node["shop"/"amenity"]) em especificações arquitetônicas 3D leves
  // (posição real, largura, profundidade, altura, rotação alinhada à maior aresta, tipo: casa/comercio/predio e cor determinística).
  function extrairEdificacoes3DOSM(elements, centro, maxItens) {
    const limite = maxItens || 150;
    const lista = Array.isArray(elements) ? elements : [];
    const lat0 = (centro && numeroValido(centro.lat)) ? Number(centro.lat) : -23.55;
    const kx = R_TERRA_M * Math.cos(lat0 * Math.PI / 180) * Math.PI / 180;
    const ky = R_TERRA_M * Math.PI / 180;

    const itens = [];
    const ocupados = []; // [{lat, lon, r}] para não duplicar nó de loja sobre polígono já existente

    // 1) Primeiro, polígonos reais de way["building"]
    for (const el of lista) {
      if (itens.length >= limite) break;
      if (!el || el.type !== 'way' || !el.tags || !el.tags.building || !Array.isArray(el.geometry) || el.geometry.length < 3) continue;
      const pts = [];
      for (const pt of el.geometry) {
        if (numeroValido(pt.lon) && numeroValido(pt.lat)) pts.push(pt);
      }
      if (pts.length < 3) continue;

      let cLat = 0, cLon = 0;
      const nUnico = (pts[0].lat === pts[pts.length - 1].lat && pts[0].lon === pts[pts.length - 1].lon) ? pts.length - 1 : pts.length;
      if (nUnico < 3) continue;
      for (let i = 0; i < nUnico; i++) {
        cLat += Number(pts[i].lat);
        cLon += Number(pts[i].lon);
      }
      cLat /= nUnico;
      cLon /= nUnico;

      // Encontra orientação da aresta mais longa para alinhar o prédio/casa exatamente à rua real
      let melhorAng = 0;
      let maiorAresta2 = 0;
      const locais = [];
      for (let i = 0; i < nUnico; i++) {
        locais.push({
          x: (Number(pts[i].lon) - cLon) * kx,
          y: (Number(pts[i].lat) - cLat) * ky
        });
      }
      for (let i = 0; i < nUnico; i++) {
        const a = locais[i];
        const b = locais[(i + 1) % nUnico];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d2 = dx * dx + dy * dy;
        if (d2 > maiorAresta2) {
          maiorAresta2 = d2;
          melhorAng = Math.atan2(dy, dx);
        }
      }

      // Bounding box orientada (OBB) em metros
      const cosA = Math.cos(-melhorAng);
      const sinA = Math.sin(-melhorAng);
      let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
      for (const p of locais) {
        const u = p.x * cosA - p.y * sinA;
        const v = p.x * sinA + p.y * cosA;
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      }
      const largura = clamp((maxU - minU) * 0.86, 4.5, 28);
      const profundidade = clamp((maxV - minV) * 0.86, 4.5, 24);
      const areaM2 = largura * profundidade;

      const t = el.tags;
      const alturaTag = parseFloat(String(t.height || '').replace(',', '.'));
      const andaresTag = parseFloat(String(t['building:levels'] || '').replace(',', '.'));
      const hash = Math.abs(Math.sin((el.id || 1) * 12.9898 + cLat * 782.33));
      let altura = 6.2;
      if (Number.isFinite(alturaTag) && alturaTag >= 2.8 && alturaTag <= 240) {
        altura = alturaTag;
      } else if (Number.isFinite(andaresTag) && andaresTag >= 1 && andaresTag <= 70) {
        altura = andaresTag * 3.2;
      } else if (/^(house|detached|semidetached_house|bungalow|villa|shed|garage)$/i.test(String(t.building))) {
        altura = 4.6 + (hash % 1) * 2.0;
      } else if (/^(retail|commercial|supermarket|shop)$/i.test(String(t.building)) || t.shop || t.amenity) {
        altura = 5.4 + (hash % 1) * 3.5;
      } else if (/^(apartments|office|hotel|hospital)$/i.test(String(t.building))) {
        altura = 14 + (hash % 1) * 16;
      } else {
        // Variação orgânica baseada na área real do lote (lotes compactos = casas/sobrados; lotes grandes = prédios)
        altura = areaM2 > 420 ? (12 + (hash % 1) * 14) : (areaM2 > 220 ? (7.2 + (hash % 1) * 4.2) : (4.8 + (hash % 1) * 2.6));
      }

      const tipo = classificarEdificacaoOSM(t, altura, areaM2);
      const raio = Math.max(largura, profundidade) * 0.52;
      ocupados.push({ lat: cLat, lon: cLon, r: raio });
      itens.push({
        id: `w:${el.id || itens.length}`,
        lat: cLat,
        lon: cLon,
        largura: Number(largura.toFixed(1)),
        profundidade: Number(profundidade.toFixed(1)),
        altura: Number(clamp(altura, 3.8, 28).toFixed(1)),
        rotRad: Number(melhorAng.toFixed(3)),
        tipo,
        semente: Math.floor(hash * 10000)
      });
    }

    // 2) Estabelecimentos reais mapeados como ponto no OSM (shop/amenity/tourism) que não caem dentro de um way["building"] já listado
    for (const el of lista) {
      if (itens.length >= limite) break;
      if (!el || el.type !== 'node' || !el.tags || !numeroValido(el.lat) || !numeroValido(el.lon)) continue;
      const t = el.tags;
      if (!t.shop && !t.amenity && !t.tourism && !t.office) continue;
      // Ignora mobiliário urbano (lixeiras, bancos, caixas eletrônicos, estacionamentos abertos)
      if (/^(bench|waste_basket|parking|parking_space|bicycle_parking|atm|post_box|drinking_water|toilets|fountain|vending_machine|recycling)$/i.test(String(t.amenity || ''))) continue;

      const lat = Number(el.lat), lon = Number(el.lon);
      let dentroExistente = false;
      for (const oc of ocupados) {
        const dx = (lon - oc.lon) * kx;
        const dy = (lat - oc.lat) * ky;
        if (dx * dx + dy * dy < (oc.r + 6) * (oc.r + 6)) {
          dentroExistente = true;
          break;
        }
      }
      if (dentroExistente) continue;

      const hash = Math.abs(Math.sin((el.id || 1) * 43.17 + lat * 913.7));
      const ehHotelOuEscritorio = !!(t.office || /^(hotel|motel|hospital|bank|clinic)$/i.test(String(t.tourism || t.amenity || '')));
      const largura = ehHotelOuEscritorio ? (12 + (hash % 1) * 6) : (8.5 + (hash % 1) * 5.5);
      const profundidade = ehHotelOuEscritorio ? (10 + ((hash * 7) % 1) * 5) : (7.5 + ((hash * 7) % 1) * 4);
      const altura = ehHotelOuEscritorio ? (11 + (hash % 1) * 10) : (5.2 + (hash % 1) * 2.8);
      ocupados.push({ lat, lon, r: Math.max(largura, profundidade) * 0.5 });
      itens.push({
        id: `n:${el.id || itens.length}`,
        lat,
        lon,
        largura: Number(largura.toFixed(1)),
        profundidade: Number(profundidade.toFixed(1)),
        altura: Number(altura.toFixed(1)),
        rotRad: Number((((hash * 3.14) % 1.57) - 0.78).toFixed(3)),
        tipo: ehHotelOuEscritorio ? 'predio' : 'comercio',
        semente: Math.floor(hash * 10000)
      });
    }

    // Ordena por proximidade ao centro (prioridade de renderização ao redor do carro)
    if (centro && numeroValido(centro.lat) && numeroValido(centro.lon)) {
      itens.sort((a, b) => {
        const da = (a.lat - centro.lat) ** 2 + (a.lon - centro.lon) ** 2;
        const db = (b.lat - centro.lat) ** 2 + (b.lon - centro.lon) ** 2;
        return da - db;
      });
    }
    return itens.slice(0, limite);
  }

  // Teste geométrico ultra-rápido (0.01ms): retorna true SOMENTE se o prédio estiver estritamente atrás do carro entre a lente da câmera e o veículo (nunca esconde lojas laterais!)
  function estaNoConeCameraCarro(predioXY, carroXY, cameraXY, raioPrd) {
    if (!predioXY || !carroXY || !cameraXY) return false;
    const r = Number.isFinite(raioPrd) ? Math.min(24, raioPrd * 1.05) : 7.0;
    // Só esconde por proximidade direta se realmente invadir o corpo do carro (nunca esconde lojas na calçada a 12m do lado!)
    if (Math.hypot(predioXY.x - carroXY.x, predioXY.z - carroXY.z) <= (r + 2.4)) return true;

    const vx = carroXY.x - cameraXY.x;
    const vz = carroXY.z - cameraXY.z;
    const len2 = vx * vx + vz * vz;
    if (len2 < 16) return false;
    const len = Math.sqrt(len2);
    const px = predioXY.x - cameraXY.x;
    const pz = predioXY.z - cameraXY.z;
    // Projeção escalar ao longo do segmento câmera -> carro (t = 0 na lente, t = 1 no carro)
    const t = (px * vx + pz * vz) / len2;
    // Estritamente atrás do carro (-24m atrás da lente até 2.2m antes do carro): preserva 100% da cidade nos dois lados e à frente!
    const tMin = -24 / len;
    const tMax = Math.max(0.15, (len - 2.2) / len);
    if (t < tMin || t > tMax) return false;

    const projX = cameraXY.x + clamp(t, 0, 1) * vx;
    const projZ = cameraXY.z + clamp(t, 0, 1) * vz;
    const distLateral = Math.hypot(predioXY.x - projX, predioXY.z - projZ);
    // Se um prédio alto envolver diretamente a lente da câmera atrás do carro, limpa imediatamente
    if (t <= 0.58 && Math.hypot(px, pz) <= 20 + r) return true;
    // Cone estreito junto ao carro (~4.8m) abrindo até ~15m junto à lente da câmera
    const margemCone = lerp(15, 4.8, clamp(t, 0, 1));
    return distLateral <= (margemCone + r * 0.85);
  }

  // Gera posições reais de postes de iluminação ao longo da calçada da rota ao redor do carro (alternando lados)
  function gerarPostesAoLongoDaRota(coordsGeoJSON, maxPostes, centro) {
    const limite = maxPostes || 36;
    if (!Array.isArray(coordsGeoJSON) || coordsGeoJSON.length < 2) return [];
    const postes = [];
    let acumulado = 18;
    let lado = 1;
    for (let i = 0; i < coordsGeoJSON.length - 1 && postes.length < limite; i++) {
      const a = { lon: coordsGeoJSON[i][0], lat: coordsGeoJSON[i][1] };
      const b = { lon: coordsGeoJSON[i + 1][0], lat: coordsGeoJSON[i + 1][1] };
      const segM = haversineMetros(a, b);
      if (!Number.isFinite(segM) || segM < 2) continue;
      const brg = calcularBearing(a, b);
      let cursor = acumulado;
      while (cursor <= segM && postes.length < limite) {
        const frac = cursor / segM;
        const base = {
          lat: a.lat + (b.lat - a.lat) * frac,
          lon: a.lon + (b.lon - a.lon) * frac
        };
        if (!centro || haversineMetros(centro, base) <= 380) {
          const brgCalcada = (brg + (lado > 0 ? 90 : 270)) % 360;
          const pt = deslocarPontoMetros(base, brgCalcada, 6.0);
          postes.push({
            lat: pt.lat,
            lon: pt.lon,
            bearing: (brg + (lado > 0 ? 270 : 90)) % 360
          });
        }
        lado = -lado;
        cursor += 42;
      }
      acumulado = cursor - segM;
    }
    return postes;
  }

  // Subdivide segmentos longos da rota (máx passoMaxM, padrão 12m) mantendo 100% do traçado real,
  // evitando triângulos gigantes cruzando o plano próximo da câmera (zera qualquer espigão azul no zoom in!)
  function subdividirRotaMetros(coordsGeoJSON, passoMaxM) {
    const passo = Math.max(4, Number(passoMaxM) || 12);
    if (!Array.isArray(coordsGeoJSON) || coordsGeoJSON.length < 2) return coordsGeoJSON || [];
    const out = [coordsGeoJSON[0]];
    for (let i = 0; i < coordsGeoJSON.length - 1; i++) {
      const a = coordsGeoJSON[i];
      const b = coordsGeoJSON[i + 1];
      if (!Array.isArray(a) || !Array.isArray(b) || a.length < 2 || b.length < 2) continue;
      const dist = haversineMetros({ lon: a[0], lat: a[1] }, { lon: b[0], lat: b[1] });
      if (Number.isFinite(dist) && dist > passo) {
        const divisoes = Math.min(80, Math.ceil(dist / passo));
        for (let k = 1; k < divisoes; k++) {
          const f = k / divisoes;
          out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
        }
      }
      out.push(b);
    }
    return out;
  }

  // Escala proporcional do carro 3D para manter tamanho GRANDE e constante em qualquer zoom e proporção de tela (celular retrato ou desktop 1920x959)
  function calcularEscalaCarro3D(zoom, larguraPx, alturaPx) {
    const z = Number.isFinite(zoom) ? zoom : 19.8;
    const aspect = (Number.isFinite(larguraPx) && Number.isFinite(alturaPx) && alturaPx > 0)
      ? (larguraPx / alturaPx)
      : 0.7;
    const widescreen = clamp((aspect - 1.0) / 1.35, 0, 1);
    const refZ = 19.65 + widescreen * 0.95;
    const mult = 2.68 + widescreen * 0.62;
    return Number(clamp(Math.pow(2, refZ - z) * mult, 1.35, 8.2).toFixed(3));
  }

  // Suaviza vértices de curvas fechadas em coordenadas locais (metros) com arco contínuo,
  // mantendo largura da pista e da faixa azul 100% uniforme ("gorda") sem afinar nem dobrar em curvas e esquinas
  function suavizarCurvasRotaLocal(pts, raioM) {
    if (!Array.isArray(pts) || pts.length < 3) return Array.isArray(pts) ? pts.slice() : [];
    const raio = Math.max(3, Number(raioM) || 7.0);

    // 1) Remove micro-vértices redundantes (< 2.4m) que causam dobra na fita larga
    const limpos = [pts[0]];
    for (let i = 1; i < pts.length - 1; i++) {
      const prev = limpos[limpos.length - 1];
      if (Math.hypot(pts[i].x - prev.x, pts[i].z - prev.z) >= 2.4) {
        limpos.push(pts[i]);
      }
    }
    const ultimo = pts[pts.length - 1];
    if (Math.hypot(ultimo.x - limpos[limpos.length - 1].x, ultimo.z - limpos[limpos.length - 1].z) >= 0.4) {
      limpos.push(ultimo);
    }
    if (limpos.length < 3) return limpos;

    // 2) Insere arco suave (Bézier quadrática) em curvas >= 20° para largura viária constante em toda esquina
    const out = [limpos[0]];
    for (let i = 1; i < limpos.length - 1; i++) {
      const pPrev = limpos[i - 1];
      const p = limpos[i];
      const pNext = limpos[i + 1];
      const d1 = Math.hypot(p.x - pPrev.x, p.z - pPrev.z);
      const d2 = Math.hypot(pNext.x - p.x, pNext.z - p.z);
      if (d1 < 1.5 || d2 < 1.5) {
        out.push(p);
        continue;
      }
      const u1x = (p.x - pPrev.x) / d1, u1z = (p.z - pPrev.z) / d1;
      const u2x = (pNext.x - p.x) / d2, u2z = (pNext.z - p.z) / d2;
      const dot = clamp(u1x * u2x + u1z * u2z, -1, 1);
      const ang = Math.acos(dot); // 0 = reto, PI/2 = 90 graus
      if (ang < 0.34 || ang > 2.82) {
        out.push(p);
        continue;
      }
      const recuo = Math.min(raio * Math.tan(ang * 0.5), d1 * 0.42, d2 * 0.42, 13.5);
      if (recuo < 1.2) {
        out.push(p);
        continue;
      }
      const pIn = { x: p.x - u1x * recuo, z: p.z - u1z * recuo };
      const pOut = { x: p.x + u2x * recuo, z: p.z + u2z * recuo };
      const passosArco = ang > 0.9 ? 5 : 3;
      for (let k = 0; k <= passosArco; k++) {
        const t = k / passosArco;
        const omt = 1 - t;
        out.push({
          x: omt * omt * pIn.x + 2 * omt * t * p.x + t * t * pOut.x,
          z: omt * omt * pIn.z + 2 * omt * t * p.z + t * t * pOut.z
        });
      }
    }
    out.push(limpos[limpos.length - 1]);
    return out;
  }

  // Raio diagonal conservador da edificação (incluindo calçada/jardim) para garantir ZERO invasão no leito viário
  function calcularRaioConservadorEdificacao(ed) {
    const larg = Number(ed && ed.largura) || 10;
    const prof = Number(ed && ed.profundidade) || 9;
    const mult = (ed && ed.tipo === 'casa') ? 1.14 : 1.10;
    return Math.hypot(larg, prof) * 0.5 * mult;
  }

  // Índice espacial rápido (em metros locais) de TODOS os segmentos da rota + vias reais próximas + extensões de cruzamentos
  // para validar colisão de qualquer prédio/casa/árvore/poste em < 0.01ms e impedir 100% qualquer objeto no meio da rua!
  function construirIndiceSegmentosVias(viasProximas, coordsRota, centro, raioMaxM) {
    const raioMax = Number.isFinite(raioMaxM) ? raioMaxM : 680;
    if (!centro || !numeroValido(centro.lat) || !numeroValido(centro.lon)) {
      return { refLat: 0, refLon: 0, kx: 111320, ky: 111320, segs: [] };
    }
    const refLat = Number(centro.lat);
    const refLon = Number(centro.lon);
    const kx = 111320 * Math.cos(refLat * Math.PI / 180);
    const ky = 111320;
    const segs = [];

    const addSeg = (ax, ay, bx, by, halfW, ehRota) => {
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy;
      if (len2 < 0.25) return;
      const minX = ax < bx ? ax : bx;
      const maxX = ax > bx ? ax : bx;
      const minY = ay < by ? ay : by;
      const maxY = ay > by ? ay : by;
      if (maxX < -raioMax || minX > raioMax || maxY < -raioMax || minY > raioMax) return;
      segs.push({ ax, ay, bx, by, dx, dy, len2, minX, maxX, minY, maxY, halfW, ehRota: !!ehRota });
    };

    // 1) Segmentos da rota real + extensão atrás do início (120m) + proteção reta de cruzamentos em curvas >= 30°
    if (Array.isArray(coordsRota) && coordsRota.length >= 2) {
      const rotaLocal = [];
      for (const c of coordsRota) {
        if (!Array.isArray(c) || c.length < 2) continue;
        rotaLocal.push({ x: (Number(c[0]) - refLon) * kx, y: (Number(c[1]) - refLat) * ky });
      }
      if (rotaLocal.length >= 2) {
        const d0x = rotaLocal[1].x - rotaLocal[0].x;
        const d0y = rotaLocal[1].y - rotaLocal[0].y;
        const d0L = Math.hypot(d0x, d0y);
        if (d0L > 0.1) {
          addSeg(
            rotaLocal[0].x - (d0x / d0L) * 120,
            rotaLocal[0].y - (d0y / d0L) * 120,
            rotaLocal[0].x,
            rotaLocal[0].y,
            8.2,
            true
          );
        }
        for (let i = 0; i < rotaLocal.length - 1; i++) {
          addSeg(rotaLocal[i].x, rotaLocal[i].y, rotaLocal[i + 1].x, rotaLocal[i + 1].y, 8.2, true);
          // Em curvas/esquinas (>= 30°), protege também a continuação em frente do cruzamento (45m) para a rua NUNCA parecer sem saída!
          if (i > 0) {
            const p0 = rotaLocal[i - 1], p1 = rotaLocal[i], p2 = rotaLocal[i + 1];
            const l1 = Math.hypot(p1.x - p0.x, p1.y - p0.y);
            const l2 = Math.hypot(p2.x - p1.x, p2.y - p1.y);
            if (l1 > 4 && l2 > 4) {
              const u1x = (p1.x - p0.x) / l1, u1y = (p1.y - p0.y) / l1;
              const u2x = (p2.x - p1.x) / l2, u2y = (p2.y - p1.y) / l2;
              if (u1x * u2x + u1y * u2y < 0.86) {
                addSeg(p1.x, p1.y, p1.x + u1x * 46, p1.y + u1y * 46, 7.2, false);
                addSeg(p1.x, p1.y, p1.x - u2x * 36, p1.y - u2y * 36, 7.2, false);
              }
            }
          }
        }
      }
    }

    // 2) Todas as vias reais do mapa vetorial (suporta [{coords, halfW}] ou legado [[lon, lat], ...])
    for (const via of (Array.isArray(viasProximas) ? viasProximas : [])) {
      if (!via) continue;
      const coords = Array.isArray(via) ? via : via.coords;
      const halfW = (!Array.isArray(via) && Number.isFinite(via.halfW)) ? via.halfW : 6.6;
      if (!Array.isArray(coords) || coords.length < 2) continue;
      for (let i = 0; i < coords.length - 1; i++) {
        const a = coords[i], b = coords[i + 1];
        if (!Array.isArray(a) || !Array.isArray(b) || a.length < 2 || b.length < 2) continue;
        addSeg(
          (Number(a[0]) - refLon) * kx,
          (Number(a[1]) - refLat) * ky,
          (Number(b[0]) - refLon) * kx,
          (Number(b[1]) - refLat) * ky,
          halfW,
          false
        );
      }
    }

    return { refLat, refLon, kx, ky, segs };
  }

  // Retorna true se o ponto + raioObjM invadir ou encostar no leito de qualquer rua ou rota no índice
  function pontoColideComVias(pt, raioObjM, indice, folgaExtraM) {
    if (!pt || !indice || !indice.segs || !indice.segs.length) return false;
    const x = (Number(pt.lon) - indice.refLon) * indice.kx;
    const y = (Number(pt.lat) - indice.refLat) * indice.ky;
    const extra = Number.isFinite(folgaExtraM) ? folgaExtraM : 2.2;
    for (let i = 0; i < indice.segs.length; i++) {
      const s = indice.segs[i];
      const lim = s.halfW + raioObjM + extra;
      if (x < s.minX - lim || x > s.maxX + lim || y < s.minY - lim || y > s.maxY + lim) continue;
      const t = Math.max(0, Math.min(1, ((x - s.ax) * s.dx + (y - s.ay) * s.dy) / s.len2));
      const px = s.ax + t * s.dx - x;
      const py = s.ay + t * s.dy - y;
      if (px * px + py * py < lim * lim) return true;
    }
    return false;
  }

  // Filtra edificações reais (OSM/tiles) descartando qualquer uma que invada o leito viário ou a rota
  function filtrarEdificacoesForaDasVias(edificacoes, indice) {
    if (!Array.isArray(edificacoes) || !edificacoes.length) return [];
    if (!indice || !indice.segs || !indice.segs.length) return edificacoes;
    const out = [];
    for (const ed of edificacoes) {
      if (!ed || !numeroValido(ed.lat) || !numeroValido(ed.lon)) continue;
      const raio = calcularRaioConservadorEdificacao(ed);
      if (!pontoColideComVias(ed, raio, indice, 1.4)) {
        out.push(ed);
      }
    }
    return out;
  }

  // Preenche visualmente o entorno urbano em TODO o campo visível (0..520m: perto + médio alcance) sem nomes/endereços inventados,
  // validando rigorosamente distância contra a rota e TODAS as vias reais (ZERO prédios/casas/árvores no meio da rua!)
  function gerarCenarioCorredorRota3D({ coordsRota, centro, headingAtual, reaisExistentes, viasProximas, maxEdificacoes, maxArvores, indiceVias } = {}) {
    if (!Array.isArray(coordsRota) || coordsRota.length < 2 || !centro || !numeroValido(centro.lat) || !numeroValido(centro.lon)) {
      return { edificacoes: [], arvores: [] };
    }
    const limEd = maxEdificacoes || 340;
    const limPerto = Math.round(limEd * 0.42);
    const limArv = maxArvores || 96;
    const refLat = Number(centro.lat);
    const refLon = Number(centro.lon);
    const kx = 111320 * Math.cos(refLat * Math.PI / 180);
    const ky = 111320;

    const indice = indiceVias || construirIndiceSegmentosVias(viasProximas, coordsRota, centro, 680);

    // Lista de ocupação inicial com todas as edificações reais válidas (em metros locais para colisão O(1) super leve)
    const ocupados = [];
    for (const r of (Array.isArray(reaisExistentes) ? reaisExistentes : [])) {
      if (!r || !numeroValido(r.lat) || !numeroValido(r.lon)) continue;
      ocupados.push({
        x: (Number(r.lon) - refLon) * kx,
        y: (Number(r.lat) - refLat) * ky,
        r: calcularRaioConservadorEdificacao(r)
      });
    }

    const colideOcupado = (x, y, raio, espacamento) => {
      const gap = espacamento != null ? espacamento : 2.2;
      for (let i = 0; i < ocupados.length; i++) {
        const oc = ocupados[i];
        const minD = oc.r + raio + gap;
        const dx = x - oc.x;
        if (dx > minD || dx < -minD) continue;
        const dy = y - oc.y;
        if (dy > minD || dy < -minD) continue;
        if (dx * dx + dy * dy < minD * minD) return true;
      }
      return false;
    };

    const edificacoes = [];
    const arvores = [];

    // Estende 4 passos atrás do início da rota (até 60m atrás) para manter os dois lados cheios até a borda inferior da tela
    const subBase = subdividirRotaMetros(coordsRota, 15.0);
    const p0 = { lon: subBase[0][0], lat: subBase[0][1] };
    const pLook = subBase[Math.min(2, subBase.length - 1)];
    const brgIni = calcularBearing(p0, { lon: pLook[0], lat: pLook[1] });
    const brgTras = (brgIni + 180) % 360;
    const subCoords = [
      deslocarPontoMetros(p0, brgTras, 56),
      deslocarPontoMetros(p0, brgTras, 42),
      deslocarPontoMetros(p0, brgTras, 28),
      deslocarPontoMetros(p0, brgTras, 14)
    ].map(p => [p.lon, p.lat]).concat(subBase);

    const tentarAdicionar = ({ id, pt, largura, profundidade, altura, rotRad, tipo, semente, folgaVia, espacamento }) => {
      if (edificacoes.length >= limEd) return false;
      const raio = calcularRaioConservadorEdificacao({ largura, profundidade, tipo });
      if (pontoColideComVias(pt, raio, indice, folgaVia != null ? folgaVia : 2.4)) return false;
      const x = (pt.lon - refLon) * kx;
      const y = (pt.lat - refLat) * ky;
      if (colideOcupado(x, y, raio, espacamento)) return false;
      ocupados.push({ x, y, r: raio });
      edificacoes.push({
        id,
        lat: pt.lat,
        lon: pt.lon,
        largura: Number(largura.toFixed(1)),
        profundidade: Number(profundidade.toFixed(1)),
        altura: Number(altura.toFixed(1)),
        rotRad: Number(rotRad.toFixed(3)),
        tipo,
        semente,
        corredor: true
      });
      return true;
    };

    // 1) ANEL PRÓXIMO AO LONGO DA ROTA (0..260m): lojas com vitrine/toldo e casas na fileira 1 (avenida aberta e legível!), prédios coloridos e casas nas fileiras 2 e 3
    const passos = [];
    for (let i = 0; i < subCoords.length - 1; i++) {
      const a = { lon: subCoords[i][0], lat: subCoords[i][1] };
      const b = { lon: subCoords[i + 1][0], lat: subCoords[i + 1][1] };
      const dxC = (a.lon - refLon) * kx;
      const dyC = (a.lat - refLat) * ky;
      const distCentro = Math.hypot(dxC, dyC);
      if (!Number.isFinite(distCentro) || distCentro > 480) continue;
      if (Math.hypot((b.lon - a.lon) * kx, (b.lat - a.lat) * ky) < 2) continue;
      passos.push({ idx: i, a, brg: calcularBearing(a, b), distCentro, atras: i < 4 });
    }
    passos.sort((pA, pB) => pA.distCentro - pB.distCentro);

    for (const p of passos) {
      if (edificacoes.length >= limPerto) break;
      const { idx: passoIdx, a, brg, atras, distCentro } = p;
      const passoDist = distCentro > 220 ? 2 : 1;
      if (passoIdx % passoDist !== 0) continue;
      for (const lado of [-1, 1]) {
        const hash = Math.abs(Math.sin(Math.round(a.lat * 10000) * 12.9898 + Math.round(a.lon * 10000) * 78.233 + lado * 37.17));
        const brgPerp = (brg + (lado > 0 ? 90 : 270)) % 360;
        const brgParaRua = (brgPerp + 180) % 360;
        const rotFrenteRua = Math.PI - (brgParaRua * Math.PI) / 180;

        // Árvore 3D na calçada dos dois lados (estritamente fora do asfalto e de cruzamentos)
        if (arvores.length < limArv && distCentro < 240 && ((passoIdx + (lado > 0 ? 1 : 0)) % 2 === 0)) {
          const ptArv = deslocarPontoMetros(a, brgPerp, 9.2 + (hash % 1) * 1.1);
          if (!pontoColideComVias(ptArv, 1.5, indice, 0.8)) {
            arvores.push({
              lat: ptArv.lat,
              lon: ptArv.lon,
              escala: Number((0.84 + (hash % 0.24)).toFixed(2))
            });
          }
        }

        // Fileira 1 junto ao quarteirão (~17m do eixo da via): só casas com telhado e comércios baixos com vitrine/toldo (nunca parede gigante sufocando a pista!)
        const rTipo = (hash * 13.7) % 1;
        const tipo = rTipo < 0.48 ? 'comercio' : 'casa';
        const largura = tipo === 'comercio' ? (9.8 + (hash % 1) * 2.6) : (9.0 + (hash % 1) * 2.4);
        const profundidade = tipo === 'comercio' ? (7.6 + ((hash * 7) % 1) * 1.8) : (7.4 + ((hash * 7) % 1) * 1.8);
        const altura = tipo === 'comercio' ? (5.4 + ((hash * 11) % 1) * 2.2) : (4.8 + ((hash * 11) % 1) * 2.0);
        const offset1 = 12.6 + profundidade * 0.55 + (hash % 1) * 1.4;
        const pt1 = deslocarPontoMetros(a, brgPerp, offset1);
        tentarAdicionar({
          id: `c1:${passoIdx}:${lado}`,
          pt: pt1,
          largura,
          profundidade,
          altura,
          rotRad: rotFrenteRua,
          tipo,
          semente: Math.floor(hash * 10000),
          folgaVia: 2.2,
          espacamento: 2.6
        });

        // Fileira 2 (~34m do eixo): mistura viva de prédios com janelas e casas com telhado
        if (edificacoes.length < limPerto) {
          const h2 = Math.abs(Math.sin(hash * 91.7 + lado * 11.3));
          const tipo2 = h2 < 0.44 ? 'casa' : (h2 < 0.56 ? 'comercio' : 'predio');
          const larg2 = tipo2 === 'predio' ? (11.6 + (h2 % 1) * 3.2) : (9.2 + (h2 % 1) * 2.4);
          const prof2 = tipo2 === 'predio' ? (9.4 + (h2 % 1) * 2.2) : (7.6 + (h2 % 1) * 1.8);
          const alt2 = tipo2 === 'predio' ? (12.8 + (h2 % 1) * 9.5) : (5.0 + (h2 % 1) * 2.1);
          const pt2 = deslocarPontoMetros(a, brgPerp, offset1 + 17.5 + (h2 % 1) * 3.2);
          tentarAdicionar({
            id: `c2:${passoIdx}:${lado}`,
            pt: pt2,
            largura: larg2,
            profundidade: prof2,
            altura: alt2,
            rotRad: rotFrenteRua,
            tipo: tipo2,
            semente: Math.floor(h2 * 10000),
            folgaVia: 2.4,
            espacamento: 3.0
          });
        }

        // Fileira 3 (~56m do eixo): profundidade lateral rica dos dois lados
        if (edificacoes.length < limPerto && !atras && distCentro < 240) {
          const h3 = Math.abs(Math.sin(hash * 173.3 + lado * 29.1));
          const tipo3 = h3 < 0.40 ? 'casa' : 'predio';
          const larg3 = tipo3 === 'predio' ? (12.8 + (h3 % 1) * 3.8) : (9.6 + (h3 % 1) * 2.4);
          const prof3 = tipo3 === 'predio' ? (10.0 + (h3 % 1) * 2.6) : (7.8 + (h3 % 1) * 2.0);
          const alt3 = tipo3 === 'predio' ? (14.5 + (h3 % 1) * 11.0) : (5.2 + (h3 % 1) * 2.0);
          const pt3 = deslocarPontoMetros(a, brgPerp, offset1 + 37.5 + (h3 % 1) * 5.0);
          tentarAdicionar({
            id: `c3:${passoIdx}:${lado}`,
            pt: pt3,
            largura: larg3,
            profundidade: prof3,
            altura: alt3,
            rotRad: rotFrenteRua,
            tipo: tipo3,
            semente: Math.floor(h3 * 10000),
            folgaVia: 2.6,
            espacamento: 3.4
          });
        }
      }
    }

    // 2) ANEL DE MÉDIO ALCANCE EM TODO O ENTORNO VISÍVEL (28..488m à frente e laterais ±270m):
    // preenche quarteirões visíveis dos dois lados e ao fundo com prédios coloridos com janelas e casas com telhado, 100% fora das ruas!
    const brgVisao = Number.isFinite(headingAtual) ? headingAtual : brgIni;
    const radVis = (brgVisao * Math.PI) / 180;
    const fwdE = Math.sin(radVis), fwdN = Math.cos(radVis);
    const rightE = Math.cos(radVis), rightN = -Math.sin(radVis);
    const rotBaseVis = Math.PI - radVis;

    const faixasFrente = [28, 56, 86, 118, 152, 188, 228, 272, 320, 372, 428, 488];
    const ajustesQuarteirao = [0, 8.5, -8.5];
    for (let fi = 0; fi < faixasFrente.length && edificacoes.length < limEd; fi++) {
      const distF = faixasFrente[fi];
      const latMax = distF < 130 ? 115 : (distF < 260 ? 195 : 275);
      const passoLat = distF < 200 ? 22 : (distF < 340 ? 28 : 34);
      for (let latOff = -latMax; latOff <= latMax && edificacoes.length < limEd; latOff += passoLat) {
        const h = Math.abs(Math.sin(distF * 17.31 + latOff * 43.19 + Math.round(refLat * 200) * 11.7));
        const jF = (h - 0.5) * 9;
        const jL = (((h * 19.3) % 1) - 0.5) * 9;

        const rT = (h * 7.13) % 1;
        const tipo = rT < 0.44 ? 'casa' : (rT < 0.56 ? 'comercio' : 'predio');
        const largura = tipo === 'predio' ? (12.8 + (h % 1) * 4.8) : (9.8 + (h % 1) * 2.6);
        const profundidade = tipo === 'predio' ? (10.2 + ((h * 5) % 1) * 3.2) : (8.0 + ((h * 5) % 1) * 2.0);
        const altura = tipo === 'predio' ? (13.8 + ((h * 11) % 1) * 14.2) : (5.2 + ((h * 11) % 1) * 2.4);
        const rot = rotBaseVis + ((Math.floor(h * 4) % 2) * Math.PI * 0.5);

        let ptColocado = null;
        for (let ai = 0; ai < ajustesQuarteirao.length; ai++) {
          const nudge = ajustesQuarteirao[ai];
          const xM = (distF + jF) * fwdE + (latOff + jL + nudge) * rightE;
          const yM = (distF + jF) * fwdN + (latOff + jL + nudge) * rightN;
          const pt = { lat: refLat + yM / ky, lon: refLon + xM / kx };
          const ok = tentarAdicionar({
            id: `m:${fi}:${latOff}:${ai}`,
            pt,
            largura,
            profundidade,
            altura,
            rotRad: rot,
            tipo,
            semente: Math.floor(h * 10000),
            folgaVia: 2.6,
            espacamento: 3.0
          });
          if (ok) {
            ptColocado = pt;
            break;
          }
        }

        if (ptColocado && arvores.length < limArv && ((fi + Math.abs(latOff)) % 3 === 0)) {
          const ptA = { lat: ptColocado.lat + 8.5 / ky, lon: ptColocado.lon + 8.5 / kx };
          if (!pontoColideComVias(ptA, 1.8, indice, 1.2)) {
            arvores.push({ lat: ptA.lat, lon: ptA.lon, escala: Number((0.92 + (h % 0.28)).toFixed(2)) });
          }
        }
      }
    }

    return { edificacoes, arvores };
  }

  // Converte polígonos reais de way["building"] do Overpass/OSM em FeatureCollection GeoJSON (mantido por compatibilidade)
  function extrairPrediosOSMParaGeoJSON(elements, maxPredios) {
    const limite = maxPredios || 180;
    const features = [];
    const lista = Array.isArray(elements) ? elements : [];
    for (const el of lista) {
      if (features.length >= limite) break;
      if (!el || el.type !== 'way' || !el.tags || !el.tags.building || !Array.isArray(el.geometry) || el.geometry.length < 4) continue;
      const ring = [];
      for (const pt of el.geometry) {
        if (numeroValido(pt.lon) && numeroValido(pt.lat)) {
          ring.push([Number(pt.lon), Number(pt.lat)]);
        }
      }
      if (ring.length < 4) continue;
      const first = ring[0];
      const last = ring[ring.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) {
        ring.push([first[0], first[1]]);
      }
      if (ring.length < 4) continue;

      const t = el.tags;
      const alturaTag = parseFloat(String(t.height || '').replace(',', '.'));
      const andaresTag = parseFloat(String(t['building:levels'] || '').replace(',', '.'));
      let altura = 7.2;
      if (Number.isFinite(alturaTag) && alturaTag >= 2.5 && alturaTag <= 350) {
        altura = alturaTag;
      } else if (Number.isFinite(andaresTag) && andaresTag >= 1 && andaresTag <= 100) {
        altura = andaresTag * 3.3;
      } else if (/^(house|detached|residential|bungalow|shed|garage|hut)$/i.test(String(t.building))) {
        altura = 5.4;
      } else if (/^(apartments|commercial|office|hotel|hospital|retail)$/i.test(String(t.building))) {
        altura = 12.5;
      }

      const props = {
        render_height: Number(altura.toFixed(1)),
        render_min_height: 0
      };
      const cor = t['building:colour'] || t.colour || '';
      if (/^#[0-9a-f]{3,6}$/i.test(String(cor).trim())) {
        props.colour = String(cor).trim();
      }
      features.push({
        type: 'Feature',
        properties: props,
        geometry: {
          type: 'Polygon',
          coordinates: [ring]
        }
      });
    }
    return {
      type: 'FeatureCollection',
      features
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

  // Câmera 3D BAIXA de perseguição colada atrás do carro dourado GRANDE — responsiva para celular retrato E desktop largo (1920x959), ao abrir e ao iniciar direção!
  function calcularCameraInteligente({ distanciaManobraM, velocidadeKmh, emCurva, dirigindo, larguraPx, alturaPx } = {}) {
    const v = Number.isFinite(velocidadeKmh) ? clamp(velocidadeKmh, 0, 130) : 20;
    const d = Number.isFinite(distanciaManobraM) ? Math.max(0, distanciaManobraM) : 260;
    const aspect = (Number.isFinite(larguraPx) && Number.isFinite(alturaPx) && alturaPx > 0)
      ? (larguraPx / alturaPx)
      : 0.7;
    const widescreen = clamp((aspect - 1.0) / 1.35, 0, 1);

    // Câmera colada atrás do carro na cidade: no celular ~19.85; no desktop widescreen aproxima +1.0 para o carro e avenida ficarem grandes e imersivos!
    let zoomBase;
    if (v <= 20) {
      zoomBase = lerp(19.92, 19.78, v / 20);
    } else if (v <= 60) {
      zoomBase = lerp(19.78, 19.48, (v - 20) / 40);
    } else if (v <= 100) {
      zoomBase = lerp(19.48, 18.88, (v - 60) / 40);
    } else {
      zoomBase = lerp(18.88, 18.38, (v - 100) / 30);
    }

    const fatorManobra = d < 180 ? (1 - d / 180) : 0;
    const bonusManobra = fatorManobra * (emCurva ? 0.28 : 0.16);
    const zoomWidescreen = widescreen * 1.02;
    const zoom = Number(clamp(zoomBase + bonusManobra + zoomWidescreen, 18.2, 21.15).toFixed(2));

    // Câmera baixa atrás do carro olhando POR CIMA do teto para a faixa azul larga à frente até o horizonte (~71° celular, ~72.4° desktop)
    const pitchBase = dirigindo === false
      ? (71.2 + widescreen * 1.2)
      : (lerp(71.6, 69.4, clamp(v / 110, 0, 1)) + fatorManobra * 0.4 + widescreen * 1.0);
    const pitch = Number(clamp(pitchBase, 68.5, 73.2).toFixed(1));

    // Padding superior responsivo: ~48-50% no celular e ~58-60% no desktop coloca o carro dourado GRANDE na parte inferior central com pista azul larga à frente
    const lookAheadPaddingRatio = Number(((dirigindo === false ? 0.48 : 0.50) + widescreen * 0.10).toFixed(3));
    return { zoom, pitch, lookAheadPaddingRatio };
  }

  // Adapta suavemente pitch e padding assim que o usuário afasta o zoom abaixo do enquadramento padrão (elimina faixa vazia/lavada no horizonte em qualquer zoom out)
  function calcularCameraParaZoomOut(zoom, pitchBase, paddingRatioBase, zoomBase) {
    const z = Number.isFinite(zoom) ? zoom : 19.8;
    const pBase = Number.isFinite(pitchBase) ? pitchBase : 71.5;
    const padBase = Number.isFinite(paddingRatioBase) ? paddingRatioBase : 0.52;
    const zInicio = (Number.isFinite(zoomBase) ? zoomBase : 19.8) - 0.35;
    if (z >= zInicio) {
      return { pitch: Number(pBase.toFixed(1)), paddingRatio: Number(padBase.toFixed(3)), reduzido: false };
    }
    const t = clamp((zInicio - z) / 3.2, 0, 1);
    const suave = t * t * (3 - 2 * t);
    const pitch = Number(lerp(pBase, 42.0, suave).toFixed(1));
    const paddingRatio = Number(lerp(padBase, 0.08, suave).toFixed(3));
    return { pitch, paddingRatio, reduzido: true };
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
    criarRaioOclusaoCamera,
    criarCorredorVisaoCamera,
    avancarEstadoSuave,
    calcularDuracaoCameraSuave,
    classificarEdificacaoOSM,
    extrairEdificacoes3DOSM,
    estaNoConeCameraCarro,
    gerarPostesAoLongoDaRota,
    subdividirRotaMetros,
    suavizarCurvasRotaLocal,
    calcularRaioConservadorEdificacao,
    construirIndiceSegmentosVias,
    pontoColideComVias,
    filtrarEdificacoesForaDasVias,
    calcularEscalaCarro3D,
    gerarCenarioCorredorRota3D,
    extrairPrediosOSMParaGeoJSON,
    calcularVelocidadeRealGPS,
    formatarDistanciaCurta,
    formatarDuracao,
    formatarHoraChegada,
    setaManobra,
    traduzirManobraPT,
    processarPassosOSRM,
    calcularProgressoNavegacao,
    calcularCameraInteligente,
    calcularCameraParaZoomOut,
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
