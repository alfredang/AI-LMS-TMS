import React, { useCallback, useEffect, useState } from 'react';
import { Icon, IconName } from '../ui/Icon';
import ClassSessionCheck from './ClassSessionCheck';

/**
 * A class's records for back-office staff, shown in the Completed Classes expanded
 * row, in Class Detail → Class Records, and in the Ongoing Classes expanded row
 * (the downloads from 7 PM on the last day):
 *   - Signed Attendance Sheet (PDF)       /api/trainer/attendance-sheet?format=pdf
 *   - Signed ASRs of the class (one PDF)  /api/assessments/summary-record-download
 *   - ASR Folder Link (each learner's signed ASR on Google Drive)
 *   - the trainers, then the class's sessions as tabs with each session's SSG
 *     E-Attendance Check (ClassSessionCheck), then every learner in the class
 *     (/api/admin/class-records)
 */

interface ClassRecordsLearner {
  enrollmentId: string;
  userId: string | null;
  name: string;
  email: string | null;
  nric: string;
  enrolmentStatus: string | null;
  assessmentStatus: string | null;
  sponsorship: string | null;
  sessionsPresent: number;
  asr: { learnerSigned: boolean; trainerSigned: boolean; fileUrl: string | null };
}

interface ClassRecords {
  courseRun: { courseRunId: string | null; courseCode: string | null; ssgCourseCode?: string | null };
  trainers: { name: string; email: string | null; source: 'Local' | 'TPG' }[];
  sessions: { total: number; withAttendance: number };
  learners: ClassRecordsLearner[];
  asr: { learnerSigned: number; trainerSigned: number; total: number };
}

/** Fetch a file from an authenticated endpoint and save it under the server's file name. */
async function downloadFrom(url: string, fallbackName: string): Promise<Response> {
  const res = await fetch(url);
  if (!res.ok) {
    const j = await res.json().catch(() => null);
    throw new Error(j?.error || 'Download failed');
  }
  const blob = await res.blob();
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || fallbackName;
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10000);
  return res;
}

const assessmentChip = (status: string | null) => {
  const s = (status || '').toLowerCase();
  if (s === 'competent' || s === 'passed') return 'bg-success-bg text-success';
  if (s.startsWith('not yet') || s === 'nyc' || s === 'failed') return 'bg-danger-bg text-danger';
  return 'bg-surface-elevated text-on-surface-secondary';
};

const btnBase = 'inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg border transition-colors disabled:opacity-50 disabled:cursor-not-allowed';

