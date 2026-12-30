/**
 * The recording of a class, step by step, on the Execution tab of the Delivery and Assessment Agentic Flow
 * (user request, 2026-12-30: "add the video recording step to the agentic work and keep track of the step,
 * flag the error in the execution if the step fails"). One execution per class: its Meet room, auto-recording,
 * then one step per class day, done when that day's recording is in the class folder.
 *
 * The app cannot see a call being recorded, only the finished file, so a day with no file is Processing until
 * the end of the next day (Google makes the file minutes to hours after the class) and then Failed.
 *
 * Pure (no database). `classRecordingLog.ts` keeps the facts, `../sop/workflowExecutions.ts` lists them.
 */
import type { StepFact } from '../sop/workflowExecutionRule';

export interface RecordingFile { day: string; status: 'saved' | 'failed'; at: string | null; error?: string | null }

export interface RecordingFacts {
  meetLink: string | null;
  /** The last check of the class's Meet room; null = never checked. */
  room: { ok: boolean; message?: string | null; onSince?: string | null } | null;
  /** Class days, YYYY-MM-DD, in order. */
  days: string[];
  files: RecordingFile[];
  /** The day the TMS began to keep track: an earlier day with no file is not a failure. */
  trackedFrom: string;
  /** Today in Singapore, YYYY-MM-DD. */
  today: string;
}

export const NO_RECORDING_REASON = 'No recording of this day was saved by the end of the next day. Either the trainer or a co-host did not open the class\'s Google Meet, '
  + 'nothing was recorded, or the recording could not be matched to the class: see "Recordings left in Meet Recordings" in the run of Record Classes and Save to Drive.';

const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const shown = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' });

export function recordingSteps(f: RecordingFacts): StepFact[] {
  const over = !f.days.length || f.days[f.days.length - 1] < f.today;
  const met = !!f.meetLink || f.files.length > 0;   // a recording proves the Meet, though an old class lost its link
  const steps: StepFact[] = [
    { name: 'Class has a Google Meet', done: met, failed: met ? '' : 'The class has no Google Meet link, so it cannot be recorded' },
    { name: 'Auto-recording is on', done: f.room?.ok && (f.room.onSince || true),
      failed: f.room && !f.room.ok ? f.room.message || 'Auto-recording could not be turned on' : '',
      skipped: f.room ? '' : !met ? 'No Google Meet' : over ? 'Not checked before the class ended' : '', detail: f.room ? '' : 'Checked by the next hourly run' },
  ];
  f.days.forEach((day, i) => {
    const mine = f.files.filter((x) => x.day === day);
    const bad = mine.find((x) => x.status === 'failed');
    const saved = mine.filter((x) => x.status === 'saved');
    const last = saved.map((x) => x.at).filter(Boolean).sort().pop();
    steps.push({
      name: `Day ${i + 1} (${shown(day)}): recording saved in the class folder`,
      done: saved.length > 0 && (last || true),
      failed: bad ? `The recording could not be saved: ${bad.error || 'unknown error'}` : !saved.length && day >= f.trackedFrom && nextDay(day) < f.today ? NO_RECORDING_REASON : '',
      skipped: day < f.trackedFrom ? 'Before the TMS kept track of recordings' : '',
      detail: saved.length ? `${saved.length} recording${saved.length === 1 ? '' : 's'}` : day > f.today ? 'Class day to come' : 'Google makes the file minutes to hours after the recording ends',
    });
  });
  return steps;
}
