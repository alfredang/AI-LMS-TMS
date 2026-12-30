/**
 * The Assessment Summary Record email to the assessor (user rule, 2026-12-02).
 *
 * At 7 PM SGT on the last day of a class, the class's signed Assessment
 * Summary Records go to the assessor (the class trainer), copied to the
 * company's own mailbox (training_provider.email_user, e.g. sales@) unless the
 * task's CC list in the Task Scheduler names other people. The email carries
 * the class details (course title, course code, course run ID, assessment
 * date), one line per learner, and every signed record combined into one PDF
 * (attached), and links two Drive folders of the class (user rule,
 * 2026-12-06): its Assessment Records folder, to check every assessment the
 * learners submitted, and its Assessment Summary Records folder, to check the
 * ASRs signed by the learners and the assessor. The same combined PDF is saved in the class's
 * Assessment Summary Records folder (<course> / Assessment Records / <class> /
 * Assessment Summary Records), beside each learner's own signed copy (user
 * rule 2026-12-05, lib/google-drive/classFolderRule.ts).
 *
 * Every link in the email opens for whoever received it (user rule,
 * 2026-12-04): each learner's signed PDF and the combined PDF can be viewed by
 * anyone with the link, and the class's Assessment Records folder is shared
 * read-only with every recipient (To and Cc). Trainers often use a personal
 * Gmail address, which the company's domain-only sharing does not let in.
 * 2026-12-04: trainer Ken Hiong (run 1426482) was asked to request access.
 *
 * This file holds the rule only (no DB, Drive or mail access) so it can be
 * tested. `summaryRecordBundle.ts` applies it.
 */

export function splitEmails(raw: string | null | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of String(raw ?? '').split(/[,;\s]+/)) {
    const e = part.trim();
    if (e && e.includes('@') && !seen.has(e.toLowerCase())) {
      seen.add(e.toLowerCase());
      out.push(e);
    }
  }
  return out;
}

/**
 * To = the class's trainers; Cc = the task's CC list, else the company mailbox,
 * minus anyone already in To. With no trainer on record the Cc list becomes To
 * so the records still reach someone. Null when there is nobody to send to.
 */
export function resolveAssessorRecipients(
  trainerEmails: string[],
  taskCc: string[],
  companyMailbox: string | null | undefined,
): { to: string[]; cc: string[]; noTrainer: boolean } | null {
  const to = splitEmails(trainerEmails.join(','));
  const toSet = new Set(to.map(e => e.toLowerCase()));
  const ccSource = taskCc.length > 0 ? taskCc : splitEmails(companyMailbox);
  const cc = splitEmails(ccSource.join(',')).filter(e => !toSet.has(e.toLowerCase()));
  if (to.length > 0) return { to, cc, noTrainer: false };
  if (cc.length > 0) return { to: cc, cc: [], noTrainer: true };
  return null;
}

/** Everyone the email goes to gets read access to the class folder. */
export function asrFolderViewers(recipients: { to: string[]; cc: string[] }): string[] {
  return splitEmails([...recipients.to, ...recipients.cc].join(','));
}

/** dd/mm/yyyy from yyyy-mm-dd (anything else is returned as is). */
export function ddmmyyyy(iso: string | null | undefined): string {
  if (!iso) return '';
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
}

export interface EmailLearnerLine {
  name: string;
  learnerSignDate: string | null; // yyyy-mm-dd, null = not signed
  trainerSignDate: string | null;
  fileUrl: string | null;
}

export interface AssessorEmailInput {
  trainerNames: string[];
  courseTitle: string;
  courseCode: string;
  runCode: string;           // course_run.course_run_id (SSG run id)
  assessmentDate: string;    // yyyy-mm-dd, the class's last day
  startDate: string | null;  // yyyy-mm-dd
  learners: EmailLearnerLine[];
  /** <course> / Assessment Records / <class>: the learners' submitted assessments. */
  classFolderUrl: string | null;
  /** <class> / Assessment Summary Records: every signed ASR and the combined PDF. */
  summaryFolderUrl: string | null;
  combinedFileUrl: string | null;
  companyName: string;
  noTrainer: boolean;
  /** The class's signed attendance sheet is attached too (user rule, 2026-12-17). */
  attendanceSheetAttached?: boolean;
  /** The class was emailed before and somebody signed after that email (lateSignedAsrSql). */
  updated?: boolean;
}

