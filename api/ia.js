// Radar PVSR — função servidor: chama Gemini (GEMINI_API_KEY) com fallback Groq (GROQ_API_KEY).
// A chave fica só na variável de ambiente da Vercel, nunca no navegador nem no código.
//
// Inteligência da busca livre: além do OpenStreetMap, o servidor procura na web de verdade
// (buscadores públicos + sites oficiais + guias + avaliações), entende sinônimos
// (hidro = hidromassagem/jacuzzi/ofurô/spa; cascata = queda d'água) e só afirma o que
// uma fonte citada confirma. Nunca inventa comodidade, nota, preço ou horário.
//
// Velocidade: tudo em paralelo com teto curto, cache em memória, resposta em fluxo
// (eventos NDJSON: etapa → parcial → fim/erro) para a tela mostrar "IA TRABALHANDO".

function filtrarPorTipoPedido(pedido,interpretado,lugares){const texto=' '+String(pedido||'').toLowerCase()+' ';const mapa=[['motel',['tourism=motel'],['motel']],['hotel',['tourism=hotel'],['hotel']],['pousada',['tourism=guest_house'],['pousada']],['restaurante',['amenity=restaurant'],['comer']],['bar',['amenity=bar'],['bares']],['balada',['amenity=nightclub'],['balada']],['show',['amenity=theatre','amenity=events_venue'],['shows']],['turistico',['tourism=attraction','tourism=museum','tourism=viewpoint'],['turistico']],['turístico',['tourism=attraction','tourism=museum','tourism=viewpoint'],['turistico']],['loja',[],['comprar']]];const pedidos=mapa.filter(([p])=>texto.includes(' '+p+' ')||texto.includes(' '+p+'s '));const ci=interpretado&&(interpretado.cat||interpretado.categoriaId);if(ci&&!pedidos.some(p=>p[2].includes(ci))){const a=mapa.find(p=>p[2].includes(ci));if(a)pedidos.push(a);}if(!pedidos.length)return lugares;const tipos=new Set(pedidos.flatMap(p=>p[1]));const cats=new Set(pedidos.flatMap(p=>p[2]));return lugares.filter(l=>{if(l.tipoReal&&tipos.has(l.tipoReal))return true;if(cats.has('comprar')&&l.tipoReal&&l.tipoReal.startsWith('shop=')&&l.tipoReal!=='shop=mall')return true;return !!(l.categoriaId&&cats.has(l.categoriaId));});} const SINONIMOS = {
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

// Caches em memória (reaproveitados entre chamadas na mesma instância).
const cacheTrechos = new Map(); // url -> {t, promessa}
const cacheWeb = new Map();     // consulta -> {t, promessa}
const cacheResposta = new Map();// corpo -> {t, resultado}
const TTL = 10 * 60 * 1000;

function doCache(mapa, chave, produzir) {
  const item = mapa.get(chave);
  if (item && Date.now() - item.t < TTL) return item.promessa;
  const promessa = Promise.resolve().then(produzir).catch(() => null);
  mapa.set(chave, { t: Date.now(), promessa });
  if (mapa.size > 200) mapa.delete(mapa.keys().next().value);
  return promessa;
}

const ENTIDADES = { aacute: 'á', agrave: 'à', acirc: 'â', atilde: 'ã', eacute: 'é', ecirc: 'ê',
  iacute: 'í', oacute: 'ó', ocirc: 'ô', otilde: 'õ', uacute: 'ú', ccedil: 'ç', ntilde: 'ñ',
  Aacute: 'Á', Agrave: 'À', Acirc: 'Â', Atilde: 'Ã', Eacute: 'É', Ecirc: 'Ê', Iacute: 'Í',
  Oacute: 'Ó', Ocirc: 'Ô', Otilde: 'Õ', Uacute: 'Ú', Ccedil: 'Ç' };
function limparHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n))
    .replace(/&([A-Za-z]+);/g, (m, nome) => ENTIDADES[nome] ||
      ({ nbsp: ' ', amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' })[nome] || ' ')
    .replace(/\s+/g, ' ').trim();
}

// Lê no máximo ~150 KB da página (não baixa site inteiro) com teto de tempo curto.
async function baixarTexto(url, tetoMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), tetoMs);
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
  } catch (e) { return ''; }
  finally { clearTimeout(timer); }
}

