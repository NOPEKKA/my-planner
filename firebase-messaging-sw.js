/* Service worker: แจ้งเตือน (Firebase Cloud Messaging) + เปิดแอปได้ตอนออฟไลน์
   ต้องวางไฟล์นี้ไว้ที่ "ราก" ของเว็บ (โฟลเดอร์เดียวกับ index.html)
   เช่น https://nopekka.github.io/my-planner/firebase-messaging-sw.js */

importScripts('https://www.gstatic.com/firebasejs/11.6.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/11.6.0/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: "AIzaSyCBelgwSgNH6GCNTWcexbzIj9M1l5DvUxY",
  authDomain: "weber-schedule.firebaseapp.com",
  projectId: "weber-schedule",
  storageBucket: "weber-schedule.firebasestorage.app",
  messagingSenderId: "790411034540",
  appId: "1:790411034540:web:a6b46e2a2b968ae78c4409"
});

const messaging = firebase.messaging();

// รับข้อความตอนแอป "ปิดอยู่" แล้วแสดงเป็น notification
messaging.onBackgroundMessage((payload) => {
  if (payload.data && (payload.data.kind === 'alarm' || payload.data.kind === 'ai')) return;   // ปลุก / ข้อความ AI: จัดการเองด้านล่าง
  const n = payload.notification || {};
  self.registration.showNotification(n.title || 'ตารางของฉัน', {
    body: n.body || '',
    tag: (payload.data && payload.data.tag) || 'planner',
    data: payload.data || {},
  });
});

// แตะ notification แล้วเปิดแอป (ปลุก: เปิดหน้าปลุก · ปุ่มเลื่อน 5 นาที)
self.addEventListener('notificationclick', (e) => {
  const d = (e.notification && e.notification.data) || {};
  e.notification.close();
  if (d.kind === 'alarm' && e.action === 'snooze') { e.waitUntil(snoozeAlarm(d)); return; }
  if (d.kind === 'ai') { e.waitUntil(openChat()); return; }
  const a = d.kind === 'alarm' ? alarmInfo(d) : null;
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) { if ('focus' in c) { if (a) c.postMessage({ alarm: a }); return c.focus(); } }
    if (clients.openWindow) return clients.openWindow(a ? './?alarm=' + encodeURIComponent(JSON.stringify(a)) : './');
  }));
});

// ===== ปลุกตอนปิดแอป: push แบบ data { kind: 'alarm' } จากเซิร์ฟเวอร์ปลุก (worker/) =====
// แอปเปิดอยู่บนจอ → แอปปลุกเอง (มีเสียงกริ่ง) ไม่เด้งซ้ำ · ไม่ได้เปิด → แจ้งเตือนค้างจนกว่าจะแตะ + สั่น + ปุ่มเลื่อน 5 นาที
self.addEventListener('push', (e) => {
  let p = null; try { p = e.data && e.data.json(); } catch (x) {}
  const d = p && (p.data || p);
  if (d && d.kind === 'ai') { e.waitUntil(showAi(d)); return; }
  if (!d || d.kind !== 'alarm') return;
  e.waitUntil(showAlarm(d));
});
async function showAi(d) {
  const list = await clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (list.some((c) => c.visibilityState === 'visible')) return;   // เปิดแอปอยู่ → แอปขึ้นข้อความเอง
  return self.registration.showNotification(d.title || 'ตารางของฉัน', { body: d.body || '', tag: 'ai-' + (d.id || ''), data: d,
    icon: new URL('icon-192.png', self.registration.scope).href, timestamp: Date.now() });
}
async function openChat() {
  const list = await clients.matchAll({ type: 'window', includeUncontrolled: true });
  const chat = list.find((c) => new URL(c.url).pathname.includes('/ai/'));
  if (chat && 'focus' in chat) return chat.focus();
  if (clients.openWindow) return clients.openWindow(new URL('ai/#planner', self.registration.scope).href);
}
async function showAlarm(d) {
  const list = await clients.matchAll({ type: 'window', includeUncontrolled: true });
  const vis = list.filter((c) => c.visibilityState === 'visible');
  if (vis.length) { vis.forEach((c) => c.postMessage({ alarm: alarmInfo(d) })); return; }
  return self.registration.showNotification('⏰ ' + (d.title || 'ถึงเวลาแล้ว'), {
    body: d.body || '', tag: 'alarm-' + (d.key || d.at || ''), renotify: true, requireInteraction: true,
    vibrate: [700, 250, 700, 250, 700, 250, 700], data: d, timestamp: +d.at || Date.now(),
    actions: [{ action: 'snooze', title: 'เลื่อน 5 นาที' }, { action: 'open', title: 'เปิดแอป' }],
  });
}
const alarmInfo = (d) => ({ title: d.title, body: d.body, at: +d.at, type: d.type, id: d.id, key: d.key });
// เลื่อน 5 นาที: เขียนคำขอไว้ใน _alarmsnooze → เซิร์ฟเวอร์ปลุกส่งอีกครั้ง
async function snoozeAlarm(d) {
  const o = firebase.app().options, at = Date.now() + 5 * 60000, S = (v) => ({ stringValue: String(v || '') });
  const url = `https://firestore.googleapis.com/v1/projects/${o.projectId}/databases/(default)/documents/spaces/${encodeURIComponent(d.code || '')}/_alarmsnooze?key=${o.apiKey}`;
  try {
    await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fields: {
      at: { integerValue: String(at) }, title: S(d.title), body: S('เลื่อนมา 5 นาที · ' + (d.body || '')), key: S(d.key), id: S(d.id), type: S(d.type), token: S(d.tok) } }) });
  } catch (x) {}
}

