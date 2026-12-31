import React from 'react';
import ClassStatusControl from './ClassStatusControl';
import type { DisplayFields } from '@/lib/class/upcomingDisplay';

interface Row extends DisplayFields {
    courseTitle: string;
    courseCode: string;
    courseRunId: string;
    classStatus: string;
    classType?: string;
    startDate: string;
    endDate: string;
    assignedTrainerLocal: string;
    enrolledLearners: number;
    provisionalLearners: number;
}

/** Unmatched bookings can change only their local status. Storefront classes are read-only. */
export function BookingClassRow({ run, onSaved }: { run: Row; onSaved: () => void }) {
    const booking = run.displayOnly === 'booking';
    const date = (iso: string) => iso.split('-').reverse().join('/');
    const badge = run.classStatus === 'Cancelled' ? 'bg-danger-bg text-danger'
        : run.classStatus === 'Confirmed' ? 'bg-success-bg text-success' : 'bg-warning-bg text-warning';
    return <tr className="border-b border-default text-sm text-on-surface-secondary">
        <td className="px-4 py-3">{run.courseRunId || '—'}</td>
        <td className="px-4 py-3">
            <div className="font-medium text-on-surface">{run.courseTitle}</div>
            <div className="mt-1 text-xs text-muted">{run.pendingReason ||
                (run.booking ? 'No matching course run.' : booking ? 'The linked course run was cancelled.' : 'Managed on the storefront.')}</div>
        </td>
        <td className="px-4 py-3 whitespace-nowrap">{run.courseCode}</td>
        <td className="px-4 py-3">{run.booking
            ? <ClassStatusControl run={{ ...run, id: '', booking: run.booking }} onSaved={onSaved} />
            : <span className={`inline-block rounded-md px-2 py-1 text-xs font-semibold whitespace-nowrap ${badge}`}>
            {run.classStatus}
        </span>}</td>
        <td className="px-4 py-3">{run.classType || '—'}</td>
        <td className="px-4 py-3">{date(run.startDate)}</td>
        <td className="px-4 py-3">{date(run.endDate)}</td>
        <LearnerCountCells run={run} />
        <td className="px-4 py-3">—</td>
        <td className="px-4 py-3">{run.assignedTrainerLocal || '—'}</td>
        <td className="px-4 py-3 text-xs text-muted" colSpan={4}>
            {booking ? 'Booking dates only. No scheduled sessions.' : 'View details in Admin Calendar.'}
        </td>
    </tr>;
}

export function LearnerCountCells({ run }: { run: Row }) {
    return <>
        <td className="px-4 py-2 text-sm text-center text-on-surface-secondary">{run.enrolledLearners + run.provisionalLearners}</td>
        <td className="px-3 py-2 whitespace-nowrap text-sm text-center font-medium tabular-nums">
            <span className="text-success" title="Enrolled"><span className="sr-only">Enrolled: </span>{run.enrolledLearners}</span>
            <span className="text-muted px-0.5" aria-hidden="true">/</span>
            <span className="text-danger" title="Provisional"><span className="sr-only">Provisional: </span>{run.provisionalLearners}</span>
        </td>
    </>;
}
