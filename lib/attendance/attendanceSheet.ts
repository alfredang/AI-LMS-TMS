/**
 * Manual Attendance sheets of a class, in the ai-mms storefront's format (user request 2026-12-06):
 *
 *  - Signed attendance sheet (PDF, A4 landscape), one page per class day: letterhead (tenant logo,
 *    company name, UEN from Company Settings), Course Title / Course Code / Start Date / End Date /
 *    Course Run ID / Trainer, then "Learners Attendance" (#, Name, Email, Contact, one signature
 *    column per session of the day: the learner's finger signature from check-in, "Present (no
 *    signature)" when marked present without one, else "Absent"), then Trainer Name and the
 *    trainer's signature for each session. `sessionIds` limits it to some sessions (the
 *    per-session sheet).
 *  - Signatures not taken at check-in come from the class's Assessment Summary Records, else from
 *    assessment grading (user rules 2026-12-06/07, lib/attendance/fallbackSignatures.ts): a learner
 *    marked present without a check-in signature (typically ticked automatically from SSG
 *    e-attendance because the trainer did not take manual attendance, lib/attendance/markSource.ts)
 *    gets the signature from their signed ASR for this class, else their saved learner signature;
 *    a session the trainer did not sign gets the trainer's signature from this class's ASRs, else
 *    the class trainer's saved assessor signature. They
 *    are read when the sheet is built (not copied), so the hourly Drive sync picks up ASRs signed
 *    at the end of the class (around 6 PM) by the fingerprint. A present learner with neither
 *    prints "Present (SSG e-Attendance)" for an SSG tick, else "Present (no signature)".
 *  - Attendance workbook (.xlsx): one session, or every session = a Summary sheet (one column per
 *    session, sessions present, attendance %) followed by one sheet per session.
 *
 * The roster is everyone on the class (SSG enrolments, local enrolments, enrolment requests;
 * lib/attendance/checkin.ts loadRoster) plus anyone with an attendance row (walk-ins, Add Learner).
 * Downloads: pages/api/trainer/attendance-sheet.ts. Drive copies: attendanceSheetDrive.ts.
 */

import crypto from 'crypto';
import path from 'path';
import { promises as fs } from 'fs';
import { PDFDocument, PDFFont, PDFImage, PDFPage, StandardFonts, rgb } from 'pdf-lib';
import pool from '../db';
import { loadRoster } from './checkin';
import { listRunTrainers, listSignatures } from './signatures';
import { loadFallbackSignatures, type FallbackSig } from './fallbackSignatures';
import { mergeSamePerson } from './samePerson';
import { isManualMark } from './markSource';
import { halfOfDay, labelSessions, sgtNow, toIsoDate } from './sessionLabel';

export interface SheetSession {
  id: string;
  label: string;
  isoDate: string;
  dayNumber: number;
  /** AM / PM / Eve, or the time range when one half-day holds more than one session. */
  half: string;
  startTime: string;
}

export interface SheetMark {
  present: boolean;
  reason: string;
  updatedAt: string | null;
  /** Who set it: 'checkin' | 'trainer' | 'ssg' | null (lib/attendance/markSource.ts). */
  via: string | null;
}

/**
 * Where a printed signature came from: the check-in / E-Attendance pad, the class's ASR, or the
 * saved signature from assessment grading (lib/attendance/fallbackSignatures.ts).
 */
export type SigSource = 'checkin' | 'asr' | 'grading';

export interface SheetLearner {
  name: string;
  email: string;
  phone: string;
  userId: string | null;
  /** Every account whose marks or signatures landed on this row (for ASR / saved signatures). */
  accountIds: string[];
  nric: string | null;
  keys: string[];
  att: Record<string, SheetMark>;
  sig: Record<string, Buffer>;
  sigFrom: Record<string, SigSource>;
}

export interface SheetData {
  run: {
    uuid: string;
    runCode: string;
    title: string;
    courseCode: string;
    startDate: string;
    endDate: string;
    trainerName: string;
  };
  sessions: SheetSession[];
  learners: SheetLearner[];
  trainerSig: Record<string, { name: string; png: Buffer; from: SigSource }>;
  company: { name: string; uen: string; logo: Buffer | null };
  today: string;
}

const lower = (v: unknown) => String(v ?? '').trim().toLowerCase();

