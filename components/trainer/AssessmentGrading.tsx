import React, { useState, useEffect } from 'react';
import { OralQuestioningForm, OralLearnerRef } from './OralQuestioningForm';
import { useRouter } from 'next/router';
import { useLms } from '../../contexts/LmsContext';
import { Icon, IconName } from '../ui/Icon';
import { AssessorSignatureDialog, AssessorRecord } from './AssessorSignatureForm';

interface ClassData {
  course_id: string;
  course_title: string;
  course_code: string;
  run_id: string;
  run_code: string;
  start_date: string;
  end_date: string;
  class_status: string;
}

interface StudentData {
  enrolment_id: string;
  user_id: string | null;
  student_name: string;
  email: string;
  competent_status: string;
  certificate: string | null;
  source: 'manual' | 'ssg';
  is_competent: boolean;
  submitted_assessments: string[];
  traqom_completed?: boolean;
  /** The learner submitted this class's Course Feedback form (ticked automatically). */
  feedback_submitted?: boolean;
  /** Files the learner uploaded for this run (all methods). */
  submission_count?: number;
  /** Assessment papers (PDF/DOCX/ODT/Pages) among the files; images, video, audio etc. are evidence and never signed. */
  document_count?: number;
  /** True when every uploaded file carries the assessor sign-off stamp. */
  assessor_signed?: boolean;
  /** Learner's "Assessment Records" folder in Google Drive, when they have uploaded. */
  assessment_folder_url?: string | null;
  // A learner with several enrolment rows in the run (manual + SSG-synced) is
  // merged server-side; grading actions must hit every row.
  enrolment_ids?: string[];
  emails?: string[];
  /** Every learner account behind the merged row — uploads may sit under any of them. */
  user_ids?: string[];
  /** Assessment Summary Record: the learner signed their Candidate block (LS). */
  asr_learner_signed?: boolean;
  /** Assessment Summary Record: the assessor signed the Assessor block (TS). */
  asr_trainer_signed?: boolean;
  /** The account the learner's Assessment Summary Record is kept under. */
  asr_user_id?: string | null;
}

/** Same-learner accounts the roster found (class-students `duplicate_groups`, lib/account/samePersonRule.ts). */
interface DuplicateGroupHint {
  keep_user_id: string;
  merge: { user_id: string; match: string }[];
}

interface MergePerson { userId?: string; name: string | null; email: string | null }

/** The merge dialog: a dry run first (the plan), then the merge once the trainer confirms. */
interface MergeDialogState {
  userIds: string[];
  loading: boolean;
  plan?: { keep: MergePerson; merged: MergePerson[] };
  error?: string;
  done?: string;
}

/** Auto Merge: the system's scan of the class (dry run), the trainer's ticks, then the result. */
interface AutoMergePerson extends MergePerson { userId: string; ssgEnrolled?: boolean }
interface AutoMergeGroup {
  keep: AutoMergePerson;
  merge: (AutoMergePerson & { match: string; refused: string | null })[];
}
interface AutoMergeState {
  loading: boolean;
  groups?: AutoMergeGroup[];
  ticked: Set<string>; // `${keepUserId}:${mergeUserId}`
  error?: string;
  done?: { merged: { keep: string | null; merged: string | null }[]; failed: { name: string | null; reason: string }[] };
}

const MATCH_LABEL: Record<string, string> = {
  nric: 'same NRIC',
  name: 'same name',
  email: 'same email name and a shared name',
  subset: 'one name is part of the other',
};

/** Every learner account behind a roster row. */
const accountIdsOf = (s: StudentData) =>
  s.user_ids && s.user_ids.length > 0 ? s.user_ids : s.user_id ? [s.user_id] : [];

const enrolmentIdsOf = (s: StudentData) =>
  s.enrolment_ids && s.enrolment_ids.length > 0 ? s.enrolment_ids : [s.enrolment_id];

// Abbreviations for each assessment method (WA = Written Exam, PP = Practical Exam, ...)
const METHOD_INFO: Record<string, { abbr: string; label: string }> = {
  writtenAssessment: { abbr: 'WA', label: 'Written Exam' },
  practicalExam: { abbr: 'PP', label: 'Practical Exam' },
  caseStudy: { abbr: 'CS', label: 'Case Study' },
  rolePlay: { abbr: 'RP', label: 'Role Play' },
  oralQuestioning: { abbr: 'OQ', label: 'Oral Questioning' },
  project: { abbr: 'PJ', label: 'Project' },
  assignment: { abbr: 'AS', label: 'Assignment' },
};

// URL query param holding the selected class (course run UUID), so a page
// refresh reopens the same class's roster instead of an empty selector.
const GRADING_RUN_PARAM = 'gradingRunId';

