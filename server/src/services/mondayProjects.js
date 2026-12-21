import { pool } from '../db.js';
import { getVaultSecret } from '../tenantSecrets.js';

// "פרויקטים" screen (client/src/views/ProjectsView.jsx): a business's projects as they stand in its
// monday.com board — each project with its status, and each of its items (פריטים) with the station
// (תחנה) it is at. Haim, 2026-12-17: Bonsai's "אספקות" board (7187344699): an item per project, its
// "סטטוס פרויקט" status column, and its subitems = the project's items, whose "תחנה" is a mirror of
// the station column on the main board. Read only; later the projects are to be linked to tasks.
//
// The board is set per business (tenants.monday_projects_board_id, on the screen itself by the
// business admin). The monday API token comes from the business's portal vault (any module), under
// one of MONDAY_TOKEN_KEYS. The columns are found by their titles, so another business's board with
// the same layout works too: the project's status = the first status column whose title has
// "סטטוס" (else the first status column); the station = the subitems' column titled "תחנה".

const MONDAY_API = 'https://api.monday.com/v2';
const API_VERSION = '2025-04'; // mirror display_value needs >= 2023-10
const PAGE_SIZE = 100; // projects per page: with their items' links only (no mirrors), so light
const MAX_PAGES = 40;
export const MONDAY_TOKEN_KEYS = ['MONDAY_API_TOKEN', 'MONDAY_TOKEN', 'MONDAY_API_KEY', 'VITE_MONDAY_TOKEN'];
export const NO_STATION = 'ללא תחנה';

export class MondayError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

let columnReady = false;
async function ensureColumn() {
  if (columnReady) return;
  await pool.query('ALTER TABLE tenants ADD COLUMN IF NOT EXISTS monday_projects_board_id TEXT');
  columnReady = true;
}

// The same business can have more than one tenants row (Haim, 2026-12-17: the board had to be
// entered again and again — "never"): its row inside monday (embed) and its row from the portal.
// A board saved on any of them counts for all: same portal business, same name, or the same
// monday token in the vault. Found once, it is saved on this row too.
const siblingsSql = `SELECT t.id, t.monday_projects_board_id AS board
    FROM tenants t, tenants me
   WHERE me.id = $1 AND t.id <> me.id AND t.monday_projects_board_id IS NOT NULL`;

export async function getProjectsBoardId(tenantId) {
  await ensureColumn();
  const { rows } = await pool.query('SELECT * FROM tenants WHERE id = $1', [tenantId]);
  const me = rows[0];
  if (!me) return '';
  if (me.monday_projects_board_id) return me.monday_projects_board_id;

  let board = '';
  const { rows: same } = await pool.query(
    `${siblingsSql}
       AND ((me.portal_tenant_id IS NOT NULL AND t.portal_tenant_id = me.portal_tenant_id)
            OR lower(btrim(t.name)) = lower(btrim(me.name)))
     ORDER BY t.id LIMIT 1`,
    [tenantId]
  ).catch(() => ({ rows: [] })); // portal_tenant_id may not exist yet (portalProvision.js)
  board = same[0]?.board || '';
  if (!board) {
    const myToken = await mondayToken(tenantId).catch(() => '');
    if (myToken) {
      const { rows: others } = await pool.query(`${siblingsSql} ORDER BY t.id LIMIT 20`, [tenantId]);
      for (const o of others) {
        if ((await mondayToken(o.id).catch(() => '')) === myToken) {
          board = o.board;
          break;
        }
      }
    }
  }
  if (board) await pool.query('UPDATE tenants SET monday_projects_board_id = $2 WHERE id = $1', [tenantId, board]);
  return board || '';
}

