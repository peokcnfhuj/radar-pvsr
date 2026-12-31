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
    ['hidro', ['hidro', 'hidromassagem', 'banheira de hidromassagem', 'jacuzzi', 'ofurô', 'ofuro', 'spa privativo', 'banheira spa']],
    ['cascata', ['cascata', 'cascada', 'cachoeira artificial', "queda d'água", 'queda dagua', 'queda de água']],
    ['piscina', ['piscina', 'swimming_pool', 'pool']],
    ['churrasqueira', ['churrasqueira', 'churrasco', 'barbecue', 'bbq', 'área gourmet', 'area gourmet']],
    ['sauna', ['sauna']],
    ['banheira', ['banheira']],
    ['café da manhã', ['cafe da manha', 'café da manhã', 'breakfast']],
    ['estacionamento', ['estacionamento', 'parking', 'garagem', 'garagem privativa']],
    ['ar-condicionado', ['ar-condicionado', 'ar condicionado', 'air_conditioning']],
    ['teto solar', ['teto solar', 'teto retratil', 'teto retrátil', 'teto que abre']],
    ['música ao vivo', ['musica ao vivo', 'música ao vivo', 'live music']],
    ['wi-fi', ['wi-fi', 'wifi', 'internet']],
    ['acessível', ['acessivel', 'acessível', 'wheelchair']]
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
      if (tipo !== 'tourism=motel' && tipo.startsWith('tourism=')) return true;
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
      return normalizarTexto(tags.tourism) === 'motel';
    }
    const tipo = normalizarTexto(item.tipoReal || '');
    const catId = normalizarTexto(item.categoriaId || '');
    if (tipo) return tipo === 'tourism=motel';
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
      ['jantar', 'comer'], ['almoco', 'comer'], ['restaurante', 'comer'], ['comer', 'comer'], ['lanche', 'comer'],
      ['boteco', 'bares'], ['cerveja', 'bares'], ['bar ', 'bares'], [' bar', 'bares'], ['bares', 'bares'],
      ['balada', 'balada'], ['festa', 'balada'],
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

  function extrairRegiaoDoPedido(pedido) {
    const bruto = String(pedido || '').trim();
    if (!bruto) return '';
    // Procura padrões como "em São Paulo", "em Santo André", "na Paulista", "no ABC", "perto de Campinas"
    const padroes = [
      /(?:\b(?:em|na|no|perto\s+de|próximo\s+a|proximo\s+a|região\s+de|regiao\s+de)\s+)([A-ZÀ-Úa-zà-ú0-9][A-ZÀ-Úa-zà-ú0-9\s,'-]{1,45})$/i,
      /(?:\b(?:em|na|no)\s+)([A-ZÀ-Ú][A-Za-zÀ-ú0-9\s'-]{1,40}?)(?=\s+(?:com|até|ate|para|pra|barato|bom|boa|que|e\s+com|de\s+até|,|$))/i
    ];
    const palavrasNaoLugar = /^(casal|grupo|familia|família|amigos|turma|sozinho|acompanhado|dois|a dois|noite|dia|finais de semana|fim de semana|geral|conta|sp\s+ou|promo[cç][aã]o)$/i;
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
    if (!alvo) return true; // se não especificou cidade nova, reaproveita origem atual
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
    const texto = Object.entries(t).map(([k, v]) => k + ' ' + v).join(' ').toLowerCase();
    const achadas = [];
    for (const [nome, termos] of COMODIDADES) {
      if (termos.some(x => texto.includes(x))) achadas.push(nome);
    }
    if (t.swimming_pool === 'yes' && !achadas.includes('piscina')) achadas.push('piscina');
    if (t.sauna === 'yes' && !achadas.includes('sauna')) achadas.push('sauna');
    if (t.wheelchair === 'yes' && !achadas.includes('acessível')) achadas.push('acessível');
    if (t.internet_access && !achadas.includes('wi-fi')) achadas.push('wi-fi');
    return achadas;
  }

  function interpretarLivre(pedido, catPadrao) {
    const d = ' ' + String(pedido || '').toLowerCase() + ' ';
    const comodidades = COMODIDADES.filter(([, termos]) => termos.some(x => d.includes(x))).map(([n]) => n);
    const preco = (d.match(/(?:até|ate|maximo|máximo|teto de)\s*(?:r\$\s*)?(\d{2,5})/) || [])[1] || '';
    const companhia = /casal|acompanhad|namorad|esposa|marido|a dois/.test(d)
      ? 'Acompanhado (2)'
      : (/grupo|turma|amigos|família|familia/.test(d) ? 'Grupo (+3)' : '');
    const qualidade = /avalia|nota boa|bem avaliado|bom|ótimo|otimo|melhor|top/.test(d);
    const regiao = extrairRegiaoDoPedido(pedido);
    const categoria = interpretarCategoria(pedido, catPadrao);
    return { categoria, comodidades, precoMax: preco, companhia, qualidade, regiao };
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
      `Pedido: "${pedido || ''}" · Região: ${destino || 'não informada'}.`,
      ''
    ];
    if (!lista.length) {
      cab.push('Nenhum lugar real desta categoria foi localizado no mapa para esta região no momento.');
      cab.push('Dica: confirme o nome da cidade/bairro em "Sua cidade ou bairro", faça uma varredura no radar e tente novamente.');
      return cab.join('\n');
    }
    const comsPedidas = ent.comodidades || [];
    cab.push(`Encontrei ${lista.length} opções reais no mapa (ordenadas por relevância e distância):`);
    cab.push('');
    lista.slice(0, 5).forEach((l, i) => {
      const conf = (l.comodidades || []).filter(c => comsPedidas.includes(c));
      const naoConf = comsPedidas.filter(c => !(l.comodidades || []).includes(c));
      cab.push(`${i + 1}. ${l.nome} (${l.categoria || ent.categoria || 'Lugar'}) — ${formatarKm(l.distanciaKm)}`);
      cab.push(`   • Endereço: ${campoOuNaoDivulgado(l.endereco)}`);
      cab.push(`   • Confirmado no mapa (OpenStreetMap): ${l.comodidades && l.comodidades.length ? l.comodidades.join(', ') : 'nenhuma comodidade registrada no mapa'}`);
      if (comsPedidas.length) {
        cab.push(`   • Do que você pediu — Confirmado: ${conf.length ? conf.join(', ') : 'nenhum item confirmado no mapa'} | Não confirmado (ligar/conferir): ${naoConf.length ? naoConf.join(', ') : 'nenhum'}`);
      }
      cab.push(`   • Preço: não divulgado · Nota/Avaliação: não divulgado · Horário: ${campoOuNaoDivulgado(l.horario)}`);
      cab.push(`   • Telefone: ${campoOuNaoDivulgado(l.telefone)} · Site: ${campoOuNaoDivulgado(l.site)}`);
      cab.push('');
    });
    if (comsPedidas.length) {
      cab.push(`O que perguntar ao ligar: confirme se há "${comsPedidas.join(', ')}", valor do período/diária e disponibilidade hoje.`);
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
    // Seleciona paradas variadas por categoria (até 5) ordenadas por proximidade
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
      cab.push(`${faixas[i] || ('Parada ' + (i + 1))}: ${l.nome} (${l.categoria || 'Lugar'})`);
      cab.push(`   • Distância aproximada: ${formatarKm(l.distanciaKm)} · Endereço: ${campoOuNaoDivulgado(l.endereco)}`);
      cab.push(`   • Horário: ${campoOuNaoDivulgado(l.horario)} · Preço: não divulgado · Nota: não divulgado`);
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
    const linhas = [
      `Resumo montado com dados reais do mapa OpenStreetMap para ${lugar.nome}${motivo ? ' (' + motivo + ')' : ''}.`,
      `Pergunta: "${pedido || 'o que fazer aqui'}" · Companhia: ${companhia || 'não informada'}.`,
      '',
      '1) O que o lugar confirma oferecer (OpenStreetMap):',
      lugar.comodidades && lugar.comodidades.length
        ? `   • Confirmado no mapa: ${lugar.comodidades.join(', ')}.`
        : '   • Nenhuma comodidade específica registrada no mapa OpenStreetMap.',
      `   • Endereço: ${campoOuNaoDivulgado(lugar.endereco)} · Distância: ${formatarKm(lugar.distanciaKm)}`,
      `   • Horário: ${campoOuNaoDivulgado(lugar.horario)} · Preço: não divulgado · Nota: não divulgado`,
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
    const dois = (lugares || []).slice(0, 2);
    if (dois.length < 2) return 'Marque 2 lugares na lista para comparar lado a lado.';
    const [a, b] = dois;
    return [
      `Comparação montada com dados reais do mapa OpenStreetMap${motivo ? ' (' + motivo + ')' : ''}.`,
      `Companhia: ${companhia || 'não informada'}.`,
      '',
      `1) ${a.nome} (${a.categoria || 'Lugar'})`,
      `   • Distância: ${formatarKm(a.distanciaKm)} · Endereço: ${campoOuNaoDivulgado(a.endereco)}`,
      `   • Comodidades confirmadas no mapa: ${a.comodidades && a.comodidades.length ? a.comodidades.join(', ') : 'não divulgado no mapa'}`,
      `   • Horário: ${campoOuNaoDivulgado(a.horario)} · Preço: não divulgado · Nota: não divulgado`,
      `   • Telefone: ${campoOuNaoDivulgado(a.telefone)} · Site: ${campoOuNaoDivulgado(a.site)}`,
      '',
      `2) ${b.nome} (${b.categoria || 'Lugar'})`,
      `   • Distância: ${formatarKm(b.distanciaKm)} · Endereço: ${campoOuNaoDivulgado(b.endereco)}`,
      `   • Comodidades confirmadas no mapa: ${b.comodidades && b.comodidades.length ? b.comodidades.join(', ') : 'não divulgado no mapa'}`,
      `   • Horário: ${campoOuNaoDivulgado(b.horario)} · Preço: não divulgado · Nota: não divulgado`,
      `   • Telefone: ${campoOuNaoDivulgado(b.telefone)} · Site: ${campoOuNaoDivulgado(b.site)}`,
      '',
      'Veredito objetivo pelos dados reais:',
      (a.distanciaKm != null && b.distanciaKm != null)
        ? `   • Mais próximo: ${a.distanciaKm <= b.distanciaKm ? a.nome : b.nome} (${formatarKm(Math.min(a.distanciaKm, b.distanciaKm))}).`
        : '   • Distância não disponível para comparação direta.',
      '   • Preço e nota: não divulgados no mapa em ambos — confirme diretamente pelo site ou telefone antes de decidir.'
    ].join('\n');
  }

  function montarFallbackTroca({ pedido, lugares, motivo }) {
    const catPedida = interpretarCategoria(pedido, null);
    const candidatos = filtrarLugaresPorCategoria(lugares || [], catPedida, pedido);
    const lista = candidatos.length ? candidatos : (lugares || []);
    if (!lista.length) return 'Não há outros lugares reais carregados na lista para trocar agora. Faça uma varredura no radar primeiro.';
    const escolhido = lista[0];
    return [
      `Sugestão de troca montada com dados reais do mapa OpenStreetMap${motivo ? ' (' + motivo + ')' : ''}:`,
      `• Opção sugerida: ${escolhido.nome} (${escolhido.categoria || 'Lugar'}) — ${formatarKm(escolhido.distanciaKm)}`,
      `• Endereço: ${campoOuNaoDivulgado(escolhido.endereco)}`,
      `• Horário: ${campoOuNaoDivulgado(escolhido.horario)} · Preço: não divulgado · Nota: não divulgado`,
      `• Motivo: lugar real mais próximo encontrado na lista compatível com "${pedido || 'seu pedido'}".`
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
    extrairRegiaoDoPedido,
    mesmaRegiao,
    comodidadesOSM,
    interpretarLivre,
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
