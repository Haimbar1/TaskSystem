// Task statuses are the business's own (server/src/services/taskStatuses.js), loaded into
// AppContext; these colors are what a status can pick. Same names as STATUS_COLORS there.
// row: the table row of a task in that status (an overdue one is red instead); ring: its circle
// in the task window's status bar.
export const STATUS_COLOR_OPTIONS = {
  sky: { label: 'תכלת', bar: 'bg-sky-500', badge: 'bg-sky-50 text-sky-700', row: 'bg-sky-200', ring: 'border-sky-500 text-sky-700' },
  amber: { label: 'צהוב', bar: 'bg-amber-500', badge: 'bg-amber-50 text-amber-700', row: 'bg-amber-200', ring: 'border-amber-500 text-amber-700' },
  teal: { label: 'טורקיז', bar: 'bg-teal-500', badge: 'bg-teal-50 text-teal-700', row: 'bg-teal-200', ring: 'border-teal-500 text-teal-700' },
  emerald: { label: 'ירוק', bar: 'bg-emerald-500', badge: 'bg-emerald-50 text-emerald-700', row: 'bg-emerald-200', ring: 'border-emerald-500 text-emerald-700' },
  gray: { label: 'אפור', bar: 'bg-gray-400', badge: 'bg-gray-100 text-gray-600', row: 'bg-gray-200', ring: 'border-gray-400 text-gray-600' },
  red: { label: 'אדום', bar: 'bg-red-500', badge: 'bg-red-50 text-red-700', row: 'bg-red-200', ring: 'border-red-500 text-red-700' },
  violet: { label: 'סגול', bar: 'bg-violet-500', badge: 'bg-violet-50 text-violet-700', row: 'bg-violet-200', ring: 'border-violet-500 text-violet-700' },
  pink: { label: 'ורוד', bar: 'bg-pink-500', badge: 'bg-pink-50 text-pink-700', row: 'bg-pink-200', ring: 'border-pink-500 text-pink-700' },
  orange: { label: 'כתום', bar: 'bg-orange-500', badge: 'bg-orange-50 text-orange-700', row: 'bg-orange-200', ring: 'border-orange-500 text-orange-700' },
  blue: { label: 'כחול', bar: 'bg-blue-500', badge: 'bg-blue-50 text-blue-700', row: 'bg-blue-200', ring: 'border-blue-500 text-blue-700' },
  // No color, for whoever doesn't want colored rows; its bar and circle stay a neutral gray so they still show
  white: { label: 'לבן (בלי צבע)', bar: 'bg-gray-400', badge: 'bg-white text-gray-600', row: 'bg-white', ring: 'border-gray-400 text-gray-600' },
};
// The colors a project can have (server services/taskProjects.js PROJECT_COLORS): its pill on a task,
// and its column's top bar in the Kanban by project.
export const PROJECT_COLORS = {
  teal: { label: 'טורקיז', bar: 'bg-teal-500', pill: 'bg-teal-100 text-teal-800 border-teal-200' },
  blue: { label: 'כחול', bar: 'bg-blue-500', pill: 'bg-blue-100 text-blue-800 border-blue-200' },
  violet: { label: 'סגול', bar: 'bg-violet-500', pill: 'bg-violet-100 text-violet-800 border-violet-200' },
  pink: { label: 'ורוד', bar: 'bg-pink-500', pill: 'bg-pink-100 text-pink-800 border-pink-200' },
  red: { label: 'אדום', bar: 'bg-red-500', pill: 'bg-red-100 text-red-800 border-red-200' },
  orange: { label: 'כתום', bar: 'bg-orange-500', pill: 'bg-orange-100 text-orange-800 border-orange-200' },
  amber: { label: 'צהוב', bar: 'bg-amber-500', pill: 'bg-amber-100 text-amber-800 border-amber-200' },
  green: { label: 'ירוק', bar: 'bg-emerald-500', pill: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  gray: { label: 'אפור', bar: 'bg-gray-400', pill: 'bg-gray-100 text-gray-700 border-gray-200' },
};

// An overdue task's table row / card (utils.js isOverdue)
export const OVERDUE_ROW = 'bg-red-300';

export const PRIORITY_LABELS = {
  urgent: 'דחופה',
  high: 'גבוהה',
  normal: 'רגילה',
  low: 'נמוכה',
};

// Small pill shown on each task card.
export const PRIORITY_COLORS = {
  urgent: 'bg-red-100 text-red-800 font-medium',
  high: 'bg-orange-100 text-orange-900 font-medium',
  normal: 'bg-gray-100 text-gray-800 font-medium',
  low: 'bg-gray-100 text-gray-700 font-medium',
};
