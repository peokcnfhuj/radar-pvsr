// Radar PVSR — função serverless (Vercel): chama Gemini (GEMINI_API_KEY) com fallback Groq (GROQ_API_KEY)
// e contingência determinística com dados reais do OpenStreetMap/web caso a IA falhe.
// A chave fica só na variável de ambiente da Vercel, nunca no navegador nem no código.

const SINONIMOS = {
  hidro: ['hidro', 'hidromassagem', 'jacuzzi', 'ofurô', 'ofuro', 'spa privativo', 'banheira de hidromassagem', 'banheira spa'],
  cascata: ['cascata', 'cascada', 'cachoeira artificial', "queda d'água", 'queda dagua', 'queda de água'],
  piscina: ['piscina', 'piscina privativa', 'piscina aquecida'],
  churrasqueira: ['churrasqueira', 'churrasco', 'área gourmet', 'area gourmet'],
  sauna: ['sauna'],
  banheira: ['banheira'],
  'café da manhã': ['café da manhã', 'cafe da manha', 'breakfast'],
  estacionamento: ['estacionamento', 'garagem privativa', 'garagem'],
  'ar-condicionado': ['ar-condicionado', 'ar condicionado'],
  'teto solar': ['teto solar', 'teto retrátil', 'teto retratil', 'teto que abre'],
  'música ao vivo': ['música ao vivo', 'musica ao vivo'],
  'wi-fi': ['wi-fi', 'wifi'],
  'acessível': ['acessível', 'acessivel']
};

const TERMOS = [...new Set([
  ...Object.values(SINONIMOS).flat(),
  'avalia', 'nota', 'estrela', 'r$', 'preço', 'preco', 'diária', 'diaria', 'pernoite',
  'promoção', 'promocao', 'suíte', 'suite', 'hidro com cascata'
])];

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

function ehPedidoMotel(pedido, interpretado) {
  const catInterp = interpretado && (interpretado.cat || interpretado.categoriaId || interpretado.categoria);
  if (catInterp === 'motel') return true;
  return /\bmote(?:l|is)\b/.test(normalizarTexto(pedido));
}

function ehExcluidoDeMotel(item) {
  if (!item) return true;
  const tipo = normalizarTexto(item.tipoReal || '');
  const catId = normalizarTexto(item.categoriaId || '');
  if (catId && ['hotel', 'pousada', 'hostel', 'resort', 'apartment'].includes(catId)) return true;
  if (tipo) {
    for (const proibido of TIPOS_EXCLUIDOS_MOTEL) {
      if (tipo === 'tourism=' + proibido || tipo === 'amenity=' + proibido) return true;
    }
    if (tipo !== 'tourism=motel' && tipo.startsWith('tourism=')) return true;
  }
  const nome = normalizarTexto(item.nome || item.titulo || '');
  if (nome && RE_NOME_NAO_MOTEL.test(nome) && !RE_NOME_MOTEL.test(nome)) return true;
  return false;
}

function ehMotelEstrito(item) {
  if (!item || ehExcluidoDeMotel(item)) return false;
  const tipo = normalizarTexto(item.tipoReal || '');
  const catId = normalizarTexto(item.categoriaId || '');
  if (tipo) return tipo === 'tourism=motel';
  if (catId) return catId === 'motel';
  return RE_NOME_MOTEL.test(normalizarTexto(item.nome || ''));
}

