/* ข้อความที่ผู้ช่วย AI "ทักมาเอง" (แทนแจ้งเตือนการบ้าน/สอบ/นัดแบบเดิม)
   - เช้า (ตั้งเวลาได้ ค่าเริ่ม 07:00): วันนี้มีเรียน/ส่งงาน/นัด/สอบอะไร + สอบที่เหลืออีก 7 หรือ 3 วัน
   - เย็น (ค่าเริ่ม 19:00): พรุ่งนี้ต้องส่งการบ้าน / สอบ / มีนัด (ไม่มีอะไร = ไม่ทัก)
   - คืนวันอาทิตย์ 20:00: สรุปสัปดาห์ + สัปดาห์หน้ามีอะไร
   ตั้งค่าในแอป: spaces/{code}/prefs/ainudge  { kind:'ainudge', on, morning, morningOn, evening, eveningOn, weeklyOn }
   ผล: spaces/{code}/ainudges/{id} (แอปโชว์ในแชท) + push ไปเครื่องที่เปิดแจ้งเตือนไว้
   ข้อความเขียนโดย Claude Haiku เฉพาะรหัสใน AI_CODES (มี API key)
   ไม่มี key แต่คอมที่จับคู่ไว้เปิดอยู่ (DeskLayer → aibridge, ดู _aibridge/beat): เขียนเอกสาร status 'wait' + ข้อเท็จจริง → คอมเขียนข้อความให้ (ready) ภายใน ~50 วิ
   ไม่งั้น/เรียกไม่สำเร็จ ใช้ข้อความสำเร็จรูป (เตือนไม่หายแน่นอน) */
import Anthropic from '@anthropic-ai/sdk';
import { queryGroup, listColl, putDoc, getDoc, codeOf, spacePath, decodeDoc } from './firestore.js';

