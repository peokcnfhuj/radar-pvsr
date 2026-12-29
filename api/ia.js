// Radar PVSR — função servidor: chama Gemini (GEMINI_API_KEY) com fallback Groq (GROQ_API_KEY).
// A chave fica só na variável de ambiente da Vercel, nunca no navegador nem no código.

const TERMOS = ['hidro', 'hidromassagem', 'jacuzzi', 'piscina', 'churrasqueira', 'churrasco',
  'sauna', 'banheira', 'café da manhã', 'cafe da manha', 'estacionamento', 'ar-condicionado',
  'ar condicionado', 'teto solar', 'música ao vivo', 'musica ao vivo', 'wi-fi', 'wifi',
  'avalia', 'nota', 'estrela', 'r$', 'preço', 'preco', 'diária', 'diaria', 'pernoite', 'promoção', 'promocao'];

function limparHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ').trim();
}

// Busca trechos do site oficial que mencionam comodidades/preço/avaliação. Nunca inventa:
// só devolve texto que realmente estava na página.
async function trechosDoSite(site) {
  if (!site) return '';
  const url = site.startsWith('http') ? site : 'https://' + site;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4500);
    const r = await fetch(url, {
      signal: ctrl.signal, redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; RadarPVSR/1.0)' }
    });
    clearTimeout(timer);
    if (!r.ok) return '';
    const texto = limparHtml(await r.text()).slice(0, 60000);
    const frases = texto.split(/(?<=[.!?•|])\s+/);
    const uteis = [];
    for (const f of frases) {
      const baixa = f.toLowerCase();
      if (f.length >= 12 && f.length <= 320 && TERMOS.some(t => baixa.includes(t))) uteis.push(f.trim());
      if (uteis.length >= 6) break;
    }
    return uteis.join(' | ').slice(0, 1200);
  } catch (e) { return ''; }
}