export function assessorEmailSubject(tag: string, input: Pick<AssessorEmailInput, 'courseTitle' | 'runCode' | 'noTrainer' | 'updated'>): string {
  return `[${tag}] ${input.updated ? 'Updated: ' : ''}Assessment Summary Records - ${input.courseTitle} (${input.runCode})${input.noTrainer ? ' - no trainer on record' : ''}`;
}

function counts(learners: EmailLearnerLine[]) {
  return {
    total: learners.length,
    learner: learners.filter(l => l.learnerSignDate).length,
    trainer: learners.filter(l => l.trainerSignDate).length,
    both: learners.filter(l => l.learnerSignDate && l.trainerSignDate).length,
  };
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const CLASS_FOLDER_LABEL = 'Assessment Records folder of the class (check all the assessments submitted by the learners)';
const SUMMARY_FOLDER_LABEL = 'Assessment Summary Records folder of the class (check the ASRs signed by the learners and the assessor)';

function greeting(input: AssessorEmailInput): string {
  return `Dear ${input.noTrainer ? 'Team' : input.trainerNames.join(', ')},`;
}

const INTRO = 'Thank you for conducting and assessing this class. The signed Assessment Summary Records (ASR) of your learners are attached as one PDF.';
const SHEET_LINE = 'The signed attendance sheet of the class is attached too. Every ASR and attendance sheet is also saved in the class\'s Assessment Summary Records folder on Google Drive.';
const UPDATED_LINE = 'This replaces the email sent earlier: a record was signed after it.';
const intro = (input: AssessorEmailInput) =>
  [INTRO, input.updated ? UPDATED_LINE : '', input.attendanceSheetAttached ? SHEET_LINE : ''].filter(Boolean).join(' ');

export function assessorEmailText(input: AssessorEmailInput): string {
  const c = counts(input.learners);
  const lines: string[] = [];
  if (input.noTrainer) {
    lines.push('No trainer is recorded for this class in the LMS, so these records were not sent to a trainer. Assign the trainer on the class and forward this email to them.');
    lines.push('');
  }
  lines.push(greeting(input));
  lines.push('');
  lines.push(intro(input));
  lines.push('');
  lines.push(`Course Title: ${input.courseTitle}`);
  lines.push(`Course Code: ${input.courseCode}`);
  lines.push(`Course Run ID: ${input.runCode}`);
  lines.push(`Assessment Date: ${ddmmyyyy(input.assessmentDate)}`);
  if (input.startDate && input.startDate !== input.assessmentDate) {
    lines.push(`Class Dates: ${ddmmyyyy(input.startDate)} - ${ddmmyyyy(input.assessmentDate)}`);
  }
  if (input.classFolderUrl || input.summaryFolderUrl) {
    lines.push('');
    lines.push('Google Drive:');
    if (input.classFolderUrl) lines.push(`- ${CLASS_FOLDER_LABEL}: ${input.classFolderUrl}`);
    if (input.summaryFolderUrl) lines.push(`- ${SUMMARY_FOLDER_LABEL}: ${input.summaryFolderUrl}`);
  }
  lines.push('');
  lines.push(`Signed by the learner: ${c.learner}/${c.total} · by the assessor: ${c.trainer}/${c.total} · by both: ${c.both}/${c.total}`);
  lines.push('');
  input.learners.forEach((l, i) => {
    const learner = l.learnerSignDate ? `learner signed ${ddmmyyyy(l.learnerSignDate)}` : 'learner NOT signed';
    const trainer = l.trainerSignDate ? `assessor signed ${ddmmyyyy(l.trainerSignDate)}` : 'assessor NOT signed';
    lines.push(`${i + 1}. ${l.name}: ${learner}, ${trainer}${l.fileUrl ? ` - ${l.fileUrl}` : ''}`);
  });
  if (input.combinedFileUrl) {
    lines.push('');
    lines.push(`All records in one PDF: ${input.combinedFileUrl}`);
  }
  lines.push('');
  lines.push('Best regards,');
  lines.push(input.companyName);
  return lines.join('\n');
}

export function assessorEmailHtml(input: AssessorEmailInput): string {
  const c = counts(input.learners);
  const row = (label: string, value: string) =>
    `<tr><td style="padding:4px 12px 4px 0;color:#555">${escapeHtml(label)}</td><td style="padding:4px 0"><b>${escapeHtml(value)}</b></td></tr>`;
  const signed = (d: string | null) =>
    d ? `<span style="color:#15803d">Signed ${escapeHtml(ddmmyyyy(d))}</span>` : '<span style="color:#b91c1c">Not signed</span>';
  const learnerRows = input.learners.map((l, i) => `
    <tr>
      <td style="padding:6px 8px;border-top:1px solid #e5e7eb">${i + 1}</td>
      <td style="padding:6px 8px;border-top:1px solid #e5e7eb">${escapeHtml(l.name)}</td>
      <td style="padding:6px 8px;border-top:1px solid #e5e7eb">${signed(l.learnerSignDate)}</td>
      <td style="padding:6px 8px;border-top:1px solid #e5e7eb">${signed(l.trainerSignDate)}</td>
      <td style="padding:6px 8px;border-top:1px solid #e5e7eb">${l.fileUrl ? `<a href="${escapeHtml(l.fileUrl)}">Open PDF</a>` : '-'}</td>
    </tr>`).join('');
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#111">
${input.noTrainer ? '<p style="color:#b45309"><b>No trainer is recorded for this class in the LMS, so these records were not sent to a trainer. Assign the trainer on the class and forward this email to them.</b></p>' : ''}
<p>${escapeHtml(greeting(input))}</p>
<p>${escapeHtml(intro(input))}</p>
<table style="border-collapse:collapse;margin:8px 0 16px">
${row('Course Title', input.courseTitle)}
${row('Course Code', input.courseCode)}
${row('Course Run ID', input.runCode)}
${row('Assessment Date', ddmmyyyy(input.assessmentDate))}
${input.startDate && input.startDate !== input.assessmentDate ? row('Class Dates', `${ddmmyyyy(input.startDate)} - ${ddmmyyyy(input.assessmentDate)}`) : ''}
${row('Signed', `learner ${c.learner}/${c.total} · assessor ${c.trainer}/${c.total} · both ${c.both}/${c.total}`)}
</table>
${input.classFolderUrl || input.summaryFolderUrl ? `<p style="margin:0 0 4px"><b>Google Drive</b></p>
<ul style="margin:0 0 16px;padding-left:20px">
${input.classFolderUrl ? `<li style="margin:4px 0"><a href="${escapeHtml(input.classFolderUrl)}">Assessment Records folder of the class</a>: check all the assessments submitted by the learners</li>` : ''}
${input.summaryFolderUrl ? `<li style="margin:4px 0"><a href="${escapeHtml(input.summaryFolderUrl)}">Assessment Summary Records folder of the class</a>: check the ASRs signed by the learners and the assessor</li>` : ''}
</ul>` : ''}
<table style="border-collapse:collapse;font-size:13px">
<tr style="background:#f3f4f6"><th style="padding:6px 8px;text-align:left">#</th><th style="padding:6px 8px;text-align:left">Learner</th><th style="padding:6px 8px;text-align:left">Learner</th><th style="padding:6px 8px;text-align:left">Assessor</th><th style="padding:6px 8px;text-align:left">Record</th></tr>
${learnerRows}
</table>
${input.combinedFileUrl ? `<p><a href="${escapeHtml(input.combinedFileUrl)}">Open all records in one PDF</a></p>` : ''}
<p>Best regards,<br>${escapeHtml(input.companyName)}</p>
</div>`;
}

/** File name of the combined PDF, safe for Drive and email attachments. */
export function combinedFileName(courseCode: string | null, runCode: string | null): string {
  const parts = ['Assessment Summary Records', courseCode, runCode].filter((p): p is string => !!p && !!p.trim());
  return `${parts.join(' - ').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim()}.pdf`;
}
