// The meeting's infographic drawn straight onto a canvas, for "הורד כתמונה" / "שלח כ-PDF" (Haim, 2026-12-12).
// It used to be the card's HTML inside an SVG <foreignObject>, which Chrome on Android refuses to load ("the
// browser couldn't draw it"); plain canvas drawing works everywhere. Same layout and colours as
// InfographicCard in components/MeetingInfographic.jsx — change both together.
const F = "system-ui, 'Segoe UI', Arial, sans-serif";
const W = 800;
const PAD = 24;

const fmtDue = (d) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('he-IL', { day: 'numeric', month: 'short' }) : '');

function font(ctx, size, weight = 400) {
  ctx.font = `${weight} ${size}px ${F}`;
}

// words into lines no wider than max (a word longer than a line is cut by characters)
function wrap(ctx, text, max) {
  const lines = [];
  for (const para of String(text || '').split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (ctx.measureText(next).width <= max) { line = next; continue; }
      if (line) lines.push(line);
      if (ctx.measureText(word).width <= max) { line = word; continue; }
      let part = '';
      for (const ch of word) {
        if (ctx.measureText(part + ch).width > max && part) { lines.push(part); part = ''; }
        part += ch;
      }
      line = part;
    }
    lines.push(line);
  }
  return lines;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// right-aligned text lines from the right edge `right`, top `y`; returns the height used
function text(ctx, draw, str, right, y, max, size, { weight = 400, color = '#0f172a', lh = 1.4 } = {}) {
  font(ctx, size, weight);
  const lines = wrap(ctx, str, max);
  const step = size * lh;
  if (draw) {
    ctx.fillStyle = color;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    lines.forEach((l, i) => ctx.fillText(l, right, y + step * i + step / 2));
  }
  return lines.length * step;
}

// a pill: returns its width; draws with its right edge at `right`
function pill(ctx, draw, str, right, y, { size = 14, padX = 12, h = 28, bg, color, border }) {
  font(ctx, size);
  const w = ctx.measureText(str).width + padX * 2;
  if (draw) {
    roundRect(ctx, right - w, y, w, h, h / 2);
    ctx.fillStyle = bg;
    ctx.fill();
    if (border) { ctx.strokeStyle = border; ctx.lineWidth = 1; ctx.stroke(); }
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(str, right - w / 2, y + h / 2);
  }
  return w;
}

function circle(ctx, cx, cy, r, fill, label, size, weight = 800) {
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  font(ctx, size, weight);
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, cx, cy + 1);
}

// a coloured section with its title; body(draw, right, y, innerWidth) returns the body's height
function section(ctx, draw, y, { color, bg, icon, title }, body) {
  const x = PAD;
  const w = W - PAD * 2;
  const innerRight = x + w - 8 - 20;
  const innerW = w - 8 - 40;
  const headH = 38;
  const bodyY = y + 18 + headH + 12;
  const h = 18 + headH + 12 + body(false, innerRight, bodyY, innerW) + 18;
  if (draw) {
    ctx.save();
    roundRect(ctx, x, y, w, h, 16);
    ctx.clip();
    ctx.fillStyle = bg;
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = color;
    ctx.fillRect(x + w - 8, y, 8, h);
    ctx.restore();
    circle(ctx, innerRight - 19, y + 18 + 19, 19, color, icon, 20, 400);
    font(ctx, 22, 800);
    ctx.fillStyle = color;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(title, innerRight - 38 - 10, y + 18 + 19);
    body(true, innerRight, bodyY, innerW);
  }
  return h;
}

