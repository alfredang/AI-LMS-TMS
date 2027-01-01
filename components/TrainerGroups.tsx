import React, { useEffect, useState } from 'react';
import { TRAINER_GROUPS, type ApprovedTrainerStats, type RankMarks } from '@lib/trainers/approvedTrainerRankRule';

/**
 * A course's approved trainers in their five groups, in the order they are invited (user rule, 2027-01-01:
 * "Clearly specify the trainer group for each course"). Every course has its own groups.
 */
type Ranked = ApprovedTrainerStats & RankMarks;

export const TrainerGroups: React.FC<{ trainers: Ranked[]; lastNote?: string; lastAction?: React.ReactNode }> = ({ trainers, lastNote, lastAction }) => (
    <dl className="divide-y divide-default rounded-md border border-strong bg-surface text-sm">
        {TRAINER_GROUPS.map((g) => {
            // The default trainer may also be the default last trainer: named in both.
            const names = trainers.filter((t) => (g.id === 'last' ? t.isLast : t.group === g.id)).map((t) => t.name);
            return (
                <div key={g.id} className="grid gap-x-3 px-3 py-2 sm:grid-cols-[15rem_1fr]">
                    <dt>
                        <span className="font-semibold text-on-surface">{g.label}</span>
                        <span className="block text-xs text-muted">{g.when}</span>
                    </dt>
                    <dd className={names.length ? 'text-on-surface' : 'text-muted'}>
                        {names.join(', ') || (g.id === 'last' && lastNote ? '' : 'None')}
                        {g.id === 'last' && lastNote && <span className="text-xs text-muted"> {lastNote}</span>}
                        {g.id === 'last' && lastAction}
                    </dd>
                </div>
            );
        })}
    </dl>
);

/** The groups of a class's course, read from the server (staff only). Nothing shows until they are read. */
export const ClassTrainerGroups: React.FC<{ courseRunUuid: string }> = ({ courseRunUuid }) => {
    const [trainers, setTrainers] = useState<Ranked[]>([]);
    useEffect(() => {
        let cancelled = false;
        setTrainers([]);
        fetch(`/api/course/approved-trainer-ranking?courseRunUuid=${encodeURIComponent(courseRunUuid)}`)
            .then((r) => (r.ok ? r.json() : null))
            .then((json) => { if (!cancelled && json?.success) setTrainers(json.trainers || []); })
            .catch(() => undefined);
        return () => { cancelled = true; };
    }, [courseRunUuid]);
    return trainers.length ? <div className="mb-3"><TrainerGroups trainers={trainers} /></div> : null;
};
