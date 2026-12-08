/* เซิร์ฟเวอร์ของ my-planner (Cloudflare Worker) — ทำงานทุกนาที
   ปลุกตอนปิดแอป:
   1) อ่าน "แผนปลุก" ที่แอปเขียนไว้: spaces/{code}/_alarmplan/plan  { items: [{ at, key, id, type, title, body, tokens[] }] }
   2) รายการที่ถึงเวลาในนาทีนี้ → ส่ง push (Firebase Cloud Messaging) ไปเฉพาะเครื่องที่เลือกให้ปลุก
   3) ปุ่ม "เลื่อน 5 นาที" บนแจ้งเตือน เขียนไว้ที่ spaces/{code}/_alarmsnooze → ถึงเวลาก็ส่งอีกครั้งแล้วลบทิ้ง
   4) บันทึกเวลาทำงานล่าสุด (lastRun) ทุก 10 นาที → แอปโชว์ว่า "เซิร์ฟเวอร์ปลุกทำงานอยู่"
   ข้อความที่ AI ทักมาเอง (เช้า/เย็น/คืนวันอาทิตย์): nudge.js — ทำพร้อมกันกับปลุก (ปลุกไม่ต้องรอ)
   ผู้ช่วย AI (แชท): POST /ai → ai.js · ลองให้ทักตอนนี้: POST /ai/nudge
   ตัวเชื่อมให้แอป Claude (มือถือ/เว็บ) อ่าน+บันทึกตาราง: /mcp/<กุญแจ> → mcp.js
   ความลับที่ต้องตั้ง: FCM_SERVICE_ACCOUNT = ไฟล์ service account JSON ของ Firebase (ดู README.md) */

import { handleAI, corsFor, allowedCode, countToday } from './ai.js';
import { runNudges, sendNudge, pcFresh } from './nudge.js';
import { queryGroup, decodeDoc, codeOf, spacePath } from './firestore.js';
import { handleMcp, handleMcpLink } from './mcp.js';
export { decodeDoc };

export default {
  async scheduled(event, env, ctx) { ctx.waitUntil(run(env, event.scheduledTime)); },
  async fetch(request, env) {
    const p = new URL(request.url).pathname;
    if (p === '/ai') return handleAI(request, env);                // ผู้ช่วย AI (ดู ai.js)
    if (p === '/ai/nudge') return handleNudgeTest(request, env);   // ปุ่ม "ลองให้ทักตอนนี้" ในแอป
    if (p === '/mcp/link') return handleMcpLink(request, env);     // แอปขอ/ยกเลิกลิงก์สำหรับแอป Claude
    if (p.startsWith('/mcp/')) return handleMcp(request, env, p.slice(5), { context: () => context(env, Date.now(), fetch), now: () => Date.now() });
    return new Response('planner server: ok', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
  },
};

async function context(env, when, f) {
  const sa = JSON.parse(String(env.FCM_SERVICE_ACCOUNT).replace(/^﻿/, '').trim());   // กันอักขระ BOM ที่ PowerShell ใส่หน้าไฟล์
  const token = await googleToken(sa, f, when);
  return { sa, f, base: `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents`, H: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } };
}

export async function run(env, when = Date.now(), deps = {}) {
  const f = deps.fetch || fetch;
  if (!env.FCM_SERVICE_ACCOUNT) { console.log('ยังไม่ได้ตั้งความลับ FCM_SERVICE_ACCOUNT'); return { spaces: 0, sent: 0, failed: 0, removedTokens: 0 }; }
  const ctx = { ...(await context(env, when, f)), aiFetch: deps.aiFetch, pcWait: deps.pcWait };
  const [a, n] = await Promise.allSettled([runAlarms(ctx, when), runNudges(env, when, ctx)]);
  if (a.status === 'rejected') throw a.reason;
  const report = a.value;
  if (n.status === 'fulfilled') report.nudges = n.value; else { console.log('nudges', String(n.reason)); report.nudgeError = String(n.reason).slice(0, 200); }
  return report;
}

