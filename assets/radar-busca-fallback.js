// Radar PVSR - fallback de busca: se o Overpass falhar ou voltar quase vazio,
// busca lugares reais no Nominatim (OpenStreetMap) e devolve no formato Overpass.
(function () {
  if (window.__radarBuscaFallback) return;
  window.__radarBuscaFallback = true;
  var fetchOriginal = window.fetch.bind(window);
  var REGRAS = [
    [/motel|love_hotel/, 'motel', { tourism: 'motel', amenity: 'love_hotel' }],
    [/restaurant|fast_food|cafe/, 'restaurante', { amenity: 'restaurant' }],
    [/guest_house|hostel|chalet|apartment/, 'pousada', { tourism: 'guest_house' }],
    [/hotel/, 'hotel', { tourism: 'hotel' }],
    [/nightclub/, 'balada', { amenity: 'nightclub' }],
    [/theatre|cinema|arts_centre/, 'teatro', { amenity: 'theatre' }],
    [/bar|pub|biergarten/, 'bar', { amenity: 'bar' }],
    [/attraction|museum|viewpoint|zoo|theme_park/, 'ponto turistico', { tourism: 'attraction' }],
    [/park|garden|playground|pitch/, 'parque', { leisure: 'park' }],
    [/shop|mall|supermarket/, 'loja', { shop: 'yes' }]
  ];
  function regraDe(consulta) {
    for (var i = 0; i < REGRAS.length; i++) if (REGRAS[i][0].test(consulta)) return REGRAS[i];
    return null;
  }
  async function viaNominatim(consulta) {
    var m = consulta.match(/around:(\d+),(-?[\d.]+),(-?[\d.]+)/);
    var regra = regraDe(consulta);
    if (!m || !regra) return null;
    var raio = Math.max(2000, Math.min(30000, +m[1]));
    var lat = +m[2], lon = +m[3];
    var dLat = raio / 111000, dLon = raio / (111000 * Math.max(0.2, Math.cos(lat * Math.PI / 180)));
    var viewbox = [lon - dLon, lat + dLat, lon + dLon, lat - dLat].join(',');
    var url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=40&addressdetails=1&extratags=1&bounded=1&viewbox=' + viewbox + '&q=' + encodeURIComponent(regra[1]);
    var ctl = new AbortController();
    var timer = setTimeout(function () { ctl.abort(); }, 12000);
    try {
      var r = await fetchOriginal(url, { headers: { Accept: 'application/json' }, signal: ctl.signal });
      if (!r.ok) return null;
      var lista = await r.json();
      if (!Array.isArray(lista) || !lista.length) return null;
      var elements = lista.filter(function (p) { return p && p.lat && p.lon && (p.name || (p.address && (p.address.amenity || p.address.tourism || p.address.shop))); }).map(function (p) {
        var a = p.address || {};
        var tags = Object.assign({}, regra[2], {
          name: p.name || a.amenity || a.tourism || a.shop || regra[1],
          'addr:street': a.road || '',
          'addr:housenumber': a.house_number || '',
          'addr:suburb': a.suburb || a.neighbourhood || '',
          'addr:city': a.city || a.town || a.village || a.municipality || '',
          'addr:postcode': a.postcode || ''
        });
        if (p.extratags) {
          if (p.extratags.phone) tags.phone = p.extratags.phone;
          if (p.extratags.website) tags.website = p.extratags.website;
          if (p.extratags.opening_hours) tags.opening_hours = p.extratags.opening_hours;
        }
        return { type: 'node', id: p.osm_id || p.place_id, lat: +p.lat, lon: +p.lon, tags: tags };
      });
      if (!elements.length) return null;
      return new Response(JSON.stringify({ elements: elements }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    } catch (e) { return null; } finally { clearTimeout(timer); }
  }
  window.fetch = async function (entrada, opcoes) {
    var url = typeof entrada === 'string' ? entrada : (entrada && entrada.url) || '';
    var corpo = (opcoes && typeof opcoes.body === 'string') ? opcoes.body : '';
    if (!/overpass/.test(url) || !corpo) return fetchOriginal(entrada, opcoes);
    var consulta = '';
    try { consulta = new URLSearchParams(corpo).get('data') || ''; } catch (e) { consulta = decodeURIComponent(corpo.replace(/^data=/, '')); }
    try {
      var resp = await fetchOriginal(entrada, opcoes);
      if (!resp.ok) throw new Error('overpass ' + resp.status);
      var copia = resp.clone();
      var dados = await copia.json().catch(function () { return null; });
      var qtd = dados && Array.isArray(dados.elements) ? dados.elements.length : 0;
      if (qtd >= 3) return resp;
      var alt = await viaNominatim(consulta);
      return alt || resp;
    } catch (e) {
      var alt2 = await viaNominatim(consulta);
      if (alt2) return alt2;
      throw e;
    }
  };
})();
