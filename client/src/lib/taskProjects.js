import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { PROJECT_COLORS } from '../constants.js';

// The business's projects (server services/taskProjects.js), read once and shared by every screen
// that shows or picks one (the task window, the search bar, the table, the Kanbans, the meetings).
// reloadProjects() reads them again — after one is added, renamed, put away or deleted — and every
// screen using useTaskProjects() gets the new list.

let cache = null; // Promise of the open projects
const listeners = new Set();

function load() {
  if (!cache) {
    cache = api.getTaskProjects();
    cache.catch(() => { cache = null; }); // a failed read is tried again next time
  }
  return cache;
}

export function reloadProjects() {
  cache = null;
  return load().then((list) => {
    listeners.forEach((fn) => fn(list));
    return list;
  });
}

// [projects, error]: the open projects, with their task counts (open, done, overdue, total).
export function useTaskProjects() {
  const [projects, setProjects] = useState([]);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    const set = (list) => alive && setProjects(list);
    listeners.add(set);
    load().then(set).catch((e) => alive && setError(e.message));
    return () => {
      alive = false;
      listeners.delete(set);
    };
  }, []);
  return [projects, error];
}

// Adds a project (or finds the one with that name) and refreshes the shared list.
export async function addProject(name, color) {
  const project = await api.createTaskProject({ name, color });
  await reloadProjects().catch(() => {});
  return project;
}

// The projects in work on the business's monday board (the "פרויקטים" screen's filtered list), read
// once per visit, for the "פרויקט" boxes: [{ id, name, project_id }]; [] with no board / when it can't be
// read; null while it is being read.
let mondayCache = null;
export function useMondayProjectOptions(enabled = true) {
  const [options, setOptions] = useState(null);
  useEffect(() => {
    if (!enabled) return setOptions([]);
    let alive = true;
    if (!mondayCache) {
      mondayCache = api.getMondayProjectOptions();
      mondayCache.catch(() => { mondayCache = null; });
    }
    mondayCache.then((list) => alive && setOptions(list)).catch(() => alive && setOptions([]));
    return () => { alive = false; };
  }, [enabled]);
  return options;
}

// A monday project picked in a "פרויקט" box: the project here for it (made the first time).
export async function projectFromMonday(mondayItemId) {
  const project = await api.projectFromMonday(mondayItemId);
  mondayCache = null; // its project_id is set now
  await reloadProjects().catch(() => {});
  return project;
}

export const projectColor = (color) => PROJECT_COLORS[color] || PROJECT_COLORS.teal;

// The same project often stands several times in the list (the monday board has more than one item per
// project, and each became a project here). For the filters and the review, each name once (Haim,
// 2026-12-19): { id: the ids joined by ",", ids, name, color, open, done, overdue, total } — the counts
// summed. The server's ?project= takes such a joined id.
const nameKey = (name) => String(name || '').replace(/\s+/g, ' ').trim().toLowerCase();
export function uniqueProjects(projects) {
  const byName = new Map();
  for (const p of projects || []) {
    const key = nameKey(p.name);
    const g = byName.get(key);
    if (!g) {
      byName.set(key, { ...p, ids: [p.id] });
    } else {
      g.ids.push(p.id);
      for (const n of ['open', 'done', 'overdue', 'total']) g[n] = (Number(g[n]) || 0) + (Number(p[n]) || 0);
    }
  }
  return [...byName.values()].map((g) => ({ ...g, id: g.ids.join(',') }));
}

// Does this project id (a task's / meeting's project_id) belong to a filter value ("none", one id, or
// ids joined by ",")?
export function inProjectFilter(filter, projectId) {
  if (!filter) return true;
  if (filter === 'none') return !projectId;
  return !!projectId && String(filter).split(',').includes(projectId);
}