// '' clears it. Returns an error message for anything but a board number. Saved on the business's
// other rows too (same portal business or same name), so it is entered once.
export async function setProjectsBoardId(tenantId, value) {
  const id = String(value ?? '').trim();
  if (id && !/^\d{5,20}$/.test(id)) return 'מספר לוח לא תקין — מעתיקים אותו מכתובת הלוח במאנדיי (boards/<מספר>)';
  await ensureColumn();
  await pool.query('UPDATE tenants SET monday_projects_board_id = $2 WHERE id = $1', [tenantId, id || null]);
  await pool
    .query(
      `UPDATE tenants t SET monday_projects_board_id = $2
         FROM tenants me
        WHERE me.id = $1 AND t.id <> me.id
          AND ((me.portal_tenant_id IS NOT NULL AND t.portal_tenant_id = me.portal_tenant_id)
               OR lower(btrim(t.name)) = lower(btrim(me.name)))`,
      [tenantId, id || null]
    )
    .catch((err) => console.warn('[projects] saving the board on the other rows failed:', err?.message));
  cache.clear();
  layoutCache.clear();
  return null;
}

export async function mondayToken(tenantId) {
  for (const key of MONDAY_TOKEN_KEYS) {
    const v = await getVaultSecret(tenantId, key);
    if (v) return v;
  }
  return '';
}

async function monday(token, query, variables = {}) {
  let res;
  try {
    res = await fetch(MONDAY_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: token, 'API-Version': API_VERSION },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(25000),
    });
  } catch (err) {
    throw new MondayError(`אין חיבור למאנדיי (${err?.message || 'network'})`);
  }
  const data = await res.json().catch(() => null);
  if (res.status === 401 || res.status === 403) throw new MondayError('מאנדיי דחה את הטוקן — בדקו את MONDAY_API_TOKEN בפורטל', 424);
  if (!res.ok || data?.errors?.length || data?.error_message) {
    const msg = data?.errors?.map((e) => e.message).join('; ') || data?.error_message || `monday ${res.status}`;
    throw new MondayError(`שגיאה ממאנדיי: ${msg}`);
  }
  return data.data;
}

function parseSettings(raw) {
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : raw || {};
  } catch {
    return {};
  }
}

// A mirror's linked columns, as [{ board_id, column_ids }]: settings_str keeps them as
// { "<board id>": ["<column id>"] }, the API's parsed settings as a list.
function linkedColumns(col) {
  const dl = parseSettings(col?.settings_str).displayed_linked_columns;
  if (Array.isArray(dl)) return dl.filter((x) => x?.board_id && x.column_ids?.length);
  if (dl && typeof dl === 'object') return Object.entries(dl).map(([board_id, column_ids]) => ({ board_id, column_ids }));
  return [];
}

function addLabels(target, settingsStr, withOrder = false) {
  const s = parseSettings(settingsStr);
  Object.entries(s.labels || {}).forEach(([idx, label]) => {
    if (!label || target[label]) return;
    const color = s.labels_colors?.[idx]?.color || '';
    target[label] = withOrder ? { color, order: s.labels_positions_v2?.[idx] ?? 999 } : color;
  });
}

// The labels (label → color) of a status column, or of the status columns a mirror shows.
async function labelColors(token, col, withOrder = false) {
  const out = {};
  if (!col) return out;
  if (col.type === 'status') {
    addLabels(out, col.settings_str, withOrder);
    return out;
  }
  if (col.type !== 'mirror') return out;
  await Promise.all(
    linkedColumns(col).map(async (l) => {
      const d = await monday(token, `query ($b: [ID!], $c: [String!]) { boards(ids: $b) { columns(ids: $c) { settings_str } } }`, {
        b: [String(l.board_id)],
        c: l.column_ids.map(String),
      }).catch(() => null);
      for (const c of d?.boards?.[0]?.columns || []) addLabels(out, c.settings_str, withOrder);
    })
  );
  return out;
}

// Each item's details for the project progress meeting, from its row on the main board (the
// subitem's "פריט" link), found there by column title (the plain column over a mirror). Haim,
// 2026-12-17: only the notes and the last update — the notes are written on this screen and saved
// back to that column in monday (saveItemNote), so the next load reads them from there.
export const DETAIL_FIELDS = [
  { key: 'notes', title: 'הערות' },
  { key: 'updated', title: 'עדכון אחרון' },
  { key: 'code', title: 'אדריכלי' }, // the item's number in the plans, e.g. "נג-2" (often empty)
];

