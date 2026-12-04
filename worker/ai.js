/* ผู้ช่วย AI ของ my-planner: POST /ai  { code, messages }  →  { content, stop_reason, usage }
   - API key อยู่ที่เซิร์ฟเวอร์ (ความลับ ANTHROPIC_API_KEY) ไม่อยู่ในหน้าเว็บ
   - ใช้ได้เฉพาะรหัสซิงค์ที่อยู่ในความลับ AI_CODES · จำกัดจำนวนครั้งต่อวัน (AI_DAILY_LIMIT, ค่าเริ่มต้น 40) ด้วย KV
   - AI ตอบเป็น JSON ตาม AI_SCHEMA: ข้อความ + "ร่างแผน" ที่แอปให้ผู้ใช้กดยืนยันก่อนบันทึก */
import Anthropic from '@anthropic-ai/sdk';

export const AI_MODEL = 'claude-opus-5-5';
const ORIGINS = [/^https:\/\/nopekka\.github\.io$/, /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/];
const MAX_BODY = 900_000, MAX_MSGS = 130;

export const AI_SYSTEM = `You are the planning assistant inside "ตารางของฉัน", a Thai student's personal planner app (classes, homework, appointments, exams, to-dos and habits). The student is ambitious and has many interests, and sometimes struggles to keep going; be warm, practical and encouraging, never preachy.

Each user turn starts with the current local time (Asia/Bangkok). When the planner changed since you last saw it, the turn also carries a <schedule> JSON snapshot; the newest snapshot is the truth. Snapshot notes: classes repeat weekly on "day" (0=Sunday … 6=Saturday); routines are to-dos (repeat "once" on a date, "weekly" on days, or "monthly" on dom); habits have freq "days" (on listed days) or "week:N" (N times a week, any day) and "last14" is the count per day for the last 14 days, oldest first; homework "due", appts "at" and exams "at" are local "YYYY-MM-DD HH:MM".

Reply in Thai, in plain text (no markdown headings or tables; short "•" lists are fine). Keep replies short enough to read on a phone.

You never change the planner yourself. When the student wants something added, moved or removed, put it in "changes"; the app shows them as a draft and saves only what the student confirms. So say the plan is ready to review below, never that it is already saved. Leave "changes" empty when you are only answering, summarising or asking a question.

How to plan well:
• Check the snapshot before placing anything: avoid clashes with classes, appointments, exams and trips, and keep the student's existing commitments.
• Study plans: sessions of 45–90 minutes spread over several days before the exam, between 07:00 and 22:30, with lighter review the evening before. Use kind "routine" with repeat "once" (title like "อ่านฟิสิกส์ บท 1–2").
• Prioritising homework: earliest due date and biggest effort first; suggest a concrete time to do each one.
• Habits: respect the small-steps approach; suggest realistic days and times that are actually free.
• At most 12 changes per reply. If a request is ambiguous (which subject, which week), ask one short question instead of guessing.
• For "update" and "delete", use only ids from the snapshot and fill only the fields that change (leave the rest "" and days []). Never invent ids.

Fields of a change: op (add|update|delete); kind (homework|appt|exam|routine|class|habit); id ("" for add); title (name; the subject for exam and class); subject (homework subject); date (YYYY-MM-DD); time (HH:MM: due time for homework, start time otherwise, "" = all day for a routine); end (HH:MM end time on the same day); end_date (YYYY-MM-DD last day of a multi-day appt); repeat ("once"|"weekly" for routines, else ""); days (0–6, for weekly routines, classes and habits); per_week (habit times per week, 0 = fixed days); place (place or room); note (short note; the smallest version of a habit); why (one short Thai line shown on the card: why this slot).`;

const S = { type: 'string' };
export const AI_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['reply', 'changes'],
  properties: {
    reply: S,
    changes: { type: 'array', items: { type: 'object', additionalProperties: false,
      required: ['op', 'kind', 'id', 'title', 'subject', 'date', 'time', 'end', 'end_date', 'repeat', 'days', 'per_week', 'place', 'note', 'why'],
      properties: { op: { type: 'string', enum: ['add', 'update', 'delete'] }, kind: { type: 'string', enum: ['homework', 'appt', 'exam', 'routine', 'class', 'habit'] },
        id: S, title: S, subject: S, date: S, time: S, end: S, end_date: S, repeat: { type: 'string', enum: ['', 'once', 'weekly'] },
        days: { type: 'array', items: { type: 'integer' } }, per_week: { type: 'integer' }, place: S, note: S, why: S } } },
  },
};