async function loadCompany(): Promise<SheetData['company']> {
  const tp = (await pool.query(
    `SELECT company_name, uen, company_logo_url FROM training_provider ORDER BY created_at ASC LIMIT 1`
  ).catch(() => ({ rows: [] as any[] }))).rows[0] || {};
  let logo: Buffer | null = null;
  const url = String(tp.company_logo_url || '').trim();
  if (url) {
    try {
      let raw: Buffer | null = null;
      if (/^https?:\/\//i.test(url)) {
        const r = await fetch(url);
        if (r.ok) raw = Buffer.from(await r.arrayBuffer());
      } else {
        raw = await fs.readFile(path.join(process.cwd(), 'public', url.replace(/^\//, '')));
      }
      if (raw) {
        // pdf-lib embeds PNG and JPEG only: normalise whatever was uploaded (SVG, WebP…) to PNG.
        const sharp = (await import('sharp')).default;
        logo = await sharp(raw).resize(240, 240, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
      }
    } catch (e) {
      console.warn('[attendance sheet] logo not loaded:', (e as Error).message);
    }
  }
  return { name: String(tp.company_name || '').trim(), uen: String(tp.uen || '').trim(), logo };
}

/** Everything the sheet and the workbook show, for one class. Null when the class does not exist. */
export async function loadSheetData(courseRunId: string): Promise<SheetData | null> {
  const run = (await pool.query(
    `SELECT cr.id, cr.course_run_id, cr.start_date::text AS start_date, cr.end_date::text AS end_date,
            c.title, COALESCE(NULLIF(c.new_course_code, ''), c.course_code) AS course_code,
            COALESCE(
              (SELECT string_agg(DISTINCT crt.trainer_name, ', ') FROM course_run_trainer crt
                WHERE crt.course_run_id = cr.id AND NULLIF(TRIM(crt.trainer_name), '') IS NOT NULL),
              NULLIF(TRIM(cr.assigned_trainer_name), '')
            ) AS trainer_name
       FROM course_run cr
       JOIN course c ON c.id = cr.course_id
      WHERE cr.id = $1`,
    [courseRunId]
  )).rows[0];
  if (!run) return null;
  const runCode = String(run.course_run_id || '').trim();

  const sessionRows = (await pool.query(
    `SELECT id, start_date, start_time, end_time FROM course_session
      WHERE course_run_id = $1 AND COALESCE(deleted, false) = false`,
    [courseRunId]
  )).rows;
  const sessions: SheetSession[] = labelSessions(sessionRows).map(s => {
    const last = s.label.split(' · ').pop() || '';
    return {
      id: s.id,
      label: s.label,
      isoDate: s.isoDate,
      dayNumber: s.dayNumber,
      half: /^(AM|PM|Eve)$/.test(last) ? last : (halfOfDay(s.start_time) || 'Session'),
      startTime: String(s.start_time || '').slice(0, 5),
    };
  });
  const sessionIds = new Set(sessions.map(s => s.id));

  const roster = await loadRoster(courseRunId, runCode);
  const learners: SheetLearner[] = roster.map(p => ({
    name: p.name || p.email || '',
    email: p.email || '',
    phone: p.phones[0] || '',
    userId: p.userId,
    accountIds: p.userId ? [p.userId] : [],
    nric: p.nric,
    keys: [p.nric, p.userId ? `_uid_${p.userId}` : null].filter((k): k is string => !!k),
    att: {},
    sig: {},
    sigFrom: {},
  }));

  const find = (keyOrNull: { key?: string | null; userId?: string | null; email?: string | null }) => {
    const key = keyOrNull.key ? String(keyOrNull.key).toUpperCase() : '';
    const uidFromKey = keyOrNull.key && String(keyOrNull.key).startsWith('_uid_') ? String(keyOrNull.key).slice(5) : null;
    const email = lower(keyOrNull.email);
    return learners.find(l =>
      (key && l.nric && l.nric.toUpperCase() === key)
      || (keyOrNull.key && l.keys.includes(String(keyOrNull.key)))
      || (uidFromKey && l.userId === uidFromKey)
      || (keyOrNull.userId && l.userId === keyOrNull.userId)
      || (email && lower(l.email) === email)
    ) || null;
  };

  // Attendance rows: marks for the roster, and anyone marked who is not on it (walk-ins, Add Learner).
  const att = (await pool.query(
    `SELECT ca.session_id, ca.nric, ca.user_id, ca.is_present, ca.reason_of_absence, ca.updated_at, ca.marked_via,
            COALESCE(au.full_name, pau.full_name) AS full_name, LOWER(COALESCE(au.email, pau.email)) AS email,
            COALESCE(lp.tel, plp.tel) AS tel, plp.user_id AS profile_user_id,
            -- Marked by SSG e-attendance without an enrolment on this run: the name SSG has for the NRIC.
            (SELECT se.trainee_name FROM ssg_enrolments se
              WHERE UPPER(TRIM(se.trainee_nric)) = UPPER(ca.nric) AND NULLIF(TRIM(se.trainee_name), '') IS NOT NULL
              ORDER BY (se.course_run_id = $2) DESC LIMIT 1) AS ssg_name
       FROM course_attendance ca
       JOIN course_session s ON s.id = ca.session_id
       LEFT JOIN app_user au ON au.id = ca.user_id
       LEFT JOIN learner_profile lp ON lp.user_id = ca.user_id
       LEFT JOIN LATERAL (
         SELECT x.user_id, x.tel FROM learner_profile x
          WHERE ca.user_id IS NULL AND LEFT(ca.nric, 5) <> '_uid_' AND UPPER(TRIM(x.nric)) = UPPER(ca.nric) LIMIT 1
       ) plp ON true
       LEFT JOIN app_user pau ON pau.id = plp.user_id
      WHERE s.course_run_id = $1 AND COALESCE(s.deleted, false) = false
      ORDER BY ca.updated_at`,
    [courseRunId, runCode]
  )).rows;
  // The class's trainers: the TPG attendance API returns the trainer's own SSG e-attendance, stored
  // by NRIC like a learner's. It shows in the trainer row, never as a learner (user report 2026-12-07).
  const trainerIds = (await listRunTrainers(courseRunId)).map(t => t.userId).filter((x): x is string => !!x);
  const trainerNrics = new Set<string>(trainerIds.length ? (await pool.query(
    `SELECT UPPER(TRIM(nric)) AS n FROM trainer_profile WHERE user_id = ANY($1::uuid[]) AND NULLIF(TRIM(nric), '') IS NOT NULL
     UNION SELECT UPPER(TRIM(nric)) FROM learner_profile WHERE user_id = ANY($1::uuid[]) AND NULLIF(TRIM(nric), '') IS NOT NULL`,
    [trainerIds]
  ).catch(() => ({ rows: [] as any[] }))).rows.map(x => x.n) : []);
  const isTrainerMark = (r: any) =>
    (r.nric && trainerNrics.has(String(r.nric).trim().toUpperCase())) || (r.user_id && trainerIds.includes(r.user_id));

  for (const r of att) {
    if (!sessionIds.has(r.session_id)) continue;
    let l = find({ key: r.nric, userId: r.user_id || r.profile_user_id, email: r.email });
    if (!l) {
      if (isTrainerMark(r)) continue;
      if (!r.is_present && !r.full_name && !r.ssg_name) continue; // an absent mark for nobody we can name
      l = {
        name: String(r.full_name || r.ssg_name || r.email || 'Unknown learner').trim(),
        email: r.email || '',
        phone: String(r.tel || '').replace(/\s+/g, ''),
        userId: r.user_id || r.profile_user_id || null,
        accountIds: [],
        nric: r.nric && !String(r.nric).startsWith('_uid_') ? String(r.nric).toUpperCase() : null,
        keys: [r.nric].filter(Boolean),
        att: {},
        sig: {},
        sigFrom: {},
      };
      learners.push(l);
    } else if (r.nric && !l.keys.includes(r.nric)) {
      l.keys.push(r.nric);
    }
    for (const id of [r.user_id, r.profile_user_id]) if (id && !l.accountIds.includes(id)) l.accountIds.push(id);
    const prev = l.att[r.session_id];
    l.att[r.session_id] = {
      present: !!r.is_present || !!prev?.present,
      reason: r.is_present ? '' : String(r.reason_of_absence || prev?.reason || ''),
      updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : prev?.updatedAt || null,
      // a manual mark (check-in / trainer) describes the learner's session over an SSG tick
      via: isManualMark(prev?.via) ? prev!.via : (r.marked_via || prev?.via || null),
    };
  }

  const trainerSig: SheetData['trainerSig'] = {};
  for (const s of await listSignatures(courseRunId)) {
    if (!sessionIds.has(s.sessionId)) continue;
    if (s.role === 'trainer') { trainerSig[s.sessionId] = { name: s.name, png: s.png, from: 'checkin' }; continue; }
    const l = find({ key: s.attendanceKey, userId: s.userId, email: s.email || (s.signerKey.includes('@') ? s.signerKey : null) });
    if (l) {
      l.sig[s.sessionId] = s.png; l.sigFrom[s.sessionId] = 'checkin';
      if (s.userId && !l.accountIds.includes(s.userId)) l.accountIds.push(s.userId);
    }
  }

  // One row per person: a learner with two accounts on the class (SSG-enrolled + self-registered,
  // often a typo'd email) is merged into one row (samePerson.ts, user request 2026-12-07).
  const merged = mergeSamePerson(learners);

  // Cells nobody signed at check-in: a present learner's ASR signature for this class, else their
  // saved signature from assessment grading, from any of the person's accounts; the trainer's, for
  // a session already held that the trainer did not sign, from this class's ASRs, else their
  // saved assessor signature.
  const fb = await loadFallbackSignatures(courseRunId, merged.flatMap(l => l.accountIds));
  const today = sgtNow().date;
  for (const l of merged) {
    const all = l.accountIds.map(id => fb.learners.get(id)).filter((x): x is FallbackSig => !!x);
    const f = all.find(x => x.from === 'asr') || all[0];
    if (!f) continue;
    for (const sid of Object.keys(l.att)) {
      if (l.att[sid]?.present && !l.sig[sid]) { l.sig[sid] = f.png; l.sigFrom[sid] = f.from; }
    }
  }
  if (fb.trainer) {
    const t = { name: fb.trainer.name, png: fb.trainer.png, from: fb.trainer.from };
    for (const s of sessions) {
      if (!trainerSig[s.id] && s.isoDate && s.isoDate <= today) trainerSig[s.id] = t;
    }
  }

  const rows = merged.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));

  return {
    run: {
      uuid: courseRunId,
      runCode,
      title: String(run.title || ''),
      courseCode: String(run.course_code || ''),
      startDate: toIsoDate(run.start_date),
      endDate: toIsoDate(run.end_date) || toIsoDate(run.start_date),
      trainerName: String(run.trainer_name || ''),
    },
    sessions,
    learners: rows,
    trainerSig,
    company: await loadCompany(),
    today,
  };
}

/** Changes whenever anything printed on the sheets of these sessions changes (not the download time). */
export function sheetFingerprint(d: SheetData, sessionIds?: string[] | null): string {
  const only = sessionIds ? new Set(sessionIds) : null;
  const ses = d.sessions.filter(s => !only || only.has(s.id));
  const h = (b: Buffer) => crypto.createHash('sha1').update(b).digest('hex').slice(0, 12);
  const body = {
    run: d.run,
    company: [d.company.name, d.company.uen, d.company.logo ? h(d.company.logo) : ''],
    sessions: ses.map(s => [s.id, s.label]),
    learners: d.learners.map(l => [l.name, l.email, l.phone,
      ses.map(s => [l.att[s.id]?.present ? 1 : 0, l.att[s.id]?.reason || '', l.att[s.id]?.via || '', l.sig[s.id] ? h(l.sig[s.id]) : '', l.sigFrom[s.id] || ''])]),
    trainer: ses.map(s => d.trainerSig[s.id] ? [d.trainerSig[s.id].name, h(d.trainerSig[s.id].png), d.trainerSig[s.id].from] : null),
  };
  return crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
}

const slug = (v: string) => v.replace(/ · /g, ' ').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const runSlug = (d: SheetData) => slug(d.run.runCode || d.run.uuid.slice(0, 8)) || 'class';

export function pdfFileName(d: SheetData, session?: SheetSession | null): string {
  return `Attendance-Sheet-${runSlug(d)}${session ? `-${slug(session.label)}` : ''}.pdf`;
}
export function xlsxFileName(d: SheetData, session?: SheetSession | null): string {
  return `Attendance_${runSlug(d)}_${session ? slug(session.label) : 'all-sessions'}.xlsx`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const fmtDate = (iso: string) => {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${Number(m[3]).toString().padStart(2, '0')} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : '';
};
const fmtDayDate = (iso: string) => {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return `${DAYS[dt.getUTCDay()]} ${dt.getUTCDate()} ${MONTHS[dt.getUTCMonth()]} ${m[1]}`;
};
const nowSgtText = () => new Date().toLocaleString('en-GB', {
  timeZone: 'Asia/Singapore', day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true,
});

// ── PDF ─────────────────────────────────────────────────────────────────────────────────────

const NAVY = rgb(0.118, 0.227, 0.541);
const INK = rgb(0.059, 0.09, 0.165);
const SLATE = rgb(0.278, 0.333, 0.412);
const MUTED = rgb(0.392, 0.455, 0.545);
const LINE = rgb(0.58, 0.639, 0.722);
const RED = rgb(0.725, 0.11, 0.11);
const TINT = rgb(0.933, 0.949, 1);
const WHITE = rgb(1, 1, 1);

const PAGE_W = 841.89;
const PAGE_H = 595.28;
const MARGIN = 28;
const FOOTER_H = 22;

/** Helvetica speaks WinAnsi only: anything else (e.g. Chinese characters) prints as '?'. */
function safeText(font: PDFFont, v: string): string {
  const plain = String(v ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '');
  let out = '';
  for (const ch of plain) {
    try { font.encodeText(ch); out += ch; } catch { out += '?'; }
  }
  return out;
}

function fitLines(font: PDFFont, text: string, size: number, width: number, maxLines: number): string[] {
  const words = safeText(font, text).split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  const push = (w: string) => {
    // A single word wider than the cell (a long email) is broken by characters.
    let rest = w;
    while (font.widthOfTextAtSize(rest, size) > width && rest.length > 1) {
      let n = rest.length - 1;
      while (n > 1 && font.widthOfTextAtSize(rest.slice(0, n), size) > width) n--;
      lines.push(rest.slice(0, n));
      rest = rest.slice(n);
    }
    return rest;
  };
  for (const w of words) {
    const tryLine = cur ? `${cur} ${w}` : w;
    if (font.widthOfTextAtSize(tryLine, size) <= width) { cur = tryLine; continue; }
    if (cur) lines.push(cur);
    cur = push(w);
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    let last = kept[maxLines - 1];
    while (last.length > 1 && font.widthOfTextAtSize(`${last}...`, size) > width) last = last.slice(0, -1);
    kept[maxLines - 1] = `${last}...`;
    return kept;
  }
  return lines;
}

interface Ctx {
  doc: PDFDocument;
  font: PDFFont;
  bold: PDFFont;
  logo: PDFImage | null;
  images: Map<Buffer, PDFImage>;
  d: SheetData;
}

async function embedPng(c: Ctx, png: Buffer): Promise<PDFImage | null> {
  if (c.images.has(png)) return c.images.get(png)!;
  try {
    const img = await c.doc.embedPng(png);
    c.images.set(png, img);
    return img;
  } catch {
    return null;
  }
}

function text(page: PDFPage, font: PDFFont, s: string, x: number, y: number, size: number, color = INK) {
  page.drawText(safeText(font, s), { x, y, size, font, color });
}

function drawImageIn(page: PDFPage, img: PDFImage, x: number, y: number, w: number, h: number, maxW: number, maxH: number) {
  const scale = Math.min(maxW / img.width, maxH / img.height, 1.5);
  const iw = img.width * scale;
  const ih = img.height * scale;
  page.drawImage(img, { x: x + (w - iw) / 2, y: y + (h - ih) / 2, width: iw, height: ih });
}

/** Letterhead + class details. Returns the y below them. */
function drawHeader(c: Ctx, page: PDFPage): number {
  const { d, font, bold } = c;
  let y = PAGE_H - MARGIN;
  const logoSize = 40;
  let x = MARGIN;
  if (c.logo) {
    const s = Math.min(logoSize / c.logo.width, logoSize / c.logo.height);
    page.drawImage(c.logo, { x, y: y - logoSize + (logoSize - c.logo.height * s) / 2, width: c.logo.width * s, height: c.logo.height * s });
    x += logoSize + 8;
  }
  if (d.company.name) text(page, bold, d.company.name, x, y - 17, 13, NAVY);
  if (d.company.uen) text(page, font, `UEN: ${d.company.uen}`, x, y - 31, 9, SLATE);
  const title = 'Attendance Sheet';
  page.drawText(title, { x: PAGE_W - MARGIN - bold.widthOfTextAtSize(title, 15), y: y - 22, size: 15, font: bold, color: INK });
  y -= logoSize + 6;
  page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE_W - MARGIN, y }, thickness: 1.4, color: NAVY });
  y -= 16;

  const meta: Array<[string, string]> = [
    ['Course Title', d.run.title],
    ['Course Code', d.run.courseCode],
    ['Start Date', fmtDate(d.run.startDate)],
    ['End Date', fmtDate(d.run.endDate)],
    ['Course Run ID', d.run.runCode],
    ['Trainer', d.run.trainerName],
  ];
  for (const [k, v] of meta) {
    text(page, bold, k, MARGIN, y, 9, SLATE);
    text(page, font, fitLines(font, v || '', 9, PAGE_W - MARGIN * 2 - 90, 1)[0] || '', MARGIN + 82, y, 9, INK);
    y -= 13;
  }
  return y - 6;
}

