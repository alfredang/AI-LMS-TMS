/**
 * Daily "find a trainer" reminder to the staff who schedule trainers (user rule, 2026-12-15).
 *
 * Monday to Friday at 9:30 AM SGT one email lists, for the coming weeks:
 *   1. classes with learners and NO trainer (the orange Pending classes of the Admin
 *      Calendar: no trainer on the TMS or on TPGateway), so a trainer can be found;
 *   2. trainer clashes: a trainer on two classes that meet on the same date at overlapping
 *      times (lib/trainers/trainerClashOverlap.ts, the rule the calendars flag in red).
 *
 * The classes are the ones the Admin Calendar shows: WSQ courses (CASL and IBF included),
 * not Cancelled, not deleted, with a learner. Nothing is changed: it only reports.
 * No email is sent on a day with nothing to report.
 *
 * Recipients are the job's Recipients on the Scheduler page (scheduler_config.alert_recipients):
 * the first address is To, the others are Cc; else env TRAINER_GAP_REMINDER_RECIPIENTS. Never
 * hardcode a tenant's staff here. The window is the job's days ahead (default 14).
 *
 * Pure module (no DB import): the query and the send are in ./trainerGapReminder.ts.
 */
import { sameClassOf, trainerClashes, type ClassDaySlot } from './trainerClashOverlap';

export const TRAINER_GAP_REMINDER_TASK_ID = 'daily_trainer_gap_reminder';
/** Monday to Friday, 9:30 AM SGT. */
export const TRAINER_GAP_REMINDER_CRON = '30 9 * * 1-5';
export const TRAINER_GAP_REMINDER_DEFAULT_DAYS = 14;

export interface GapClassDay {
  date: string; // YYYY-MM-DD
  startTime: string; // HH:MM, '' when unknown
  endTime: string;
}

export interface GapClass {
  runUuid: string;
  runId: string;
  courseTitle: string;
  courseCode: string;
  classType: string;
  startDate: string; // YYYY-MM-DD
  endDate: string;
  learners: number;
  /** Trainer names, TMS then TPGateway, each once. */
  trainerNames: string[];
  /** Lower-cased identities used to match a trainer across classes (ids, emails, names). */
  trainerKeys: string[];
  hasTrainer: boolean;
  /** Class days inside the window. */
  days: GapClassDay[];
}

export interface TrainerClashRow {
  date: string;
  trainer: string;
  a: { runId: string; courseTitle: string; time: string };
  b: { runId: string; courseTitle: string; time: string };
}

export const splitRecipients = (s?: string | null): string[] =>
  Array.from(new Set(String(s ?? '').split(/[,;\s]+/).map((e) => e.trim().toLowerCase()).filter(Boolean)));

/** Classes with learners and no trainer, soonest first. */
export function classesWithoutTrainer(classes: GapClass[]): GapClass[] {
  return classes.filter((c) => !c.hasTrainer)
    .sort((x, y) => x.startDate.localeCompare(y.startDate) || x.runId.localeCompare(y.runId));
}

const timeOf = (d: GapClassDay) => (d.startTime && d.endTime ? `${d.startTime}–${d.endTime}` : '');

/** One row per pair of classes a trainer has at the same time on a date, soonest first. */
export function trainerClashRows(classes: GapClass[]): TrainerClashRow[] {
  const byKey = new Map<string, { c: GapClass; d: GapClassDay }>();
  const slots: ClassDaySlot[] = [];
  for (const c of classes) {
    if (!c.trainerKeys.length) continue;
    for (const d of c.days) {
      const key = `${c.runUuid}|${d.date}`;
      byKey.set(key, { c, d });
      slots.push({ key, runId: c.runId, date: d.date, startTime: d.startTime, endTime: d.endTime, trainers: c.trainerKeys, ...sameClassOf(c) });
    }
  }
  const rows: TrainerClashRow[] = [];
  const seen = new Set<string>();
  for (const [key, otherRunIds] of Array.from(trainerClashes(slots).entries())) {
    const mine = byKey.get(key)!;
    for (const otherId of otherRunIds) {
      const other = Array.from(byKey.values()).find((v) => v.c.runId === otherId && v.d.date === mine.d.date);
      if (!other) continue;
      const pair = [mine.c.runId, other.c.runId].sort().join('|') + '|' + mine.d.date;
      if (seen.has(pair)) continue;
      seen.add(pair);
      const [a, b] = mine.c.runId < other.c.runId ? [mine, other] : [other, mine];
      const sharedKeys = a.c.trainerKeys.filter((k) => b.c.trainerKeys.includes(k));
      // The shared trainer's name: a name both classes list, else the first class's trainers.
      const sharedName = a.c.trainerNames.find((n) => b.c.trainerNames.some((m) => m.toLowerCase() === n.toLowerCase()))
        || a.c.trainerNames.join(', ') || sharedKeys[0] || 'Trainer';
      rows.push({
        date: mine.d.date,
        trainer: sharedName,
        a: { runId: a.c.runId, courseTitle: a.c.courseTitle, time: timeOf(a.d) },
        b: { runId: b.c.runId, courseTitle: b.c.courseTitle, time: timeOf(b.d) },
      });
    }
  }
  return rows.sort((x, y) => x.date.localeCompare(y.date) || x.trainer.localeCompare(y.trainer) || x.a.runId.localeCompare(y.a.runId));
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/** "Tue 22 Dec 2026" from YYYY-MM-DD. */
export function reminderDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).replace(',', '');
}