function layout(ctx, draw, { meeting, users, infographic }) {
  const g = infographic || {};
  const tasks = (meeting.items || []).filter((i) => !i.skip && (i.title || '').trim());
  const nameOf = (i) => users.find((u) => u.id === i.assignee_user_id)?.name || '';
  const date = new Date(meeting.started_at || meeting.created_at).toLocaleDateString('he-IL', { dateStyle: 'long' });
  const people = (meeting.participants || []).map((p) => p.name).filter(Boolean);
  const right = W - PAD;
  let y = PAD;

  // the header
  {
    const x = PAD;
    const w = W - PAD * 2;
    const r = x + w - 24;
    const max = w - 48;
    const body = (d) => {
      let yy = y + 22;
      yy += text(ctx, d, `סיכום ישיבה · ${date}`, r, yy, max, 14, { color: 'rgba(255,255,255,0.85)' });
      yy += 4 + text(ctx, d, g.headline || meeting.title || 'ישיבה', r, yy + 4, max, 30, { weight: 800, color: '#fff', lh: 1.25 });
      if (g.headline && meeting.title && g.headline !== meeting.title) yy += 4 + text(ctx, d, meeting.title, r, yy + 4, max, 15, { color: 'rgba(255,255,255,0.9)' });
      if (people.length) yy += 10 + text(ctx, d, `👥 ${people.join(' · ')}`, r, yy + 10, max, 14, { color: 'rgba(255,255,255,0.9)' });
      return yy + 22 - y;
    };
    const h = body(false);
    if (draw) {
      const grad = ctx.createLinearGradient(x, y, x + w, y + h);
      grad.addColorStop(0, '#0f766e');
      grad.addColorStop(1, '#0e7490');
      roundRect(ctx, x, y, w, h, 18);
      ctx.fillStyle = grad;
      ctx.fill();
      body(true);
    }
    y += h + 16;
  }

  if (g.problem || g.problem_points?.length) {
    y += 16 + section(ctx, draw, y, { color: '#dc2626', bg: '#fef2f2', icon: '⚠', title: 'הבעיה' }, (d, r, yy, max) => {
      let h = 0;
      if (g.problem) h += text(ctx, d, g.problem, r, yy, max, 18, { lh: 1.5 });
      if (g.problem_points?.length) {
        h += g.problem ? 12 : 0;
        let rowRight = r;
        let rowY = yy + h;
        const ph = 32;
        for (const p of g.problem_points) {
          font(ctx, 15);
          const pw = Math.min(ctx.measureText(p).width + 28, max);
          if (rowRight - pw < r - max) { rowRight = r; rowY += ph + 8; }
          pill(ctx, d, p, rowRight, rowY, { size: 15, padX: 14, h: ph, bg: '#fff', color: '#991b1b', border: '#fecaca' });
          rowRight -= pw + 8;
        }
        h = rowY + ph - yy;
      }
      return h;
    });
  }

  if (g.conclusions?.length) {
    y += 16 + section(ctx, draw, y, { color: '#0f766e', bg: '#f0fdfa', icon: '✓', title: 'מסקנות והחלטות' }, (d, r, yy, max) => {
      let h = 0;
      g.conclusions.forEach((c, i) => {
        const textMax = max - 28 - 30 - 12;
        font(ctx, 17);
        const th = wrap(ctx, c, textMax).length * 17 * 1.4;
        const rh = Math.max(30, th) + 20;
        const top = yy + h;
        if (d) {
          roundRect(ctx, r - max, top, max, rh, 12);
          ctx.fillStyle = '#fff';
          ctx.fill();
          circle(ctx, r - 14 - 15, top + rh / 2, 15, '#0f766e', String(i + 1), 15);
        }
        text(ctx, d, c, r - 14 - 30 - 12, top + (rh - th) / 2, textMax, 17);
        h += rh + 8;
      });
      return h - 8;
    });
  }

  if (tasks.length) {
    y += 16 + section(ctx, draw, y, { color: '#2563eb', bg: '#eff6ff', icon: '☑', title: `משימות (${tasks.length})` }, (d, r, yy, max) => {
      let h = 0;
      for (const t of tasks) {
        const chips = [];
        if (nameOf(t)) chips.push({ s: `👤 ${nameOf(t)}`, bg: '#dbeafe', color: '#1e40af' });
        if (t.due_date) chips.push({ s: `📅 ${fmtDue(t.due_date)}`, bg: '#fef3c7', color: '#92400e' });
        font(ctx, 14);
        const chipsW = chips.reduce((n, c) => n + ctx.measureText(c.s).width + 24 + 12, 0);
        const textMax = max - 28 - 22 - 12 - chipsW;
        font(ctx, 17, 600);
        const th = wrap(ctx, t.title, textMax).length * 17 * 1.4;
        const rh = Math.max(28, th) + 20;
        const top = yy + h;
        if (d) {
          roundRect(ctx, r - max, top, max, rh, 12);
          ctx.fillStyle = '#fff';
          ctx.fill();
          roundRect(ctx, r - 14 - 22, top + rh / 2 - 11, 22, 22, 6);
          ctx.strokeStyle = '#2563eb';
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        text(ctx, d, t.title, r - 14 - 22 - 12, top + (rh - th) / 2, textMax, 17, { weight: 600 });
        let chipRight = r - max + 14 + chipsW - 12;
        for (const c of chips) {
          const cw = pill(ctx, false, c.s, 0, 0, { bg: c.bg, color: c.color });
          pill(ctx, d, c.s, chipRight, top + rh / 2 - 14, { bg: c.bg, color: c.color });
          chipRight -= cw + 12;
        }
        h += rh + 8;
      }
      return h - 8;
    });
  }

  return y - 16 + PAD;
}

// -> a canvas at 2x, the card's background behind it (JPEG has no transparency)
export function drawInfographic(data, scale = 2) {
  const measure = document.createElement('canvas').getContext('2d');
  measure.direction = 'rtl';
  const h = Math.ceil(layout(measure, false, data));
  const canvas = document.createElement('canvas');
  canvas.width = W * scale;
  canvas.height = h * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.direction = 'rtl';
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, W, h);
  layout(ctx, true, data);
  return canvas;
}
