import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api } from '../api.js';
import { EMPTY_FILTERS } from '../taskFilters.js';

const AppContext = createContext(null);

export function AppProvider({ user, children }) {
  const [refreshKey, setRefreshKey] = useState(0);
  const bumpRefresh = useCallback(() => setRefreshKey((k) => k + 1), []);
  // The business's own task statuses, in board order (server/src/services/taskStatuses.js).
  const [statuses, setStatuses] = useState([]);
  // The task search, shared by the table and both Kanbans (components/TaskFilters.jsx).
  const [filters, setFilters] = useState(EMPTY_FILTERS);

  // Tried again until it comes (Haim, 2026-12-17: one failed request — the database was briefly
  // full — left the status Kanban with only its archive column until a refresh).
  useEffect(() => {
    let alive = true;
    let timer;
    const load = (attempt) =>
      api
        .getTaskStatuses()
        .then((r) => {
          if (!alive) return;
          if (Array.isArray(r?.statuses) && r.statuses.length) setStatuses(r.statuses);
          else throw new Error('no statuses');
        })
        .catch((e) => {
          console.error(e);
          if (alive) timer = setTimeout(() => load(attempt + 1), Math.min(1000 * 2 ** attempt, 15000));
        });
    load(0);
    return () => { alive = false; clearTimeout(timer); };
  }, []);

  const statusLabel = useCallback(
    (key) => statuses.find((s) => s.key === key)?.label || key,
    [statuses]
  );

  return (
    <AppContext.Provider value={{ user, refreshKey, bumpRefresh, statuses, setStatuses, statusLabel, filters, setFilters }}>
      {children}
    </AppContext.Provider>
  );
}

export function useAppContext() {
  return useContext(AppContext);
}
