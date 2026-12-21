import { agentUser } from './apiTokens.js';

// Wake Claude when a task is assigned to it (Haim, 2026-12-21). Claude's scheduled task
// "משימות ל-Claude ממערכת המשימות" (claude.ai/code/routines) also runs every 3 hours; this fires it at
// once through its API trigger, with the task's id and title. Needs CLAUDE_ROUTINE_TOKEN (made in that
// scheduled task's Edit → Trigger → API → Generate token) in the server's environment; without it
// nothing is sent and the 3-hour run picks the task up. Never fails the request that called it.
const DEFAULT_FIRE_URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_01Rnv5KZ9pD8ZZT4m1ouBPWp/fire';

// assigneeIds: the people newly assigned (not those who were already on the task).
export async function wakeClaudeIfAssigned(req, task, assigneeIds) {
  try {
    const token = process.env.CLAUDE_ROUTINE_TOKEN;
    if (!token || !assigneeIds?.length) return;
    if (req.viaApiToken) return; // Claude assigned itself from its own run: it is already awake
    if (req._claudeWoken) return; // one wake per request (a meeting can open many tasks at once)
    const agent = await agentUser(req.tenantId);
    if (!agent || !assigneeIds.includes(agent.id)) return;
    req._claudeWoken = true;
    const res = await fetch(process.env.CLAUDE_ROUTINE_FIRE_URL || DEFAULT_FIRE_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'anthropic-beta': 'experimental-cc-routine-2026-04-01',
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text: `A task was just assigned to Claude: id ${task.id}, title "${task.title}".` }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) console.error('wakeClaude: fire returned', res.status, (await res.text()).slice(0, 300));
  } catch (err) {
    console.error('wakeClaude failed:', err.message);
  }
}
