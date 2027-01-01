// Radar PVSR — Pacotes 1, 2 e 5 + Evidências da Busca Livre
// Modular, sem dependências externas, persistência 100% local no aparelho (localStorage, sem login).
// NÃO toca em RadarGPS / RadarGPSCore (mapa GPS 3D permanece intacto).
(function () {
  const CHAVE_FAV = 'radar-favoritos-v1';
  const CHAVE_HIST = 'radar-historico-v1';
  const CHAVE_MEM = 'radar-memoria-v1';
  const CHAVE_PRECOS = 'radar-alertas-preco-v1';

  const Core = window.RadarCore;
  let ctx = null; // injetado via init(bridge)
  let abaAtiva = 'concierge';
  let pertoSoAbertos = false;
  let pertoCache = [];
  let chatHistorico = [];
  let paradasConcierge = [];
  let ultimoTextoRoteiro = { titulo: '', texto: '', lugares: [] };
  let lerVozAtivo = false;
  let reconhecimentoAtivo = null;
  let ultimoResultadoCasal = null;

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function urlSegura(u) {
    const s = String(u || '').trim();
    if (!s) return '';
    const full = /^https?:\/\//i.test(s) ? s : 'https://' + s;
    return /^https?:\/\/[^\s"'<>]+$/i.test(full) ? full : '';
  }

  function lerJSON(chave, padrao) {
    try {
      const bruto = localStorage.getItem(chave);
      if (!bruto) return padrao;
      const v = JSON.parse(bruto);
      return v != null ? v : padrao;
    } catch (e) {
      return padrao;
    }
  }

  function gravarJSON(chave, valor) {
    try {
      localStorage.setItem(chave, JSON.stringify(valor));
      return true;
    } catch (e) {
      return false;
    }
  }

  function chaveLugar(l) {
    if (!l || !l.nome) return '';
    return Core.normalizarTexto(l.nome) + '|' +
      (l.lat != null ? Number(l.lat).toFixed(4) : '') + '|' +
      (l.lon != null ? Number(l.lon).toFixed(4) : '');
  }

  /* ===== PACOTE 1: FAVORITOS (sem login, localStorage) ===== */
  function listarFavoritos() {
    const lista = lerJSON(CHAVE_FAV, []);
    return Array.isArray(lista) ? lista : [];
  }

  function ehFavorito(lugar) {
    const k = chaveLugar(lugar);
    if (!k) return false;
    return listarFavoritos().some(f => chaveLugar(f) === k);
  }

  function alternarFavorito(lugar) {
    if (!lugar || !lugar.nome) return false;
    const k = chaveLugar(lugar);
    const atuais = listarFavoritos();
    const existe = atuais.some(f => chaveLugar(f) === k);
    let novos;
    if (existe) {
      novos = atuais.filter(f => chaveLugar(f) !== k);
    } else {
      const limpo = {
        nome: lugar.nome,
        categoria: lugar.categoria || '',
        categoriaId: lugar.categoriaId || '',
        tipoReal: lugar.tipoReal || '',
        lat: lugar.lat,
        lon: lugar.lon,
        endereco: lugar.endereco || 'não divulgado',
        horario: lugar.horario || 'não divulgado',
        telefone: lugar.telefone || '',
        site: lugar.site || '',
        comodidades: Array.isArray(lugar.comodidades) ? lugar.comodidades.slice(0, 10) : [],
        distanciaKm: lugar.distanciaKm ?? null,
        salvoEm: Date.now()
      };
      novos = [limpo, ...atuais].slice(0, 50);
      aprenderDaInteracao({ categoria: limpo.categoria, atributos: limpo.comodidades, lugarFavorito: limpo.nome });
    }
    gravarJSON(CHAVE_FAV, novos);
    atualizarContadoresAbas();
    renderFavoritos();
    if (ctx && ctx.reRenderLugares) ctx.reRenderLugares();
    return !existe;
  }

  /* ===== PACOTE 1: HISTÓRICO (sem login, localStorage) ===== */
  function listarHistorico() {
    const lista = lerJSON(CHAVE_HIST, []);
    return Array.isArray(lista) ? lista : [];
  }

  function registrarHistorico(item) {
    if (!item || !item.texto) return;
    const atuais = listarHistorico();
    const novo = {
      tipo: item.tipo || 'busca', // 'busca' | 'lugar'
      texto: String(item.texto).trim(),
      detalhe: String(item.detalhe || '').trim(),
      cidade: String(item.cidade || '').trim(),
      lugar: item.lugar || null,
      em: Date.now()
    };
    const filtrados = atuais.filter(x => !(x.tipo === novo.tipo && Core.normalizarTexto(x.texto) === Core.normalizarTexto(novo.texto)));
    gravarJSON(CHAVE_HIST, [novo, ...filtrados].slice(0, 30));
    atualizarContadoresAbas();
    renderHistorico();
  }

  function limparHistorico() {
    try { localStorage.removeItem(CHAVE_HIST); } catch (e) {}
    atualizarContadoresAbas();
    renderHistorico();
  }

  /* ===== PACOTE 5: MEMÓRIA LOCAL DE GOSTOS ===== */
  function lerMemoria() {
    const m = lerJSON(CHAVE_MEM, null);
    if (!m || typeof m !== 'object') {
      return { atributos: [], categorias: [], orcamento: '', estilo: '', favoritosRecentes: [], atualizadoEm: null };
    }
    return {
      atributos: Array.isArray(m.atributos) ? m.atributos : [],
      categorias: Array.isArray(m.categorias) ? m.categorias : [],
      orcamento: m.orcamento || '',
      estilo: m.estilo || '',
      favoritosRecentes: Array.isArray(m.favoritosRecentes) ? m.favoritosRecentes : [],
      atualizadoEm: m.atualizadoEm || null
    };
  }

  function salvarMemoria(m) {
    const limpo = {
      atributos: [...new Set((m.atributos || []).map(s => String(s).trim()).filter(Boolean))].slice(0, 12),
      categorias: [...new Set((m.categorias || []).map(s => String(s).trim()).filter(Boolean))].slice(0, 8),
      orcamento: m.orcamento ? String(m.orcamento).replace(/[^\d]/g, '').slice(0, 5) : '',
      estilo: String(m.estilo || '').trim().slice(0, 50),
      favoritosRecentes: [...new Set((m.favoritosRecentes || []).map(s => String(s).trim()).filter(Boolean))].slice(0, 6),
      atualizadoEm: Date.now()
    };
    gravarJSON(CHAVE_MEM, limpo);
    renderMemoriaBox();
    return limpo;
  }

  function aprenderDaInteracao(dados) {
    if (!dados) return;
    const m = lerMemoria();
    if (Array.isArray(dados.atributos) && dados.atributos.length) {
      m.atributos = [...new Set([...dados.atributos, ...m.atributos])].slice(0, 10);
    }
    if (dados.categoria) {
      m.categorias = [...new Set([dados.categoria, ...m.categorias])].slice(0, 6);
    }
    if (dados.orcamento && Number(dados.orcamento) >= 30) {
      m.orcamento = String(Math.round(Number(dados.orcamento)));
    }
    if (dados.estilo) {
      m.estilo = dados.estilo;
    }
    if (dados.lugarFavorito) {
      m.favoritosRecentes = [...new Set([dados.lugarFavorito, ...m.favoritosRecentes])].slice(0, 6);
    }
    salvarMemoria(m);
  }

  function apagarMemoria() {
    try { localStorage.removeItem(CHAVE_MEM); } catch (e) {}
    renderMemoriaBox();
    const aviso = document.getElementById('conciergeAvisoVoz');
    if (aviso) aviso.textContent = 'Memória de gostos apagada deste aparelho.';
  }

  /* ===== HELPER WHATSAPP + COPIAR TEXTO ===== */
  function copiarTextoBotao(texto, btn) {
    const original = btn.textContent;
    const ok = () => {
      btn.textContent = '✓ Copiado';
      setTimeout(() => { btn.textContent = original; }, 1800);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(texto).then(ok).catch(() => {
        try {
          const ta = document.createElement('textarea');
          ta.value = texto;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
          ok();
        } catch (e) {}
      });
    }
  }

  function urlAppAtual() {
    try { return window.location.origin + window.location.pathname; } catch (e) { return ''; }
  }

  function linkWhatsAppLugar(lugar) {
    return Core.montarLinkWhatsApp(Core.montarTextoWhatsAppLugar(lugar, urlAppAtual()));
  }

  function linkWhatsAppRoteiro(titulo, texto, lugaresLista) {
    return Core.montarLinkWhatsApp(Core.montarTextoWhatsAppRoteiro(titulo, texto, lugaresLista, urlAppAtual()));
  }

  /* ===== HELPERS DE STATUS DE HORÁRIO (NUNCA INVENTA) ===== */
  function htmlStatusHorario(horarioStr) {
    const st = Core.avaliarHorarioOSM(horarioStr);
    if (st.status === 'aberto') {
      return `<span class="recStatus aberto">● ${esc(st.rotulo)}</span>`;
    }
    if (st.status === 'fechado') {
      return `<span class="recStatus fechado">● ${esc(st.rotulo)}</span>`;
    }
    return `<span class="recStatus indef">○ Horário não divulgado</span>`;
  }

  /* ===== RENDERIZAÇÃO DE EVIDÊNCIAS VERIFICADAS NA BUSCA LIVRE ===== */
  function criarBlocoEvidenciasBusca(evidencias, fontesWeb, opcoes) {
    const opts = opcoes || {};
    const wrap = document.createElement('div');
    wrap.className = 'recEvWrap';

    // Se houve limite de km e nenhum lugar confirmou os atributos pedidos, exibe aviso honesto + botão Ampliar raio
    if (opts.limiteKm && opts.atributosPedidos && opts.atributosPedidos.length) {
      const temConf = (evidencias || []).some(e => e.confirmado && e.confirmado.length > 0);
      if (!temConf) {
        const alerta = document.createElement('div');
        alerta.className = 'recAlertaRaio';
        alerta.innerHTML = `
          <div class="recAlertaRaioTxt">
            <strong>Nenhum lugar dentro de até ${esc(Core.formatarKm(opts.limiteKm))} confirmou "${esc(opts.atributosPedidos.join(', '))}" nas fontes consultadas.</strong>
            <span>Respeitamos o seu limite de distância. Quer ampliar o raio para procurar além de ${esc(Core.formatarKm(opts.limiteKm))}?</span>
          </div>
          <button type="button" class="ouro recBtnAmpliar" id="btnAmpliarRaio">🔎 Ampliar raio e buscar mais longe</button>
        `;
        wrap.appendChild(alerta);
        const btnAmp = alerta.querySelector('#btnAmpliarRaio');
        if (btnAmp && typeof opts.aoAmpliarRaio === 'function') {
          btnAmp.onclick = () => opts.aoAmpliarRaio();
        }
      }
    }

    const lista = Array.isArray(evidencias) ? evidencias : [];
    if (lista.length) {
      const tit = document.createElement('div');
      tit.className = 'recSecTit';
      tit.textContent = '🔎 Fontes conferidas (site oficial, páginas internas, avaliações e mapa)';
      wrap.appendChild(tit);

      const grid = document.createElement('div');
      grid.className = 'recEvGrid';
      lista.slice(0, 6).forEach(ev => {
        const card = document.createElement('div');
        card.className = 'recEvCard';
        const linhas = [];
        if (ev.confirmado && ev.confirmado.length) {
          linhas.push(`<div class="recEvLinha ok"><strong>Confirmado:</strong> ${ev.confirmado.map(c => {
            const href = urlSegura(c.url);
            return `${esc(c.atributo)} <em>(${esc(c.fonte)}${href ? ` — <a target="_blank" rel="noopener" href="${esc(href)}">abrir fonte</a>` : ''})</em>`;
          }).join(' · ')}</div>`);
        }
        if (ev.negado && ev.negado.length) {
          linhas.push(`<div class="recEvLinha neg"><strong>Não possui:</strong> ${ev.negado.map(n => {
            const href = urlSegura(n.url);
            return `${esc(n.atributo)} <em>(${esc(n.fonte)}${href ? ` — <a target="_blank" rel="noopener" href="${esc(href)}">abrir fonte</a>` : ''})</em>`;
          }).join(' · ')}</div>`);
        }
        if (ev.naoDivulgado && ev.naoDivulgado.length) {
          linhas.push(`<div class="recEvLinha nd"><strong>Não divulgado:</strong> ${esc(ev.naoDivulgado.join(', '))}</div>`);
        }
        const metaExtra = [];
        metaExtra.push('Preço: ' + (ev.preco ? `${esc(ev.preco.texto)} (${esc(ev.preco.fonte)})` : 'não divulgado'));
        metaExtra.push('Nota: ' + (ev.nota ? `${esc(ev.nota.texto)} (${esc(ev.nota.fonte)})` : 'não divulgado'));
        if (ev.promo) metaExtra.push('Promoção: ' + esc(ev.promo.texto));

        card.innerHTML = `
          <div class="recEvCab">
            <strong>${esc(ev.nome)}</strong>
            <span>${esc(Core.formatarKm(ev.distanciaKm))} · ${htmlStatusHorario(ev.horario)}</span>
          </div>
          ${linhas.join('')}
          <div class="recEvMeta">${metaExtra.join(' · ')}</div>
          <div class="recCardAcoes">
            <button type="button" class="btnIdeiasCard" data-ev-ideias="1">💡 Ideias aqui</button>
          </div>
        `;
        const btnEvIdeias = card.querySelector('[data-ev-ideias]');
        if (btnEvIdeias) {
          btnEvIdeias.onclick = () => {
            if (!ctx || !ctx.pedirIdeiasLugar) return;
            const listaRef = Array.isArray(opts.lugaresBase) ? opts.lugaresBase : [];
            const encontrado = listaRef.find(x => x && Core.normalizarTexto(x.nome) === Core.normalizarTexto(ev.nome));
            const alvo = encontrado || {
              nome: ev.nome,
              categoria: ev.categoria || 'Lugar',
              distanciaKm: ev.distanciaKm,
              endereco: ev.endereco || 'não divulgado',
              horario: ev.horario || 'não divulgado',
              telefone: ev.telefone || 'não divulgado',
              site: ev.site || 'não divulgado',
              comodidades: (ev.confirmado || []).map(c => c.atributo)
            };
            ctx.pedirIdeiasLugar(alvo);
          };
        }
        grid.appendChild(card);
      });
      wrap.appendChild(grid);
    }

    const webs = Array.isArray(fontesWeb) ? fontesWeb.filter(w => w && urlSegura(w.link)) : [];
    if (webs.length) {
      const boxWeb = document.createElement('div');
      boxWeb.className = 'recWebFontes';
      boxWeb.innerHTML = `<div class="recSecTit">🌐 Páginas públicas e avaliações consultadas</div>` +
        webs.slice(0, 5).map(w => {
          const href = urlSegura(w.link);
          const conf = w.evidencia && w.evidencia.confirmado && w.evidencia.confirmado.length
            ? ` · cita: ${esc(w.evidencia.confirmado.map(c => c.atributo).join(', '))}`
            : '';
          return `<div class="recWebItem"><a target="_blank" rel="noopener" href="${esc(href)}">${esc(w.titulo || w.dominio)}</a> <span>(${esc(w.dominio || '')}${conf})</span></div>`;
        }).join('');
      wrap.appendChild(boxWeb);
    }

    return wrap.childNodes.length ? wrap : null;
  }

  /* ===== BARRA DE COMPARTILHAMENTO WHATSAPP PARA ROTEIROS ===== */
  function criarBarraRoteiroExtras(titulo, texto, lugaresLista, opcoes) {
    ultimoTextoRoteiro = { titulo, texto, lugares: lugaresLista || [] };
    const barra = document.createElement('div');
    barra.className = 'recBarraExtras';

    const aWa = document.createElement('a');
    aWa.className = 'recBtnWa';
    aWa.target = '_blank';
    aWa.rel = 'noopener';
    aWa.href = linkWhatsAppRoteiro(titulo, texto, lugaresLista);
    aWa.textContent = '💬 Compartilhar roteiro no WhatsApp';
    barra.appendChild(aWa);

    const btnCop = document.createElement('button');
    btnCop.type = 'button';
    btnCop.className = 'recBtnSec';
    btnCop.textContent = '📋 Copiar roteiro';
    btnCop.onclick = () => copiarTextoBotao(Core.montarTextoWhatsAppRoteiro(titulo, texto, lugaresLista, urlAppAtual()), btnCop);
    barra.appendChild(btnCop);

    if (opcoes && typeof opcoes.aoTrocarFechado === 'function') {
      const btnTrocar = document.createElement('button');
      btnTrocar.type = 'button';
      btnTrocar.className = 'recBtnSec';
      btnTrocar.textContent = '🔄 Algum lugar fechou/lotou? Ajustar';
      btnTrocar.onclick = () => opcoes.aoTrocarFechado();
      barra.appendChild(btnTrocar);
    }

    return barra;
  }

  /* ===== RENDERIZAÇÃO DAS ABAS DO HUB (PACOTES 1, 2, 5) ===== */
  function atualizarContadoresAbas() {
    const nFav = listarFavoritos().length;
    const nHist = listarHistorico().length;
    const nComp = ctx ? ctx.getCompararSel().length : 0;
    const elFav = document.getElementById('cntFav');
    const elHist = document.getElementById('cntHist');
    const elComp = document.getElementById('cntComp');
    if (elFav) elFav.textContent = nFav ? ` (${nFav})` : '';
    if (elHist) elHist.textContent = nHist ? ` (${nHist})` : '';
    if (elComp) elComp.textContent = nComp ? ` (${nComp}/3)` : ' (2–3)';
  }

  function abrirAba(id) {
    abaAtiva = id;
    document.querySelectorAll('.hubTab').forEach(b => {
      const ativo = b.dataset.aba === id;
      b.classList.toggle('ativa', ativo);
      b.setAttribute('aria-selected', ativo ? 'true' : 'false');
    });
    document.querySelectorAll('.hubPainel').forEach(p => {
      p.hidden = p.dataset.painel !== id;
    });
    if (id === 'favoritos') renderFavoritos();
    else if (id === 'historico') renderHistorico();
    else if (id === 'perto') renderPerto();
    else if (id === 'comparar') renderCompararPainel();
    else if (id === 'casal') preencherSeletoresCasal();
    else if (id === 'concierge') renderMemoriaBox();
  }

  /* ----- Aba Favoritos + Alerta de Preço/Promoção Real (Pacote 1 + Pacote 2) ----- */
  function renderFavoritos() {
    const box = document.getElementById('listaFavoritos');
    if (!box) return;
    const favs = listarFavoritos();
    const precosSalvos = lerJSON(CHAVE_PRECOS, {});
    if (!favs.length) {
      box.innerHTML = '<p class="recVazio">Nenhum lugar salvo ainda. Toque em <b>☆ Favoritar</b> em qualquer lugar encontrado — fica salvo só neste aparelho, sem login.</p>';
      return;
    }
    box.innerHTML = favs.map((l, idx) => {
      const k = chaveLugar(l);
      const registro = precosSalvos[k];
      let alertaHtml = '';
      if (registro && (registro.preco || registro.promo)) {
        const drop = registro.baixou ? ' <strong>(↓ BAIXOU!)</strong>' : '';
        const hrefP = urlSegura(registro.preco ? registro.preco.url : (registro.promo ? registro.promo.url : ''));
        alertaHtml = `<div class="recAlertaPreco">🔔 <b>Divulgado:</b> ${registro.preco ? esc(registro.preco.texto) + drop : ''}${registro.promo ? ' · ' + esc(registro.promo.texto) : ''} <em>(${esc((registro.preco && registro.preco.fonte) || (registro.promo && registro.promo.fonte) || 'fonte pública')}${hrefP ? ` — <a target="_blank" rel="noopener" href="${esc(hrefP)}">ver fonte</a>` : ''})</em></div>`;
      } else if (registro && registro.verificadoEm) {
        alertaHtml = '<div class="recSemPreco">Sem preço ou promoção divulgados nas fontes consultadas — nenhum alerta gerado.</div>';
      }
      return `<article class="recCard">
        <div class="recCardCab">
          <strong>${esc(l.nome)}</strong>
          <span>${esc(l.categoria || 'Lugar')} · ${esc(Core.formatarKm(l.distanciaKm))}</span>
        </div>
        <div class="recCardMeta">${htmlStatusHorario(l.horario)} · Endereço: ${esc(Core.campoOuNaoDivulgado(l.endereco))}</div>
        ${alertaHtml}
        <div class="recCardAcoes">
          <button type="button" class="gpsAcaoPrincipal" data-fav-gps="${idx}">🧭 Mapa GPS</button>
          <button type="button" class="btnIdeiasCard" data-fav-ideias="${idx}">💡 Ideias aqui</button>
          <a class="recBtnWa" target="_blank" rel="noopener" href="${esc(linkWhatsAppLugar(l))}">💬 WhatsApp</a>
          <button type="button" class="recBtnSec" data-fav-rem="${idx}">✕ Remover</button>
        </div>
      </article>`;
    }).join('');

    box.querySelectorAll('[data-fav-gps]').forEach(b => b.onclick = () => {
      const l = favs[+b.dataset.favGps];
      if (l && window.RadarGPS) {
        registrarHistorico({ tipo: 'lugar', texto: l.nome, detalhe: l.categoria || '', lugar: l });
        window.RadarGPS.abrir(l, ctx ? ctx.getOrigem() : null);
      }
    });
    box.querySelectorAll('[data-fav-ideias]').forEach(b => b.onclick = () => {
      const l = favs[+b.dataset.favIdeias];
      if (l && ctx && ctx.pedirIdeiasLugar) ctx.pedirIdeiasLugar(l);
    });
    box.querySelectorAll('[data-fav-rem]').forEach(b => b.onclick = () => {
      const l = favs[+b.dataset.favRem];
      if (l) alternarFavorito(l);
    });
  }

  async function verificarAlertasPrecoFavoritos() {
    const favs = listarFavoritos();
    const resEl = document.getElementById('alertaPrecoResultado');
    if (!favs.length) {
      if (resEl) resEl.textContent = 'Salve pelo menos 1 lugar nos Favoritos para conferir preços e promoções divulgados.';
      return;
    }
    const trabalho = ctx.iniciarTrabalhoIA({
      titulo: 'conferindo preços divulgados nos favoritos',
      etapas: ['Abrindo sites oficiais dos favoritos', 'Conferindo promoções públicas', 'Comparando com histórico salvo'],
      mapaFases: { site: 0, web: 1, conferindo: 1, montando: 2 },
      detalheInicial: `Conferindo ${Math.min(6, favs.length)} favorito(s) — só dispara alerta com fonte real…`
    });
    if (resEl) resEl.textContent = 'Conferindo sites oficiais e fontes públicas dos seus favoritos…';
    try {
      const origemAtual = ctx.getOrigem();
      const resp = await ctx.chamarIA(
        {
          tarefa: 'verificar_preco',
          destino: origemAtual ? origemAtual.nome : (document.getElementById('cidade').value.trim() || ''),
          lugares: favs.slice(0, 6)
        },
        trabalho,
        null,
        () => 'Não foi possível consultar as fontes agora — nenhum alerta inventado.'
      );
      if (trabalho.cancelado) return;
      const verifs = Array.isArray(resp.verificacoes) ? resp.verificacoes : [];
      const salvos = lerJSON(CHAVE_PRECOS, {});
      let alertasNovos = 0;
      verifs.forEach(v => {
        const alvo = favs.find(f => Core.normalizarTexto(f.nome) === Core.normalizarTexto(v.nome));
        if (!alvo) return;
        const k = chaveLugar(alvo);
        const anterior = salvos[k];
        const baixou = Boolean(anterior && anterior.preco && v.preco && v.preco.valor < anterior.preco.valor);
        if (v.preco || v.promo) alertasNovos++;
        salvos[k] = {
          preco: v.preco || null,
          promo: v.promo || null,
          nota: v.nota || null,
          baixou,
          verificadoEm: Date.now()
        };
      });
      gravarJSON(CHAVE_PRECOS, salvos);
      renderFavoritos();
      if (resEl) {
        resEl.textContent = alertasNovos
          ? `🔔 ${alertasNovos} favorito(s) com preço ou promoção divulgados em fonte oficial/pública (destacados abaixo).`
          : 'Nenhum preço ou promoção foi divulgado nas fontes oficiais consultadas agora — zero alerta inventado.';
      }
      trabalho.concluir(alertasNovos ? `${alertasNovos} alerta(s) real(is) encontrado(s).` : 'Conferência concluída sem preços divulgados.');
    } catch (e) {
      if (resEl) resEl.textContent = 'Não foi possível consultar os sites agora — nenhum alerta gerado.';
      trabalho.falhar(e);
    }
  }

  /* ----- Aba Histórico (Pacote 1) ----- */
  function renderHistorico() {
    const box = document.getElementById('listaHistorico');
    if (!box) return;
    const hist = listarHistorico();
    if (!hist.length) {
      box.innerHTML = '<p class="recVazio">Seu histórico de buscas e lugares visitados neste aparelho aparecerá aqui (sem login).</p>';
      return;
    }
    box.innerHTML = hist.map((h, idx) => {
      const dataStr = new Date(h.em).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
      return `<div class="recHistItem">
        <div class="recHistTexto">
          <strong>${h.tipo === 'lugar' ? '🧭 ' : '🔎 '}${esc(h.texto)}</strong>
          <span>${esc([h.detalhe, h.cidade, dataStr].filter(Boolean).join(' · '))}</span>
        </div>
        <button type="button" class="recBtnSec" data-hist-run="${idx}">${h.tipo === 'lugar' ? 'Abrir GPS' : 'Buscar de novo'}</button>
      </div>`;
    }).join('');

    box.querySelectorAll('[data-hist-run]').forEach(b => b.onclick = () => {
      const h = hist[+b.dataset.histRun];
      if (!h) return;
      if (h.tipo === 'lugar' && h.lugar && window.RadarGPS) {
        window.RadarGPS.abrir(h.lugar, ctx ? ctx.getOrigem() : null);
      } else {
        const inp = document.getElementById('livre');
        if (inp) {
          inp.value = h.texto;
          inp.scrollIntoView({ behavior: 'smooth', block: 'center' });
          if (ctx && ctx.executarBuscaLivre) ctx.executarBuscaLivre();
        }
      }
    });
  }

  /* ----- Aba "Perto de mim agora" (Pacote 1) ----- */
  function renderPerto() {
    const box = document.getElementById('listaPerto');
    if (!box) return;
    const origemAtual = ctx ? ctx.getOrigem() : null;
    const base = pertoCache.length ? pertoCache : (ctx ? ctx.coletarTodosLugares() : []);
    if (!base.length) {
      box.innerHTML = '<p class="recVazio">Toque em <b>📍 Atualizar perto de mim agora</b> para varrer lugares reais perto da sua localização ou cidade digitada.</p>';
      return;
    }
    const avaliados = base.map(l => {
      const d = origemAtual && l.lat != null ? Core.distKm(origemAtual, { lat: l.lat, lon: l.lon }) : l.distanciaKm;
      return {
        lugar: { ...l, distanciaKm: d != null ? d : l.distanciaKm },
        horarioStatus: Core.avaliarHorarioOSM(l.horario)
      };
    });
    const filtrados = pertoSoAbertos
      ? avaliados.filter(x => x.horarioStatus.status === 'aberto')
      : avaliados;

    filtrados.sort((a, b) => {
      const prio = s => (s === 'aberto' ? 0 : s === 'nao_divulgado' ? 1 : 2);
      return (prio(a.horarioStatus.status) - prio(b.horarioStatus.status)) ||
        ((a.lugar.distanciaKm ?? 99) - (b.lugar.distanciaKm ?? 99));
    });

    const nAbertos = avaliados.filter(x => x.horarioStatus.status === 'aberto').length;
    const nFechados = avaliados.filter(x => x.horarioStatus.status === 'fechado').length;
    const nIndef = avaliados.filter(x => x.horarioStatus.status === 'nao_divulgado').length;

    const resumo = `<div class="recResumoPerto">Mostrando <b>${filtrados.length}</b> de ${avaliados.length} lugares reais · <span class="recStatus aberto">● ${nAbertos} aberto(s)</span> · <span class="recStatus fechado">● ${nFechados} fechado(s)</span> · <span class="recStatus indef">○ ${nIndef} horário não divulgado</span></div>`;

    if (!filtrados.length) {
      box.innerHTML = resumo + '<p class="recVazio">Nenhum lugar desta varredura tem horário divulgado como aberto agora no OpenStreetMap. Desmarque "Só abertos confirmados" para ver também os de horário não divulgado.</p>';
      return;
    }

    box.innerHTML = resumo + filtrados.slice(0, 15).map((item, idx) => {
      const l = item.lugar;
      const fav = ehFavorito(l);
      return `<article class="recCard">
        <div class="recCardCab">
          <strong>${esc(l.nome)}</strong>
          <span>${esc(l.categoria || 'Lugar')} · ${esc(Core.formatarKm(l.distanciaKm))}</span>
        </div>
        <div class="recCardMeta">${htmlStatusHorario(l.horario)}${l.horario && l.horario !== 'não divulgado' ? ` <small>(${esc(l.horario)})</small>` : ''} · Endereço: ${esc(Core.campoOuNaoDivulgado(l.endereco))}</div>
        <div class="recCardAcoes">
          <button type="button" class="gpsAcaoPrincipal" data-perto-gps="${idx}">🧭 Ir agora / GPS</button>
          <button type="button" class="btnIdeiasCard" data-perto-ideias="${idx}">💡 Ideias aqui</button>
          <button type="button" class="recBtnSec${fav ? ' ativo' : ''}" data-perto-fav="${idx}">${fav ? '★ Salvo' : '☆ Favoritar'}</button>
          <a class="recBtnWa" target="_blank" rel="noopener" href="${esc(linkWhatsAppLugar(l))}">💬 WhatsApp</a>
        </div>
      </article>`;
    }).join('');

    box.querySelectorAll('[data-perto-gps]').forEach(b => b.onclick = () => {
      const l = filtrados[+b.dataset.pertoGps]?.lugar;
      if (l && window.RadarGPS) {
        registrarHistorico({ tipo: 'lugar', texto: l.nome, detalhe: l.categoria || '', lugar: l });
        window.RadarGPS.abrir(l, ctx ? ctx.getOrigem() : null);
      }
    });
    box.querySelectorAll('[data-perto-ideias]').forEach(b => b.onclick = () => {
      const l = filtrados[+b.dataset.pertoIdeias]?.lugar;
      if (l && ctx && ctx.pedirIdeiasLugar) ctx.pedirIdeiasLugar(l);
    });
    box.querySelectorAll('[data-perto-fav]').forEach(b => b.onclick = () => {
      const l = filtrados[+b.dataset.pertoFav]?.lugar;
      if (l) { alternarFavorito(l); renderPerto(); }
    });
  }

  function limparCachePerto() {
    pertoCache = [];
  }

  async function atualizarPertoDeMimAgora() {
    const btn = document.getElementById('btnPertoAgora');
    const box = document.getElementById('listaPerto');
    if (btn) btn.disabled = true;
    if (box) box.innerHTML = '<p class="recVazio">Buscando lugares reais perto da sua localização ou cidade digitada e conferindo horários divulgados…</p>';
    try {
      const origemAtual = await ctx.resolverOrigemAtual();
      const catsBusca = ['comer', 'bares', 'motel', 'lazer'];
      const coletados = [...ctx.coletarTodosLugares()];
      for (const id of catsBusca) {
        const jaTem = coletados.filter(l => l.categoriaId === id).length;
        if (jaTem >= 4) continue;
        try {
          const novos = await ctx.buscarCategoriaPorId(id, origemAtual, { raios: [3500, 8000], minQtd: 3, limite: 20, maxTentativas: 3, tetoMs: 6000 });
          coletados.push(...novos);
        } catch (e) { /* segue com as demais */ }
      }
      pertoCache = Core.deduplicarLugares(coletados);
      renderPerto();
    } catch (e) {
      if (box) box.innerHTML = `<p class="recVazio">${esc(e.message || 'Informe sua cidade/bairro em "Sua cidade ou bairro" ou libere o GPS para ver lugares perto de você.')}</p>`;
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  /* ----- Aba Comparar 2 ou 3 Lugares Lado a Lado (Pacote 2) ----- */
  function renderCompararPainel(evidenciasResp, textoVeredito) {
    const box = document.getElementById('compararGridBox');
    if (!box || !ctx) return;
    const selecionados = ctx.getLugaresComparacao();
    const statusSel = document.getElementById('compararSelInfo');
    if (statusSel) {
      statusSel.textContent = selecionados.length
        ? `Selecionados (${selecionados.length}/3): ${selecionados.map(l => l.nome).join(' × ')}`
        : 'Marque 2 ou 3 lugares clicando em "Comparar" nos cartões da lista de lugares achados.';
    }
    if (selecionados.length < 2) {
      box.innerHTML = '<p class="recVazio">Marque <b>2 ou 3 lugares</b> clicando em "Comparar" nos cartões de lugares achados para ver a tabela lado a lado com distância, horário divulgado, preço/nota (só quando divulgados) e comodidades com fonte.</p>';
      return;
    }
    const cols = selecionados.map(l => {
      const ev = Array.isArray(evidenciasResp)
        ? evidenciasResp.find(e => Core.normalizarTexto(e.nome) === Core.normalizarTexto(l.nome))
        : null;
      const st = Core.avaliarHorarioOSM(l.horario);
      const confList = ev && ev.confirmado && ev.confirmado.length
        ? ev.confirmado.map(c => `${esc(c.atributo)} (${esc(c.fonte)})`).join(', ')
        : (l.comodidades && l.comodidades.length ? `${esc(l.comodidades.join(', '))} (OpenStreetMap)` : 'não divulgado');
      const negList = ev && ev.negado && ev.negado.length
        ? ev.negado.map(n => `${esc(n.atributo)} (${esc(n.fonte)})`).join(', ')
        : '';
      const precoTxt = ev && ev.preco ? `${esc(ev.preco.texto)} <small>(${esc(ev.preco.fonte)})</small>` : 'não divulgado';
      const notaTxt = ev && ev.nota ? `${esc(ev.nota.texto)} <small>(${esc(ev.nota.fonte)})</small>` : 'não divulgado';
      const siteHref = urlSegura(l.site);
      return `<div class="recCompCol">
        <div class="recCompHead">
          <strong>${esc(l.nome)}</strong>
          <span>${esc(l.categoria || 'Lugar')}</span>
        </div>
        <dl class="recCompDl">
          <div><dt>Distância</dt><dd>${esc(Core.formatarKm(l.distanciaKm))}</dd></div>
          <div><dt>Status / Horário</dt><dd>${htmlStatusHorario(l.horario)}${l.horario && l.horario !== 'não divulgado' ? `<br><small>${esc(l.horario)}</small>` : ''}</dd></div>
          <div><dt>Preço divulgado</dt><dd>${precoTxt}</dd></div>
          <div><dt>Nota divulgada</dt><dd>${notaTxt}</dd></div>
          <div><dt>Confirmado</dt><dd>${confList}</dd></div>
          ${negList ? `<div><dt>Não possui</dt><dd class="recNegTxt">${negList}</dd></div>` : ''}
          <div><dt>Endereço</dt><dd>${esc(Core.campoOuNaoDivulgado(l.endereco))}</dd></div>
          <div><dt>Contato</dt><dd>${esc(Core.campoOuNaoDivulgado(l.telefone))}${siteHref ? ` · <a target="_blank" rel="noopener" href="${esc(siteHref)}">Site oficial</a>` : ''}</dd></div>
        </dl>
        <div class="recCardAcoes">
          <button type="button" class="gpsAcaoPrincipal" data-comp-gps="${esc(l.nome)}">🧭 GPS</button>
          <button type="button" class="btnIdeiasCard" data-comp-ideias="${esc(l.nome)}">💡 Ideias aqui</button>
          <a class="recBtnWa" target="_blank" rel="noopener" href="${esc(linkWhatsAppLugar(l))}">💬 WhatsApp</a>
        </div>
      </div>`;
    }).join('');

    box.innerHTML = `<div class="recCompGrid cols-${selecionados.length}">${cols}</div>` +
      (textoVeredito ? `<div class="respostaIA expandida" style="margin-top:12px"><div class="respostaIA-barra"><span class="respostaIA-fonte">⚖️ Veredito objetivo (${selecionados.length} lugares)</span></div><div class="respostaIA-corpo">${esc(textoVeredito)}</div></div>` : '');

    box.querySelectorAll('[data-comp-gps]').forEach(b => b.onclick = () => {
      const alvo = selecionados.find(x => x.nome === b.dataset.compGps);
      if (alvo && window.RadarGPS) window.RadarGPS.abrir(alvo, ctx.getOrigem());
    });
    box.querySelectorAll('[data-comp-ideias]').forEach(b => b.onclick = () => {
      const alvo = selecionados.find(x => x.nome === b.dataset.compIdeias);
      if (alvo && ctx && ctx.pedirIdeiasLugar) ctx.pedirIdeiasLugar(alvo);
    });
  }

  /* ----- Aba Modo Casal / Noite com Orçamento Total (Pacote 2) ----- */
  function preencherSeletoresCasal() {
    const selJ = document.getElementById('casalJantar');
    const selM = document.getElementById('casalMotel');
    if (!selJ || !selM || !ctx) return;
    const todos = ctx.coletarTodosLugares();
    const rests = todos.filter(l => l.categoriaId === 'comer' || l.tipoReal === 'amenity=restaurant');
    const moteis = todos.filter(Core.ehMotelEstrito);
    const prevJ = selJ.value;
    const prevM = selM.value;
    selJ.innerHTML = '<option value="">Escolher automaticamente o mais próximo</option>' +
      rests.slice(0, 15).map((r, i) => `<option value="${i}">${esc(r.nome)} (${esc(Core.formatarKm(r.distanciaKm))})</option>`).join('');
    selM.innerHTML = '<option value="">Escolher automaticamente o mais próximo</option>' +
      moteis.slice(0, 15).map((m, i) => `<option value="${i}">${esc(m.nome)} (${esc(Core.formatarKm(m.distanciaKm))})</option>`).join('');
    if (prevJ) selJ.value = prevJ;
    if (prevM) selM.value = prevM;
  }

  async function montarModoCasal() {
    const out = document.getElementById('casalResultado');
    const orcInput = document.getElementById('casalOrcamento');
    const orc = Math.max(50, Number(orcInput ? orcInput.value : 300) || 300);
    aprenderDaInteracao({ orcamento: orc, estilo: 'Casal / Noite' });

    const trabalho = ctx.iniciarTrabalhoIA({
      titulo: 'Modo Casal / Noite (R$ ' + orc + ')',
      etapas: ['Localizando restaurante + motel reais', 'Conferindo preços divulgados nos sites', 'Calculando orçamento honesto'],
      mapaFases: { buscando: 0, site: 1, conferindo: 1, montando: 2 },
      detalheInicial: `Montando jantar + motel + transporte para orçamento de R$ ${orc}…`
    });
    if (out) out.innerHTML = '<div class="iaCaixa"><b>🥂 Montando sua noite…</b> buscando restaurante e motel reais e conferindo preços divulgados nos sites oficiais.</div>';

    try {
      const origemAtual = await ctx.resolverOrigemAtual();
      let todos = ctx.coletarTodosLugares();
      let rests = todos.filter(l => l.categoriaId === 'comer' || l.tipoReal === 'amenity=restaurant');
      let moteis = todos.filter(Core.ehMotelEstrito);

      if (!rests.length) {
        trabalho.detalhe('Buscando restaurantes reais na região…');
        try { rests = await ctx.buscarCategoriaPorId('comer', origemAtual, { raios: [4000, 10000], minQtd: 3, limite: 20, maxTentativas: 3, tetoMs: 6500 }); } catch (e) {}
      }
      if (!moteis.length) {
        trabalho.detalhe('Buscando motéis reais na região…');
        try { moteis = await ctx.buscarCategoriaPorId('motel', origemAtual, { raios: [6000, 15000, 30000], minQtd: 3, limite: 20, maxTentativas: 3, tetoMs: 6500 }); } catch (e) {}
      }
      if (trabalho.cancelado) return;
      preencherSeletoresCasal();

      const selJVal = document.getElementById('casalJantar')?.value;
      const selMVal = document.getElementById('casalMotel')?.value;
      const jantar = (selJVal !== '' && rests[+selJVal]) ? rests[+selJVal] : (rests.find(r => Core.avaliarHorarioOSM(r.horario).status !== 'fechado') || rests[0] || null);
      const motel = (selMVal !== '' && moteis[+selMVal]) ? moteis[+selMVal] : (moteis.find(m => Core.avaliarHorarioOSM(m.horario).status !== 'fechado') || moteis[0] || null);

      const alvos = [jantar, motel].filter(Boolean);
      if (!alvos.length) {
        if (out) out.innerHTML = '<p class="recVazio">Não encontrei restaurante nem motel carregados nessa região agora. Confirme sua cidade e tente de novo.</p>';
        trabalho.concluir('Nenhum lugar encontrado agora.');
        return;
      }

      trabalho.etapa(1, 'Conferindo sites oficiais e fontes públicas para ver se há preço divulgado…');
      let verifs = [];
      try {
        const resp = await ctx.chamarIA(
          { tarefa: 'verificar_preco', destino: origemAtual ? origemAtual.nome : '', lugares: alvos },
          trabalho,
          null,
          () => ''
        );
        verifs = Array.isArray(resp.verificacoes) ? resp.verificacoes : [];
      } catch (e) { /* segue marcando como não divulgado */ }
      if (trabalho.cancelado) return;

      trabalho.etapa(2, 'Calculando o que é preço divulgado, o que é estimativa e o que falta confirmar…');
      const evJ = jantar ? verifs.find(v => Core.normalizarTexto(v.nome) === Core.normalizarTexto(jantar.nome)) : null;
      const evM = motel ? verifs.find(v => Core.normalizarTexto(v.nome) === Core.normalizarTexto(motel.nome)) : null;
      const calc = Core.calcularOrcamentoCasal({
        jantar, motel, origem: origemAtual, orcamentoAlvo: orc,
        evidenciaJantar: evJ, evidenciaMotel: evM
      });
      ultimoResultadoCasal = { calc, jantar, motel };
      renderResultadoCasal(out, calc);
      trabalho.concluir('Plano da noite pronto com transparência de preços.');
    } catch (e) {
      if (out) out.innerHTML = `<p class="recVazio">Não foi possível montar agora: ${esc(e.message || 'erro')}.</p>`;
      trabalho.falhar(e);
    }
  }

  function renderResultadoCasal(out, calc) {
    if (!out || !calc) return;
    const renderItem = (titulo, item) => {
      if (!item.lugar) {
        return `<div class="recCasalRow"><strong>${esc(titulo)}:</strong> <span>não encontrado nesta região agora</span></div>`;
      }
      const l = item.lugar;
      const p = item.precoDivulgado;
      const hrefP = p ? urlSegura(p.url) : '';
      const valorHtml = p
        ? `<span class="recTagReal">DIVULGADO</span> <b>${esc(p.texto)}</b> <small>(${esc(p.fonte)}${hrefP ? ` — <a target="_blank" rel="noopener" href="${esc(hrefP)}">fonte</a>` : ''})</small>`
        : `<span class="recTagNd">NÃO DIVULGADO</span> Confirmar valor direto no local (${esc(Core.campoOuNaoDivulgado(l.telefone))})`;
      return `<div class="recCasalRow">
        <div class="recCardCab"><strong>${esc(titulo)}: ${esc(l.nome)}</strong><span>${esc(Core.formatarKm(l.distanciaKm))}</span></div>
        <div class="recCardMeta">${htmlStatusHorario(l.horario)} · Endereço: ${esc(Core.campoOuNaoDivulgado(l.endereco))}</div>
        <div class="recCasalValor">${valorHtml}</div>
      </div>`;
    };

    const resumoOrc = calc.todosDivulgados
      ? `Total (preços divulgados + transporte estimado): <b>~R$ ${Math.round(calc.totalComTransporteEstimado)}</b> — ${calc.dentroDoOrcamento ? '✅ dentro' : '⚠️ acima'} do orçamento de R$ ${calc.orcamentoAlvo}.`
      : `Orçamento alvo: <b>R$ ${calc.orcamentoAlvo}</b> · Divulgado confirmado: <b>R$ ${Math.round(calc.totalDivulgado)}</b> · Transporte (ESTIMATIVA): <b>~R$ ${calc.transporte.medio || 0}</b> · Saldo restante para itens sem preço divulgado (${esc(calc.faltamDivulgar.join(' e '))}): <b>~R$ ${Math.max(0, Math.round(calc.saldoParaFaltantes))}</b>.`;

    const textoShare = [
      `Noite para Casal — Orçamento alvo: R$ ${calc.orcamentoAlvo}`,
      calc.jantar.lugar ? `1) Jantar: ${calc.jantar.lugar.nome} — ${calc.jantar.precoDivulgado ? calc.jantar.precoDivulgado.texto + ' (' + calc.jantar.precoDivulgado.fonte + ')' : 'preço não divulgado'}` : '',
      calc.motel.lugar ? `2) Motel: ${calc.motel.lugar.nome} — ${calc.motel.precoDivulgado ? calc.motel.precoDivulgado.texto + ' (' + calc.motel.precoDivulgado.fonte + ')' : 'preço não divulgado'}` : '',
      `3) Transporte (ESTIMATIVA): ${calc.transporte.rotulo}`
    ].filter(Boolean).join('\n');

    const paradas = [calc.jantar.lugar, calc.motel.lugar].filter(Boolean);
    out.innerHTML = `<div class="recCasalBox">
      ${renderItem('🍽️ Jantar', calc.jantar)}
      ${renderItem('🛏️ Motel', calc.motel)}
      <div class="recCasalRow">
        <div class="recCardCab"><strong>🚗 Transporte (ida + volta)</strong><span class="recTagEst">ESTIMATIVA</span></div>
        <div class="recCasalValor">${esc(calc.transporte.rotulo)} <small>(cálculo aproximado por km real — não é preço fixo de app)</small></div>
      </div>
      <div class="recCasalResumo">${resumoOrc}</div>
      <div class="recCardAcoes">
        ${calc.jantar.lugar ? '<button type="button" class="gpsAcaoPrincipal" id="btnCasalGpsJ">🧭 GPS Jantar</button><button type="button" class="btnIdeiasCard" id="btnCasalIdeiasJ">💡 Ideias aqui (Jantar)</button>' : ''}
        ${calc.motel.lugar ? '<button type="button" class="gpsAcaoPrincipal" id="btnCasalGpsM">🧭 GPS Motel</button><button type="button" class="btnIdeiasCard" id="btnCasalIdeiasM">💡 Ideias aqui (Motel)</button>' : ''}
        <a class="recBtnWa" target="_blank" rel="noopener" href="${esc(linkWhatsAppRoteiro('Noite Casal — Radar PVSR', textoShare, paradas))}">💬 Enviar no WhatsApp</a>
      </div>
    </div>`;

    const bj = document.getElementById('btnCasalGpsJ');
    const bm = document.getElementById('btnCasalGpsM');
    const bij = document.getElementById('btnCasalIdeiasJ');
    const bim = document.getElementById('btnCasalIdeiasM');
    if (bj && calc.jantar.lugar) bj.onclick = () => window.RadarGPS && window.RadarGPS.abrir(calc.jantar.lugar, ctx.getOrigem());
    if (bm && calc.motel.lugar) bm.onclick = () => window.RadarGPS && window.RadarGPS.abrir(calc.motel.lugar, ctx.getOrigem());
    if (bij && calc.jantar.lugar) bij.onclick = () => ctx && ctx.pedirIdeiasLugar && ctx.pedirIdeiasLugar(calc.jantar.lugar);
    if (bim && calc.motel.lugar) bim.onclick = () => ctx && ctx.pedirIdeiasLugar && ctx.pedirIdeiasLugar(calc.motel.lugar);
  }

  /* ----- Aba Concierge IA + Voz + Memória Local + Auto-Ajuste (Pacote 5) ----- */
  function renderMemoriaBox() {
    const el = document.getElementById('conciergeMemoriaResumo');
    if (!el) return;
    const m = lerMemoria();
    const partes = [];
    if (m.atributos.length) partes.push('Atributos: ' + m.atributos.join(', '));
    if (m.orcamento) partes.push('Orçamento usual: R$ ' + m.orcamento);
    if (m.estilo) partes.push('Estilo: ' + m.estilo);
    if (m.categorias.length) partes.push('Categorias: ' + m.categorias.join(', '));
    if (m.favoritosRecentes.length) partes.push('Favoritos: ' + m.favoritosRecentes.slice(0, 3).join(', '));
    el.textContent = partes.length
      ? partes.join(' · ')
      : 'Ainda sem preferências salvas. Conforme você busca, favorita ou conversa, o Radar aprende só neste aparelho (sem login).';
  }

  function renderChatConcierge() {
    const log = document.getElementById('conciergeLog');
    if (!log) return;
    if (!chatHistorico.length) {
      log.innerHTML = `<div class="recMsg ia"><strong>🤖 Concierge Radar</strong><p>Fale por texto ou toque no microfone 🎤. Exemplos: <em>"monta minha noite com R$ 300"</em>, <em>"quero algo tranquilo perto de mim"</em> ou <em>"esse lugar fechou, troca por outro"</em>.</p></div>`;
      return;
    }
    log.innerHTML = chatHistorico.map(msg => {
      const cls = msg.quem === 'Você' ? 'user' : 'ia';
      return `<div class="recMsg ${cls}"><strong>${msg.quem === 'Você' ? 'Você' : '🤖 Concierge Radar'}</strong><div class="recMsgTxt">${esc(msg.texto)}</div></div>`;
    }).join('');
    log.scrollTop = log.scrollHeight;
  }

  function renderParadasConcierge() {
    const box = document.getElementById('conciergeParadas');
    if (!box) return;
    if (!paradasConcierge.length) {
      box.innerHTML = '';
      return;
    }
    box.innerHTML = `<div class="recSecTit">📍 Paradas sugeridas — ajuste automático se alguma estiver fechada/lotada</div>` +
      paradasConcierge.map((l, idx) => {
        const st = Core.avaliarHorarioOSM(l.horario);
        const avisoFechado = st.status === 'fechado'
          ? '<span class="recTagAlerta">⚠️ Fechado pelo horário divulgado</span>'
          : '';
        return `<div class="recParadaItem">
          <div class="recCardCab">
            <strong>${idx + 1}. ${esc(l.nome)}</strong>
            <span>${esc(l.categoria || 'Lugar')} · ${esc(Core.formatarKm(l.distanciaKm))}</span>
          </div>
          <div class="recCardMeta">${htmlStatusHorario(l.horario)} ${avisoFechado} · ${esc(Core.campoOuNaoDivulgado(l.endereco))}</div>
          <div class="recCardAcoes">
            <button type="button" class="gpsAcaoPrincipal" data-cpar-gps="${idx}">🧭 Mapa GPS</button>
            <button type="button" class="btnIdeiasCard" data-cpar-ideias="${idx}">💡 Ideias aqui</button>
            <button type="button" class="recBtnSec" data-cpar-swap="${idx}">🔄 Fechou/Lotou — trocar</button>
            <a class="recBtnWa" target="_blank" rel="noopener" href="${esc(linkWhatsAppLugar(l))}">💬 WhatsApp</a>
          </div>
        </div>`;
      }).join('');

    const waAll = document.createElement('div');
    waAll.className = 'recBarraExtras';
    const textoPlano = chatHistorico.length ? chatHistorico[chatHistorico.length - 1].texto : '';
    const aWa = document.createElement('a');
    aWa.className = 'recBtnWa';
    aWa.target = '_blank';
    aWa.rel = 'noopener';
    aWa.href = linkWhatsAppRoteiro('Plano Concierge — Radar PVSR', textoPlano, paradasConcierge);
    aWa.textContent = '💬 Compartilhar plano no WhatsApp';
    waAll.appendChild(aWa);
    box.appendChild(waAll);

    box.querySelectorAll('[data-cpar-gps]').forEach(b => b.onclick = () => {
      const l = paradasConcierge[+b.dataset.cparGps];
      if (l && window.RadarGPS) window.RadarGPS.abrir(l, ctx.getOrigem());
    });
    box.querySelectorAll('[data-cpar-ideias]').forEach(b => b.onclick = () => {
      const l = paradasConcierge[+b.dataset.cparIdeias];
      if (l && ctx && ctx.pedirIdeiasLugar) ctx.pedirIdeiasLugar(l);
    });
    box.querySelectorAll('[data-cpar-swap]').forEach(b => b.onclick = () => {
      const idx = +b.dataset.cparSwap;
      trocarParadaConcierge(idx);
    });
  }

  function falarRespostaConcierge(texto) {
    if (!lerVozAtivo || !window.speechSynthesis) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(String(texto || '').replace(/[*•#]/g, '').slice(0, 420));
      u.lang = 'pt-BR';
      u.rate = 1.05;
      window.speechSynthesis.speak(u);
    } catch (e) {}
  }

  async function trocarParadaConcierge(idx) {
    const parada = paradasConcierge[idx];
    if (!parada) return;
    const candidatos = ctx.coletarTodosLugares();
    const excluidos = paradasConcierge.map(p => p.nome);
    const sub = Core.selecionarSubstitutoParada(parada, candidatos, new Date(), excluidos);
    if (sub && sub.lugar) {
      paradasConcierge[idx] = sub.lugar;
      const msg = `🔄 Parada trocada automaticamente!\n• Saiu: ${parada.nome} (fechada/lotada)\n• Entrou: ${sub.lugar.nome} (${sub.lugar.categoria || 'Lugar'}) — ${Core.formatarKm(sub.lugar.distanciaKm)}\n• Status agora: ${sub.horarioStatus.rotulo}${sub.lugar.horario !== 'não divulgado' ? ' (' + sub.lugar.horario + ')' : ''}\n• Endereço: ${Core.campoOuNaoDivulgado(sub.lugar.endereco)}`;
      chatHistorico.push({ quem: 'Concierge', texto: msg });
      renderChatConcierge();
      renderParadasConcierge();
      falarRespostaConcierge(msg);
      return;
    }
    // Se não havia outro candidato local, pede ao Concierge + busca na região
    await enviarConcierge(`O lugar "${parada.nome}" fechou ou está lotado, troque por outra opção real aberta da mesma categoria`);
  }

  async function enviarConcierge(textoForcado) {
    const inp = document.getElementById('conciergeInput');
    const pedido = String(textoForcado != null ? textoForcado : (inp ? inp.value : '')).trim();
    if (!pedido) return;
    if (inp && textoForcado == null) inp.value = '';

    chatHistorico.push({ quem: 'Você', texto: pedido });
    renderChatConcierge();

    // Aprende preferências da mensagem do usuário (memória local)
    const ent = Core.interpretarLivre(pedido, null);
    const orcMsg = Number((pedido.match(/(?:r\$\s*|com\s+|at[eé]\s+)(\d{2,5})/i) || [])[1]) || 0;
    aprenderDaInteracao({
      atributos: ent.comodidades,
      orcamento: orcMsg || ent.precoMax,
      estilo: /tranquil|calmo|sosseg/i.test(pedido) ? 'Tranquilo' : (/rom[aâ]ntic|casal|noite/i.test(pedido) ? 'Romântico / Noite' : '')
    });

    const trabalho = ctx.iniciarTrabalhoIA({
      titulo: 'Concierge IA',
      etapas: ['Entendendo seu pedido e memória', 'Coletando lugares reais próximos', 'Conferindo horários e preços divulgados', 'Montando resposta'],
      mapaFases: { entendendo: 0, buscando: 1, site: 2, conferindo: 2, montando: 3 },
      detalheInicial: pedido
    });

    try {
      const cidadeInp = document.getElementById('cidade');
      if (ent.regiao && cidadeInp && !cidadeInp.value.trim()) {
        cidadeInp.value = ent.regiao;
        if (ctx && ctx.atualizarResumoOrigem) ctx.atualizarResumoOrigem();
      }
      let origemAtual = null;
      try {
        origemAtual = await ctx.resolverOrigemAtual();
      } catch (e) {
        chatHistorico.push({
          quem: 'Concierge',
          texto: 'Para montar opções reais perto de você em qualquer lugar do Brasil, digite sua cidade/bairro em "Sua cidade ou bairro" no topo da página, libere o GPS em "📍 Usar minha localização" ou inclua a cidade no pedido (ex.: "monta minha noite com R$ 300 em Recife").'
        });
        renderChatConcierge();
        trabalho.concluir('Aguardando sua cidade ou localização.');
        return;
      }

      trabalho.etapa(1, `Reunindo lugares reais em ${origemAtual ? origemAtual.nome : 'sua região'}…`);
      let todos = ctx.coletarTodosLugares();
      const querNoite = /(noite|casal|motel|jantar|r\$|\d{3})/i.test(pedido);
      if (origemAtual && todos.filter(l => l.categoriaId === 'comer').length < 3) {
        try {
          const r = await ctx.buscarCategoriaPorId('comer', origemAtual, { raios: [4000, 10000], minQtd: 3, limite: 20, maxTentativas: 3, tetoMs: 6000 });
          todos = Core.deduplicarLugares([...todos, ...r]);
        } catch (e) {}
      }
      if (origemAtual && querNoite && todos.filter(Core.ehMotelEstrito).length < 3) {
        try {
          const m = await ctx.buscarCategoriaPorId('motel', origemAtual, { raios: [6000, 15000, 30000], minQtd: 3, limite: 20, maxTentativas: 3, tetoMs: 6000 });
          todos = Core.deduplicarLugares([...todos, ...m]);
        } catch (e) {}
      }
      if (trabalho.cancelado) return;

      trabalho.etapa(2, 'Conferindo horários, preços divulgados e sua memória local…');
      const memoria = lerMemoria();
      const resp = await ctx.chamarIA(
        {
          tarefa: 'concierge',
          pedido,
          destino: origemAtual ? origemAtual.nome : (document.getElementById('cidade').value.trim() || ''),
          origem: origemAtual,
          orcamentoAlvo: orcMsg || (memoria.orcamento ? Number(memoria.orcamento) : 0),
          memoriaUsuario: memoria,
          historicoChat: chatHistorico.slice(-6),
          paradasAtuais: paradasConcierge,
          lugares: todos.slice(0, 24)
        },
        trabalho,
        null,
        () => 'Concierge usando dados reais locais: verifique as opções listadas abaixo.'
      );
      if (trabalho.cancelado) return;

      // Auto-ajuste se alguma parada sugerida estiver fechada agora e houver substituto real aberto
      let sugeridas = Array.isArray(resp.paradasSugeridas) && resp.paradasSugeridas.length
        ? resp.paradasSugeridas
        : todos.slice(0, 3);
      const notasAjuste = [];
      sugeridas = sugeridas.map(p => {
        if (Core.avaliarHorarioOSM(p.horario).status === 'fechado') {
          const sub = Core.selecionarSubstitutoParada(p, todos, new Date(), sugeridas.map(x => x.nome));
          if (sub && sub.lugar) {
            notasAjuste.push(`⚡ Auto-ajuste: "${p.nome}" estava fechado agora pelo horário divulgado — troquei automaticamente por "${sub.lugar.nome}" (${sub.horarioStatus.rotulo}).`);
            return sub.lugar;
          }
        }
        return p;
      });

      paradasConcierge = sugeridas;
      const textoFinal = (notasAjuste.length ? notasAjuste.join('\n') + '\n\n' : '') + (resp.texto || '');
      chatHistorico.push({ quem: 'Concierge', texto: textoFinal });
      renderChatConcierge();
      renderParadasConcierge();
      falarRespostaConcierge(textoFinal);
      trabalho.concluir('Concierge respondeu.');
    } catch (e) {
      if (!trabalho.cancelado) {
        chatHistorico.push({ quem: 'Concierge', texto: 'Não consegui concluir agora (' + (e.message || 'erro') + '). Tente novamente.' });
        renderChatConcierge();
        trabalho.falhar(e);
      }
    }
  }

  function iniciarOuPararVoz() {
    const btn = document.getElementById('btnConciergeVoz');
    const aviso = document.getElementById('conciergeAvisoVoz');
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      if (aviso) aviso.textContent = 'Reconhecimento de voz (microfone) não está disponível neste navegador — use o campo de texto acima normalmente.';
      return;
    }
    if (reconhecimentoAtivo) {
      try { reconhecimentoAtivo.stop(); } catch (e) {}
      reconhecimentoAtivo = null;
      if (btn) { btn.classList.remove('gravando'); btn.textContent = '🎤 Falar'; }
      return;
    }
    try {
      const rec = new SR();
      rec.lang = 'pt-BR';
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      reconhecimentoAtivo = rec;
      if (btn) { btn.classList.add('gravando'); btn.textContent = '⏹ Ouvindo…'; }
      if (aviso) aviso.textContent = 'Pode falar seu pedido em português…';
      rec.onresult = ev => {
        const fala = ev.results && ev.results[0] && ev.results[0][0] ? ev.results[0][0].transcript : '';
        if (fala) {
          const inp = document.getElementById('conciergeInput');
          if (inp) inp.value = fala;
          if (aviso) aviso.textContent = `Ouvi: "${fala}"`;
          enviarConcierge(fala);
        }
      };
      rec.onerror = err => {
        if (aviso) aviso.textContent = 'Microfone indisponível ou permissão negada (' + (err.error || 'erro') + ') — você pode digitar normalmente.';
      };
      rec.onend = () => {
        reconhecimentoAtivo = null;
        if (btn) { btn.classList.remove('gravando'); btn.textContent = '🎤 Falar'; }
      };
      rec.start();
    } catch (e) {
      reconhecimentoAtivo = null;
      if (btn) { btn.classList.remove('gravando'); btn.textContent = '🎤 Falar'; }
      if (aviso) aviso.textContent = 'Não foi possível ativar o microfone agora — use o campo de texto acima.';
    }
  }

  /* ===== MONTAGEM DO PAINEL HUB ===== */
  function montarHubUI() {
    const painel = document.getElementById('painelHub');
    if (!painel) return;
    painel.innerHTML = `
      <span class="chip">CENTRAL INTELIGENTE · SEM LOGIN</span>
      <h2>CONCIERGE, FAVORITOS, COMPARAÇÃO E NOITE</h2>
      <div class="hubTabs" role="tablist" aria-label="Recursos Radar PVSR">
        <button type="button" role="tab" class="hubTab ativa" data-aba="concierge" aria-selected="true">🤖 Concierge + Voz</button>
        <button type="button" role="tab" class="hubTab" data-aba="perto" aria-selected="false">📍 Perto agora</button>
        <button type="button" role="tab" class="hubTab" data-aba="favoritos" aria-selected="false">⭐ Favoritos<span id="cntFav"></span></button>
        <button type="button" role="tab" class="hubTab" data-aba="historico" aria-selected="false">🕘 Histórico<span id="cntHist"></span></button>
        <button type="button" role="tab" class="hubTab" data-aba="comparar" aria-selected="false">⚖️ Comparar<span id="cntComp"> (2–3)</span></button>
        <button type="button" role="tab" class="hubTab" data-aba="casal" aria-selected="false">🥂 Casal / Noite</button>
      </div>

      <div class="hubPainel" data-painel="concierge">
        <div class="recQuickChips">
          <button type="button" data-conc-ex="Monta minha noite com R$ 300">Monta minha noite com R$ 300</button>
          <button type="button" data-conc-ex="Quero algo tranquilo perto de mim">Algo tranquilo perto de mim</button>
          <button type="button" data-conc-ex="Esse lugar fechou, troca por outro aberto">Lugar fechou, troca por outro</button>
        </div>
        <div id="conciergeLog" class="recChatLog" aria-live="polite"></div>
        <div class="recChatBarra">
          <input id="conciergeInput" placeholder="Converse com o Concierge (ex.: monta minha noite com R$ 300)…">
          <button type="button" id="btnConciergeVoz" class="recBtnVoz" title="Falar por voz (pt-BR)">🎤 Falar</button>
          <button type="button" id="btnConciergeEnviar" class="recBtnEnviar">Enviar</button>
        </div>
        <div class="recVozLinha">
          <span id="conciergeAvisoVoz" class="recNotaMini">Voz em pt-BR (quando suportada pelo navegador) · só usa lugares reais.</span>
          <button type="button" id="btnToggleLerVoz" class="recBtnMini">🔇 Ler respostas: não</button>
        </div>
        <div id="conciergeParadas" class="recParadasWrap"></div>
        <div class="recMemoriaCard">
          <div class="recCardCab">
            <strong>🧠 Memória de gostos (salva só neste aparelho)</strong>
            <button type="button" id="btnApagarMemoria" class="recBtnPerigo">🗑️ Apagar memória</button>
          </div>
          <p id="conciergeMemoriaResumo" class="recNotaMini"></p>
        </div>
      </div>

      <div class="hubPainel" data-painel="perto" hidden>
        <div class="recBarraTopo">
          <button type="button" id="btnPertoAgora" class="ouro" style="margin-top:0;flex:1">📍 Atualizar perto de mim agora</button>
          <label class="recCheckInline"><input type="checkbox" id="chkSoAbertos"> Só abertos confirmados</label>
        </div>
        <p class="recNotaMini" style="margin:6px 0 10px">Mostra Aberto/Fechado somente quando o horário está divulgado no OpenStreetMap; caso contrário, informa "Horário não divulgado".</p>
        <div id="listaPerto"></div>
      </div>

      <div class="hubPainel" data-painel="favoritos" hidden>
        <div class="recBarraTopo">
          <button type="button" id="btnConferirPrecos" class="ouro" style="margin-top:0;flex:1">🔔 Conferir preços/promoções divulgados</button>
        </div>
        <p id="alertaPrecoResultado" class="recNotaMini" style="margin:6px 0 10px">Alertas só disparam quando há preço ou promoção explicitamente divulgados em fonte oficial/pública.</p>
        <div id="listaFavoritos"></div>
      </div>

      <div class="hubPainel" data-painel="historico" hidden>
        <div class="recBarraTopo">
          <span class="recNotaMini" style="flex:1">Buscas e lugares abertos neste aparelho (sem login).</span>
          <button type="button" id="btnLimparHistorico" class="recBtnSec">Limpar histórico</button>
        </div>
        <div id="listaHistorico" style="margin-top:10px"></div>
      </div>

      <div class="hubPainel" data-painel="comparar" hidden>
        <p id="compararSelInfo" class="recNotaMini" style="margin-bottom:8px"></p>
        <div class="recBarraTopo" style="margin-bottom:10px">
          <button type="button" id="btnCompararHub" class="ouro" style="margin-top:0;flex:1">⚖️ Comparar marcados com sites oficiais</button>
          <button type="button" id="btnLimparComp" class="recBtnSec">Limpar seleção</button>
        </div>
        <div id="compararGridBox"></div>
      </div>

      <div class="hubPainel" data-painel="casal" hidden>
        <p class="recNotaMini" style="margin-bottom:8px">Combina <b>jantar real + motel real + estimativa clara de transporte</b>. Usa preços divulgados nos sites quando existem e avisa claramente o que é estimativa ou não divulgado.</p>
        <div class="linha2">
          <div>
            <label for="casalOrcamento">Orçamento total alvo (R$)</label>
            <input id="casalOrcamento" type="number" min="50" max="10000" step="10" value="300">
          </div>
          <div>
            <label for="casalJantar">Restaurante (jantar)</label>
            <select id="casalJantar"><option value="">Escolher automaticamente o mais próximo</option></select>
          </div>
        </div>
        <label for="casalMotel">Motel</label>
        <select id="casalMotel"><option value="">Escolher automaticamente o mais próximo</option></select>
        <button type="button" id="btnMontarCasal" class="ouro">🥂 Montar noite e conferir preços reais</button>
        <div id="casalResultado" style="margin-top:12px"></div>
      </div>
    `;

    painel.querySelectorAll('.hubTab').forEach(b => {
      b.onclick = () => abrirAba(b.dataset.aba);
    });
    painel.querySelectorAll('[data-conc-ex]').forEach(b => {
      b.onclick = () => enviarConcierge(b.dataset.concEx);
    });
    document.getElementById('btnConciergeEnviar').onclick = () => enviarConcierge();
    document.getElementById('conciergeInput').addEventListener('keydown', e => {
      if (e.key === 'Enter') enviarConcierge();
    });
    document.getElementById('btnConciergeVoz').onclick = iniciarOuPararVoz;
    document.getElementById('btnToggleLerVoz').onclick = () => {
      lerVozAtivo = !lerVozAtivo;
      document.getElementById('btnToggleLerVoz').textContent = lerVozAtivo ? '🔊 Ler respostas: sim' : '🔇 Ler respostas: não';
    };
    document.getElementById('btnApagarMemoria').onclick = apagarMemoria;
    document.getElementById('btnPertoAgora').onclick = atualizarPertoDeMimAgora;
    document.getElementById('chkSoAbertos').onchange = e => {
      pertoSoAbertos = !!e.target.checked;
      renderPerto();
    };
    document.getElementById('btnConferirPrecos').onclick = verificarAlertasPrecoFavoritos;
    document.getElementById('btnLimparHistorico').onclick = limparHistorico;
    document.getElementById('btnCompararHub').onclick = () => {
      if (ctx && ctx.executarComparacao) ctx.executarComparacao();
    };
    document.getElementById('btnLimparComp').onclick = () => {
      if (ctx && ctx.limparComparacao) ctx.limparComparacao();
      renderCompararPainel();
      atualizarContadoresAbas();
    };
    document.getElementById('btnMontarCasal').onclick = montarModoCasal;

    renderChatConcierge();
    renderMemoriaBox();
    atualizarContadoresAbas();
  }

  function init(bridge) {
    ctx = bridge;
    montarHubUI();
  }

  window.RadarRecursos = {
    init,
    abrirAba,
    ehFavorito,
    alternarFavorito,
    listarFavoritos,
    registrarHistorico,
    aprenderDaInteracao,
    lerMemoria,
    apagarMemoria,
    linkWhatsAppLugar,
    linkWhatsAppRoteiro,
    htmlStatusHorario,
    criarBlocoEvidenciasBusca,
    criarBarraRoteiroExtras,
    renderCompararPainel,
    atualizarContadoresAbas,
    renderPerto,
    limparCachePerto,
    preencherSeletoresCasal,
    trocarParadaConcierge,
    enviarConcierge
  };
})();
