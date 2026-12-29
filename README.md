# Radar PVSR

Qualquer lugar para ir — comer, motel, lazer, comprar, balada, bares, shows e turístico — pela localização da pessoa ou pelo que ela descrever, com roteiro automático com IA.

## IA (Gemini grátis)
A função `api/ia.js` chama a API do Google Gemini usando a variável de ambiente `GEMINI_API_KEY` da Vercel, com fallback opcional `GROQ_API_KEY`. A chave nunca fica no código nem no navegador. Sem chave cadastrada, a busca de lugares funciona normalmente e a IA avisa que falta cadastrar a chave.

Lugares reais via OpenStreetMap (Overpass/Nominatim). Preço, nota e horário só quando divulgados — nunca inventados.

PVSR HOLDING TECH · créditos: Pedro Reis