// The item's number (Haim, 2026-12-17): the items are sorted by it and it is shown first —
// "ארון בגדים   נג-8" → "נג-8 ארון בגדים". From the main board's "אדריכלי" field when it is
// filled, else the last word of the name when it has a digit ("ספרייה פרוזדור 7" → "7").
// A code written twice at the end ("נג-11 נג-11") is dropped twice.
const hasDigit = (w) => /\d/.test(w || '');
export function splitItemNumber(name, field = '') {
  let title = String(name || '').trim();
  let code = String(field || '').trim();
  const words = title.split(/\s+/);
  if (!code && words.length > 1 && hasDigit(words[words.length - 1])) code = words[words.length - 1];
  if (code) {
    while (words.length > 1 && words[words.length - 1] === code) words.pop();
    title = words.join(' ');
  }
  // numbers in it, for sorting: "נג-6.1" → [6, 1], "J-06D" → [6]
  const key = code ? (code.match(/\d+/g) || []).map(Number) : [];
  return { number: code, title, sortKey: key };
}

async function detailsLayout(token, mainBoardId) {
  const d = await monday(token, `query ($b: [ID!]) { boards(ids: $b) { columns { id title type settings_str } } }`, { b: [String(mainBoardId)] });
  const cols = d?.boards?.[0]?.columns || [];
  const fields = [];
  for (const f of DETAIL_FIELDS) {
    const matches = cols.filter((c) => c.title.trim() === f.title);
    const col = matches.find((c) => c.type !== 'mirror') || matches[0];
    if (col) fields.push({ ...f, colId: col.id, type: col.type, col });
  }
  const colors = {};
  await Promise.all(fields.map(async (f) => (colors[f.key] = await labelColors(token, f.col))));
  return { fields: fields.map(({ col, ...f }) => f), colors };
}

function valueText(cv, type) {
  let t = (cv?.display_value ?? cv?.text ?? '').trim();
  if (type === 'last_updated') t = t.slice(0, 10); // "2026-12-16 08:23:43 UTC" → the date
  return t === '--' || t === '-' ? '' : t;
}

// main board item id → { key: text }
async function fetchDetails(token, layout, ids) {
  const out = {};
  if (!layout.fields.length) return out;
  const colIds = layout.fields.map((f) => JSON.stringify(f.colId)).join(', ');
  await inChunks(ids, async (chunk) => {
    const d = await monday(
      token,
      `query ($ids: [ID!]) { items(ids: $ids, limit: 100) { id column_values(ids: [${colIds}]) { id text ... on MirrorValue { display_value } } } }`,
      { ids: chunk }
    );
    for (const it of d?.items || []) {
      const row = {};
      for (const f of layout.fields) {
        const v = valueText(it.column_values.find((c) => c.id === f.colId), f.type);
        if (v) row[f.key] = v;
      }
      out[it.id] = row;
    }
  });
  return out;
}

// fn(chunk of up to 100 ids), a few chunks at a time
async function inChunks(ids, fn, size = 100, parallel = 4) {
  const chunks = [];
  for (let i = 0; i < ids.length; i += size) chunks.push(ids.slice(i, i + size));
  for (let i = 0; i < chunks.length; i += parallel) await Promise.all(chunks.slice(i, i + parallel).map(fn));
}

// The boards' layout (columns, labels, groups) hardly changes: kept for half an hour, so a load
// goes straight to the items. 🔄 (fresh) reads it again.
const layoutCache = new Map(); // boardId → { at, value }
const LAYOUT_MS = 30 * 60 * 1000;
async function cachedLayout(token, boardId, fresh) {
  const hit = layoutCache.get(String(boardId));
  if (!fresh && hit && Date.now() - hit.at < LAYOUT_MS) return hit.value;
  const layout = await boardLayout(token, boardId);
  const [gd, details] = await Promise.all([
    monday(token, `query ($b: [ID!]) { boards(ids: $b) { groups { id title } } }`, { b: [boardId] }),
    layout.mainBoardId
      ? detailsLayout(token, layout.mainBoardId).catch((err) => {
          console.warn('[projects] item details layout failed:', err?.message);
          return { fields: [], colors: {} };
        })
      : { fields: [], colors: {} },
  ]);
  const value = { layout, groups: gd?.boards?.[0]?.groups || [], details };
  layoutCache.set(String(boardId), { at: Date.now(), value });
  return value;
}