function frasesUteis(textoLimpo, maximo) {
  const texto = textoLimpo.slice(0, 90000);
  const baixa = texto.toLowerCase();
  const uteis = [];
  const jaTem = trecho => uteis.some(u => u.toLowerCase().includes(trecho.toLowerCase().slice(0, 40)));
  // Janelas de contexto ao redor dos termos (funciona mesmo sem pontuação na página).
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

// Título + meta descrição + trechos: evidência real da página, sem inventar.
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

// Trechos do site oficial que mencionam comodidades/preço/avaliação. Nunca inventa:
// só devolve texto que realmente estava na página.
function trechosDoSite(site) {
  if (!site) return Promise.resolve('');
  const url = site.startsWith('http') ? site : 'https://' + site;
  return doCache(cacheTrechos, url, async () => evidenciaDaPagina(await baixarTexto(url, 1800), 5))
    .then(v => v || '');
}

/* ===== Busca na web de verdade (buscadores públicos, sem chave) ===== */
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
  } else { // bing
    const re = /<li class="b_algo"[\s\S]*?<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<li class="b_algo"|$)/gi;
    let m;
    while ((m = re.exec(html)) && resultados.length < 8) {
      let link = m[1].replace(/&amp;/g, '&');
      const u = link.match(/[?&]u=a1([^&]+)/);
      if (u) { // link de redirecionamento do Bing: destino real em base64url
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
      baixarTexto('https://html.duckduckgo.com/html/?q=' + q, 2800).then(h => extrairResultados(h, 'ddg')),
      baixarTexto('https://www.bing.com/search?q=' + q + '&setlang=pt-BR&cc=BR', 2800).then(h => extrairResultados(h, 'bing'))
    ];
    const todas = await Promise.allSettled(fontes);
    const vistos = new Set(); const juntos = [];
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

// Monta consultas espertas: pedido + sinônimos + região + guias/avaliações.
function gerarConsultas(pedido, interpretado, destino) {
  const ent = interpretado || {};
  const categoria = ent.categoria === 'motel' ? 'motel' : (ent.categoria || '');
  const comodidades = ent.comodidades || [];
  const sinonimos = comodidades.flatMap(c => (SINONIMOS[c] || [c]).slice(0, 3));
  const regiao = (destino || '').replace(/,?\s*(são paulo|sp|brasil)$/i, '').trim();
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
  return [...new Set(consultas.filter(Boolean))].slice(0, 4);
}

function dominioDe(link) {
  try { return new URL(link).hostname.replace(/^www\./, ''); } catch (e) { return link; }
}

async function fichaComEvidencia(l, i) {
  const trechos = await trechosDoSite(l.site);
  return `${i + 1}. ${l.nome} | ${l.categoria || ''} | ${l.endereco || 'endereço não informado'} | ` +
    `${l.distanciaKm != null ? l.distanciaKm.toFixed(1) + ' km' : 'distância não informada'} | horário: ${l.horario || 'não informado'} | ` +
    `telefone: ${l.telefone || 'não informado'} | confirmado no mapa (OpenStreetMap): ${l.comodidades && l.comodidades.length ? l.comodidades.join(', ') : 'nenhuma comodidade registrada'} | ` +
    `site oficial: ${l.site || 'não informado'}${trechos ? ` | trechos do site oficial: "${trechos}"` : ' | sem trechos do site oficial'}`;
}

/* ===== IA em fluxo: Gemini (stream) com fallback Groq (stream) ===== */
async function lerFluxoSSE(resposta, aoTexto) {
  const leitor = resposta.body.getReader();
  const decod = new TextDecoder();
  let resto = '', total = '';
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    resto += decod.decode(value, { stream: true });
    let corte;
    while ((corte = resto.indexOf('\n')) >= 0) {
      const linha = resto.slice(0, corte).trim(); resto = resto.slice(corte + 1);
      if (!linha.startsWith('data:')) continue;
      const dados = linha.slice(5).trim();
      if (!dados || dados === '[DONE]') continue;
      let j; try { j = JSON.parse(dados); } catch (e) { continue; }
      const pedaco =
        j?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') ||
        j?.choices?.[0]?.delta?.content || '';
      if (pedaco) { total += pedaco; aoTexto(total); }
    }
  }
  return total;
}

