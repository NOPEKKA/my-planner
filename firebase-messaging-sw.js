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
  const n = payload.notification || {};
  self.registration.showNotification(n.title || 'ตารางของฉัน', {
    body: n.body || '',
    tag: (payload.data && payload.data.tag) || 'planner',
    data: payload.data || {},
  });
});

// แตะ notification แล้วเปิดแอป
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(clients.matchAll({ type: 'window' }).then((list) => {
    for (const c of list) { if ('focus' in c) return c.focus(); }
    if (clients.openWindow) return clients.openWindow('./');
  }));
});

/* =====================================================================
   ออฟไลน์: เก็บหน้าแอป + Firebase SDK + ฟอนต์ไว้ในเครื่อง → เปิดแอปได้แม้ไม่มีเน็ต
   (ข้อมูลของคุณเก็บแยกอยู่แล้ว: localStorage / Firestore cache — ไฟล์นี้ดูแลแค่ "ตัวแอป")
   - หน้าแอป: ลองโหลดจากเน็ตก่อน (ได้เวอร์ชันใหม่เสมอ) ถ้าเน็ตไม่มี/ช้าเกิน 4 วิ ใช้ตัวที่เก็บไว้
   - Firebase SDK + ฟอนต์: ใช้ตัวที่เก็บไว้ก่อน
   - Firestore / API อื่น: ไม่แตะ ปล่อยผ่านตามปกติ
   เปลี่ยนเลข VERSION เมื่อต้องการให้ทุกเครื่องล้างของที่เก็บไว้ */
const VERSION = 'v1';
const SHELL = 'planner-shell-' + VERSION, FONTS = 'planner-fonts-' + VERSION;
const PAGE = new URL('index.html', self.registration.scope).href;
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
  // no-cache = ถามเซิร์ฟเวอร์ทุกครั้งว่ามีเวอร์ชันใหม่ไหม (ไม่ใช้ของใน HTTP cache 10 นาทีของ GitHub Pages) → เปิดแอปแล้วได้ตัวใหม่ทันทีหลัง deploy
  const net = fetch(new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' })).then((res) => { if (isPage && res.ok) cache.put(PAGE, res.clone()); return res; });
  net.catch(() => {});                                                   // กันเตือน unhandled ตอนออฟไลน์
  const first = await Promise.race([net, new Promise((r) => setTimeout(() => r(null), 4000))]).catch(() => null);
  if (first) return first;
  const hit = await cache.match(PAGE, MATCH);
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