function filtrarPorTipoPedido(pedido, interpretado, lugares) {
  const lista = Array.isArray(lugares) ? lugares : [];
  if (ehPedidoMotel(pedido, interpretado)) {
    return lista.filter(ehMotelEstrito);
  }
  const texto = normalizarTexto(pedido);
  const mapa = [
    ['motel', ['tourism=motel'], ['motel']],
    ['hotel', ['tourism=hotel'], ['hotel']],
    ['pousada', ['tourism=guest_house'], ['pousada']],
    ['restaurante', ['amenity=restaurant'], ['comer']],
    ['bar', ['amenity=bar'], ['bares']],
    ['balada', ['amenity=nightclub'], ['balada']],
    ['show', ['amenity=theatre', 'amenity=events_venue'], ['shows']],
    ['turistico', ['tourism=attraction', 'tourism=museum', 'tourism=viewpoint'], ['turistico']],
    ['loja', [], ['comprar']]
  ];
  const pedidos = mapa.filter(([palavra]) => new RegExp('\\b' + palavra + 's?\\b').test(texto));
  const catInterp = interpretado && (interpretado.cat || interpretado.categoriaId || interpretado.categoria);
  if (catInterp && !pedidos.some(p => p[2].includes(catInterp))) {
    const achado = mapa.find(p => p[2].includes(catInterp));
    if (achado) pedidos.push(achado);
  }
  if (!pedidos.length) return lista;
  const tipos = new Set(pedidos.flatMap(p => p[1]));
  const cats = new Set(pedidos.flatMap(p => p[2]));
  return lista.filter(l => {
    if (!l) return false;
    if (l.tipoReal && tipos.has(l.tipoReal)) return true;
    if (cats.has('comprar') && l.tipoReal && l.tipoReal.startsWith('shop=') && l.tipoReal !== 'shop=mall') return true;
    if (l.categoriaId) return cats.has(l.categoriaId);
    return false;
  });
}

// Caches em memória (reaproveitados entre chamadas na mesma instância).
const cacheTrechos = new Map();
const cacheWeb = new Map();
const cacheResposta = new Map();
const TTL = 10 * 60 * 1000;