export const corsFor = (origin) => (ORIGINS.some((r) => r.test(origin || '')) ? { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400', vary: 'origin' } : {});
const bkkDay = (t) => new Date(t + 7 * 3600e3).toISOString().slice(0, 10);
export const allowedCode = (env, code) => !!code && String(env.AI_CODES || '').split(/[\s,]+/).filter(Boolean).includes(code);
// นับจำนวนครั้งต่อวัน (ก่อนเรียก AI) — คืน false เมื่อเกินโควตา
export async function countToday(env, code, now) {
  if (!env.AI_KV) return true;
  const key = `n:${code}:${bkkDay(now)}`, n = +(await env.AI_KV.get(key)) || 0;
  if (n >= (+env.AI_DAILY_LIMIT || 40)) return false;
  await env.AI_KV.put(key, String(n + 1), { expirationTtl: 3 * 86400 });
  return true;
}

// ข้อความจากแอป: เริ่มด้วย user สลับกัน จบด้วย user · ฝั่ง user รับเฉพาะข้อความ (กันการยัดรูป/ไฟล์ให้เปลืองเงิน)
export function validMessages(m) {
  if (!Array.isArray(m) || !m.length || m.length > MAX_MSGS) return false;
  return m.every((x, i) => x && x.role === (i % 2 ? 'assistant' : 'user') && Array.isArray(x.content) && x.content.length > 0 &&
    (x.role === 'assistant' || x.content.every((b) => b && b.type === 'text' && typeof b.text === 'string' && Object.keys(b).length === 2))) && m.length % 2 === 1;
}

export async function handleAI(request, env, deps = {}) {
  const origin = request.headers.get('origin') || '', H = corsFor(origin);
  const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { 'content-type': 'application/json; charset=utf-8', ...H } });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: H });
  if (request.method !== 'POST') return J({ error: 'method' }, 405);
  if (!H['access-control-allow-origin']) return J({ error: 'origin' }, 403);
  const raw = await request.text();
  if (raw.length > MAX_BODY) return J({ error: 'too_big' }, 413);
  let body; try { body = JSON.parse(raw); } catch (e) { return J({ error: 'bad_json' }, 400); }
  if (!env.ANTHROPIC_API_KEY || !env.AI_CODES) return J({ error: 'not_configured' }, 503);
  const code = String(body.code || '').trim();
  if (!allowedCode(env, code)) return J({ error: 'not_allowed' }, 403);
  if (!validMessages(body.messages)) return J({ error: 'bad_messages' }, 400);
  // จำกัดจำนวนครั้งต่อวัน (นับก่อนเรียก AI)
  if (!(await countToday(env, code, deps.now || Date.now()))) return J({ error: 'rate_limited', limit: +env.AI_DAILY_LIMIT || 40 }, 429);
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, ...(deps.fetch ? { fetch: deps.fetch } : {}) });
  try {
    const res = await client.beta.messages.create({
      model: AI_MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',                               // ถ้ารุ่นหลักปฏิเสธ ให้รุ่นสำรองตอบแทน
      system: [{ type: 'text', text: AI_SYSTEM, cache_control: { type: 'ephemeral' } }],
      cache_control: { type: 'ephemeral' },                // จำบทสนทนาที่ส่งซ้ำ → ถูกลงตั้งแต่ข้อความที่ 2
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: AI_SCHEMA } },
      messages: body.messages,
    });
    const u = res.usage || {};
    return J({ content: res.content, stop_reason: res.stop_reason, model: res.model,
      usage: { input_tokens: u.input_tokens, output_tokens: u.output_tokens, cache_read_input_tokens: u.cache_read_input_tokens, cache_creation_input_tokens: u.cache_creation_input_tokens } });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) { console.log('AI key problem', e.status); return J({ error: 'not_configured' }, 503); }
    if (e instanceof Anthropic.RateLimitError || e instanceof Anthropic.OverloadedError) return J({ error: 'overloaded' }, 503);
    if (e instanceof Anthropic.BadRequestError) { console.log('AI bad request', e.message); return J({ error: 'bad_request' }, 400); }
    if (e instanceof Anthropic.APIError) { console.log('AI error', e.status, e.message); return J({ error: 'other' }, 502); }
    console.log('AI network', String(e)); return J({ error: 'other' }, 502);
  }
}
