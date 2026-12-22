import React from 'react';
import type { SessionKpiData } from '../../lib/attendance/sessionKpis';

export type { SessionKpiData };

/**
 * Three per-session numbers a trainer reconciles: they should all be equal. Shared by
 * E-Attendance (TrainerAttendanceDashboard) and Class Records (ClassSessionCheck).
 */
const SessionKpis: React.FC<{ kpis: SessionKpiData }> = ({ kpis }) => {
  const { eAttendance, enrolments, manual, missingEAttendance, missingManual, staffSignIns, loading } = kpis;
  const notEnrolledSignIns = kpis.notEnrolledSignIns ?? [];
  const allMatch = !loading && enrolments > 0 && eAttendance === enrolments && manual === enrolments;
  const tiles: Array<{ label: string; value: number; hint: string }> = [
    { label: 'E-Attendance Taken', value: eAttendance, hint: "Trainees signed in on SSG for this session (the trainer's own sign-in is not counted)" },
    { label: 'Confirmed Enrolments', value: enrolments, hint: 'Confirmed SSG enrolments for this class (pending enrolment-form submissions are not counted)' },
    { label: 'Manual Attendance', value: manual, hint: 'Marked present in Manual Attendance Taking' },
  ];
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {tiles.map(t => {
          const off = !loading && enrolments > 0 && t.value !== enrolments;
          return (
            <div
              key={t.label}
              title={t.hint}
              className={`rounded-lg border px-4 py-3 bg-surface-elevated ${off ? 'border-warning/60' : allMatch ? 'border-success/60' : 'border-default'}`}
            >
              <div className="text-xs font-medium text-on-surface-secondary">{t.label}</div>
              <div className={`text-2xl font-bold mt-0.5 ${off ? 'text-warning' : 'text-on-surface'}`}>
                {loading ? <span className="inline-block h-6 w-8 rounded bg-surface animate-pulse align-middle" /> : t.value}
              </div>
            </div>
          );
        })}
      </div>
      {!loading && enrolments > 0 && (
        allMatch ? (
          <p className="text-sm text-success flex items-center gap-1.5">
            <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
            </svg>
            All three numbers match.
          </p>
        ) : (
          <div className="text-sm text-warning space-y-1">
            {missingEAttendance.length > 0 && (
              <p><span className="font-semibold">No e-attendance yet ({missingEAttendance.length}):</span> {missingEAttendance.join(', ')}</p>
            )}
            {missingManual.length > 0 && (
              <p><span className="font-semibold">Not marked present manually ({missingManual.length}):</span> {missingManual.join(', ')}</p>
            )}
            {notEnrolledSignIns.length > 0 && (
              <p>
                <span className="font-semibold">Signed in on SSG but not a confirmed enrolment of this class ({notEnrolledSignIns.length}):</span>{' '}
                {notEnrolledSignIns.join(', ')}. Counted in E-Attendance Taken; check their enrolment on SWDA Enrolment / TPGateway.
              </p>
            )}
            {notEnrolledSignIns.length === 0 && eAttendance > enrolments && (
              <p>More e-attendance than confirmed enrolments: someone signed in without a confirmed SSG enrolment (check SWDA Enrolment).</p>
            )}
            {missingEAttendance.length === 0 && missingManual.length === 0 && manual > enrolments && (
              <p>Manual attendance includes learners added by hand who are not in the SSG enrolments.</p>
            )}
          </div>
        )
      )}
      {!loading && staffSignIns.length > 0 && (
        <p className="text-xs text-muted">
          The E-Attendance list also shows the trainer&apos;s own sign-in ({staffSignIns.join(', ')}), which is not counted as a learner.
        </p>
      )}
    </div>
  );
};

export default SessionKpis;