function doCache(mapa, chave, produzir) {
  const item = mapa.get(chave);
  if (item && Date.now() - item.t < TTL) return item.promessa;
  const promessa = Promise.resolve().then(produzir).catch(() => null);
  mapa.set(chave, { t: Date.now(), promessa });
  if (mapa.size > 200) mapa.delete(mapa.keys().next().value);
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
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n))
    .replace(/&([A-Za-z]+);/g, (m, nome) => ENTIDADES[nome] ||
      ({ nbsp: ' ', amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' })[nome] || ' ')
    .replace(/\s+/g, ' ').trim();
}

function urlPublicaSegura(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    if (h === 'localhost' || h === '::1' || h.endsWith('.local') || h.endsWith('.internal')) return false;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return false;
    return true;
  } catch (e) {
    return false;
  }
}

async function baixarTexto(url, tetoMs) {
  if (!urlPublicaSegura(url)) return '';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.max(400, tetoMs));
  try {
    const r = await fetch(url, {
      signal: ctrl.signal, redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; RadarPVSR/1.0)', 'Accept-Language': 'pt-BR' }
    });
    if (!r.ok || !r.body) return '';
    const leitor = r.body.getReader();
    const decod = new TextDecoder();
    let texto = '';
    while (texto.length < 150000) {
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

function frasesUteis(textoLimpo, maximo) {
  const texto = textoLimpo.slice(0, 90000);
  const baixa = texto.toLowerCase();
  const uteis = [];
  const jaTem = trecho => uteis.some(u => u.toLowerCase().includes(trecho.toLowerCase().slice(0, 40)));
  for (const termo of TERMOS) {
    let pos = baixa.indexOf(termo);
    let voltas = 0;
    while (pos >= 0 && voltas < 2 && uteis.length < (maximo || 6)) {
      const trecho = texto.slice(Math.max(0, pos - 130), pos + termo.length + 150).trim();
      if (trecho.length >= 20 && !jaTem(trecho)) uteis.push('…' + trecho + '…');
      pos = baixa.indexOf(termo, pos + termo.length);
      voltas++;
    }
    if (uteis.length >= (maximo || 6)) break;
  }
  return uteis.join(' | ').slice(0, 1400);
}

function evidenciaDaPagina(html, maximo) {
  if (!html) return '';
  const partes = [];
  const titulo = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titulo) partes.push('título da página: ' + limparHtml(titulo[1]));
  const meta = html.match(/<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:name|property)=["'](?:description|og:description)["']/i);
  if (meta) partes.push('descrição da página: ' + limparHtml(meta[1]));
  const trechos = frasesUteis(limparHtml(html), maximo || 5);
  if (trechos) partes.push(trechos);
  return partes.join(' | ').slice(0, 1600);
}

function trechosDoSite(site) {
  if (!site) return Promise.resolve('');
  const url = site.startsWith('http') ? site : 'https://' + site;
  return doCache(cacheTrechos, url, async () => evidenciaDaPagina(await baixarTexto(url, 1600), 5))
    .then(v => v || '');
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
  return resultados.filter(r => r.titulo && /^https?:\/\//.test(r.link));
}

function buscarNaWeb(consulta) {
  return doCache(cacheWeb, consulta, async () => {
    const q = encodeURIComponent(consulta);
    const fontes = [
      baixarTexto('https://html.duckduckgo.com/html/?q=' + q, 2200).then(h => extrairResultados(h, 'ddg')),
      baixarTexto('https://www.bing.com/search?q=' + q + '&setlang=pt-BR&cc=BR', 2200).then(h => extrairResultados(h, 'bing'))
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

function gerarConsultas(pedido, interpretado, destino) {
  const ent = interpretado || {};
  const categoria = ent.categoria === 'motel' ? 'motel' : (ent.categoria || '');
  const comodidades = ent.comodidades || [];
  const sinonimos = comodidades.flatMap(c => (SINONIMOS[c] || [c]).slice(0, 3));
  const regiao = (destino || '').replace(/,?\s*(brasil)$/i, '').trim();
  const consultas = [];
  const base = [categoria, ...comodidades].filter(Boolean).join(' ');
  if (base) consultas.push((base + ' ' + regiao).trim());
  if (comodidades.length) {
    consultas.push((categoria + ' com ' + sinonimos.join(' ') + ' ' + regiao).trim());
    consultas.push(('"' + comodidades.join('" "') + '" ' + categoria + ' ' + regiao).trim());
  }
  if (categoria === 'motel') {
    consultas.push(('guia de motéis ' + regiao + ' ' + comodidades.join(' ')).trim());
    consultas.push(('melhores motéis ' + regiao + ' avaliações ' + comodidades.join(' ')).trim());
  } else if (pedido) {
    consultas.push((pedido + ' ' + regiao).trim().slice(0, 140));
  }
  return [...new Set(consultas.filter(Boolean))].slice(0, 3);
}

function dominioDe(link) {
  try { return new URL(link).hostname.replace(/^www\./, ''); } catch (e) { return link; }
}

function campoOuNaoDivulgado(v) {
  const s = String(v || '').trim();
  if (!s || /^n[aã]o informado$/i.test(s) || /^endere[cç]o n[aã]o informado$/i.test(s)) return 'não divulgado';
  return s;
}

function formatarKm(km) {
  return km != null && Number.isFinite(Number(km)) ? Number(km).toFixed(1).replace('.', ',') + ' km' : 'não divulgado';
}

async function fichaComEvidencia(l, i) {
  const trechos = await trechosDoSite(l.site);
  return `${i + 1}. ${l.nome} | ${l.categoria || ''} | ${campoOuNaoDivulgado(l.endereco)} | ` +
    `${formatarKm(l.distanciaKm)} | horário: ${campoOuNaoDivulgado(l.horario)} | ` +
    `telefone: ${campoOuNaoDivulgado(l.telefone)} | confirmado no mapa (OpenStreetMap): ${l.comodidades && l.comodidades.length ? l.comodidades.join(', ') : 'nenhuma comodidade registrada'} | ` +
    `site oficial: ${campoOuNaoDivulgado(l.site)}${trechos ? ` | trechos do site oficial: "${trechos}"` : ' | sem trechos do site oficial'}`;
}

function montarFallbackServidor({ tarefa, destino, clima, companhia, pedido, interpretado, lugar, lugares, paginasWeb, motivo }) {
  const lista = Array.isArray(lugares) ? lugares : [];
  if (tarefa === 'ideias' && lugar) {
    return [
      `Resumo com dados reais do mapa OpenStreetMap para ${lugar.nome}${motivo ? ' (' + motivo + ')' : ''}.`,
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
      '2) Ideias práticas (marcar como ideia — confirmar estrutura direto com o local):',
      '   • Ideia 1: Planejar o momento sem pressa, levando trilha sonora ou um detalhe especial para a ocasião.',
      '   • Ideia 2: Ligar ou consultar o site oficial para confirmar comodidades desejadas e opções de reserva/pacote (não confirmado no mapa).',
      '   • Ideia 3: Combinar a visita com outra parada real próxima da sua lista para completar o passeio.'
    ].join('\n');
  }

  if (tarefa === 'comparar' && lista.length >= 2) {
    const [a, b] = lista;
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
        : '   • Distância: não divulgado em um ou ambos.',
      '   • Preço e avaliação: não divulgados no mapa — confirme no site oficial ou telefone antes de escolher.'
    ].join('\n');
  }

  if (tarefa === 'trocar') {
    const escolha = lista[0];
    if (!escolha) return 'Não há lugares reais suficientes na lista atual para sugerir troca. Faça uma varredura no radar e tente de novo.';
    return [
      `Sugestão de troca baseada nos lugares reais do OpenStreetMap${motivo ? ' (' + motivo + ')' : ''}:`,
      `• Lugar sugerido: ${escolha.nome} (${escolha.categoria || 'Lugar'}) — ${formatarKm(escolha.distanciaKm)}`,
      `• Endereço: ${campoOuNaoDivulgado(escolha.endereco)}`,
      `• Horário: ${campoOuNaoDivulgado(escolha.horario)} · Preço: não divulgado · Nota: não divulgado`,
      `• Motivo: opção real disponível na lista para atender ao pedido "${pedido || 'troca de parada'}".`
    ].join('\n');
  }

  if (tarefa === 'livre') {
    const ent = interpretado || {};
    const coms = ent.comodidades || [];
    const linhas = [
      `Resultado montado diretamente com dados reais do mapa OpenStreetMap${paginasWeb && paginasWeb.length ? ' e fontes web encontradas' : ''}${motivo ? ' (' + motivo + ')' : ''}.`,
      `Pedido: "${pedido || ''}" · Região: ${destino || 'sua localização'}.`,
      ''
    ];
    if (lista.length) {
      linhas.push(`Opções reais encontradas no mapa (${lista.length} no total — exibindo as 5 mais relevantes):`);
      linhas.push('');
      lista.slice(0, 5).forEach((l, i) => {
        const conf = (l.comodidades || []).filter(c => coms.includes(c));
        const naoConf = coms.filter(c => !(l.comodidades || []).includes(c));
        linhas.push(`${i + 1}. ${l.nome} (${l.categoria || ent.categoria || 'Lugar'}) — ${formatarKm(l.distanciaKm)}`);
        linhas.push(`   • Endereço: ${campoOuNaoDivulgado(l.endereco)}`);
        linhas.push(`   • Confirmado (OpenStreetMap): ${l.comodidades && l.comodidades.length ? l.comodidades.join(', ') : 'nenhuma comodidade registrada no mapa'}`);
        if (coms.length) {
          linhas.push(`   • Pedido — Confirmado: ${conf.length ? conf.join(', ') : 'nenhum item confirmado no mapa'} | Não confirmado: ${naoConf.length ? naoConf.join(', ') : 'nenhum'}`);
        }
        linhas.push(`   • Preço: não divulgado · Nota: não divulgado · Horário: ${campoOuNaoDivulgado(l.horario)}`);
        linhas.push(`   • Telefone: ${campoOuNaoDivulgado(l.telefone)} · Site: ${campoOuNaoDivulgado(l.site)}`);
        linhas.push('');
      });
    } else {
      linhas.push('Nenhum lugar desta categoria estava carregado no mapa para esta busca.');
    }
    if (paginasWeb && paginasWeb.length) {
      linhas.push('Fontes públicas encontradas na web para conferir:');
      paginasWeb.slice(0, 4).forEach((r, i) => {
        linhas.push(`• ${i + 1}. ${r.titulo} (${dominioDe(r.link)}) — ${r.link}`);
      });
      linhas.push('');
    }
    linhas.push(coms.length
      ? `Dica prática: ao ligar ou abrir o site, pergunte diretamente se há "${coms.join(', ')}", valor atual e disponibilidade.`
      : 'Dica prática: confirme preço, nota e horário direto com o estabelecimento — nada aqui foi inventado.');
    return linhas.join('\n').trim();
  }

  // Roteiro (padrão)
  const linhas = [
    `Roteiro montado com os lugares reais achados no OpenStreetMap${motivo ? ' (' + motivo + ')' : ''}.`,
    `Destino: ${destino || 'sua região'} · Clima: ${clima || 'livre'} · Companhia: ${companhia || 'não informada'}.`,
    ''
  ];
  if (!lista.length) {
    linhas.push('Nenhum lugar real foi carregado para montar o roteiro agora. Digite a cidade no radar, faça uma varredura e tente novamente.');
    return linhas.join('\n');
  }
  const porCat = new Map();
  for (const l of lista) {
    const k = l.categoriaId || l.categoria || 'geral';
    if (!porCat.has(k)) porCat.set(k, []);
    porCat.get(k).push(l);
  }
  const escolhidos = [];
  const cats = [...porCat.keys()];
  let rodada = 0;
  while (escolhidos.length < Math.min(5, lista.length) && rodada < 5) {
    for (const c of cats) {
      const arr = porCat.get(c);
      if (arr[rodada] && escolhidos.length < 5) escolhidos.push(arr[rodada]);
    }
    rodada++;
  }
  const rotulos = ['Parada 1 (Abertura)', 'Parada 2 (Principal)', 'Parada 3 (Pausa / passeio)', 'Parada 4 (Fim de tarde / noite)', 'Parada 5 (Encerramento)'];
  escolhidos.forEach((l, i) => {
    linhas.push(`${rotulos[i] || ('Parada ' + (i + 1))}: ${l.nome} (${l.categoria || 'Lugar'})`);
    linhas.push(`   • Distância: ${formatarKm(l.distanciaKm)} · Endereço: ${campoOuNaoDivulgado(l.endereco)}`);
    linhas.push(`   • Horário: ${campoOuNaoDivulgado(l.horario)} · Preço: não divulgado · Nota: não divulgado`);
    if (l.telefone || l.site) {
      linhas.push(`   • Telefone: ${campoOuNaoDivulgado(l.telefone)} · Site: ${campoOuNaoDivulgado(l.site)}`);
    }
    linhas.push('');
  });
  linhas.push('Dica prática: confirme horário e valores direto com cada local antes de sair — todos os nomes e endereços acima são reais do OpenStreetMap.');
  return linhas.join('\n').trim();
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
            generationConfig: { maxOutputTokens: maxTokens, temperature: 0.4 }
          })
        });
        if (!r.ok || !r.body) {
          falhas.push('Gemini ' + modelo + ' respondeu ' + r.status);
          // 404/400/401/403 não resolve com retry no mesmo modelo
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
        model: modeloGroq, stream: true, max_tokens: maxTokens, temperature: 0.4,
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
  const prazoRestante = () => Math.max(0, 26000 - (Date.now() - inicioReq));

  const corpo = req.body || {};
  const { tarefa, destino, clima, companhia, lugares, pedido, interpretado, lugar, stream } = corpo;
  const querMotel = ehPedidoMotel(pedido, interpretado) || (lugar && ehPedidoMotel(pedido, { categoria: lugar.categoriaId }));
  const listaBase = filtrarPorTipoPedido(pedido, interpretado, lugares || []).slice(0, 30);
  const lugarSeguro = (lugar && (!querMotel || ehMotelEstrito(lugar))) ? lugar : null;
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

  let paginasWebColetadas = [];
  const entregarContingencia = (motivo, detalheFalha, semChave) => {
    const textoFallback = montarFallbackServidor({
      tarefa, destino, clima, companhia, pedido, interpretado,
      lugar: lugarSeguro || lugar, lugares: listaBase, paginasWeb: paginasWebColetadas, motivo
    });
    return terminar({
      fonte: 'OpenStreetMap (dados reais do mapa)',
      contingencia: true,
      semChave: !!semChave,
      detalheFalha: detalheFalha || '',
      texto: textoFallback
    });
  };

  try {
    const chaveResposta = JSON.stringify({
      tarefa, destino, clima, companhia, pedido, interpretado,
      lugar: lugarSeguro ? lugarSeguro.nome : null,
      lugares: listaBase.map(l => l.nome)
    });
    const guardada = cacheResposta.get(chaveResposta);
    if (guardada && Date.now() - guardada.t < TTL) {
      etapa('montando', 'Resposta igual guardada da última procura — usando na hora.');
      return terminar({ ...guardada.resultado, cache: true });
    }

    const regraMotel = querMotel
      ? '\nREGRA ABSOLUTA DE MOTEL: o pedido é SOMENTE para MOTEL. NUNCA recomende, mencione ou compare hotel, hostel, pousada, guest house, apartamento, flat ou resort.'
      : '';

    let prompt;
    let maxTokens = 2000;

    if (tarefa === 'ideias' && (lugarSeguro || lugar)) {
      const alvo = lugarSeguro || lugar;
      maxTokens = 1800;
      etapa('conferindo', 'Conferindo o site oficial de ' + alvo.nome + ' e o que o mapa registra…');
      const ficha = await fichaComEvidencia(alvo, 0);
      prompt = `Você é a IA do Radar PVSR. A pessoa perguntou: "${pedido || 'o que posso fazer de diferente aqui?'}"
Companhia: ${companhia || 'não dita'}. Lugar (real, achado no OpenStreetMap):
${ficha}

Responda em pt-BR, direto e claro, em duas partes (sem cortar o texto no final):
1) "O que o lugar confirma oferecer:" — só comodidades/serviços que estejam no mapa ou nos trechos do site oficial acima, citando a fonte. Sinônimos valem: hidro = hidromassagem/jacuzzi/ofurô/spa privativo; cascata = queda d'água. Se nada foi confirmado, diga isso claramente.
2) "Ideias pra fazer diferente:" — 4 a 6 ideias criativas e respeitosas para aproveitar o lugar (com a companhia citada), cada uma marcada como ideia. Ideia que dependa de comodidade NÃO confirmada deve dizer "se tiver X (não confirmado)".
REGRAS DURAS: nunca invente comodidade, preço, nota, foto ou horário do lugar; quando não divulgado, diga "não divulgado".${regraMotel}`;
    } else if (tarefa === 'comparar' && listaBase.length >= 2) {
      maxTokens = 2000;
      etapa('conferindo', 'Conferindo o site oficial dos dois lugares ao mesmo tempo…');
      const fichas = await Promise.all(listaBase.slice(0, 2).map((l, i) => fichaComEvidencia(l, i)));
      prompt = `Você é a IA do Radar PVSR. Compare estes dois lugares reais lado a lado, em pt-BR direto e completo (sem cortar no meio). Companhia: ${companhia || 'não dita'}.
${fichas.join('\n')}

Monte a comparação item a item: distância, comodidades confirmadas (citando fonte: mapa ou site oficial; sinônimos valem: hidro = hidromassagem/jacuzzi/ofurô/spa), preço, nota/avaliação, horário, telefone/site — e para quem cada um serve melhor. Feche com um veredito claro de qual escolher conforme o que a pessoa procura.
REGRAS DURAS: preço, nota, foto e horário só se estiverem nas fichas/trechos acima; senão escreva "não divulgado" para aquele lugar. Nunca invente comodidade nem avaliação.${regraMotel}`;
    } else if (tarefa === 'livre') {
      maxTokens = 2600;
      const candidatos = listaBase.slice(0, 10);
      const consultas = gerarConsultas(pedido, interpretado, destino);
      etapa('web', 'Procurando na web: "' + (consultas[0] || pedido) + '" + sites oficiais, guias e avaliações…');

      const [resultadosWebBrutos, trechos] = await Promise.all([
        Promise.all(consultas.map(buscarNaWeb)).then(listas => {
          const vistos = new Set();
          const juntos = [];
          for (const lista of listas) {
            for (const r of lista) {
              const chave = r.link.split('?')[0];
              if (!vistos.has(chave)) { vistos.add(chave); juntos.push(r); }
            }
          }
          return juntos.slice(0, 12);
        }),
        Promise.all(candidatos.map(l => trechosDoSite(l.site)))
      ]);

      // Se o pedido for motel, remove resultados web de hotel/hostel/pousada/resort/flat
      const resultadosWeb = querMotel
        ? resultadosWebBrutos.filter(r => !ehExcluidoDeMotel({ titulo: r.titulo + ' ' + r.trecho }))
        : resultadosWebBrutos;

      etapa('conferindo', 'Conferindo ' + candidatos.length + ' lugares do mapa e ' + resultadosWeb.length + ' fontes da web…');
      paginasWebColetadas = await Promise.all(resultadosWeb.slice(0, 4).map(async r => {
        const trechosPagina = evidenciaDaPagina(await baixarTexto(r.link, 1600), 4);
        return { ...r, trechosPagina };
      }));

      const lista = candidatos.length
        ? candidatos.map((l, i) =>
            `${i + 1}. ${l.nome} | ${l.categoria || ''} | ${campoOuNaoDivulgado(l.endereco)} | ` +
            `${formatarKm(l.distanciaKm)} | horário: ${campoOuNaoDivulgado(l.horario)} | ` +
            `telefone: ${campoOuNaoDivulgado(l.telefone)} | confirmado no mapa (OpenStreetMap): ${l.comodidades && l.comodidades.length ? l.comodidades.join(', ') : 'nenhuma comodidade registrada'} | ` +
            `site oficial: ${campoOuNaoDivulgado(l.site)}${trechos[i] ? ` | trechos do site oficial: "${trechos[i]}"` : ' | sem trechos do site oficial'}`
          ).join('\n')
        : '(nenhum lugar dessa categoria veio do mapa nesta tentativa — use somente fontes reais da web abaixo, ou informe claramente se não houver confirmação)';

      const fontesWeb = paginasWebColetadas.length
        ? paginasWebColetadas.map((r, i) =>
            `Fonte ${i + 1}: ${r.titulo} (${dominioDe(r.link)}) — ${r.link}\n  trecho da busca: "${r.trecho || 'sem trecho'}"` +
            (r.trechosPagina ? `\n  trechos da página: "${r.trechosPagina}"` : ''))
          .join('\n')
        : '(a busca na web não retornou fontes desta vez)';

      const ent = interpretado || {};
      const sinonimosTexto = (ent.comodidades || [])
        .map(c => c + ' = ' + (SINONIMOS[c] || [c]).join('/')).join('; ');

      prompt = `Você é a IA do Radar PVSR, esperta e honesta. A pessoa pesquisou livre: "${pedido}".
Entendido do pedido: categoria ${ent.categoria || 'não definida'}; comodidades pedidas: ${ent.comodidades && ent.comodidades.length ? ent.comodidades.join(', ') : 'nenhuma específica'}; preço máximo: ${ent.precoMax ? 'R$ ' + ent.precoMax : 'não dito'}; companhia: ${companhia || 'não dita'}; quer avaliações boas: ${ent.qualidade ? 'sim' : 'não dito'}. Região da busca: ${destino || 'localização da pessoa'}.
SINÔNIMOS QUE VALEM COMO A MESMA COISA: ${sinonimosTexto || 'hidro = hidromassagem/jacuzzi/ofurô/spa privativo; cascata = queda d\'água/cachoeira artificial'}.

LUGARES REAIS DO MAPA (OpenStreetMap):
${lista}

FONTES DA WEB (consultas: ${consultas.map(c => '"' + c + '"').join(', ')}):
${fontesWeb}

Sua missão (pt-BR, direto, completo e sem cortar o final):
1) Recomende até 5 lugares reais, do que melhor atende ao pedido para o que menos atende. Só recomende lugares presentes na lista do mapa acima ou nas fontes da web acima.
2) Para CADA recomendado, separe: "Confirmado:" (citando a fonte: mapa OpenStreetMap, site oficial ou domínio/link da web) e "Não confirmado:" (o que foi pedido e nenhuma fonte confirmou).
3) Avaliação/nota/preço/horário/telefone só se constar explicitamente numa fonte acima; senão escreva "não divulgado".
REGRAS DURAS: nunca invente lugar, comodidade, nota, preço, foto, horário, endereço ou telefone. Se nenhum lugar confirmar todas as comodidades pedidas, mostre os mais prováveis da lista acima para ligar e perguntar (com telefone/site quando houver), dizendo exatamente o que perguntar.${regraMotel}`;
    } else {
      const lista = listaBase.map((l, i) =>
        `${i + 1}. ${l.nome} | ${l.categoria || ''} | ${campoOuNaoDivulgado(l.endereco)} | ${formatarKm(l.distanciaKm)} | horário: ${campoOuNaoDivulgado(l.horario)} | telefone: ${campoOuNaoDivulgado(l.telefone)}`
      ).join('\n');
      maxTokens = tarefa === 'trocar' ? 900 : 2400;
      etapa('conferindo', 'Conferindo os ' + listaBase.length + ' lugares reais achados…');
      prompt = tarefa === 'trocar'
        ? `Você é a IA do Radar PVSR. A pessoa quer trocar uma parada do roteiro. Pedido dela: "${pedido}". Destino: ${destino}. Companhia: ${companhia}. Lugares reais disponíveis:\n${lista}\nResponda em pt-BR, direto e completo: sugira 1 lugar da lista acima que atende ao pedido, com o motivo. Nunca invente preço, nota, foto ou horário; se não estiver na lista, escreva "não divulgado".${regraMotel}`
        : `Você é a IA do Radar PVSR. Monte um roteiro automático em ${destino}, clima/estilo: ${clima}, companhia: ${companhia}. Use SOMENTE lugares reais desta lista:\n${lista}\nMonte de 3 a 5 paradas na ordem do passeio (ou tantas quantas houver se a lista tiver menos), com faixa de horário sugerida, distância real da lista, endereço da lista e motivo de cada parada, em pt-BR direto e completo (sem cortar no meio). Nunca invente lugar, preço, nota, foto ou horário de funcionamento; quando não estiver na lista, escreva "não divulgado". Termine com uma dica prática curta.${regraMotel}`;
    }

    const geminiKey = process.env.GEMINI_API_KEY;
    const groqKey = process.env.GROQ_API_KEY;
    if (!geminiKey && !groqKey) {
      return entregarContingencia('modo sem chave de IA configurada no servidor', 'sem chave de IA', true);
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
      return entregarContingencia('a IA não respondeu a tempo; exibindo os dados reais já conferidos', falhas.join('; '), false);
    }

    const resultado = { fonte, texto: texto.trim() };
    cacheResposta.set(chaveResposta, { t: Date.now(), resultado });
    return terminar(resultado);
  } catch (e) {
    return entregarContingencia('falha temporária no servidor da IA; exibindo os dados reais do mapa', e.message || String(e), false);
  }
}

handler._internal = {
  normalizarTexto,
  ehPedidoMotel,
  ehExcluidoDeMotel,
  ehMotelEstrito,
  filtrarPorTipoPedido,
  montarFallbackServidor,
  gerarConsultas,
  urlPublicaSegura
};

module.exports = handler;
