// Radar PVSR — função serverless (Vercel + server.cjs):
// Verifica sites oficiais (incluindo subpáginas como /suites, /cardapio, /estrutura, /tarifas),
// busca avaliações e fontes públicas na web, e chama Gemini/Groq com contingência real determinística.
// Chaves ficam exclusivamente nas variáveis de ambiente do servidor.

const path = require('path');
const Core = require(path.join(__dirname, '..', 'assets', 'radar-core.js'));

const TERMOS_RELEVANTES_BASE = [
  ...Core.COMODIDADES.flatMap(([, termos]) => termos),
  'avalia', 'nota', 'estrela', 'r$', 'preço', 'preco', 'diária', 'diaria', 'pernoite',
  'promoção', 'promocao', 'desconto', 'suíte', 'suite', 'cardápio', 'cardapio', 'menu',
  'não aceita', 'nao aceita', 'sem ', 'não possui', 'nao possui'
];

// Caches em memória (reaproveitados entre chamadas na mesma instância).
const cacheSite = new Map();
const cacheWeb = new Map();
const cacheResposta = new Map();
const cacheGeo = new Map();
const cacheMapa = new Map();
const TTL = 10 * 60 * 1000;

const OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://lz4.overpass-api.de/api/interpreter',
  'https://z.overpass-api.de/api/interpreter'
];

const CATS_SERVER = {
  comer: { nome: 'Comer', filtros: ['["amenity"="restaurant"]'], termo: 'restaurante' },
  motel: { nome: 'Motel', filtros: ['["tourism"="motel"]', '["amenity"="love_hotel"]'], termo: 'motel' },
  hotel: { nome: 'Hotel', filtros: ['["tourism"="hotel"]'], termo: 'hotel' },
  pousada: { nome: 'Pousada', filtros: ['["tourism"="guest_house"]'], termo: 'pousada' },
  lazer: { nome: 'Lazer', filtros: ['["leisure"~"^(park|stadium|sports_centre|fitness_centre)$"]'], termo: 'parque lazer' },
  comprar: { nome: 'Comprar', filtros: ['["shop"]["shop"!~"^mall$"]'], termo: 'loja' },
  balada: { nome: 'Balada', filtros: ['["amenity"="nightclub"]'], termo: 'balada' },
  bares: { nome: 'Bares', filtros: ['["amenity"="bar"]'], termo: 'bar' },
  shows: { nome: 'Shows', filtros: ['["amenity"~"^(theatre|events_venue)$"]'], termo: 'teatro show' },
  turistico: { nome: 'Turístico', filtros: ['["tourism"~"^(attraction|museum|viewpoint)$"]'], termo: 'ponto turístico' }
};

function doCache(mapa, chave, produzir, validar) {
  const item = mapa.get(chave);
  if (item && Date.now() - item.t < TTL) return item.promessa;
  const promessa = Promise.resolve().then(produzir).then(res => {
    if (validar && !validar(res)) {
      if (mapa.get(chave)?.promessa === promessa) mapa.delete(chave);
    }
    return res;
  }).catch(() => {
    if (mapa.get(chave)?.promessa === promessa) mapa.delete(chave);
    return null;
  });
  mapa.set(chave, { t: Date.now(), promessa });
  if (mapa.size > 240) mapa.delete(mapa.keys().next().value);
  return promessa;
}

const ENTIDADES = {
  aacute: 'á', agrave: 'à', acirc: 'â', atilde: 'ã', eacute: 'é', ecirc: 'ê',
  iacute: 'í', oacute: 'ó', ocirc: 'ô', otilde: 'õ', uacute: 'ú', ccedil: 'ç', ntilde: 'ñ',
  Aacute: 'Á', Agrave: 'À', Acirc: 'Â', Atilde: 'Ã', Eacute: 'É', Ecirc: 'Ê', Iacute: 'Í',
  Oacute: 'Ó', Ocirc: 'Ô', Otilde: 'Õ', Uacute: 'Ú', Ccedil: 'Ç'
};

function limparHtml(html) {
  return String(html || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/-->/g, ' ')
    .replace(/&#(\d+);/g, (m, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : ' ';
    })
    .replace(/&([A-Za-z]+);/g, (m, nome) => ENTIDADES[nome] ||
      ({ nbsp: ' ', amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' })[nome] || ' ')
    .replace(/\s+/g, ' ').trim();
}

function urlPublicaSegura(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!h) return false;
    if (h === 'localhost' || h === '::1' || h === '0:0:0:0:0:0:0:1' || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localhost')) return false;
    // IPv4 privado / loopback / link-local / CGNAT / metadata
    if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(h)) return false;
    // IPv6 loopback / link-local / ULA / IPv4-mapped privado
    if (/^(::1$|fe80:|fc|fd|::ffff:(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.))/i.test(h)) return false;
    // Rejeita IPv4 em formato inteiro ou octal obscuro
    if (/^\d+$/.test(h) || /^0x[0-9a-f]+$/i.test(h)) return false;
    return true;
  } catch (e) {
    return false;
  }
}

async function baixarTexto(urlInicial, tetoMs) {
  let urlAtual = urlInicial;
  if (!urlPublicaSegura(urlAtual)) return '';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.max(500, tetoMs || 2200));
  try {
    let r = null;
    for (let hop = 0; hop < 4; hop++) {
      if (!urlPublicaSegura(urlAtual)) return '';
      r = await fetch(urlAtual, {
        signal: ctrl.signal,
        redirect: 'manual',
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; RadarPVSR/2.0)',
          'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.5'
        }
      });
      if (r.status >= 300 && r.status < 400) {
        const loc = r.headers.get('location');
        if (!loc) return '';
        try {
          urlAtual = new URL(loc, urlAtual).href;
        } catch (e) {
          return '';
        }
        continue;
      }
      break;
    }
    if (!r || !r.ok || !r.body) return '';
    const ct = (r.headers.get('content-type') || '').toLowerCase();
    if (ct && !ct.includes('text/') && !ct.includes('html') && !ct.includes('json') && !ct.includes('xml')) {
      try { await r.body.cancel(); } catch (e) { /* ok */ }
      return '';
    }
    const leitor = r.body.getReader();
    const decod = new TextDecoder();
    let texto = '';
    while (texto.length < 180000) {
      const { done, value } = await leitor.read();
      if (done) break;
      texto += decod.decode(value, { stream: true });
    }
    try { await leitor.cancel(); } catch (e) { /* já fechou */ }
    return texto;
  } catch (e) {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

function frasesUteis(textoLimpo, atributosExtras, maximo) {
  const texto = textoLimpo.slice(0, 100000);
  const baixa = Core.normalizarTexto(texto);
  const termos = [...new Set([
    ...(atributosExtras || []).flatMap(a => Core.sinonimosDoAtributo(a)),
    ...TERMOS_RELEVANTES_BASE
  ].map(Core.normalizarTexto).filter(t => t.length >= 2))];
  const uteis = [];
  const jaTem = trecho => uteis.some(u => u.toLowerCase().includes(trecho.toLowerCase().slice(0, 36)));
  for (const termo of termos) {
    let pos = baixa.indexOf(termo);
    let voltas = 0;
    while (pos >= 0 && voltas < 2 && uteis.length < (maximo || 6)) {
      const trecho = texto.slice(Math.max(0, pos - 120), pos + termo.length + 140).trim();
      if (trecho.length >= 18 && !jaTem(trecho)) uteis.push('…' + trecho + '…');
      pos = baixa.indexOf(termo, pos + termo.length);
      voltas++;
    }
    if (uteis.length >= (maximo || 6)) break;
  }
  return uteis.join(' | ').slice(0, 1500);
}

function extrairSubpaginasRelevantes(html, baseUrl, atributos) {
  if (!html || !baseUrl) return [];
  let origemUrl;
  try { origemUrl = new URL(baseUrl); } catch (e) { return []; }
  const palavrasChave = [
    'suite', 'suites', 'acomodac', 'quarto', 'estrutura', 'servico', 'servicos',
    'comodid', 'cardapio', 'menu', 'sobre', 'espaco', 'tarifa', 'preco', 'precos',
    'valor', 'valores', 'promo', 'oferta', 'pet', 'lazer', 'piscina', 'hidro', 'area', 'varanda', 'churras'
  ];
  for (const a of (atributos || [])) {
    const n = Core.normalizarTexto(a).split(' ')[0];
    if (n && n.length >= 3) palavrasChave.push(n);
  }
  const reLink = /<a[^>]+href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const achados = [];
  const vistos = new Set([origemUrl.href.replace(/\/$/, '')]);
  let m;
  while ((m = reLink.exec(html)) && achados.length < 24) {
    const rawHref = m[1].trim();
    if (!rawHref || /^(mailto:|tel:|javascript:)/i.test(rawHref)) continue;
    let abs;
    try { abs = new URL(rawHref, origemUrl.href); } catch (e) { continue; }
    if (abs.origin !== origemUrl.origin) continue;
    if (!urlPublicaSegura(abs.href)) continue;
    const normHref = abs.href.replace(/\/$/, '');
    if (vistos.has(normHref)) continue;
    if (/\.(jpg|jpeg|png|gif|webp|svg|pdf|zip|mp4|css|js)$/i.test(abs.pathname)) continue;
    const ancora = Core.normalizarTexto(limparHtml(m[2]));
    const caminho = Core.normalizarTexto(abs.pathname);
    let score = 0;
    for (const kw of palavrasChave) {
      if (caminho.includes(kw)) score += 3;
      if (ancora.includes(kw)) score += 2;
    }
    if (score > 0) {
      vistos.add(normHref);
      achados.push({ url: abs.href, caminho: abs.pathname, ancora, score });
    }
  }
  achados.sort((a, b) => b.score - a.score);
  return achados.slice(0, 2);
}

function evidenciaDaPagina(html, atributos, maximo) {
  if (!html) return { resumo: '', textoLimpo: '' };
  const textoLimpo = limparHtml(html);
  const partes = [];
  const titulo = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titulo) partes.push('título: ' + limparHtml(titulo[1]));
  const meta = html.match(/<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:name|property)=["'](?:description|og:description)["']/i);
  if (meta) partes.push('descrição: ' + limparHtml(meta[1]));
  const trechos = frasesUteis(textoLimpo, atributos, maximo || 5);
  if (trechos) partes.push(trechos);
  return { resumo: partes.join(' | ').slice(0, 1600), textoLimpo };
}

function mesclarEvidencias(dest, nova) {
  if (!nova) return dest;
  for (const item of (nova.confirmado || [])) {
    if (!dest.confirmado.some(x => Core.normalizarTexto(x.atributo) === Core.normalizarTexto(item.atributo))) {
      dest.confirmado.push(item);
    }
  }
  for (const item of (nova.negado || [])) {
    // Negação explícita no site oficial prevalece apenas se ainda não confirmada, ou registra conflito claro
    if (!dest.negado.some(x => Core.normalizarTexto(x.atributo) === Core.normalizarTexto(item.atributo))) {
      dest.negado.push(item);
    }
  }
  if (!dest.preco && nova.preco) dest.preco = nova.preco;
  if (!dest.promo && nova.promo) dest.promo = nova.promo;
  if (!dest.nota && nova.nota) dest.nota = nova.nota;
  return dest;
}

function urlSemWww(url) {
  try {
    const u = new URL(url);
    if (!/^www\./i.test(u.hostname)) return '';
    u.hostname = u.hostname.replace(/^www\./i, '');
    return urlPublicaSegura(u.href) ? u.href : '';
  } catch (e) {
    return '';
  }
}

function inspecionarSiteOficial(site, atributos) {
  if (!site) {
    return Promise.resolve({
      resumoTexto: '',
      confirmado: [],
      negado: [],
      preco: null,
      promo: null,
      nota: null,
      paginasLidas: []
    });
  }
  const url = /^https?:\/\//i.test(site) ? site.trim() : 'https://' + String(site).trim();
  const chave = url + '|' + (atributos || []).map(Core.normalizarTexto).sort().join(',');
  return doCache(cacheSite, chave, async () => {
    const saida = {
      resumoTexto: '',
      confirmado: [],
      negado: [],
      preco: null,
      promo: null,
      nota: null,
      paginasLidas: []
    };
    let urlEfetiva = url;
    let htmlHome = await baixarTexto(urlEfetiva, 4200);
    if (!htmlHome) {
      const alt = urlSemWww(urlEfetiva);
      if (alt) {
        htmlHome = await baixarTexto(alt, 3400);
        if (htmlHome) urlEfetiva = alt;
      }
    }
    if (!htmlHome) return saida;
    saida.paginasLidas.push(urlEfetiva);
    const homeInfo = evidenciaDaPagina(htmlHome, atributos, 5);
    const evHome = Core.analisarEvidenciaTexto(homeInfo.textoLimpo, atributos, 'Site oficial', urlEfetiva);
    mesclarEvidencias(saida, evHome);
    const resumos = [];
    if (homeInfo.resumo) resumos.push('[Home] ' + homeInfo.resumo);

    // Se faltam atributos confirmados ou preço/promoção, abre até 2 subpáginas relevantes (ex: /suites, /cardapio, /tarifas)
    const precisaMais = (atributos || []).some(a =>
      !saida.confirmado.some(c => Core.normalizarTexto(c.atributo) === Core.normalizarTexto(a)) &&
      !saida.negado.some(n => Core.normalizarTexto(n.atributo) === Core.normalizarTexto(a))
    ) || !saida.preco;

    if (precisaMais) {
      const subpaginas = extrairSubpaginasRelevantes(htmlHome, urlEfetiva, atributos);
      if (subpaginas.length) {
        const subHtmls = await Promise.all(subpaginas.map(sp => baixarTexto(sp.url, 3200)));
        subpaginas.forEach((sp, idx) => {
          const sh = subHtmls[idx];
          if (!sh) return;
          saida.paginasLidas.push(sp.url);
          const subInfo = evidenciaDaPagina(sh, atributos, 4);
          const rotulo = 'Site oficial (' + (sp.caminho && sp.caminho.length <= 28 ? sp.caminho : 'subpágina') + ')';
          const evSub = Core.analisarEvidenciaTexto(subInfo.textoLimpo, atributos, rotulo, sp.url);
          mesclarEvidencias(saida, evSub);
          if (subInfo.resumo) resumos.push('[' + sp.caminho + '] ' + subInfo.resumo.slice(0, 650));
        });
      }
    }

    saida.resumoTexto = resumos.join(' || ').slice(0, 2200);
    return saida;
  }, res => !!(res && res.paginasLidas && res.paginasLidas.length > 0)).then(v => v || {
    resumoTexto: '',
    confirmado: [],
    negado: [],
    preco: null,
    promo: null,
    nota: null,
    paginasLidas: []
  });
}

/* ===== Geocodificação + Descoberta Real no Servidor (Overpass + Nominatim/Photon + Diretórios Públicos) ===== */
async function geocodificarServidor(texto) {
  const limpo = String(texto || '').trim();
  if (!limpo || /^sua\s+localiza/i.test(limpo)) return null;
  const chave = Core.normalizarTexto(limpo);
  return doCache(cacheGeo, chave, async () => {
    const qBrasil = /brasil|brazil/i.test(limpo) ? limpo : (limpo + ', Brasil');
    try {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), 5000);
      const r = await fetch(
        'https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=br&q=' + encodeURIComponent(qBrasil),
        {
          signal: ctrl.signal,
          headers: { 'User-Agent': 'RadarPVSR/2.0 (https://radarpvsr.local)', 'Accept-Language': 'pt-BR,pt;q=0.9' }
        }
      );
      clearTimeout(tm);
      if (r.ok) {
        const j = await r.json();
        if (Array.isArray(j) && j[0] && j[0].lat != null && j[0].lon != null) {
          return {
            lat: Number(j[0].lat),
            lon: Number(j[0].lon),
            nome: String(j[0].display_name || limpo).split(',').slice(0, 2).join(',').trim(),
            consulta: limpo
          };
        }
      }
    } catch (e) { /* segue para Photon */ }

    try {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), 5000);
      const r2 = await fetch(
        'https://photon.komoot.io/api/?limit=1&q=' + encodeURIComponent(qBrasil),
        { signal: ctrl.signal, headers: { 'User-Agent': 'RadarPVSR/2.0' } }
      );
      clearTimeout(tm);
      if (r2.ok) {
        const j2 = await r2.json();
        const feat = j2 && j2.features && j2.features[0];
        if (feat && feat.geometry && Array.isArray(feat.geometry.coordinates)) {
          const [lon, lat] = feat.geometry.coordinates;
          const p = feat.properties || {};
          return {
            lat: Number(lat),
            lon: Number(lon),
            nome: [p.name, p.city || p.state].filter(Boolean).join(', ') || limpo,
            consulta: limpo
          };
        }
      }
    } catch (e) { /* sem geocode */ }
    return null;
  }, res => !!(res && res.lat != null && res.lon != null));
}

