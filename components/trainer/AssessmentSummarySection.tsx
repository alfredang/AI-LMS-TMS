import React, { useCallback, useEffect, useState } from 'react';
import { Card } from '../ui/Card';
import { Icon, IconName } from '../ui/Icon';
import { UserRole } from '@app-types';
import { useLms } from '@contexts/LmsContext';
import { AssessorSignatureDialog, LearnerSignatureDialog, AssessorRecord } from './AssessorSignatureForm';
import { QrOverlay, SignOnPhonePanel } from './SignOnPhone';
import { summaryTemplateUrl } from '@lib/assessment/summaryRecordTemplateRule';
import { signedOnAnotherDay } from '@lib/assessment/signOnPhoneRule';

/**
 * Assessment Summary Record (ASR) card on the course page.
 *
 * Learner view : sign the Candidate block (name / NRIC / signature / date).
 * Trainer view : per-learner roster — see who has signed, sign the Assessor
 *                block for each learner (or all at once).
 * Each signature regenerates the PDF from the course's ASR template with every
 * block signed so far, so once both have signed the file in the learner's
 * Assessment Records folder carries both names, NRICs, signatures and dates.
 * A manually signed copy can still be uploaded as a fallback.
 *
 * Phone signing (lib/assessment/signOnPhoneRule.ts): a learner can show their
 * own QR code and sign on their phone; the trainer can show the class QR code
 * (learners sign in on their phone and sign), or sign every Assessor block on
 * their own phone. Trainers and staff can download every signed record as one
 * PDF; the same file is saved in the class's Assessment Records folder and
 * emailed to the assessor at 7 PM on the class's last day.
 */

interface Course {
    id: string;
    title: string;
    courseCode: string;
    courseRunId: string;
    assessmentSummaryRecordUrl?: string;
}

interface AssessmentSummarySectionProps {
    course: Course;
    userRole: UserRole;
    courseRunUuid: string;
}

interface PartyState {
    name: string | null;
    nric: string | null;
    signDate: string | null;
    signedAt: string | null;
}

interface RecordView {
    id: string;
    learnerUserId: string;
    learner: PartyState | null;
    trainer: (PartyState & { userId: string | null }) | null;
    file: { id: string; url: string; name: string | null; generatedAt: string | null } | null;
}

/** Signed, but the PDF is missing or predates the latest signature. */
const pdfIsStale = (rec: RecordView | null): boolean => {
    if (!rec || (!rec.learner && !rec.trainer)) return false;
    if (!rec.file?.generatedAt) return true;
    const generated = Date.parse(rec.file.generatedAt);
    return [rec.learner?.signedAt, rec.trainer?.signedAt].some(t => !!t && Date.parse(t) > generated);
};

interface LearnerStatus {
    learnerUserId: string;
    learnerName: string;
    email: string | null;
    record: RecordView | null;
}

interface RunInfo {
    startDate: string | null;
    endDate: string | null;
    templateUrl: string | null;
    hasTemplate: boolean;
}

const todayIso = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Class end date when it has passed, else today. */
const defaultSignDate = (run: RunInfo | null) => {
    const today = todayIso();
    return run?.endDate && run.endDate <= today ? run.endDate : today;
};

const fmtDate = (iso: string | null | undefined) => {
    if (!iso) return '';
    const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
};

const dateInputClass =
    'border border-strong rounded px-2 py-1 text-xs bg-surface text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/30';

const ContentSection: React.FC<{ title?: string; children: React.ReactNode; className?: string; collapsible?: boolean; defaultOpen?: boolean }> = ({ title, children, className, collapsible = false, defaultOpen = true }) => {
    const [open, setOpen] = useState(defaultOpen);
    if (collapsible && title) {
        return (
            <Card className={`p-6 ${className}`}>
                <button
                    type="button"
                    onClick={() => setOpen(prev => !prev)}
                    className="w-full flex items-center justify-between text-left"
                    aria-expanded={open}
                >
                    <h3 className="text-xl font-bold text-on-surface">{title}</h3>
                    <Icon
                        name={IconName.ChevronDown}
                        className={`w-5 h-5 text-muted transition-transform duration-200 ${open ? 'rotate-0' : '-rotate-90'}`}
                    />
                </button>
                {open && <div className="mt-4">{children}</div>}
            </Card>
        );
    }
    return (
        <Card className={`p-6 ${className}`}>
            {title && <h3 className="text-xl font-bold mb-4 text-on-surface">{title}</h3>}
            {children}
        </Card>
    );
};

type Signatures = Record<string, { learner: string | null; trainer: string | null }>;