const AssessmentGrading: React.FC = () => {
  const router = useRouter();
  const { currentUser, pendingGradingCourseRunId, setPendingGradingCourseRunId, loadCourseData } = useLms();
  // Course the trainer navigated from (stashed by CourseDetail's Assessment Grading
  // link) — drives the "Back to Class" button, same pattern as E-Attendance.
  const [sourceCourse, setSourceCourse] = useState<any | null>(null);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const raw = sessionStorage.getItem('gradingSourceCourse');
      if (raw) setSourceCourse(JSON.parse(raw));
    } catch {}
  }, []);
  const handleBackToClass = () => {
    if (!sourceCourse) return;
    if (typeof window !== 'undefined') {
      try { sessionStorage.removeItem('gradingSourceCourse'); } catch {}
    }
    // Reload the full class (selectedCourse + courseDetail together) so the class
    // page's title, dates and QR codes all describe the same run.
    void loadCourseData(sourceCourse).catch(err => console.error('Failed to reload class:', err));
  };
  const [classes, setClasses] = useState<ClassData[]>([]);
  const [loadingClasses, setLoadingClasses] = useState(false);
  const [selectedCourseRunId, setSelectedCourseRunId] = useState('');

  const [students, setStudents] = useState<StudentData[]>([]);
  const [assessmentMethods, setAssessmentMethods] = useState<string[]>([]);
  // The course has an Assessment Summary Record template, so LS / TS can be signed.
  const [asrEnabled, setAsrEnabled] = useState(false);
  const [signingAsr, setSigningAsr] = useState<Record<string, boolean>>({});
  const [loadingStudents, setLoadingStudents] = useState(false);
  const [refreshingStudents, setRefreshingStudents] = useState(false);
  const [savingStatus, setSavingStatus] = useState<Record<string, boolean>>({});
  const [certVerification, setCertVerification] = useState<Record<string, { checking: boolean; exists?: boolean }>>({});

  // Mark All Competent state
  const [markingAllCompetent, setMarkingAllCompetent] = useState(false);

  // TRAQOM survey tick — manual, per learner (SSG gives no completion feed)
  const [savingTraqom, setSavingTraqom] = useState<Record<string, boolean>>({});

  // Assessor sign-off: the trainer's saved name/NRIC/date/signature, stamped onto
  // a learner's submitted files when the SIGN box is ticked.
  const [assessor, setAssessor] = useState<AssessorRecord | null>(null);
  const [assessorLoaded, setAssessorLoaded] = useState(false);
  const [showAssessorDialog, setShowAssessorDialog] = useState(false);
  const [signingStudent, setSigningStudent] = useState<Record<string, boolean>>({});
  // Learner whose SIGN (or TS) tick was interrupted by the dialog; resumes once saved.
  const [pendingSign, setPendingSign] = useState<{ student: StudentData; index: number; target?: 'asr' } | null>(null);
  const [oralLearner, setOralLearner] = useState<OralLearnerRef | null>(null);
  const [signResult, setSignResult] = useState<{ name: string; lines: string[]; ok: boolean } | null>(null);
  const [showSignDemo, setShowSignDemo] = useState(false);

  useEffect(() => {
    if (!currentUser?.id) return;
    fetch('/api/trainer/assessor-signature')
      .then(r => r.json())
      .then(json => {
        if (json?.success && json.exists && json.data?.signature_png) setAssessor(json.data);
        else setAssessor(null);
      })
      .catch(() => setAssessor(null))
      .finally(() => setAssessorLoaded(true));
  }, [currentUser?.id]);

  // Send Certificate state
  const [selectedForCert, setSelectedForCert] = useState<Set<string>>(new Set());
  const [sendingCerts, setSendingCerts] = useState(false);
  // Duplicate accounts of one learner, and the Merge dialog (user rule, 2026-12-10)
  const [duplicateGroups, setDuplicateGroups] = useState<DuplicateGroupHint[]>([]);
  const [mergeDialog, setMergeDialog] = useState<MergeDialogState | null>(null);
  const [autoMerge, setAutoMerge] = useState<AutoMergeState | null>(null);
  const [certSendResult, setCertSendResult] = useState<{ message: string; results?: { name: string; status: string; error?: string }[] } | null>(null);

  useEffect(() => {
    if (currentUser?.email) {
      setLoadingClasses(true);
      Promise.all([
        fetch(`/api/trainer/classes?email=${encodeURIComponent(currentUser.email)}`).then(res => res.json()),
        fetch(`/api/trainer/past-classes?email=${encodeURIComponent(currentUser.email)}`).then(res => res.json())
      ])
        .then(([active, past]) => {
          const merged = [];
          if (Array.isArray(active)) merged.push(...active);
          if (Array.isArray(past)) merged.push(...past);
          setClasses(merged);
        })
        .finally(() => setLoadingClasses(false));
    }
  }, [currentUser?.email]);

  // Auto-select course run when navigating from CourseDetail Assessment Grading link
  useEffect(() => {
    if (!pendingGradingCourseRunId || loadingClasses) return;
    if (classes.length === 0) return;
    const match = classes.find(c => c.run_id === pendingGradingCourseRunId || c.run_code === pendingGradingCourseRunId);
    if (match) {
      setSelectedCourseRunId(match.run_id);
      setPendingGradingCourseRunId(null);
    }
  }, [pendingGradingCourseRunId, classes, loadingClasses]);

  // Refresh: reselect the class named in the URL once the class list has loaded.
  // Until this has run, the URL param is left alone (it has not been read yet).
  const [urlRunRestored, setUrlRunRestored] = useState(false);
  useEffect(() => {
    if (urlRunRestored || !router.isReady || loadingClasses || classes.length === 0) return;
    setUrlRunRestored(true);
    if (pendingGradingCourseRunId || selectedCourseRunId) return;
    const fromUrl = router.query[GRADING_RUN_PARAM];
    if (typeof fromUrl !== 'string' || !fromUrl) return;
    const match = classes.find(c => c.run_id === fromUrl || c.run_code === fromUrl);
    if (match) setSelectedCourseRunId(match.run_id);
  }, [urlRunRestored, router.isReady, loadingClasses, classes, pendingGradingCourseRunId, selectedCourseRunId]);

  // Keep the URL in step with the selected class (replace, so choosing classes
  // does not pile up browser history entries).
  useEffect(() => {
    if (!router.isReady || !urlRunRestored) return;
    const current = typeof router.query[GRADING_RUN_PARAM] === 'string' ? router.query[GRADING_RUN_PARAM] : '';
    if (current === selectedCourseRunId) return;
    const query: Record<string, any> = { ...router.query };
    if (selectedCourseRunId) query[GRADING_RUN_PARAM] = selectedCourseRunId;
    else delete query[GRADING_RUN_PARAM];
    router.replace({ pathname: router.pathname, query }, undefined, { shallow: true });
  }, [selectedCourseRunId, router.isReady, urlRunRestored]);

  const fetchStudents = (silent = false) => {
    if (!selectedCourseRunId) return;
    if (silent) {
      setRefreshingStudents(true);
    } else {
      setLoadingStudents(true);
      setCertSendResult(null);
    }
    fetch(`/api/trainer/class-students?courseRunId=${selectedCourseRunId}&withMeta=1`)
      .then(res => res.json())
      .then(data => {
        const list: StudentData[] = Array.isArray(data) ? data : data?.students;
        if (Array.isArray(list)) {
          setStudents(list);
          setAssessmentMethods(Array.isArray(data?.assessment_methods) ? data.assessment_methods : []);
          setAsrEnabled(data?.asr_enabled === true);
          setDuplicateGroups(Array.isArray(data?.duplicate_groups) ? data.duplicate_groups : []);
          if (silent) {
            // Keep the trainer's cert selection, dropping enrolments no longer in the roster
            setSelectedForCert(prev => new Set(list.filter(s => prev.has(s.enrolment_id)).map(s => s.enrolment_id)));
          } else {
            // Default: select all learners for certificate sending
            setSelectedForCert(new Set(list.map((s: StudentData) => s.enrolment_id)));
          }
          // Verify certificates against Google Drive
          verifyCertificates(list);
        }
      })
      .finally(() => (silent ? setRefreshingStudents(false) : setLoadingStudents(false)));
  };

  useEffect(() => {
    if (!selectedCourseRunId) {
      setStudents([]);
      return;
    }
    fetchStudents();
  }, [selectedCourseRunId]);

  const verifyCertificates = async (studentList: StudentData[]) => {
    const studentsWithCerts = studentList.filter(s => s.is_competent && s.certificate);
    if (studentsWithCerts.length === 0) return;

    // Mark all as checking
    const initialState: Record<string, { checking: boolean; exists?: boolean }> = {};
    studentsWithCerts.forEach(s => {
      const sId = s.enrolment_id || s.student_name;
      initialState[sId] = { checking: true };
    });
    setCertVerification(initialState);

    // Verify each certificate in parallel
    await Promise.allSettled(
      studentsWithCerts.map(async (s) => {
        const sId = s.enrolment_id || s.student_name;
        try {
          const res = await fetch(`/api/certificates/verify-drive?url=${encodeURIComponent(s.certificate!)}`);
          const data = await res.json();
          setCertVerification(prev => ({
            ...prev,
            [sId]: { checking: false, exists: data.exists === true }
          }));
        } catch {
          setCertVerification(prev => ({
            ...prev,
            [sId]: { checking: false, exists: false }
          }));
        }
      })
    );
  };

  const handleToggleCompetency = async (student: StudentData, index: number) => {
    const newCompetentState = !student.is_competent;
    const studentId = student.enrolment_id || student.student_name;
    
    // Optimistic UI update
    const updatedStudents = [...students];
    updatedStudents[index].is_competent = newCompetentState;
    updatedStudents[index].competent_status = newCompetentState ? 'Competent' : 'Not Yet Competent';
    if (!newCompetentState) {
      updatedStudents[index].certificate = null; // Clear certificate when marking incompetent
    }
    setStudents(updatedStudents);

    setSavingStatus(prev => ({ ...prev, [studentId]: true }));

    try {
      const res = await fetch('/api/trainer/grade-student', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enrolmentIds: enrolmentIdsOf(student),
          source: student.source,
          isCompetent: newCompetentState
        })
      });
      if (!res.ok) throw new Error('Failed to update');

      // Note: competency toggle does NOT generate certificates. Certificates
      // are generated by the scheduler (auto-create-certificates) based on
      // attendance score. No re-fetch needed here for cert status.

    } catch (e) {
      console.error('Failed to save competency status', e);
      // Revert optimism on failure
      const reverted = [...students];
      reverted[index].is_competent = !newCompetentState;
      reverted[index].competent_status = student.competent_status;
      setStudents(reverted);
      alert('Failed to save assessment status. Please try again.');
    } finally {
      setSavingStatus(prev => ({ ...prev, [studentId]: false }));
    }
  };

  const handleToggleTraqom = async (student: StudentData, index: number) => {
    const newState = !student.traqom_completed;
    const studentId = student.enrolment_id || student.student_name;

    // Optimistic UI update — functional so rapid ticks down the roster don't
    // clobber each other via a stale `students` snapshot.
    setStudents(prev => prev.map((s, i) =>
      i === index ? { ...s, traqom_completed: newState } : s
    ));

    setSavingTraqom(prev => ({ ...prev, [studentId]: true }));

    try {
      const res = await fetch('/api/trainer/traqom-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enrolmentIds: enrolmentIdsOf(student), completed: newState })
      });
      if (!res.ok) throw new Error('Failed to update');
    } catch (e) {
      console.error('Failed to save TRAQOM status', e);
      setStudents(prev => prev.map((s, i) =>
        i === index ? { ...s, traqom_completed: !newState } : s
      ));
      alert('Failed to save TRAQOM status. Please try again.');
    } finally {
      setSavingTraqom(prev => ({ ...prev, [studentId]: false }));
    }
  };

  const runSign = async (student: StudentData, index: number, signed: boolean) => {
    if (!student.user_id || !selectedCourseRunId) return;
    const studentId = student.enrolment_id || student.student_name;
    setSigningStudent(prev => ({ ...prev, [studentId]: true }));
    setSignResult(null);
    try {
      const res = await fetch('/api/trainer/sign-assessments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          courseRunId: selectedCourseRunId,
          learnerUserIds: student.user_ids && student.user_ids.length > 0 ? student.user_ids : [student.user_id],
          signed,
        }),
      });
      const json = await res.json();
      if (res.status === 409 && (json?.code === 'NO_ASSESSOR_PROFILE' || json?.code === 'NO_SIGNATURE')) {
        setPendingSign({ student, index });
        setShowAssessorDialog(true);
        return;
      }
      if (!res.ok || !json?.success) throw new Error(json?.error || 'Failed to update assessor signature');

      const results: { fileName: string; status: string; reason?: string; filled?: string[] }[] = json.results || [];
      setStudents(prev => prev.map((s, i) => (i === index ? { ...s, assessor_signed: !!json.signed } : s)));

      // "Already signed" is not a problem: only files that still need attention are listed.
      const lines = results.filter(r => !(r.status === 'skipped' && r.reason === 'Already signed')).map(r => {
        if (r.status === 'signed') return `✓ ${r.fileName}`;
        if (r.status === 'unsigned') return `↩ ${r.fileName} restored`;
        return `• ${r.fileName}: ${r.reason || r.status}`;
      });
      // Signing also signs the learner's Assessment Summary Record (one assessor sign-off)
      const asr: { signed?: boolean; skipped?: string; generationError?: string; error?: string } | undefined = json.asr;
      const asrProblem = signed && asrEnabled && asr && (asr.error || asr.generationError || (!asr.signed && asr.skipped));
      if (asrProblem) {
        lines.push(`• Assessment Summary Record: ${asr!.error || asr!.generationError || asr!.skipped}`);
      }
      // Signing is fine when every assessment paper is now signed (newly or before).
      const ok = signed ? (!!json.signed || results.length === 0) : results.every(r => r.status !== 'error');
      const needsAttention = results.some(r => r.status === 'error' || (r.status === 'skipped' && r.reason !== 'Already signed'));
      if (!ok || asrProblem || needsAttention) {
        setSignResult({ name: student.student_name, lines, ok });
      }
      if (signed) fetchStudents(true); // the TS box ticks with SIGN
    } catch (e: any) {
      console.error('Assessor sign failed', e);
      alert(e?.message || 'Failed to update assessor signature. Please try again.');
    } finally {
      setSigningStudent(prev => ({ ...prev, [studentId]: false }));
    }
  };

  /**
   * AS (Assessor Sign): one tick puts the trainer's signature on the learner's
   * Assessment Summary Record AND every assessment they submitted (the server
   * signs the other half: lib/assessment/assessorSignOff.ts); unticking removes
   * both. Ticked only when everything that exists is signed.
   */
  const assessorSignState = (student: StudentData) => {
    const hasFiles = (student.document_count || 0) > 0 && !!student.user_id;
    const hasAsr = asrEnabled && !!(student.asr_user_id || student.user_id);
    const canSign = hasFiles || hasAsr;
    const signed = canSign && (!hasFiles || !!student.assessor_signed) && (!hasAsr || !!student.asr_trainer_signed);
    const partly = !signed && (!!student.assessor_signed || !!student.asr_trainer_signed);
    return { hasFiles, hasAsr, canSign, signed, partly };
  };

  const handleToggleAssessorSign = (student: StudentData, index: number) => {
    const st = assessorSignState(student);
    if (!st.canSign) return;
    if (!st.signed) {
      if (!assessor) {
        // No saved signature yet — collect it first, then sign.
        setPendingSign({ student, index, target: st.hasFiles ? undefined : 'asr' });
        setShowAssessorDialog(true);
        return;
      }
      if (st.hasFiles) runSign(student, index, true);   // also signs the Assessment Summary Record
      else runAsrSign(student, index, true);            // also stamps any submissions
      return;
    }
    const parts = [
      ...(st.hasAsr ? ['Assessment Summary Record'] : []),
      ...(st.hasFiles ? ['submitted assessments (the original files are restored)'] : []),
    ];
    if (!confirm(`Remove your assessor signature from ${student.student_name}'s ${parts.join(' and ')}?`)) return;
    if (st.hasFiles && student.assessor_signed) runSign(student, index, false);
    if (student.asr_trainer_signed) runAsrSign(student, index, false);
  };

  // ── Assessment Summary Record: the assessor signs the learner's record ──

  /** The class's last day once it has passed, else today (as on the Assessment Summary Record card). */
  const asrSignDate = () => {
    const today = new Date().toLocaleDateString('en-CA');
    const cls = classes.find(c => c.run_id === selectedCourseRunId);
    const end = cls?.end_date ? new Date(cls.end_date).toLocaleDateString('en-CA') : '';
    return end && end <= today ? end : today;
  };

  const runAsrSign = async (student: StudentData, index: number, signed: boolean) => {
    const learnerUserId = student.asr_user_id || student.user_id;
    if (!learnerUserId || !selectedCourseRunId) return;
    const studentId = student.enrolment_id || student.student_name;
    setSigningAsr(prev => ({ ...prev, [studentId]: true }));
    setSignResult(null);
    try {
      const res = await fetch('/api/assessments/summary-record', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          courseRunId: selectedCourseRunId, party: 'trainer', learnerUserId, signed, signDate: asrSignDate(),
          // every account of the learner, so signing also stamps all their submissions
          learnerUserIds: student.user_ids && student.user_ids.length > 0 ? student.user_ids : undefined,
        }),
      });
      const json = await res.json();
      if (res.status === 409 && (json?.code === 'NO_ASSESSOR_PROFILE' || json?.code === 'NO_SIGNATURE')) {
        setPendingSign({ student, index, target: 'asr' });
        setShowAssessorDialog(true);
        return;
      }
      if (!res.ok || !json?.success) throw new Error(json?.error || 'Failed to update the Assessment Summary Record');
      setStudents(prev => prev.map((s, i) => (i === index
        ? { ...s, asr_trainer_signed: !!json.signed, asr_learner_signed: !!json.record?.learner, asr_user_id: learnerUserId }
        : s)));
      // Signing the record also stamps the learner's submitted assessments (one assessor sign-off)
      const subs: { fileName: string; status: string; reason?: string }[] = json.submissions?.results || [];
      const problems = [
        ...(json.generationError ? [`Your signature is saved, but the signed PDF could not be updated: ${json.generationError}`] : []),
        ...(json.submissions?.error ? [`Submitted assessments not signed: ${json.submissions.error}`] : []),
        ...subs.filter(r => r.status === 'error' || (r.status === 'skipped' && r.reason !== 'Already signed'))
          .map(r => `• ${r.fileName}: ${r.reason || r.status}`),
      ];
      if (problems.length > 0) {
        setSignResult({ name: `${student.student_name} (Assessment Summary Record)`, lines: problems, ok: true });
      }
      if (signed) fetchStudents(true); // the SIGN box ticks with TS
    } catch (e: any) {
      console.error('Assessment Summary Record sign failed', e);
      alert(e?.message || 'Failed to update the Assessment Summary Record. Please try again.');
    } finally {
      setSigningAsr(prev => ({ ...prev, [studentId]: false }));
    }
  };

  const handleAssessorSaved = (record: AssessorRecord) => {
    setAssessor(record.signature_png ? record : null);
    setShowAssessorDialog(false);
    if (pendingSign && record.signature_png) {
      const { student, index, target } = pendingSign;
      setPendingSign(null);
      if (target === 'asr') runAsrSign(student, index, true);
      else runSign(student, index, true);
    }
  };


  const toggleCertSelection = (enrolmentId: string) => {
    setSelectedForCert(prev => {
      const next = new Set(prev);
      if (next.has(enrolmentId)) next.delete(enrolmentId);
      else next.add(enrolmentId);
      return next;
    });
  };

  const toggleAllCertSelection = () => {
    if (selectedForCert.size === students.length) {
      setSelectedForCert(new Set());
    } else {
      setSelectedForCert(new Set(students.map(s => s.enrolment_id)));
    }
  };

  // ── Merge duplicate accounts ────────────────────────────────────────────────
  const rowNumberOfAccount = (userId: string) => students.findIndex(s => accountIdsOf(s).includes(userId)) + 1;

  /**
   * A chip for a row the same-person check flagged: it duplicates another row (keepRow), or the
   * roster already shows the learner's accounts on this one row (keepRow 0) but they are separate.
   */
  const duplicateOf = (student: StudentData): { keepRow: number; userIds: string[] } | null => {
    const ids = accountIdsOf(student);
    for (const g of duplicateGroups) {
      const mine = g.merge.map(m => m.user_id).filter(id => ids.includes(id));
      if (mine.length === 0) continue;
      if (ids.includes(g.keep_user_id)) return { keepRow: 0, userIds: [g.keep_user_id, ...mine] };
      const keepRow = rowNumberOfAccount(g.keep_user_id);
      if (keepRow > 0) return { keepRow, userIds: [g.keep_user_id, ...mine] };
    }
    return null;
  };

  const selectedRows = students.filter(s => selectedForCert.has(s.enrolment_id));
  const selectedAccountIds = Array.from(new Set(selectedRows.flatMap(accountIdsOf)));
  const canMergeSelected = selectedAccountIds.length >= 2 && selectedAccountIds.length <= 3
    && selectedRows.every(s => accountIdsOf(s).length > 0);

  const callMerge = async (userIds: string[], dryRun: boolean) => {
    const res = await fetch('/api/trainer/merge-learners', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ courseRunId: selectedCourseRunId, userIds, dryRun }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) throw new Error(data?.error || `Merge failed (${res.status})`);
    return data as { keep: MergePerson; merged: MergePerson[] };
  };

  const openMerge = async (userIds: string[]) => {
    const ids = Array.from(new Set(userIds));
    setMergeDialog({ userIds: ids, loading: true });
    try {
      const plan = await callMerge(ids, true);
      setMergeDialog({ userIds: ids, loading: false, plan: { keep: plan.keep, merged: plan.merged } });
    } catch (err: any) {
      setMergeDialog({ userIds: ids, loading: false, error: err.message });
    }
  };

  const confirmMerge = async () => {
    if (!mergeDialog?.plan) return;
    const { plan, userIds } = mergeDialog;
    setMergeDialog({ ...mergeDialog, loading: true, error: undefined });
    try {
      await callMerge(userIds, false);
      setMergeDialog({
        userIds, loading: false, plan,
        done: `${plan.merged.map(m => m.email || m.name).join(', ')} merged into ${plan.keep.name}. The learner can still sign in with either email.`,
      });
      fetchStudents(true);
    } catch (err: any) {
      setMergeDialog({ userIds, loading: false, plan, error: err.message });
    }
  };

  // Auto Merge: the system finds the class's duplicate accounts, the trainer confirms each one.
  const duplicateAccountCount = duplicateGroups.reduce((n, g) => n + g.merge.length, 0);

  const callAutoMerge = async (body: Record<string, unknown>) => {
    const res = await fetch('/api/trainer/auto-merge-learners', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ courseRunId: selectedCourseRunId, ...body }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok && !data?.failed) throw new Error(data?.error || `Auto Merge failed (${res.status})`);
    return data;
  };

  const openAutoMerge = async () => {
    setAutoMerge({ loading: true, ticked: new Set() });
    try {
      const data = await callAutoMerge({ dryRun: true });
      const groups: AutoMergeGroup[] = Array.isArray(data?.groups) ? data.groups : [];
      const ticked = new Set<string>();
      for (const g of groups) for (const m of g.merge) if (!m.refused) ticked.add(`${g.keep.userId}:${m.userId}`);
      setAutoMerge({ loading: false, groups, ticked });
    } catch (err: any) {
      setAutoMerge({ loading: false, ticked: new Set(), error: err.message });
    }
  };

  const toggleAutoMergePair = (key: string) => {
    setAutoMerge(prev => {
      if (!prev) return prev;
      const ticked = new Set(prev.ticked);
      if (ticked.has(key)) ticked.delete(key); else ticked.add(key);
      return { ...prev, ticked };
    });
  };

  const confirmAutoMerge = async () => {
    if (!autoMerge?.groups || autoMerge.ticked.size === 0) return;
    const confirm = Array.from(autoMerge.ticked).map(k => {
      const [keepUserId, mergeUserId] = k.split(':');
      return { keepUserId, mergeUserId };
    });
    setAutoMerge({ ...autoMerge, loading: true, error: undefined });
    try {
      const data = await callAutoMerge({ confirm });
      setAutoMerge({
        ...autoMerge, loading: false,
        done: { merged: data?.merged || [], failed: data?.failed || [] },
      });
      fetchStudents(true);
    } catch (err: any) {
      setAutoMerge({ ...autoMerge, loading: false, error: err.message });
    }
  };

  const handleMarkAllCompetent = async () => {
    const notCompetent = students.filter(s => !s.is_competent);
    if (notCompetent.length === 0) return;

    const confirmed = window.confirm(
      `Mark all ${notCompetent.length} remaining learner(s) as COMPETENT?`
    );
    if (!confirmed) return;

    setMarkingAllCompetent(true);

    // Optimistic update
    const updatedStudents = students.map(s => ({
      ...s,
      is_competent: true,
      competent_status: 'Competent',
    }));
    setStudents(updatedStudents);

    try {
      await Promise.all(
        notCompetent.map(student =>
          fetch('/api/trainer/grade-student', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              enrolmentIds: enrolmentIdsOf(student),
              source: student.source,
              isCompetent: true,
            }),
          })
        )
      );
    } catch (e) {
      console.error('Failed to mark all competent', e);
      alert('Some updates may have failed. Please check individual statuses.');
    } finally {
      setMarkingAllCompetent(false);
    }
  };

  const handleSendCertificates = async () => {
    if (selectedForCert.size === 0 || !selectedCourseRunId) return;

    const confirmed = window.confirm(
      `Send certificates to ${selectedForCert.size} selected learner(s)? This will generate and email certificates.`
    );
    if (!confirmed) return;

    setSendingCerts(true);
    setCertSendResult(null);

    try {
      const res = await fetch('/api/certificates/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          courseRunId: selectedCourseRunId,
          enrolmentIds: Array.from(selectedForCert)
        })
      });
      const data = await res.json();
      setCertSendResult({ message: data.message, results: data.results });

      // Refresh student list to show updated cert status
      if (data.success) {
        const refreshRes = await fetch(`/api/trainer/class-students?courseRunId=${selectedCourseRunId}&withMeta=1`);
        const refreshData = await refreshRes.json();
        const refreshList: StudentData[] = Array.isArray(refreshData) ? refreshData : refreshData?.students;
        if (Array.isArray(refreshList)) {
          setStudents(refreshList);
          verifyCertificates(refreshList);
        }
      }
    } catch (err: any) {
      setCertSendResult({ message: `Error: ${err.message}` });
    } finally {
      setSendingCerts(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-3">
        <h1 className="text-2xl font-bold dark:text-white">Assessment Grading</h1>
        {sourceCourse && (
          <button
            type="button"
            onClick={handleBackToClass}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium rounded-md border border-default bg-surface hover:bg-surface-elevated text-on-surface transition-colors flex-shrink-0"
            title={`Back to ${sourceCourse?.title || 'class'}`}
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
            </svg>
            Back to Class
          </button>
        )}
      </div>

      {/* Class Selection */}
      <div className="bg-surface rounded-lg border border-default shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-default bg-surface-elevated">
          <label className="block text-sm font-semibold text-on-surface-secondary mb-2">
            Select a Class You Teach
          </label>
          <div className="relative w-full">
            {loadingClasses ? (
              <div className="flex items-center gap-2 text-sm text-muted py-2">
                <Icon name={IconName.Spinner} className="w-5 h-5 animate-spin text-blue-500" />
                Loading your assigned classes...
              </div>
            ) : (
              <select
                value={selectedCourseRunId}
                onChange={e => setSelectedCourseRunId(e.target.value)}
                className="w-full pl-3 pr-10 py-2.5 text-base border-strong focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm rounded-md dark:bg-gray-700 dark:text-white shadow-sm"
              >
                <option value="">— Choose a class —</option>
                {classes.map(c => (
                  <option key={c.run_id} value={c.run_id}>
                    {c.course_title} | {c.run_code} ({new Date(c.start_date || '').toLocaleDateString('en-GB')} - {new Date(c.end_date || '').toLocaleDateString('en-GB')})
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
      </div>

      {/* Student List */}
      {selectedCourseRunId && (
        <div className="bg-surface rounded-lg border border-default shadow-sm overflow-hidden">
          <div className="px-5 py-4 border-b border-default bg-surface-elevated flex flex-col gap-3">
            {/* Row 1 — title, refresh and the submission / TRAQOM / SIG counts */}
            <div className="flex justify-between items-center flex-wrap gap-y-2">
            <h2 className="text-sm font-semibold text-on-surface-secondary whitespace-nowrap">
              Student Grading Roster
            </h2>
            <div className="flex items-center gap-3 flex-wrap justify-end">
              {/* Refresh assessment submission status */}
              <button
                onClick={() => fetchStudents(true)}
                disabled={loadingStudents || refreshingStudents}
                title="Refresh assessment submission status"
                className="inline-flex items-center gap-1.5 text-xs font-semibold px-3.5 py-1.5 rounded-full bg-blue-600 text-white shadow-sm hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                <Icon name={IconName.Sync} className={`w-3.5 h-3.5 ${refreshingStudents ? 'animate-spin' : ''}`} />
                {refreshingStudents ? 'Refreshing...' : 'Refresh'}
              </button>
              {/* Per-method submission counts, e.g. WA 11/17 */}
              {students.length > 0 && assessmentMethods.map(m => {
                const info = METHOD_INFO[m] || { abbr: m, label: m };
                const count = students.filter(s => s.submitted_assessments?.includes(m)).length;
                return (
                  <div
                    key={m}
                    title={`${info.label}: ${count} of ${students.length} learners submitted`}
                    className={`text-xs px-3 py-1 rounded-full border ${
                      count === students.length
                        ? 'text-success bg-success-bg border-green-200 dark:border-green-800'
                        : 'text-success bg-surface border-default'
                    }`}
                  >
                    <span className="font-semibold">{info.abbr}</span>{' '}
                    <span className="font-semibold">{count}/{students.length}</span>
                  </div>
                );
              })}
              {/* Course Feedback count — ticked automatically when the learner submits the form */}
              {students.length > 0 && (() => {
                const cfCount = students.filter(s => s.feedback_submitted).length;
                return (
                  <div
                    title={`Course Feedback: ${cfCount} of ${students.length} learners submitted`}
                    className={`text-xs px-3 py-1 rounded-full border ${
                      cfCount === students.length
                        ? 'text-sky-700 bg-sky-50 border-sky-200 dark:text-sky-300 dark:bg-sky-900/20 dark:border-sky-800'
                        : 'text-sky-700 bg-surface border-default dark:text-sky-300'
                    }`}
                  >
                    <span className="font-semibold">CF</span>{' '}
                    <span className="font-semibold">{cfCount}/{students.length}</span>
                  </div>
                );
              })()}
              {/* TRAQOM completion count — ticked when the learner scans the TRAQOM QR, or by the trainer */}
              {students.length > 0 && (() => {
                const traqomCount = students.filter(s => s.traqom_completed).length;
                return (
                  <div
                    title={`TRAQOM survey: ${traqomCount} of ${students.length} learners completed`}
                    className={`text-xs px-3 py-1 rounded-full border ${
                      traqomCount === students.length
                        ? 'text-indigo-700 bg-indigo-50 border-indigo-200 dark:text-indigo-300 dark:bg-indigo-900/20 dark:border-indigo-800'
                        : 'text-indigo-600 bg-surface border-default dark:text-indigo-300'
                    }`}
                  >
                    <span className="font-semibold">TRAQOM</span>{' '}
                    <span className="font-semibold">{traqomCount}/{students.length}</span>
                  </div>
                );
              })()}
              {/* Assessment Summary Record count — learners who signed their record */}
              {students.length > 0 && asrEnabled && (() => {
                const ls = students.filter(s => s.asr_learner_signed).length;
                return (
                  <div
                    title={`Assessment Summary Record: ${ls} of ${students.length} learners signed`}
                    className={`text-xs px-3 py-1 rounded-full border ${
                      ls === students.length ? 'text-info bg-info-bg border-default' : 'text-info bg-surface border-default'
                    }`}
                  >
                    <span className="font-semibold">ASR</span>{' '}
                    <span className="font-semibold">{ls}/{students.length}</span>
                  </div>
                );
              })()}
              {/* Assessor sign-off count — learners whose uploaded files are stamped */}
              {students.length > 0 && (() => {
                const withFiles = students.filter(s => assessorSignState(s).canSign);
                const signedCount = withFiles.filter(s => assessorSignState(s).signed).length;
                return (
                  <div
                    title={`Assessor Sign: ${signedCount} of ${withFiles.length} learners signed (Assessment Summary Record and submitted assessments)`}
                    className={`text-xs px-3 py-1 rounded-full border ${
                      withFiles.length > 0 && signedCount === withFiles.length
                        ? 'text-warning bg-warning-bg border-amber-200 dark:border-amber-800'
                        : 'text-warning bg-surface border-default'
                    }`}
                  >
                    <span className="font-semibold">Assessor Sign</span>{' '}
                    <span className="font-semibold">{signedCount}/{withFiles.length}</span>
                  </div>
                );
              })()}
              {/* Competent count */}
              {students.length > 0 && (() => {
                const competentCount = students.filter(s => s.is_competent).length;
                return (
                  <div
                    title={`Competent: ${competentCount} of ${students.length} learners`}
                    className={`text-xs px-3 py-1 rounded-full border ${
                      competentCount === students.length
                        ? 'text-success bg-success-bg border-emerald-200 dark:border-emerald-800'
                        : 'text-success bg-surface border-default'
                    }`}
                  >
                    <span className="font-semibold">Competent</span>{' '}
                    <span className="font-semibold">{competentCount}/{students.length}</span>
                  </div>
                );
              })()}
              <div
                title={`${students.length} learners enrolled in this class`}
                className="text-xs px-3 py-1 rounded-full border text-sky-700 bg-sky-50 border-sky-200 dark:text-sky-300 dark:bg-sky-900/30 dark:border-sky-700"
              >
                <span className="font-semibold">{students.length}</span>{' '}
                <span className="font-semibold">Enrolments</span>
              </div>
            </div>
            </div>

            {/* Row 2 — actions: demo video, assessor signature, mark all competent, send certificates */}
            <div className="flex items-center justify-end gap-3 flex-wrap">
              {/* How-to video for the assessor sign-off flow */}
              <button
                onClick={() => setShowSignDemo(true)}
                title="Watch a 1-minute demo of the assessor sign-off"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
              >
                <Icon name={IconName.Video} className="w-4 h-4" />
                Watch Demo
              </button>
              {/* Trainer's assessor block (name / NRIC / date / signature) */}
              <button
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
                {assessor ? 'Assessor Signature' : 'Set Up Signature'}
              </button>
              {/* Merge a learner's duplicate accounts: tick their 2–3 rows, then Merge */}
              {students.length > 1 && (
                <button
                  onClick={() => openMerge(selectedAccountIds)}
                  disabled={!canMergeSelected}
                  title={canMergeSelected
                    ? 'Merge the ticked rows into one learner account'
                    : 'One learner showing on 2 or 3 rows (separate accounts)? Tick only those rows, then Merge'}
                  className="btn btn-outline btn-sm inline-flex items-center gap-1.5 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Icon name={IconName.Users} className="w-3.5 h-3.5" />
                  Merge Selected{canMergeSelected ? ` (${selectedAccountIds.length} accounts)` : ''}
                </button>
              )}
              {/* Auto Merge: the system checks the class for duplicate accounts; the trainer confirms */}
              {students.length > 1 && (
                <button
                  onClick={openAutoMerge}
                  title={duplicateAccountCount > 0
                    ? `${duplicateAccountCount} duplicate account${duplicateAccountCount === 1 ? '' : 's'} found. Check and merge them`
                    : 'Check this class for learners with more than one account, then confirm the merge'}
                  className={`btn btn-sm inline-flex items-center gap-1.5 text-xs ${duplicateAccountCount > 0 ? 'btn-primary' : 'btn-outline'}`}
                >
                  <Icon name={IconName.Search} className="w-3.5 h-3.5" />
                  Auto Merge{duplicateAccountCount > 0 ? ` (${duplicateAccountCount} found)` : ''}
                </button>
              )}
              {students.length > 0 && (
                <button
                  onClick={handleMarkAllCompetent}
                  disabled={markingAllCompetent || students.every(s => s.is_competent)}
                  className="inline-flex items-center gap-2 px-4 py-1.5 text-xs font-semibold rounded-lg bg-green-700 text-white hover:bg-green-800 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  {markingAllCompetent ? (
                    <>
                      <Icon name={IconName.Spinner} className="w-3.5 h-3.5 animate-spin" />
                      Marking...
                    </>
                  ) : (
                    <>
                      <Icon name={IconName.CheckCircle} className="w-3.5 h-3.5" />
                      Mark All Competent
                    </>
                  )}
                </button>
              )}
              {students.length > 0 && (
                <button
                  onClick={handleSendCertificates}
                  disabled={sendingCerts || selectedForCert.size === 0}
                  className="inline-flex items-center gap-2 px-4 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  {sendingCerts ? (
                    <>
                      <Icon name={IconName.Spinner} className="w-3.5 h-3.5 animate-spin" />
                      Sending...
                    </>
                  ) : (
                    <>
                      <Icon name={IconName.Mail} className="w-3.5 h-3.5" />
                      Send Certificate ({selectedForCert.size})
                    </>
                  )}
                </button>
              )}
            </div>
          </div>

          {/* Certificate send result banner */}
          {certSendResult && (
            <div className={`mx-5 mt-3 p-3 rounded-lg text-sm ${
              certSendResult.results?.some(r => r.status === 'error')
                ? 'bg-warning-bg border border-amber-200 dark:border-amber-800 text-warning'
                : 'bg-success-bg border border-green-200 dark:border-green-800 text-success'
            }`}>
              <div className="flex justify-between items-center">
                <span className="font-semibold">{certSendResult.message}</span>
                <button onClick={() => setCertSendResult(null)} className="text-muted hover:text-gray-700 dark:hover:text-gray-300">
                  <Icon name={IconName.Close} className="w-4 h-4" />
                </button>
              </div>
              {certSendResult.results && (
                <ul className="mt-2 space-y-1">
                  {certSendResult.results.map((r, i) => (
                    <li key={i} className="flex items-center gap-2 text-xs">
                      {r.status === 'sent' && <Icon name={IconName.CheckCircle} className="w-3.5 h-3.5 text-green-500" />}
                      {r.status === 'generated' && <Icon name={IconName.Clock} className="w-3.5 h-3.5 text-warning" />}
                      {r.status === 'error' && <Icon name={IconName.Close} className="w-3.5 h-3.5 text-danger" />}
                      <span>{r.name}: {r.status === 'sent' ? 'Certificate sent' : r.status === 'generated' ? r.error : r.error}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Assessor sign-off result — only shown when a file was skipped or failed */}
          {signResult && (
            <div className={`mx-5 mt-3 p-3 rounded-lg text-sm ${
              signResult.ok
                ? 'bg-warning-bg border border-amber-200 dark:border-amber-800 text-warning'
                : 'bg-danger-bg border border-red-200 dark:border-red-800 text-danger'
            }`}>
              <div className="flex justify-between items-center">
                <span className="font-semibold">
                  Assessor signature — {signResult.name}{signResult.ok ? '' : ': nothing was signed'}
                </span>
                <button onClick={() => setSignResult(null)} className="text-muted hover:text-gray-700 dark:hover:text-gray-300">
                  <Icon name={IconName.Close} className="w-4 h-4" />
                </button>
              </div>
              <ul className="mt-2 space-y-1">
                {signResult.lines.map((line, i) => (
                  <li key={i} className="text-xs">{line}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="p-0">
            {loadingStudents ? (
              <div className="flex flex-col items-center justify-center py-12 text-muted">
                <Icon name={IconName.Spinner} className="w-8 h-8 animate-spin text-blue-500 mb-3" />
                <p>Loading students across manual and synced enrolments...</p>
              </div>
            ) : students.length === 0 ? (
              <div className="py-12 text-center text-muted">
                <Icon name={IconName.Users} className="w-12 h-12 mx-auto text-muted mb-3" />
                <p>No students enrolled in this class.</p>
              </div>
            ) : (
              <>
              {/* Select All row */}
              <div className="px-5 py-2 bg-surface-elevated border-b border-default flex items-center">
                <input
                  type="checkbox"
                  checked={selectedForCert.size === students.length && students.length > 0}
                  onChange={toggleAllCertSelection}
                  className="w-4 h-4 rounded border-strong text-primary focus:ring-blue-500 mr-3 cursor-pointer"
                />
                <span className="text-xs text-muted">
                  {selectedForCert.size === students.length ? 'Deselect All' : 'Select All'}
                </span>
                <span className="ml-auto text-[10px] text-muted">
                  {assessmentMethods.length > 0 && (
                    <>Submission status: {assessmentMethods.map(m => `${(METHOD_INFO[m] || { abbr: m }).abbr} = ${(METHOD_INFO[m] || { label: m }).label}`).join(' · ')} · </>
                  )}
                  CF = Course Feedback (ticked when the learner submits it) · TQ = TRAQOM Survey (ticked when the learner scans the TRAQOM QR; tick manually otherwise) · {asrEnabled && <>ASR = Learner signed the Assessment Summary Record · </>}AS = Assessor Sign ({asrEnabled ? 'signs the Assessment Summary Record and every submitted assessment' : 'signs every submitted assessment'})
                </span>
              </div>

              <ul className="divide-y divide-default">
                {students.map((student, idx) => {
                  const sId = student.enrolment_id || student.student_name;
                  const isSaving = savingStatus[sId];
                  const dup = duplicateOf(student);
                  return (
                    <li key={sId} className="px-5 py-4 flex items-center gap-6 hover:bg-surface-hover transition-colors">
                      {/* Name column takes two parts of the free width (the certificate /
                          competency block takes one), at least 20rem: long names and emails
                          fit, the status checkboxes sit towards the middle, and every row
                          lines them up at the same place */}
                      <div className="flex items-center flex-[2] basis-0 min-w-[20rem]">
                        <input
                          type="checkbox"
                          checked={selectedForCert.has(student.enrolment_id)}
                          onChange={() => toggleCertSelection(student.enrolment_id)}
                          className="w-4 h-4 rounded border-strong text-primary focus:ring-blue-500 mr-3 cursor-pointer flex-shrink-0"
                        />
                        <div className="flex-shrink-0 mr-4 text-muted font-mono text-sm w-6 text-right">
                          {idx + 1}.
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-on-surface break-words">
                            {student.student_name}
                            {student.source === 'ssg' && (
                              <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium bg-purple-100 text-purple-800 dark:bg-purple-900/30 dark:text-purple-400">
                                SSG Sync
                              </span>
                            )}
                            {dup && (
                              <button
                                type="button"
                                onClick={() => openMerge(dup.userIds)}
                                title={dup.keepRow
                                  ? `This looks like the learner on row ${dup.keepRow} with another account. Merge them into one.`
                                  : 'This learner has more than one account. Merge them into one.'}
                                className="ml-2 inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-warning-bg text-warning hover:underline align-middle"
                              >
                                <Icon name={IconName.Users} className="w-3 h-3" />
                                {dup.keepRow ? `Same learner as #${dup.keepRow}? Merge` : `${dup.userIds.length} accounts · Merge`}
                              </button>
                            )}
                          </p>
                          {/* A merged learner lists every email they enrolled under; the first
                              line also links to their assessment-records folder in Drive */}
                          {(student.emails && student.emails.length > 0 ? student.emails : [student.email]).map((email, i) => (
                            <p key={email || i} className="text-xs text-muted flex items-center gap-2 flex-wrap">
                              <span className="break-all">{email || 'No email provided'}</span>
                              {i === 0 && student.assessment_folder_url && (
                                <a
                                  href={student.assessment_folder_url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  title="Open this learner's assessment records folder in Google Drive"
                                  className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
                                >
                                  <Icon name={IconName.Folder} className="w-3.5 h-3.5" />
                                  Assessment Records
                                </a>
                              )}
                            </p>
                          ))}
                        </div>
                      </div>

                      {/* In this order (user rule, 2026-12-04): the assessment submission status
                          (WA, PP, … ticked when the learner has submitted that method), the
                          Course Feedback form (CF, ticked when the learner submits it), the
                          TRAQOM survey box (TQ, ticked by the learner's QR scan or the trainer), the learner's Assessment Summary
                          Record signature (ASR), AS (Assessor Sign), then the Assessor Sign button */}
                      <div className="flex items-center gap-3 pr-3 border-r border-default flex-shrink-0">
                          {assessmentMethods.map(m => {
                            const info = METHOD_INFO[m] || { abbr: m, label: m };
                            const submitted = student.submitted_assessments?.includes(m);
                            if (m === 'oralQuestioning') {
                              // OQ is graded online: the tick opens the assessor's Oral Questioning form.
                              return (
                                <button
                                  key={m}
                                  type="button"
                                  onClick={() => setOralLearner({
                                    name: student.student_name,
                                    enrolmentIds: student.enrolment_ids?.length ? student.enrolment_ids : [student.enrolment_id],
                                  })}
                                  title={`${info.label}: ${submitted ? 'Graded — click to view or edit the form' : 'Not graded yet — click to open the Oral Questioning form'}`}
                                  className="flex items-center gap-1 w-10 cursor-pointer select-none hover:underline"
                                >
                                  <input
                                    type="checkbox"
                                    checked={!!submitted}
                                    readOnly
                                    tabIndex={-1}
                                    className="w-3.5 h-3.5 rounded border-strong accent-green-600 pointer-events-none"
                                  />
                                  <span className={`text-[10px] font-semibold ${submitted ? 'text-success' : 'text-primary'}`}>
                                    {info.abbr}
                                  </span>
                                </button>
                              );
                            }
                            return (
                              <label
                                key={m}
                                title={`${info.label}: ${submitted ? 'Submitted' : 'Not submitted'}`}
                                className="flex items-center gap-1 w-10 cursor-default select-none"
                              >
                                <input
                                  type="checkbox"
                                  checked={!!submitted}
                                  readOnly
                                  tabIndex={-1}
                                  className="w-3.5 h-3.5 rounded border-strong accent-green-600 pointer-events-none"
                                />
                                <span className={`text-[10px] font-semibold ${
                                  submitted ? 'text-success' : 'text-muted'
                                }`}>
                                  {info.abbr}
                                </span>
                              </label>
                            );
                          })}
                          {/* Course Feedback — read only, ticked when the learner submits the feedback form */}
                          <label
                            title={`Course Feedback: ${student.feedback_submitted ? 'Submitted' : 'Not submitted yet'}`}
                            className="flex items-center gap-1 w-10 cursor-default select-none"
                          >
                            <input
                              type="checkbox"
                              checked={!!student.feedback_submitted}
                              readOnly
                              tabIndex={-1}
                              className="w-3.5 h-3.5 rounded border-strong accent-sky-600 pointer-events-none"
                            />
                            <span className={`text-[10px] font-semibold ${
                              student.feedback_submitted ? 'text-sky-700 dark:text-sky-400' : 'text-muted'
                            }`}>
                              CF
                            </span>
                          </label>
                          {/* TRAQOM survey — ticked by the learner's QR scan (lib/traqom/scan.ts) or by hand; SSG publishes no per-learner completion */}
                          <label
                            title={`TRAQOM Survey: ${student.traqom_completed ? 'Completed' : 'Not completed'} — click to toggle`}
                            className={`flex items-center gap-1 w-10 select-none ${
                              savingTraqom[sId] ? 'opacity-50 cursor-wait' : 'cursor-pointer'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={!!student.traqom_completed}
                              onChange={() => handleToggleTraqom(student, idx)}
                              disabled={savingTraqom[sId]}
                              className="w-3.5 h-3.5 rounded border-strong accent-indigo-600 cursor-pointer disabled:cursor-wait"
                            />
                            <span className={`text-[10px] font-semibold ${
                              student.traqom_completed ? 'text-indigo-600 dark:text-indigo-400' : 'text-muted'
                            }`}>
                              TQ
                            </span>
                          </label>
                          {/* ASR: the learner has signed their Assessment Summary Record (read only) */}
                          {asrEnabled && (
                            <label
                              title={`Assessment Summary Record: ${student.asr_learner_signed ? 'signed by the learner' : 'not signed by the learner yet (the learner signs on their course page or phone)'}`}
                              className="flex items-center gap-1 w-12 cursor-default select-none"
                            >
                              <input
                                type="checkbox"
                                checked={!!student.asr_learner_signed}
                                readOnly
                                tabIndex={-1}
                                className="w-3.5 h-3.5 rounded border-strong accent-sky-600 pointer-events-none"
                              />
                              <span className={`text-[10px] font-semibold ${student.asr_learner_signed ? 'text-info' : 'text-muted'}`}>ASR</span>
                            </label>
                          )}
                          {/* Assessor sign-off — stamps name/NRIC/date/signature onto the
                              learner's uploaded PDF/DOCX/ODT/Pages files (tick to sign, untick to restore) */}
                          {(() => {
                            const st = assessorSignState(student);
                            const busy = !!signingStudent[sId] || !!signingAsr[sId];
                            const what = [
                              ...(st.hasAsr ? ['the Assessment Summary Record'] : []),
                              ...(st.hasFiles ? [`${student.document_count} submitted assessment${student.document_count === 1 ? '' : 's'}`] : []),
                            ].join(' and ');
                            const title = !st.canSign
                              ? 'Assessor Sign: nothing to sign yet (no submitted assessment and no Assessment Summary Record)'
                              : st.signed
                                ? `Assessor Sign: your signature is on ${what} — untick to remove it`
                                : `Assessor Sign: tick to sign ${what} with your name, NRIC, date and signature${st.partly ? ' (partly signed)' : ''}`;
                            return (
                              <label
                                title={title}
                                className={`flex items-center gap-1 w-10 select-none ${
                                  busy ? 'opacity-50 cursor-wait' : st.canSign ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'
                                }`}
                              >
                                {busy ? (
                                  <Icon name={IconName.Spinner} className="w-3.5 h-3.5 animate-spin text-warning" />
                                ) : (
                                  <input
                                    type="checkbox"
                                    checked={st.signed}
                                    ref={el => { if (el) el.indeterminate = st.partly; }}
                                    onChange={() => handleToggleAssessorSign(student, idx)}
                                    disabled={!st.canSign}
                                    className="w-3.5 h-3.5 rounded border-strong accent-amber-600 cursor-pointer disabled:cursor-not-allowed"
                                  />
                                )}
                                <span className={`text-[10px] font-semibold ${st.signed ? 'text-warning' : 'text-muted'}`}>
                                  AS
                                </span>
                              </label>
                            );
                          })()}
                          {/* Assessor Sign button: signs the Assessment Summary Record and every
                              submitted assessment in one go; AS ticks when done */}
                          {(() => {
                            const st = assessorSignState(student);
                            const busy = !!signingStudent[sId] || !!signingAsr[sId];
                            return (
                              <button
                                type="button"
                                onClick={() => { if (!st.signed) handleToggleAssessorSign(student, idx); }}
                                disabled={busy || !st.canSign || st.signed}
                                title={st.signed
                                  ? 'Signed — untick AS to remove your signature'
                                  : st.canSign
                                    ? 'Sign the Assessment Summary Record and every submitted assessment with your saved assessor signature'
                                    : 'Nothing to sign yet'}
                                className={`btn ${st.signed ? 'btn-ghost text-success' : 'btn-outline'} text-xs px-2.5 py-1 whitespace-nowrap w-32 justify-center disabled:cursor-not-allowed ${
                                  !st.canSign ? 'opacity-50' : ''
                                }`}
                              >
                                {busy ? (
                                  <Icon name={IconName.Spinner} className="w-3.5 h-3.5 animate-spin" />
                                ) : st.signed ? (
                                  <><Icon name={IconName.CheckCircle} className="w-3.5 h-3.5" /> Signed</>
                                ) : (
                                  <><Icon name={IconName.Edit} className="w-3.5 h-3.5" /> Assessor Sign</>
                                )}
                              </button>
                            );
                          })()}
                      </div>

                      <div className="flex items-center justify-end space-x-4 flex-1 basis-0 flex-shrink-0">
                        {/* Certificate Status Badge — verified against Google Drive.
                            Fixed-width column (always rendered) so the submission
                            checkboxes stay aligned across rows. */}
                        <div className="w-32 flex justify-start flex-shrink-0">
                        {student.is_competent && (() => {
                          const verification = certVerification[sId];
                          let badgeClass = 'bg-warning-bg text-warning';
                          let badgeIcon = IconName.Clock;
                          let badgeText = 'Cert Pending';

                          if (student.certificate) {
                            if (verification?.checking) {
                              badgeClass = 'bg-info-bg text-primary';
                              badgeIcon = IconName.Spinner;
                              badgeText = 'Verifying...';
                            } else if (verification?.exists === true) {
                              badgeClass = 'bg-success-bg text-success';
                              badgeIcon = IconName.CheckCircle;
                              badgeText = 'Cert Issued';
                            } else if (verification?.exists === false) {
                              badgeClass = 'bg-danger-bg text-danger';
                              badgeIcon = IconName.Close;
                              badgeText = 'Cert Missing';
                            } else {
                              // Verification not yet run (e.g. just toggled competent)
                              badgeClass = 'bg-warning-bg text-warning';
                              badgeIcon = IconName.Clock;
                              badgeText = 'Cert Generating';
                            }
                          }

                          const badgeContent = (
                            <span className={`inline-flex items-center gap-1 text-xs font-semibold px-2 py-1 rounded-full ${badgeClass}`}>
                              <Icon name={badgeIcon} className={`w-3.5 h-3.5 ${verification?.checking ? 'animate-spin' : ''}`} />
                              {badgeText}
                            </span>
                          );

                          // Make it clickable if there is a certificate URL
                          if (student.certificate && verification?.exists === true) {
                            return (
                              <a
                                href={student.certificate}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="hover:opacity-80 transition-opacity"
                                title="Click to view file in Google Drive"
                              >
                                {badgeContent}
                              </a>
                            );
                          }
                          
                          return badgeContent;
                        })()}
                        </div>

                        <span className={`inline-block w-40 text-right whitespace-nowrap text-xs font-semibold uppercase tracking-wider ${
                            student.is_competent ? 'text-success' : 'text-muted'
                          }`}>
                            {student.is_competent ? 'Competent' : 'Not Yet Competent'}
                        </span>
                        
                        {/* iOS-style toggle switch */}
                        <div className="relative inline-block w-12 h-6 align-middle select-none transition duration-200 ease-in">
                          <input
                            type="checkbox"
                            id={`toggle-${sId}`}
                            checked={student.is_competent}
                            onChange={() => handleToggleCompetency(student, idx)}
                            disabled={isSaving}
                            className="toggle-checkbox absolute block w-6 h-6 rounded-full bg-white border-4 appearance-none cursor-pointer focus:outline-none focus:ring-2 focus:ring-blue-500"
                            style={{
                              borderColor: student.is_competent ? '#10B981' : '#D1D5DB',
                              transform: student.is_competent ? 'translateX(100%)' : 'translateX(0)',
                              transition: 'all 0.2s ease-in-out',
                              zIndex: 10
                            }}
                          />
                          <label
                            htmlFor={`toggle-${sId}`}
                            className={`toggle-label block overflow-hidden h-6 rounded-full cursor-pointer ${
                              student.is_competent ? 'bg-green-500' : 'bg-gray-300 dark:bg-gray-600'
                            }`}
                            style={{ transition: 'background-color 0.2s ease-in-out' }}
                          ></label>
                        </div>
                        
                        {isSaving && (
                          <div className="absolute right-[6.5rem]">
                            <Icon name={IconName.Spinner} className="w-4 h-4 animate-spin text-blue-500" />
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
              </>
            )}
          </div>
        </div>
      )}

      {/* Assessor sign-off demo video */}
      {oralLearner && selectedCourseRunId && (
        <OralQuestioningForm
          courseRunId={selectedCourseRunId}
          learner={oralLearner}
          onClose={() => setOralLearner(null)}
          onSubmitted={() => fetchStudents(true)}
        />
      )}
      {showSignDemo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm" onClick={() => setShowSignDemo(false)}>
          <div className="relative bg-surface rounded-2xl shadow-2xl p-4 w-full max-w-4xl mx-4" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3 px-1">
              <h3 className="text-base font-bold text-on-surface">Demo: Assessor Sign-off</h3>
              <button
                onClick={() => setShowSignDemo(false)}
                className="p-1.5 rounded-full text-muted hover:text-on-surface hover:bg-surface-hover transition-colors"
                aria-label="Close"
              >
                <Icon name={IconName.Close} className="w-5 h-5" />
              </button>
            </div>
            <video
              src="/videos/assessor-sign-off-demo.mp4"
              controls
              autoPlay
              playsInline
              className="w-full rounded-lg bg-black aspect-video"
            />
          </div>
        </div>
      )}

      {/* Merge duplicate accounts: plan (dry run) → confirm → done */}
      {mergeDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm" onClick={() => !mergeDialog.loading && setMergeDialog(null)}>
          <div className="card w-full max-w-lg mx-4 p-5 space-y-4" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="merge-learners-title">
            <div className="flex items-center justify-between">
              <h3 id="merge-learners-title" className="text-base font-bold text-on-surface">Merge learner accounts</h3>
              <button
                onClick={() => setMergeDialog(null)}
                disabled={mergeDialog.loading}
                className="p-1.5 rounded-full text-muted hover:text-on-surface hover:bg-surface-hover transition-colors"
                aria-label="Close"
              >
                <Icon name={IconName.Close} className="w-5 h-5" />
              </button>
            </div>
            {mergeDialog.loading && !mergeDialog.plan && (
              <p className="flex items-center gap-2 text-sm text-muted">
                <Icon name={IconName.Spinner} className="w-4 h-4 animate-spin" /> Checking the accounts…
              </p>
            )}
            {mergeDialog.plan && (
              <div className="space-y-3 text-sm">
                <div className="rounded-lg border border-default p-3">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-success">Keep</p>
                  <p className="font-medium text-on-surface">{mergeDialog.plan.keep.name}</p>
                  <p className="text-xs text-muted break-all">{mergeDialog.plan.keep.email}</p>
                </div>
                {mergeDialog.plan.merged.map(m => (
                  <div key={m.userId || m.email || ''} className="rounded-lg border border-default p-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-warning">Merge into it</p>
                    <p className="font-medium text-on-surface">{m.name}</p>
                    <p className="text-xs text-muted break-all">{m.email}</p>
                  </div>
                ))}
                {!mergeDialog.done && (
                  <p className="text-xs text-on-surface-secondary">
                    Attendance, signatures, assessments, Course Feedback and TRAQOM move to the kept account, and the
                    other account is removed. The learner can still sign in and check in with either email.
                  </p>
                )}
              </div>
            )}
            {mergeDialog.error && (
              <p className="text-sm text-danger bg-danger-bg rounded-lg p-3">{mergeDialog.error}</p>
            )}
            {mergeDialog.done && (
              <p className="text-sm text-success bg-success-bg rounded-lg p-3">{mergeDialog.done}</p>
            )}
            <div className="flex justify-end gap-2">
              {mergeDialog.done || (mergeDialog.error && !mergeDialog.plan) ? (
                <button className="btn btn-primary btn-sm" onClick={() => setMergeDialog(null)}>Close</button>
              ) : (
                <>
                  <button className="btn btn-outline btn-sm" onClick={() => setMergeDialog(null)} disabled={mergeDialog.loading}>Cancel</button>
                  <button className="btn btn-primary btn-sm inline-flex items-center gap-1.5" onClick={confirmMerge} disabled={mergeDialog.loading || !mergeDialog.plan}>
                    {mergeDialog.loading && mergeDialog.plan && <Icon name={IconName.Spinner} className="w-3.5 h-3.5 animate-spin" />}
                    Merge
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Auto Merge: scan → the trainer ticks the accounts to merge → result */}
      {autoMerge && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm" onClick={() => !autoMerge.loading && setAutoMerge(null)}>
          <div className="card w-full max-w-2xl mx-4 p-5 space-y-4 max-h-[85vh] overflow-y-auto" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="auto-merge-title">
            <div className="flex items-center justify-between">
              <h3 id="auto-merge-title" className="text-base font-bold text-on-surface">Auto Merge duplicate accounts</h3>
              <button
                onClick={() => setAutoMerge(null)}
                disabled={autoMerge.loading}
                className="p-1.5 rounded-full text-muted hover:text-on-surface hover:bg-surface-hover transition-colors"
                aria-label="Close"
              >
                <Icon name={IconName.Close} className="w-5 h-5" />
              </button>
            </div>

            {autoMerge.loading && !autoMerge.groups && (
              <p className="flex items-center gap-2 text-sm text-muted">
                <Icon name={IconName.Spinner} className="w-4 h-4 animate-spin" /> Checking this class for learners with more than one account…
              </p>
            )}

            {autoMerge.groups && !autoMerge.done && (
              autoMerge.groups.length === 0 ? (
                <p className="text-sm text-success bg-success-bg rounded-lg p-3">No duplicate accounts found in this class. Every learner has one account.</p>
              ) : (
                <div className="space-y-3 text-sm">
                  <p className="text-on-surface-secondary">
                    These learners have more than one account in this class. Untick any that are different people, then Merge.
                  </p>
                  {autoMerge.groups.map(g => (
                    <div key={g.keep.userId} className="rounded-lg border border-default p-3 space-y-2">
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-success">
                          Keep{g.keep.ssgEnrolled ? ' · SSG enrolled' : ''}
                        </p>
                        <p className="font-medium text-on-surface">{g.keep.name}</p>
                        <p className="text-xs text-muted break-all">{g.keep.email}</p>
                      </div>
                      {g.merge.map(m => {
                        const key = `${g.keep.userId}:${m.userId}`;
                        return (
                          <label
                            key={key}
                            className={`flex items-start gap-2 rounded-lg p-2 ${m.refused ? 'bg-danger-bg' : 'bg-surface-elevated cursor-pointer hover:bg-surface-hover'}`}
                          >
                            <input
                              type="checkbox"
                              className="mt-1"
                              checked={autoMerge.ticked.has(key)}
                              disabled={!!m.refused || autoMerge.loading}
                              onChange={() => toggleAutoMergePair(key)}
                            />
                            <span className="min-w-0">
                              <span className="block text-[11px] font-semibold uppercase tracking-wide text-warning">
                                Merge into it · {MATCH_LABEL[m.match] || m.match}
                              </span>
                              <span className="block font-medium text-on-surface">{m.name}</span>
                              <span className="block text-xs text-muted break-all">{m.email}</span>
                              {m.refused && <span className="block text-xs text-danger mt-1">Needs staff: {m.refused}</span>}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  ))}
                  <p className="text-xs text-on-surface-secondary">
                    Attendance, signatures, assessments, Course Feedback and TRAQOM move to the kept account, and the
                    other account is removed. The learner can still sign in and check in with either email.
                  </p>
                </div>
              )
            )}

            {autoMerge.done && (
              <div className="space-y-2 text-sm">
                {autoMerge.done.merged.length > 0 && (
                  <div className="text-success bg-success-bg rounded-lg p-3">
                    <p className="font-medium">Merged {autoMerge.done.merged.length} account{autoMerge.done.merged.length === 1 ? '' : 's'}:</p>
                    <ul className="list-disc pl-5 mt-1">
                      {autoMerge.done.merged.map((m, i) => <li key={i}>{m.merged} into {m.keep}</li>)}
                    </ul>
                  </div>
                )}
                {autoMerge.done.failed.length > 0 && (
                  <div className="text-danger bg-danger-bg rounded-lg p-3">
                    <p className="font-medium">Not merged:</p>
                    <ul className="list-disc pl-5 mt-1">
                      {autoMerge.done.failed.map((f, i) => <li key={i}>{f.name ? `${f.name}: ` : ''}{f.reason}</li>)}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {autoMerge.error && (
              <p className="text-sm text-danger bg-danger-bg rounded-lg p-3">{autoMerge.error}</p>
            )}

            <div className="flex justify-end gap-2">
              {autoMerge.done || !autoMerge.groups || autoMerge.groups.length === 0 ? (
                <button className="btn btn-primary btn-sm" onClick={() => setAutoMerge(null)} disabled={autoMerge.loading}>Close</button>
              ) : (
                <>
                  <button className="btn btn-outline btn-sm" onClick={() => setAutoMerge(null)} disabled={autoMerge.loading}>Cancel</button>
                  <button
                    className="btn btn-primary btn-sm inline-flex items-center gap-1.5"
                    onClick={confirmAutoMerge}
                    disabled={autoMerge.loading || autoMerge.ticked.size === 0}
                  >
                    {autoMerge.loading && <Icon name={IconName.Spinner} className="w-3.5 h-3.5 animate-spin" />}
                    Merge {autoMerge.ticked.size} account{autoMerge.ticked.size === 1 ? '' : 's'}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      <AssessorSignatureDialog
        open={showAssessorDialog}
        onClose={() => { setShowAssessorDialog(false); setPendingSign(null); }}
        onSaved={handleAssessorSaved}
      />
    </div>
  );
};

export default AssessmentGrading;