// Which columns hold the project status and the station, and the station labels' colors and order
// (from the station column on the board the mirror reads).
async function boardLayout(token, boardId) {
  const d = await monday(
    token,
    `query ($b: [ID!]) { boards(ids: $b) { id name columns { id title type settings_str } } }`,
    { b: [boardId] }
  );
  const board = d?.boards?.[0];
  if (!board) throw new MondayError(`הלוח ${boardId} לא נמצא במאנדיי (או שאין לטוקן גישה אליו)`, 404);
  const statusCols = board.columns.filter((c) => c.type === 'status');
  const statusCol = statusCols.find((c) => c.title.includes('סטטוס')) || statusCols[0] || null;
  const statusColors = {};
  if (statusCol) {
    const s = parseSettings(statusCol.settings_str);
    Object.entries(s.labels || {}).forEach(([idx, label]) => {
      if (s.labels_colors?.[idx]?.color) statusColors[label] = s.labels_colors[idx].color;
    });
  }

  // The subitems live on a board of their own; their "תחנה" column is found there.
  const subCol = board.columns.find((c) => c.type === 'subtasks');
  const subBoardId = parseSettings(subCol?.settings_str).boardIds?.[0];
  let stationCol = null;
  let linkCol = null;
  let mainBoardId = null;
  const stations = {};
  if (subBoardId) {
    const sd = await monday(token, `query ($b: [ID!]) { boards(ids: $b) { columns { id title type settings_str } } }`, { b: [subBoardId] });
    const cols = sd?.boards?.[0]?.columns || [];
    stationCol = cols.find((c) => c.title.trim() === 'תחנה') || cols.find((c) => c.title.includes('תחנה')) || null;
    // The station's labels: on the column itself (status) or on the column it mirrors.
    Object.assign(stations, await labelColors(token, stationCol, true));
    // The link from each item (subitem) to its row on the main board.
    const rels = cols.filter((c) => c.type === 'board_relation');
    linkCol = rels.find((c) => c.title.trim() === 'פריט') || rels[0] || null;
    mainBoardId = parseSettings(linkCol?.settings_str).boardIds?.[0] || null;
  }
  return {
    boardName: board.name,
    statusColId: statusCol?.id || null,
    statusColors,
    stationColId: stationCol?.id || null,
    // where a station change is written: the "תחנה" column itself when it is a status column (on the
    // subitems' board), else the status column it mirrors (on the main board, the item's row there)
    stationWrite:
      stationCol?.type === 'status'
        ? { boardId: String(subBoardId), colId: stationCol.id, onSub: true }
        : (() => {
            const l = linkedColumns(stationCol)[0];
            return l ? { boardId: String(l.board_id), colId: String(l.column_ids[0]), onSub: false } : null;
          })(),
    stations,
    linkColId: linkCol?.id || null,
    mainBoardId,
  };
}

// The projects in work right now, as the onboarding app sees them: the rows of the main board
// (the one each item links to) in its open groups — every group but "תם ונשלם", "פרויקט סגור"
// and "השהיה/בוטל". Returns their item ids and their "פרויקט" names.
const CLOSED_GROUP = /תם ונשלם|סגור|השהיה|בוטל|ארכיון/;
async function currentOnMain(token, mainBoardId) {
  const d = await monday(
    token,
    `query ($b: [ID!]) { boards(ids: $b) { groups { id title } columns { id title type } } }`,
    { b: [mainBoardId] }
  );
  const board = d?.boards?.[0];
  const open = (board?.groups || []).filter((g) => !CLOSED_GROUP.test(g.title));
  if (!open.length) return null;
  const nameCol = (board.columns || []).find((c) => c.type === 'text' && c.title.trim() === 'פרויקט');
  const rule = `query_params: { rules: [{ column_id: "group", compare_value: [${open.map((g) => JSON.stringify(g.id)).join(', ')}], operator: any_of }] }`;
  const fields = `id ${nameCol ? `column_values(ids: [${JSON.stringify(nameCol.id)}]) { text }` : ''}`;
  const ids = new Set();
  const names = new Set();
  const take = (items) => (items || []).forEach((it) => {
    ids.add(String(it.id));
    const n = it.column_values?.[0]?.text?.trim();
    if (n) names.add(n);
  });
  let r = await monday(token, `query ($b: [ID!]) { boards(ids: $b) { items_page(limit: 500, ${rule}) { cursor items { ${fields} } } } }`, { b: [mainBoardId] });
  let page = r?.boards?.[0]?.items_page;
  take(page?.items);
  for (let n = 1; page?.cursor && n < 10; n++) {
    r = await monday(token, `query ($c: String!) { next_items_page(limit: 500, cursor: $c) { cursor items { ${fields} } } }`, { c: page.cursor });
    page = r?.next_items_page;
    take(page?.items);
  }
  return { ids, names, groups: open.map((g) => g.title) };
}