async function runAlarms({ sa, base, H, f }, when) {
  const lo = Math.floor(when / 60000) * 60000, hi = lo + 59999;   // ส่งรายการที่ at อยู่ในนาทีนี้
  const report = { spaces: 0, sent: 0, failed: 0, removedTokens: 0 };
  // อ่านแผนทุกบัญชี + คำขอเลื่อนทั้งหมด ด้วยคำค้น 2 ครั้ง (แพ็กเกจฟรีส่งคำขอออกได้ 50 ครั้งต่อรอบ — ไม่ขึ้นกับจำนวนบัญชี)
  const plans = await queryGroup(base, '_alarmplan', H, f), snzAll = await queryGroup(base, '_alarmsnooze', H, f);
  const codes = new Set([...plans, ...snzAll].map((d) => codeOf(d.name)));
  for (const code of codes) {
    const path = spacePath(base, code);
    const pd = plans.find((d) => codeOf(d.name) === code && d.name.endsWith('/_alarmplan/plan'));
    const plan = pd ? decodeDoc(pd) : null;
    const snz = snzAll.filter((d) => codeOf(d.name) === code).map((d) => ({ name: d.name, ...decodeDoc(d) }));
    if (!plan && !snz.length) continue;
    report.spaces++;
    const due = (plan && Array.isArray(plan.items) ? plan.items : []).filter((i) => +i.at >= lo && +i.at <= hi);
    const dead = new Set();
    const push = async (tok, i) => {
      const data = { kind: 'alarm', key: String(i.key || ''), id: String(i.id || ''), type: String(i.type || ''), title: String(i.title || 'ถึงเวลาแล้ว'),
        body: String(i.body || ''), at: String(i.at || when), code, tok };
      const r = await f(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, { method: 'POST', headers: H,
        body: JSON.stringify({ message: { token: tok, data, webpush: { headers: { Urgency: 'high', TTL: '600' } } } }) });
      if (r.ok) { report.sent++; return; }
      report.failed++;
      const t = await r.text();
      if (r.status === 404 || /UNREGISTERED|registration-token-not-registered/.test(t)) dead.add(tok);
    };
    for (const i of due) for (const tok of (i.tokens || [])) if (!dead.has(tok)) await push(tok, i);
    for (const s2 of snz) {
      if (+s2.at > hi) continue;
      if (+s2.at >= hi - 6 * 3600e3 && s2.token) await push(s2.token, s2);   // เก่ากว่า 6 ชม. = ทิ้ง
      await f(`https://firestore.googleapis.com/v1/${s2.name}`, { method: 'DELETE', headers: H });
    }
    for (const tok of dead) { await f(`${path}/_pushtokens/${encodeURIComponent(tok)}`, { method: 'DELETE', headers: H }); report.removedTokens++; }
    if (plan && (new Date(when).getUTCMinutes() % 10 === 0 || due.length)) {
      await f(`${path}/_alarmplan/plan?updateMask.fieldPaths=lastRun`, { method: 'PATCH', headers: H, body: JSON.stringify({ fields: { lastRun: { integerValue: String(when) } } }) });
    }
  }
  return report;
}

/* ---------- ลองให้ AI ทักตอนนี้ (จากหน้าตั้งค่าในแอป) ---------- */
export async function handleNudgeTest(request, env, deps = {}) {
  const H0 = corsFor(request.headers.get('origin') || '');
  const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { 'content-type': 'application/json; charset=utf-8', ...H0 } });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: H0 });
  if (request.method !== 'POST') return J({ error: 'method' }, 405);
  if (!H0['access-control-allow-origin']) return J({ error: 'origin' }, 403);
  let body; try { body = JSON.parse((await request.text()).slice(0, 2000)); } catch (e) { return J({ error: 'bad_json' }, 400); }
  if (!env.FCM_SERVICE_ACCOUNT) return J({ error: 'not_configured' }, 503);
  const code = String(body.code || '').trim();
  if (!code) return J({ error: 'not_allowed' }, 403);
  const now = deps.now || Date.now();
  try {
    const ctx = { ...(await context(env, now, deps.fetch || fetch)), aiFetch: deps.aiFetch, pcWait: deps.pcWait };
    // ใช้ได้เมื่อรหัสอยู่ใน AI_CODES (มี API key) หรือคอมที่จับคู่กับรหัสนี้เปิดอยู่ (AI ฟรีผ่านคอม)
    if (!allowedCode(env, code) && !(await pcFresh(spacePath(ctx.base, code), ctx.H, ctx.f, now))) return J({ error: env.AI_CODES ? 'not_allowed' : 'pc_off' }, 403);
    if (!(await countToday(env, code, now))) return J({ error: 'rate_limited' }, 429);
    return J({ ok: true, ...(await sendNudge(env, ctx, code, 'test', now, { test: true })) });
  } catch (e) { console.log('nudge test', String(e).slice(0, 200)); return J({ error: 'other' }, 502); }
}

/* ---------- Google OAuth ด้วย service account (JWT RS256 ผ่าน WebCrypto) ---------- */
let cached = null;
export async function googleToken(sa, f = fetch, now = Date.now()) {
  if (cached && cached.exp - 120e3 > now && cached.email === sa.client_email) return cached.token;
  const iat = Math.floor(now / 1000), enc = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const unsigned = enc({ alg: 'RS256', typ: 'JWT' }) + '.' + enc({ iss: sa.client_email, aud: 'https://oauth2.googleapis.com/token', iat, exp: iat + 3600,
    scope: 'https://www.googleapis.com/auth/firebase.messaging https://www.googleapis.com/auth/datastore' });
  const der = Uint8Array.from(atob(sa.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned)));
  const r = await f('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + unsigned + '.' + b64url(sig) });
  if (!r.ok) throw new Error('ขอ token จาก Google ไม่สำเร็จ: ' + r.status + ' ' + (await r.text()).slice(0, 200));
  const j = await r.json();
  cached = { token: j.access_token, exp: now + (j.expires_in || 3600) * 1000, email: sa.client_email };
  return j.access_token;
}
export function resetTokenCache() { cached = null; }
function b64url(bytes) { let s = ''; bytes.forEach((b) => { s += String.fromCharCode(b); }); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
