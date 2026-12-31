import fs from 'fs';
import http from 'http';
import https from 'https';
import type { Socket } from 'net';

export interface TlsFiles { cert: Buffer; key: Buffer }

/** תעודה מהסביבה. בלי שני המשתנים השרת נשאר HTTP; משתנה אחד בלבד הוא טעות, ולא נופלים בשקט לחיבור לא מוצפן. */
export function tlsFromEnv(env: NodeJS.ProcessEnv): TlsFiles | null {
  const cert = env.TLS_CERT_FILE, key = env.TLS_KEY_FILE;
  if (!cert && !key) return null;
  if (!cert || !key) throw new Error('להפעלת HTTPS צריך להגדיר גם TLS_CERT_FILE וגם TLS_KEY_FILE.');
  return { cert: fs.readFileSync(cert), key: fs.readFileSync(key) };
}

const HOST = /^[a-z0-9.-]+(:\d{1,5})?$/i;

/** תשובה לפנייה לא מוצפנת: דפים מופנים ל-HTTPS, ופניות API נדחות (הן כבר נשלחו גלויות, ואין להמשיך כך). */
function plainHandler(req: http.IncomingMessage, res: http.ServerResponse) {
  const host = req.headers.host ?? '', url = req.url ?? '';
  const page = (req.method === 'GET' || req.method === 'HEAD') && url.startsWith('/') && !/^\/(api|socket\.io)(\/|\?|$)/.test(url);
  res.setHeader('Connection', 'close');
  res.setHeader('Cache-Control', 'no-store');
  if (page && HOST.test(host)) return void res.writeHead(302, { Location: `https://${host}${url}` }).end();
  res.writeHead(426, { 'Content-Type': 'application/json; charset=utf-8', Upgrade: 'TLS/1.2' })
    .end(JSON.stringify({ error: 'המערכת עובדת רק בחיבור מוצפן. יש לרענן את הדף ולהיכנס בכתובת שמתחילה ב-https.' }));
}

/**
 * שרת HTTPS שמזהה באותו פורט גם פנייה לא מוצפנת, כדי שכתובות http ישנות יופנו ולא ייכשלו.
 * הבית הראשון של חיבור TLS הוא תמיד 0x16 (handshake).
 */
export function createTlsServer(app: http.RequestListener, tls: TlsFiles): https.Server {
  const server = https.createServer({ ...tls, minVersion: 'TLSv1.2' }, app);
  const plain = http.createServer(plainHandler);
  const secure = server.listeners('connection') as ((s: Socket) => void)[];
  server.removeAllListeners('connection');
  server.on('connection', (socket: Socket) => {
    const drop = () => socket.destroy();
    socket.on('error', drop);
    socket.setTimeout(30_000, drop);
    socket.once('readable', () => {
      const first = socket.read(1) as Buffer | null;
      if (!first) return drop();
      socket.unshift(first);
      if (first[0] !== 0x16) return void plain.emit('connection', socket);
      socket.setTimeout(0);
      socket.off('timeout', drop);
      for (const fn of secure) fn.call(server, socket);
    });
  });
  return server;
}
