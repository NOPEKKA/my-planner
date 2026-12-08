/* Firestore REST (ใช้ service account) — อ่าน/เขียนเอกสารแบบมีชนิด ↔ ค่าปกติ */

export const codeOf = (name) => decodeURIComponent(name.split('/spaces/')[1].split('/')[0]);
export const spacePath = (base, code) => `${base}/spaces/${encodeURIComponent(code)}`;

// คำค้นทั้งกลุ่ม (ทุกบัญชี) — ไม่ใส่เงื่อนไข จึงไม่ต้องสร้าง index เพิ่ม
export async function queryGroup(base, coll, H, f) {
  const r = await f(`${base}:runQuery`, { method: 'POST', headers: H, body: JSON.stringify({ structuredQuery: { from: [{ collectionId: coll, allDescendants: true }], limit: 1000 } }) });
  if (!r.ok) throw new Error(`อ่าน ${coll} ไม่สำเร็จ: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return (await r.json()).filter((x) => x.document).map((x) => x.document);
}

// อ่านทั้งคอลเลกชันของบัญชีเดียว → [{ id, ...ข้อมูล }]
export async function listColl(path, coll, H, f) {
  const out = []; let tok = '';
  for (let page = 0; page < 5; page++) {
    const r = await f(`${path}/${coll}?pageSize=1000${tok ? '&pageToken=' + encodeURIComponent(tok) : ''}`, { headers: H });
    if (r.status === 404) return out;
    if (!r.ok) throw new Error(`อ่าน ${coll} ไม่สำเร็จ: ${r.status} ${(await r.text()).slice(0, 200)}`);
    const j = await r.json();
    for (const d of j.documents || []) out.push({ id: decodeURIComponent(d.name.slice(d.name.lastIndexOf('/') + 1)), ...decodeDoc(d) });
    if (!j.nextPageToken) break; tok = j.nextPageToken;
  }
  return out;
}

// อ่านเอกสารเดียว → ค่าปกติ (ไม่มี = null)
export async function getDoc(url, H, f) {
  const r = await f(url, { headers: H });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`อ่าน ${url.split('/documents/')[1]} ไม่สำเร็จ: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return decodeDoc(await r.json());
}

// เขียนทับทั้งเอกสาร (ไม่มี = สร้างใหม่)
export async function putDoc(url, obj, H, f) {
  const r = await f(url, { method: 'PATCH', headers: H, body: JSON.stringify({ fields: encodeFields(obj) }) });
  if (!r.ok) throw new Error(`เขียน ${url.split('/documents/')[1]} ไม่สำเร็จ: ${r.status} ${(await r.text()).slice(0, 200)}`);
}

export function decodeDoc(d) { const o = {}; for (const [k, v] of Object.entries((d && d.fields) || {})) o[k] = val(v); return o; }
function val(v) {
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return Date.parse(v.timestampValue);
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(val);
  if ('mapValue' in v) return decodeDoc(v.mapValue);
  return null;
}
export function encodeFields(o) { const out = {}; for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = enc(v); return out; }
function enc(v) {
  if (v === null) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(enc) } };
  if (typeof v === 'object') return { mapValue: { fields: encodeFields(v) } };
  return { stringValue: String(v) };
}
