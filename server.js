import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { WebSocketServer } from 'ws';

const { TikTokLiveConnection, WebcastEvent, SignConfig } = createRequire(import.meta.url)('tiktok-live-connector');
const USUARIO = (process.env.TIKTOK_USER || '').replace('@', '').trim();
if (process.env.SIGN_API_KEY) SignConfig.apiKey = process.env.SIGN_API_KEY;

// Solo se permiten fotos de los servidores de TikTok
const permitido = url => url.protocol === 'https:' && /\.(tiktokcdn|tiktokcdn-us|tiktokcdn-eu)\.com$/.test(url.hostname);

const servidor = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/foto') {
      const destino = new URL(url.searchParams.get('u'));
      if (!permitido(destino)) return res.writeHead(403).end();
      const r = await fetch(destino, { redirect: 'error', signal: AbortSignal.timeout(8000) });
      const tipo = r.headers.get('content-type') || '';
      if (!r.ok || !tipo.startsWith('image/')) return res.writeHead(404).end();
      res.writeHead(200, { 'content-type': tipo, 'cache-control': 'max-age=3600' });
      return res.end(Buffer.from(await r.arrayBuffer()));
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(await readFile(new URL('./index.html', import.meta.url)));
  } catch {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});

const wss = new WebSocketServer({ server: servidor });
let estado = 'Conectando con TikTok';
const enviar = m => wss.clients.forEach(c => c.readyState === 1 && c.send(JSON.stringify(m)));
const avisar = texto => { estado = texto; console.log(texto); enviar({ t: 'estado', texto }); };
wss.on('connection', c => c.send(JSON.stringify({ t: 'estado', texto: estado })));

const persona = d => {
  const u = d.user || {};
  const img = u.profilePicture || u.avatarThumb || {};
  const foto = (img.url || img.urls || img.urlList || [])[0] || u.profilePictureUrl;
  return { user: u.uniqueId || u.displayId || d.uniqueId || 'anonimo', foto };
};

function escuchar() {
  const tiktok = new TikTokLiveConnection(USUARIO, { enableExtendedGiftInfo: true, processInitialData: false });
  let reintentando = false;
  const reintentar = texto => {
    if (reintentando) return;
    reintentando = true;
    avisar(texto);
    setTimeout(escuchar, 60000);
  };
  tiktok.on(WebcastEvent.GIFT, d => {
    const info = d.giftDetails || d.gift || {};
    const extra = d.extendedGiftInfo || {};
    const tipo = info.giftType ?? info.type ?? extra.type;
    if (tipo === 1 && !d.repeatEnd) return; // espera a que termine la racha
    const monedas = info.diamondCount || extra.diamond_count || d.diamondCount;
    if (monedas) enviar({ t: 'regalo', ...persona(d), monedas, veces: d.repeatCount || 1 });
  });
  tiktok.on(WebcastEvent.CHAT, d => enviar({ t: 'chat', ...persona(d), texto: d.comment || d.content || '' }));
  tiktok.on(WebcastEvent.LIKE, d => enviar({ t: 'likes', ...persona(d), n: d.likeCount || d.count || 1 }));
  tiktok.on('disconnected', () => reintentar('Se cortó la conexión, reintentando'));
  tiktok.on('error', e => console.error(e?.info || e?.message || e));
  tiktok.connect()
    .then(() => avisar('Conectado al LIVE de @' + USUARIO))
    .catch(e => { console.error(e.message); reintentar('Esperando tu LIVE (reintenta cada minuto)'); });
}

servidor.listen(process.env.PORT || 3000, () => {
  if (USUARIO) escuchar();
  else avisar('Falta configurar TIKTOK_USER en el servidor');
});