interface Cols { x: number[]; w: number[] }

function tableCols(sigCount: number): Cols {
  const fixed = [20, 140, 180, 84];
  const total = PAGE_W - MARGIN * 2;
  const sigW = (total - fixed.reduce((a, b) => a + b, 0)) / Math.max(1, sigCount);
  const w = [...fixed, ...Array.from({ length: sigCount }, () => sigW)];
  const x: number[] = [];
  let cx = MARGIN;
  for (const cw of w) { x.push(cx); cx += cw; }
  return { x, w };
}

function drawTableHead(c: Ctx, page: PDFPage, y: number, cols: Cols, titles: string[]): number {
  const h = 20;
  page.drawRectangle({ x: MARGIN, y: y - h, width: PAGE_W - MARGIN * 2, height: h, color: NAVY });
  titles.forEach((t, i) => {
    const size = 8;
    const s = safeText(c.bold, t);
    const tw = c.bold.widthOfTextAtSize(s, size);
    const centered = i >= 4;
    const tx = centered ? cols.x[i] + (cols.w[i] - tw) / 2 : cols.x[i] + 4;
    page.drawText(s, { x: tx, y: y - 13.5, size, font: c.bold, color: WHITE });
  });
  return y - h;
}

function cellBorders(page: PDFPage, cols: Cols, yTop: number, h: number) {
  for (let i = 0; i < cols.x.length; i++) {
    page.drawRectangle({ x: cols.x[i], y: yTop - h, width: cols.w[i], height: h, borderColor: LINE, borderWidth: 0.5 });
  }
}