function elementoOsmParaLugar(el, catId, origemRef) {
  if (!el || !el.tags || !el.tags.name) return null;
  const catInfo = CATS_SERVER[catId] || CATS_SERVER.comer;
  if (!Core.tipoConfere(catId, el.tags)) return null;
  const lat = el.lat != null ? Number(el.lat) : (el.center && el.center.lat != null ? Number(el.center.lat) : null);
  const lon = el.lon != null ? Number(el.lon) : (el.center && el.center.lon != null ? Number(el.center.lon) : null);
  const t = el.tags;
  const end = [t['addr:street'], t['addr:housenumber'], t['addr:suburb'], t['addr:city']].filter(Boolean).join(', ');
  const dKm = (origemRef && lat != null && lon != null) ? Core.distKm(origemRef, { lat, lon }) : null;
  return {
    nome: t.name,
    categoria: catInfo.nome,
    categoriaId: catId,
    tipoReal: Core.tipoReal(t),
    lat,
    lon,
    endereco: end || 'não divulgado',
    horario: t.opening_hours || 'não divulgado',
    telefone: t.phone || t['contact:phone'] || '',
    site: t.website || t['contact:website'] || '',
    comodidades: Core.comodidadesOSM(t),
    distanciaKm: dKm != null ? Number(dKm.toFixed(2)) : null
  };
}

async function buscarOverpassServidor(catId, origemRef, raioKm, limite = 60) {
  if (!origemRef || origemRef.lat == null || origemRef.lon == null) return [];
  const catInfo = CATS_SERVER[catId] || CATS_SERVER.comer;
  const raioM = Math.max(600, Math.round(Number(raioKm) * 1000));
  const chave = [catId, Number(origemRef.lat).toFixed(3), Number(origemRef.lon).toFixed(3), raioM].join('|');

  return doCache(cacheMapa, chave, async () => {
    const blocos = catInfo.filtros.map(f =>
      `node${f}["name"](around:${raioM},${origemRef.lat},${origemRef.lon});way${f}["name"](around:${raioM},${origemRef.lat},${origemRef.lon});`
    ).join('');
    const timeoutOverpass = raioKm >= 50 ? 14 : 10;
    const q = `[out:json][timeout:${timeoutOverpass}];(${blocos});out center tags ${limite};`;

    for (const mirror of OVERPASS_MIRRORS) {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), raioKm >= 50 ? 9000 : 6500);
      try {
        const r = await fetch(mirror, {
          method: 'POST',
          signal: ctrl.signal,
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
            'Accept': 'application/json',
            'User-Agent': 'RadarPVSR/2.0 (https://radarpvsr.local)'
          },
          body: 'data=' + encodeURIComponent(q)
        });
        clearTimeout(tm);
        if (!r.ok) continue;
        const txt = await r.text();
        if (!txt || txt.trim().startsWith('<')) continue;
        const dados = JSON.parse(txt);
        if (!dados || !Array.isArray(dados.elements)) continue;
        const lugares = dados.elements
          .map(e => elementoOsmParaLugar(e, catId, origemRef))
          .filter(Boolean);
        return Core.filtrarLugaresPorCategoria(Core.deduplicarLugares(lugares), catId, catId === 'motel' ? 'motel' : '')
          .sort((a, b) => (a.distanciaKm ?? 999) - (b.distanciaKm ?? 999));
      } catch (e) {
        clearTimeout(tm);
      }
    }
    return [];
  }, res => Array.isArray(res) && res.length > 0).then(v => v || []);
}

async function buscarPoisNominatimPhoton(catId, regiaoTexto, origemRef, limiteKm) {
  const catInfo = CATS_SERVER[catId] || CATS_SERVER.comer;
  const reg = String(regiaoTexto || '').trim();
  if (!reg) return [];
  const consulta = `${catInfo.termo} ${reg}`.trim();
  const achados = [];

  try {
    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), 5000);
    const params = new URLSearchParams({
      q: consulta,
      limit: '15'
    });
    if (origemRef && origemRef.lat != null && origemRef.lon != null) {
      params.set('lat', String(origemRef.lat));
      params.set('lon', String(origemRef.lon));
    }
    const r = await fetch('https://photon.komoot.io/api/?' + params.toString(), {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'RadarPVSR/2.0' }
    });
    clearTimeout(tm);
    if (r.ok) {
      const j = await r.json();
      for (const feat of (j.features || [])) {
        const p = feat.properties || {};
        const coords = feat.geometry && feat.geometry.coordinates;
        if (!p.name || !Array.isArray(coords)) continue;
        const [lon, lat] = coords;
        const tagsSim = {};
        if (p.osm_key && p.osm_value) tagsSim[p.osm_key] = p.osm_value;
        tagsSim.name = p.name;
        const tipo = Core.tipoReal(tagsSim);
        const item = {
          nome: p.name,
          categoria: catInfo.nome,
          categoriaId: catId,
          tipoReal: tipo,
          lat: Number(lat),
          lon: Number(lon),
          endereco: [p.street, p.housenumber, p.district, p.city].filter(Boolean).join(', ') || 'não divulgado',
          horario: 'não divulgado',
          telefone: '',
          site: '',
          comodidades: [],
          distanciaKm: origemRef ? Number((Core.distKm(origemRef, { lat: Number(lat), lon: Number(lon) }) || 0).toFixed(2)) : null
        };
        if (catId === 'motel' && !Core.ehMotelEstrito(item)) continue;
        if (limiteKm && item.distanciaKm != null && item.distanciaKm > limiteKm) continue;
        achados.push(item);
      }
    }
  } catch (e) { /* segue */ }

  // Fallback Nominatim com extratags=1 (retorna website/telefone/horário oficiais mesmo sem Overpass!)
  try {
    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), 5000);
    const urlNom = 'https://nominatim.openstreetmap.org/search?format=json&limit=15&countrycodes=br&extratags=1&addressdetails=1&q=' + encodeURIComponent(consulta);
    const rN = await fetch(urlNom, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'RadarPVSR/2.0 (https://radarpvsr.local)', 'Accept-Language': 'pt-BR,pt;q=0.9' }
    });
    clearTimeout(tm);
    if (rN.ok) {
      const listaN = await rN.json();
      for (const n of (Array.isArray(listaN) ? listaN : [])) {
        const nome = String(n.name || (n.display_name || '').split(',')[0] || '').trim();
        if (!nome || n.lat == null || n.lon == null) continue;
        const xt = n.extratags || {};
        const addr = n.address || {};
        const tagsSim = { ...xt, name: nome };
        if (n.class && n.type) tagsSim[n.class] = n.type;
        const tipo = Core.tipoReal(tagsSim);
        const end = [addr.road, addr.house_number, addr.suburb || addr.neighbourhood, addr.city || addr.town].filter(Boolean).join(', ');
        const lat = Number(n.lat), lon = Number(n.lon);
        const item = {
          nome,
          categoria: catInfo.nome,
          categoriaId: catId,
          tipoReal: tipo,
          lat,
          lon,
          endereco: end || 'não divulgado',
          horario: xt.opening_hours || 'não divulgado',
          telefone: xt.phone || xt['contact:phone'] || '',
          site: xt.website || xt['contact:website'] || '',
          comodidades: Core.comodidadesOSM(tagsSim),
          distanciaKm: origemRef ? Number((Core.distKm(origemRef, { lat, lon }) || 0).toFixed(2)) : null
        };
        if (catId === 'motel' && !Core.ehMotelEstrito(item)) continue;
        if (limiteKm && item.distanciaKm != null && item.distanciaKm > limiteKm) continue;
        achados.push(item);
      }
    }
  } catch (e) { /* segue */ }

  return Core.deduplicarLugares(achados).sort((a, b) => (a.distanciaKm ?? 999) - (b.distanciaKm ?? 999));
}

function ordenarCandidatosParaInspecao(lista, attrs) {
  return [...(lista || [])].sort((a, b) => {
    const pa = (attrs || []).filter(c => (a.comodidades || []).includes(c)).length;
    const pb = (attrs || []).filter(c => (b.comodidades || []).includes(c)).length;
    if (pb !== pa) return pb - pa;
    const sa = a.site && a.site !== 'não divulgado' ? 1 : 0;
    const sb = b.site && b.site !== 'não divulgado' ? 1 : 0;
    if (sb !== sa) return sb - sa;
    return (a.distanciaKm ?? 999) - (b.distanciaKm ?? 999);
  });
}

const cacheDiretorioMoteis = new Map();