/* =====================================================================
   ออฟไลน์: เก็บหน้าแอป + Firebase SDK + ฟอนต์ไว้ในเครื่อง → เปิดแอปได้แม้ไม่มีเน็ต
   (ข้อมูลของคุณเก็บแยกอยู่แล้ว: localStorage / Firestore cache — ไฟล์นี้ดูแลแค่ "ตัวแอป")
   - หน้าแอป: ลองโหลดจากเน็ตก่อน (ได้เวอร์ชันใหม่เสมอ) ถ้าเน็ตไม่มี/ช้าเกิน 4 วิ ใช้ตัวที่เก็บไว้
   - Firebase SDK + ฟอนต์: ใช้ตัวที่เก็บไว้ก่อน
   - Firestore / API อื่น: ไม่แตะ ปล่อยผ่านตามปกติ
   เปลี่ยนเลข VERSION เมื่อต้องการให้ทุกเครื่องล้างของที่เก็บไว้ */
const VERSION = 'v4';
const SHELL = 'planner-shell-' + VERSION, FONTS = 'planner-fonts-' + VERSION;
const PAGE = new URL('index.html', self.registration.scope).href;
const AI_PAGE = new URL('ai/index.html', self.registration.scope).href;
const SDK_URLS = [
  'https://www.gstatic.com/firebasejs/11.6.0/firebase-app-compat.js',
  'https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore-compat.js',
  'https://www.gstatic.com/firebasejs/11.6.0/firebase-messaging-compat.js',
];
const FONT_CSS = 'https://fonts.googleapis.com/css2?family=Anuphan:wght@400;500;600;700&family=Mitr:wght@400;500&display=swap';

async function keep(cache, url) {
  try { const r = await fetch(url, { mode: 'cors' }); if (r.ok) { await cache.put(url, r.clone()); return r; } } catch (_) {}
  return null;
}

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const shell = await caches.open(SHELL);
    await shell.add(new Request(PAGE, { cache: 'reload' }));          // หน้าแอป: ต้องสำเร็จ ไม่งั้นไม่ติดตั้ง
    await keep(shell, AI_PAGE);                                         // แอปผู้ช่วย AI (พลาดได้)
    await Promise.all(SDK_URLS.map((u) => keep(shell, u)));            // ที่เหลือ: พลาดได้ ไม่ทำให้ติดตั้งล้ม
    await Promise.all(['manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'].map((f) => keep(shell, new URL(f, self.registration.scope).href)));
    const fonts = await caches.open(FONTS);
    const css = await keep(fonts, FONT_CSS);
    if (css) {
      const text = await css.clone().text();
      const urls = [...new Set([...text.matchAll(/url\((https:[^)]+)\)/g)].map((m) => m[1]))];
      await Promise.all(urls.map((u) => keep(fonts, u)));
    }
  })());
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('planner-') && k !== SHELL && k !== FONTS) await caches.delete(k);
    await self.clients.claim();
  })());
});

const MATCH = { ignoreSearch: true, ignoreVary: true };

async function appShell(req) {
  const cache = await caches.open(SHELL);
  const path = new URL(req.url).pathname;
  const isPage = path.endsWith('/') || path.endsWith('/index.html');
  const KEY = /\/ai\/(index\.html)?$/.test(path) ? AI_PAGE : PAGE;   // /ai/ = แอปผู้ช่วย AI เก็บแยกจากหน้าหลัก
  // no-cache = ถามเซิร์ฟเวอร์ทุกครั้งว่ามีเวอร์ชันใหม่ไหม (ไม่ใช้ของใน HTTP cache 10 นาทีของ GitHub Pages) → เปิดแอปแล้วได้ตัวใหม่ทันทีหลัง deploy
  const net = fetch(new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' })).then((res) => { if (isPage && res.ok) cache.put(KEY, res.clone()); return res; });
  net.catch(() => {});                                                   // กันเตือน unhandled ตอนออฟไลน์
  const first = await Promise.race([net, new Promise((r) => setTimeout(() => r(null), 4000))]).catch(() => null);
  if (first) return first;
  const hit = await cache.match(KEY, MATCH);
  if (hit) return hit;
  return net.catch(() => Response.error());                              // ไม่มีของเก็บไว้ → รอเน็ตต่อ
}
async function cacheFirst(req, name) {
  const cache = await caches.open(name);
  const hit = await cache.match(req, MATCH);
  if (hit) return hit;
  const res = await fetch(req);
  if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone());
  return res;
}
async function staleWhileRevalidate(req, name) {
  const cache = await caches.open(name);
  const hit = await cache.match(req, MATCH);
  const net = fetch(req).then((res) => { if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone()); return res; });
  net.catch(() => {});
  return hit || net;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (req.mode === 'navigate' && url.origin === self.location.origin) return e.respondWith(appShell(req));
  if (url.hostname === 'www.gstatic.com' && url.pathname.startsWith('/firebasejs/')) return e.respondWith(cacheFirst(req, SHELL));
  if (url.hostname === 'fonts.googleapis.com') return e.respondWith(staleWhileRevalidate(req, FONTS));
  if (url.hostname === 'fonts.gstatic.com') return e.respondWith(cacheFirst(req, FONTS));
});