/** One class day (or the sessions of it that were asked for) as one or more pages. */
async function drawDay(c: Ctx, day: SheetSession[], dayCount: number) {
  const { d, font, bold } = c;
  // Column titles: "AM Signature", "PM Signature"; the start time is added when a day repeats a half.
  const halves = day.map(s => s.half || 'Session');
  const titles = ['#', 'Name', 'Email', 'Contact', ...day.map((s, i) => {
    const dup = halves.filter(h => h === halves[i]).length > 1;
    return `${halves[i]} Signature${dup && s.startTime ? ` (${s.startTime})` : ''}`;
  })];
  const cols = tableCols(day.length);
  const rowH = 37;
  const bottom = MARGIN + FOOTER_H;

  let page = c.doc.addPage([PAGE_W, PAGE_H]);
  let y = drawHeader(c, page);
  const dayText = [dayCount > 1 ? `Day ${day[0].dayNumber}` : '', fmtDayDate(day[0].isoDate)].filter(Boolean).join(' · ');
  text(page, bold, 'Learners Attendance', MARGIN, y - 12, 11, NAVY);
  if (dayText) text(page, font, dayText, MARGIN + bold.widthOfTextAtSize('Learners Attendance', 11) + 6, y - 12, 9, SLATE);
  y -= 20;
  y = drawTableHead(c, page, y, cols, titles);

  const newPage = (withTableHead = true) => {
    page = c.doc.addPage([PAGE_W, PAGE_H]);
    let ny = PAGE_H - MARGIN;
    text(page, bold, `Learners Attendance${dayText ? ` · ${dayText}` : ''} (continued)`, MARGIN, ny - 12, 10, NAVY);
    text(page, font, [d.run.title, d.run.runCode].filter(Boolean).join(' · '), MARGIN, ny - 25, 8, SLATE);
    ny -= 34;
    return withTableHead ? drawTableHead(c, page, ny, cols, titles) : ny;
  };

  if (d.learners.length === 0) {
    cellBorders(page, { x: [MARGIN], w: [PAGE_W - MARGIN * 2] }, y, 24);
    text(page, font, 'No learners on this class roster.', MARGIN + 4, y - 15, 8, MUTED);
    y -= 24;
  }

  for (let i = 0; i < d.learners.length; i++) {
    const l = d.learners[i];
    if (y - rowH < bottom) y = newPage();
    cellBorders(page, cols, y, rowH);
    const mid = y - rowH / 2;
    const textCell = (col: number, s: string, maxLines = 2) => {
      const lines = fitLines(font, s, 8, cols.w[col] - 8, maxLines);
      const start = mid + ((lines.length - 1) * 9.5) / 2 - 3;
      lines.forEach((ln, k) => page.drawText(ln, { x: cols.x[col] + 4, y: start - k * 9.5, size: 8, font, color: INK }));
    };
    textCell(0, String(i + 1), 1);
    textCell(1, l.name);
    textCell(2, l.email);
    textCell(3, l.phone, 1);
    for (let k = 0; k < day.length; k++) {
      const s = day[k];
      const col = 4 + k;
      const sig = l.sig[s.id];
      const img = sig ? await embedPng(c, sig) : null;
      if (img) {
        drawImageIn(page, img, cols.x[col], y - rowH, cols.w[col], rowH, Math.min(cols.w[col] - 10, 72), rowH - 6);
        continue;
      }
      const mark = l.att[s.id];
      const lines: Array<[string, typeof INK]> = mark?.present
        ? [['Present', MUTED], [mark.via === 'ssg' ? '(SSG e-Attendance)' : '(no signature)', MUTED]]
        : s.isoDate && s.isoDate > d.today ? [] : [['Absent', RED]];
      lines.forEach(([t, color], n) => {
        const tw = font.widthOfTextAtSize(t, 7.5);
        page.drawText(t, { x: cols.x[col] + (cols.w[col] - tw) / 2, y: mid + ((lines.length - 1) * 9) / 2 - 3 - n * 9, size: 7.5, font, color });
      });
    }
    y -= rowH;
  }

  // Closing block: Trainer Name, then the trainer's signature for each session of the day.
  const blockH = 20 + 43;
  if (y - 18 - blockH < bottom) y = newPage(false);
  y -= 18;
  const keyW = 108;
  const sigW = 156;
  const signedName = day.map(s => d.trainerSig[s.id]?.name).find(Boolean);
  const tName = signedName || d.run.trainerName;
  page.drawRectangle({ x: MARGIN, y: y - 20, width: keyW, height: 20, color: TINT, borderColor: LINE, borderWidth: 0.5 });
  page.drawRectangle({ x: MARGIN + keyW, y: y - 20, width: sigW * day.length, height: 20, borderColor: LINE, borderWidth: 0.5 });
  text(page, bold, 'Trainer Name', MARGIN + 6, y - 13.5, 9, NAVY);
  text(page, font, fitLines(font, tName, 9, sigW * day.length - 12, 1)[0] || '', MARGIN + keyW + 6, y - 13.5, 9, INK);
  y -= 20;
  page.drawRectangle({ x: MARGIN, y: y - 43, width: keyW, height: 43, color: TINT, borderColor: LINE, borderWidth: 0.5 });
  text(page, bold, 'Trainer Signature', MARGIN + 6, y - 25, 9, NAVY);
  for (let k = 0; k < day.length; k++) {
    const s = day[k];
    const x = MARGIN + keyW + k * sigW;
    page.drawRectangle({ x, y: y - 43, width: sigW, height: 43, borderColor: LINE, borderWidth: 0.5 });
    const label = safeText(font, titles[4 + k].replace(' Signature', ''));
    page.drawText(label, { x: x + (sigW - font.widthOfTextAtSize(label, 7)) / 2, y: y - 9, size: 7, font, color: MUTED });
    const t = d.trainerSig[s.id];
    const img = t ? await embedPng(c, t.png) : null;
    if (img) drawImageIn(page, img, x, y - 43, sigW, 34, 80, 28);
    else {
      const ns = '(not signed)';
      page.drawText(ns, { x: x + (sigW - font.widthOfTextAtSize(ns, 7.5)) / 2, y: y - 28, size: 7.5, font, color: MUTED });
    }
  }
}