function slugCidadeBrasil(textoCidade) {
  const principal = String(textoCidade || '')
    .split(',')[0]
    .replace(/\b(estado\s+de|regi[aã]o\s+metropolitana\s+de|grande)\b/gi, '')
    .trim();
  return Core.normalizarTexto(principal)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

async function buscarPerfisGuiaMoteisCidade(textoCidade) {
  const slug = slugCidadeBrasil(textoCidade);
  if (!slug || slug.length < 3) return [];
  return doCache(cacheDiretorioMoteis, slug, async () => {
    const urlIndice = `https://www.guiademoteis.com.br/${slug}/moteis`;
    const html = await baixarTexto(urlIndice, 4200);
    if (!html) return [];
    const re = new RegExp(`href=["'](https://www\\.guiademoteis\\.com\\.br/${slug}/moteis/[^"'#?]+|/${slug}/moteis/[^"'#?]+)["']`, 'gi');
    const perfis = [];
    const vistos = new Set();
    let m;
    while ((m = re.exec(html)) && perfis.length < 35) {
      const raw = m[1];
      const url = raw.startsWith('http') ? raw : 'https://www.guiademoteis.com.br' + raw;
      const chave = url.toLowerCase().replace(/\/$/, '');
      if (vistos.has(chave)) continue;
      vistos.add(chave);
      const slugNome = decodeURIComponent(url.split('/').pop() || '').replace(/[-_]+/g, ' ').trim();
      if (!slugNome || Core.ehExcluidoDeMotel({ nome: slugNome })) continue;
      perfis.push({ nome: slugNome, url });
    }
    return perfis;
  }, res => Array.isArray(res) && res.length > 0).then(v => v || []);
}

function encontrarPerfilGuiaParaLugar(lugar, perfisCidade) {
  if (!lugar || !lugar.nome || !Array.isArray(perfisCidade) || !perfisCidade.length) return null;
  const tokensLugar = Core.normalizarTexto(lugar.nome)
    .split(/\s+/)
    .filter(w => w.length >= 2 && !/^(motel|moteis|suites|suite|express|novo|nova|do|da|de|dos|das|by|the|av|avenida|rua)$/.test(w));
  if (!tokensLugar.length) return null;
  let melhor = null;
  let melhorScore = 0;
  for (const p of perfisCidade) {
    const pNorm = Core.normalizarTexto(p.nome);
    const pTokens = pNorm.split(/\s+/).filter(Boolean);
    const batidos = tokensLugar.filter(t => pTokens.includes(t) || (t.length >= 4 && pNorm.includes(t)));
    if (!batidos.length) continue;
    const cobertura = batidos.length / tokensLugar.length;
    if (batidos.length >= 2 || (tokensLugar.length === 1 && batidos.length === 1 && tokensLugar[0].length >= 4) || cobertura >= 0.65) {
      const score = batidos.length * 3 + cobertura;
      if (score > melhorScore) {
        melhorScore = score;
        melhor = p;
      }
    }
  }
  return melhor;
}

async function investigarEmLotes(candidatos, destino, attrs, opcoes = {}) {
  const tamanhoLote = opcoes.tamanhoLote || 5;
  const perfisGuia = Array.isArray(opcoes.perfisGuia) ? opcoes.perfisGuia : [];
  const saida = [];
  for (let i = 0; i < candidatos.length; i += tamanhoLote) {
    const lote = candidatos.slice(i, i + tamanhoLote);
    const resLote = await Promise.all(lote.map((l, idx) => {
      const perfilGuia = encontrarPerfilGuiaParaLugar(l, perfisGuia);
      if (opcoes.aoVerificarSite && l.site && l.site !== 'não divulgado') {
        opcoes.aoVerificarSite(l.nome, dominioDe(l.site));
      } else if (opcoes.aoVerificarSite && perfilGuia) {
        opcoes.aoVerificarSite(l.nome, 'guiademoteis.com.br');
      }
      return investigarLugarCompleto(l, destino, attrs, {
        buscarWeb: Boolean(opcoes.buscarWeb && (i + idx) < 4),
        buscarPreco: Boolean(opcoes.buscarPreco),
        perfilGuiaUrl: perfilGuia ? perfilGuia.url : ''
      });
    }));
    saida.push(...resLote);
    if (opcoes.pararSeConfirmados && saida.filter(e => e.confirmado.length > 0).length >= opcoes.pararSeConfirmados) {
      break;
    }
  }
  return saida;
}

function extrairResultados(html, motor) {
  const resultados = [];
  if (!html) return resultados;
  if (motor === 'ddg') {
    const re = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<a[^>]+class="[^"]*result__a|$)/gi;
    let m;
    while ((m = re.exec(html)) && resultados.length < 8) {
      let link = m[1].replace(/&amp;/g, '&');
      const uddg = link.match(/[?&]uddg=([^&]+)/);
      if (uddg) { try { link = decodeURIComponent(uddg[1]); } catch (e) { /* mantém */ } }
      if (link.startsWith('//')) link = 'https:' + link;
      const trechoHtml = (m[3] || '').match(/class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/i);
      resultados.push({ titulo: limparHtml(m[2]), link, trecho: limparHtml(trechoHtml ? trechoHtml[1] : '') });
    }
  } else {
    const re = /<li class="b_algo"[\s\S]*?<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<li class="b_algo"|$)/gi;
    let m;
    while ((m = re.exec(html)) && resultados.length < 8) {
      let link = m[1].replace(/&amp;/g, '&');
      const u = link.match(/[?&]u=a1([^&]+)/);
      if (u) {
        try { link = Buffer.from(u[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'); } catch (e) { /* mantém */ }
      }
      const trechoHtml = (m[3] || '').match(/<p[^>]*>([\s\S]*?)<\/p>/i);
      resultados.push({ titulo: limparHtml(m[2]), link, trecho: limparHtml(trechoHtml ? trechoHtml[1] : '') });
    }
  }
  return resultados.filter(r => r.titulo && urlPublicaSegura(r.link));
}

function buscarNaWeb(consulta) {
  return doCache(cacheWeb, consulta, async () => {
    const q = encodeURIComponent(consulta);
    const fontes = [
      baixarTexto('https://html.duckduckgo.com/html/?q=' + q, 2400).then(h => extrairResultados(h, 'ddg')),
      baixarTexto('https://www.bing.com/search?q=' + q + '&setlang=pt-BR&cc=BR', 2400).then(h => extrairResultados(h, 'bing'))
    ];
    const todas = await Promise.allSettled(fontes);
    const vistos = new Set();
    const juntos = [];
    for (const t of todas) {
      if (t.status !== 'fulfilled') continue;
      for (const r of t.value) {
        const chave = r.link.split('?')[0];
        if (!vistos.has(chave)) { vistos.add(chave); juntos.push(r); }
      }
    }
    return juntos.slice(0, 8);
  }).then(v => v || []);
}

function dominioDe(link) {
  try { return new URL(link).hostname.replace(/^www\./, ''); } catch (e) { return link; }
}

const DOMINIOS_RUIDO = /(?:^|\.)(?:climatempo\.com\.br|tempo\.com|accuweather\.com|weather\.com|dicio\.com\.br|significados\.com\.br|sinonimos\.com\.br|priberam\.org|michaelis\.uol\.com\.br|wiktionary\.org|zhihu\.com|baidu\.com|taiwantour\.or\.kr|wikipedia\.org)$/i;

function ehResultadoWebRelevante(r, categoria, atributos) {
  if (!r || !r.link) return false;
  const dom = dominioDe(r.link);
  if (DOMINIOS_RUIDO.test(dom)) return false;
  const bruto = (r.titulo || '') + ' ' + (r.trecho || '');
  // Rejeita páginas não-latinas (ex.: ruído anti-bot de buscadores)
  if (/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(bruto)) return false;
  const txt = Core.normalizarTexto(bruto + ' ' + dom);
  if (/previsao\s+do\s+tempo|clima\s+e\s+previsao|temperatura\s+agora/.test(txt)) return false;
  const catTermos = {
    motel: ['motel', 'moteis', 'suite', 'suites', 'guia de moteis', 'guiademoteis'],
    comer: ['restaurante', 'gastronomia', 'cardapio', 'bistro', 'pizzaria', 'churrascaria', 'comida', 'bar', 'cafe', 'tripadvisor', 'yelp'],
    bares: ['bar', 'boteco', 'pub', 'chopp', 'cerveja', 'drinks'],
    hotel: ['hotel', 'hoteis', 'hospedagem'],
    pousada: ['pousada', 'pousadas', 'hospedagem']
  }[categoria] || [];
  const attrTermos = (atributos || []).flatMap(a => Core.sinonimosDoAtributo(a).map(Core.normalizarTexto));
  const todosTermos = [...catTermos, ...attrTermos].filter(t => t.length >= 3);
  if (!todosTermos.length) return true;
  return todosTermos.some(t => txt.includes(t));
}

function mencionaLugar(texto, nomeLugar) {
  const t = Core.normalizarTexto(texto);
  const tokens = Core.normalizarTexto(nomeLugar)
    .split(/\s+/)
    .filter(w => w.length >= 3 && !/^(motel|hotel|bar|restaurante|pizzaria|churrascaria|cafe|lanchonete|do|da|de|dos|das)$/.test(w));
  if (!tokens.length) return t.includes(Core.normalizarTexto(nomeLugar));
  const batidos = tokens.filter(w => t.includes(w));
  return batidos.length >= Math.min(2, tokens.length);
}

async function buscarEvidenciaWebParaLugar(lugar, destino, atributos, buscarPreco) {
  const regiao = String(destino || '').split(',')[0].replace(/,?\s*brasil$/i, '').trim();
  const termosExtra = buscarPreco
    ? 'preço OR promoção OR diária OR cardápio'
    : (atributos && atributos.length ? atributos.slice(0, 2).join(' ') + ' avaliações' : 'avaliações estrutura');
  const q = `"${lugar.nome}" ${regiao} ${termosExtra}`.trim();
  const resultados = await buscarNaWeb(q);
  const saida = {
    confirmado: [],
    negado: [],
    preco: null,
    promo: null,
    nota: null,
    fontesConsultadas: []
  };
  if (!resultados.length) return saida;

  // Analisa trechos de resultados que realmente mencionam o lugar
  const relevantes = resultados.filter(r => mencionaLugar(r.titulo + ' ' + r.trecho + ' ' + r.link, lugar.nome)).slice(0, 4);
  for (const r of relevantes) {
    const fonteLbl = 'Web/avaliações (' + dominioDe(r.link) + ')';
    saida.fontesConsultadas.push({ titulo: r.titulo, url: r.link, dominio: dominioDe(r.link) });
    const ev = Core.analisarEvidenciaTexto(r.titulo + '. ' + r.trecho, atributos, fonteLbl, r.link);
    mesclarEvidencias(saida, ev);
  }

  // Se ainda faltou confirmar atributo ou preço, abre a 1ª página web relevante
  const precisaAbrir = ((atributos || []).length && !saida.confirmado.length && !saida.negado.length) || (buscarPreco && !saida.preco);
  if (precisaAbrir && relevantes[0]) {
    const html = await baixarTexto(relevantes[0].link, 1900);
    if (html) {
      const limpo = limparHtml(html);
      if (mencionaLugar(limpo.slice(0, 8000), lugar.nome)) {
        const fonteLbl = 'Página pública (' + dominioDe(relevantes[0].link) + ')';
        const evPag = Core.analisarEvidenciaTexto(limpo, atributos, fonteLbl, relevantes[0].link);
        mesclarEvidencias(saida, evPag);
      }
    }
  }
  return saida;
}

function gerarConsultas(pedido, interpretado, destino) {
  const ent = interpretado || {};
  const catMap = {
    comer: 'restaurante',
    motel: 'motel',
    hotel: 'hotel',
    pousada: 'pousada',
    bares: 'bar',
    balada: 'balada',
    shows: 'show teatro',
    comprar: 'loja',
    lazer: 'parque lazer',
    turistico: 'ponto turístico'
  };
  const categoria = catMap[ent.categoria] || ent.categoria || '';
  const comodidades = ent.comodidades || [];
  const sinonimos = comodidades.flatMap(c => Core.sinonimosDoAtributo(c).slice(0, 2));
  const regiao = String(destino || '').replace(/,?\s*(brasil)$/i, '').trim();
  const consultas = [];
  if (categoria && comodidades.length) {
    consultas.push(`${categoria} com ${comodidades.join(' ')} ${regiao}`.trim());
    consultas.push(`${categoria} ${sinonimos.slice(0, 3).join(' ')} avaliações ${regiao}`.trim());
  } else if (pedido) {
    consultas.push(`${pedido} ${regiao}`.trim().slice(0, 140));
  }
  if (categoria === 'motel') {
    consultas.push(`guia de motéis ${regiao} ${comodidades.join(' ')} suítes`.trim());
  } else if (categoria && regiao) {
    consultas.push(`melhores ${categoria}s ${comodidades.join(' ')} ${regiao} avaliações`.trim());
  }
  return [...new Set(consultas.filter(Boolean))].slice(0, 3);
}

async function investigarLugarCompleto(lugar, destino, atributos, opcoes = {}) {
  const attrs = Array.isArray(atributos) ? atributos : [];
  const ev = {
    nome: lugar.nome,
    categoria: lugar.categoria || '',
    distanciaKm: lugar.distanciaKm != null ? Number(lugar.distanciaKm) : null,
    endereco: Core.campoOuNaoDivulgado(lugar.endereco),
    horario: Core.campoOuNaoDivulgado(lugar.horario),
    horarioStatus: Core.avaliarHorarioOSM(lugar.horario),
    telefone: Core.campoOuNaoDivulgado(lugar.telefone),
    site: Core.campoOuNaoDivulgado(lugar.site),
    confirmado: [],
    negado: [],
    naoDivulgado: [],
    preco: null,
    promo: null,
    nota: null,
    resumoSite: '',
    fontesConsultadas: []
  };

  // 1) Evidências já registradas no OpenStreetMap
  const osmComs = (lugar.comodidades || []).map(Core.normalizarTexto);
  for (const attr of attrs) {
    if (osmComs.includes(Core.normalizarTexto(attr))) {
      ev.confirmado.push({
        atributo: attr,
        fonte: 'Mapa OpenStreetMap',
        url: '',
        trecho: `Registrado no OpenStreetMap: ${attr}`
      });
    }
  }

  // 2) Inspeção real do site oficial (home + até 2 subpáginas como /suites, /cardapio, /estrutura)
  if (lugar.site && lugar.site !== 'não divulgado') {
    const siteRes = await inspecionarSiteOficial(lugar.site, attrs);
    ev.resumoSite = siteRes.resumoTexto;
    mesclarEvidencias(ev, siteRes);
    siteRes.paginasLidas.forEach(u => {
      ev.fontesConsultadas.push({ titulo: 'Site oficial', url: u, dominio: dominioDe(u) });
    });
  }

  // 2b) Se há perfil público real no Guia de Motéis para este motel na cidade ativa, confere suítes/atributos/preços
  const faltamPosSite = attrs.filter(a =>
    !ev.confirmado.some(c => Core.normalizarTexto(c.atributo) === Core.normalizarTexto(a)) &&
    !ev.negado.some(n => Core.normalizarTexto(n.atributo) === Core.normalizarTexto(a))
  );
  if (opcoes.perfilGuiaUrl && (faltamPosSite.length > 0 || (opcoes.buscarPreco && !ev.preco))) {
    const htmlGuia = await baixarTexto(opcoes.perfilGuiaUrl, 3600);
    if (htmlGuia) {
      const pagGuia = evidenciaDaPagina(htmlGuia, faltamPosSite.length ? faltamPosSite : attrs, 5);
      const evGuia = Core.analisarEvidenciaTexto(
        pagGuia.textoLimpo,
        faltamPosSite.length ? faltamPosSite : attrs,
        'Guia de Motéis (guiademoteis.com.br)',
        opcoes.perfilGuiaUrl
      );
      mesclarEvidencias(ev, evGuia);
      if (!ev.resumoSite && pagGuia.resumo) ev.resumoSite = pagGuia.resumo;
      if (!ev.fontesConsultadas.some(x => x.url === opcoes.perfilGuiaUrl)) {
        ev.fontesConsultadas.push({ titulo: 'Guia de Motéis', url: opcoes.perfilGuiaUrl, dominio: 'guiademoteis.com.br' });
      }
      if (ev.site === 'não divulgado') ev.site = opcoes.perfilGuiaUrl;
    }
  }

  // 3) Busca ativa em páginas/avaliações públicas da web se faltou confirmar algo ou se pediu preço
  const faltamAttrs = attrs.filter(a =>
    !ev.confirmado.some(c => Core.normalizarTexto(c.atributo) === Core.normalizarTexto(a)) &&
    !ev.negado.some(n => Core.normalizarTexto(n.atributo) === Core.normalizarTexto(a))
  );
  if (opcoes.buscarWeb !== false && (faltamAttrs.length > 0 || (opcoes.buscarPreco && !ev.preco))) {
    const webRes = await buscarEvidenciaWebParaLugar(lugar, destino, faltamAttrs.length ? faltamAttrs : attrs, !!opcoes.buscarPreco);
    mesclarEvidencias(ev, webRes);
    webRes.fontesConsultadas.forEach(f => {
      if (!ev.fontesConsultadas.some(x => x.url === f.url)) ev.fontesConsultadas.push(f);
    });
  }

  // 4) Marca explicitamente o que permaneceu não divulgado
  ev.naoDivulgado = attrs.filter(a =>
    !ev.confirmado.some(c => Core.normalizarTexto(c.atributo) === Core.normalizarTexto(a)) &&
    !ev.negado.some(n => Core.normalizarTexto(n.atributo) === Core.normalizarTexto(a))
  );

  return ev;
}

function formatarFichaParaPrompt(ev, i) {
  const confTxt = ev.confirmado.length
    ? ev.confirmado.map(c => `${c.atributo} [fonte: ${c.fonte}${c.url ? ' ' + c.url : ''}]`).join('; ')
    : 'nenhum atributo pedido confirmado';
  const negTxt = ev.negado.length
    ? ev.negado.map(n => `NÃO TEM ${n.atributo} [fonte: ${n.fonte}${n.url ? ' ' + n.url : ''}]`).join('; ')
    : 'nenhuma negação registrada';
  const naoDivTxt = ev.naoDivulgado.length ? ev.naoDivulgado.join(', ') : 'nenhum';
  return `${i + 1}. ${ev.nome} | ${ev.categoria} | ${ev.endereco} | ${Core.formatarKm(ev.distanciaKm)} | ` +
    `horário: ${ev.horarioStatus.rotulo} (${ev.horario}) | telefone: ${ev.telefone} | site: ${ev.site} | ` +
    `CONFIRMADO: ${confTxt} | NEGADO: ${negTxt} | NÃO DIVULGADO: ${naoDivTxt} | ` +
    `preço divulgado: ${ev.preco ? `${ev.preco.texto} (${ev.preco.fonte})` : 'não divulgado'} | ` +
    `promoção divulgada: ${ev.promo ? `${ev.promo.texto} (${ev.promo.fonte})` : 'não divulgada'} | ` +
    `nota divulgada: ${ev.nota ? `${ev.nota.texto} (${ev.nota.fonte})` : 'não divulgada'}` +
    (ev.resumoSite ? ` | trechos do site oficial: "${ev.resumoSite.slice(0, 900)}"` : '');
}

function montarTextoEvidenciasLivre({ pedido, interpretado, destino, evidencias, paginasWeb, limiteKm, raioUsadoKm, raiosConsultados, sitesVerificados, semOrigemUsuario, motivo }) {
  const ent = interpretado || {};
  const attrs = ent.comodidades || [];
  const linhas = [];

  if (motivo) {
    linhas.push(`Verificação real em sites oficiais, OpenStreetMap e fontes públicas da web (${motivo}).`);
  }
  const raiosTxt = Array.isArray(raiosConsultados) && raiosConsultados.length > 1
    ? ` · Ampliação progressiva: ${raiosConsultados.map(r => r + ' km').join(' → ')}`
    : (raioUsadoKm ? ` · Raio consultado: até ${Core.formatarKm(raioUsadoKm)}` : '');
  linhas.push(`Pedido: "${pedido || ''}" · Região: ${destino || 'referência Brasil'}${limiteKm ? ` · Limite respeitado: até ${Core.formatarKm(limiteKm)}` : raiosTxt}.`);
  if (semOrigemUsuario) {
    linhas.push('ℹ️ Nenhuma cidade foi digitada e a localização não foi liberada — exibindo lugares reais verificados como referência (digite sua cidade ou bairro em "Sua cidade ou bairro" para calcular distâncias exatas perto de você).');
  }
  if (Array.isArray(sitesVerificados) && sitesVerificados.length) {
    linhas.push(`Sites oficiais conferidos nesta busca (${sitesVerificados.length}): ${sitesVerificados.slice(0, 8).join(', ')}.`);
  }
  linhas.push('');

  const comConfirmacao = (evidencias || []).filter(e => e.confirmado.length > 0);
  const ordenados = [...(evidencias || [])].sort((a, b) =>
    (b.confirmado.length - a.confirmado.length) ||
    (a.negado.length - b.negado.length) ||
    ((a.distanciaKm ?? 999) - (b.distanciaKm ?? 999))
  );

  if (limiteKm && attrs.length && comConfirmacao.length === 0) {
    linhas.push(`⚠️ Dentro do limite pedido de até ${Core.formatarKm(limiteKm)}, nenhum lugar confirmou "${attrs.join(', ')}" nas fontes consultadas (mapa, sites oficiais e web).`);
    linhas.push('Você pode tocar no botão "Ampliar raio" abaixo para a IA procurar além desse limite.');
    linhas.push('');
  }

  if (ordenados.length) {
    linhas.push(comConfirmacao.length
      ? `✅ Encontrei ${comConfirmacao.length} lugar(es) com confirmação em fonte real (de ${ordenados.length} analisados):`
      : `📋 Analisei ${ordenados.length} lugar(es) reais na região (confira o que foi divulgado e o que precisa confirmar no local):`);
    linhas.push('');
    ordenados.slice(0, 6).forEach((ev, idx) => {
      linhas.push(`${idx + 1}. ${ev.nome} (${ev.categoria || 'Lugar'}) — ${semOrigemUsuario ? 'distância depende da sua cidade' : Core.formatarKm(ev.distanciaKm)}`);
      linhas.push(`   • Endereço: ${ev.endereco} · Horário: ${ev.horarioStatus.rotulo}${ev.horario !== 'não divulgado' ? ' (' + ev.horario + ')' : ''}`);
      if (ev.confirmado.length) {
        linhas.push(`   • Confirmado: ${ev.confirmado.map(c => `${c.atributo} — fonte: ${c.fonte}${c.url ? ' (' + c.url + ')' : ''}`).join('; ')}`);
      }
      if (ev.negado.length) {
        linhas.push(`   • Não possui (confirmado): ${ev.negado.map(n => `${n.atributo} — fonte: ${n.fonte}${n.url ? ' (' + n.url + ')' : ''}`).join('; ')}`);
      }
      if (ev.naoDivulgado.length) {
        linhas.push(`   • Não divulgado: ${ev.naoDivulgado.join(', ')}`);
      }
      linhas.push(`   • Preço: ${ev.preco ? `${ev.preco.texto} (fonte: ${ev.preco.fonte})` : 'não divulgado'} · Nota: ${ev.nota ? `${ev.nota.texto} (fonte: ${ev.nota.fonte})` : 'não divulgado'}`);
      if (ev.promo) {
        linhas.push(`   • Promoção divulgada: ${ev.promo.texto} (fonte: ${ev.promo.fonte})`);
      }
      linhas.push(`   • Telefone: ${ev.telefone} · Site: ${ev.site}`);
      linhas.push('');
    });
  } else {
    linhas.push(limiteKm
      ? `Nenhum lugar desta categoria foi localizado dentro de ${Core.formatarKm(limiteKm)}.`
      : `Nenhum lugar desta categoria confirmou o pedido até ${Core.formatarKm(raioUsadoKm || 100)} nas fontes consultadas agora.`);
    linhas.push('');
  }

  // Fontes web extras com evidência confirmada (útil quando a região tem cobertura parcial no OSM)
  const webComEv = (paginasWeb || []).filter(p => p.evidencia && (p.evidencia.confirmado.length || p.evidencia.preco || p.evidencia.nota));
  const listaWebMostrar = webComEv.length ? webComEv : (paginasWeb || []);
  if (listaWebMostrar.length) {
    linhas.push('Fontes públicas na web consultadas para este pedido:');
    listaWebMostrar.slice(0, 5).forEach((p, idx) => {
      const detalhes = [];
      if (p.evidencia && p.evidencia.confirmado.length) {
        detalhes.push('menciona: ' + p.evidencia.confirmado.map(c => c.atributo).join(', '));
      }
      if (p.evidencia && p.evidencia.preco) detalhes.push('preço: ' + p.evidencia.preco.texto);
      if (p.evidencia && p.evidencia.nota) detalhes.push('nota: ' + p.evidencia.nota.texto);
      linhas.push(`• ${idx + 1}. ${p.titulo} (${dominioDe(p.link)})${detalhes.length ? ' — ' + detalhes.join(' · ') : ''} — ${p.link}`);
    });
    linhas.push('');
  }

  linhas.push('Transparência: só marcamos como confirmado o que aparece no site oficial, OpenStreetMap ou fonte pública citada; todo o resto fica como "não divulgado".');
  return linhas.join('\n').trim();
}

function montarTextoComparacao(evidencias, companhia, motivo) {
  const linhas = [
    `Comparação lado a lado de ${evidencias.length} lugares reais${motivo ? ' (' + motivo + ')' : ''}.`,
    `Companhia: ${companhia || 'não informada'}.`,
    ''
  ];
  evidencias.forEach((ev, idx) => {
    linhas.push(`${idx + 1}) ${ev.nome} (${ev.categoria || 'Lugar'}) — ${Core.formatarKm(ev.distanciaKm)}`);
    linhas.push(`   • Endereço: ${ev.endereco}`);
    linhas.push(`   • Horário: ${ev.horarioStatus.rotulo}${ev.horario !== 'não divulgado' ? ' (' + ev.horario + ')' : ''}`);
    linhas.push(`   • Preço: ${ev.preco ? `${ev.preco.texto} (fonte: ${ev.preco.fonte})` : 'não divulgado'}`);
    linhas.push(`   • Nota/Avaliação: ${ev.nota ? `${ev.nota.texto} (fonte: ${ev.nota.fonte})` : 'não divulgado'}`);
    linhas.push(`   • Confirmado: ${ev.confirmado.length ? ev.confirmado.map(c => `${c.atributo} (${c.fonte})`).join(', ') : 'nenhuma comodidade específica divulgada'}`);
    if (ev.negado.length) {
      linhas.push(`   • Não possui: ${ev.negado.map(n => `${n.atributo} (${n.fonte})`).join(', ')}`);
    }
    linhas.push(`   • Telefone: ${ev.telefone} · Site: ${ev.site}`);
    linhas.push('');
  });
  const comDist = evidencias.filter(e => e.distanciaKm != null).sort((a, b) => a.distanciaKm - b.distanciaKm);
  const comPreco = evidencias.filter(e => e.preco).sort((a, b) => a.preco.valor - b.preco.valor);
  const comNota = evidencias.filter(e => e.nota).sort((a, b) => b.nota.valor - a.nota.valor);
  linhas.push('Veredito objetivo pelas fontes reais:');
  if (comDist.length) linhas.push(`• Mais próximo: ${comDist[0].nome} (${Core.formatarKm(comDist[0].distanciaKm)}).`);
  if (comPreco.length) linhas.push(`• Menor preço divulgado: ${comPreco[0].nome} (${comPreco[0].preco.texto}, fonte: ${comPreco[0].preco.fonte}).`);
  else linhas.push('• Preço: não divulgado nas fontes consultadas — confirmar no site/telefone.');
  if (comNota.length) linhas.push(`• Melhor nota divulgada: ${comNota[0].nome} (${comNota[0].nota.texto}, fonte: ${comNota[0].nota.fonte}).`);
  else linhas.push('• Nota/avaliação: não divulgada nas fontes consultadas.');
  return linhas.join('\n').trim();
}

function montarFallbackConcierge({ pedido, destino, lugares, evidencias, memoriaUsuario, paradasSugeridas, orcamentoInfo, substitutoInfo }) {
  const linhas = [];
  const mem = memoriaUsuario || {};
  if (substitutoInfo && substitutoInfo.novo) {
    linhas.push(`🔄 Troca automática de parada pronta!`);
    if (substitutoInfo.anterior) {
      linhas.push(`• Parada substituída: ${substitutoInfo.anterior.nome} (motivo: ${substitutoInfo.motivo || 'fechada/indisponível'}).`);
    }
    linhas.push(`• Nova opção real: ${substitutoInfo.novo.nome} (${substitutoInfo.novo.categoria || 'Lugar'}) — ${Core.formatarKm(substitutoInfo.novo.distanciaKm)}`);
    linhas.push(`• Horário: ${substitutoInfo.statusNovo.rotulo}${substitutoInfo.novo.horario !== 'não divulgado' ? ' (' + substitutoInfo.novo.horario + ')' : ''}`);
    linhas.push(`• Endereço: ${Core.campoOuNaoDivulgado(substitutoInfo.novo.endereco)}`);
    linhas.push(`• Preço: não divulgado · Nota: não divulgado (confirme no site ou telefone antes de ir).`);
    return linhas.join('\n');
  }

  if (orcamentoInfo) {
    linhas.push(`🥂 Plano da noite em ${destino || 'sua região'} — Orçamento alvo: R$ ${orcamentoInfo.orcamentoAlvo}`);
    if (mem.atributos && mem.atributos.length) {
      linhas.push(`(Considerando suas preferências salvas neste aparelho: ${mem.atributos.join(', ')})`);
    }
    linhas.push('');
    if (orcamentoInfo.jantar.lugar) {
      const j = orcamentoInfo.jantar.lugar;
      const stJ = Core.avaliarHorarioOSM(j.horario);
      linhas.push(`1) Jantar: ${j.nome} — ${Core.formatarKm(j.distanciaKm)} · ${stJ.rotulo}`);
      linhas.push(`   • Preço: ${orcamentoInfo.jantar.precoDivulgado ? `${orcamentoInfo.jantar.precoDivulgado.texto} (fonte: ${orcamentoInfo.jantar.precoDivulgado.fonte})` : 'não divulgado (confirmar no local)'}`);
      linhas.push(`   • Endereço: ${Core.campoOuNaoDivulgado(j.endereco)}`);
    } else {
      linhas.push('1) Jantar: nenhum restaurante carregado nesta região agora.');
    }
    linhas.push('');
    if (orcamentoInfo.motel.lugar) {
      const m = orcamentoInfo.motel.lugar;
      const stM = Core.avaliarHorarioOSM(m.horario);
      linhas.push(`2) Motel / descanso: ${m.nome} — ${Core.formatarKm(m.distanciaKm)} · ${stM.rotulo}`);
      linhas.push(`   • Preço: ${orcamentoInfo.motel.precoDivulgado ? `${orcamentoInfo.motel.precoDivulgado.texto} (fonte: ${orcamentoInfo.motel.precoDivulgado.fonte})` : 'não divulgado (confirmar no local)'}`);
      linhas.push(`   • Endereço: ${Core.campoOuNaoDivulgado(m.endereco)}`);
    } else {
      linhas.push('2) Motel / descanso: nenhum motel carregado nesta região agora.');
    }
    linhas.push('');
    linhas.push(`3) Transporte (ESTIMATIVA): ${orcamentoInfo.transporte.rotulo}`);
    linhas.push('');
    if (orcamentoInfo.faltamDivulgar.length) {
      linhas.push(`Resumo honesto do orçamento (R$ ${orcamentoInfo.orcamentoAlvo}):`);
      linhas.push(`• Valores divulgados encontrados: R$ ${orcamentoInfo.totalDivulgado.toFixed(0)} + transporte estimado (~R$ ${orcamentoInfo.transporte.medio || 0}).`);
      linhas.push(`• Faltam divulgar preço oficial: ${orcamentoInfo.faltamDivulgar.join(' e ')}.`);
      linhas.push(`• Saldo estimado para cobrir o que não tem preço divulgado: cerca de R$ ${Math.max(0, Math.round(orcamentoInfo.saldoParaFaltantes))}.`);
    } else {
      linhas.push(`Total com preços divulgados + transporte estimado: ~R$ ${Math.round(orcamentoInfo.totalComTransporteEstimado)} (${orcamentoInfo.dentroDoOrcamento ? 'dentro' : 'acima'} do orçamento de R$ ${orcamentoInfo.orcamentoAlvo}).`);
    }
    linhas.push('');
    linhas.push('Se alguma parada estiver fechada ou lotada, toque em "Fechou/Lotou — trocar" que eu substituo na hora.');
    return linhas.join('\n');
  }

  linhas.push(`🤖 Concierge Radar PVSR — "${pedido || ''}" (${destino || 'sua região'})`);
  if (mem.atributos && mem.atributos.length) {
    linhas.push(`Preferências salvas no aparelho levadas em conta: ${mem.atributos.join(', ')}.`);
  }
  linhas.push('');
  const lista = (paradasSugeridas && paradasSugeridas.length ? paradasSugeridas : (lugares || []).slice(0, 4));
  if (!lista.length) {
    linhas.push('Ainda não tenho lugares reais carregados nessa região. Digite sua cidade no radar ou toque em "Perto agora" que eu monto na hora.');
    return linhas.join('\n');
  }
  lista.forEach((l, idx) => {
    const st = Core.avaliarHorarioOSM(l.horario);
    const ev = (evidencias || []).find(e => Core.normalizarTexto(e.nome) === Core.normalizarTexto(l.nome));
    linhas.push(`${idx + 1}. ${l.nome} (${l.categoria || 'Lugar'}) — ${Core.formatarKm(l.distanciaKm)} · ${st.rotulo}`);
    linhas.push(`   • Endereço: ${Core.campoOuNaoDivulgado(l.endereco)}`);
    if (ev && ev.confirmado.length) {
      linhas.push(`   • Confirmado: ${ev.confirmado.map(c => `${c.atributo} (${c.fonte})`).join(', ')}`);
    }
    linhas.push(`   • Preço: ${ev && ev.preco ? `${ev.preco.texto} (${ev.preco.fonte})` : 'não divulgado'} · Nota: ${ev && ev.nota ? `${ev.nota.texto} (${ev.nota.fonte})` : 'não divulgado'}`);
  });
  linhas.push('');
  linhas.push('Quer trocar alguma parada, filtrar por orçamento ou ajustar se algum lugar fechou? É só pedir por texto ou voz.');
  return linhas.join('\n');
}

function montarTextoIdeiasReal({ lugar, evidencias, pedido, companhia, destino, raiosConsultados, motivo }) {
  const listaEv = Array.isArray(evidencias) ? evidencias.filter(Boolean) : [];
  if (!listaEv.length && lugar) {
    return Core.montarFallbackIdeias({ lugar, pedido, companhia, motivo });
  }
  const alvoUnico = lugar || (listaEv.length === 1 ? listaEv[0] : null);
  const linhas = [];
  if (alvoUnico) {
    linhas.push(`💡 Ideias reais para ${alvoUnico.nome}${destino ? ' (' + destino + ')' : ''}`);
  } else {
    const raiosTxt = Array.isArray(raiosConsultados) && raiosConsultados.length
      ? ` · raio consultado: até ${raiosConsultados[raiosConsultados.length - 1]} km`
      : '';
    linhas.push(`💡 Ideias com IA em ${destino || 'sua região'}${raiosTxt}`);
  }
  if (pedido) linhas.push(`Pergunta: "${pedido}"${companhia ? ' · Companhia: ' + companhia : ''}`);
  if (motivo) linhas.push(`(${motivo})`);
  linhas.push('');

  if (listaEv.length) {
    linhas.push(alvoUnico
      ? `1) O que ${alvoUnico.nome} confirma oferecer (fontes conferidas):`
      : `1) O que os lugares reais encontrados confirmam oferecer (fontes conferidas):`);
    listaEv.slice(0, 5).forEach((ev, idx) => {
      const distTxt = ev.distanciaKm != null ? Core.formatarKm(ev.distanciaKm) : 'distância não divulgada';
      const stTxt = ev.horarioStatus ? ev.horarioStatus.rotulo : Core.avaliarHorarioOSM(ev.horario).rotulo;
      linhas.push(`${alvoUnico ? '•' : (idx + 1) + '.'} ${ev.nome}${ev.categoria ? ' (' + ev.categoria + ')' : ''} — ${distTxt} · ${stTxt}`);
      linhas.push(`   • Endereço: ${Core.campoOuNaoDivulgado(ev.endereco)}`);
      if (ev.confirmado && ev.confirmado.length) {
        linhas.push(`   • Confirmado: ${ev.confirmado.map(c => `${c.atributo} (${c.fonte}${c.url ? ' — ' + c.url : ''})`).join('; ')}`);
      } else {
        linhas.push(`   • Comodidades extras: não divulgadas nas fontes consultadas.`);
      }
      if (ev.negado && ev.negado.length) {
        linhas.push(`   • Não possui (segundo fonte): ${ev.negado.map(n => `${n.atributo} (${n.fonte})`).join('; ')}`);
      }
      linhas.push(`   • Preço: ${ev.preco ? `${ev.preco.texto} (${ev.preco.fonte})` : 'não divulgado'} · Nota: ${ev.nota ? `${ev.nota.texto} (${ev.nota.fonte})` : 'não divulgado'}`);
      if (ev.telefone && ev.telefone !== 'não divulgado') linhas.push(`   • Telefone: ${ev.telefone}`);
      if (ev.site && ev.site !== 'não divulgado') linhas.push(`   • Site oficial: ${ev.site}`);
    });
  } else {
    linhas.push('1) O que foi confirmado nas fontes:');
    linhas.push(`• Nenhum lugar específico retornou do mapa para "${pedido || 'esse pedido'}" em ${destino || 'sua região'} agora — nada foi inventado.`);
  }

  linhas.push('');
  linhas.push('2) Ideias pra fazer diferente:');

  const textoCat = Core.normalizarTexto([
    alvoUnico && alvoUnico.categoria,
    alvoUnico && alvoUnico.nome,
    listaEv[0] && listaEv[0].categoria,
    pedido
  ].filter(Boolean).join(' '));
  const confNomes = new Set(
    listaEv.flatMap(ev => (ev.confirmado || []).map(c => Core.normalizarTexto(c.atributo)))
  );
  const temHidro = [...confNomes].some(x => /hidro|jacuzzi|ofuro|banheira/.test(x));
  const temPiscina = [...confNomes].some(x => /piscina/.test(x));
  const temAreaExterna = [...confNomes].some(x => /externa|varanda|terraco|jardim/.test(x));
  const ehMotel = /motel|suite|pernoite/.test(textoCat);
  const ehBar = /\bbar\b|pub|chopp|drinks|balada|noite/.test(textoCat);
  const ehComer = /restaur|comer|jantar|almoc|cafe|pizza|churrasc|gastronom|bistro/.test(textoCat);
  const nomeRef = alvoUnico ? alvoUnico.nome : (listaEv[0] ? listaEv[0].nome : 'o lugar escolhido');

  if (ehMotel) {
    linhas.push(`• Ideia 1 (Clima de chegada): Monte uma playlist combinando com a noite de vocês antes de sair e ligue antes para confirmar disponibilidade de suíte e valores (preço e decoração especial: confirmar no local se não divulgado acima).`);
    linhas.push(temHidro
      ? `• Ideia 2 (Aproveitar a hidro confirmada): Como há confirmação de hidro em fonte real acima, confirme na recepção qual suíte inclui hidromassagem/ofurô e leve sais ou espumas compatíveis se o local permitir.`
      : `• Ideia 2 (Conferir comodidades da suíte): Pergunte na recepção ou site oficial quais suítes têm hidro, teto solar ou piscina (não divulgado/confirmar no local antes de ir).`);
    if (temPiscina) {
      linhas.push(`• Ideia 3 (Suíte com piscina confirmada): Aproveite o período estendido ou pernoite para curtir a piscina com calma sem correria.`);
    } else {
      linhas.push(`• Ideia 3 (Roteiro em 2 tempos): Combine um jantar leve antes por perto e vá para ${nomeRef} sem pressa, fechando a noite com sobremesa ou café da manhã (se o local oferecer — confirmar no local).`);
    }
    linhas.push(`• Ideia 4 (Jogo de perguntas / conversa diferente): Leve um mini-jogo de casal ou lista de 10 perguntas surpresa para sair da rotina e deixar a noite mais leve e divertida.`);
  } else if (ehBar) {
    linhas.push(`• Ideia 1 (Degustação às cegas): Cada um escolhe o próximo drink ou petisco para o outro experimentar em ${nomeRef}, comparando sabores (cardápio/preço: confirmar no local se não divulgado).`);
    linhas.push(temAreaExterna
      ? `• Ideia 2 (Área externa confirmada): Chegue um pouco antes do horário de pico para pegar mesa na área externa/varanda confirmada nas fontes.`
      : `• Ideia 2 (Melhor horário): Cheque o horário de funcionamento acima e chegue no início do movimento para escolher o melhor lugar.`);
    linhas.push(`• Ideia 3 (Desafio do roteiro curto): Comece por um petisco em ${nomeRef} e feche a noite com uma caminhada ou sobremesa em um segundo ponto próximo da lista.`);
    linhas.push(`• Ideia 4 (Sem celular por 45 min): Combine um intervalo sem telas para aproveitar música, conversa e ambiente de verdade.`);
  } else if (ehComer) {
    linhas.push(`• Ideia 1 (Menu compartilhado): Em vez de pratos individuais, peçam 1 entrada + 2 pratos diferentes para dividir e provar mais sabores em ${nomeRef} (valores: conferir no local se não divulgado).`);
    linhas.push(temAreaExterna
      ? `• Ideia 2 (Mesa ao ar livre): Como há confirmação de área externa/varanda, peça mesa fora para um clima mais descontraído.`
      : `• Ideia 2 (Reserva inteligente): Ligue antes para confirmar fila, mesa mais reservada e se há opções para restrições alimentares (não divulgado).`);
    linhas.push(`• Ideia 3 (Sobremesa em outro ponto): Faça o prato principal em ${nomeRef} e estique o passeio para um café ou sorveteria por perto.`);
    linhas.push(`• Ideia 4 (Brinde temático): Escolha um tema da conversa (próxima viagem, metas do ano ou memórias marcantes) para transformar um jantar comum em ocasião especial.`);
  } else {
    linhas.push(`• Ideia 1 (Passeio com tempo livre): Separe pelo menos 1h30 em ${nomeRef} sem olhar relógio para explorar detalhes que normalmente passam batido.`);
    linhas.push(`• Ideia 2 (Foto com propósito): Escolha 3 ângulos diferentes para registrar o passeio sem ficar preso no celular o tempo todo.`);
    linhas.push(`• Ideia 3 (Combo em 2 paradas): Combine ${nomeRef} com um café, restaurante ou bar próximo (use o botão Mapa GPS nos cartões abaixo).`);
    linhas.push(`• Ideia 4 (Conferir antes de sair): Verifique horário, estacionamento e ingresso/preço no telefone ou site oficial quando marcados como não divulgados.`);
  }

  return linhas.join('\n');
}

/* ===== IA em fluxo: Gemini (stream) com fallback Groq (stream) ===== */
async function lerFluxoSSE(resposta, aoTexto) {
  const leitor = resposta.body.getReader();
  const decod = new TextDecoder();
  let resto = '';
  let total = '';
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    resto += decod.decode(value, { stream: true });
    let corte;
    while ((corte = resto.indexOf('\n')) >= 0) {
      const linha = resto.slice(0, corte).trim();
      resto = resto.slice(corte + 1);
      if (!linha.startsWith('data:')) continue;
      const dados = linha.slice(5).trim();
      if (!dados || dados === '[DONE]') continue;
      let j;
      try { j = JSON.parse(dados); } catch (e) { continue; }
      const pedaco =
        j?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') ||
        j?.choices?.[0]?.delta?.content || '';
      if (pedaco) { total += pedaco; aoTexto(total); }
    }
  }
  return total;
}

