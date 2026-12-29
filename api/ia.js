// Radar PVSR — função servidor: chama Gemini (GEMINI_API_KEY) com fallback Groq (GROQ_API_KEY).
// A chave fica só na variável de ambiente da Vercel, nunca no navegador nem no código.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ erro: 'Use POST' });
  const { tarefa, destino, clima, companhia, lugares, pedido } = req.body || {};
  const lista = (lugares || []).slice(0, 30).map((l, i) =>
    `${i + 1}. ${l.nome} | ${l.categoria || ''} | ${l.endereco || 'endereço não informado'} | ${l.distanciaKm != null ? l.distanciaKm.toFixed(1) + ' km' : 'distância não informada'} | horário: ${l.horario || 'não informado'}`
  ).join('\n');
  const prompt = tarefa === 'trocar'
    ? `Você é a IA do Radar PVSR. A pessoa quer trocar uma parada do roteiro. Pedido dela: "${pedido}". Destino: ${destino}. Companhia: ${companhia}. Lugares reais disponíveis:\n${lista}\nResponda em pt-BR, curto: sugira 1 lugar da lista que atende o pedido, com o motivo. Nunca invente preço, nota ou horário; se não estiver na lista, diga "não divulgado".`
    : `Você é a IA do Radar PVSR. Monte um roteiro automático em ${destino}, clima/estilo: ${clima}, companhia: ${companhia}. Use SOMENTE lugares reais desta lista:\n${lista}\nMonte 3 a 5 paradas na ordem do passeio, com horário sugerido, distância e motivo de cada uma, em pt-BR, direto e premium. Nunca invente preço, nota ou horário de funcionamento; quando não souber, escreva "não divulgado". Termine com uma dica prática curta.`;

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
  return res.status(200).json({ semChave: false, texto: 'A IA não respondeu agora (cota do dia ou rede). A busca de lugares continua funcionando; tente o roteiro de novo em alguns minutos.' });
}
