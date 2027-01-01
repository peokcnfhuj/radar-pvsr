// Radar PVSR — lógica pura compartilhada no navegador (e testável em Node)
// Mantém compatibilidade total com deploy estático na Vercel (sem bundler).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.RadarCore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  const COMODIDADES = [
    ['hidro', ['hidro', 'hidromassagem', 'banheira de hidromassagem', 'jacuzzi', 'ofurô', 'ofuro', 'spa privativo', 'banheira spa', 'whirlpool']],
    ['cascata', ['cascata', 'cascada', 'cachoeira artificial', "queda d'água", 'queda dagua', 'queda de água']],
    ['piscina', ['piscina', 'piscina privativa', 'piscina aquecida', 'swimming_pool', 'pool']],
    ['área externa', ['área externa', 'area externa', 'ao ar livre', 'varanda', 'terraço', 'terraco', 'quintal', 'jardim', 'deck', 'outdoor_seating', 'mesas ao ar livre', 'mesas externas', 'mesas na calçada', 'mesas na calcada', 'espaço aberto', 'espaco aberto']],
    ['pet friendly', ['pet friendly', 'pet-friendly', 'aceita pet', 'aceita pets', 'aceita cachorro', 'aceita cães', 'aceita caes', 'aceita animais', 'espaço pet', 'espaco pet', 'dog=yes', 'pets=yes', 'amigável para pets', 'amigavel para pets']],
    ['churrasqueira', ['churrasqueira', 'churrasco', 'barbecue', 'bbq', 'área gourmet', 'area gourmet']],
    ['sauna', ['sauna', 'sauna seca', 'sauna a vapor', 'sauna úmida', 'sauna umida']],
    ['banheira', ['banheira']],
    ['café da manhã', ['cafe da manha', 'café da manhã', 'breakfast']],
    ['estacionamento', ['estacionamento', 'parking', 'garagem', 'garagem privativa', 'valet', 'manobrista']],
    ['ar-condicionado', ['ar-condicionado', 'ar condicionado', 'climatizado', 'air_conditioning']],
    ['teto solar', ['teto solar', 'teto retratil', 'teto retrátil', 'teto que abre']],
    ['música ao vivo', ['musica ao vivo', 'música ao vivo', 'live music', 'som ao vivo', 'banda ao vivo']],
    ['wi-fi', ['wi-fi', 'wifi', 'internet']],
    ['acessível', ['acessivel', 'acessível', 'acessibilidade', 'cadeirante', 'rampa', 'wheelchair']],
    ['espaço kids', ['espaço kids', 'espaco kids', 'área kids', 'area kids', 'brinquedoteca', 'parquinho', 'playground']],
    ['pole dance', ['pole dance', 'poledance']],
    ['vegano/vegetariano', ['vegano', 'vegetariano', 'vegan', 'vegetarian', 'plant based']],
    ['rodízio', ['rodízio', 'rodizio', 'buffet']],
    ['24 horas', ['24 horas', '24h', '24/7', 'aberto 24']]
  ];

  const TIPOS_EXCLUIDOS_MOTEL = new Set([
    'hotel', 'hostel', 'guest_house', 'apartment', 'resort', 'chalet', 'alpine_hut', 'camp_site', 'caravan_site'
  ]);

  const RE_NOME_NAO_MOTEL = /\b(hotel|hostel|pousada|guest\s*house|apart(?:amento|-?hotel)?|flat|resort|albergue|hospedaria|inn|suites?\s+hotel)\b/i;
  const RE_NOME_MOTEL = /\bmotel\b/i;

  function normalizarTexto(s) {
    return String(s || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function escaparRegex(s) {
    return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function ehPedidoMotel(pedido, catId) {
    if (catId === 'motel') return true;
    const t = normalizarTexto(pedido);
    return /\bmote(?:l|is)\b/.test(t);
  }

  function ehExcluidoDeMotel(item) {
    if (!item) return true;
    const tags = item.tags || item;
    const tipo = normalizarTexto(item.tipoReal || '');
    const catId = normalizarTexto(item.categoriaId || '');
    const tourism = normalizarTexto(tags.tourism || '');
    const amenity = normalizarTexto(tags.amenity || '');
    const building = normalizarTexto(tags.building || '');

    if (catId && ['hotel', 'pousada', 'hostel', 'resort', 'apartment'].includes(catId)) return true;
    if (tourism && TIPOS_EXCLUIDOS_MOTEL.has(tourism)) return true;
    if (amenity === 'hotel' || building === 'hotel') return true;
    if (tipo) {
      for (const proibido of TIPOS_EXCLUIDOS_MOTEL) {
        if (tipo === 'tourism=' + proibido || tipo === 'amenity=' + proibido) return true;
      }
      if (tipo !== 'tourism=motel' && tipo !== 'amenity=love_hotel' && tipo.startsWith('tourism=')) return true;
    }

    const nomeNorm = normalizarTexto(item.nome || tags.name || '');
    if (nomeNorm && RE_NOME_NAO_MOTEL.test(nomeNorm) && !RE_NOME_MOTEL.test(nomeNorm)) {
      return true;
    }
    return false;
  }

  function ehMotelEstrito(item) {
    if (!item || ehExcluidoDeMotel(item)) return false;
    const tags = item.tags || null;
    if (tags) {
      return normalizarTexto(tags.tourism) === 'motel' || normalizarTexto(tags.amenity) === 'love_hotel';
    }
    const tipo = normalizarTexto(item.tipoReal || '');
    const catId = normalizarTexto(item.categoriaId || '');
    if (tipo) return tipo === 'tourism=motel' || tipo === 'amenity=love_hotel';
    if (catId) return catId === 'motel';
    const nomeNorm = normalizarTexto(item.nome || '');
    return RE_NOME_MOTEL.test(nomeNorm);
  }

  function tipoConfere(cat, tags) {
    const id = typeof cat === 'string' ? cat : (cat && cat.id);
    if (!tags) return false;
    if (id === 'motel') {
      return ehMotelEstrito({ tags, nome: tags.name });
    }
    const regras = {
      comer: () => tags.amenity === 'restaurant',
      hotel: () => tags.tourism === 'hotel',
      pousada: () => tags.tourism === 'guest_house',
      bares: () => tags.amenity === 'bar',
      balada: () => tags.amenity === 'nightclub',
      shows: () => ['theatre', 'events_venue'].includes(tags.amenity),
      comprar: () => !!tags.shop && tags.shop !== 'mall',
      turistico: () => ['attraction', 'museum', 'viewpoint'].includes(tags.tourism),
      lazer: () => ['park', 'stadium', 'sports_centre', 'fitness_centre'].includes(tags.leisure)
    };
    return regras[id] ? regras[id]() : false;
  }

  function tipoReal(tags) {
    if (!tags) return '';
    return tags.tourism ? 'tourism=' + tags.tourism
      : tags.amenity ? 'amenity=' + tags.amenity
      : tags.shop ? 'shop=' + tags.shop
      : tags.leisure ? 'leisure=' + tags.leisure
      : '';
  }

  function filtrarLugaresPorCategoria(lista, catId, pedido) {
    const arr = Array.isArray(lista) ? lista : [];
    const querMotel = ehPedidoMotel(pedido, catId);
    if (querMotel) {
      return arr.filter(ehMotelEstrito);
    }
    if (!catId) return arr;
    return arr.filter(l => {
      if (!l) return false;
      if (l.categoriaId) return l.categoriaId === catId;
      if (l.tipoReal) {
        if (catId === 'comer') return l.tipoReal === 'amenity=restaurant';
        if (catId === 'hotel') return l.tipoReal === 'tourism=hotel';
        if (catId === 'pousada') return l.tipoReal === 'tourism=guest_house';
        if (catId === 'bares') return l.tipoReal === 'amenity=bar';
        if (catId === 'balada') return l.tipoReal === 'amenity=nightclub';
        if (catId === 'shows') return l.tipoReal === 'amenity=theatre' || l.tipoReal === 'amenity=events_venue';
        if (catId === 'comprar') return l.tipoReal.startsWith('shop=') && l.tipoReal !== 'shop=mall';
        if (catId === 'turistico') return ['tourism=attraction', 'tourism=museum', 'tourism=viewpoint'].includes(l.tipoReal);
        if (catId === 'lazer') return ['leisure=park', 'leisure=stadium', 'leisure=sports_centre', 'leisure=fitness_centre'].includes(l.tipoReal);
      }
      return true;
    });
  }

  function interpretarCategoria(desc, padrao) {
    const d = normalizarTexto(desc);
    const mapa = [
      ['motel', 'motel'], ['moteis', 'motel'],
      ['pousada', 'pousada'],
      ['hotel', 'hotel'],
      ['churrascaria', 'comer'], ['pizzaria', 'comer'], ['hamburgueria', 'comer'],
      ['jantar', 'comer'], ['almoco', 'comer'], ['restaurante', 'comer'], ['comer', 'comer'], ['lanche', 'comer'], ['cafeteria', 'comer'], ['bistro', 'comer'],
      ['boteco', 'bares'], ['cerveja', 'bares'], ['chopp', 'bares'], ['pub', 'bares'], ['bar ', 'bares'], [' bar', 'bares'], ['bares', 'bares'],
      ['balada', 'balada'], ['festa', 'balada'], ['clube noturno', 'balada'],
      ['show', 'shows'], ['teatro', 'shows'],
      ['comprar', 'comprar'], ['loja', 'comprar'],
      ['parque', 'lazer'], ['academia', 'lazer'], ['lazer', 'lazer'],
      ['turist', 'turistico'], ['museu', 'turistico'], ['mirante', 'turistico']
    ];
    const comEspacos = ' ' + d + ' ';
    for (const [k, v] of mapa) {
      if (comEspacos.includes(k)) return v;
    }
    return padrao || 'comer';
  }

  function extrairLimiteKm(pedido) {
    const bruto = String(pedido || '').trim();
    if (!bruto) return { limiteKm: null, textoOriginal: '' };
    const padroes = [
      /(?:at[eé]|no\s+m[aá]ximo|m[aá]ximo(?:\s+de)?|menos\s+de|dentro\s+de|num\s+raio\s+de|raio\s+de|limite\s+de|a\s+at[eé])\s*(\d+(?:[.,]\d+)?)\s*(km|quil[oô]metros?|k|m|metros?)\b/i,
      /\b(\d+(?:[.,]\d+)?)\s*(km|quil[oô]metros?)\s*(?:de\s+dist[aâ]ncia|daqui|no\s+m[aá]ximo|de\s+raio)\b/i
    ];
    for (const re of padroes) {
      const m = bruto.match(re);
      if (!m) continue;
      const num = parseFloat(String(m[1]).replace(',', '.'));
      const un = normalizarTexto(m[2]);
      if (!Number.isFinite(num) || num <= 0) continue;
      const km = (un === 'm' || un.startsWith('metro')) ? num / 1000 : num;
      if (km > 0 && km <= 200) {
        return { limiteKm: Number(km.toFixed(2)), textoOriginal: m[0].trim() };
      }
    }
    return { limiteKm: null, textoOriginal: '' };
  }

  function planejarRaiosBusca(limiteKm, categoriaId) {
    const lim = Number(limiteKm);
    if (Number.isFinite(lim) && lim > 0) {
      return [Number(lim.toFixed(2))];
    }
    const espacada = ['motel', 'pousada', 'hotel', 'shows', 'turistico'].includes(categoriaId);
    return espacada ? [12, 25, 50, 100] : [6, 15, 35, 75, 100];
  }

  function extrairAtributosLivres(pedido, comodidadesJaAchadas) {
    const ja = new Set((comodidadesJaAchadas || []).map(normalizarTexto));
    const termosConhecidos = new Set(COMODIDADES.flatMap(([, t]) => t.map(normalizarTexto)));
    const bruto = String(pedido || '')
      .replace(/(?:at[eé]|no\s+m[aá]ximo|raio\s+de|dentro\s+de|menos\s+de)\s*\d+(?:[.,]\d+)?\s*(?:km|quil[oô]metros?|m|metros?)\b/gi, ' ')
      .replace(/(?:at[eé]|no\s+m[aá]ximo|teto\s+de)\s*(?:r\$\s*)?\d+(?:[.,]\d+)?\b/gi, ' ');
    const extras = [];
    const ignorar = /^(avaliac|nota|preco|valor|r\$|casal|amigos|grupo|familia|parceir|namorad|esposa|marido|bom|boa|otim|barat|perto|proximo|aqui|mim|agora|hoje|noite|dia|finais|fim|desconto|promocao|sp|rj|mg|abc|paulista|santo|sao|centro)/;
    const re = /\b(?:com|que\s+tenha|que\s+possua|que\s+aceita|que\s+aceite|possui)\s+([a-zà-ú0-9][a-zà-ú0-9\s-]{2,34}?)(?=\s*(?:,|;|\.|!|\?|\be\s+com\b|\bcom\b|\bem\b|\bna\b|\bno\b|\bperto\b|\bat[eé]\b|\bpara\b|\bpra\b|\bque\b|\bnum\b|\braio\b|$))/gi;
    let m;
    while ((m = re.exec(bruto)) !== null) {
      const partes = m[1].split(/\s+e\s+/i);
      for (let p of partes) {
        p = p.replace(/^(um|uma|uns|umas|boa|bom|otima|otimo|muito|muita|bastante)\s+/i, '').trim();
        const norm = normalizarTexto(p);
        if (norm.length < 3 || norm.length > 30) continue;
        if (ignorar.test(norm)) continue;
        if (ja.has(norm) || termosConhecidos.has(norm)) continue;
        // Evita repetir algo que já é subparte de uma comodidade conhecida detectada
        let contido = false;
        for (const c of (comodidadesJaAchadas || [])) {
          const sinonimos = (COMODIDADES.find(([n]) => n === c) || [c, [c]])[1].map(normalizarTexto);
          if (sinonimos.some(s => norm.includes(s) || s.includes(norm))) { contido = true; break; }
        }
        if (contido) continue;
        if (!extras.some(x => normalizarTexto(x) === norm)) {
          extras.push(p.toLowerCase());
        }
      }
    }
    return extras.slice(0, 4);
  }

  function extrairRegiaoDoPedido(pedido) {
    const bruto = String(pedido || '')
      .replace(/(?:at[eé]|no\s+m[aá]ximo|num\s+raio\s+de|raio\s+de|dentro\s+de|menos\s+de)\s*\d+(?:[.,]\d+)?\s*(?:km|quil[oô]metros?|m|metros?)\b/gi, ' ')
      .trim();
    if (!bruto) return '';
    const padroes = [
      /(?:\b(?:em|na|no|perto\s+de|próximo\s+a|proximo\s+a|região\s+de|regiao\s+de)\s+)([A-ZÀ-Úa-zà-ú0-9][A-ZÀ-Úa-zà-ú0-9\s,'-]{1,45})$/i,
      /(?:\b(?:em|na|no)\s+)([A-ZÀ-Ú][A-Za-zÀ-ú0-9\s'-]{1,40}?)(?=\s+(?:com|até|ate|para|pra|barato|bom|boa|que|e\s+com|de\s+até|,|$))/i
    ];
    const palavrasNaoLugar = /^(casal|grupo|familia|família|amigos|turma|sozinho|acompanhado|dois|a dois|noite|dia|finais de semana|fim de semana|geral|conta|sp\s+ou|promo[cç][aã]o|mim|casa|local|raio|maximo|minha\s+regiao|regiao|area\s+externa)$/i;
    for (const re of padroes) {
      const m = bruto.match(re);
      if (!m || !m[1]) continue;
      let candidato = m[1]
        .replace(/\s+(?:com|até|ate|para|pra|e\s+com|e\s+avalia[cç][oõ]es|com\s+avalia[cç][oõ]es|avalia[cç][oõ]es|barato|barata|bom|boa|rom[aâ]ntic[oa]).*$/i, '')
        .replace(/[.,;!?]+$/g, '')
        .trim();
      if (candidato.length < 2 || candidato.length > 48) continue;
      if (palavrasNaoLugar.test(normalizarTexto(candidato))) continue;
      return candidato;
    }
    return '';
  }

  function mesmaRegiao(origemObj, textoAlvo) {
    if (!origemObj) return false;
    const alvo = normalizarTexto(textoAlvo)
      .replace(/,?\s*(brasil|brazil)\b/g, '')
      .replace(/,?\s*\b(ac|al|ap|am|ba|ce|df|es|go|ma|mt|ms|mg|pa|pb|pr|pe|pi|rj|rn|rs|ro|rr|sc|sp|se|to)\b/g, '')
      .replace(/[,.-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!alvo) return true;
    const candidatos = [origemObj.consulta, origemObj.nome, origemObj.cidadeDigitada]
      .filter(Boolean)
      .map(c => normalizarTexto(c)
        .replace(/,?\s*(brasil|brazil)\b/g, '')
        .replace(/,?\s*\b(ac|al|ap|am|ba|ce|df|es|go|ma|mt|ms|mg|pa|pb|pr|pe|pi|rj|rn|rs|ro|rr|sc|sp|se|to)\b/g, '')
        .replace(/[,.-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim());
    return candidatos.some(c => c && (c === alvo || c.includes(alvo) || alvo.includes(c)));
  }

  function comodidadesOSM(t) {
    if (!t) return [];
    const texto = normalizarTexto(Object.entries(t).map(([k, v]) => k + '=' + v + ' ' + k + ' ' + v).join(' '));
    const achadas = [];
    for (const [nome, termos] of COMODIDADES) {
      if (termos.some(x => texto.includes(normalizarTexto(x)))) achadas.push(nome);
    }
    if (t.swimming_pool === 'yes' && !achadas.includes('piscina')) achadas.push('piscina');
    if (t.outdoor_seating === 'yes' && !achadas.includes('área externa')) achadas.push('área externa');
    if ((t.dog === 'yes' || t.pets === 'yes' || t['pet_friendly'] === 'yes') && !achadas.includes('pet friendly')) achadas.push('pet friendly');
    if (t.sauna === 'yes' && !achadas.includes('sauna')) achadas.push('sauna');
    if (t.wheelchair === 'yes' && !achadas.includes('acessível')) achadas.push('acessível');
    if (t.internet_access && t.internet_access !== 'no' && !achadas.includes('wi-fi')) achadas.push('wi-fi');
    if ((t.air_conditioning === 'yes') && !achadas.includes('ar-condicionado')) achadas.push('ar-condicionado');
    if ((t.opening_hours === '24/7') && !achadas.includes('24 horas')) achadas.push('24 horas');
    return achadas;
  }

  function interpretarLivre(pedido, catPadrao) {
    const dNorm = ' ' + normalizarTexto(pedido) + ' ';
    const limite = extrairLimiteKm(pedido);
    const comodidadesBase = COMODIDADES
      .filter(([, termos]) => termos.some(x => dNorm.includes(normalizarTexto(x))))
      .map(([n]) => n);
    const extras = extrairAtributosLivres(pedido, comodidadesBase);
    const comodidades = [...comodidadesBase, ...extras];
    // Preço não deve confundir com km/metros/horas
    const semDist = String(pedido || '').replace(/(?:at[eé]|no\s+m[aá]ximo|raio\s+de|dentro\s+de|menos\s+de)\s*\d+(?:[.,]\d+)?\s*(?:km|quil[oô]metros?|m|metros?|min|minutos?|h|horas?)\b/gi, ' ');
    const preco = (semDist.match(/(?:at[eé]|m[aá]ximo|teto\s+de|or[cç]amento(?:\s+de)?|com)\s*(?:r\$\s*)?(\d{2,5})(?!\s*(?:km|m\b|metros?|min|h\b|horas?))/i) || [])[1] || '';
    const companhia = /casal|acompanhad|namorad|esposa|marido|a dois/.test(dNorm)
      ? 'Acompanhado (2)'
      : (/grupo|turma|amigos|familia/.test(dNorm) ? 'Grupo (+3)' : '');
    const qualidade = /avalia|nota boa|bem avaliado|bom|otimo|melhor|top/.test(dNorm);
    const regiao = extrairRegiaoDoPedido(pedido);
    const categoria = interpretarCategoria(pedido, catPadrao);
    return {
      categoria,
      comodidades,
      atributosLivres: extras,
      precoMax: preco,
      limiteKm: limite.limiteKm,
      limiteKmTexto: limite.textoOriginal,
      companhia,
      qualidade,
      regiao
    };
  }

  /* ===== Avaliador real de opening_hours OSM (nunca inventa quando ausente/ambíguo) ===== */
  const DIAS_OSM = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
  const MAPA_DIAS = { su: 0, mo: 1, tu: 2, we: 3, th: 4, fr: 5, sa: 6 };

  function expandirDiasOSM(expr) {
    const out = new Set();
    const partes = String(expr || '').split(',').map(s => s.trim()).filter(Boolean);
    for (const p of partes) {
      const mRange = p.match(/^(Su|Mo|Tu|We|Th|Fr|Sa)\s*-\s*(Su|Mo|Tu|We|Th|Fr|Sa)$/i);
      if (mRange) {
        let a = MAPA_DIAS[mRange[1].toLowerCase()];
        const b = MAPA_DIAS[mRange[2].toLowerCase()];
        for (let k = 0; k < 7; k++) {
          const d = (a + k) % 7;
          out.add(d);
          if (d === b) break;
        }
        continue;
      }
      const mUm = p.match(/^(Su|Mo|Tu|We|Th|Fr|Sa)$/i);
      if (mUm) {
        out.add(MAPA_DIAS[mUm[1].toLowerCase()]);
        continue;
      }
      return null;
    }
    return out.size ? out : null;
  }

  function parseMinutosHHMM(str) {
    const m = String(str || '').trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    const hh = +m[1], mm = +m[2];
    if (hh > 24 || mm > 59 || (hh === 24 && mm > 0)) return null;
    return hh * 60 + mm;
  }

  function avaliarHorarioOSM(horarioStr, dataRef) {
    const bruto = campoOuNaoDivulgado(horarioStr);
    if (bruto === 'não divulgado') {
      return { status: 'nao_divulgado', rotulo: 'Horário não divulgado', detalhe: 'não divulgado' };
    }
    const limpo = bruto.replace(/\s+/g, ' ').trim();
    if (/^24\s*\/\s*7$/i.test(limpo) || /^24\s*h(?:oras?)?$/i.test(limpo)) {
      return { status: 'aberto', rotulo: 'Aberto agora (24h)', detalhe: limpo };
    }
    if (/^(off|closed|fechado)$/i.test(limpo)) {
      return { status: 'fechado', rotulo: 'Fechado agora', detalhe: limpo };
    }
    const agora = dataRef instanceof Date ? dataRef : new Date();
    const diaHoje = agora.getDay();
    const diaOntem = (diaHoje + 6) % 7;
    const minAgora = agora.getHours() * 60 + agora.getMinutes();

    const regras = limpo.split(';').map(r => r.trim()).filter(Boolean);
    let algumaRegraValida = false;
    let estadoHoje = null; // null | 'aberto' | 'fechado'
    let abertoPorViradaOntem = false;

    for (const regra of regras) {
      // Ex: "Mo-Fr 11:00-23:00", "Su off", "11:00-22:00", "Tu-Su 18:00-02:00"
      const mComDias = regra.match(/^((?:Su|Mo|Tu|We|Th|Fr|Sa)(?:\s*[-,]\s*(?:Su|Mo|Tu|We|Th|Fr|Sa))*)\s+(.+)$/i);
      let dias = null;
      let resto = regra;
      if (mComDias) {
        dias = expandirDiasOSM(mComDias[1]);
        resto = mComDias[2].trim();
      } else if (/^\d{1,2}:\d{2}\s*-/.test(regra)) {
        dias = new Set([0, 1, 2, 3, 4, 5, 6]);
      } else {
        continue;
      }
      if (!dias) continue;

      if (/^(off|closed)$/i.test(resto)) {
        algumaRegraValida = true;
        if (dias.has(diaHoje)) estadoHoje = 'fechado';
        continue;
      }

      const faixas = resto.split(',').map(f => f.trim()).filter(Boolean);
      const pares = [];
      let valido = true;
      for (const f of faixas) {
        const mf = f.match(/^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/);
        if (!mf) { valido = false; break; }
        const ini = parseMinutosHHMM(mf[1]);
        const fim = parseMinutosHHMM(mf[2]);
        if (ini == null || fim == null) { valido = false; break; }
        pares.push([ini, fim]);
      }
      if (!valido || !pares.length) continue;
      algumaRegraValida = true;

      if (dias.has(diaHoje)) {
        let dentro = false;
        for (const [ini, fim] of pares) {
          if (ini === fim) { dentro = true; break; }
          if (fim > ini) {
            if (minAgora >= ini && minAgora < fim) { dentro = true; break; }
          } else {
            // Virada de noite: ex. 18:00-02:00 -> hoje aberto a partir das 18:00
            if (minAgora >= ini) { dentro = true; break; }
          }
        }
        estadoHoje = dentro ? 'aberto' : 'fechado';
      }

      if (dias.has(diaOntem)) {
        for (const [ini, fim] of pares) {
          if (fim < ini && minAgora < fim) {
            abertoPorViradaOntem = true;
          }
        }
      }
    }

    if (!algumaRegraValida) {
      return { status: 'nao_divulgado', rotulo: 'Horário não divulgado', detalhe: limpo };
    }
    if (estadoHoje === 'aberto' || abertoPorViradaOntem) {
      return { status: 'aberto', rotulo: 'Aberto agora', detalhe: limpo };
    }
    return { status: 'fechado', rotulo: 'Fechado agora', detalhe: limpo };
  }

  /* ===== Extração rigorosa de evidências reais em páginas/avaliações (confirmação, negação, preço, nota, promo) ===== */
  function sinonimosDoAtributo(attr) {
    const norm = normalizarTexto(attr);
    const achado = COMODIDADES.find(([n, t]) => normalizarTexto(n) === norm || t.some(x => normalizarTexto(x) === norm));
    if (achado) return [...new Set([achado[0], ...achado[1]])];
    return [attr];
  }

  function analisarEvidenciaTexto(texto, atributos, fonteLabel, url) {
    const bruto = String(texto || '').replace(/\s+/g, ' ').trim();
    const res = {
      confirmado: [],
      negado: [],
      preco: null,
      promo: null,
      nota: null
    };
    if (!bruto) return res;
    const norm = normalizarTexto(bruto);
    const fonte = fonteLabel || 'Fonte pública';

    const listaAttrs = Array.isArray(atributos) ? atributos : [];
    for (const attr of listaAttrs) {
      const termos = sinonimosDoAtributo(attr);
      let achouNegacao = null;
      let achouConfirmacao = null;

      for (const termo of termos) {
        const tNorm = normalizarTexto(termo);
        if (!tNorm || tNorm.length < 2) continue;
        const reTermo = new RegExp('(?:^|[^a-z0-9])' + escaparRegex(tNorm) + '(?:[^a-z0-9]|$)', 'g');
        let m;
        while ((m = reTermo.exec(norm)) !== null) {
          const idx = m.index;
          const inicioTermo = norm.indexOf(tNorm, idx);
          const janelaAntes = norm.slice(Math.max(0, inicioTermo - 42), inicioTermo).trimEnd();
          const janelaDepois = norm.slice(inicioTermo + tNorm.length, inicioTermo + tNorm.length + 32);
          const trechoReal = bruto.slice(Math.max(0, inicioTermo - 65), Math.min(bruto.length, inicioTermo + tNorm.length + 90)).trim();
          const ehNeg = /\b(?:nao|sem|proibido|proibida|indisponivel|nunca)(?:\s+(?:possui|tem|aceita|oferece|dispoe|conta\s+com|permite|ha|e|sao|oferecemos|aceitamos|temos|dispomos))?$/.test(janelaAntes)
            || /^\s*(?:nao\s+disponivel|indisponivel|proibido|nao\s+aceito|nao\s+permitido)\b/.test(janelaDepois);
          if (ehNeg) {
            achouNegacao = { atributo: attr, fonte, url: url || '', trecho: trechoReal };
            break;
          } else if (!achouConfirmacao) {
            achouConfirmacao = { atributo: attr, fonte, url: url || '', trecho: trechoReal };
          }
        }
        if (achouNegacao) break;
      }

      if (achouNegacao) res.negado.push(achouNegacao);
      else if (achouConfirmacao) res.confirmado.push(achouConfirmacao);
    }

    // Preço explicitamente divulgado (ex: "a partir de R$ 120", "R$ 89,90", "diária R$ 220")
    const rePreco = /(?:(?:a\s+partir\s+de|di[aá]ria|per[ií]odo|pernoite|suite|su[ií]te|menu|prato|entrada|consuma[cç][aã]o|pacote|promo[cç][aã]o|valor|por)\s*[:\-]?\s*)?R\$\s*(\d{1,4}(?:\.\d{3})*(?:,\d{2})?)/i;
    const mPreco = bruto.match(rePreco);
    if (mPreco) {
      const valNum = parseFloat(mPreco[1].replace(/\./g, '').replace(',', '.'));
      if (Number.isFinite(valNum) && valNum >= 5 && valNum <= 20000) {
        const pos = mPreco.index || 0;
        const trecho = bruto.slice(Math.max(0, pos - 40), Math.min(bruto.length, pos + mPreco[0].length + 55)).trim();
        res.preco = { valor: valNum, texto: mPreco[0].trim(), trecho, fonte, url: url || '' };
      }
    }

    // Promoção / desconto explícito (só marca se houver menção concreta + valor/% ou oferta)
    const rePromo = /(?:promo[cç][aã]o|desconto|cupom|oferta|happy\s*hour|off\b)[^.!?]{0,90}(?:R\$\s*\d{1,4}(?:,\d{2})?|\d{1,2}\s*%|cortesia|gr[aá]tis)|(?:\d{1,2}\s*%\s*(?:de\s+desconto|off))/i;
    const mPromo = bruto.match(rePromo);
    if (mPromo) {
      res.promo = { texto: mPromo[0].trim(), fonte, url: url || '' };
    }

    // Nota / avaliação explícita (ex: "4,7/5", "nota 4.8", "4,6 estrelas", "avaliação 4.5")
    const reNota = /(?:nota|avalia[cç][aã]o|rating|pontua[cç][aã]o)\s*[:\-]?\s*([1-5][.,]\d)(?:\s*(?:\/\s*5|de\s*5|estrelas?))?|\b([1-5][.,]\d)\s*(?:\/\s*5|de\s*5\s*estrelas?|estrelas?)/i;
    const mNota = bruto.match(reNota);
    if (mNota) {
      const valStr = mNota[1] || mNota[2];
      const val = parseFloat(valStr.replace(',', '.'));
      if (Number.isFinite(val) && val >= 1.0 && val <= 5.0) {
        res.nota = { valor: val, texto: val.toFixed(1).replace('.', ',') + '/5', fonte, url: url || '' };
      }
    }

    return res;
  }

  /* ===== Compartilhamento WhatsApp ===== */
  function montarLinkWhatsApp(texto) {
    return 'https://wa.me/?text=' + encodeURIComponent(String(texto || '').trim());
  }

  function montarTextoWhatsAppLugar(lugar, urlApp) {
    if (!lugar) return '';
    const linhas = [
      `📍 *${lugar.nome}* (${lugar.categoria || 'Lugar'})`
    ];
    if (lugar.distanciaKm != null) linhas.push(`Distância: ${formatarKm(lugar.distanciaKm)}`);
    const end = campoOuNaoDivulgado(lugar.endereco);
    if (end !== 'não divulgado') linhas.push(`Endereço: ${end}`);
    const hor = campoOuNaoDivulgado(lugar.horario);
    if (hor !== 'não divulgado') linhas.push(`Horário: ${hor}`);
    if (lugar.comodidades && lugar.comodidades.length) {
      linhas.push(`Confirmado no mapa: ${lugar.comodidades.join(', ')}`);
    }
    if (lugar.lat != null && lugar.lon != null) {
      linhas.push(`Mapa: https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(lugar.lat + ',' + lugar.lon)}`);
    }
    if (lugar.site) {
      const s = String(lugar.site).startsWith('http') ? lugar.site : 'https://' + lugar.site;
      linhas.push(`Site oficial: ${s}`);
    }
    if (urlApp) linhas.push(`Encontrado no Radar PVSR: ${urlApp}`);
    return linhas.join('\n');
  }

  function montarTextoWhatsAppRoteiro(titulo, textoRoteiro, lugaresLista, urlApp) {
    const linhas = [`🗺️ *${titulo || 'Roteiro — Radar PVSR'}*`, ''];
    if (textoRoteiro) {
      linhas.push(String(textoRoteiro).trim().slice(0, 1200));
    }
    const lista = Array.isArray(lugaresLista) ? lugaresLista.slice(0, 5) : [];
    if (lista.length) {
      linhas.push('', '📍 Links rápidos:');
      lista.forEach((l, i) => {
        if (l && l.nome && l.lat != null && l.lon != null) {
          linhas.push(`${i + 1}. ${l.nome}: https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(l.lat + ',' + l.lon)}`);
        }
      });
    }
    if (urlApp) linhas.push('', `Feito no Radar PVSR: ${urlApp}`);
    return linhas.join('\n');
  }

  /* ===== Modo Casal / Noite (orçamento real vs estimativa clara) ===== */
  function calcularOrcamentoCasal({ jantar, motel, origem, orcamentoAlvo, evidenciaJantar, evidenciaMotel }) {
    const alvo = Number(orcamentoAlvo) > 0 ? Number(orcamentoAlvo) : 300;
    const pontos = [origem, jantar, motel, origem].filter(p => p && p.lat != null && p.lon != null);
    let kmTotal = 0;
    for (let i = 0; i < pontos.length - 1; i++) {
      const d = distKm(pontos[i], pontos[i + 1]);
      if (d != null) kmTotal += d;
    }
    // Fator viário real ~1.25 sobre distância em linha reta
    const kmViarioEstimado = kmTotal > 0 ? Number((kmTotal * 1.25).toFixed(1)) : 0;
    const transporteMin = kmViarioEstimado > 0 ? Math.max(18, Math.round(kmViarioEstimado * 2.4)) : null;
    const transporteMax = kmViarioEstimado > 0 ? Math.max(26, Math.round(kmViarioEstimado * 3.4)) : null;
    const transporteMedio = (transporteMin != null && transporteMax != null)
      ? Math.round((transporteMin + transporteMax) / 2)
      : null;

    const precoJantar = evidenciaJantar && evidenciaJantar.preco ? evidenciaJantar.preco : null;
    const precoMotel = evidenciaMotel && evidenciaMotel.preco ? evidenciaMotel.preco : null;

    const faltamDivulgar = [];
    if (!precoJantar) faltamDivulgar.push('Jantar (' + (jantar ? jantar.nome : 'restaurante') + ')');
    if (!precoMotel) faltamDivulgar.push('Motel (' + (motel ? motel.nome : 'motel') + ')');

    const totalDivulgado = (precoJantar ? precoJantar.valor : 0) + (precoMotel ? precoMotel.valor : 0);
    const totalComTransporteEstimado = totalDivulgado + (transporteMedio || 0);
    const saldoParaFaltantes = alvo - totalComTransporteEstimado;

    return {
      orcamentoAlvo: alvo,
      jantar: {
        lugar: jantar || null,
        precoDivulgado: precoJantar,
        status: precoJantar ? 'divulgado' : 'nao_divulgado'
      },
      motel: {
        lugar: motel || null,
        precoDivulgado: precoMotel,
        status: precoMotel ? 'divulgado' : 'nao_divulgado'
      },
      transporte: {
        ehEstimativa: true,
        kmEstimado: kmViarioEstimado,
        min: transporteMin,
        max: transporteMax,
        medio: transporteMedio,
        rotulo: transporteMedio != null
          ? `Estimativa (~${kmViarioEstimado.toFixed(1).replace('.', ',')} km ida/volta): R$ ${transporteMin} a R$ ${transporteMax}`
          : 'Não foi possível estimar (sem coordenadas)'
      },
      totalDivulgado,
      totalComTransporteEstimado,
      saldoParaFaltantes,
      faltamDivulgar,
      todosDivulgados: faltamDivulgar.length === 0,
      dentroDoOrcamento: faltamDivulgar.length === 0 ? (totalComTransporteEstimado <= alvo) : null
    };
  }

  /* ===== Auto-ajuste de roteiro quando uma parada está fechada ou lotada ===== */
  function selecionarSubstitutoParada(paradaAtual, candidatos, dataRef, excluidosNomes) {
    const excluidos = new Set((excluidosNomes || []).map(normalizarTexto));
    if (paradaAtual && paradaAtual.nome) excluidos.add(normalizarTexto(paradaAtual.nome));
    const catAlvo = paradaAtual && (paradaAtual.categoriaId || interpretarCategoria(paradaAtual.categoria || '', null));
    const base = deduplicarLugares(candidatos || []).filter(l => l && l.nome && !excluidos.has(normalizarTexto(l.nome)));
    const mesmaCat = catAlvo ? filtrarLugaresPorCategoria(base, catAlvo, catAlvo === 'motel' ? 'motel' : '') : base;
    const pool = mesmaCat.length ? mesmaCat : base;
    const avaliados = pool.map(l => ({
      lugar: l,
      horarioStatus: avaliarHorarioOSM(l.horario, dataRef)
    })).filter(x => x.horarioStatus.status !== 'fechado');

    avaliados.sort((a, b) => {
      const pa = a.horarioStatus.status === 'aberto' ? 0 : 1;
      const pb = b.horarioStatus.status === 'aberto' ? 0 : 1;
      return pa - pb || ((a.lugar.distanciaKm ?? 99) - (b.lugar.distanciaKm ?? 99));
    });
    return avaliados[0] || null;
  }

  function distKm(a, b) {
    if (!a || !b || a.lat == null || a.lon == null || b.lat == null || b.lon == null) return null;
    const R = 6371;
    const dLa = (b.lat - a.lat) * Math.PI / 180;
    const dLo = (b.lon - a.lon) * Math.PI / 180;
    const s = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLo / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(s));
  }

  function formatarKm(km) {
    return km != null && Number.isFinite(km) ? km.toFixed(1).replace('.', ',') + ' km' : 'não divulgado';
  }

  function campoOuNaoDivulgado(v) {
    const s = String(v || '').trim();
    if (!s || /^n[aã]o informado$/i.test(s) || /^endere[cç]o n[aã]o informado$/i.test(s)) return 'não divulgado';
    return s;
  }

  function deduplicarLugares(lista) {
    const vistos = new Set();
    const out = [];
    for (const l of (lista || [])) {
      if (!l || !l.nome) continue;
      const chave = normalizarTexto(l.nome) + '|' + (l.lat != null ? Number(l.lat).toFixed(4) : '') + '|' + (l.lon != null ? Number(l.lon).toFixed(4) : '');
      if (vistos.has(chave)) continue;
      vistos.add(chave);
      out.push(l);
    }
    return out;
  }

  function montarFallbackLivre({ pedido, interpretado, destino, lugares, motivo }) {
    const ent = interpretado || {};
    const lista = filtrarLugaresPorCategoria(lugares || [], ent.categoria, pedido).slice(0, 8);
    const cab = [
      `Resumo montado com dados reais do mapa OpenStreetMap${motivo ? ' (' + motivo + ')' : ''}.`,
      `Pedido: "${pedido || ''}" · Região: ${destino || 'não informada'}${ent.limiteKm ? ' · Limite pedido: até ' + formatarKm(ent.limiteKm) : ''}.`,
      ''
    ];
    if (!lista.length) {
      cab.push(ent.limiteKm
        ? `Nenhum lugar real desta categoria foi localizado dentro do limite de até ${formatarKm(ent.limiteKm)}.`
        : 'Nenhum lugar real desta categoria foi localizado no mapa para esta região no momento.');
      cab.push('Dica: use o botão "Ampliar raio" ou confirme a cidade/bairro no campo "Sua cidade ou bairro".');
      return cab.join('\n');
    }
    const comsPedidas = ent.comodidades || [];
    cab.push(`Encontrei ${lista.length} opções reais no mapa (ordenadas por relevância e distância):`);
    cab.push('');
    lista.slice(0, 5).forEach((l, i) => {
      const conf = (l.comodidades || []).filter(c => comsPedidas.includes(c));
      const naoConf = comsPedidas.filter(c => !(l.comodidades || []).includes(c));
      const stHor = avaliarHorarioOSM(l.horario);
      cab.push(`${i + 1}. ${l.nome} (${l.categoria || ent.categoria || 'Lugar'}) — ${formatarKm(l.distanciaKm)}`);
      cab.push(`   • Endereço: ${campoOuNaoDivulgado(l.endereco)}`);
      cab.push(`   • Confirmado no mapa (OpenStreetMap): ${l.comodidades && l.comodidades.length ? l.comodidades.join(', ') : 'nenhuma comodidade registrada no mapa'}`);
      if (comsPedidas.length) {
        cab.push(`   • Do que você pediu — Confirmado: ${conf.length ? conf.join(', ') : 'nenhum item confirmado no mapa'} | Não divulgado: ${naoConf.length ? naoConf.join(', ') : 'nenhum'}`);
      }
      cab.push(`   • Preço: não divulgado · Nota/Avaliação: não divulgado · Horário: ${stHor.rotulo} (${stHor.detalhe})`);
      cab.push(`   • Telefone: ${campoOuNaoDivulgado(l.telefone)} · Site: ${campoOuNaoDivulgado(l.site)}`);
      cab.push('');
    });
    if (comsPedidas.length) {
      cab.push(`O que perguntar ao ligar: confirme se há "${comsPedidas.join(', ')}", valor atual e disponibilidade hoje.`);
    } else {
      cab.push('Dica prática: confirme horário, preço e disponibilidade direto pelo telefone ou site oficial antes de sair.');
    }
    return cab.join('\n').trim();
  }

  function montarFallbackRoteiro({ destino, clima, companhia, lugares, motivo }) {
    const querMotel = ehPedidoMotel(destino + ' ' + (clima || ''), null);
    const base = deduplicarLugares(querMotel ? (lugares || []).filter(ehMotelEstrito) : (lugares || []));
    const cab = [
      `Roteiro montado com os lugares reais achados no OpenStreetMap${motivo ? ' (' + motivo + ')' : ''}.`,
      `Destino: ${destino || 'sua região'} · Clima: ${clima || 'livre'} · Companhia: ${companhia || 'não informada'}.`,
      ''
    ];
    if (!base.length) {
      cab.push('Não há lugares carregados para esta região no momento. Digite a cidade/bairro no radar, faça uma varredura e tente de novo.');
      return cab.join('\n');
    }
    const porCat = new Map();
    for (const l of base) {
      const k = l.categoriaId || l.categoria || 'geral';
      if (!porCat.has(k)) porCat.set(k, []);
      porCat.get(k).push(l);
    }
    const escolhidos = [];
    const cats = [...porCat.keys()];
    let rodada = 0;
    while (escolhidos.length < Math.min(5, base.length) && rodada < 5) {
      for (const c of cats) {
        const arr = porCat.get(c);
        if (arr[rodada] && escolhidos.length < 5) escolhidos.push(arr[rodada]);
      }
      rodada++;
    }
    const faixas = ['Parada 1 (Início do passeio)', 'Parada 2 (Meio do passeio)', 'Parada 3 (Tarde / pausa)', 'Parada 4 (Fim de tarde / jantar)', 'Parada 5 (Encerramento)'];
    escolhidos.forEach((l, i) => {
      const stHor = avaliarHorarioOSM(l.horario);
      cab.push(`${faixas[i] || ('Parada ' + (i + 1))}: ${l.nome} (${l.categoria || 'Lugar'})`);
      cab.push(`   • Distância aproximada: ${formatarKm(l.distanciaKm)} · Endereço: ${campoOuNaoDivulgado(l.endereco)}`);
      cab.push(`   • Horário: ${stHor.rotulo} (${stHor.detalhe}) · Preço: não divulgado · Nota: não divulgado`);
      if (l.telefone || l.site) {
        cab.push(`   • Contato: Telefone ${campoOuNaoDivulgado(l.telefone)} · Site ${campoOuNaoDivulgado(l.site)}`);
      }
      cab.push('');
    });
    cab.push('Dica prática: os dados acima vêm diretamente do mapa OpenStreetMap (sem preço ou nota inventados). Confirme o horário de funcionamento antes de sair.');
    return cab.join('\n').trim();
  }

  function montarFallbackIdeias({ lugar, pedido, companhia, motivo }) {
    if (!lugar) return 'Nenhum lugar selecionado. Escolha um lugar na lista abaixo.';
    const stHor = avaliarHorarioOSM(lugar.horario);
    const linhas = [
      `Resumo montado com dados reais do mapa OpenStreetMap para ${lugar.nome}${motivo ? ' (' + motivo + ')' : ''}.`,
      `Pergunta: "${pedido || 'o que fazer aqui'}" · Companhia: ${companhia || 'não informada'}.`,
      '',
      '1) O que o lugar confirma oferecer (OpenStreetMap):',
      lugar.comodidades && lugar.comodidades.length
        ? `   • Confirmado no mapa: ${lugar.comodidades.join(', ')}.`
        : '   • Nenhuma comodidade específica registrada no mapa OpenStreetMap.',
      `   • Endereço: ${campoOuNaoDivulgado(lugar.endereco)} · Distância: ${formatarKm(lugar.distanciaKm)}`,
      `   • Horário: ${stHor.rotulo} (${stHor.detalhe}) · Preço: não divulgado · Nota: não divulgado`,
      `   • Telefone: ${campoOuNaoDivulgado(lugar.telefone)} · Site: ${campoOuNaoDivulgado(lugar.site)}`,
      '',
      '2) Ideias práticas (confirmar estrutura direto com o local):',
      '   • Ideia 1: Chegar com calma e combinar uma playlist ou surpresa simples de acordo com o clima do encontro.',
      '   • Ideia 2: Conferir por telefone/site se há pacotes especiais, decoração ou comodidades extras (não confirmado no mapa).',
      '   • Ideia 3: Planejar uma parada complementar próxima (café, jantar ou passeio curto) usando os demais lugares reais da lista.'
    ];
    return linhas.join('\n');
  }

  function montarFallbackComparar({ lugares, companhia, motivo }) {
    const sel = (lugares || []).slice(0, 3);
    if (sel.length < 2) return 'Marque 2 ou 3 lugares na lista para comparar lado a lado.';
    const linhas = [
      `Comparação de ${sel.length} lugares com dados reais do mapa OpenStreetMap${motivo ? ' (' + motivo + ')' : ''}.`,
      `Companhia: ${companhia || 'não informada'}.`,
      ''
    ];
    sel.forEach((l, idx) => {
      const stHor = avaliarHorarioOSM(l.horario);
      linhas.push(`${idx + 1}) ${l.nome} (${l.categoria || 'Lugar'})`);
      linhas.push(`   • Distância: ${formatarKm(l.distanciaKm)} · Endereço: ${campoOuNaoDivulgado(l.endereco)}`);
      linhas.push(`   • Comodidades confirmadas no mapa: ${l.comodidades && l.comodidades.length ? l.comodidades.join(', ') : 'não divulgado no mapa'}`);
      linhas.push(`   • Horário: ${stHor.rotulo} (${stHor.detalhe}) · Preço: não divulgado · Nota: não divulgado`);
      linhas.push(`   • Telefone: ${campoOuNaoDivulgado(l.telefone)} · Site: ${campoOuNaoDivulgado(l.site)}`);
      linhas.push('');
    });
    const comDist = sel.filter(l => l.distanciaKm != null).sort((a, b) => a.distanciaKm - b.distanciaKm);
    linhas.push('Veredito objetivo pelos dados reais:');
    if (comDist.length) {
      linhas.push(`   • Mais próximo: ${comDist[0].nome} (${formatarKm(comDist[0].distanciaKm)}).`);
    } else {
      linhas.push('   • Distância não disponível para comparação direta.');
    }
    linhas.push('   • Preço e nota: exibidos apenas quando divulgados em fonte oficial — confirme diretamente antes de decidir.');
    return linhas.join('\n');
  }

  function montarFallbackTroca({ pedido, lugares, motivo }) {
    const catPedida = interpretarCategoria(pedido, null);
    const candidatos = filtrarLugaresPorCategoria(lugares || [], catPedida, pedido);
    const lista = candidatos.length ? candidatos : (lugares || []);
    if (!lista.length) return 'Não há outros lugares reais carregados na lista para trocar agora. Faça uma varredura no radar primeiro.';
    const sub = selecionarSubstitutoParada({ categoriaId: catPedida }, lista);
    const escolhido = sub ? sub.lugar : lista[0];
    const stHor = avaliarHorarioOSM(escolhido.horario);
    return [
      `Sugestão de troca montada com dados reais do mapa OpenStreetMap${motivo ? ' (' + motivo + ')' : ''}:`,
      `• Opção sugerida: ${escolhido.nome} (${escolhido.categoria || 'Lugar'}) — ${formatarKm(escolhido.distanciaKm)}`,
      `• Endereço: ${campoOuNaoDivulgado(escolhido.endereco)}`,
      `• Horário: ${stHor.rotulo} (${stHor.detalhe}) · Preço: não divulgado · Nota: não divulgado`,
      `• Motivo: lugar real mais próximo disponível na lista compatível com "${pedido || 'seu pedido'}".`
    ].join('\n');
  }

  return {
    COMODIDADES,
    normalizarTexto,
    ehPedidoMotel,
    ehExcluidoDeMotel,
    ehMotelEstrito,
    tipoConfere,
    tipoReal,
    filtrarLugaresPorCategoria,
    interpretarCategoria,
    extrairLimiteKm,
    planejarRaiosBusca,
    extrairAtributosLivres,
    extrairRegiaoDoPedido,
    mesmaRegiao,
    comodidadesOSM,
    interpretarLivre,
    avaliarHorarioOSM,
    sinonimosDoAtributo,
    analisarEvidenciaTexto,
    montarLinkWhatsApp,
    montarTextoWhatsAppLugar,
    montarTextoWhatsAppRoteiro,
    calcularOrcamentoCasal,
    selecionarSubstitutoParada,
    distKm,
    formatarKm,
    campoOuNaoDivulgado,
    deduplicarLugares,
    montarFallbackLivre,
    montarFallbackRoteiro,
    montarFallbackIdeias,
    montarFallbackComparar,
    montarFallbackTroca
  };
});