/** The drawn signature as it sits on the record. */
const SignatureThumb: React.FC<{ png: string | null | undefined; alt: string }> = ({ png, alt }) => (
    png ? (
        <span className="mt-1 inline-flex rounded border border-default bg-white px-1">{/* design-tokens-allow */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={png} alt={alt} className="h-8 max-w-[8rem] object-contain" />
        </span>
    ) : null
);

/** The date written on the record and, when it was signed on another day, that day too. */
const SignedBadge: React.FC<{ party: PartyState | null; label: string }> = ({ party, label }) => {
    if (!party) {
        return (
            <span className="inline-flex items-center gap-1 text-xs text-muted">
                <span className="inline-block w-3.5 h-3.5 rounded-full border border-strong" />
                {label} pending
            </span>
        );
    }
    const otherDay = signedOnAnotherDay(party.signDate, party.signedAt);
    return (
        <span className="inline-flex flex-col items-start" title={party.name || undefined}>
            <span className="inline-flex items-center gap-1 text-xs font-medium text-success">
                <Icon name={IconName.CheckCircle} className="w-4 h-4" />
                {label} signed {fmtDate(otherDay || party.signDate)}
            </span>
            {otherDay && <span className="text-[11px] text-muted">Date on the record: {fmtDate(party.signDate)}</span>}
        </span>
    );
};

const PdfLink: React.FC<{ file: RecordView['file'] }> = ({ file }) => (
    file ? (
        <a
            href={file.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
            title={file.name || 'Signed Assessment Summary Record'}
        >
            <Icon name={IconName.ExternalLink} className="w-3.5 h-3.5" /> Signed PDF
        </a>
    ) : (
        <span className="text-xs text-muted">—</span>
    )
);

export const AssessmentSummarySection: React.FC<AssessmentSummarySectionProps> = ({
    course,
    userRole,
    courseRunUuid
}) => {
    const { currentUser } = useLms();
    const isLearner = userRole === UserRole.Learner;
    const isTrainerSide = userRole === UserRole.Trainer || userRole === UserRole.Admin || userRole === UserRole.Developer || userRole === UserRole.TrainingProvider;

    // Signing state
    const [run, setRun] = useState<RunInfo | null>(null);
    const [myRecord, setMyRecord] = useState<RecordView | null>(null);
    const [hasLearnerSignature, setHasLearnerSignature] = useState(false);
    const [learners, setLearners] = useState<LearnerStatus[]>([]);
    const [signatures, setSignatures] = useState<Signatures>({});
    const [loading, setLoading] = useState(false);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [signDate, setSignDate] = useState(todayIso());
    const [signing, setSigning] = useState<Set<string>>(new Set());
    const [signError, setSignError] = useState<string | null>(null);
    const [signNotice, setSignNotice] = useState<string | null>(null);
    // Signature saved, but the PDF could not be (re)generated.
    const [signWarning, setSignWarning] = useState<string | null>(null);
    const [regenerating, setRegenerating] = useState(false);

    // Dialogs
    const [showLearnerDialog, setShowLearnerDialog] = useState(false);
    const [showAssessorDialog, setShowAssessorDialog] = useState(false);
    const [showSignDemo, setShowSignDemo] = useState(false);
    // Phone signing: the learner's own QR, the class QR for learners, the trainer's own QR.
    const [showMyPhoneQr, setShowMyPhoneQr] = useState(false);
    const [showClassQr, setShowClassQr] = useState(false);
    const [showAssessorPhoneQr, setShowAssessorPhoneQr] = useState(false);
    const [downloading, setDownloading] = useState(false);
    const [assessor, setAssessor] = useState<AssessorRecord | null>(null);
    const [assessorLoaded, setAssessorLoaded] = useState(false);
    const [pendingSign, setPendingSign] = useState<'self' | string[] | null>(null);

    // Manual upload fallback
    const [selectedLearner, setSelectedLearner] = useState<string>('');
    const [isUploading, setIsUploading] = useState(false);
    const [uploadError, setUploadError] = useState<string | null>(null);
    const [uploadSuccess, setUploadSuccess] = useState(false);

    const loadStatus = useCallback(async () => {
        if (!courseRunUuid) return;
        setLoading(true);
        setLoadError(null);
        try {
            const res = await fetch(`/api/assessments/summary-record?courseRunId=${encodeURIComponent(courseRunUuid)}${isLearner ? '&view=learner' : ''}`);
            const json = await res.json();
            if (!res.ok || !json?.success) throw new Error(json?.error || 'Failed to load signing status');
            setRun(json.run || null);
            setSignDate(prev => (prev === todayIso() ? defaultSignDate(json.run) : prev));
            if (Array.isArray(json.learners)) setLearners(json.learners);
            if (json.record !== undefined) setMyRecord(json.record);
            if (typeof json.hasSignature === 'boolean') setHasLearnerSignature(json.hasSignature);
            if (json.signatures && typeof json.signatures === 'object') setSignatures(json.signatures);
        } catch (e: any) {
            setLoadError(e.message || 'Failed to load signing status');
        } finally {
            setLoading(false);
        }
    }, [courseRunUuid, isLearner]);

    useEffect(() => { loadStatus(); }, [loadStatus]);

    // ASR Folder Link: the class's Assessment Summary Records folder on Drive (trainer / staff)
    const [asrFolder, setAsrFolder] = useState<{ url: string | null; reason: string | null; loading: boolean }>({ url: null, reason: null, loading: false });
    const loadAsrFolder = useCallback(async () => {
        if (!courseRunUuid || isLearner) return;
        setAsrFolder(prev => ({ ...prev, loading: true }));
        try {
            const res = await fetch(`/api/assessments/summary-record?courseRunId=${encodeURIComponent(courseRunUuid)}&folder=1`);
            const json = await res.json().catch(() => null);
            setAsrFolder({
                url: res.ok && json?.success ? json.folderUrl || null : null,
                reason: res.ok && json?.success ? json.reason || null : (json?.error || 'The folder could not be found'),
                loading: false,
            });
        } catch {
            setAsrFolder({ url: null, reason: 'The folder could not be found. Check your connection.', loading: false });
        }
    }, [courseRunUuid, isLearner]);

    useEffect(() => { if (isTrainerSide) loadAsrFolder(); }, [isTrainerSide, loadAsrFolder]);

    // While the class QR code is on screen, keep the signed counts current.
    useEffect(() => {
        if (!showClassQr) return;
        const timer = setInterval(() => { loadStatus(); }, 10000);
        return () => clearInterval(timer);
    }, [showClassQr, loadStatus]);

    // Trainer side: the caller's assessor block (drives the button label).
    useEffect(() => {
        if (!isTrainerSide) return;
        let cancelled = false;
        fetch('/api/trainer/assessor-signature')
            .then(r => r.json())
            .then(json => {
                if (cancelled) return;
                setAssessor(json?.success && json.exists && json.data?.signature_png ? json.data : null);
            })
            .catch(() => !cancelled && setAssessor(null))
            .finally(() => !cancelled && setAssessorLoaded(true));
        return () => { cancelled = true; };
    }, [isTrainerSide]);

    if (!isTrainerSide && !isLearner) return null;

    // ── Signing ────────────────────────────────────────────────────────────

    const withSigning = (key: string, on: boolean) =>
        setSigning(prev => { const n = new Set(prev); on ? n.add(key) : n.delete(key); return n; });

    const postSign = async (body: Record<string, unknown>) => {
        const res = await fetch('/api/assessments/summary-record', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ courseRunId: courseRunUuid, signDate, ...body }),
        });
        const json = await res.json();
        if (!res.ok || !json?.success) {
            const err = new Error(json?.error || 'Signing failed') as Error & { code?: string };
            err.code = json?.code;
            throw err;
        }
        return json;
    };

    const signAsLearner = async (signed = true) => {
        setSignError(null);
        setSignNotice(null);
        setSignWarning(null);
        withSigning('self', true);
        try {
            const json = await postSign({ party: 'learner', signed });
            setMyRecord(json.record || null);
            setSignNotice(signed ? 'Your signature has been added to the Assessment Summary Record.' : 'Your signature has been removed.');
            if (json.generationError) setSignWarning(`Your signature is saved, but the signed PDF could not be updated yet: ${json.generationError}. Please let your trainer know.`);
        } catch (e: any) {
            if (e.code === 'NO_LEARNER_SIGNATURE' || e.code === 'NO_SIGNATURE') {
                setPendingSign('self');
                setShowLearnerDialog(true);
            } else {
                setSignError(e.message || 'Signing failed');
            }
        } finally {
            withSigning('self', false);
        }
    };

    const signAsTrainer = async (learnerUserIds: string[], signed = true) => {
        if (learnerUserIds.length === 0) return;
        setSignError(null);
        setSignNotice(null);
        setSignWarning(null);
        if (signed && assessorLoaded && !assessor) {
            setPendingSign(learnerUserIds);
            setShowAssessorDialog(true);
            return;
        }
        learnerUserIds.forEach(id => withSigning(id, true));
        const failures: string[] = [];
        const warnings = new Set<string>();
        let done = 0;
        for (const learnerUserId of learnerUserIds) {
            try {
                const json = await postSign({ party: 'trainer', learnerUserId, signed });
                setLearners(prev => prev.map(l => (l.learnerUserId === learnerUserId ? { ...l, record: json.record || null } : l)));
                if (json.generationError) warnings.add(json.generationError);
                done++;
            } catch (e: any) {
                if (e.code === 'NO_ASSESSOR_PROFILE' || e.code === 'NO_SIGNATURE') {
                    learnerUserIds.forEach(id => withSigning(id, false));
                    setPendingSign(learnerUserIds);
                    setShowAssessorDialog(true);
                    return;
                }
                const name = learners.find(l => l.learnerUserId === learnerUserId)?.learnerName || learnerUserId;
                failures.push(`${name}: ${e.message || 'failed'}`);
            } finally {
                withSigning(learnerUserId, false);
            }
        }
        if (failures.length) setSignError(failures.join(' · '));
        if (done > 0) setSignNotice(signed ? `Assessor signature added for ${done} learner${done === 1 ? '' : 's'}.` : `Assessor signature removed for ${done} learner${done === 1 ? '' : 's'}.`);
        if (warnings.size) setSignWarning(`Signatures are saved, but the signed PDF could not be updated: ${[...warnings].join(' · ')}`);
    };

    const handleLearnerSaved = (rec: AssessorRecord) => {
        setShowLearnerDialog(false);
        setHasLearnerSignature(!!rec.signature_png);
        if (pendingSign === 'self' && rec.signature_png) {
            setPendingSign(null);
            signAsLearner(true);
        } else {
            setPendingSign(null);
        }
    };

    const handleAssessorSaved = (rec: AssessorRecord) => {
        setShowAssessorDialog(false);
        setAssessor(rec.signature_png ? rec : null);
        if (Array.isArray(pendingSign) && rec.signature_png) {
            const ids = pendingSign;
            setPendingSign(null);
            // The record is saved server-side; sign straight away.
            (async () => {
                ids.forEach(id => withSigning(id, true));
                let done = 0;
                const failures: string[] = [];
                const warnings = new Set<string>();
                for (const learnerUserId of ids) {
                    try {
                        const json = await postSign({ party: 'trainer', learnerUserId, signed: true });
                        setLearners(prev => prev.map(l => (l.learnerUserId === learnerUserId ? { ...l, record: json.record || null } : l)));
                        if (json.generationError) warnings.add(json.generationError);
                        done++;
                    } catch (e: any) {
                        failures.push(e.message || 'failed');
                    } finally {
                        withSigning(learnerUserId, false);
                    }
                }
                if (failures.length) setSignError(failures.join(' · '));
                if (done > 0) setSignNotice(`Assessor signature added for ${done} learner${done === 1 ? '' : 's'}.`);
                if (warnings.size) setSignWarning(`Signatures are saved, but the signed PDF could not be updated: ${[...warnings].join(' · ')}`);
            })();
        } else {
            setPendingSign(null);
        }
    };

    /** Every signed record of the class as one PDF (also saved in the class folder on Drive). */
    const downloadAll = async () => {
        setSignError(null);
        setSignNotice(null);
        setSignWarning(null);
        setDownloading(true);
        try {
            const res = await fetch(`/api/assessments/summary-record-download?courseRunId=${encodeURIComponent(courseRunUuid)}`);
            if (!res.ok) {
                const j = await res.json().catch(() => null);
                throw new Error(j?.error || 'Download failed');
            }
            const blob = await res.blob();
            const disposition = res.headers.get('Content-Disposition') || '';
            const name = disposition.match(/filename="([^"]+)"/)?.[1] || 'Assessment Summary Records.pdf';
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = name;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 10000);
            const included = Number(res.headers.get('X-Asr-Included') || 0);
            const total = Number(res.headers.get('X-Asr-Learners') || 0);
            setSignNotice(`Downloaded ${included} signed record${included === 1 ? '' : 's'} of ${total} learner${total === 1 ? '' : 's'} as one PDF. A copy is saved in the class's Assessment Records folder.`);
            if (Number(res.headers.get('X-Asr-Errors') || 0) > 0) setSignWarning('Some records could not be included: refresh, then use Generate PDFs and download again.');
            loadStatus();
        } catch (e: any) {
            setSignError(e.message || 'Download failed');
        } finally {
            setDownloading(false);
        }
    };

    const regeneratePdfs = async () => {
        setSignError(null);
        setSignNotice(null);
        setSignWarning(null);
        setRegenerating(true);
        try {
            const json = await postSign({ action: 'regenerate' });
            if (Array.isArray(json.learners)) setLearners(json.learners);
            if (json.regenerated > 0) setSignNotice(`Generated ${json.regenerated} signed PDF${json.regenerated === 1 ? '' : 's'}.`);
            if (json.errors?.length) setSignWarning(`Some PDFs could not be generated: ${json.errors.join(' · ')}`);
        } catch (e: any) {
            setSignError(e.message || 'PDF generation failed');
        } finally {
            setRegenerating(false);
        }
    };

    // ── Manual upload fallback ─────────────────────────────────────────────

    const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        let studentName: string | undefined;
        if (isLearner) {
            studentName = currentUser?.fullName;
            if (!studentName) {
                setUploadError('Unable to identify your name; please refresh and try again.');
                return;
            }
        } else {
            if (!selectedLearner) return;
            const learner = learners.find(l => l.learnerUserId === selectedLearner);
            if (!learner) return;
            studentName = learner.learnerName;
        }

        setIsUploading(true);
        setUploadError(null);
        setUploadSuccess(false);

        const formData = new FormData();
        formData.append('file', file);
        formData.append('studentName', studentName);
        formData.append('courseRunId', courseRunUuid);

        try {
            const res = await fetch('/api/trainer/upload-summary-record', { method: 'POST', body: formData });
            const result = await res.json();
            if (result.success) setUploadSuccess(true);
            else setUploadError(result.error || 'Upload failed');
        } catch {
            setUploadError('An error occurred during upload');
        } finally {
            setIsUploading(false);
            if (e.target) e.target.value = '';
        }
    };

    const templateUrl = summaryTemplateUrl(course.assessmentSummaryRecordUrl) || run?.templateUrl || '';
    const noTemplate = run !== null && !templateUrl;

    const unsignedLearners = learners.filter(l => !l.record?.trainer).map(l => l.learnerUserId);
    const bothSignedCount = learners.filter(l => l.record?.learner && l.record?.trainer).length;
    const learnerSignedCount = learners.filter(l => l.record?.learner).length;
    const trainerSignedCount = learners.filter(l => l.record?.trainer).length;
    const stalePdfCount = learners.filter(l => pdfIsStale(l.record)).length;

    return (
        <ContentSection title="Assessment Summary Record" collapsible defaultOpen={userRole !== UserRole.Trainer}>
            <div className="space-y-4">
                {templateUrl && (
                    <a
                        href={templateUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors"
                    >
                        <Icon name={IconName.ExternalLink} className="w-6 h-6 text-primary flex-shrink-0" />
                        <div className="flex-1 min-w-0">
                            <p className="font-semibold text-on-surface">Assessment Summary Record Template</p>
                            <p className="text-xs text-muted">Click to open template</p>
                        </div>
                    </a>
                )}

                {noTemplate && (
                    <p className="text-xs text-warning bg-warning-bg border border-amber-200 dark:border-amber-800 rounded-md p-3">
                        This course has no Assessment Summary Record template yet. Signing still works and every signature is saved, but the signed PDF is made only once staff set the template on the course. You can also upload a manually signed copy below.
                    </p>
                )}

                {/* ── Learner: sign the Candidate block ─────────────────────── */}
                {isLearner && (
                    <div className="p-4 bg-info-bg rounded-lg border border-blue-100 dark:border-blue-800 space-y-3">
                        <div className="flex items-start justify-between gap-3 flex-wrap">
                            <div>
                                <h4 className="text-sm font-bold text-blue-900 dark:text-blue-100 uppercase tracking-wider">Sign your Assessment Summary Record</h4>
                                <p className="text-xs text-blue-800/80 dark:text-blue-200/80 mt-1">
                                    Your name, NRIC (last 3 digits and letter), signature and the date are placed in the Candidate block of the record. Your trainer signs the Assessor block; the PDF carries both once you have both signed.
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => { setPendingSign(null); setShowLearnerDialog(true); }}
                                title={hasLearnerSignature ? 'Edit your saved name, NRIC and signature' : 'Set up your name, NRIC and signature'}
                                className={`inline-flex items-center gap-1.5 text-xs px-3 py-1 rounded-full border transition-colors ${
                                    hasLearnerSignature
                                        ? 'text-warning bg-warning-bg border-amber-200 hover:bg-amber-100 dark:border-amber-800 dark:hover:bg-amber-900/40'
                                        : 'text-on-surface-secondary bg-surface border-default hover:bg-surface-hover'
                                }`}
                            >
                                <Icon name={IconName.Edit} className="w-3.5 h-3.5" />
                                {hasLearnerSignature ? 'Learner Signature' : 'Set Up Signature'}
                            </button>
                        </div>

                        <div className="flex items-start gap-4 flex-wrap">
                            <div className="flex flex-col">
                                <SignedBadge party={myRecord?.learner || null} label="Learner" />
                                <SignatureThumb png={currentUser?.id ? signatures[currentUser.id]?.learner : null} alt="Your signature on the record" />
                            </div>
                            <SignedBadge party={myRecord?.trainer || null} label="Trainer" />
                            <PdfLink file={myRecord?.file || null} />
                        </div>

                        <div className="flex items-center gap-3 flex-wrap">
                            {!myRecord?.learner && (
                                <label className="flex items-center gap-2 text-xs text-on-surface-secondary">
                                    Date
                                    <input type="date" value={signDate} onChange={e => setSignDate(e.target.value)} className={dateInputClass} />
                                </label>
                            )}
                            {myRecord?.learner ? (
                                <button
                                    type="button"
                                    onClick={() => signAsLearner(false)}
                                    disabled={signing.has('self')}
                                    className="inline-flex items-center gap-2 px-3 py-1.5 text-xs border border-strong rounded text-on-surface-secondary hover:bg-surface-hover disabled:opacity-50"
                                >
                                    {signing.has('self') && <Icon name={IconName.Spinner} className="w-3.5 h-3.5 animate-spin" />}
                                    Remove my signature
                                </button>
                            ) : (
                                <button
                                    type="button"
                                    onClick={() => signAsLearner(true)}
                                    disabled={signing.has('self') || loading}
                                    className="inline-flex items-center gap-2 px-4 py-1.5 text-xs font-semibold rounded-lg bg-primary text-white hover:bg-primary-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                                >
                                    {signing.has('self') ? <Icon name={IconName.Spinner} className="w-3.5 h-3.5 animate-spin" /> : <Icon name={IconName.Edit} className="w-3.5 h-3.5" />}
                                    {signing.has('self') ? 'Signing…' : 'Sign Assessment Summary Record'}
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => setShowMyPhoneQr(v => !v)}
                                title="Show a QR code: scan it with your phone and sign there with your finger"
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-strong text-on-surface-secondary hover:bg-surface-hover transition-colors"
                                aria-expanded={showMyPhoneQr}
                            >
                                <Icon name={IconName.QrCode} className="w-3.5 h-3.5" />
                                {showMyPhoneQr ? 'Hide QR code' : 'Sign on my phone'}
                            </button>
                        </div>
                        {showMyPhoneQr && (
                            <div className="rounded-lg border border-default bg-surface p-4">
                                <SignOnPhonePanel
                                    kind="learner"
                                    courseRunId={courseRunUuid}
                                    hint="Scan with your phone, check your name and NRIC, sign with your finger and tap Sign. This page updates by itself."
                                    onRecordSigned={() => { loadStatus(); setSignNotice('Your Assessment Summary Record was signed on your phone.'); }}
                                    onSignatureSaved={() => setHasLearnerSignature(true)}
                                />
                            </div>
                        )}
                    </div>
                )}

                {/* ── Trainer side: roster + Assessor block ─────────────────── */}
                {isTrainerSide && (
                    <div className="p-4 bg-info-bg rounded-lg border border-blue-100 dark:border-blue-800 space-y-3">
                        <div className="flex items-center justify-between gap-3 flex-wrap">
                            <div>
                                <h4 className="text-sm font-bold text-blue-900 dark:text-blue-100 uppercase tracking-wider">Sign the Assessment Summary Records</h4>
                                <p className="text-xs text-blue-800/80 dark:text-blue-200/80 mt-1">
                                    Your assessor name, NRIC (last 3 digits and letter), signature and the date go into the Assessor block of each learner&apos;s record. Learners sign their own Candidate block from their course page.
                                </p>
                            </div>
                            <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-[11px] text-muted">
                                    Learner {learnerSignedCount}/{learners.length} · Trainer {trainerSignedCount}/{learners.length} · Both {bothSignedCount}/{learners.length}
                                </span>
                                {/* How-to video for signing the ASR online */}
                                <button
                                    type="button"
                                    onClick={() => setShowSignDemo(true)}
                                    title="Watch a short demo of signing the Assessment Summary Record online"
                                    className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
                                >
                                    <Icon name={IconName.Video} className="w-4 h-4" />
                                    Watch Demo
                                </button>
                                <button
                                    type="button"
                                    onClick={loadStatus}
                                    disabled={loading}
                                    title="Refresh signing status"
                                    className="inline-flex items-center gap-1.5 text-xs font-semibold px-3.5 py-1.5 rounded-full bg-blue-600 text-white shadow-sm hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                                >
                                    <Icon name={IconName.Sync} className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                                    {loading ? 'Refreshing...' : 'Refresh'}
                                </button>
                                <button
                                    type="button"
                                    onClick={() => { setPendingSign(null); setShowAssessorDialog(true); }}
                                    disabled={!assessorLoaded}
                                    title={assessor ? `Assessor: ${assessor.assessor_name} — click to edit` : 'Set up your assessor name, NRIC, date and signature'}
                                    className={`inline-flex items-center gap-1.5 text-xs px-3 py-1 rounded-full border transition-colors disabled:opacity-50 ${
                                        assessor
                                            ? 'text-warning bg-warning-bg border-amber-200 hover:bg-amber-100 dark:border-amber-800 dark:hover:bg-amber-900/40'
                                            : 'text-on-surface-secondary bg-surface border-default hover:bg-surface-hover'
                                    }`}
                                >
                                    <Icon name={IconName.Edit} className="w-3.5 h-3.5" />
                                    {assessor ? 'Trainer Signature' : 'Set Up Signature'}
                                </button>
                                <label className="flex items-center gap-2 text-xs text-on-surface-secondary">
                                    Date
                                    <input type="date" value={signDate} onChange={e => setSignDate(e.target.value)} className={dateInputClass} />
                                </label>
                            </div>
                        </div>

                        {/* Phone signing + download */}
                        <div className="flex items-center gap-2 flex-wrap">
                                <button
                                    type="button"
                                    onClick={() => setShowClassQr(true)}
                                    title="Show the class QR code: learners scan it, sign in with their email code and sign their record on their phone"
                                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg border border-strong bg-surface text-on-surface-secondary hover:bg-surface-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                                >
                                    <Icon name={IconName.QrCode} className="w-3.5 h-3.5" />
                                    Learner QR
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setShowAssessorPhoneQr(true)}
                                    disabled={unsignedLearners.length === 0}
                                    title="Show your own QR code: sign every unsigned Assessor block on your phone"
                                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg border border-strong bg-surface text-on-surface-secondary hover:bg-surface-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                                >
                                    <Icon name={IconName.QrCode} className="w-3.5 h-3.5" />
                                    Sign on Phone
                                </button>
                                <button
                                    type="button"
                                    onClick={downloadAll}
                                    disabled={downloading || learners.every(l => !l.record?.learner && !l.record?.trainer)}
                                    title="Download every signed Assessment Summary Record of this class as one PDF"
                                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-primary text-on-primary hover:bg-primary-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                                >
                                    <Icon name={downloading ? IconName.Spinner : IconName.Download} className={`w-3.5 h-3.5 ${downloading ? 'animate-spin' : ''}`} />
                                    {downloading ? 'Preparing…' : `Download ASR (${learners.filter(l => l.record?.learner || l.record?.trainer).length})`}
                                </button>
                                {/* The class's Assessment Summary Records folder on Google Drive */}
                                {asrFolder.url ? (
                                    <a
                                        href={asrFolder.url}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        title="Open the class's Assessment Summary Records folder in Google Drive (every learner's signed record and the combined PDF)"
                                        className="inline-flex items-center gap-1.5 text-xs font-semibold px-3.5 py-1.5 rounded-lg border border-default bg-surface text-primary hover:bg-surface-hover transition-colors"
                                    >
                                        <Icon name={IconName.Folder} className="w-3.5 h-3.5" />
                                        ASR Folder Link
                                    </a>
                                ) : (
                                    <button
                                        type="button"
                                        onClick={loadAsrFolder}
                                        disabled={asrFolder.loading}
                                        title={asrFolder.reason || 'Find the class\'s Assessment Summary Records folder in Google Drive'}
                                        className="inline-flex items-center gap-1.5 text-xs font-semibold px-3.5 py-1.5 rounded-lg border border-default bg-surface text-muted hover:bg-surface-hover transition-colors disabled:opacity-60"
                                    >
                                        <Icon name={asrFolder.loading ? IconName.Spinner : IconName.Folder} className={`w-3.5 h-3.5 ${asrFolder.loading ? 'animate-spin' : ''}`} />
                                        {asrFolder.loading ? 'Finding folder…' : 'ASR Folder Link'}
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={() => signAsTrainer(unsignedLearners, true)}
                                    disabled={unsignedLearners.length === 0 || signing.size > 0}
                                    className="inline-flex items-center gap-2 px-4 py-1.5 text-xs font-semibold rounded-lg bg-green-700 text-white hover:bg-green-800 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                                >
                                    {signing.size > 0 ? <Icon name={IconName.Spinner} className="w-3.5 h-3.5 animate-spin" /> : <Icon name={IconName.CheckCircle} className="w-3.5 h-3.5" />}
                                    Sign All ({unsignedLearners.length})
                                </button>
                                {stalePdfCount > 0 && (
                                    <button
                                        type="button"
                                        onClick={regeneratePdfs}
                                        disabled={regenerating || signing.size > 0 || noTemplate}
                                        title="Rebuild the signed PDF for records whose PDF is missing or out of date"
                                        className="inline-flex items-center gap-2 px-4 py-1.5 text-xs font-semibold rounded-lg bg-amber-700 text-white hover:bg-amber-800 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                                    >
                                        <Icon name={regenerating ? IconName.Spinner : IconName.Sync} className={`w-3.5 h-3.5 ${regenerating ? 'animate-spin' : ''}`} />
                                        {regenerating ? 'Generating…' : `Generate PDFs (${stalePdfCount})`}
                                    </button>
                                )}
                        </div>

                        {loadError && <p className="text-xs text-danger">{loadError}</p>}

                        {learners.length === 0 && !loading && !loadError && (
                            <p className="text-xs text-muted">No enrolled learners in this class.</p>
                        )}

                        {learners.length > 0 && (
                            <div className="overflow-x-auto rounded-md border border-default bg-surface">
                                <table className="min-w-full text-sm">
                                    <thead className="bg-surface-elevated text-[11px] uppercase tracking-wider text-muted">
                                        <tr>
                                            <th className="text-left px-3 py-2 font-semibold">Learner</th>
                                            <th className="text-left px-3 py-2 font-semibold">Learner Sign</th>
                                            <th className="text-left px-3 py-2 font-semibold">Trainer Sign</th>
                                            <th className="text-left px-3 py-2 font-semibold">PDF</th>
                                            <th className="text-right px-3 py-2 font-semibold">Action</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-default">
                                        {learners.map(l => {
                                            const busy = signing.has(l.learnerUserId);
                                            const trainerSigned = !!l.record?.trainer;
                                            return (
                                                <tr key={l.learnerUserId}>
                                                    <td className="px-3 py-2">
                                                        <div className="font-medium text-on-surface">{l.learnerName}</div>
                                                        {l.email && <div className="text-[11px] text-muted">{l.email}</div>}
                                                    </td>
                                                    <td className="px-3 py-2 align-top">
                                                        <div className="flex flex-col items-start">
                                                            <SignedBadge party={l.record?.learner || null} label="Learner" />
                                                            <SignatureThumb png={signatures[l.learnerUserId]?.learner} alt={`${l.learnerName}'s signature`} />
                                                        </div>
                                                    </td>
                                                    <td className="px-3 py-2 align-top">
                                                        <div className="flex flex-col items-start">
                                                            <SignedBadge party={l.record?.trainer || null} label="Trainer" />
                                                            <SignatureThumb png={signatures[l.learnerUserId]?.trainer} alt="Assessor's signature" />
                                                        </div>
                                                    </td>
                                                    <td className="px-3 py-2"><PdfLink file={l.record?.file || null} /></td>
                                                    <td className="px-3 py-2 text-right">
                                                        {trainerSigned ? (
                                                            <button
                                                                type="button"
                                                                onClick={() => signAsTrainer([l.learnerUserId], false)}
                                                                disabled={busy}
                                                                className="inline-flex items-center gap-1.5 px-3 py-1 text-xs border border-strong rounded text-on-surface-secondary hover:bg-surface-hover disabled:opacity-50"
                                                            >
                                                                {busy && <Icon name={IconName.Spinner} className="w-3.5 h-3.5 animate-spin" />}
                                                                Unsign
                                                            </button>
                                                        ) : (
                                                            <button
                                                                type="button"
                                                                onClick={() => signAsTrainer([l.learnerUserId], true)}
                                                                disabled={busy}
                                                                className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold rounded bg-primary text-white hover:bg-primary-hover disabled:opacity-50 disabled:cursor-not-allowed"
                                                            >
                                                                {busy ? <Icon name={IconName.Spinner} className="w-3.5 h-3.5 animate-spin" /> : <Icon name={IconName.Edit} className="w-3.5 h-3.5" />}
                                                                {busy ? 'Signing…' : 'Sign'}
                                                            </button>
                                                        )}
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                )}

                {signNotice && (
                    <p className="text-sm text-success font-medium flex items-center gap-2">
                        <Icon name={IconName.CheckCircle} className="w-4 h-4" /> {signNotice}
                    </p>
                )}
                {signWarning && (
                    <p className="text-sm text-warning bg-warning-bg border border-amber-200 dark:border-amber-800 rounded-md p-3">
                        {signWarning}
                    </p>
                )}
                {signError && (
                    <p className="text-sm text-danger font-medium">Error: {signError}</p>
                )}
                {isLearner && loadError && <p className="text-xs text-danger">{loadError}</p>}

                {/* ── Manual upload fallback ────────────────────────────────── */}
                <details className="group rounded-lg border border-default">
                    <summary className="cursor-pointer select-none px-4 py-2 text-xs font-semibold text-on-surface-secondary uppercase tracking-wider">
                        Or upload a manually signed copy
                    </summary>
                    <div className="px-4 pb-4 pt-1">
                        <p className="text-[11px] text-muted mb-3">
                            {isLearner
                                ? 'Print the template, fill in the learner block, sign it and upload the scan.'
                                : 'Upload a scanned copy signed outside the LMS to the learner\'s Assessment Records folder.'}
                        </p>
                        <div className={`grid grid-cols-1 ${isLearner ? '' : 'md:grid-cols-2'} gap-4`}>
                            {!isLearner && (
                                <div>
                                    <label className="block text-xs font-medium text-muted mb-1">Select Learner</label>
                                    <select
                                        className="w-full p-2 text-sm border rounded-md dark:bg-gray-800 dark:border-gray-700 font-sans"
                                        value={selectedLearner}
                                        onChange={(e) => setSelectedLearner(e.target.value)}
                                    >
                                        <option value="">Choose a learner...</option>
                                        {learners.map(l => (
                                            <option key={l.learnerUserId} value={l.learnerUserId}>{l.learnerName}</option>
                                        ))}
                                    </select>
                                </div>
                            )}
                            <div>
                                <label className="block text-xs font-medium text-muted mb-1">Upload File</label>
                                <input
                                    type="file"
                                    onChange={handleUpload}
                                    disabled={(!isLearner && !selectedLearner) || isUploading}
                                    className="block w-full text-xs text-muted file:mr-4 file:py-2 file:px-4 file:rounded-md file:border-0 file:text-xs file:font-semibold file:bg-blue-600 file:text-white hover:file:bg-blue-700 disabled:opacity-50"
                                />
                            </div>
                        </div>
                        {isUploading && (
                            <div className="flex items-center gap-2 mt-3 text-primary text-sm italic">
                                <Icon name={IconName.Spinner} className="w-4 h-4 animate-spin" />
                                <span>Uploading to learner&apos;s specific folder...</span>
                            </div>
                        )}
                        {uploadSuccess && (
                            <div className="mt-3 text-success text-sm font-medium flex items-center gap-2">
                                <Icon name={IconName.CheckCircle} className="w-4 h-4" />
                                <span>Successfully uploaded to learner&apos;s Assessment Record folder.</span>
                            </div>
                        )}
                        {uploadError && (
                            <div className="mt-3 text-danger text-sm font-medium">Error: {uploadError}</div>
                        )}
                    </div>
                </details>
            </div>

            {/* Trainer demo: signing the Assessment Summary Record online (every class) */}
            {showSignDemo && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm" onClick={() => setShowSignDemo(false)}>
                    <div className="relative bg-surface rounded-2xl shadow-2xl p-4 w-full max-w-4xl mx-4" onClick={e => e.stopPropagation()}>
                        <div className="flex items-center justify-between mb-3 px-1">
                            <div>
                                <h3 className="text-base font-bold text-on-surface">Demo: Sign the Assessment Summary Record online</h3>
                                <p className="text-xs text-muted">Every learner and trainer signs online, for every class.</p>
                            </div>
                            <button
                                onClick={() => setShowSignDemo(false)}
                                className="p-1.5 rounded-full text-muted hover:text-on-surface hover:bg-surface-hover transition-colors"
                                aria-label="Close"
                            >
                                <Icon name={IconName.Close} className="w-5 h-5" />
                            </button>
                        </div>
                        <video
                            src="/videos/asr-sign-off-demo.mp4"
                            controls
                            autoPlay
                            playsInline
                            className="w-full rounded-lg bg-black aspect-video"
                        >
                            <track kind="captions" src="/videos/asr-sign-off-demo.vtt" srcLang="en" label="English" />
                        </video>
                    </div>
                </div>
            )}

            {/* Class QR: learners sign in on their phone and sign their own record */}
            {showClassQr && typeof window !== 'undefined' && (
                <QrOverlay
                    title="Sign your Assessment Summary Record"
                    subtitle="Scan, sign in with your email code, then sign with your finger"
                    link={`${window.location.origin}/asr/${encodeURIComponent(courseRunUuid)}`}
                    footer={<>{learnerSignedCount} of {learners.length} learner{learners.length === 1 ? '' : 's'} signed</>}
                    onClose={() => { setShowClassQr(false); loadStatus(); }}
                />
            )}

            {/* The trainer's own QR: sign every unsigned Assessor block on their phone */}
            {showAssessorPhoneQr && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={() => setShowAssessorPhoneQr(false)}>{/* design-tokens-allow: dialog backdrop */}
                    <div className="relative bg-surface rounded-2xl shadow-2xl p-6 w-full max-w-md mx-4" onClick={e => e.stopPropagation()}>
                        <button
                            onClick={() => setShowAssessorPhoneQr(false)}
                            className="absolute top-3 right-3 p-1.5 rounded-full text-muted hover:text-on-surface hover:bg-surface-hover transition-colors"
                            aria-label="Close"
                        >
                            <Icon name={IconName.Close} className="w-5 h-5" />
                        </button>
                        <h3 className="text-base font-bold text-on-surface mb-1">Sign on your phone</h3>
                        <p className="text-xs text-muted mb-4">
                            Your own QR code: it signs the Assessor block of the {unsignedLearners.length} record{unsignedLearners.length === 1 ? '' : 's'} not yet signed, with your name, NRIC and the signature you draw on the phone. Do not show it to the class.
                        </p>
                        <SignOnPhonePanel
                            kind="assessor"
                            courseRunId={courseRunUuid}
                            qrSize={220}
                            hint="Scan with your phone, check your name and NRIC, sign with your finger and tap Sign. The table updates by itself."
                            onRecordSigned={() => loadStatus()}
                            onSignatureSaved={() => {
                                fetch('/api/trainer/assessor-signature').then(r => r.json())
                                    .then(json => { if (json?.success && json.exists && json.data?.signature_png) setAssessor(json.data); })
                                    .catch(() => { /* the button label only */ });
                            }}
                        />
                    </div>
                </div>
            )}

            <LearnerSignatureDialog
                open={showLearnerDialog}
                onClose={() => { setShowLearnerDialog(false); setPendingSign(null); }}
                onSaved={handleLearnerSaved}
            />
            <AssessorSignatureDialog
                open={showAssessorDialog}
                onClose={() => { setShowAssessorDialog(false); setPendingSign(null); }}
                onSaved={handleAssessorSaved}
                defaultSignDate={run?.endDate || undefined}
            />
        </ContentSection>
    );
};
