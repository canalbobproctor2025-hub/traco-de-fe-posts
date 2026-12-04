// Publica no Instagram o item da fila do horário atual (ou o id informado).
// Uso:
//   node publish.js                 -> publica o post do horário atual (7h, 12h, 17h, 19h ou 21h de Brasília)
//   node publish.js 2026-12-05-07   -> publica esse id
//   node publish.js <id> --teste    -> cria os contêineres na Meta e valida, SEM publicar
// O token não fica no código: o proxy do ambiente o injeta nas chamadas a graph.facebook.com.
const { execFileSync } = require('child_process');
const fs = require('fs');

const IG = '17841462095639455';
const API = 'https://graph.facebook.com/v21.0';
const HORARIOS = [7, 12, 17, 19, 21];

function api(method, path, params = {}) {
  const args = ['-s', '-X', method, `${API}/${path}`];
  if (method === 'GET') {
    const qs = new URLSearchParams(params).toString();
    args[3] += qs ? `?${qs}` : '';
  } else {
    for (const [k, v] of Object.entries(params)) args.push('--form-string', `${k}=${v}`);
  }
  const out = JSON.parse(execFileSync('curl', args).toString());
  if (out.error) throw new Error(`${path}: ${out.error.message}`);
  return out;
}

const sleep = (s) => execFileSync('sleep', [String(s)]);

function slotAtual() {
  const agora = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
  const min = agora.getHours() * 60 + agora.getMinutes();
  const h = HORARIOS.find((x) => Math.abs(min - x * 60) <= 60);
  if (h === undefined) return null;
  const d = `${agora.getFullYear()}-${String(agora.getMonth() + 1).padStart(2, '0')}-${String(agora.getDate()).padStart(2, '0')}`;
  return `${d}-${String(h).padStart(2, '0')}`;
}

// Cria o contêiner e espera a Meta processar. Se der erro ou travar por 150 s, cria outro
// e usa o primeiro que ficar pronto. Só um é publicado; os demais expiram sozinhos em 24 h.
const FIM = Date.now() + 520000; // a tarefa na nuvem tem limite de 600 s por comando
function pronto(params, rotulo) {
  const criar = () => api('POST', `${IG}/media`, params).id;
  let vivos = [criar()], criados = 1, ultimo = Date.now(), erro = 'tempo esgotado no processamento';
  while (Date.now() < FIM) {
    for (const id of [...vivos]) {
      const s = api('GET', id, { fields: 'status_code,status' });
      if (s.status_code === 'FINISHED') return id;
      if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') {
        vivos = vivos.filter((x) => x !== id);
        erro = s.status;
        console.log(`${rotulo}, tentativa ${criados}: ${erro}`);
      }
    }
    if (criados < 4 && (!vivos.length || Date.now() - ultimo > 150000)) {
      sleep(10);
      vivos.push(criar());
      criados++;
      ultimo = Date.now();
    }
    if (!vivos.length) break;
    sleep(10);
  }
  throw new Error(`${rotulo}: ${erro} (${criados} tentativas)`);
}

function jaPublicado(legenda) {
  const r = api('GET', `${IG}/media`, { fields: 'caption,timestamp', limit: '15' });
  // Compara o início da legenda: edições manuais no final não geram post repetido
  const inicio = (s) => (s || '').trim().slice(0, 80);
  return (r.data || []).some((m) => inicio(m.caption) === inicio(legenda));
}

function criarConteiner(item) {
  if (item.tipo === 'simples') return pronto({ image_url: item.imagem, caption: item.legenda }, 'imagem');
  if (item.tipo === 'carrossel') {
    const filhos = item.imagens.map((url, i) => pronto({ image_url: url, is_carousel_item: 'true' }, `imagem ${i + 1}`));
    return pronto({ media_type: 'CAROUSEL', children: filhos.join(','), caption: item.legenda }, 'carrossel');
  }
  if (item.tipo === 'reel') return pronto({ media_type: 'REELS', video_url: item.video, cover_url: item.capa, caption: item.legenda, share_to_feed: 'true' }, 'reel');
  throw new Error(`tipo desconhecido: ${item.tipo}`);
}

(function main() {
  const teste = process.argv.includes('--teste');
  const id = process.argv.slice(2).find((a) => !a.startsWith('--')) || slotAtual();
  if (!id) return console.log('Fora de um horário de publicação (7h, 12h, 17h, 19h, 21h). Nada a fazer.');
  const arq = `fila/${id}.json`;
  if (!fs.existsSync(arq)) return console.log(`FILA VAZIA: não há post para ${id}. Gere um novo lote.`);
  const item = JSON.parse(fs.readFileSync(arq, 'utf8'));
  if (!teste && jaPublicado(item.legenda)) return console.log(`${id} já estava publicado. Nada a fazer.`);
  if (!teste && item.aprovado !== true) return console.log(`${id} ainda não foi aprovado. Nada publicado.`);
  const cont = criarConteiner(item);
  if (teste) return console.log(`TESTE OK ${id} (${item.tipo}): contêiner ${cont} validado pela Meta, não publicado.`);
  const pub = api('POST', `${IG}/media_publish`, { creation_id: cont });
  const info = api('GET', pub.id, { fields: 'permalink' });
  console.log(`PUBLICADO ${id} (${item.tipo}): ${info.permalink}`);
})();
