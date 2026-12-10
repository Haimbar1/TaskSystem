import jwt from 'jsonwebtoken';
import { pool } from './db.js';

// Each business's WhatsApp Business details (token, Phone Number ID, WABA ID) live encrypted in the
// portal's vault (portal.smartesek.com → "מזהים וחיבורים"), shared with the WhatsApp system and
// BotApp so they're entered once. This reads the task system's share of them server-to-server,
// signed with SSO_SHARED_SECRET, and writes what the "הגדרות וואטסאפ" screen saves back into it.
//
// Priority, as in the other apps (Haim, 2026-10-25: "שיהיה רק בפורטל"): the vault first, for
// every business; then, for the original business (the optics, portal business 1) only, the Vercel
// environment; then the value saved on the business's own tenants row (a business not linked to
// the portal). Only the original business ever falls back to the environment, so no other business
// can end up sending from its number.

const PORTAL_URL = process.env.PORTAL_URL || 'https://portal.smartesek.com';
const MODULE = 'tasks';
const ORIGINAL_PORTAL_TENANT = Number(process.env.ORIGINAL_TENANT_ID || 1);
const CACHE_MS = 5 * 60 * 1000;

// local column ↔ vault key ↔ environment variable
export const WHATSAPP_FIELDS = [
  { column: 'whatsapp_access_token', vaultKey: 'META_WA_ACCESS_TOKEN', env: 'WHATSAPP_ACCESS_TOKEN' },
  { column: 'whatsapp_phone_number_id', vaultKey: 'META_PHONE_NUMBER_ID', env: 'WHATSAPP_PHONE_NUMBER_ID' },
  { column: 'whatsapp_waba_id', vaultKey: 'META_WABA_ID', env: 'WHATSAPP_WABA_ID' },
];

const cache = new Map();

// The portal returns only the fields of `module`, and only when the business has that module.
const lastError = new Map(); // `${portalId}|${module}` → why the last read failed (shown in explainMissingSecret)