async function chamarGemini(chave, prompt, maxTokens, aoParcial, falhas) {
  for (const modelo of ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.1-flash-lite']) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:streamGenerateContent?alt=sse`, {
        method: 'POST', signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': chave },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { maxOutputTokens: maxTokens, temperature: 0.4 }
        })
      });
      if (!r.ok || !r.body) { falhas.push('Gemini ' + modelo + ' respondeu ' + r.status); continue; }
      const texto = await lerFluxoSSE(r, aoParcial);
      if (texto.trim()) return texto;
      falhas.push('Gemini ' + modelo + ' respondeu vazio');
    } catch (e) {
      falhas.push('Gemini ' + modelo + ': ' + (e.name === 'AbortError' ? 'tempo esgotado (30s)' : 'falha de rede'));
    } finally { clearTimeout(timer); }
  }
  return '';
}

async function chamarGroq(chave, prompt, maxTokens, aoParcial, falhas) { for (const modeloGroq of ['openai/gpt-oss-120b', 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant']) { const r = await chamarGroqUm(modeloGroq, chave, prompt, maxTokens, aoParcial, falhas); if (r) return r; } return null; } async function chamarGroqUm(modeloGroq, chave, prompt, maxTokens, aoParcial, falhas) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST', signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${chave}` },
      body: JSON.stringify({
        model: modeloGroq, stream: true, max_tokens: maxTokens, temperature: 0.4,
        messages: [{ role: 'user', content: prompt }]
      })
    });
    if (!r.ok || !r.body) { falhas.push('Groq (reserva) respondeu ' + r.status); return ''; }
    return await lerFluxoSSE(r, aoParcial);
  } catch (e) {
    falhas.push('Groq (reserva): ' + (e.name === 'AbortError' ? 'tempo esgotado (25s)' : 'falha de rede'));
    return '';
  } finally { clearTimeout(timer); }
}

function filtrarPorTipoPedido(pedido,interpretado,lugares){const texto=String(pedido||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');const mapa=[['motel',['tourism=motel'],['motel']],['hotel',['tourism=hotel'],['hotel']],['pousada',['tourism=guest_house'],['pousada']],['restaurante',['amenity=restaurant'],['comer']],['bar',['amenity=bar'],['bares']],['balada',['amenity=nightclub'],['balada']],['show',['amenity=theatre','amenity=events_venue'],['shows']],['turistico',['tourism=attraction','tourism=museum','tourism=viewpoint'],['turistico']],['loja',[],['comprar']]];const pedidos=mapa.filter(([palavra])=>new RegExp('\b'+palavra+'s?\b').test(texto));const catInterp=interpretado&&(interpretado.cat||interpretado.categoriaId||interpretado.categoria);if(catInterp&&!pedidos.some(p=>p[2].includes(catInterp))){const achado=mapa.find(p=>p[2].includes(catInterp));if(achado)pedidos.push(achado);}if(!pedidos.length)return lugares;const tipos=new Set(pedidos.flatMap(p=>p[1]));const cats=new Set(pedidos.flatMap(p=>p[2]));return lugares.filter(l=>{if(l.tipoReal&&tipos.has(l.tipoReal))return true;if(cats.has('comprar')&&l.tipoReal&&l.tipoReal.startsWith('shop=')&&l.tipoReal!=='shop=mall')return true;if(l.categoriaId)return cats.has(l.categoriaId);return false;});} module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ erro: 'Use POST' });
  const corpo = req.body || {};
  const { tarefa, destino, clima, companhia, lugares, pedido, interpretado, lugar, stream } = corpo;
  const listaBase = filtrarPorTipoPedido(pedido, interpretado, lugares || []).slice(0, 30);
  const querFluxo = stream === true;

  if (querFluxo) {
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no'
    });
  }
  const evento = obj => { if (querFluxo) res.write(JSON.stringify(obj) + '\n'); };
  const etapa = (fase, texto) => evento({ tipo: 'etapa', fase, texto });
  const terminar = resultado => {
    if (querFluxo) { evento({ tipo: 'fim', ...resultado }); res.end(); }
    else res.status(200).json(resultado);
  };
  const falhar = texto => {
    if (querFluxo) { evento({ tipo: 'erro', texto }); res.end(); }
    else res.status(200).json({ semChave: false, texto });
  };

  try {
    // Resposta igual guardada: volta na hora.
    const chaveResposta = JSON.stringify({ tarefa, destino, clima, companhia, pedido, interpretado, lugar, lugares: listaBase.map(l => l.nome) });
    const guardada = cacheResposta.get(chaveResposta);
    if (guardada && Date.now() - guardada.t < TTL) {
      etapa('montando', 'Resposta igual guardada da última procura — usando na hora.');
      return terminar({ ...guardada.resultado, cache: true });
    }

    let prompt, maxTokens = 900;
    if (tarefa === 'ideias' && lugar) {
      maxTokens = 750;
      etapa('conferindo', 'Conferindo o site oficial de ' + lugar.nome + ' e o que o mapa registra…');
      const ficha = await fichaComEvidencia(lugar, 0);
      prompt = `Você é a IA do Radar PVSR. A pessoa perguntou: "${pedido || 'o que posso fazer de diferente aqui?'}"
Companhia: ${companhia || 'não dita'}. Lugar (real, achado no OpenStreetMap):
${ficha}

Responda em pt-BR, direto e premium, em duas partes claras (máximo ~350 palavras):
1) "O que o lugar confirma oferecer:" — só comodidades/serviços que estejam no mapa ou nos trechos do site oficial acima, citando a fonte. Sinônimos valem: hidro = hidromassagem/jacuzzi/ofurô/spa privativo; cascata = queda d'água. Se nada foi confirmado, diga isso claramente.
2) "Ideias pra fazer diferente:" — 4 a 6 ideias criativas e respeitosas para aproveitar o lugar (com a parceira/companhia citada), cada uma marcada como ideia. Ideia que dependa de comodidade NÃO confirmada deve dizer "se tiver X (não confirmado)".
REGRAS DURAS: nunca invente comodidade, preço, nota ou horário do lugar. Não prometa que o lugar oferece algo que não foi confirmado.`;
    } else if (tarefa === 'comparar' && listaBase.length >= 2) {
      maxTokens = 850;
      etapa('conferindo', 'Conferindo o site oficial dos dois lugares ao mesmo tempo…');
      const fichas = await Promise.all(listaBase.slice(0, 2).map((l, i) => fichaComEvidencia(l, i)));
      prompt = `Você é a IA do Radar PVSR. Compare estes dois lugares reais lado a lado, em pt-BR direto e premium (máximo ~400 palavras). Companhia: ${companhia || 'não dita'}.
${fichas.join('\n')}

Monte a comparação item a item: distância, comodidades confirmadas (citando fonte: mapa ou site oficial; sinônimos valem: hidro = hidromassagem/jacuzzi/ofurô/spa), preço, nota/avaliação, horário, telefone/site — e para quem cada um serve melhor. Feche com um veredito curto de qual escolher conforme o que a pessoa procura.
REGRAS DURAS: preço, nota e horário só se estiverem nas fichas/trechos acima; senão escreva "não divulgado" para aquele lugar. Nunca invente comodidade nem avaliação. Se um item não foi divulgado em nenhum dos dois, diga que não dá para comparar nesse item.`;
    } else if (tarefa === 'livre') {
      maxTokens = 1100;
      const candidatos = listaBase.slice(0, 10);
      const consultas = gerarConsultas(pedido, interpretado, destino);
      etapa('web', 'Procurando na web de verdade: "' + consultas[0] + '" + sites oficiais, guias e avaliações…');
      // Web + sites oficiais em paralelo, tetos curtos.
      const [resultadosWeb, trechos] = await Promise.all([
        Promise.all(consultas.map(buscarNaWeb)).then(listas => {
          const vistos = new Set(); const juntos = [];
          for (const lista of listas) for (const r of lista) {
            const chave = r.link.split('?')[0];
            if (!vistos.has(chave)) { vistos.add(chave); juntos.push(r); }
          }
          return juntos.slice(0, 14);
        }),
        Promise.all(candidatos.map(l => trechosDoSite(l.site)))
      ]);
      etapa('conferindo', 'Achei ' + resultadosWeb.length + ' fontes na web. Conferindo o que cada uma confirma, com sinônimos…');
      // Abre as páginas mais promissoras da web (guias/oficiais) e extrai trechos reais.
      const paginasWeb = await Promise.all(resultadosWeb.slice(0, 6).map(async r => {
        const trechosPagina = evidenciaDaPagina(await baixarTexto(r.link, 2000), 5);
        return { ...r, trechosPagina };
      }));
      const lista = candidatos.map((l, i) =>
        `${i + 1}. ${l.nome} | ${l.categoria || ''} | ${l.endereco || 'endereço não informado'} | ` +
        `${l.distanciaKm != null ? l.distanciaKm.toFixed(1) + ' km' : 'distância não informada'} | horário: ${l.horario || 'não informado'} | ` +
        `telefone: ${l.telefone || 'não informado'} | confirmado no mapa (OpenStreetMap): ${l.comodidades && l.comodidades.length ? l.comodidades.join(', ') : 'nenhuma comodidade registrada'} | ` +
        `site oficial: ${l.site || 'não informado'}${trechos[i] ? ` | trechos do site oficial: "${trechos[i]}"` : ' | sem trechos do site oficial'}`
      ).join('\n');
      const fontesWeb = paginasWeb.length
        ? paginasWeb.map((r, i) =>
            `Fonte ${i + 1}: ${r.titulo} (${dominioDe(r.link)}) — ${r.link}\n  trecho da busca: "${r.trecho || 'sem trecho'}"` +
            (r.trechosPagina ? `\n  trechos da página: "${r.trechosPagina}"` : ''))
          .join('\n')
        : '(a busca na web não retornou fontes desta vez)';
      const ent = interpretado || {};
      const sinonimosTexto = (ent.comodidades || [])
        .map(c => c + ' = ' + (SINONIMOS[c] || [c]).join('/')).join('; ');
      prompt = `Você é a IA do Radar PVSR, esperta e honesta. A pessoa pesquisou livre: "${pedido}".
Entendido do pedido: categoria ${ent.categoria || 'não definida'}; comodidades pedidas: ${ent.comodidades && ent.comodidades.length ? ent.comodidades.join(', ') : 'nenhuma específica'}; preço máximo: ${ent.precoMax ? 'R$ ' + ent.precoMax : 'não dito'}; companhia: ${companhia || 'não dita'}; quer avaliações boas: ${ent.qualidade ? 'sim' : 'não dito'}. Região da busca: ${destino || 'localização da pessoa'} (raio ampliado, inclui cidades vizinhas).
SINÔNIMOS QUE VALEM COMO A MESMA COISA: ${sinonimosTexto || 'hidro = hidromassagem/jacuzzi/ofurô/spa privativo; cascata = queda d\'água/cachoeira artificial'}. Se uma fonte diz "suíte com hidromassagem e cascata", isso CONFIRMA hidro + cascata. "Spa" sozinho só confirma hidro se for na suíte/privativo; senão marque como provável.

LUGARES REAIS DO MAPA (OpenStreetMap):
${lista}

FONTES DA WEB (busca feita agora com as consultas: ${consultas.map(c => '"' + c + '"').join(', ')}):
${fontesWeb}

Sua missão (pt-BR, direto, máximo ~500 palavras):
1) Recomende até 5 lugares, do que melhor atende ao pedido para o que menos atende. Pode recomendar lugar que só apareceu nas fontes da web (guia/site oficial/avaliação), desde que a fonte mostre que é da região; se a região não estiver clara na fonte, diga "região não confirmada na fonte".
2) Para CADA recomendado, separe: "Confirmado:" (só o que mapa/site oficial/fonte da web realmente diz, CITANDO a fonte pelo nome/domínio e o link quando for da web) e "Não confirmado:" (o que foi pedido e nenhuma fonte confirmou). Termo ambíguo (ex.: "spa" sem dizer se é na suíte) entra como "provável, confirmar ligando".
3) Avaliação/nota/preço/horário só com número explícito numa fonte citada; senão "não divulgado".
REGRAS DURAS: nunca invente comodidade, nota, preço, horário, endereço ou telefone. Não responda só "não divulgado" sem mostrar o trabalho: se NENHUM lugar confirmar as comodidades pedidas, comece dizendo o que você procurou e onde (consultas, sites oficiais, guias, raio ampliado), e mostre os 3 mais prováveis para LIGAR e perguntar (com telefone/site/link quando houver nas fontes), dizendo exatamente o que perguntar. Termine com uma dica prática curta.`;
    } else {
      const lista = listaBase.map((l, i) =>
        `${i + 1}. ${l.nome} | ${l.categoria || ''} | ${l.endereco || 'endereço não informado'} | ${l.distanciaKm != null ? l.distanciaKm.toFixed(1) + ' km' : 'distância não informada'} | horário: ${l.horario || 'não informado'}`
      ).join('\n');
      maxTokens = tarefa === 'trocar' ? 400 : 950;
      etapa('conferindo', 'Conferindo os lugares reais achados…');
      prompt = tarefa === 'trocar'
        ? `Você é a IA do Radar PVSR. A pessoa quer trocar uma parada do roteiro. Pedido dela: "${pedido}". Destino: ${destino}. Companhia: ${companhia}. Lugares reais disponíveis:\n${lista}\nResponda em pt-BR, curto (máximo ~180 palavras): sugira 1 lugar da lista que atende o pedido, com o motivo. Nunca invente preço, nota ou horário; se não estiver na lista, diga "não divulgado".`
        : `Você é a IA do Radar PVSR. Monte um roteiro automático em ${destino}, clima/estilo: ${clima}, companhia: ${companhia}. Use SOMENTE lugares reais desta lista:\n${lista}\nMonte 3 a 5 paradas na ordem do passeio, com horário sugerido, distância e motivo de cada uma, em pt-BR, direto e premium (máximo ~450 palavras). Nunca invente preço, nota ou horário de funcionamento; quando não souber, escreva "não divulgado". Termine com uma dica prática curta.`;
    }

    const geminiKey = process.env.GEMINI_API_KEY;
    const groqKey = process.env.GROQ_API_KEY;
    if (!geminiKey && !groqKey) {
      return terminar({ semChave: true, texto: 'A IA ainda não foi ligada neste site: falta cadastrar a chave gratuita do Gemini (GEMINI_API_KEY) nas variáveis de ambiente da Vercel. A busca de lugares continua funcionando normalmente.' });
    }
    etapa('montando', 'Fontes conferidas. A IA está escrevendo a resposta…');
    const falhas = [];
    let ultimoParcialEnviado = 0;
    const aoParcial = textoParcial => {
      const agora = Date.now();
      if (agora - ultimoParcialEnviado > 350) { // não inunda a tela
        ultimoParcialEnviado = agora;
        evento({ tipo: 'parcial', texto: textoParcial });
      }
    };
    let fonte = '', texto = '';
    if (geminiKey) { texto = await chamarGemini(geminiKey, prompt, maxTokens, aoParcial, falhas); if (texto) fonte = 'Gemini'; }
    if (!texto && groqKey) {
      etapa('montando', 'Gemini não respondeu; tentando a IA reserva (Groq)…');
      texto = await chamarGroq(groqKey, prompt, maxTokens, aoParcial, falhas);
      if (texto) fonte = 'Groq (reserva)';
    }
    if (!texto) {
      return falhar('a IA não respondeu agora. Detalhe: ' + (falhas.join('; ') || 'sem detalhe') +
        '. A busca de lugares continua funcionando; tente de novo em alguns minutos.');
    }
    const resultado = { fonte, texto: texto.trim() };
    cacheResposta.set(chaveResposta, { t: Date.now(), resultado });
    return terminar(resultado);
  } catch (e) {
    return falhar('erro no servidor da IA: ' + (e.message || String(e)));
  }
}