const cache = new Map(); // tenantId → { at, key, data }
const CACHE_MS = 2 * 60 * 1000;

// { board: { id, name, url }, stations: { label: { color, order } }, statusColors, projects: [...] }
// scope: 'active' = the board's first group whose title has "פעיל" (else all), 'all' = every group.
export async function listProjects(tenantId, { scope = 'active', fresh = false } = {}) {
  const boardId = await getProjectsBoardId(tenantId);
  if (!boardId) throw new MondayError('עדיין לא הוגדר לוח פרויקטים במאנדיי לעסק הזה', 412);
  const token = await mondayToken(tenantId);
  if (!token) {
    throw new MondayError(`לא נמצא טוקן של מאנדיי בכספת הפורטל של העסק — יש לשמור אותו בפורטל (portal.smartesek.com → "מזהים וחיבורים") בשם MONDAY_API_TOKEN`, 424);
  }
  const key = `${boardId}|${scope}`;
  const hit = cache.get(String(tenantId));
  if (!fresh && hit && hit.key === key && Date.now() - hit.at < CACHE_MS) return hit.data;

  const { layout, groups, details } = await cachedLayout(token, boardId, fresh);
  const activeGroup = groups.find((g) => g.title.includes('פעיל'));
  const groupRule = scope === 'active' && activeGroup
    ? `, query_params: { rules: [{ column_id: "group", compare_value: [${JSON.stringify(activeGroup.id)}], operator: any_of }] }`
    : '';

  // 1. The projects and their items' links only — light, no mirrors (the station is a mirror, and
  //    monday is slow to work those out) — together with which rows of the main board are in work.
  const statusIds = layout.statusColId ? `"${layout.statusColId}"` : '';
  const linkIds = layout.linkColId ? `"${layout.linkColId}"` : '';
  const fields = `
    id name
    group { id title }
    column_values(ids: [${statusIds}]) { id text }
    subitems {
      id name
      column_values(ids: [${linkIds}]) { id ... on BoardRelationValue { linked_item_ids } }
    }`;
  const fetchItems = async () => {
    const out = [];
    let d = await monday(token, `query ($b: [ID!]) { boards(ids: $b) { items_page(limit: ${PAGE_SIZE}${groupRule}) { cursor items { ${fields} } } } }`, { b: [boardId] });
    let page = d?.boards?.[0]?.items_page;
    out.push(...(page?.items || []));
    for (let n = 1; page?.cursor && n < MAX_PAGES; n++) {
      d = await monday(token, `query ($c: String!) { next_items_page(limit: ${PAGE_SIZE}, cursor: $c) { cursor items { ${fields} } } }`, { c: page.cursor });
      page = d?.next_items_page;
      out.push(...(page?.items || []));
    }
    return out;
  };
  // Only the projects in work now: one of its items is on an open group of the main board,
  // or its name is a project name there (as in the onboarding app).
  const fetchCurrent = () =>
    scope === 'active' && layout.mainBoardId
      ? currentOnMain(token, layout.mainBoardId).catch((err) => {
          console.warn('[projects] current filter failed:', err?.message);
          return null;
        })
      : null;
  const [items, current] = await Promise.all([fetchItems(), fetchCurrent()]);

  const linkOf = (sub) => sub.column_values?.find((c) => c.id === layout.linkColId)?.linked_item_ids?.[0] || null;
  const isCurrent = (it) => !current
    || current.names.has(it.name.trim())
    || (it.subitems || []).some((sub) => current.ids.has(String(linkOf(sub))));
  const kept = items.filter(isCurrent);

  // 2. For those projects only: each item's station, and its details from the main board.
  const subIds = kept.flatMap((it) => (it.subitems || []).map((sub) => String(sub.id)));
  const mainIds = [...new Set(kept.flatMap((it) => (it.subitems || []).map(linkOf)).filter(Boolean).map(String))];
  const stationOf = {};
  const fetchStations = () =>
    layout.stationColId && subIds.length
      ? inChunks(subIds, async (chunk) => {
          const d = await monday(
            token,
            `query ($ids: [ID!]) { items(ids: $ids, limit: 100) { id column_values(ids: [${JSON.stringify(layout.stationColId)}]) { text ... on MirrorValue { display_value } } } }`,
            { ids: chunk }
          );
          for (const it of d?.items || []) {
            const cv = it.column_values?.[0] || {};
            stationOf[it.id] = (cv.display_value ?? cv.text ?? '').trim();
          }
        })
      : null;
  const fetchMain = () =>
    layout.mainBoardId && mainIds.length && details.fields.length
      ? fetchDetails(token, details, mainIds).catch((err) => {
          console.warn('[projects] item details failed:', err?.message); // the list still shows without them
          return {};
        })
      : {};
  const [, byMain] = await Promise.all([fetchStations(), fetchMain()]);

  const projects = kept.map((it) => {
    const status = (it.column_values?.[0]?.text || '').trim();
    const projItems = (it.subitems || []).map((sub) => {
      const details = byMain[linkOf(sub)] || {};
      const num = splitItemNumber(sub.name, details.code);
      return {
        id: sub.id,
        name: sub.name,
        number: num.number,
        title: num.title,
        sortKey: num.sortKey,
        station: stationOf[sub.id] || NO_STATION,
        mainId: linkOf(sub) ? String(linkOf(sub)) : null, // its row on the main board (where its notes are saved)
        details,
      };
    });
    return {
      id: it.id,
      name: it.name,
      group: it.group?.title || '',
      status: status === '--' ? '' : status,
      url: `https://monday.com/boards/${boardId}/pulses/${it.id}`,
      items: projItems,
    };
  });

  const data = {
    board: { id: boardId, name: layout.boardName, url: `https://monday.com/boards/${boardId}` },
    scope: groupRule || current ? 'active' : 'all',
    // the main board's groups that count as "in work" (shown in the subtitle)
    currentGroups: current?.groups || [],
    stations: layout.stations,
    statusColors: layout.statusColors,
    // which details there are (key, title) and their labels' colors (key → label → color)
    detailFields: details.fields.map(({ key, title }) => ({ key, title })),
    detailColors: details.colors,
    // notes can be written here when the main board has a text / long text "הערות" column
    canEditNotes: ['long_text', 'text'].includes(details.fields.find((f) => f.key === 'notes')?.type),
    canEditStation: !!layout.stationWrite,
    projects,
  };
  cache.set(String(tenantId), { at: Date.now(), key, data });
  return data;
}