async function fichaComEvidencia(l, i) {
  const trechos = await trechosDoSite(l.site);
  return `${i + 1}. ${l.nome} | ${l.categoria || ''} | ${l.endereco || 'endereço não informado'} | ` +
    `${l.distanciaKm != null ? l.distanciaKm.toFixed(1) + ' km' : 'distância não informada'} | horário: ${l.horario || 'não informado'} | ` +
    `telefone: ${l.telefone || 'não informado'} | confirmado no mapa (OpenStreetMap): ${l.comodidades && l.comodidades.length ? l.comodidades.join(', ') : 'nenhuma comodidade registrada'} | ` +
    `site oficial: ${l.site || 'não informado'}${trechos ? ` | trechos do site oficial: "${trechos}"` : ' | sem trechos do site oficial'}`;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ erro: 'Use POST' });
  const { tarefa, destino, clima, companhia, lugares, pedido, interpretado, lugar } = req.body || {};
  const listaBase = (lugares || []).slice(0, 30);

  let prompt;
  if (tarefa === 'ideias' && lugar) {
    const ficha = await fichaComEvidencia(lugar, 0);
    prompt = `Você é a IA do Radar PVSR. A pessoa perguntou: "${pedido || 'o que posso fazer de diferente aqui?'}"
Companhia: ${companhia || 'não dita'}. Lugar (real, achado no OpenStreetMap):
${ficha}

Responda em pt-BR, direto e premium, em duas partes claras:
1) "O que o lugar confirma oferecer:" — só comodidades/serviços que estejam no mapa ou nos trechos do site oficial acima, citando a fonte. Se nada foi confirmado, diga isso claramente.
2) "Ideias pra fazer diferente:" — 4 a 6 ideias criativas e respeitosas para aproveitar o lugar (com a parceira/companhia citada), cada uma marcada como ideia. Ideia que dependa de comodidade NÃO confirmada deve dizer "se tiver X (não confirmado)".
REGRAS DURAS: nunca invente comodidade, preço, nota ou horário do lugar. Não prometa que o lugar oferece algo que não foi confirmado.`;
  } else if (tarefa === 'comparar' && listaBase.length >= 2) {
    const fichas = await Promise.all(listaBase.slice(0, 2).map((l, i) => fichaComEvidencia(l, i)));
    prompt = `Você é a IA do Radar PVSR. Compare estes dois lugares reais lado a lado, em pt-BR direto e premium. Companhia: ${companhia || 'não dita'}.
${fichas.join('\n')}

Monte a comparação item a item: distância, comodidades confirmadas (citando fonte: mapa ou site oficial), preço, nota/avaliação, horário, telefone/site — e para quem cada um serve melhor. Feche com um veredito curto de qual escolher conforme o que a pessoa procura.
REGRAS DURAS: preço, nota e horário só se estiverem nas fichas/trechos acima; senão escreva "não divulgado" para aquele lugar. Nunca invente comodidade nem avaliação. Se um item não foi divulgado em nenhum dos dois, diga que não dá para comparar nesse item.`;
  } else if (tarefa === 'livre') {
    // Cruza com o site oficial dos primeiros lugares (em paralelo, com teto de tempo).
    const candidatos = listaBase.slice(0, 14);
    const trechos = await Promise.all(candidatos.map(l => trechosDoSite(l.site)));
    const lista = candidatos.map((l, i) =>
      `${i + 1}. ${l.nome} | ${l.categoria || ''} | ${l.endereco || 'endereço não informado'} | ` +
      `${l.distanciaKm != null ? l.distanciaKm.toFixed(1) + ' km' : 'distância não informada'} | horário: ${l.horario || 'não informado'} | ` +
      `confirmado no mapa (OpenStreetMap): ${l.comodidades && l.comodidades.length ? l.comodidades.join(', ') : 'nenhuma comodidade registrada'} | ` +
      `site oficial: ${l.site || 'não informado'}${trechos[i] ? ` | trechos do site oficial: "${trechos[i]}"` : ' | sem trechos do site oficial'}`
    ).join('\n');
    const ent = interpretado || {};
    prompt = `Você é a IA do Radar PVSR. A pessoa pesquisou livre: "${pedido}".
Entendido do pedido: categoria ${ent.categoria || 'não definida'}; comodidades pedidas: ${ent.comodidades && ent.comodidades.length ? ent.comodidades.join(', ') : 'nenhuma específica'}; preço máximo: ${ent.precoMax ? 'R$ ' + ent.precoMax : 'não dito'}; companhia: ${companhia || 'não dita'}; quer avaliações boas: ${ent.qualidade ? 'sim' : 'não dito'}. Região da busca: ${destino || 'localização da pessoa'}.
Lugares reais achados (OpenStreetMap), com o que foi confirmado no mapa e trechos do site oficial de cada um:
${lista}

Recomende até 5 lugares, do que melhor atende ao pedido para o que menos atende, em pt-BR direto e premium. Para CADA um, diga:
- Confirmado: só comodidade/preço/nota/horário que esteja no mapa ou nos trechos do site oficial acima, citando a fonte (mapa ou site oficial).
- Não divulgado: o que a pessoa pediu e NÃO apareceu em nenhuma fonte (ex.: "piscina: não divulgado").
REGRAS DURAS: nunca invente comodidade, nota, avaliação, preço ou horário. Avaliação só vale se um trecho trouxer nota/avaliação explícita; senão escreva "avaliação: não divulgada". Se NENHUM lugar tiver confirmação das comodidades pedidas, diga isso claramente logo na primeira frase e apresente os mais próximos do pedido, deixando claro o que falta confirmar e sugerindo ligar/olhar o site antes de ir. Termine com uma dica prática curta.`;
  } else {
    const lista = listaBase.map((l, i) =>
      `${i + 1}. ${l.nome} | ${l.categoria || ''} | ${l.endereco || 'endereço não informado'} | ${l.distanciaKm != null ? l.distanciaKm.toFixed(1) + ' km' : 'distância não informada'} | horário: ${l.horario || 'não informado'}`
    ).join('\n');
    prompt = tarefa === 'trocar'
      ? `Você é a IA do Radar PVSR. A pessoa quer trocar uma parada do roteiro. Pedido dela: "${pedido}". Destino: ${destino}. Companhia: ${companhia}. Lugares reais disponíveis:\n${lista}\nResponda em pt-BR, curto: sugira 1 lugar da lista que atende o pedido, com o motivo. Nunca invente preço, nota ou horário; se não estiver na lista, diga "não divulgado".`
      : `Você é a IA do Radar PVSR. Monte um roteiro automático em ${destino}, clima/estilo: ${clima}, companhia: ${companhia}. Use SOMENTE lugares reais desta lista:\n${lista}\nMonte 3 a 5 paradas na ordem do passeio, com horário sugerido, distância e motivo de cada uma, em pt-BR, direto e premium. Nunca invente preço, nota ou horário de funcionamento; quando não souber, escreva "não divulgado". Termine com uma dica prática curta.`;
  }

  const geminiKey = process.env.GEMINI_API_KEY;
  const groqKey = process.env.GROQ_API_KEY;
  if (!geminiKey && !groqKey) {
    return res.status(200).json({ semChave: true, texto: 'A IA ainda não foi ligada neste site: falta cadastrar a chave gratuita do Gemini (GEMINI_API_KEY) nas variáveis de ambiente da Vercel. A busca de lugares continua funcionando normalmente.' });
  }
  if (geminiKey) {
    for (const modelo of ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.1-flash-lite']) {
      try {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
        });
        const j = await r.json();
        const texto = j?.candidates?.[0]?.content?.parts?.map(p => p.text).join('') || '';
        if (r.ok && texto) return res.status(200).json({ fonte: 'Gemini', texto });
      } catch (e) { /* tenta o próximo modelo */ }
    }
  }
  if (groqKey) {
    try {
      const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${groqKey}` },
        body: JSON.stringify({ model: 'openai/gpt-oss-120b', messages: [{ role: 'user', content: prompt }] })
      });
      const j = await r.json();
      const texto = j?.choices?.[0]?.message?.content || '';
      if (r.ok && texto) return res.status(200).json({ fonte: 'Groq (reserva)', texto });
    } catch (e) { /* sem IA agora */ }
  }
  return res.status(200).json({ semChave: false, texto: 'A IA não respondeu agora (cota do dia ou rede). A busca de lugares continua funcionando; tente de novo em alguns minutos.' });
}