function esperar(ms) {
  return new Promise(ok => setTimeout(ok, ms));
}

async function chamarGemini(chave, prompt, maxTokens, aoParcial, falhas, prazoRestante) {
  const modelos = ['gemini-3.5-flash-lite', 'gemini-helium', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'];
  for (const modelo of modelos) {
    const resta = prazoRestante();
    if (resta < 2500) break;
    const teto = Math.min(9500, resta - 1000);
    for (let tentativa = 0; tentativa < 2; tentativa++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), teto);
      try {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:streamGenerateContent?alt=sse`, {
          method: 'POST', signal: ctrl.signal,
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': chave },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { maxOutputTokens: maxTokens, temperature: 0.35 }
          })
        });
        if (!r.ok || !r.body) {
          falhas.push('Gemini ' + modelo + ' respondeu ' + r.status);
          if ([400, 401, 403, 404].includes(r.status)) break;
          if (tentativa === 0 && prazoRestante() > 4000) { await esperar(450); continue; }
          break;
        }
        const texto = await lerFluxoSSE(r, aoParcial);
        if (texto.trim()) return texto;
        falhas.push('Gemini ' + modelo + ' respondeu vazio');
        break;
      } catch (e) {
        falhas.push('Gemini ' + modelo + ': ' + (e.name === 'AbortError' ? 'tempo esgotado' : 'falha de rede'));
        if (tentativa === 0 && prazoRestante() > 4000) { await esperar(400); continue; }
      } finally {
        clearTimeout(timer);
      }
    }
  }
  return '';
}

async function chamarGroqUm(modeloGroq, chave, prompt, maxTokens, aoParcial, falhas, teto) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.max(2500, teto));
  try {
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST', signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${chave}` },
      body: JSON.stringify({
        model: modeloGroq, stream: true, max_tokens: maxTokens, temperature: 0.35,
        messages: [{ role: 'user', content: prompt }]
      })
    });
    if (!r.ok || !r.body) { falhas.push('Groq ' + modeloGroq + ' respondeu ' + r.status); return ''; }
    return await lerFluxoSSE(r, aoParcial);
  } catch (e) {
    falhas.push('Groq ' + modeloGroq + ': ' + (e.name === 'AbortError' ? 'tempo esgotado' : 'falha de rede'));
    return '';
  } finally {
    clearTimeout(timer);
  }
}