// Writes an item's notes to the "הערות" column of its row on the main board (the board the
// projects board's items link to), and returns { notes, updated } as monday now has them.
// mainItemId must be a row of that board.
export const NOTE_MAX = 2000;
export async function saveItemNote(tenantId, mainItemId, text) {
  const id = String(mainItemId || '');
  if (!/^\d{5,20}$/.test(id)) throw new MondayError('פריט לא תקין', 400);
  const value = String(text ?? '').replace(/\r\n/g, '\n').trim().slice(0, NOTE_MAX);
  const boardId = await getProjectsBoardId(tenantId);
  if (!boardId) throw new MondayError('עדיין לא הוגדר לוח פרויקטים במאנדיי לעסק הזה', 412);
  const token = await mondayToken(tenantId);
  if (!token) throw new MondayError('לא נמצא טוקן של מאנדיי בכספת הפורטל של העסק (MONDAY_API_TOKEN)', 424);

  const { layout, details } = await cachedLayout(token, boardId, false);
  if (!layout.mainBoardId) throw new MondayError('לא נמצא הלוח הראשי שהפריטים מקושרים אליו', 404);
  const notesField = details.fields.find((f) => f.key === 'notes');
  if (!notesField || !['long_text', 'text'].includes(notesField.type)) {
    throw new MondayError('בלוח הראשי במאנדיי אין עמודת טקסט בשם "הערות"', 409);
  }
  const own = await monday(token, `query ($ids: [ID!]) { items(ids: $ids) { id board { id } } }`, { ids: [id] });
  if (String(own?.items?.[0]?.board?.id || '') !== String(layout.mainBoardId)) {
    throw new MondayError('הפריט לא נמצא בלוח הראשי במאנדיי', 404);
  }
  await monday(
    token,
    `mutation ($b: ID!, $i: ID!, $c: String!, $v: String!) { change_simple_column_value(board_id: $b, item_id: $i, column_id: $c, value: $v) { id } }`,
    { b: String(layout.mainBoardId), i: id, c: notesField.colId, v: value }
  );
  const row = (await fetchDetails(token, details, [id]))[id] || {};
  const saved = { notes: row.notes || '', updated: row.updated || '' };

  // the cached list shows the new notes too
  const hit = cache.get(String(tenantId));
  for (const p of hit?.data?.projects || []) {
    for (const it of p.items) if (it.mainId === id) it.details = { ...it.details, ...saved };
  }
  return saved;
}