const ClassRecordsPanel: React.FC<{
  courseRunUuid: string;
  compact?: boolean;
  /** The Signed Attendance Sheet / Signed ASR / ASR Folder Link buttons. */
  showDownloads?: boolean;
  /** The trainers, the summary and the learner table. */
  showRoster?: boolean;
}> = ({ courseRunUuid, compact = false, showDownloads = true, showRoster = true }) => {
  const [data, setData] = useState<ClassRecords | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'attendance' | 'asr' | null>(null);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [folder, setFolder] = useState<{ url: string | null; reason: string | null; loading: boolean }>({ url: null, reason: null, loading: false });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/class-records?courseRunId=${encodeURIComponent(courseRunUuid)}`);
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) throw new Error(json?.error || `Error ${res.status}`);
      setData(json.data);
    } catch (e: any) {
      setError(e?.message || 'Could not load the class records');
    } finally {
      setLoading(false);
    }
  }, [courseRunUuid]);

  // The class's Assessment Summary Records folder on Drive (every learner's signed ASR)
  const loadFolder = useCallback(async () => {
    setFolder(prev => ({ ...prev, loading: true }));
    try {
      const res = await fetch(`/api/assessments/summary-record?courseRunId=${encodeURIComponent(courseRunUuid)}&folder=1`);
      const json = await res.json().catch(() => null);
      setFolder({
        url: res.ok && json?.success ? json.folderUrl || null : null,
        reason: res.ok && json?.success ? json.reason || null : (json?.error || 'The folder could not be found'),
        loading: false,
      });
    } catch {
      setFolder({ url: null, reason: 'The folder could not be found. Check your connection.', loading: false });
    }
  }, [courseRunUuid]);

  useEffect(() => { load(); if (showDownloads) loadFolder(); }, [load, loadFolder, showDownloads]);

  const downloadAttendance = async () => {
    setBusy('attendance');
    setMessage(null);
    try {
      await downloadFrom(`/api/trainer/attendance-sheet?courseRunId=${encodeURIComponent(courseRunUuid)}&format=pdf`, 'Attendance Sheet.pdf');
    } catch (e: any) {
      setMessage({ type: 'error', text: e?.message || 'Could not build the attendance sheet' });
    } finally {
      setBusy(null);
    }
  };

  const downloadAsr = async () => {
    setBusy('asr');
    setMessage(null);
    try {
      const res = await downloadFrom(`/api/assessments/summary-record-download?courseRunId=${encodeURIComponent(courseRunUuid)}`, 'Assessment Summary Records.pdf');
      const included = Number(res.headers.get('X-Asr-Included') || 0);
      const total = Number(res.headers.get('X-Asr-Learners') || 0);
      const errors = Number(res.headers.get('X-Asr-Errors') || 0);
      setMessage({
        type: errors ? 'error' : 'success',
        text: `Downloaded ${included} signed record${included === 1 ? '' : 's'} of ${total} learner${total === 1 ? '' : 's'} as one PDF.`
          + (errors ? ` ${errors} record${errors === 1 ? '' : 's'} could not be included.` : ''),
      });
    } catch (e: any) {
      setMessage({ type: 'error', text: e?.message || 'Download failed' });
    } finally {
      setBusy(null);
    }
  };

  if (loading) {
    return <div className="flex items-center gap-2 text-sm text-muted py-2"><Icon name={IconName.Spinner} className="w-4 h-4" /> Loading class records…</div>;
  }
  if (error || !data) {
    return (
      <div className="flex items-center gap-3 text-sm text-danger py-2">
        {error || 'Could not load the class records'}
        <button type="button" onClick={load} className="text-primary hover:underline">Retry</button>
      </div>
    );
  }

  const signedAny = data.learners.filter(l => l.asr.learnerSigned || l.asr.trainerSigned).length;

  return (
    <div className={compact ? 'space-y-3' : 'space-y-5'}>
      {showDownloads && (<>
      {/* Downloads */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={downloadAttendance}
          disabled={busy !== null || data.sessions.total === 0}
          title={data.sessions.total === 0 ? 'The class has no sessions' : 'Every session\'s signed attendance sheet, as one PDF'}
          className={`${btnBase} border-transparent bg-primary text-on-primary hover:opacity-90`}
        >
          <Icon name={busy === 'attendance' ? IconName.Spinner : IconName.Download} className="w-3.5 h-3.5" />
          {busy === 'attendance' ? 'Preparing…' : 'Signed Attendance Sheet (PDF)'}
        </button>
        <button
          type="button"
          onClick={downloadAsr}
          disabled={busy !== null || signedAny === 0}
          title={signedAny === 0 ? 'No Assessment Summary Record is signed in this class yet' : 'Every signed Assessment Summary Record of the class, as one PDF'}
          className={`${btnBase} border-transparent bg-primary text-on-primary hover:opacity-90`}
        >
          <Icon name={busy === 'asr' ? IconName.Spinner : IconName.Download} className="w-3.5 h-3.5" />
          {busy === 'asr' ? 'Preparing…' : `Signed ASR (PDF) · ${signedAny}/${data.learners.length}`}
        </button>
        {folder.url ? (
          <a
            href={folder.url}
            target="_blank"
            rel="noopener noreferrer"
            title="Open the class's Assessment Summary Records folder in Google Drive (each learner's signed ASR and the combined PDF)"
            className={`${btnBase} border-default bg-surface text-primary hover:bg-surface-hover`}
          >
            <Icon name={IconName.Folder} className="w-3.5 h-3.5" />
            ASR Folder Link
            <Icon name={IconName.ExternalLink} className="w-3 h-3" />
          </a>
        ) : (
          <button
            type="button"
            onClick={loadFolder}
            disabled={folder.loading}
            title={folder.reason || 'Find the class\'s Assessment Summary Records folder in Google Drive'}
            className={`${btnBase} border-default bg-surface text-muted hover:bg-surface-hover`}
          >
            <Icon name={folder.loading ? IconName.Spinner : IconName.Folder} className="w-3.5 h-3.5" />
            {folder.loading ? 'Finding folder…' : 'ASR Folder Link'}
          </button>
        )}
        {!folder.url && !folder.loading && folder.reason && (
          <span className="text-xs text-muted">{folder.reason}</span>
        )}
      </div>
      {message && (
        <p className={`text-xs ${message.type === 'error' ? 'text-danger' : 'text-success'}`}>{message.text}</p>
      )}
      </>)}

      {showRoster && (<>

      {/* Trainers + summary */}
      <div className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
        <div className="min-w-0">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted mr-2">Trainer{data.trainers.length === 1 ? '' : 's'}</span>
          {data.trainers.length === 0 ? (
            <span className="text-muted">No trainer assigned</span>
          ) : data.trainers.map((t, i) => (
            <span key={`${t.source}-${t.name}`} className="inline-flex items-center gap-1.5 mr-3">
              {i > 0 && <span className="text-muted">·</span>}
              <span className="font-medium text-on-surface">{t.name}</span>
              {t.email && <span className="text-on-surface-secondary">({t.email})</span>}
              <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${t.source === 'TPG' ? 'bg-info-bg text-info' : 'bg-surface-elevated text-on-surface-secondary'}`}>{t.source}</span>
            </span>
          ))}
        </div>
        <div className="text-on-surface-secondary">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted mr-2">Sessions</span>
          {data.sessions.total}
        </div>
        <div className="text-on-surface-secondary">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted mr-2">ASR signed</span>
          learner {data.asr.learnerSigned}/{data.asr.total} · trainer {data.asr.trainerSigned}/{data.asr.total}
        </div>
      </div>

      {/* Sessions: tabs + the open session's three numbers */}
      <ClassSessionCheck
        courseRunUuid={courseRunUuid}
        courseRunCode={data.courseRun?.courseRunId || null}
        courseCode={data.courseRun?.ssgCourseCode || data.courseRun?.courseCode || null}
      />

      {/* Learners */}
      {data.learners.length === 0 ? (
        <p className="text-sm text-muted">No learners in this class.</p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-default">
          <table className="w-full text-sm">
            <thead className="bg-surface-elevated">
              <tr>
                {['#', 'Learner', 'Email', 'NRIC', 'Attendance', 'Assessment', 'ASR'].map(h => (
                  <th key={h} className="px-3 py-2 text-left text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="bg-surface divide-y divide-default">
              {data.learners.map((l, i) => (
                <tr key={l.enrollmentId} className="hover:bg-surface-hover">
                  <td className="px-3 py-1.5 text-muted">{i + 1}</td>
                  <td className="px-3 py-1.5 font-medium text-on-surface whitespace-nowrap">
                    {l.name}
                    {(l.enrolmentStatus || '').toLowerCase() === 'cancelled' && (
                      <span className="ml-2 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-warning-bg text-warning" title="The TPGateway enrolment is Cancelled, but the learner attended or self-registered, so they are in the class">TPG Cancelled</span>
                    )}
                  </td>
                  <td className="px-3 py-1.5 text-on-surface-secondary">{l.email || '—'}</td>
                  <td className="px-3 py-1.5 text-on-surface-secondary font-mono text-xs">{l.nric || '—'}</td>
                  <td className="px-3 py-1.5 text-on-surface-secondary whitespace-nowrap">{l.sessionsPresent}/{data.sessions.total}</td>
                  <td className="px-3 py-1.5">
                    <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${assessmentChip(l.assessmentStatus)}`}>{l.assessmentStatus || 'Pending'}</span>
                  </td>
                  <td className="px-3 py-1.5 whitespace-nowrap text-xs">
                    <span className={l.asr.learnerSigned ? 'text-success' : 'text-muted'} title="Signed by the learner">{l.asr.learnerSigned ? '✓' : '○'} Learner</span>
                    <span className={`ml-2 ${l.asr.trainerSigned ? 'text-success' : 'text-muted'}`} title="Signed by the trainer (assessor)">{l.asr.trainerSigned ? '✓' : '○'} Trainer</span>
                    {l.asr.fileUrl && (
                      <a href={l.asr.fileUrl} target="_blank" rel="noopener noreferrer" className="ml-3 text-primary hover:underline">View ASR</a>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      </>)}
    </div>
  );
};

export default ClassRecordsPanel;