/** The signed attendance sheet. `sessionIds`: only those sessions (e.g. one session's sheet). */
export async function buildSignedSheetPdf(d: SheetData, sessionIds?: string[] | null): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Attendance Sheet - ${d.run.runCode || d.run.title}`);
  doc.setCreator(d.company.name || 'LMS');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let logo: PDFImage | null = null;
  if (d.company.logo) { try { logo = await doc.embedPng(d.company.logo); } catch { logo = null; } }
  const c: Ctx = { doc, font, bold, logo, images: new Map(), d };

  const only = sessionIds ? new Set(sessionIds) : null;
  const sessions = d.sessions.filter(s => !only || only.has(s.id));
  // One page group per class day.
  const days: SheetSession[][] = [];
  for (const s of sessions) {
    const key = s.isoDate || `day${s.dayNumber}`;
    const last = days[days.length - 1];
    if (last && (last[0].isoDate || `day${last[0].dayNumber}`) === key) last.push(s);
    else days.push([s]);
  }
  const dayCount = new Set(d.sessions.map(s => s.isoDate || s.dayNumber)).size;
  if (days.length === 0) {
    const page = doc.addPage([PAGE_W, PAGE_H]);
    const y = drawHeader(c, page);
    text(page, font, 'This class has no sessions yet.', MARGIN, y - 14, 9, MUTED);
  }
  for (const day of days) await drawDay(c, day, dayCount);

  const pages = doc.getPages();
  const foot = safeText(font, `${d.company.name ? `${d.company.name} · ` : ''}Signatures from check-in (Take Attendance QR) or E-Attendance; any not signed there are taken from the class's Assessment Summary Records, else from assessment grading · Downloaded ${nowSgtText()}`);
  // The note wraps clear of the page number (it ran into "Page 1 of 2" once the download time grew).
  const footLines = fitLines(font, foot, 7, PAGE_W - 2 * MARGIN - font.widthOfTextAtSize(`Page ${pages.length} of ${pages.length}`, 7) - 16, 2);
  pages.forEach((p, i) => {
    footLines.forEach((line, k) => p.drawText(line, { x: MARGIN, y: MARGIN - 6 - k * 8, size: 7, font, color: MUTED }));
    const pn = `Page ${i + 1} of ${pages.length}`;
    p.drawText(pn, { x: PAGE_W - MARGIN - font.widthOfTextAtSize(pn, 7), y: MARGIN - 6, size: 7, font, color: MUTED });
  });
  return Buffer.from(await doc.save());
}