export const NUDGE_MODEL = 'claude-haiku-5-5';
const BKK = 7 * 3600e3, DAY = 864e5;
const pad = (n) => String(n).padStart(2, '0');
export const bkk = (t) => { const d = new Date(t + BKK); return { ymd: d.toISOString().slice(0, 10), hm: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`, dow: d.getUTCDay() }; };
const addDays = (ymd, n) => new Date(Date.parse(ymd + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const diff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY);
const dowOf = (ymd) => new Date(ymd + 'T00:00:00Z').getUTCDay();
const lymd = (iso) => (iso ? bkk(Date.parse(iso)).ymd : '');
const lhm = (iso) => (iso ? bkk(Date.parse(iso)).hm : '');
const TH_DAY = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'];
const TH_MON = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const dTxt = (ymd) => { const d = new Date(ymd + 'T00:00:00Z'); return `${TH_DAY[d.getUTCDay()]} ${d.getUTCDate()} ${TH_MON[d.getUTCMonth()]}`; };
export const SLOT_NAME = { morning: 'ข้อความเช้า', evening: 'เตือนของพรุ่งนี้', weekly: 'สรุปสัปดาห์', test: 'ข้อความทดลอง' };

// ถึงเวลาทักไหม (เวลาไทย) — วันอาทิตย์ถ้าเย็นกับสรุปตรงกัน รวมเป็นสรุปอันเดียว
export function slotsDue(p, t) {
  if (!p || !p.on) return [];
  const b = bkk(t), out = [];
  if (p.morningOn !== false && b.hm === (p.morning || '07:00')) out.push('morning');
  if (p.eveningOn !== false && b.hm === (p.evening || '19:00')) out.push('evening');
  if (p.weeklyOn !== false && b.dow === 0 && b.hm === '20:00') out.push('weekly');
  return out.includes('weekly') ? out.filter((s) => s !== 'evening') : out;
}

/* ---------- ข้อเท็จจริงจากตาราง (โค้ดเลือกเอง แม่น ไม่ต้องพึ่ง AI) ---------- */
const byTime = (a, b) => String(a.time || a.start || '').localeCompare(String(b.time || b.start || ''));
const todosOn = (rs, ymd) => rs.filter((r) => (r.repeat === 'once' || !r.repeat ? r.date === ymd && !r.done
  : r.repeat === 'weekly' ? (r.days || []).map(Number).includes(dowOf(ymd)) : r.repeat === 'monthly' ? +r.dom === +ymd.slice(8) : false))
  .map((r) => ({ title: r.title, time: r.allDay ? '' : r.time || '' })).sort(byTime);
const classesOn = (cs, ymd) => cs.filter((c) => +c.day === dowOf(ymd)).map((c) => ({ subject: c.subject, start: c.start, end: c.end, room: c.room || '' })).sort(byTime);
const apptsOn = (as, ymd) => as.filter((a) => lymd(a.at) === ymd || (a.endDate && lymd(a.at) < ymd && a.endDate >= ymd))
  .map((a) => ({ title: a.title, time: lymd(a.at) === ymd ? lhm(a.at) : '', place: a.place || '', until: a.endDate || '' })).sort(byTime);
const examsOn = (es, ymd) => es.filter((e) => lymd(e.at) === ymd).map((e) => ({ subject: e.subject, time: lhm(e.at), room: e.room || '' })).sort(byTime);
const hwDue = (hs, ymd) => hs.filter((h) => !h.done && lymd(h.dueAt) === ymd).map((h) => ({ title: h.title, subject: h.subject || '', due: lhm(h.dueAt) })).sort((a, b) => a.due.localeCompare(b.due));

export function buildFacts(slot, data, t) {
  const D = { classes: [], routines: [], homework: [], appts: [], exams: [], habits: [], ...data };
  const b = bkk(t), today = b.ymd, tmr = addDays(today, 1);
  const overdue = D.homework.filter((h) => !h.done && h.dueAt && Date.parse(h.dueAt) < t).map((h) => h.title);
  if (slot === 'morning' || slot === 'test') {
    const cd = D.exams.map((e) => ({ subject: e.subject, date: lymd(e.at), days: diff(today, lymd(e.at)) })).filter((e) => e.days === 7 || e.days === 3).map((e) => ({ ...e, date: dTxt(e.date) }));
    const habits = D.habits.filter((h) => h.active !== false && (h.freq === 'week' || (h.days || []).map(Number).includes(b.dow))).map((h) => h.title);
    return { slot, today: dTxt(today), classes: classesOn(D.classes, today), todos: todosOn(D.routines, today), homework_due_today: hwDue(D.homework, today),
      homework_overdue: overdue, appts: apptsOn(D.appts, today), exams_today: examsOn(D.exams, today), exam_countdown: cd, habits_today: habits.slice(0, 6) };
  }
  if (slot === 'evening') {
    const f = { slot, tomorrow: dTxt(tmr), homework_due_tomorrow: hwDue(D.homework, tmr), exams_tomorrow: examsOn(D.exams, tmr), appts_tomorrow: apptsOn(D.appts, tmr) };
    if (!f.homework_due_tomorrow.length && !f.exams_tomorrow.length && !f.appts_tomorrow.length) return null;   // ไม่มีอะไร = ไม่ทัก
    const first = classesOn(D.classes, tmr)[0]; if (first) f.first_class_tomorrow = first;
    return f;
  }
  if (slot === 'weekly') {
    const days7 = [...Array(7)].map((_, i) => addDays(today, i - 6));
    const habits = D.habits.filter((h) => h.active !== false).map((h) => {
      const wg = h.counted && h.freq === 'week' ? Math.max(1, Math.min(999, +h.weekGoal || +h.perWeek || 7)) : 0;   // นับครั้ง: เป้าเป็นจำนวนต่อสัปดาห์
      const done = wg ? days7.reduce((n, d) => n + (+((h.log || {})[d]) || 0), 0) : days7.filter((d) => +((h.log || {})[d]) > 0).length;
      const target = wg || (h.freq === 'week' ? Math.min(7, +h.perWeek || 3) : days7.filter((d) => (h.days || []).map(Number).includes(dowOf(d))).length);
      return { title: h.title, done, target, unit: wg ? String(h.unit || '').trim() || 'ครั้ง' : 'วัน' };
    });
    const next = (n) => { const lo = addDays(today, 1), hi = addDays(today, n); return (x) => x >= lo && x <= hi; };
    const in7 = next(7), byAt = (k) => (x, y) => String(x[k]).localeCompare(String(y[k]));
    D.exams = [...D.exams].sort(byAt('at')); D.appts = [...D.appts].sort(byAt('at')); D.homework = [...D.homework].sort(byAt('dueAt'));
    return { slot, week: `${dTxt(days7[0])} – ${dTxt(today)}`,
      homework_done: D.homework.filter((h) => h.done && h.doneAt && Date.parse(h.doneAt) >= t - 7 * DAY).length,
      homework_open: D.homework.filter((h) => !h.done).length, homework_overdue: overdue, habits,
      next_week: { exams: D.exams.filter((e) => in7(lymd(e.at))).map((e) => ({ subject: e.subject, date: dTxt(lymd(e.at)), time: lhm(e.at) })),
        homework_due: D.homework.filter((h) => !h.done && in7(lymd(h.dueAt))).map((h) => ({ title: h.title, date: dTxt(lymd(h.dueAt)) })),
        appts: D.appts.filter((a) => in7(lymd(a.at))).map((a) => ({ title: a.title, date: dTxt(lymd(a.at)), time: lhm(a.at) })) },
      tomorrow: { homework_due: hwDue(D.homework, tmr), exams: examsOn(D.exams, tmr), appts: apptsOn(D.appts, tmr) } };
  }
  return null;
}

// ปุ่มตอบเร็วใต้ข้อความ (กดแล้วถาม AI ต่อได้เลย)
export function chipsFor(f) {
  const c = [];
  if (f.slot === 'morning' || f.slot === 'test') {
    if (f.exam_countdown[0]) c.push(`ช่วยวางแผนอ่าน${f.exam_countdown[0].subject}ให้หน่อย`);
    if (f.homework_due_today.length || f.homework_overdue.length) c.push('ช่วยจัดเวลาทำการบ้านวันนี้');
    if (c.length < 2) c.push('วันนี้ว่างตอนไหนบ้าง');
  } else if (f.slot === 'evening') {
    if (f.exams_tomorrow[0]) c.push(`คืนนี้ทวน${f.exams_tomorrow[0].subject}ยังไงดี`);
    if (f.homework_due_tomorrow.length) c.push('ช่วยเรียงลำดับทำการบ้านคืนนี้');
  } else if (f.slot === 'weekly') {
    if (f.next_week.exams[0]) c.push(`วางแผนอ่าน${f.next_week.exams[0].subject}ให้หน่อย`);
    c.push('วางแผนสัปดาห์หน้าให้หน่อย');
  }
  return c.slice(0, 2);
}

// ข้อความสำเร็จรูป (ใช้เมื่อไม่มี AI / AI ล่ม)
const hwLine = (h) => `${h.title}${h.subject ? ' (' + h.subject + ')' : ''}${h.due && h.due !== '23:59' ? ' ก่อน ' + h.due : ''}`;
export function templateText(f) {
  const L = [];
  if (f.slot === 'morning' || f.slot === 'test') {
    L.push(`อรุณสวัสดิ์ ☀️ วัน${f.today}`);
    L.push(f.classes.length ? `• เรียน ${f.classes.length} คาบ เริ่ม ${f.classes[0].start} (${f.classes[0].subject})` : '• วันนี้ไม่มีเรียน');
    f.exams_today.forEach((e) => L.push(`• สอบ${e.subject} ${e.time}${e.room ? ' ห้อง ' + e.room : ''} สู้ๆ!`));
    if (f.homework_due_today.length) L.push(`• ต้องส่งวันนี้: ${f.homework_due_today.map(hwLine).join(', ')}`);
    if (f.homework_overdue.length) L.push(`• ค้างส่ง ${f.homework_overdue.length} ชิ้น: ${f.homework_overdue.slice(0, 3).join(', ')}`);
    f.appts.forEach((a) => L.push(`• นัด ${a.title}${a.time ? ' ' + a.time : ''}${a.place ? ' ที่ ' + a.place : ''}`));
    f.exam_countdown.forEach((e) => L.push(`• สอบ${e.subject}อีก ${e.days} วัน (${e.date})`));
    if (f.todos.length) L.push(`• สิ่งที่ต้องทำ: ${f.todos.slice(0, 3).map((x) => x.title).join(', ')}`);
  } else if (f.slot === 'evening') {
    L.push(`เตือนของพรุ่งนี้ (${f.tomorrow}) 🌙`);
    f.homework_due_tomorrow.forEach((h) => L.push(`• ส่ง ${hwLine(h)}`));
    f.exams_tomorrow.forEach((e) => L.push(`• สอบ${e.subject} ${e.time}${e.room ? ' ห้อง ' + e.room : ''}`));
    f.appts_tomorrow.forEach((a) => L.push(`• นัด ${a.title}${a.time ? ' ' + a.time : ''}${a.place ? ' ที่ ' + a.place : ''}`));
    if (f.exams_tomorrow.length) L.push('คืนนี้ทวนเบาๆ แล้วนอนเร็วนะ');
  } else if (f.slot === 'weekly') {
    L.push(`สรุปสัปดาห์นี้ 📊`);
    L.push(`• การบ้านเสร็จ ${f.homework_done} ชิ้น · ค้าง ${f.homework_open} ชิ้น`);
    f.habits.slice(0, 3).forEach((h) => L.push(`• ${h.title} ${h.done}/${h.target} ${h.unit || 'วัน'}`));
    const n = f.next_week;
    if (n.exams.length || n.homework_due.length || n.appts.length) {
      L.push('สัปดาห์หน้า:');
      n.exams.forEach((e) => L.push(`• สอบ${e.subject} ${e.date}`));
      if (n.homework_due.length) L.push(`• ส่งการบ้าน ${n.homework_due.length} ชิ้น`);
      n.appts.slice(0, 2).forEach((a) => L.push(`• นัด ${a.title} ${a.date}`));
    } else L.push('สัปดาห์หน้ายังโล่ง ✨');
  }
  return L.join('\n');
}

/* ---------- Claude Haiku เขียนข้อความให้เป็นธรรมชาติ (จากข้อเท็จจริงเท่านั้น) ---------- */
export const NUDGE_SYSTEM = `You write ONE short proactive chat message in Thai, sent by the planning assistant of a Thai student's planner app, the way a caring friend texts on a chat app: warm, casual and encouraging (friendly polite endings like นะ / น้า), never preachy or formal.
Use only the facts in the JSON; never invent items, times, rooms or numbers, and do not mention things that are empty. Times are HH:MM.
Format for a phone: one short opening line, then at most 5 short lines starting with "•", then optionally one short line offering help (for example, asking whether they want a study plan). Plain text only: no markdown, no bold, at most 2 emoji.
Message types: morning = what today holds (classes, things due, appointments, exams; exam_countdown = exams 7 or 3 days away); evening = what is due tomorrow; weekly = how this week went (be kind about misses, celebrate wins) and what next week holds.`;

export async function composeAI(env, facts, f) {
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, ...(f ? { fetch: f } : {}) });
  const res = await client.messages.create({
    model: NUDGE_MODEL, max_tokens: 800,
    thinking: { type: 'disabled' }, output_config: { effort: 'low' },   // ข้อความสั้นๆ ไม่ต้องคิดนาน → ถูกและเร็ว
    system: NUDGE_SYSTEM,
    messages: [{ role: 'user', content: `ประเภท: ${facts.slot === 'test' ? 'morning' : facts.slot}\n${JSON.stringify(facts)}` }],
  });
  if (res.stop_reason === 'refusal') return '';
  return res.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim().slice(0, 1200);
}

/* ---------- คอมที่จับคู่ไว้ (ฟรี: ใช้ Claude ที่ล็อกอินบนคอม) ---------- */
export const PC_FRESH = 25 * 60e3;   // คอมเขียน beat ทุก 10 นาที
export async function pcFresh(path, H, f, now) {
  try { const d = await getDoc(`${path}/_aibridge/beat`, H, f); return !!d && d.on !== false && now - (+d.lastSeen || 0) < PC_FRESH; } catch (e) { return false; }
}
// เขียน "รอคอม" แล้วดูทุก step ms (สูงสุด tries ครั้ง) ว่าคอมเขียนข้อความให้หรือยัง · ได้ = ข้อความ, ไม่ได้ = ''
export async function pcCompose(url, doc, facts, H, f, o = {}) {
  await putDoc(url, { ...doc, status: 'wait', facts: JSON.stringify(facts) }, H, f);
  const step = o.step ?? 5000, tries = o.tries ?? 10;
  for (let i = 0; i < tries; i++) {
    await new Promise((r) => setTimeout(r, step));
    const d = await getDoc(url, H, f).catch(() => null);
    if (d && d.status === 'ready' && d.text) return String(d.text).slice(0, 1200);
  }
  return '';
}

export const aiAllowed = (env, code) => !!env.ANTHROPIC_API_KEY && String(env.AI_CODES || '').split(/[\s,]+/).filter(Boolean).includes(code);

/* ---------- ส่ง 1 ข้อความ: อ่านตาราง → เขียนข้อความ → เก็บในแชท → push ---------- */
export async function sendNudge(env, ctx, code, slot, when, { test = false } = {}) {
  const { base, H, f, sa } = ctx;
  const day = bkk(when).ymd, id = test ? `t${when}` : `${slot}_${day}`;
  if (!test && env.AI_KV) {   // กันส่งซ้ำ (cron ซ้ำ/รันพร้อมกัน)
    const k = `nudge:${code}:${id}`;
    if (await env.AI_KV.get(k)) return { id, skipped: 'dup' };
    await env.AI_KV.put(k, '1', { expirationTtl: 3 * 86400 });
  }
  const path = spacePath(base, code), data = {};
  for (const c of ['classes', 'routines', 'homework', 'appts', 'exams', 'habits']) data[c] = await listColl(path, c, H, f);
  const facts = buildFacts(test ? 'test' : slot, data, when);
  if (!facts) return { id, skipped: 'empty' };
  let text = '', by = 'template';
  const doc = { slot: test ? 'test' : slot, ts: when, at: new Date(when).toISOString(), read: false, chips: chipsFor(facts) }, url = `${path}/ainudges/${id}`;
  if (aiAllowed(env, code)) { try { text = await composeAI(env, facts, ctx.aiFetch); if (text) by = 'ai'; } catch (e) { console.log('nudge AI', String(e).slice(0, 200)); } }
  else if (await pcFresh(path, H, f, when)) {
    try { text = await pcCompose(url, { ...doc, text: templateText(facts), by: 'template' }, facts, H, f, ctx.pcWait); if (text) by = 'pc'; } catch (e) { console.log('nudge PC', String(e).slice(0, 200)); }
  }
  if (!text) text = templateText(facts);
  await putDoc(url, { text, ...doc, by, status: 'sent' }, H, f);
  // push ไปทุกเครื่องที่เปิดแจ้งเตือน (ยกเว้นเครื่องที่ปิด "ข้อความจาก AI")
  let sent = 0;
  const toks = (await listColl(path, '_pushtokens', H, f)).filter((d) => d.ai !== false).map((d) => d.id);
  for (const tok of toks) {
    const r = await f(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, { method: 'POST', headers: H, body: JSON.stringify({ message: { token: tok,
      data: { kind: 'ai', id, slot: test ? 'test' : slot, title: 'ตารางของฉัน · ' + SLOT_NAME[test ? 'test' : slot], body: text.slice(0, 200), code },
      webpush: { headers: { Urgency: 'normal', TTL: String(6 * 3600) } } } }) });
    if (r.ok) { sent++; continue; }
    const t = await r.text();
    if (r.status === 404 || /UNREGISTERED|registration-token-not-registered/.test(t)) await f(`${path}/_pushtokens/${encodeURIComponent(tok)}`, { method: 'DELETE', headers: H });
  }
  if (slot === 'weekly') {   // เก็บข้อความย้อนหลังแค่ 45 วัน
    for (const n of await listColl(path, 'ainudges', H, f)) if (+n.ts < when - 45 * DAY) await f(`${path}/ainudges/${encodeURIComponent(n.id)}`, { method: 'DELETE', headers: H });
  }
  return { id, by, sent, devices: toks.length };
}

// ทุกครึ่งชั่วโมง: หาบัญชีที่เปิด "ให้ AI ทักมา" (คำค้นเดียวทุกบัญชี) แล้วส่งตามเวลาที่ตั้ง
export async function runNudges(env, when, ctx) {
  if (new Date(when).getUTCMinutes() % 30 !== 0) return { checked: 0, sent: [] };
  const docs = (await queryGroup(ctx.base, 'prefs', ctx.H, ctx.f)).filter((d) => d.name.endsWith('/prefs/ainudge'));
  const sent = [];
  for (const d of docs) {
    const code = codeOf(d.name);
    for (const slot of slotsDue(decodeDoc(d), when)) {
      try { sent.push({ code, slot, ...(await sendNudge(env, ctx, code, slot, when)) }); }
      catch (e) { console.log('nudge', code, slot, String(e).slice(0, 200)); sent.push({ code, slot, error: String(e).slice(0, 120) }); }
    }
  }
  return { checked: docs.length, sent };
}