async function fetchFromPortal(portalTenantId, module = MODULE) {
  const cacheKey = `${portalTenantId}|${module}`;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.secrets;
  const sharedSecret = process.env.SSO_SHARED_SECRET;
  if (!sharedSecret) return {};
  // One retry: the meetings screen asks every module at once, and a cold portal can drop one of them.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const token = jwt.sign({ typ: 'secrets', tenantId: portalTenantId, module }, sharedSecret, { expiresIn: '30s' });
      const res = await fetch(`${PORTAL_URL}/api/sso/secrets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`portal ${res.status}`);
      const data = await res.json();
      const secrets = data?.secrets && typeof data.secrets === 'object' ? data.secrets : {};
      cache.set(cacheKey, { at: Date.now(), secrets });
      lastError.delete(cacheKey);
      return secrets;
    } catch (err) {
      lastError.set(cacheKey, err?.message || 'failed');
      if (attempt) console.warn('[secrets] reading the portal vault failed:', module, err?.message);
    }
  }
  // keep using the last good copy rather than dropping a working integration
  return hit?.secrets || {};
}

// After something else wrote a business's vault values (the WhatsApp system, whatsappSystemAccounts.js).
export function forgetVaultCache(portalTenantId) {
  for (const k of [...cache.keys()]) if (k.startsWith(`${Number(portalTenantId)}|`)) cache.delete(k);
}

// SELECT * so this works where portal_tenant_id hasn't been added yet (portalProvision.js).
async function tenantRow(tenantId) {
  const { rows } = await pool.query('SELECT * FROM tenants WHERE id = $1', [tenantId]);
  return rows[0] || {};
}

// The business's effective WhatsApp details: { whatsapp_access_token, whatsapp_phone_number_id,
// whatsapp_waba_id } ('' = not set), plus where each came from (env / vault / local).
export async function whatsappCredentials(tenantId) {
  const row = await tenantRow(tenantId);
  const portalId = row.portal_tenant_id ? Number(row.portal_tenant_id) : null;
  const isOriginal = portalId === ORIGINAL_PORTAL_TENANT;
  const vault = portalId ? await fetchFromPortal(portalId) : {};
  const values = {};
  const sources = {};
  // The three go together: a portal that has the token and the number decides all three, so a
  // token from one place is never paired with a number from another.
  const vaultComplete = !!(vault.META_WA_ACCESS_TOKEN && vault.META_PHONE_NUMBER_ID);
  for (const f of WHATSAPP_FIELDS) {
    if (vaultComplete || (vault[f.vaultKey] && !(isOriginal && process.env[f.env]))) {
      values[f.column] = vault[f.vaultKey] || '';
      sources[f.column] = vault[f.vaultKey] ? 'vault' : '';
    } else if (isOriginal && process.env[f.env]) {
      values[f.column] = process.env[f.env];
      sources[f.column] = 'env';
    } else {
      values[f.column] = row[f.column] || '';
      sources[f.column] = row[f.column] ? 'local' : '';
    }
  }
  // How people know the number, from the portal (its phone and the name given there) — only when
  // the number itself came from the portal.
  const fromVault = sources.whatsapp_phone_number_id === 'vault';
  const label = {
    displayPhone: fromVault ? vault.META_WA_DISPLAY_PHONE || '' : '',
    name: fromVault ? vault.META_WA_NUMBER_NAME || '' : '',
  };
  return { values, sources, linked: !!portalId, label };
}

// Writes what the settings screen saved into the vault too, so the WhatsApp system / BotApp use the
// same values. Empty values are skipped (the vault is never cleared from here). Returns
// { ok, saved, error }; never throws — the local save already happened.
export async function writeToVault(tenantId, values, byEmail) {
  const row = await tenantRow(tenantId);
  const portalId = row.portal_tenant_id ? Number(row.portal_tenant_id) : null;
  const sharedSecret = process.env.SSO_SHARED_SECRET;
  if (!portalId) return { ok: false, error: 'not-linked' };
  if (!sharedSecret) return { ok: false, error: 'sso-not-configured' };
  const payload = {};
  for (const f of WHATSAPP_FIELDS) {
    const v = typeof values[f.column] === 'string' ? values[f.column].trim() : '';
    if (v) payload[f.vaultKey] = v;
  }
  if (!Object.keys(payload).length) return { ok: true, saved: [] };
  try {
    const token = jwt.sign(
      { typ: 'secrets-write', tenantId: portalId, module: MODULE, values: payload, by: byEmail || undefined },
      sharedSecret,
      { expiresIn: '30s' }
    );
    const res = await fetch(`${PORTAL_URL}/api/sso/secrets/write`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(5000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data?.error || `portal ${res.status}` };
    forgetVaultCache(portalId);
    return { ok: true, saved: data.saved || [], skipped: data.skipped || [] };
  } catch (err) {
    return { ok: false, error: err?.message || 'portal-unreachable' };
  }
}

// One value from the business's portal vault (e.g. OPENAI_API_KEY, ANTHROPIC_API_KEY for the
// meetings screen). Only the original business falls back to the Vercel environment, as above.
// The AI keys are entered in the portal under other systems' modules, not under 'tasks', so every
// module is asked in turn (same as the CRM's portalBusinessSecret; Haim, 2026-12-03: the meetings
// screen said OPENAI_API_KEY was missing for Bonsai while the portal had it).
// (pricing / seo / geo / marketing / cad / purchasing: a key can be entered under any system's module)
const PORTAL_MODULES = ['tasks', 'crm', 'whatsapp', 'botapp', 'site', 'portal', 'pricing', 'seogeo', 'seo', 'geo', 'marketing', 'cad', 'purchasing', 'onboarding'];
// accept: tells a usable value from one pasted into the wrong field (an Anthropic key under
// OPENAI_API_KEY). The same key can sit in several modules, so the first value that passes wins; if
// none passes, the first value found is returned, so the caller can explain what is wrong with it.
export async function getVaultSecret(tenantId, key, { accept } = {}) {
  const row = await tenantRow(tenantId);
  const portalId = row.portal_tenant_id ? Number(row.portal_tenant_id) : null;
  const found = [];
  if (portalId) {
    const all = await Promise.all(PORTAL_MODULES.map((m) => fetchFromPortal(portalId, m)));
    // trimmed, quotes removed: a key pasted with a trailing newline / space or in quotes breaks the Authorization header
    for (const secrets of all) if (secrets[key]) found.push(String(secrets[key]).trim().replace(/^["']|["']$/g, '').trim());
  }
  if (portalId === ORIGINAL_PORTAL_TENANT && process.env[key]) found.push(String(process.env[key]).trim());
  return (accept && found.find(accept)) || found[0] || '';
}

// Why a vault value wasn't found, for the error shown to the person: is the business linked to the
// portal, can the server read the portal at all, and under which modules / names does the portal
// answer something that looks like it (a key saved under another name or another business).
export async function explainMissingSecret(tenantId, key) {
  const row = await tenantRow(tenantId);
  const portalId = row.portal_tenant_id ? Number(row.portal_tenant_id) : null;
  if (!portalId) return `העסק "${row.name || tenantId}" לא מקושר לפורטל (portal_tenant_id ריק), לכן אי אפשר לקרוא ממנו את המפתח`;
  if (!process.env.SSO_SHARED_SECRET) return 'SSO_SHARED_SECRET לא מוגדר בשרת משימות, לכן אי אפשר לקרוא את הכספת של הפורטל';
  const all = await Promise.all(PORTAL_MODULES.map((m) => fetchFromPortal(portalId, m)));
  const answered = PORTAL_MODULES.filter((_, i) => Object.keys(all[i]).length);
  const failed = PORTAL_MODULES.filter((m) => lastError.has(`${portalId}|${m}`)).map((m) => `${m} (${lastError.get(`${portalId}|${m}`)})`);
  const similar = [];
  all.forEach((secrets, i) => {
    for (const k of Object.keys(secrets)) if (/openai|gpt|whisper/i.test(k)) similar.push(`${PORTAL_MODULES[i]}:${k}`);
  });
  // Field NAMES only (never values), so it's visible under which module / name the key was saved.
  const fieldNames = PORTAL_MODULES.map((m, i) => [m, Object.keys(all[i])]).filter(([, ks]) => ks.length)
    .map(([m, ks]) => `${m}: ${ks.join(', ')}`);
  return `פורטל עסק ${portalId}: ` + (answered.length ? `הפורטל החזיר ערכים עבור המודולים ${answered.join(', ')} (שדות — ${fieldNames.join(' | ')})` : 'הפורטל לא החזיר שום ערך משום מודול (העסק בלי מודולים, או שהפורטל לא ענה)')
    + (failed.length ? `; הקריאה מהפורטל נכשלה עבור: ${failed.join(', ')}` : '')
    + (similar.length ? `; שדות דומים: ${similar.join(', ')}` : `; לא נמצא שום שדה בשם ${key} או דומה לו`);
}