// ── Workbook ────────────────────────────────────────────────────────────────────────────────

/** Attendance workbook: one session, or (no sessionId) a Summary sheet then one sheet per session. */
export async function buildAttendanceWorkbook(d: SheetData, sessionId?: string | null): Promise<Buffer> {
  const XLSX = await import('xlsx');
  const sessions = sessionId ? d.sessions.filter(s => s.id === sessionId) : d.sessions;
  if (sessionId && sessions.length === 0) throw new Error('Session not found');
  const wb = XLSX.utils.book_new();
  const used = new Set<string>();
  const sheetName = (want: string) => {
    let base = want.replace(/[\\/?*[\]:]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31) || 'Sheet';
    let n = 2;
    let name = base;
    while (used.has(name.toLowerCase())) { name = `${base.slice(0, 27)} (${n++})`; }
    used.add(name.toLowerCase());
    return name;
  };
  const dates = [fmtDate(d.run.startDate), fmtDate(d.run.endDate)].filter(Boolean);
  const info = (extra: Array<[string, string | number]>) => [
    ['E-Attendance'],
    ['Class', [d.run.runCode, d.run.title].filter(Boolean).join(' - ')],
    ['Course code', d.run.courseCode],
    ['Dates', dates.length === 2 && dates[0] !== dates[1] ? `${dates[0]} to ${dates[1]}` : dates[0] || ''],
    ['Trainer', d.run.trainerName],
    ...extra,
    ['Downloaded', nowSgtText()],
    [],
  ];
  const isFuture = (s: SheetSession) => !!s.isoDate && s.isoDate > d.today;
  const markedBy = (a?: SheetMark) => !a ? '' : a.via === 'checkin' ? 'Learner check-in' : a.via === 'trainer' ? 'Trainer'
    : a.via === 'ssg' ? 'SSG e-Attendance (auto)' : '';
  const mark = (l: SheetLearner, s: SheetSession) => l.att[s.id]?.present ? 'Present' : isFuture(s) ? '' : 'Absent';

  if (!sessionId) {
    const head = ['#', 'Learner', 'Email', 'Phone', ...sessions.map(s => s.label), 'Sessions Present', 'Attendance %'];
    const held = sessions.filter(s => !isFuture(s));
    const rows: any[][] = [...info([['Sessions', sessions.length], ['Learners', d.learners.length]]), head];
    d.learners.forEach((l, i) => {
      const present = sessions.filter(s => l.att[s.id]?.present).length;
      rows.push([i + 1, l.name, l.email, l.phone, ...sessions.map(s => mark(l, s)), present,
        held.length ? Math.round((100 * present) / held.length) : 0]);
    });
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = [5, 28, 34, 16, ...sessions.map(s => Math.max(12, Math.min(26, s.label.length + 2))), 16, 14].map(wch => ({ wch }));
    XLSX.utils.book_append_sheet(wb, ws, sheetName('Summary'));
  }

  for (const s of sessions) {
    const present = d.learners.filter(l => l.att[s.id]?.present).length;
    const head = ['#', 'Learner', 'Email', 'Phone', 'Attendance', 'Reason of Absence', 'Signed', 'Marked by', 'Last Updated'];
    const rows: any[][] = [...info([['Session', s.label], ['Present', `${present} of ${d.learners.length}`]]), head];
    d.learners.forEach((l, i) => {
      const a = l.att[s.id];
      rows.push([i + 1, l.name, l.email, l.phone, mark(l, s), a && !a.present ? a.reason : '', l.sig[s.id] ? (l.sigFrom[s.id] === 'asr' ? 'Yes (ASR)' : l.sigFrom[s.id] === 'grading' ? 'Yes (Assessment)' : 'Yes') : '', markedBy(a),
        a?.updatedAt ? new Date(a.updatedAt).toLocaleString('en-GB', { timeZone: 'Asia/Singapore', day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }) : '']);
    });
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = [5, 28, 34, 16, 12, 34, 10, 22, 22].map(wch => ({ wch }));
    XLSX.utils.book_append_sheet(wb, ws, sheetName(s.label.replace(/ · /g, ' ')));
  }

  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
}
