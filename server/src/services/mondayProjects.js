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
const PAGE_SIZE = 50;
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

export async function getProjectsBoardId(tenantId) {
  await ensureColumn();
  const { rows } = await pool.query('SELECT monday_projects_board_id FROM tenants WHERE id = $1', [tenantId]);
  return rows[0]?.monday_projects_board_id || '';
}

// '' clears it. Returns an error message for anything but a board number.
export async function setProjectsBoardId(tenantId, value) {
  const id = String(value ?? '').trim();
  if (id && !/^\d{5,20}$/.test(id)) return 'מספר לוח לא תקין — מעתיקים אותו מכתובת הלוח במאנדיי (boards/<מספר>)';
  await ensureColumn();
  await pool.query('UPDATE tenants SET monday_projects_board_id = $2 WHERE id = $1', [tenantId, id || null]);
  cache.delete(String(tenantId));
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
  const stations = {};
  if (subBoardId) {
    const sd = await monday(token, `query ($b: [ID!]) { boards(ids: $b) { columns { id title type settings_str } } }`, { b: [subBoardId] });
    const cols = sd?.boards?.[0]?.columns || [];
    stationCol = cols.find((c) => c.title.trim() === 'תחנה') || cols.find((c) => c.title.includes('תחנה')) || null;
    // The station's labels: on the column itself (status) or on the column it mirrors.
    let labelsCol = stationCol?.type === 'status' ? stationCol : null;
    // settings_str keeps it as { "<board id>": ["<column id>"] } (the API's settings: [{ board_id, column_ids }])
    const dl = parseSettings(stationCol?.settings_str).displayed_linked_columns;
    const linked = Array.isArray(dl)
      ? dl[0]
      : dl && Object.keys(dl).length ? { board_id: Object.keys(dl)[0], column_ids: Object.values(dl)[0] } : null;
    if (!labelsCol && linked?.board_id && linked.column_ids?.[0]) {
      const ld = await monday(token, `query ($b: [ID!], $c: [String!]) { boards(ids: $b) { columns(ids: $c) { settings_str } } }`, {
        b: [String(linked.board_id)],
        c: [linked.column_ids[0]],
      }).catch(() => null);
      labelsCol = ld?.boards?.[0]?.columns?.[0] || null;
    }
    const s = parseSettings(labelsCol?.settings_str);
    Object.entries(s.labels || {}).forEach(([idx, label]) => {
      stations[label] = { color: s.labels_colors?.[idx]?.color || '', order: s.labels_positions_v2?.[idx] ?? 999 };
    });
  }
  return {
    boardName: board.name,
    statusColId: statusCol?.id || null,
    statusColors,
    stationColId: stationCol?.id || null,
    stations,
  };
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

  const layout = await boardLayout(token, boardId);
  const gd = await monday(token, `query ($b: [ID!]) { boards(ids: $b) { groups { id title } } }`, { b: [boardId] });
  const groups = gd?.boards?.[0]?.groups || [];
  const activeGroup = groups.find((g) => g.title.includes('פעיל'));
  const groupRule = scope === 'active' && activeGroup
    ? `, query_params: { rules: [{ column_id: "group", compare_value: [${JSON.stringify(activeGroup.id)}], operator: any_of }] }`
    : '';

  const statusIds = layout.statusColId ? `"${layout.statusColId}"` : '';
  const stationIds = layout.stationColId ? `"${layout.stationColId}"` : '';
  const fields = `
    id name
    group { id title }
    column_values(ids: [${statusIds}]) { id text }
    subitems {
      id name
      column_values(ids: [${stationIds}]) { id text ... on MirrorValue { display_value } }
    }`;

  const items = [];
  let d = await monday(token, `query ($b: [ID!]) { boards(ids: $b) { items_page(limit: ${PAGE_SIZE}${groupRule}) { cursor items { ${fields} } } } }`, { b: [boardId] });
  let page = d?.boards?.[0]?.items_page;
  items.push(...(page?.items || []));
  for (let n = 1; page?.cursor && n < MAX_PAGES; n++) {
    d = await monday(token, `query ($c: String!) { next_items_page(limit: ${PAGE_SIZE}, cursor: $c) { cursor items { ${fields} } } }`, { c: page.cursor });
    page = d?.next_items_page;
    items.push(...(page?.items || []));
  }

  const projects = items.map((it) => {
    const status = (it.column_values?.[0]?.text || '').trim();
    return {
      id: it.id,
      name: it.name,
      group: it.group?.title || '',
      status: status === '--' ? '' : status,
      url: `https://monday.com/boards/${boardId}/pulses/${it.id}`,
      items: (it.subitems || []).map((s) => {
        const cv = s.column_values?.[0] || {};
        return { id: s.id, name: s.name, station: (cv.display_value ?? cv.text ?? '').trim() || NO_STATION };
      }),
    };
  });

  const data = {
    board: { id: boardId, name: layout.boardName, url: `https://monday.com/boards/${boardId}` },
    scope: groupRule ? 'active' : 'all',
    stations: layout.stations,
    statusColors: layout.statusColors,
    projects,
  };
  cache.set(String(tenantId), { at: Date.now(), key, data });
  return data;
}