async function chamarGroq(chave, prompt, maxTokens, aoParcial, falhas, prazoRestante) {
  for (const modeloGroq of ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b', 'llama-3.1-8b-instant']) {
    const resta = prazoRestante();
    if (resta < 2500) break;
    const r = await chamarGroqUm(modeloGroq, chave, prompt, maxTokens, aoParcial, falhas, Math.min(9000, resta - 800));
    if (r && r.trim()) return r;
  }
  return '';
}

async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ erro: 'Use POST' });
  const inicioReq = Date.now();
  const prazoRestante = () => Math.max(0, 42000 - (Date.now() - inicioReq));

  const corpo = req.body || {};
  const {
    tarefa, destino, cidade, clima, companhia, lugares, pedido, interpretado,
    lugar, stream, limiteKm, raioUsadoKm, memoriaUsuario, historicoChat,
    orcamentoAlvo, paradasAtuais, origem
  } = corpo;

  const querMotel = Core.ehPedidoMotel(pedido, interpretado && interpretado.categoria) ||
    (lugar && Core.ehPedidoMotel(pedido, lugar.categoriaId));
  const listaBruta = Array.isArray(lugares) ? lugares : [];
  const listaBase = (tarefa === 'verificar_preco' || tarefa === 'concierge' || tarefa === 'comparar')
    ? listaBruta.slice(0, 30)
    : Core.filtrarLugaresPorCategoria(listaBruta, interpretado && interpretado.categoria, pedido).slice(0, 30);
  const lugarSeguro = (lugar && (!querMotel || Core.ehMotelEstrito(lugar))) ? lugar : null;
  const querFluxo = stream === true;

  if (querFluxo) {
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no'
    });
  }
  const evento = obj => { if (querFluxo && !res.writableEnded) res.write(JSON.stringify(obj) + '\n'); };
  const etapa = (fase, texto) => evento({ tipo: 'etapa', fase, texto });
  const terminar = resultado => {
    if (querFluxo) {
      if (!res.writableEnded) {
        evento({ tipo: 'fim', ...resultado });
        res.end();
      }
    } else {
      res.status(200).json(resultado);
    }
  };

  let evidenciasColetadas = [];
  let paginasWebColetadas = [];
  let paradasSugeridas = [];
  let orcamentoInfo = null;
  let substitutoInfo = null;
  let origemResolvida = (origem && origem.lat != null && origem.lon != null) ? origem : null;
  let lugaresDescobertos = [];
  let raioFinalKm = Number(limiteKm) > 0 ? Number(limiteKm) : (Number(raioUsadoKm) || 12);
  let raiosConsultados = [];
  let sitesVerificados = [];
  let destinoEfetivo = String(destino || cidade || '').trim();
  let semOrigemUsuario = false;

  try {
    // 1) TAREFA DEDICADA: verificar preços e promoções divulgados (Favoritos & Modo Casal)
    if (tarefa === 'verificar_preco') {
      const alvos = listaBase.slice(0, 6);
      etapa('site', `Conferindo sites oficiais e fontes públicas de ${alvos.length} lugar(es) para preços/promoções divulgados…`);
      const verificacoes = await Promise.all(alvos.map(l =>
        investigarLugarCompleto(l, destino, [], { buscarWeb: true, buscarPreco: true })
      ));
      const comPreco = verificacoes.filter(v => v.preco || v.promo);
      const texto = comPreco.length
        ? comPreco.map(v =>
            `• ${v.nome}: ${v.preco ? v.preco.texto + ' (fonte: ' + v.preco.fonte + ')' : ''}` +
            `${v.promo ? ' · Promoção: ' + v.promo.texto + ' (fonte: ' + v.promo.fonte + ')' : ''}`
          ).join('\n')
        : 'Nenhum preço ou promoção foi encontrado divulgado nas fontes oficiais/públicas consultadas agora — nenhum alerta inventado.';
      return terminar({
        fonte: 'Sites oficiais + Web pública',
        contingencia: false,
        texto,
        verificacoes
      });
    }

    const chaveResposta = JSON.stringify({
      tarefa, destino, cidade,
      origem: origemResolvida ? [Number(origemResolvida.lat).toFixed(3), Number(origemResolvida.lon).toFixed(3)] : null,
      clima, companhia, pedido, interpretado, limiteKm, raioUsadoKm,
      orcamentoAlvo,
      memoria: memoriaUsuario ? { a: memoriaUsuario.atributos, o: memoriaUsuario.orcamento } : null,
      lugar: lugarSeguro ? lugarSeguro.nome : null,
      lugares: listaBase.slice(0, 12).map(l => l.nome)
    });
    const guardada = cacheResposta.get(chaveResposta);
    if (guardada && Date.now() - guardada.t < TTL && tarefa !== 'concierge') {
      etapa('montando', 'Resposta igual guardada da última procura — usando na hora.');
      return terminar({ ...guardada.resultado, cache: true });
    }

    const regraMotel = querMotel
      ? '\nREGRA ABSOLUTA DE MOTEL: o pedido é SOMENTE para MOTEL. NUNCA recomende, mencione ou compare hotel, hostel, pousada, guest house, apartamento, flat ou resort.'
      : '';

    let prompt = '';
    let maxTokens = 2000;

    if (tarefa === 'ideias') {
      maxTokens = 2000;
      const entIdeia = Core.interpretarLivre(pedido || '', null);
      const attrsIdeia = Array.isArray(entIdeia.comodidades) ? entIdeia.comodidades : [];
      const alvo = lugarSeguro || lugar;

      if (alvo) {
        etapa('conferindo', 'Abrindo o site oficial de ' + alvo.nome + ' e conferindo fontes reais…');
        let perfilGuiaUrl = '';
        const ehMotelAlvo = Core.ehMotelEstrito(alvo);
        const attrsAlvo = attrsIdeia.length
          ? attrsIdeia
          : (ehMotelAlvo
            ? ['hidro', 'piscina', 'sauna', 'churrasqueira', 'estacionamento']
            : ['área externa', 'pet friendly', 'estacionamento', 'música ao vivo', 'acessibilidade']);
        if (ehMotelAlvo) {
          const cidadeRef = String(destinoEfetivo || cidade || entIdeia.regiao || alvo.endereco || '').trim();
          const perfisGuia = cidadeRef ? await buscarPerfisGuiaMoteisCidade(cidadeRef).catch(() => []) : [];
          perfilGuiaUrl = encontrarPerfilGuiaParaLugar(alvo, perfisGuia);
        }
        const ev = await investigarLugarCompleto(alvo, destinoEfetivo || cidade || '', attrsAlvo, {
          buscarWeb: true,
          buscarPreco: true,
          perfilGuiaUrl,
          aoVerificarSite: (nomeL, dom) => {
            const rot = `${nomeL} (${dom})`;
            if (!sitesVerificados.includes(rot)) sitesVerificados.push(rot);
            etapa('site', `Conferindo site oficial: ${nomeL} (${dom})…`);
          }
        });
        evidenciasColetadas = [ev];
        lugaresDescobertos = [alvo];
        prompt = `Você é a IA do Radar PVSR. A pessoa perguntou: "${pedido || 'o que posso fazer de diferente aqui?'}"
Companhia: ${companhia || 'não dita'}. Lugar real conferido:
${formatarFichaParaPrompt(ev, 0)}

Responda em pt-BR, direto e claro, em duas partes (sem cortar):
1) "O que o lugar confirma oferecer:" — só comodidades/preços/serviços presentes na ficha acima, citando a fonte exata. Se nada foi confirmado, diga claramente.
2) "Ideias pra fazer diferente:" — 4 a 6 ideias criativas e respeitosas, cada uma marcada como ideia. Se depender de algo não confirmado, diga "se tiver X (não confirmado)".
REGRAS DURAS: nunca invente comodidade, preço, nota ou horário; quando ausente diga "não divulgado".${regraMotel}`;
      } else {
        // Pergunta livre de ideias SEM varredura prévia: usa cidade/GPS escolhidos ou cidade citada na pergunta (ZERO cidade-base fixa!)
        const textoRegiao = String(entIdeia.regiao || cidade || destino || '').trim();
        if ((!origemResolvida || (textoRegiao && !Core.mesmaRegiao(origemResolvida, textoRegiao))) && textoRegiao && !/^sua\s+localiza/i.test(textoRegiao)) {
          etapa('buscando', `Geocodificando ponto de partida: ${textoRegiao}…`);
          const geo = await geocodificarServidor(textoRegiao);
          if (geo) {
            origemResolvida = geo;
            destinoEfetivo = geo.nome || textoRegiao;
          }
        }
        if (!destinoEfetivo && origemResolvida && origemResolvida.nome) {
          destinoEfetivo = origemResolvida.nome;
        }
        if (!origemResolvida) {
          semOrigemUsuario = true;
          const msgPedirOrigem = textoRegiao
            ? `Não consegui localizar "${textoRegiao}" no mapa agora. Confira o nome da cidade/bairro no topo ou libere sua localização GPS para receber ideias reais.`
            : `Para gerar ideias reais sem precisar de varredura prévia, escolha primeiro seu ponto de partida no topo:\n• Digite sua cidade, bairro ou endereço em "Sua cidade ou bairro", OU\n• Toque em "📍 Usar minha localização" (GPS), OU\n• Cite a cidade na própria pergunta (ex.: "ideias de restaurante romântico em Curitiba").\n\nO Radar PVSR não assume nenhuma cidade fixa.`;
          return terminar({
            fonte: 'Ponto de partida necessário',
            contingencia: false,
            precisaOrigem: true,
            semOrigemUsuario: true,
            texto: msgPedirOrigem,
            evidencias: [],
            fontesWeb: [],
            lugaresDescobertos: [],
            origemResolvida: null,
            raioUsadoKm: null,
            raiosConsultados: [],
            sitesVerificados: []
          });
        }

        const catId = entIdeia.categoria || 'comer';
        const catInfo = CATS_SERVER[catId] || CATS_SERVER.comer;
        const limKmNum = Number(entIdeia.limiteKm) > 0 ? Number(entIdeia.limiteKm) : null;
        const raiosPlano = Core.planejarRaiosBusca(limKmNum, catId).slice(0, 3);
        const poolCandidatos = [...listaBase].map(l => ({
          ...l,
          distanciaKm: (l.lat != null && l.lon != null)
            ? Number((Core.distKm(origemResolvida, { lat: Number(l.lat), lon: Number(l.lon) }) || 0).toFixed(2))
            : l.distanciaKm
        })).filter(l => l.distanciaKm == null || l.distanciaKm <= (limKmNum || 60));

        const promessaGuiaMoteis = (catId === 'motel')
          ? buscarPerfisGuiaMoteisCidade(destinoEfetivo || textoRegiao).catch(() => [])
          : Promise.resolve([]);

        for (let rIdx = 0; rIdx < raiosPlano.length; rIdx++) {
          const raioKm = raiosPlano[rIdx];
          raioFinalKm = raioKm;
          if (!raiosConsultados.includes(raioKm)) raiosConsultados.push(raioKm);
          etapa('buscando', `Buscando ${catInfo.nome} reais em ${destinoEfetivo} (até ${raioKm} km) para embasar as ideias…`);
          let achadosRaio = await buscarOverpassServidor(catId, origemResolvida, raioKm, 45);
          if (limKmNum) achadosRaio = achadosRaio.filter(l => l.distanciaKm != null && l.distanciaKm <= limKmNum);
          if (!achadosRaio.length) {
            achadosRaio = await buscarPoisNominatimPhoton(catId, textoRegiao || destinoEfetivo, origemResolvida, limKmNum || raioKm);
          }
          if (achadosRaio.length) poolCandidatos.push(...achadosRaio);
          const dedup = Core.filtrarLugaresPorCategoria(Core.deduplicarLugares(poolCandidatos), catId, pedido)
            .filter(l => !limKmNum || (l.distanciaKm != null && l.distanciaKm <= limKmNum));
          lugaresDescobertos = dedup.slice(0, 15);
          if (lugaresDescobertos.length >= 4 || limKmNum || prazoRestante() < 9000) break;
        }

        const perfisGuia = await promessaGuiaMoteis;
        const topParaInspecao = ordenarCandidatosParaInspecao(lugaresDescobertos, attrsIdeia)
          .sort((a, b) => {
            const ga = encontrarPerfilGuiaParaLugar(a, perfisGuia) ? 1 : 0;
            const gb = encontrarPerfilGuiaParaLugar(b, perfisGuia) ? 1 : 0;
            const sa = (a.site && a.site !== 'não divulgado') ? 1 : 0;
            const sb = (b.site && b.site !== 'não divulgado') ? 1 : 0;
            if ((sb + gb) !== (sa + ga)) return (sb + gb) - (sa + ga);
            return (a.distanciaKm ?? 999) - (b.distanciaKm ?? 999);
          })
          .slice(0, 4);

        if (topParaInspecao.length) {
          etapa('conferindo', `Conferindo sites oficiais e fontes públicas de ${topParaInspecao.length} lugar(es) reais em ${destinoEfetivo}…`);
          evidenciasColetadas = await investigarEmLotes(topParaInspecao, destinoEfetivo, attrsIdeia, {
            tamanhoLote: 4,
            buscarWeb: true,
            buscarPreco: true,
            perfisGuia,
            aoVerificarSite: (nomeL, dom) => {
              const rot = `${nomeL} (${dom})`;
              if (!sitesVerificados.includes(rot)) sitesVerificados.push(rot);
              etapa('site', `Conferindo site oficial: ${nomeL} (${dom})…`);
            }
          });
          evidenciasColetadas.sort((a, b) =>
            (b.confirmado.length - a.confirmado.length) ||
            ((a.distanciaKm ?? 999) - (b.distanciaKm ?? 999))
          );
        }

        const fichasTxt = evidenciasColetadas.length
          ? evidenciasColetadas.map((ev, i) => formatarFichaParaPrompt(ev, i)).join('\n')
          : '(nenhum lugar específico retornado pelo mapa agora — seja honesto e não invente lugares)';
        prompt = `Você é a IA do Radar PVSR. A pessoa perguntou em modo livre (sem varredura prévia): "${pedido || 'ideias legais perto de mim'}"
Ponto de partida real: ${destinoEfetivo}. Companhia: ${companhia || 'não dita'}.
Lugares reais conferidos em ${destinoEfetivo}:
${fichasTxt}

Responda em pt-BR, direto e claro, em duas partes (sem cortar):
1) "O que os lugares reais confirmam oferecer:" — cite até 4 lugares reais acima com distância e apenas comodidades/preços/serviços presentes nas fichas acima, citando a fonte exata.
2) "Ideias pra fazer diferente:" — 4 a 6 ideias práticas e criativas conectadas a esses lugares reais, cada uma marcada como ideia. Quando algo não estiver confirmado, escreva "não divulgado / confirmar no local".
REGRAS DURAS: nunca invente lugar, comodidade, preço, nota ou horário.${regraMotel}`;
      }
    } else if (tarefa === 'comparar' && listaBase.length >= 2) {
      const sel = listaBase.slice(0, 3);
      maxTokens = 2200;
      etapa('conferindo', `Abrindo sites oficiais e fontes públicas dos ${sel.length} lugares ao mesmo tempo…`);
      const attrsPedido = Core.interpretarLivre(pedido || '', null).comodidades;
      evidenciasColetadas = await Promise.all(sel.map(l =>
        investigarLugarCompleto(l, destino, attrsPedido, { buscarWeb: true, buscarPreco: true })
      ));
      const fichas = evidenciasColetadas.map((ev, i) => formatarFichaParaPrompt(ev, i)).join('\n');
      prompt = `Você é a IA do Radar PVSR. Compare estes ${sel.length} lugares reais lado a lado, em pt-BR claro e objetivo (sem cortar). Companhia: ${companhia || 'não dita'}.
${fichas}

Monte a comparação item a item: distância, horário/status, comodidades confirmadas (citando a fonte), o que não tem (se houver negação), preço divulgado, nota divulgada, contato — e feche com um veredito claro de qual escolher conforme o perfil de quem vai.
REGRAS DURAS: preço, nota, comodidade e horário só se estiverem nas fichas acima; senão escreva "não divulgado". Nunca invente.${regraMotel}`;
    } else if (tarefa === 'livre') {
      maxTokens = 2600;
      const ent = interpretado || Core.interpretarLivre(pedido || '', null);
      const catId = ent.categoria || 'comer';
      const catInfo = CATS_SERVER[catId] || CATS_SERVER.comer;
      const attrs = Array.isArray(ent.comodidades) ? ent.comodidades : [];
      const limKmNum = Number(limiteKm) > 0 ? Number(limiteKm) : null;
      const raiosPlano = Core.planejarRaiosBusca(limKmNum, catId);

      // 1) Resolve ponto de partida no servidor se o navegador não enviou coordenadas (ex.: cidade digitada sem GPS!)
      const textoRegiao = String(ent.regiao || cidade || destino || '').trim();
      if ((!origemResolvida || (textoRegiao && !Core.mesmaRegiao(origemResolvida, textoRegiao))) && textoRegiao && !/^sua\s+localiza/i.test(textoRegiao)) {
        etapa('buscando', `Geocodificando ponto de partida: ${textoRegiao}…`);
        const geo = await geocodificarServidor(textoRegiao);
        if (geo) {
          origemResolvida = geo;
          destinoEfetivo = geo.nome || textoRegiao;
        }
      }
      if (!destinoEfetivo && origemResolvida && origemResolvida.nome) {
        destinoEfetivo = origemResolvida.nome;
      }

      // SEM CIDADE-BASE FIXA: se não há GPS nem cidade digitada/no pedido, pede claramente ao usuário (NUNCA assume São Paulo/São Caetano/nenhuma cidade)
      let origemBusca = origemResolvida;
      if (!origemBusca) {
        semOrigemUsuario = true;
        const msgPedirOrigem = textoRegiao
          ? `Não consegui localizar "${textoRegiao}" no mapa agora. Confira o nome da cidade/bairro (ex.: "Salvador, BA", "Curitiba, PR", "Manaus, AM") ou libere sua localização GPS para iniciar a busca.`
          : `Para buscar perto de você em qualquer lugar do Brasil, preciso do seu ponto de partida:\n• Digite sua cidade, bairro ou endereço em "Sua cidade ou bairro", OU\n• Toque em "📍 Usar minha localização" para usar seu GPS, OU\n• Inclua a cidade na própria busca (ex.: "motel com hidro em Salvador", "restaurante em Curitiba").\n\nO Radar PVSR não assume nenhuma cidade fixa — as distâncias e a ampliação de raio partem sempre de onde você estiver ou informar.`;
        return terminar({
          fonte: 'Ponto de partida necessário',
          contingencia: false,
          precisaOrigem: true,
          semOrigemUsuario: true,
          texto: msgPedirOrigem,
          evidencias: [],
          fontesWeb: [],
          lugaresDescobertos: [],
          origemResolvida: null,
          raioUsadoKm: null,
          raiosConsultados: [],
          sitesVerificados: []
        });
      }

      // 2) Descoberta progressiva no servidor (com limite estrito OU ampliação 12 → 25 → 50 → 100 km a partir da origem ativa!)
      const poolCandidatos = [...listaBase]
        .map(l => ({
          ...l,
          distanciaKm: (l.lat != null && l.lon != null)
            ? Number((Core.distKm(origemBusca, { lat: Number(l.lat), lon: Number(l.lon) }) || 0).toFixed(2))
            : l.distanciaKm
        }))
        .filter(l => {
          if (l.distanciaKm != null && l.distanciaKm > (limKmNum || 110)) return false;
          if (!limKmNum) return true;
          return l.distanciaKm == null || Number(l.distanciaKm) <= limKmNum;
        });
      const jaInvestigados = new Set();
      const evidenciasPorNome = new Map();
      const registrarSiteVerificado = (nomeLugar, dom) => {
        const rot = `${nomeLugar} (${dom})`;
        if (!sitesVerificados.includes(rot)) sitesVerificados.push(rot);
        etapa('site', `Conferindo site oficial: ${nomeLugar} (${dom})…`);
      };

      // Para motéis em qualquer cidade do Brasil, busca o índice público da cidade ativa no Guia de Motéis em paralelo (sem lista fixa de cidades!)
      const promessaGuiaMoteis = (catId === 'motel')
        ? buscarPerfisGuiaMoteisCidade(destinoEfetivo || textoRegiao).catch(() => [])
        : Promise.resolve([]);

      const consultasWeb = gerarConsultas(pedido, ent, destinoEfetivo);
      const promessaWebGeral = Promise.all(consultasWeb.map(buscarNaWeb)).then(listas => {
        const vistos = new Set();
        const juntos = [];
        for (const lista of listas) {
          for (const r of lista) {
            const chave = r.link.split('?')[0];
            if (!vistos.has(chave)) { vistos.add(chave); juntos.push(r); }
          }
        }
        return juntos.slice(0, 10);
      }).catch(() => []);

      for (let rIdx = 0; rIdx < raiosPlano.length; rIdx++) {
        const raioKm = raiosPlano[rIdx];
        raioFinalKm = raioKm;
        if (!raiosConsultados.includes(raioKm)) raiosConsultados.push(raioKm);

        const rotuloRaio = limKmNum
          ? `Buscando ${catInfo.nome} dentro do limite de até ${Core.formatarKm(limKmNum)} em ${destinoEfetivo}…`
          : (rIdx === 0
            ? `Buscando ${catInfo.nome} em raio inicial de até ${raioKm} km ao redor de ${destinoEfetivo}…`
            : `Ampliando busca (sem limite de km) para até ${raioKm} km ao redor de ${destinoEfetivo}…`);
        etapa('buscando', rotuloRaio);

        // Sempre consulta Overpass no servidor para garantir cobertura real (incl. amenity=love_hotel) mesmo se o navegador falhou
        let achadosRaio = await buscarOverpassServidor(catId, origemBusca, raioKm, raioKm >= 50 ? 90 : 60);
        if (limKmNum) {
          achadosRaio = achadosRaio.filter(l => l.distanciaKm != null && l.distanciaKm <= limKmNum);
        }

        // Fallback real Nominatim/Photon se Overpass vier vazio
        if (!achadosRaio.length) {
          etapa('buscando', `Overpass sem retorno em ${raioKm} km — consultando Photon/OSM e fontes públicas…`);
          const poisFallback = await buscarPoisNominatimPhoton(catId, textoRegiao || destinoEfetivo, origemBusca, limKmNum || raioKm);
          achadosRaio = poisFallback;
        }

        if (achadosRaio.length) {
          poolCandidatos.push(...achadosRaio);
        }

        const dedup = Core.filtrarLugaresPorCategoria(Core.deduplicarLugares(poolCandidatos), catId, pedido)
          .filter(l => !limKmNum || (l.distanciaKm != null && l.distanciaKm <= limKmNum));
        lugaresDescobertos = dedup.slice(0, 30);

        const perfisGuia = await promessaGuiaMoteis;
        const pendentes = ordenarCandidatosParaInspecao(dedup, attrs)
          .sort((a, b) => {
            const ga = encontrarPerfilGuiaParaLugar(a, perfisGuia) ? 1 : 0;
            const gb = encontrarPerfilGuiaParaLugar(b, perfisGuia) ? 1 : 0;
            const sa = (a.site && a.site !== 'não divulgado') ? 1 : 0;
            const sb = (b.site && b.site !== 'não divulgado') ? 1 : 0;
            if ((sb + gb) !== (sa + ga)) return (sb + gb) - (sa + ga);
            return (a.distanciaKm ?? 999) - (b.distanciaKm ?? 999);
          })
          .filter(l => !jaInvestigados.has(Core.normalizarTexto(l.nome)))
          .slice(0, rIdx === 0 ? 8 : 6);

        if (pendentes.length) {
          pendentes.forEach(l => jaInvestigados.add(Core.normalizarTexto(l.nome)));
          const novasEvs = await investigarEmLotes(pendentes, destinoEfetivo, attrs, {
            tamanhoLote: 4,
            buscarWeb: !limKmNum || pendentes.length <= 4,
            buscarPreco: Boolean(ent.precoMax),
            pararSeConfirmados: attrs.length ? 4 : 0,
            perfisGuia,
            aoVerificarSite: registrarSiteVerificado
          });
          novasEvs.forEach(ev => evidenciasPorNome.set(Core.normalizarTexto(ev.nome), ev));
        }

        const listaAtualEv = [...evidenciasPorNome.values()];
        const qtdConfirmados = listaAtualEv.filter(e => e.confirmado.length > 0).length;
        const metaConfirmados = attrs.length ? (rIdx === 0 ? 2 : 1) : 3;
        const atingiuMeta = attrs.length
          ? (qtdConfirmados >= metaConfirmados)
          : (listaAtualEv.length >= 3);

        if (limKmNum || atingiuMeta || prazoRestante() < 9000) {
          break;
        }
      }

      evidenciasColetadas = [...evidenciasPorNome.values()];
      const resultadosWebBrutos = await promessaWebGeral;

      const resultadosWeb = resultadosWebBrutos
        .filter(r => ehResultadoWebRelevante(r, ent.categoria, attrs))
        .filter(r => !querMotel || !Core.ehExcluidoDeMotel({ nome: r.titulo + ' ' + r.trecho }));

      etapa('conferindo', `Conferindo evidências reais de ${evidenciasColetadas.length} lugares e ${resultadosWeb.length} páginas públicas…`);

      paginasWebColetadas = await Promise.all(resultadosWeb.slice(0, 4).map(async r => {
        const html = await baixarTexto(r.link, 2400);
        const pagInfo = evidenciaDaPagina(html, attrs, 4);
        const evPag = Core.analisarEvidenciaTexto(
          (r.titulo || '') + '. ' + (r.trecho || '') + '. ' + (pagInfo.textoLimpo || ''),
          attrs,
          'Web (' + dominioDe(r.link) + ')',
          r.link
        );
        return {
          titulo: r.titulo,
          link: r.link,
          dominio: dominioDe(r.link),
          trecho: r.trecho,
          trechosPagina: pagInfo.resumo,
          evidencia: evPag
        };
      }));

      // Se a fonte de mapa falhou ou ninguém confirmou ainda e NÃO há limite estrito, promove evidências confirmadas de páginas públicas/sites reais!
      if (!limKmNum && evidenciasColetadas.filter(e => e.confirmado.length > 0).length === 0) {
        for (const p of paginasWebColetadas) {
          if (!p.evidencia || (!p.evidencia.confirmado.length && !p.evidencia.preco)) continue;
          const nomeLimpo = String(p.titulo || p.dominio).split(/[-|–—:]/)[0].trim().slice(0, 64);
          if (!nomeLimpo || (querMotel && Core.ehExcluidoDeMotel({ nome: nomeLimpo }))) continue;
          if (evidenciasColetadas.some(e => Core.normalizarTexto(e.nome) === Core.normalizarTexto(nomeLimpo))) continue;
          evidenciasColetadas.push({
            nome: nomeLimpo,
            categoria: catInfo.nome,
            distanciaKm: null,
            endereco: 'não divulgado',
            horario: 'não divulgado',
            horarioStatus: { status: 'nao_divulgado', rotulo: 'Horário não divulgado', detalhe: 'não divulgado' },
            telefone: 'não divulgado',
            site: p.link,
            confirmado: p.evidencia.confirmado,
            negado: p.evidencia.negado || [],
            naoDivulgado: attrs.filter(a => !p.evidencia.confirmado.some(c => Core.normalizarTexto(c.atributo) === Core.normalizarTexto(a))),
            preco: p.evidencia.preco,
            promo: p.evidencia.promo,
            nota: p.evidencia.nota,
            resumoSite: p.trechosPagina || p.trecho || '',
            fontesConsultadas: [{ titulo: p.titulo, url: p.link, dominio: p.dominio }]
          });
        }
      }

      // Ordena evidências: quem confirmou atributos pedidos sobe para o topo!
      evidenciasColetadas.sort((a, b) =>
        (b.confirmado.length - a.confirmado.length) ||
        (a.negado.length - b.negado.length) ||
        ((a.distanciaKm ?? 999) - (b.distanciaKm ?? 999))
      );

      const listaPrompt = evidenciasColetadas.length
        ? evidenciasColetadas.map((ev, i) => formatarFichaParaPrompt(ev, i)).join('\n')
        : '(nenhum lugar dessa categoria confirmou dentro deste raio — informe honestamente)';

      const fontesWebTxt = paginasWebColetadas.length
        ? paginasWebColetadas.map((r, i) =>
            `Fonte ${i + 1}: ${r.titulo} (${r.dominio}) — ${r.link}\n  trecho: "${r.trecho || ''}"` +
            (r.trechosPagina ? `\n  página: "${r.trechosPagina.slice(0, 700)}"` : ''))
          .join('\n')
        : '(nenhuma fonte web extra necessária)';

      const sinonimosTexto = attrs.map(c => c + ' = ' + Core.sinonimosDoAtributo(c).join('/')).join('; ');
      const avisoLimite = limKmNum
        ? `LIMITE DE DISTÂNCIA RIGOROSO DO USUÁRIO: até ${Core.formatarKm(limKmNum)}. NÃO recomende lugares fora desse limite; se nenhum lugar dentro de ${Core.formatarKm(limKmNum)} confirmou o atributo pedido, diga isso claramente e avise que há o botão "Ampliar raio".`
        : `SEM LIMITE DE KM: o radar ampliou progressivamente (${raiosConsultados.map(r => r + ' km').join(' → ') || raioFinalKm + ' km'}). Priorize quem REALMENTE confirmou o atributo pedido com fonte real.`;

      prompt = `Você é a IA do Radar PVSR, investigativa e 100% honesta. A pessoa pediu: "${pedido}".
Entendido: categoria ${ent.categoria || 'geral'}; atributos pedidos: ${attrs.length ? attrs.join(', ') : 'nenhum específico'}; preço máximo: ${ent.precoMax ? 'R$ ' + ent.precoMax : 'não dito'}; companhia: ${companhia || 'não dita'}; região: ${destinoEfetivo || 'localização atual'}.
${avisoLimite}
SINÔNIMOS QUE VALEM: ${sinonimosTexto || 'hidro = hidromassagem/jacuzzi/ofurô; área externa = varanda/terraço/ao ar livre; pet friendly = aceita pets/cachorros'}.

LUGARES REAIS CONFERIDOS (MAPA + SITE OFICIAL + WEB):
${listaPrompt}

FONTES PÚBLICAS DA WEB:
${fontesWebTxt}

Responda em pt-BR, claro e direto:
1) Recomende até 5 lugares reais, priorizando quem CONFIRMOU os atributos pedidos em fonte real (site oficial, subpágina de suítes/serviços, avaliações/web ou OpenStreetMap).
2) Para cada lugar, deixe explícito: "Confirmado (com fonte e link):", "Não tem (se alguma fonte negou):", e "Não divulgado:".
3) Só informe preço, nota ou horário se aparecer acima; caso contrário escreva "não divulgado".
REGRAS DURAS: nunca invente lugar, atributo, preço, nota ou horário.${regraMotel}`;
    } else if (tarefa === 'concierge') {
      maxTokens = 2200;
      const pNorm = Core.normalizarTexto(pedido || '');
      const querTrocarFechado = /(fech|lotad|chei|troca|substitu|outr[oa]\s+op|indispon|nao\s+abre)/.test(pNorm);
      const querNoiteOrcamento = /(noite|casal|orcamento|r\$|\b\d{2,4}\b.*(?:noite|jantar|motel)|jantar.*motel|motel.*jantar|monta\s+minha\s+noite)/.test(pNorm) || Number(orcamentoAlvo) > 0;
      const alvoOrc = Number(orcamentoAlvo) || Number((String(pedido || '').match(/(?:r\$\s*|com\s+|ate\s+|até\s+)(\d{2,5})/i) || [])[1]) || 0;

      if (querTrocarFechado && Array.isArray(paradasAtuais) && paradasAtuais.length) {
        etapa('conferindo', 'Detectando parada fechada/indisponível e buscando substituto real aberto…');
        const paradaAlvo = paradasAtuais.find(p => Core.avaliarHorarioOSM(p.horario).status === 'fechado') || paradasAtuais[0];
        const excluidos = paradasAtuais.map(p => p.nome);
        const sub = Core.selecionarSubstitutoParada(paradaAlvo, listaBase, new Date(), excluidos);
        if (sub) {
          substitutoInfo = {
            anterior: paradaAlvo,
            novo: sub.lugar,
            statusNovo: sub.horarioStatus,
            motivo: Core.avaliarHorarioOSM(paradaAlvo.horario).status === 'fechado' ? 'fechado agora pelo horário divulgado' : 'pedido de troca por fechado/lotado'
          };
          paradasSugeridas = paradasAtuais.map(p =>
            Core.normalizarTexto(p.nome) === Core.normalizarTexto(paradaAlvo.nome) ? sub.lugar : p
          );
        }
      } else if (querNoiteOrcamento && alvoOrc > 0) {
        etapa('site', `Montando sua noite com R$ ${alvoOrc} e conferindo preços reais divulgados nos sites oficiais…`);
        const rests = listaBase.filter(l => l.categoriaId === 'comer' || l.tipoReal === 'amenity=restaurant');
        const moteis = listaBase.filter(Core.ehMotelEstrito);
        const jantarEscolhido = rests.find(r => Core.avaliarHorarioOSM(r.horario).status !== 'fechado') || rests[0] || null;
        const motelEscolhido = moteis.find(m => Core.avaliarHorarioOSM(m.horario).status !== 'fechado') || moteis[0] || null;
        const alvosNoite = [jantarEscolhido, motelEscolhido].filter(Boolean);
        evidenciasColetadas = await Promise.all(alvosNoite.map(l =>
          investigarLugarCompleto(l, destino, (memoriaUsuario && memoriaUsuario.atributos) || [], { buscarWeb: true, buscarPreco: true })
        ));
        const evJ = jantarEscolhido ? evidenciasColetadas.find(e => e.nome === jantarEscolhido.nome) : null;
        const evM = motelEscolhido ? evidenciasColetadas.find(e => e.nome === motelEscolhido.nome) : null;
        orcamentoInfo = Core.calcularOrcamentoCasal({
          jantar: jantarEscolhido,
          motel: motelEscolhido,
          origem: origem || null,
          orcamentoAlvo: alvoOrc,
          evidenciaJantar: evJ,
          evidenciaMotel: evM
        });
        paradasSugeridas = alvosNoite;
      } else {
        etapa('conferindo', 'Analisando lugares reais perto de você e suas preferências salvas…');
        const ent = Core.interpretarLivre(pedido || '', null);
        const attrs = [...new Set([...(ent.comodidades || []), ...((memoriaUsuario && memoriaUsuario.atributos) || [])])].slice(0, 4);
        const abertosOuIndef = listaBase.filter(l => Core.avaliarHorarioOSM(l.horario).status !== 'fechado');
        const pool = abertosOuIndef.length ? abertosOuIndef : listaBase;
        const top = pool.slice(0, 4);
        evidenciasColetadas = await Promise.all(top.map(l =>
          investigarLugarCompleto(l, destino, attrs, { buscarWeb: false, buscarPreco: Boolean(alvoOrc) })
        ));
        paradasSugeridas = top;
      }

      const memResumo = memoriaUsuario
        ? `Memória local do usuário: atributos preferidos [${(memoriaUsuario.atributos || []).join(', ') || 'nenhum'}]; orçamento usual [${memoriaUsuario.orcamento ? 'R$ ' + memoriaUsuario.orcamento : 'não definido'}]; estilo [${memoriaUsuario.estilo || 'não definido'}].`
        : 'Sem memória local salva.';
      const histTxt = Array.isArray(historicoChat) && historicoChat.length
        ? historicoChat.slice(-4).map(h => `${h.quem}: ${h.texto}`).join('\n')
        : '';

      prompt = `Você é o Concierge IA do Radar PVSR (conversa natural, útil e 100% honesta em pt-BR).
Pedido atual do usuário: "${pedido}".
Região: ${destino || 'localização atual'}.
${memResumo}
${histTxt ? 'Últimas mensagens:\n' + histTxt + '\n' : ''}
${substitutoInfo ? `TROCA REAL CALCULADA: substituir "${substitutoInfo.anterior.nome}" por "${substitutoInfo.novo.nome}" (${substitutoInfo.statusNovo.rotulo}, ${Core.formatarKm(substitutoInfo.novo.distanciaKm)}).` : ''}
${orcamentoInfo ? `ORÇAMENTO REAL CALCULADO (alvo R$ ${orcamentoInfo.orcamentoAlvo}):
- Jantar: ${orcamentoInfo.jantar.lugar ? orcamentoInfo.jantar.lugar.nome : 'nenhum'} | preço: ${orcamentoInfo.jantar.precoDivulgado ? orcamentoInfo.jantar.precoDivulgado.texto + ' (' + orcamentoInfo.jantar.precoDivulgado.fonte + ')' : 'NÃO DIVULGADO'}
- Motel: ${orcamentoInfo.motel.lugar ? orcamentoInfo.motel.lugar.nome : 'nenhum'} | preço: ${orcamentoInfo.motel.precoDivulgado ? orcamentoInfo.motel.precoDivulgado.texto + ' (' + orcamentoInfo.motel.precoDivulgado.fonte + ')' : 'NÃO DIVULGADO'}
- Transporte (ESTIMATIVA): ${orcamentoInfo.transporte.rotulo}
- Itens sem preço divulgado: ${orcamentoInfo.faltamDivulgar.join(', ') || 'nenhum'}` : ''}

LUGARES REAIS CONFERIDOS:
${evidenciasColetadas.length ? evidenciasColetadas.map((e, i) => formatarFichaParaPrompt(e, i)).join('\n') : paradasSugeridas.map((l, i) => `${i + 1}. ${l.nome} (${l.categoria}) — ${Core.formatarKm(l.distanciaKm)} · horário: ${Core.avaliarHorarioOSM(l.horario).rotulo}`).join('\n')}

Responda como um concierge atencioso e direto. Sempre separe claramente o que é DADO DIVULGADO (com fonte), o que é ESTIMATIVA (como transporte), e o que NÃO FOI DIVULGADO. Nunca invente lugar, preço, horário ou nota.${regraMotel}`;
    } else {
      const lista = listaBase.map((l, i) => {
        const st = Core.avaliarHorarioOSM(l.horario);
        return `${i + 1}. ${l.nome} | ${l.categoria || ''} | ${Core.campoOuNaoDivulgado(l.endereco)} | ${Core.formatarKm(l.distanciaKm)} | horário: ${st.rotulo} (${Core.campoOuNaoDivulgado(l.horario)}) | telefone: ${Core.campoOuNaoDivulgado(l.telefone)}`;
      }).join('\n');
      maxTokens = tarefa === 'trocar' ? 900 : 2400;
      etapa('conferindo', 'Conferindo os ' + listaBase.length + ' lugares reais achados…');
      prompt = tarefa === 'trocar'
        ? `Você é a IA do Radar PVSR. A pessoa quer trocar uma parada do roteiro. Pedido dela: "${pedido}". Destino: ${destino}. Companhia: ${companhia}. Lugares reais disponíveis:\n${lista}\nResponda em pt-BR, direto e completo: sugira 1 lugar real da lista acima (evitando os marcados como Fechado agora) que atende ao pedido, com o motivo. Nunca invente preço, nota, foto ou horário; se não estiver na lista, escreva "não divulgado".${regraMotel}`
        : `Você é a IA do Radar PVSR. Monte um roteiro automático em ${destino}, clima/estilo: ${clima}, companhia: ${companhia}. Use SOMENTE lugares reais desta lista (prefira os que não estão marcados como Fechado agora):\n${lista}\nMonte de 3 a 5 paradas na ordem do passeio, com faixa de horário sugerida, distância real da lista, endereço da lista e motivo de cada parada, em pt-BR direto e completo. Nunca invente lugar, preço, nota, foto ou horário de funcionamento; quando não estiver na lista, escreva "não divulgado". Termine com uma dica prática curta.${regraMotel}`;
    }

    const entregarDeterministico = (motivo, detalheFalha, semChave) => {
      let textoFallback = '';
      if (tarefa === 'livre') {
        textoFallback = montarTextoEvidenciasLivre({
          pedido, interpretado, destino: destinoEfetivo || destino,
          evidencias: evidenciasColetadas,
          paginasWeb: paginasWebColetadas,
          limiteKm, raioUsadoKm: raioFinalKm,
          raiosConsultados, sitesVerificados, semOrigemUsuario, motivo
        });
      } else if (tarefa === 'comparar' && evidenciasColetadas.length >= 2) {
        textoFallback = montarTextoComparacao(evidenciasColetadas, companhia, motivo);
      } else if (tarefa === 'concierge') {
        textoFallback = montarFallbackConcierge({
          pedido, destino: destinoEfetivo || destino, lugares: listaBase, evidencias: evidenciasColetadas,
          memoriaUsuario, paradasSugeridas, orcamentoInfo, substitutoInfo
        });
      } else if (tarefa === 'ideias') {
        textoFallback = montarTextoIdeiasReal({
          lugar: lugarSeguro || lugar,
          evidencias: evidenciasColetadas,
          pedido,
          companhia,
          destino: destinoEfetivo || destino,
          raiosConsultados,
          motivo
        });
      } else if (tarefa === 'trocar') {
        textoFallback = Core.montarFallbackTroca({ pedido, lugares: listaBase, motivo });
      } else {
        textoFallback = Core.montarFallbackRoteiro({ destino: destinoEfetivo || destino, clima, companhia, lugares: listaBase, motivo });
      }
      return terminar({
        fonte: 'Sites oficiais + Web + OpenStreetMap',
        contingencia: true,
        semChave: !!semChave,
        detalheFalha: detalheFalha || '',
        texto: textoFallback,
        evidencias: evidenciasColetadas,
        fontesWeb: paginasWebColetadas.map(p => ({ titulo: p.titulo, link: p.link, dominio: p.dominio, evidencia: p.evidencia })),
        lugaresDescobertos,
        origemResolvida,
        raioUsadoKm: raioFinalKm,
        raiosConsultados,
        sitesVerificados,
        semOrigemUsuario,
        paradasSugeridas,
        orcamentoInfo,
        substitutoInfo
      });
    };

    const geminiKey = process.env.GEMINI_API_KEY;
    const groqKey = process.env.GROQ_API_KEY;
    if (!geminiKey && !groqKey) {
      return entregarDeterministico('verificação direta em fontes reais', 'sem chave de IA', true);
    }

    etapa('montando', 'Fontes conferidas. A IA está escrevendo a resposta…');
    const falhas = [];
    let ultimoParcialEnviado = 0;
    const aoParcial = textoParcial => {
      const agora = Date.now();
      if (agora - ultimoParcialEnviado > 300) {
        ultimoParcialEnviado = agora;
        evento({ tipo: 'parcial', texto: textoParcial });
      }
    };

    let fonte = '';
    let texto = '';
    if (geminiKey) {
      texto = await chamarGemini(geminiKey, prompt, maxTokens, aoParcial, falhas, prazoRestante);
      if (texto) fonte = 'Gemini';
    }
    if (!texto && groqKey && prazoRestante() > 2500) {
      etapa('montando', 'Gemini não respondeu; tentando a IA reserva (Groq)…');
      texto = await chamarGroq(groqKey, prompt, maxTokens, aoParcial, falhas, prazoRestante);
      if (texto) fonte = 'Groq (reserva)';
    }
    if (!texto) {
      return entregarDeterministico('dados reais conferidos nas fontes', falhas.join('; '), false);
    }

    const resultado = {
      fonte,
      texto: texto.trim(),
      evidencias: evidenciasColetadas,
      fontesWeb: paginasWebColetadas.map(p => ({ titulo: p.titulo, link: p.link, dominio: p.dominio, evidencia: p.evidencia })),
      lugaresDescobertos,
      origemResolvida,
      raioUsadoKm: raioFinalKm,
      raiosConsultados,
      sitesVerificados,
      semOrigemUsuario,
      paradasSugeridas,
      orcamentoInfo,
      substitutoInfo
    };
    if (tarefa !== 'concierge' && (tarefa !== 'livre' || evidenciasColetadas.length > 0)) {
      cacheResposta.set(chaveResposta, { t: Date.now(), resultado });
    }
    return terminar(resultado);
  } catch (e) {
    return terminar({
      fonte: 'OpenStreetMap (dados reais do mapa)',
      contingencia: true,
      detalheFalha: e.message || String(e),
      texto: Core.montarFallbackLivre({ pedido, interpretado, destino: destinoEfetivo || destino, lugares: listaBase, motivo: 'falha temporária no servidor' }),
      evidencias: evidenciasColetadas,
      fontesWeb: paginasWebColetadas.map(p => ({ titulo: p.titulo, link: p.link, dominio: p.dominio })),
      lugaresDescobertos,
      origemResolvida,
      raioUsadoKm: raioFinalKm,
      raiosConsultados,
      sitesVerificados,
      semOrigemUsuario,
      paradasSugeridas,
      orcamentoInfo,
      substitutoInfo
    });
  }
}

handler._internal = {
  normalizarTexto: Core.normalizarTexto,
  ehPedidoMotel: Core.ehPedidoMotel,
  ehExcluidoDeMotel: Core.ehExcluidoDeMotel,
  ehMotelEstrito: Core.ehMotelEstrito,
  filtrarPorTipoPedido: (pedido, interpretado, lugares) =>
    Core.filtrarLugaresPorCategoria(lugares, interpretado && interpretado.categoria, pedido),
  gerarConsultas,
  urlPublicaSegura,
  urlSemWww,
  extrairSubpaginasRelevantes,
  ordenarCandidatosParaInspecao,
  montarTextoEvidenciasLivre,
  montarTextoComparacao,
  montarFallbackConcierge
};

module.exports = handler;