// A station change from the screen (Haim, 2026-12-21 — "drag from station to station on the kanban
// and it updates monday"): written to the column the station comes from (layout.stationWrite) —
// the subitem's own status column, or the main board's status column its "תחנה" mirrors.
export async function saveItemStation(tenantId, { subId, mainId, station }) {
  const sid = String(subId || '');
  if (!/^\d{5,20}$/.test(sid)) throw new MondayError('פריט לא תקין', 400);
  const label = String(station || '').trim();
  const boardId = await getProjectsBoardId(tenantId);
  if (!boardId) throw new MondayError('עדיין לא הוגדר לוח פרויקטים במאנדיי לעסק הזה', 412);
  const token = await mondayToken(tenantId);
  if (!token) throw new MondayError('לא נמצא טוקן של מאנדיי בכספת הפורטל של העסק (MONDAY_API_TOKEN)', 424);

  const { layout } = await cachedLayout(token, boardId, false);
  if (!layout.stations[label]) throw new MondayError(`אין תחנה בשם "${label}" במאנדיי`, 400);
  const w = layout.stationWrite;
  if (!w) throw new MondayError('לא נמצאה במאנדיי עמודת התחנה שאפשר לכתוב אליה', 409);
  let itemId = sid;
  if (!w.onSub) {
    itemId = String(mainId || '');
    if (!/^\d{5,20}$/.test(itemId)) throw new MondayError('הפריט לא מקושר לשורה בלוח הראשי במאנדיי', 409);
  }
  const own = await monday(token, `query ($ids: [ID!]) { items(ids: $ids) { id board { id } } }`, { ids: [itemId] });
  if (String(own?.items?.[0]?.board?.id || '') !== w.boardId) throw new MondayError('הפריט לא נמצא בלוח של התחנות במאנדיי', 404);
  await monday(
    token,
    `mutation ($b: ID!, $i: ID!, $c: String!, $v: JSON!) { change_column_value(board_id: $b, item_id: $i, column_id: $c, value: $v) { id } }`,
    { b: w.boardId, i: itemId, c: w.colId, v: JSON.stringify({ label }) }
  );

  // the cached list shows the new station too
  const hit = cache.get(String(tenantId));
  for (const p of hit?.data?.projects || []) {
    for (const it of p.items) if (it.id === sid || (!w.onSub && it.mainId === itemId)) it.station = label;
  }
  return { station: label };
}
