# TaskSystem — notes for Claude

## Work on main: merge and push right away, without asking (Haim, 2026-11-26)

Haim's standing permission for all of his projects: when a change is ready, commit it and push it
to `main` (and to production) right away — don't ask first. Working directly on `main` is allowed.
If the session has to start on a `claude/...` branch, merge it into `main` and push `main` in the
same step as the branch push, so no change is ever left unmerged. Don't open a pull request unless
asked. This applies to the CRM repository too when it is changed together with this one.

## Teach the help assistant every new feature (Haim, 2026-11-08)

The task system has its own help assistant ("העוזר של מערכת המשימות", `client/src/components/HelpWidget.tsx`)
that answers only about this system. Its brain is shared by all SmartEsek systems and runs in the
CRM: `server/src/routes/helpRoutes.js` forwards questions to the CRM's `/api/help` with
`module: 'tasks'`, and with that module the assistant reads only the task system's guide —
**`TASKS_KNOWLEDGE` in `server/helpKnowledge.ts` of the Haimbar1/CRM repository**. Its ready-made
questions are the `tasks` case of `suggestedQuestions` in the CRM's `server/helpBot.ts`.

So every user-facing change here (a new button, screen, setting, rule or behaviour, or a changed
one) is not done until that guide says it, in the same words the screen uses: update
`TASKS_KNOWLEDGE` (and the short "מערכת המשימות (TaskSystem)" section of `HELP_KNOWLEDGE` in the same
file, used by the other systems' assistants), add a suggested question when people will ask about
it, and push the CRM change together with this one. If the CRM repo isn't available in the
session, say so and give the text to add.

## No hour limit on WhatsApp messages (Haim, 2026-12-03)

The Sunday–Thursday 08:00–17:00 send window is off for the whole task system: `NO_HOUR_LIMIT = true` in
`server/src/services/sendWindow.js`. Every message (task updates, notes, meeting summaries) goes out at
once, any hour, any day; whatever was waiting in the queue goes on the next hourly cron run. The daily
overdue reminder still skips Friday and Saturday. Set the constant to `false` to bring the window back.

## 🎤 shows the words while the person speaks (Haim, 2026-12-26)

`VoiceInput.jsx` (`value` / `onChange`, `field` = a ref to a textarea) writes into the field live, through the
browser's own dictation (`client/src/lib/liveSpeech.js`; the same file is MarketingSystem's `src/utils/liveSpeech.ts`,
keep in sync). Where that doesn't work it records and transcribes at the end (`/api/dictation`) as before. Once the
person stops, the words are corrected (`/api/dictation/polish` → `polishDictation`: misheard words, the business's
people / project names, punctuation; Claude with the business's Anthropic key, else Gemini — the portal gives the task
system the Gemini key of every business, the Anthropic one only with pricing / SEO / partner finder; `isCorrection` refuses anything that isn't just that) and a task description is
arranged into tick boxes; only if nobody typed meanwhile, with "↩️ בטל תיקון" next to the button. **"🎙 הקלטת משימה
חדשה"** (`RecorderModal` `speak`, same day): the words are written live into a box that can be corrected, and the task
is made from that text (`/api/meetings/analyze` { kind: 'tasks', text }) — no audio is kept, because a phone can't
record and show words at once; no live words in the browser = it records as before. Meetings are still recorded and
transcribed afterwards: they tell the speakers apart.