const classDates = (c: GapClass): string => {
  const dates = c.days.length ? c.days.map((d) => d.date) : [c.startDate, c.endDate].filter(Boolean);
  const unique = Array.from(new Set(dates)).sort();
  return unique.map(reminderDate).join('<br>');
};

const classTimes = (c: GapClass): string => {
  const times = Array.from(new Set(c.days.map(timeOf).filter(Boolean)));
  return times.join('<br>');
};

/** The reminder email. `null` when there is nothing to report (no email that day). */
export function buildTrainerGapEmail(input: {
  classes: GapClass[];
  days: number;
  siteUrl?: string;
}): { subject: string; html: string; noTrainer: GapClass[]; clashes: TrainerClashRow[] } | null {
  const noTrainer = classesWithoutTrainer(input.classes);
  const clashes = trainerClashRows(input.classes);
  if (!noTrainer.length && !clashes.length) return null;

  const th = 'style="text-align:left;background:#f3f4f6;padding:6px 8px;border:1px solid #d1d5db;"';
  const td = 'style="padding:6px 8px;border:1px solid #d1d5db;vertical-align:top;"';
  const table = 'style="border-collapse:collapse;font-size:13px;width:100%;"';

  const noTrainerHtml = noTrainer.length ? `
  <h3 style="margin:18px 0 6px;font-size:15px;">1. Classes with no trainer (${noTrainer.length})</h3>
  <p style="margin:0 0 8px;">These classes have learners but no trainer yet. Please find a trainer and assign them on the TMS.</p>
  <table ${table}>
    <tr><th ${th}>Class dates</th><th ${th}>Time</th><th ${th}>Run ID</th><th ${th}>Course</th><th ${th}>Mode</th><th ${th}>Learners</th></tr>
    ${noTrainer.map((c) => `<tr><td ${td}>${classDates(c)}</td><td ${td}>${classTimes(c)}</td><td ${td}>${esc(c.runId)}</td><td ${td}>${esc(c.courseTitle)}<br><span style="color:#6b7280;">${esc(c.courseCode)}</span></td><td ${td}>${esc(c.classType)}</td><td ${td}>${c.learners}</td></tr>`).join('')}
  </table>` : `
  <h3 style="margin:18px 0 6px;font-size:15px;">1. Classes with no trainer</h3>
  <p style="margin:0;">None: every class with learners in the next ${input.days} days has a trainer.</p>`;

  const clashHtml = clashes.length ? `
  <h3 style="margin:18px 0 6px;font-size:15px;">2. Trainers with two classes at the same time (${clashes.length})</h3>
  <p style="margin:0 0 8px;">A trainer teaches one class at a time. Please give one of the two classes to another trainer.</p>
  <table ${table}>
    <tr><th ${th}>Date</th><th ${th}>Trainer</th><th ${th}>Class</th><th ${th}>Also on</th></tr>
    ${clashes.map((r) => `<tr><td ${td}>${reminderDate(r.date)}</td><td ${td}>${esc(r.trainer)}</td><td ${td}>Run ${esc(r.a.runId)}<br>${esc(r.a.courseTitle)}<br>${esc(r.a.time)}</td><td ${td}>Run ${esc(r.b.runId)}<br>${esc(r.b.courseTitle)}<br>${esc(r.b.time)}</td></tr>`).join('')}
  </table>` : `
  <h3 style="margin:18px 0 6px;font-size:15px;">2. Trainers with two classes at the same time</h3>
  <p style="margin:0;">None in the next ${input.days} days.</p>`;

  const site = (input.siteUrl || '').replace(/\/+$/, '');
  const parts = [
    noTrainer.length ? `${noTrainer.length} class${noTrainer.length === 1 ? '' : 'es'} with no trainer` : '',
    clashes.length ? `${clashes.length} trainer clash${clashes.length === 1 ? '' : 'es'}` : '',
  ].filter(Boolean);
  const subject = `Trainers needed: ${parts.join(', ')} in the next ${input.days} days`;
  const html = `
<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;">
  <p>Good morning,</p>
  <p>This is the daily trainer check for classes in the next ${input.days} days. Only classes with learners are listed.</p>
  ${noTrainerHtml}
  ${clashHtml}
  <p style="margin-top:18px;">${site ? `Open the Admin Calendar on the TMS to see these classes: <a href="${esc(site)}">${esc(site)}</a>. ` : ''}Orange classes have no trainer; a red dashed class is a clash.</p>
  <p style="color:#6b7280;font-size:12px;">Sent by the TMS, Monday to Friday at 9:30 AM. A class leaves this list once a trainer is assigned or the clash is cleared.</p>
</div>`;
  return { subject, html, noTrainer, clashes };
}
