import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import http from 'http';
import https from 'https';
import net from 'net';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import express from 'express';
import request from 'supertest';
import { Server } from 'socket.io';
import { DB } from '../src/db';
import { createApp } from '../src/app';
import { seedIfEmpty } from '../src/seed';
import { createTlsServer, tlsFromEnv } from '../src/tls';

let dir: string, server: https.Server, port: number, io: Server;
const env = () => ({ TLS_CERT_FILE: path.join(dir, 'c.pem'), TLS_KEY_FILE: path.join(dir, 'k.pem') });

type Res = { status: number; headers: http.IncomingHttpHeaders; body: string };
const call = (mod: typeof http | typeof https, opts: https.RequestOptions, body?: Buffer) => new Promise<Res>((resolve, reject) => {
  const r = mod.request({ host: '127.0.0.1', port, rejectUnauthorized: false, agent: false, ...opts }, res => {
    let b = ''; res.on('data', d => { b += d; }); res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: b }));
  });
  r.on('error', reject); r.end(body);
});

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-tls-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '//CN=localhost'.slice(process.platform === 'win32' ? 0 : 1),
    '-keyout', env().TLS_KEY_FILE, '-out', env().TLS_CERT_FILE], { stdio: 'pipe' });
  const app = express();
  app.get('/ip', (req, res) => { res.json({ ip: req.ip, secure: req.secure }); });
  app.post('/size', (req, res) => { let n = 0; req.on('data', d => { n += d.length; }); req.on('end', () => res.json({ n })); });
  server = createTlsServer(app, tlsFromEnv(env())!);
  io = new Server(server);
  await new Promise<void>(r => server.listen(0, r));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => { await io.close(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('הגדרת התעודה', () => {
  it('בלי משתנים אין HTTPS, ומשתנה אחד בלבד הוא שגיאה', () => {
    expect(tlsFromEnv({})).toBeNull();
    expect(() => tlsFromEnv({ TLS_CERT_FILE: 'x' })).toThrow(/TLS_KEY_FILE/);
    expect(() => tlsFromEnv({ TLS_KEY_FILE: 'x' })).toThrow(/TLS_CERT_FILE/);
  });
});

describe('פורט אחד: HTTPS והפניה מ-HTTP', () => {
  it('HTTPS עובד, מסומן מאובטח ושומר את כתובת הלקוח', async () => {
    const b = JSON.parse((await call(https, { path: '/ip' })).body);
    expect(b.secure).toBe(true); expect(b.ip).toContain('127.0.0.1');
  });
  it('העלאה גדולה מגיעה שלמה', async () => {
    const n = 12 * 1024 * 1024;
    expect(JSON.parse((await call(https, { path: '/size', method: 'POST' }, Buffer.alloc(n, 7))).body).n).toBe(n);
  });
  it('דף ב-http מופנה לאותה כתובת ב-https, כולל פרמטרים', async () => {
    const r = await call(http, { path: '/client?x=1&y=a%20b', headers: { host: `192.168.1.5:${port}` } });
    expect(r.status).toBe(302); expect(r.headers.location).toBe(`https://192.168.1.5:${port}/client?x=1&y=a%20b`);
  });
  it('API ב-http נדחה ולא מגיע לאפליקציה', async () => {
    for (const o of [{ path: '/api/me' }, { path: '/api/auth/login', method: 'POST' }, { path: '/size', method: 'POST' }, { path: '/socket.io/?EIO=4' }]) {
      const r = await call(http, o); expect(r.status).toBe(426); expect(r.headers.location).toBeUndefined();
    }
  });
  it('Host לא תקין לא נכנס להפניה', async () => {
    expect((await call(http, { path: '/', headers: { host: 'evil.com/x@y' } })).status).toBe(426);
  });
  it('Socket.IO ו-WebSocket עובדים מעל HTTPS', async () => {
    expect((await call(https, { path: '/socket.io/?EIO=4&transport=polling' })).body).toContain('websocket');
    const status = await new Promise<number>((resolve, reject) => {
      const r = https.get({ host: '127.0.0.1', port, path: '/socket.io/?EIO=4&transport=websocket', rejectUnauthorized: false, agent: false,
        headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': Buffer.alloc(16).toString('base64') } });
      r.on('upgrade', (res, s) => { s.destroy(); resolve(res.statusCode!); }); r.on('response', res => resolve(res.statusCode!)); r.on('error', reject);
    });
    expect(status).toBe(101);
  });
  it('חיבור שנסגר או שולח זבל לא מפיל את השרת', async () => {
    for (const data of ['', '\x16garbage', '\x00\x01']) await new Promise<void>(r => {
      const s = net.connect(port, '127.0.0.1', () => s.end(Buffer.from(data, 'latin1'))); s.on('error', () => {}); s.resume(); s.on('close', () => r());
    });
    expect((await call(https, { path: '/ip' })).status).toBe(200);
  });
});

describe('עוגיית ההתחברות', () => {
  it('מסומנת Secure כשיש HTTPS, גם בלי production', async () => {
    for (const secureCookies of [true, false]) {
      const db = await DB.open(null);
      const u = seedIfEmpty(db, { demo: false })!;
      const r = await request(createApp({ db, jwtSecret: 's', secureCookies })).post('/api/auth/login').send({ email: u.email, password: u.password }).expect(200);
      expect(/;\s*Secure/i.test(String(r.headers['set-cookie']))).toBe(secureCookies);
    }
  });
});
