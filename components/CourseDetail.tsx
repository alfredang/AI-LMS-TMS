import { displayCourseCodes } from '@lib/utils/courseCodes';
import { isLabsUnit } from '@lib/courseLessonUnits';
import React, { useState, useEffect } from 'react';
import { useRouter } from 'next/router';
import { createPortal } from 'react-dom';
import { useLms } from '@contexts/LmsContext';
import { Button } from './ui/Button';
import { Icon, IconName } from './ui/Icon';
import { Card } from './ui/Card';
import Spinner from './ui/Spinner';
import { UserRole, CourseAssessment, AdminPage, TrainerPage, AssessmentMethodKey, ASSESSMENT_METHOD_LABELS } from '@app-types';
import GradingView from './GradingView';
import { extractFilenameFromPath } from '@utils/fileUtils';
import { courseService } from '@lib/services/courseService';
import { getApiUrl, getDownloadUrl } from '@/lib/urlHelpers';
import { AssessmentSummarySection } from './trainer/AssessmentSummarySection';
import { ClassPhotoUpload } from './trainer/ClassPhotoUpload';
import { VirtualMeetingLinkEditor } from './trainer/VirtualMeetingLinkEditor';
import { PracticeExamPanel } from './trainer/PracticeExamPanel';
import { WhatsappGroupPanel, LearnerWhatsappGroup } from './trainer/WhatsappGroupPanel';
import { SoftwareDownloadPanel } from './SoftwareDownloadPanel';
import { ClassFeedbackSection } from './trainer/ClassFeedbackSection';
import { ClassQuizResultsSection } from './trainer/ClassQuizResultsSection';
import { QuizScoresButton, QuizScoresPanel, useClassQuizResults } from './trainer/QuizRowScores';
import { SwdaEnrolmentSection } from './trainer/SwdaEnrolmentSection';
import QuizTakerModal from './QuizTakerModal';
import EmbeddedVideo from './EmbeddedVideo';
import QuizQrOverlay, { MyQuizQrOverlay } from './QuizQrOverlay';
import { AssessmentWordDownloadButton } from './learner/AssessmentWordDownloadButton';
import { OralQuestioningClassPanel } from './trainer/OralQuestioningForm';
import { AssessmentUploadZone, AssessmentUploadState, UploadSuccessAlert, runAssessmentUpload } from './learner/AssessmentUploadZone';
import { TRAQOM_ENTRY_HINT, TRAQOM_QR_IMAGE, TRAQOM_SURVEY_URL, traqomQrCodeUrl, traqomScanPath } from '../lib/traqom/scanLink';

// --- Types (assuming these exist in your project) ---
interface Topic {
    id: string;
    title: string;
    subtopics: Subtopic[];
}

interface Subtopic {
    id: string;
    title: string;
}

interface Assessment {
    id: string;
    title: string;
    category: string;
    status: string;
    file_url: string;
}

interface LearnerProgress {
    email: string;
    name: string;
    progressPercent: number;
    completedSubtopics: string[];
    submissions: Submission[];
}

interface Submission {
    assessmentId: string;
    fileName: string;
    submittedAt: string;
}

interface Course {
    id: string;
    title: string;
    courseCode: string;
    tscTitle?: string;
    tscCode?: string;
    /** CASL courses only — CASL has no TSC, its skill area is shown here instead. */
    caslSkills?: string;
    courseRunId: string;
    daId?: string;
    /** Trainer name(s) of this class run, comma-separated. */
    trainerNames?: string;
    trainingHours: number;
    assessmentHours: number;
    courseType: string;
    modeOfLearning: string[];
    classStatus?: string;
    classType?: string;
    /** Physical class address: the run's venue, else the tenant's default class venue (lib/class/classVenue.ts). */
    venue?: string | null;
    virtualMeetingLink?: string | null;
    virtualMeetingHostLink?: string | null;
    virtualMeetingJoinLink?: string | null;
    virtualMeetingProvider?: 'google_meet' | 'zoom' | 'teams' | string | null;
    totalAssessments?: number;
    topics: Topic[];
    assessments?: Assessment[];
    learners?: LearnerProgress[];
    bookmarkedSubtopics?: string[];
    startDate?: string;
    endDate?: string;
    lessonPlanUrl?: string;
    facilitatorGuideUrl?: string;
    learnerGuideUrl?: string;
    slidesUrl?: string;
    trainerSlidesUrl?: string;
    activitiesUrl?: string;
    labSimulatorUrl?: string;
    practiceExamUrl?: string;
    assessmentPlanUrl?: string;
    courseLink?: string;
    assessmentRecordLink?: string;
    writtenAssessmentLink?: string;
    practicalPerformanceAssessmentLink?: string;
    writtenAssessmentPublished?: boolean;
    practicalAssessmentPublished?: boolean;
    assessmentMethods?: Record<string, { enabled: boolean; link: string }>;
    publishedAssessmentMethods?: Record<string, boolean>;
    fundingValidity?: string;
    fundingValidityStart?: string | null;
    assessmentSummaryRecordUrl?: string;
}

// --- Utility Functions ---
const toId = (label: string) => label.toLowerCase().replace(/ /g, '-');

// Standard assessment briefing shown when a course developer hasn't set custom text.
const DEFAULT_ASSESSMENT_BRIEFING = [
    'Place phones & other materials under the table or on the floor',
    'No photos or recording of assessment scripts',
    'No discussion during assessment',
    'Use black/blue pen for assessment [hard copies]',
    'No usage of liquid paper or correction tape',
    'Assessment scripts will be collected when the time is up',
];

const inferVirtualMeetingProvider = (link?: string | null): 'google_meet' | 'zoom' | 'teams' | null => {
    if (!link) return null;
    const normalized = link.toLowerCase();
    if (normalized.includes('zoom.us') || normalized.includes('zoomgov.com')) return 'zoom';
    if (normalized.includes('teams.microsoft.com') || normalized.includes('teams.live.com')) return 'teams';
    if (normalized.includes('meet.google.com')) return 'google_meet';
    return null;
};

// --- Reusable Components ---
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

// --- Assessment Section Component ---
const AssessmentsSection: React.FC<{
    course: Course;
    userRole: UserRole;
    developerAssessments?: any[];
    courseRunId?: string;
    courseId?: string;
    setDeveloperAssessments?: (assessments: any[]) => void;
    handleFileDownload: (filePath: string, e?: React.MouseEvent) => void;
}> = ({ course, userRole, developerAssessments, courseRunId, courseId, setDeveloperAssessments, handleFileDownload }) => {
    const {
        submissions,
        submitAssessment,
        courseAssessments,
        publishAssessment,
        loadSubmissions,
        currentUser
    } = useLms();


    const [accessCodeInputs, setAccessCodeInputs] = useState<Record<string, string>>({});
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [isResubmitting, setIsResubmitting] = useState<Record<string, boolean>>({});
    const [assessmentUploadState, setAssessmentUploadState] = useState<Record<string, AssessmentUploadState | undefined>>({});
    const [verificationStatus, setVerificationStatus] = useState<Record<string, { loading: boolean, exists?: boolean, count?: number, error?: string }>>({});
    const [hasTriggeredVerification, setHasTriggeredVerification] = useState<Record<string, boolean>>({});
    const [currentEnrollmentId, setCurrentEnrollmentId] = useState<string | null>(null);

    // Fetch current user's enrollment ID for this course run
    useEffect(() => {
        const fetchEnrollmentId = async () => {
            if (!currentUser?.id || !courseRunId || userRole !== UserRole.Learner) {
                return;
            }

            try {
                const response = await fetch(getApiUrl(`/api/enrollments?userId=${currentUser.id}&courseRunId=${courseRunId}`));
                if (!response.ok) {
                    throw new Error('Failed to fetch enrollment information');
                }

                const result = await response.json();
                if (result.success && result.data.length > 0) {
                    const enrollmentId = result.data[0].id;
                    setCurrentEnrollmentId(enrollmentId);
                    console.log('✅ Current enrollment ID fetched:', enrollmentId);
                } else {
                    console.warn('⚠️ No enrollment found for current user and course run');
                }
            } catch (error) {
                console.error('❌ Failed to fetch enrollment ID:', error);
            }
        };

        fetchEnrollmentId();
    }, [currentUser?.id, courseRunId, userRole]);

    // Function to reload developer assessments after publish/unpublish
    const reloadDeveloperAssessments = async () => {
        if ((userRole === UserRole.Developer || userRole === UserRole.TrainingProvider || userRole === UserRole.Admin) && courseId && setDeveloperAssessments) {
            try {
                const assessmentsResponse = await fetch(`/api/courses/developer-course-assessments?courseId=${courseId}`);
                const assessmentsResult = await assessmentsResponse.json();

                if (assessmentsResult.success) {
                    setDeveloperAssessments(assessmentsResult.data);
                }
            } catch (error) {
                console.error('❌ Failed to reload developer assessments:', error);
            }
        } else if (userRole !== UserRole.Developer && userRole !== UserRole.TrainingProvider && courseRunId && setDeveloperAssessments) {
            // For non-developers and non-training providers, use the original course run based endpoint
            try {
                const assessmentsResponse = await fetch(`/api/courses/developer-assessments?courseRunId=${courseRunId}`);
                const assessmentsResult = await assessmentsResponse.json();

                if (assessmentsResult.success) {
                    setDeveloperAssessments(assessmentsResult.data);
                }
            } catch (error) {
                console.error('❌ Failed to reload assessments:', error);
            }
        }
    };

    // Use developer assessments for developers and training providers, otherwise use context assessments
    const effectiveAssessments = (userRole === UserRole.Developer || userRole === UserRole.TrainingProvider || userRole === UserRole.Admin) && developerAssessments ? developerAssessments : courseAssessments;

    const [writtenPublished, setWrittenPublished] = useState<boolean>(course.writtenAssessmentPublished ?? false);
    const [practicalPublished, setPracticalPublished] = useState<boolean>(course.practicalAssessmentPublished ?? false);
    const [methodPublishState, setMethodPublishState] = useState<Record<string, boolean>>((course as any).publishedAssessmentMethods || {});

    // The course detail is fetched asynchronously, so this section first mounts
    // with the publish flags still unset. useState only reads its initial value
    // on the first render, so re-sync once the real values arrive (and whenever
    // the trainer switches to another course run) — otherwise a published
    // assessment renders as "Publish" again after a refresh.
    const incomingMethodPublishState = (course as any).publishedAssessmentMethods as Record<string, boolean> | undefined;
    const incomingMethodPublishKey = JSON.stringify(incomingMethodPublishState || {});
    useEffect(() => {
        setWrittenPublished(course.writtenAssessmentPublished ?? false);
    }, [course.writtenAssessmentPublished, courseRunId]);
    useEffect(() => {
        setPracticalPublished(course.practicalAssessmentPublished ?? false);
    }, [course.practicalAssessmentPublished, courseRunId]);
    useEffect(() => {
        setMethodPublishState(incomingMethodPublishState || {});
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [incomingMethodPublishKey, courseRunId]);

    // Filter out file-based assessments that match the link-based types (Written/Practical)
    // Only show URL/link-based assessments for these types
    const filteredFileAssessments = effectiveAssessments?.filter(assessment => {
        const category = assessment.category?.toLowerCase() || '';
        const isWrittenType = category.includes('written') || category === 'written exam';
        const isPracticalType = category.includes('practical') || category === 'practical exam';

        // Hide file-based Written/Practical assessments when link versions exist
        if (isWrittenType && course.writtenAssessmentLink) return false;
        if (isPracticalType && course.practicalPerformanceAssessmentLink) return false;

        return true;
    }) || [];

    const hasLegacyAssessmentLink = (methodKey: string) => {
        // Written/Practical always rendered via their dedicated sections, so skip in dynamic loop
        if (methodKey === 'writtenAssessment') return true;
        if (methodKey === 'practicalExam') return true;
        return false;
    };

    // State for link-based assessment submissions (Written/Practical)
    interface LinkSubmission {
        id: string;
        user_id: string;
        course_run_id: string;
        assessment_type: string;
        file_name: string;
        file_url: string;
        submitted_at: string;
    }
    const [linkSubmissions, setLinkSubmissions] = useState<LinkSubmission[]>([]);
    const [linkUploadState, setLinkUploadState] = useState<Record<string, AssessmentUploadState | undefined>>({});
    // Drive result per picked file, so a retry after a failed DB-record step doesn't re-upload to Drive.
    const driveUploadCache = React.useRef(new WeakMap<File, { fileUrl: string; studentFolderId?: string }>());
    const [isLinkResubmitting, setIsLinkResubmitting] = useState<Record<string, boolean>>({});

    // The file formats this course takes (lib/assessment/uploadFormatRule.ts). The server checks them again.
    const [uploadFormats, setUploadFormats] = useState<string[] | undefined>(undefined);
    useEffect(() => {
        setUploadFormats(undefined);
        if (!courseId || userRole !== UserRole.Learner) return;
        let cancelled = false;
        fetch(`/api/courses/assessment-upload-formats?courseId=${encodeURIComponent(courseId)}`)
            .then(r => r.json())
            .then(j => { if (!cancelled && j.success) setUploadFormats(j.formats); })
            .catch(() => undefined);
        return () => { cancelled = true; };
    }, [courseId, userRole]);

    // Fetch link-based assessment submissions for learners
    useEffect(() => {
        const fetchLinkSubmissions = async () => {
            if (!currentUser?.id || !courseRunId || userRole !== UserRole.Learner) {
                return;
            }

            try {
                const response = await fetch(`/api/assessments/submit-link?userId=${currentUser.id}&courseRunId=${courseRunId}`);
                if (!response.ok) {
                    // Don't throw - just log and continue (table might not exist yet)
                    console.warn('⚠️ Could not fetch link assessment submissions - table may not exist yet');
                    return;
                }

                const result = await response.json();
                if (result.success) {
                    setLinkSubmissions(result.data || []);
                    console.log('✅ Link assessment submissions fetched:', result.data);
                }
            } catch (error) {
                // Silently handle - this is not critical if the table doesn't exist yet
                console.warn('⚠️ Failed to fetch link assessment submissions:', error);
            }
        };

        fetchLinkSubmissions();
    }, [currentUser?.id, courseRunId, userRole]);

    // Link-based assessment file upload — starts as soon as files are picked/dropped/pasted.
    // Each file is recorded the moment it lands, so a later failure never loses earlier uploads.
    const handleLinkFiles = async (assessmentType: string, files: File[]) => {
        const courseCode = course?.courseCode || '';
        const courseName = course?.title || '';
        const studentName = currentUser?.fullName || 'Unknown Student';
        const tgsRefMatch = courseName.match(/(TGS-\d+)/) || courseCode.match(/(TGS-\d+)/);
        const tgsRef = tgsRefMatch ? tgsRefMatch[1] : courseCode;

        const uploadOne = async (file: File) => {
            const formData = new FormData();
            formData.append('file', file);

            let fetchUrl = `/api/upload/google-drive?studentName=${encodeURIComponent(studentName)}`;
            if (tgsRef) fetchUrl += `&courseCode=${encodeURIComponent(tgsRef)}`;
            if (courseName) fetchUrl += `&courseName=${encodeURIComponent(courseName)}`;
            if (courseRunId) fetchUrl += `&courseRunId=${encodeURIComponent(courseRunId)}`;

            let drive = driveUploadCache.current.get(file);
            if (!drive) {
                const uploadResponse = await fetch(fetchUrl, { method: 'POST', body: formData });
                const uploadData = await uploadResponse.json().catch(() => ({}));
                if (!uploadResponse.ok || !uploadData.success) {
                    throw new Error(uploadData.error || `Failed to upload "${file.name}".`);
                }
                drive = { fileUrl: uploadData.data.fileUrl, studentFolderId: uploadData.data.studentFolderId };
                driveUploadCache.current.set(file, drive);
            }

            const submitResponse = await fetch('/api/assessments/submit-link', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    userId: currentUser?.id,
                    courseRunId,
                    assessmentType,
                    fileName: file.name,
                    fileUrl: drive.fileUrl,
                    folderId: drive.studentFolderId
                }),
            });
            const submitResult = await submitResponse.json().catch(() => ({}));
            if (!submitResponse.ok || !submitResult.success) {
                throw new Error(submitResult.error || `Failed to record submission for "${file.name}".`);
            }

            setLinkSubmissions(prev => [...prev, {
                id: submitResult.id || `temp-${Date.now()}-${file.name}`,
                user_id: currentUser?.id || '',
                course_run_id: courseRunId || '',
                assessment_type: assessmentType,
                file_name: file.name,
                file_url: drive.fileUrl,
                submitted_at: new Date().toISOString()
            }]);
        };

        const result = await runAssessmentUpload(files, uploadOne, (s) => setLinkUploadState(prev => ({ ...prev, [assessmentType]: s })), uploadFormats);
        setLinkUploadState(prev => ({ ...prev, [assessmentType]: result }));
        if (result.status === 'error') console.error('Link submission error:', result.message);
        if (result.status === 'success' || (result.status === 'error' && (result.uploadedCount ?? 0) > 0)) {
            handleVerifyDrive(assessmentType);
            setIsLinkResubmitting(prev => ({ ...prev, [assessmentType]: false }));
        }
        if (result.status === 'success') {
            // Keep the green alert up long enough to read, then clear it.
            setTimeout(() => {
                setLinkUploadState(prev => prev[assessmentType] === result ? { ...prev, [assessmentType]: undefined } : prev);
            }, 8000);
        }
    };

    const dismissLinkUploadState = (assessmentType: string) =>
        setLinkUploadState(prev => ({ ...prev, [assessmentType]: undefined }));

    const handleDeleteSubmission = async (submissionId: string) => {
        if (!confirm('Are you sure you want to delete this uploaded file?')) return;

        try {
            const response = await fetch('/api/assessments/submit-link', {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ submissionId }),
            });

            const result = await response.json();
            if (!response.ok || !result.success) {
                throw new Error(result.error || 'Failed to delete submission.');
            }

            setLinkSubmissions(prev => prev.filter(s => s.id !== submissionId));
        } catch (error: any) {
            alert(`Delete failed: ${error.message || 'Please try again.'}`);
            console.error('Delete submission error:', error);
        }
    };

    const handlePublishLink = async (field: string, published: boolean) => {
        if (!courseRunId) return;
        try {
            const response = await fetch('/api/assessments/publish-link', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ courseRunId, field, published }),
            });
            if (!response.ok) throw new Error('Failed to update publish status');

            if (field === 'written') {
                setWrittenPublished(published);
            } else if (field === 'practical') {
                setPracticalPublished(published);
            } else {
                setMethodPublishState(prev => ({ ...prev, [field]: published }));
            }
        } catch (error) {
            console.error('❌ Failed to publish link assessment:', error);
            alert('Failed to update publish status. Please try again.');
        }
    };

    // Show "No Assessments" message if there are no assessments and no links
    const hasEnabledMethods = course.assessmentMethods && Object.values(course.assessmentMethods).some(m => m.enabled && m.link);
    if ((!effectiveAssessments || effectiveAssessments.length === 0) && !course.writtenAssessmentLink && !course.practicalPerformanceAssessmentLink && !hasEnabledMethods) {
        return (
            <ContentSection title="Assessment" collapsible>
                <div className="text-center p-6 bg-surface-elevated rounded-lg border dark:border-gray-700">
                    <Icon name={IconName.ClipboardCheck} className="w-16 h-16 text-muted mx-auto mb-4" />
                    <h4 className="text-lg font-medium text-on-surface-secondary mb-2">No Assessments Available</h4>
                    <p className="text-muted">
                        {userRole === UserRole.Developer || userRole === UserRole.TrainingProvider || userRole === UserRole.Admin
                            ? "No assessments have been created for this course yet."
                            : "This section will display the assessment once it is published by your trainer. The assessment may be either a handwritten assessment or a soft copy assessment, depending on your trainer's arrangement."
                        }
                    </p>
                </div>
            </ContentSection>
        );
    }


    const handlePublish = async (assessmentId: string) => {
        try {
            if (userRole === UserRole.Developer || userRole === UserRole.TrainingProvider || userRole === UserRole.Admin) {
                // Developers, Training Providers, and Admins cannot publish assessments - this should not be called
                console.warn('⚠️ Developers, Training Providers, and Admins cannot publish assessments');
                return;
            }

            // Find the assessment to check its category
            const assessment = effectiveAssessments?.find(a => a.id === assessmentId);
            const category = assessment?.category?.toLowerCase() || '';

            // Use standard LMS context for trainer and other roles
            await publishAssessment(assessmentId, true);

            // If publishing file-based written assessment, unpublish link-based written
            if ((category.includes('written') || category === 'written exam') && course.writtenAssessmentLink && writtenPublished) {
                await handlePublishLink('written', false);
            }

            // If publishing file-based practical assessment, unpublish link-based practical
            if ((category.includes('practical') || category === 'practical exam') && course.practicalPerformanceAssessmentLink && practicalPublished) {
                await handlePublishLink('practical', false);
            }
        } catch (error) {
            console.error('❌ Failed to publish assessment:', error);
            alert('Failed to publish assessment. Please try again.');
        }
    };

    const handleUnpublish = async (assessmentId: string) => {
        try {
            if (userRole === UserRole.Developer || userRole === UserRole.TrainingProvider || userRole === UserRole.Admin) {
                // Developers, Training Providers, and Admins cannot unpublish assessments - this should not be called
                console.warn('⚠️ Developers, Training Providers, and Admins cannot unpublish assessments');
                return;
            }

            // Use standard LMS context for trainer and other roles
            await publishAssessment(assessmentId, false);
        } catch (error) {
            console.error('❌ Failed to unpublish assessment:', error);
            alert('Failed to unpublish assessment. Please try again.');
        }
    };


    // Uploaded-paper assessment: one file, uploads as soon as it is picked/dropped/pasted.
    const handleAssessmentFiles = async (assessmentId: string, files: File[]) => {
        const courseCode = course?.courseCode || '';
        const courseName = course?.title || '';
        const studentName = currentUser?.fullName || 'Unknown Student';
        const tgsRefMatch = courseName.match(/(TGS-\d+)/) || courseCode.match(/(TGS-\d+)/);
        const tgsRef = tgsRefMatch ? tgsRefMatch[1] : courseCode;

        const uploadOne = async (file: File) => {
            const formData = new FormData();
            formData.append('file', file);

            // Adding query parameters for the backend to build the folder structure
            let fetchUrl = `/api/upload/google-drive?studentName=${encodeURIComponent(studentName)}`;
            if (tgsRef) fetchUrl += `&courseCode=${encodeURIComponent(tgsRef)}`;
            if (courseName) fetchUrl += `&courseName=${encodeURIComponent(courseName)}`;
            if (courseRunId) fetchUrl += `&courseRunId=${encodeURIComponent(courseRunId)}`;

            let drive = driveUploadCache.current.get(file);
            if (!drive) {
                const response = await fetch(fetchUrl, { method: 'POST', body: formData });
                const data = await response.json().catch(() => ({}));
                if (!response.ok || !data.success) {
                    throw new Error(data.error || `Failed to upload "${file.name}".`);
                }
                drive = { fileUrl: data.data.fileUrl, studentFolderId: data.data.studentFolderId };
                driveUploadCache.current.set(file, drive);
            }

            // Mark as submitted in the LMS database using the returned Google Drive link
            await submitAssessment(assessmentId, file.name, drive.fileUrl);
        };

        const result = await runAssessmentUpload(files.slice(0, 1), uploadOne, (s) => setAssessmentUploadState(prev => ({ ...prev, [assessmentId]: s })), uploadFormats);
        setAssessmentUploadState(prev => ({ ...prev, [assessmentId]: result }));
        if (result.status !== 'success') {
            if (result.status === 'error') console.error('Submission error:', result.message);
            return;
        }

        await loadSubmissions();
        handleVerifyDrive(assessmentId);
        setIsResubmitting(prev => ({ ...prev, [assessmentId]: false }));
        setTimeout(() => {
            setAssessmentUploadState(prev => prev[assessmentId] === result ? { ...prev, [assessmentId]: undefined } : prev);
        }, 8000);
    };

    const handleVerifyDrive = async (assessmentId: string) => {
        setVerificationStatus(prev => ({ ...prev, [assessmentId]: { loading: true } }));
        try {
            const courseCode = course?.courseCode || '';
            const courseName = course?.title || '';
            const studentName = currentUser?.fullName || 'Unknown Student';
            const tgsRefMatch = courseName.match(/(TGS-\d+)/) || courseCode.match(/(TGS-\d+)/);
            const tgsRef = tgsRefMatch ? tgsRefMatch[1] : courseCode;

            let fetchUrl = `/api/upload/verify-drive?studentName=${encodeURIComponent(studentName)}`;
            if (tgsRef) fetchUrl += `&courseCode=${encodeURIComponent(tgsRef)}`;
            if (courseName) fetchUrl += `&courseName=${encodeURIComponent(courseName)}`;
            if (courseRunId) fetchUrl += `&courseRunId=${encodeURIComponent(courseRunId)}`;

            const response = await fetch(fetchUrl);
            const data = await response.json();

            if (!response.ok || !data.success) {
                throw new Error(data.error || data.reason || 'Verification failed');
            }

            setVerificationStatus(prev => ({ 
                ...prev, 
                [assessmentId]: { 
                    loading: false, 
                    exists: data.exists, 
                    count: data.count 
                } 
            }));
        } catch (error: any) {
            setVerificationStatus(prev => ({ 
                ...prev, 
                [assessmentId]: { 
                    loading: false, 
                    error: error.message 
                } 
            }));
        }
    };

    // Automatically trigger verification on load for existing submissions
    useEffect(() => {
        if (submissions && submissions.length > 0) {
            submissions.forEach(sub => {
                if (!hasTriggeredVerification[sub.assessment_id]) {
                    setHasTriggeredVerification(prev => ({ ...prev, [sub.assessment_id]: true }));
                    handleVerifyDrive(sub.assessment_id);
                }
            });
        }
        
        if (linkSubmissions && linkSubmissions.length > 0) {
            linkSubmissions.forEach(sub => {
                if (!hasTriggeredVerification[sub.assessment_type]) {
                    setHasTriggeredVerification(prev => ({ ...prev, [sub.assessment_type]: true }));
                    handleVerifyDrive(sub.assessment_type);
                }
            });
        }
    }, [submissions, linkSubmissions, hasTriggeredVerification]);

    const renderLearnerAssessment = (assessment: CourseAssessment) => {
        const canResubmit = isResubmitting[assessment.id];

        // Filter submissions by both assessment_id and enrollment_id to ensure 
        // submissions are specific to this learner's enrollment in this course run
        let submission;
        if (currentEnrollmentId) {
            // Use enrollment-based filtering (preferred method)
            submission = submissions.find(s =>
                s.assessment_id === assessment.id &&
                s.enrollment_id === currentEnrollmentId
            );
        } else {
            // Fallback to assessment-only filtering if enrollment ID not available yet
            submission = submissions.find(s => s.assessment_id === assessment.id);
        }

        // Debug logging to help verify enrollment-based filtering
        console.log(`🔍 Filtering submissions for assessment ${assessment.id}:`, {
            currentEnrollmentId,
            assessmentId: assessment.id,
            totalSubmissions: submissions.length,
            filteringMethod: currentEnrollmentId ? 'enrollment-based' : 'assessment-only (fallback)',
            allSubmissions: submissions.map(s => ({
                assessment_id: s.assessment_id,
                enrollment_id: s.enrollment_id,
                course_run_id: s.course_run_id,
                file_name: s.file_name
            })),
            matchingByAssessment: submissions.filter(s => s.assessment_id === assessment.id),
            foundSubmissionByEnrollment: submission
        });

        // Only show assessments that are published by the trainer
        if (!assessment.published) {
            return (
                <div className="text-center py-4 px-2">
                    <Icon name={IconName.ClipboardCheck} className="w-10 h-10 text-muted mx-auto mb-2" />
                    <p className="text-sm text-muted">
                        This section will display the assessment once it is published by your trainer. The assessment may be either a handwritten assessment or a soft copy assessment, depending on your trainer's arrangement.
                    </p>
                </div>
            );
        }

        if (submission && !canResubmit) {
            const vStatus = verificationStatus[assessment.id];
            
            return (
                <div className="bg-success-bg p-3 rounded-md border border-green-200 dark:border-green-800 space-y-3">
                    <div className="flex justify-between items-center">
                        <div>
                            <p className="font-semibold text-success">Submitted: {submission.file_name}</p>
                            <p className="text-xs text-success">On: {new Date(submission.submitted_at).toLocaleString()}</p>
                        </div>
                        <Button variant="ghost" size="sm" onClick={() => setIsResubmitting(prev => ({ ...prev, [assessment.id]: true }))}>
                            Resubmit
                        </Button>
                    </div>
                    {assessmentUploadState[assessment.id]?.status === 'success' && (
                        <UploadSuccessAlert
                            fileNames={(assessmentUploadState[assessment.id] as { fileNames: string[] }).fileNames}
                            onDismiss={() => setAssessmentUploadState(prev => ({ ...prev, [assessment.id]: undefined }))}
                        />
                    )}
                    {vStatus && (
                        <div className={`text-sm p-2 rounded-md ${vStatus.loading ? 'bg-info-bg text-blue-700' : vStatus.exists ? 'bg-success-bg text-success' : 'bg-danger-bg text-danger'}`}>
                            {vStatus.loading && <span className="flex items-center gap-2"><div className="w-3 h-3 rounded-full border-2 border-blue-600 border-t-transparent animate-spin"></div> Checking Google Drive...</span>}
                            {!vStatus.loading && vStatus.exists && `✅ Verified: Found in Drive`}
                            {!vStatus.loading && !vStatus.exists && `⚠️ File missing from Google Drive! (${vStatus.error || 'Folder empty or deleted'})`}
                        </div>
                    )}
                </div>
            );
        }

        return (
            <div>
                {assessment.file_url && (
                    <div className="mb-4">
                        <div
                            onClick={(e) => handleFileDownload(assessment.file_url!, e)}
                            className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors cursor-pointer"
                        >
                            <Icon name={IconName.FilePdf} className="w-8 h-8 text-danger flex-shrink-0" />
                            <div>
                                <p className="font-semibold text-on-surface">{extractFilenameFromPath(assessment.file_url)}</p>
                                <p className="text-xs text-muted">Click to download assessment questions</p>
                            </div>
                        </div>
                    </div>
                )}
                <div className="mt-4">
                    <AssessmentUploadZone
                        formats={uploadFormats}
                        inputId={`file-upload-${assessment.id}`}
                        label={canResubmit ? "Upload a new file to replace your previous submission" : "Upload your completed assessment file"}
                        state={assessmentUploadState[assessment.id]}
                        onFiles={(files) => handleAssessmentFiles(assessment.id, files)}
                        onDismiss={() => setAssessmentUploadState(prev => ({ ...prev, [assessment.id]: undefined }))}
                    />
                    {canResubmit && assessmentUploadState[assessment.id]?.status !== 'uploading' && (
                        <button
                            type="button"
                            onClick={() => setIsResubmitting(prev => ({ ...prev, [assessment.id]: false }))}
                            className="mt-2 text-sm text-on-surface-secondary hover:text-on-surface underline"
                        >
                            Cancel — keep my previous submission
                        </button>
                    )}
                </div>
            </div>
        );
    };

    const renderTrainerAssessment = (assessment: CourseAssessment) => {
        return (
            <div className="space-y-3">
                {/* Show assessment file download if available */}
                {assessment.file_url && (
                    <div
                        onClick={(e) => handleFileDownload(assessment.file_url!, e)}
                        className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors cursor-pointer"
                    >
                        <Icon name={IconName.FilePdf} className="w-8 h-8 text-danger flex-shrink-0" />
                        <div>
                            <p className="font-semibold text-on-surface">{extractFilenameFromPath(assessment.file_url)}</p>
                            <p className="text-xs text-muted">Click to download assessment questions</p>
                        </div>
                    </div>
                )}

                {/* Show publish/unpublish buttons only for trainers */}
                {userRole === UserRole.Trainer && (
                    assessment.published ? (
                        <div className="space-y-3">
                            <div className="bg-info-bg p-3 rounded-md border border-blue-200 dark:border-blue-800 text-center">
                                <p className="text-sm font-semibold text-info">Assessment is Live</p>
                                <p className="text-xs text-primary">Learners can now submit their work.</p>
                            </div>
                            <Button
                                onClick={() => handleUnpublish(assessment.id)}
                                variant="secondary"
                                className="w-full"
                            >
                                Unpublish Assessment
                            </Button>
                        </div>
                    ) : (
                        <Button onClick={() => handlePublish(assessment.id)}>Publish Assessment</Button>
                    )
                )}
            </div>
        );
    };

    return (
        <ContentSection title="Assessment" collapsible>
            {(userRole === UserRole.Learner || userRole === UserRole.Trainer) && (
                <p className="text-sm text-muted mb-4">
                    Open the assessment link, download the questions as a Microsoft Word document (or make a Google Doc copy), fill in the answers, then submit the completed file on the LMS.
                </p>
            )}
            {/* Other file-based assessments (excluding Written/Practical which are shown separately with toggle) */}
            {filteredFileAssessments && filteredFileAssessments.length > 0 && (
                <ul className="space-y-4">
                    {filteredFileAssessments.map(assessment => (
                        <li key={assessment.id} className="p-4 bg-gray-100/60 dark:bg-gray-800/60 rounded-lg">
                            <div className="flex items-center justify-between mb-3">
                                <div className="flex items-center">
                                    <Icon name={IconName.ClipboardCheck} className="w-5 h-5 text-primary mr-3" />
                                    <span className="font-semibold text-on-surface">{assessment.title}</span>
                                </div>
                                <span className="text-sm font-medium bg-indigo-100 text-indigo-800 px-3 py-1 rounded-full">{assessment.category}</span>
                            </div>
                            {/* Learners see assessment submission interface, trainers and developers can view/download files, trainers can also publish/unpublish */}
                            {userRole === UserRole.Learner ?
                                renderLearnerAssessment(assessment) :
                                (userRole === UserRole.Trainer || userRole === UserRole.Developer || userRole === UserRole.TrainingProvider || userRole === UserRole.Admin) ?
                                    renderTrainerAssessment(assessment) :
                                    null
                            }
                        </li>
                    ))}
                </ul>
            )}

            {/* Written Exam - Show when legacy link exists OR assessmentMethods has it enabled with a link */}
            {(() => {
                const effectiveWrittenLink = (course.assessmentMethods?.writtenAssessment?.enabled && course.assessmentMethods.writtenAssessment.link)
                    ? course.assessmentMethods.writtenAssessment.link
                    // Only fall back to legacy link when assessmentMethods is not configured at all
                    : (!course.assessmentMethods ? course.writtenAssessmentLink : null);
                return effectiveWrittenLink && (userRole === UserRole.Trainer || userRole === UserRole.Admin || userRole === UserRole.Developer || userRole === UserRole.TrainingProvider || writtenPublished) && (
                <div className="mt-1 p-3 bg-gray-100/60 dark:bg-gray-800/60 rounded-lg">
                    <div className="flex items-center justify-between mb-2">
                        <h4 className="font-semibold text-on-surface flex items-center gap-2">
                            <Icon name={IconName.ClipboardCheck} className="w-5 h-5 text-primary" />
                            Written Exam
                        </h4>
                        {writtenPublished && (
                            <span className="text-xs font-medium bg-success-bg text-success px-2 py-1 rounded-full">Published</span>
                        )}
                    </div>

                    {effectiveWrittenLink && (
                        <>
                            <div className="flex items-center gap-3 mb-3">
                                <a
                                    href={effectiveWrittenLink}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="flex items-center gap-3 p-3 flex-1 min-w-0 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors"
                                >
                                    <Icon name={IconName.ExternalLink} className="w-6 h-6 text-primary flex-shrink-0" />
                                    <div className="flex-1 min-w-0">
                                        <p className="font-medium text-on-surface">Open Assessment Link</p>
                                        <p className="text-xs text-muted">Click to open external form</p>
                                    </div>
                                </a>
                                {userRole === UserRole.Trainer && (
                                    writtenPublished ? (
                                        <Button onClick={() => handlePublishLink('written', false)} variant="secondary" className="flex-shrink-0">
                                            Unpublish
                                        </Button>
                                    ) : (
                                        <Button onClick={() => handlePublishLink('written', true)} className="flex-shrink-0">Publish</Button>
                                    )
                                )}
                            </div>
                            <AssessmentWordDownloadButton link={effectiveWrittenLink} className="mb-3" />
                        </>
                    )}

                    {/* Learner file submission for Written Exam */}
                    {userRole === UserRole.Learner && writtenPublished && (() => {
                        const writtenSubs = linkSubmissions.filter(s => s.assessment_type === 'written');

                        return (
                            <div className="mt-3 space-y-3">
                                {/* Show all uploaded files */}
                                {writtenSubs.length > 0 && (
                                    <div className="space-y-2">
                                        <p className="text-sm font-medium text-on-surface-secondary">Uploaded Files ({writtenSubs.length})</p>
                                        {writtenSubs.map((sub) => (
                                            <div key={sub.id} className="bg-success-bg p-3 rounded-md border border-green-200 dark:border-green-800 flex justify-between items-center">
                                                <div className="min-w-0 flex-1">
                                                    <p className="font-medium text-success truncate">{sub.file_name}</p>
                                                    <p className="text-xs text-success">{new Date(sub.submitted_at).toLocaleString()}</p>
                                                </div>
                                                <div className="flex items-center gap-2 flex-shrink-0 ml-2">
                                                    <a href={sub.file_url} target="_blank" rel="noopener noreferrer" className="text-primary hover:text-primary text-sm font-medium">
                                                        View
                                                    </a>
                                                    <button onClick={() => handleDeleteSubmission(sub.id)} className="text-red-500 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300 text-sm font-medium">
                                                        Delete
                                                    </button>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}

                                <AssessmentUploadZone
                                    formats={uploadFormats}
                                    inputId="link-file-upload-written"
                                    label={writtenSubs.length > 0 ? "Upload another file" : "Upload your completed assessment file"}
                                    multiple
                                    state={linkUploadState['written']}
                                    onFiles={(files) => handleLinkFiles('written', files)}
                                    onDismiss={() => dismissLinkUploadState('written')}
                                />
                            </div>
                        );
                    })()}
                </div>
            );
            })()}

            {/* Practical Exam - Show when legacy link exists OR assessmentMethods has it enabled with a link */}
            {(() => {
                const effectivePracticalLink = (course.assessmentMethods?.practicalExam?.enabled && course.assessmentMethods.practicalExam.link)
                    ? course.assessmentMethods.practicalExam.link
                    // Only fall back to legacy link when assessmentMethods is not configured at all
                    : (!course.assessmentMethods ? course.practicalPerformanceAssessmentLink : null);
                return effectivePracticalLink && (userRole === UserRole.Trainer || userRole === UserRole.Admin || userRole === UserRole.Developer || userRole === UserRole.TrainingProvider || practicalPublished) && (
                <div className="mt-1 p-3 bg-gray-100/60 dark:bg-gray-800/60 rounded-lg">
                    <div className="flex items-center justify-between mb-2">
                        <h4 className="font-semibold text-on-surface flex items-center gap-2">
                            <Icon name={IconName.ClipboardCheck} className="w-5 h-5 text-primary" />
                            Practical Exam
                        </h4>
                        {practicalPublished && (
                            <span className="text-xs font-medium bg-success-bg text-success px-2 py-1 rounded-full">Published</span>
                        )}
                    </div>

                    {effectivePracticalLink && (
                        <>
                            <div className="flex items-center gap-3 mb-3">
                                <a
                                    href={effectivePracticalLink}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="flex items-center gap-3 p-3 flex-1 min-w-0 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors"
                                >
                                    <Icon name={IconName.ExternalLink} className="w-6 h-6 text-primary flex-shrink-0" />
                                    <div className="flex-1 min-w-0">
                                        <p className="font-medium text-on-surface">Open Assessment Link</p>
                                        <p className="text-xs text-muted">Click to open external form</p>
                                    </div>
                                </a>
                                {userRole === UserRole.Trainer && (
                                    practicalPublished ? (
                                        <Button onClick={() => handlePublishLink('practical', false)} variant="secondary" className="flex-shrink-0">
                                            Unpublish
                                        </Button>
                                    ) : (
                                        <Button onClick={() => handlePublishLink('practical', true)} className="flex-shrink-0">Publish</Button>
                                    )
                                )}
                            </div>
                            <AssessmentWordDownloadButton link={effectivePracticalLink} className="mb-3" />
                        </>
                    )}

                    {/* Learner file submission for Practical Exam */}
                    {userRole === UserRole.Learner && practicalPublished && (() => {
                        const practicalSubs = linkSubmissions.filter(s => s.assessment_type === 'practical');

                        return (
                            <div className="mt-3 space-y-3">
                                {/* Show all uploaded files */}
                                {practicalSubs.length > 0 && (
                                    <div className="space-y-2">
                                        <p className="text-sm font-medium text-on-surface-secondary">Uploaded Files ({practicalSubs.length})</p>
                                        {practicalSubs.map((sub) => (
                                            <div key={sub.id} className="bg-success-bg p-3 rounded-md border border-green-200 dark:border-green-800 flex justify-between items-center">
                                                <div className="min-w-0 flex-1">
                                                    <p className="font-medium text-success truncate">{sub.file_name}</p>
                                                    <p className="text-xs text-success">{new Date(sub.submitted_at).toLocaleString()}</p>
                                                </div>
                                                <div className="flex items-center gap-2 flex-shrink-0 ml-2">
                                                    <a href={sub.file_url} target="_blank" rel="noopener noreferrer" className="text-primary hover:text-primary text-sm font-medium">
                                                        View
                                                    </a>
                                                    <button onClick={() => handleDeleteSubmission(sub.id)} className="text-red-500 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300 text-sm font-medium">
                                                        Delete
                                                    </button>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}

                                <AssessmentUploadZone
                                    formats={uploadFormats}
                                    inputId="link-file-upload-practical"
                                    label={practicalSubs.length > 0 ? "Upload another file" : "Upload your completed assessment file"}
                                    multiple
                                    state={linkUploadState['practical']}
                                    onFiles={(files) => handleLinkFiles('practical', files)}
                                    onDismiss={() => dismissLinkUploadState('practical')}
                                />
                            </div>
                        );
                    })()}
                </div>
            );
            })()}

            {/* Dynamic Assessment Methods — ordered so Written Exam is always first */}
            {course.assessmentMethods && Object.entries(course.assessmentMethods)
            .sort(([a], [b]) => {
                const order = ['writtenAssessment', 'practicalExam', 'caseStudy', 'rolePlay', 'oralQuestioning', 'project', 'assignment'];
                return (order.indexOf(a) === -1 ? 99 : order.indexOf(a)) - (order.indexOf(b) === -1 ? 99 : order.indexOf(b));
            })
            .map(([methodKey, config]) => {
                const isPrivileged = userRole === UserRole.Trainer || userRole === UserRole.Admin || userRole === UserRole.Developer || userRole === UserRole.TrainingProvider;
                // Oral Questioning is graded online by the assessor (OralQuestioningClassPanel),
                // so trainers see it even when the course has no question paper link.
                const oralOnline = methodKey === 'oralQuestioning' && isPrivileged && !!courseRunId;
                if (!config.enabled || (!config.link && !oralOnline)) return null;
                if (hasLegacyAssessmentLink(methodKey)) return null;
                const label = ASSESSMENT_METHOD_LABELS[methodKey as AssessmentMethodKey] || methodKey;
                const isPublished = methodPublishState[methodKey] === true;

                // Learners can only see published methods
                if (userRole === UserRole.Learner && !isPublished) return null;

                return (
                    <div key={methodKey} className="mt-1 p-3 bg-gray-100/60 dark:bg-gray-800/60 rounded-lg">
                        <div className="flex items-center justify-between mb-2">
                            <h4 className="font-semibold text-on-surface flex items-center gap-2">
                                <Icon name={IconName.ClipboardCheck} className="w-5 h-5 text-primary" />
                                {label}
                            </h4>
                            {isPublished && (
                                <span className="text-xs font-medium bg-success-bg text-success px-2 py-1 rounded-full">Published</span>
                            )}
                        </div>

                        {config.link && (<>
                        <div className="flex items-center gap-3 mb-3">
                            <a
                                href={config.link}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="flex items-center gap-3 p-3 flex-1 min-w-0 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors"
                            >
                                <Icon name={IconName.ExternalLink} className="w-6 h-6 text-primary flex-shrink-0" />
                                <div className="flex-1 min-w-0">
                                    <p className="font-medium text-on-surface">Open Assessment Link</p>
                                    <p className="text-xs text-muted">Click to open external form</p>
                                </div>
                            </a>
                            {userRole === UserRole.Trainer && (
                                isPublished ? (
                                    <Button onClick={() => handlePublishLink(methodKey as any, false)} variant="secondary" className="flex-shrink-0">
                                        Unpublish
                                    </Button>
                                ) : (
                                    <Button onClick={() => handlePublishLink(methodKey as any, true)} className="flex-shrink-0">Publish</Button>
                                )
                            )}
                        </div>
                        <AssessmentWordDownloadButton link={config.link} className="mb-3" />
                        </>)}
                        {oralOnline && <OralQuestioningClassPanel courseRunId={courseRunId!} />}

                        {/* Learner file submission */}
                        {userRole === UserRole.Learner && isPublished && (() => {
                            const methodSubs = linkSubmissions.filter(s => s.assessment_type === methodKey);
                            return (
                                <div className="mt-3 space-y-3">
                                    {methodSubs.length > 0 && (
                                        <div className="space-y-2">
                                            <p className="text-sm font-medium text-on-surface-secondary">Uploaded Files ({methodSubs.length})</p>
                                            {methodSubs.map((sub) => (
                                                <div key={sub.id} className="bg-success-bg p-3 rounded-md border border-green-200 dark:border-green-800 flex justify-between items-center">
                                                    <div className="min-w-0 flex-1">
                                                        <p className="font-medium text-success truncate">{sub.file_name}</p>
                                                        <p className="text-xs text-success">{new Date(sub.submitted_at).toLocaleString()}</p>
                                                    </div>
                                                    <div className="flex items-center gap-2 flex-shrink-0 ml-2">
                                                        <a href={sub.file_url} target="_blank" rel="noopener noreferrer" className="text-primary hover:text-primary text-sm font-medium">
                                                            View
                                                        </a>
                                                        <button onClick={() => handleDeleteSubmission(sub.id)} className="text-red-500 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300 text-sm font-medium">
                                                            Delete
                                                        </button>
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                    <AssessmentUploadZone
                                        formats={uploadFormats}
                                        inputId={`link-file-upload-${methodKey}`}
                                        label={methodSubs.length > 0 ? "Upload another file" : "Upload your completed assessment file"}
                                        multiple
                                        state={linkUploadState[methodKey]}
                                        onFiles={(files) => handleLinkFiles(methodKey, files)}
                                        onDismiss={() => dismissLinkUploadState(methodKey)}
                                    />
                                </div>
                            );
                        })()}
                    </div>
                );
            })}
        </ContentSection>
    );
};

// --- Announcements Section Component ---
// Turns http(s) URLs in a post's message into clickable links, so a trainer can
// share a list of references in one post. Text stays plain (no HTML injection).
const URL_IN_TEXT_RE = /(https?:\/\/[^\s<>"')\]]+)/g;
const linkifyText = (text: string): React.ReactNode[] =>
    text.split(URL_IN_TEXT_RE).map((part, i) =>
        i % 2 === 1 ? (
            <a key={i} href={part} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline break-all">{part}</a>
        ) : (
            <React.Fragment key={i}>{part}</React.Fragment>
        )
    );

type Announcement = {
    id: string;
    courseRunId: string;
    title: string | null;
    message: string | null;
    linkUrl: string | null;
    fileName: string | null;
    fileUrl: string | null;
    postedBy: string;
    createdAt: string;
};

const ANNOUNCEMENT_MAX_FILE_BYTES = 50 * 1024 * 1024; // matches create-announcement's formidable limit

const formatPostedAt = (iso: string) =>
    new Date(iso).toLocaleString(undefined, {
        weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit',
    });

const AnnouncementsSection: React.FC<{ userRole: UserRole, courseRunId: string, currentUser: any }> = ({ userRole, courseRunId, currentUser }) => {
    const [announcements, setAnnouncements] = React.useState<Announcement[]>([]);
    const [loading, setLoading] = React.useState(true);
    const [submitting, setSubmitting] = React.useState(false);
    const [message, setMessage] = React.useState('');
    const [pendingFile, setPendingFile] = React.useState<File | null>(null);
    const [isDragging, setIsDragging] = React.useState(false);
    // Chronological (oldest first) by default so the class reads Day 1 → Day N.
    const [newestFirst, setNewestFirst] = React.useState(false);
    const fileInputRef = React.useRef<HTMLInputElement>(null);

    const fetchAnnouncements = React.useCallback(async () => {
        if (!courseRunId) return;
        setLoading(true);
        try {
            const res = await fetch(`/api/course/announcements?courseRunId=${courseRunId}`);
            const data = await res.json();
            if (data.success) {
                setAnnouncements(data.announcements);
            }
        } catch (err) {
            console.error(err);
        } finally {
            setLoading(false);
        }
    }, [courseRunId]);

    React.useEffect(() => {
        fetchAnnouncements();
    }, [fetchAnnouncements]);

    const pickFile = (file: File | null | undefined) => {
        if (!file) return;
        if (file.size > ANNOUNCEMENT_MAX_FILE_BYTES) {
            alert('That file is larger than 50 MB. Please upload a smaller file, or paste a link to it in the message.');
            return;
        }
        setPendingFile(file);
    };

    const clearFile = () => {
        setPendingFile(null);
        if (fileInputRef.current) fileInputRef.current.value = '';
    };

    const resetComposer = () => {
        setMessage('');
        clearFile();
    };

    const handleSubmit = async () => {
        const trimmedMessage = message.trim();

        if (!trimmedMessage && !pendingFile) {
            alert('Type a message or attach a document before posting.');
            return;
        }

        setSubmitting(true);
        try {
            const formData = new FormData();
            formData.append('courseRunId', courseRunId);
            formData.append('postedBy', currentUser?.name || currentUser?.email || 'Trainer');
            if (trimmedMessage) formData.append('message', trimmedMessage);
            if (pendingFile) formData.append('file', pendingFile);

            const res = await fetch('/api/trainer/create-announcement', {
                method: 'POST',
                body: formData,
            });
            const data = await res.json();
            if (!res.ok || !data.success) {
                throw new Error(data.error || 'Failed to post announcement');
            }
            resetComposer();
            fetchAnnouncements();
        } catch (err: any) {
            console.error(err);
            alert(err?.message || 'Failed to post announcement');
        } finally {
            setSubmitting(false);
        }
    };

    const handleDelete = async (id: string) => {
        if (!confirm('Delete this post?')) return;
        try {
            const res = await fetch(`/api/course/announcements?id=${id}`, { method: 'DELETE' });
            if (res.ok) {
                setAnnouncements(prev => prev.filter(a => a.id !== id));
            } else {
                alert('Failed to delete post');
            }
        } catch (err) {
            console.error(err);
        }
    };

    if (!courseRunId) return null;

    const isTrainerOrAdmin = userRole === UserRole.Trainer || userRole === UserRole.Admin || userRole === UserRole.Developer || userRole === UserRole.TrainingProvider;
    const sorted = [...announcements].sort((a, b) => {
        const diff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
        return newestFirst ? -diff : diff;
    });
    const inputClass = 'w-full px-3 py-2 text-sm bg-surface border border-strong rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500';

    return (
        <ContentSection title={!loading && announcements.length > 0 ? `Announcements (${announcements.length})` : 'Announcements'} collapsible defaultOpen={false}>
            <div className="space-y-4">
                {isTrainerOrAdmin && (
                    <div
                        className={`p-4 rounded-lg border-2 border-dashed space-y-3 transition-colors ${isDragging ? 'border-blue-500 bg-info-bg' : 'border-default bg-surface-elevated'}`}
                        onDragOver={e => { e.preventDefault(); setIsDragging(true); }}
                        onDragLeave={() => setIsDragging(false)}
                        onDrop={e => { e.preventDefault(); setIsDragging(false); pickFile(e.dataTransfer.files?.[0]); }}
                    >
                        <p className="text-sm font-medium text-on-surface-secondary">
                            Post to this class — every learner sees it on their LMS class page.
                        </p>
                        <textarea
                            value={message}
                            onChange={e => setMessage(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); handleSubmit(); } }}
                            placeholder="Type an announcement, instructions or a list of references…"
                            rows={3}
                            className={inputClass}
                        />
                        <input
                            type="file"
                            ref={fileInputRef}
                            onChange={e => pickFile(e.target.files?.[0])}
                            style={{ display: 'none' }}
                        />
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                                <button
                                    type="button"
                                    onClick={() => fileInputRef.current?.click()}
                                    className="flex items-center gap-2 px-3 py-2 text-sm bg-surface border border-strong rounded-md hover:bg-surface-hover text-on-surface-secondary flex-shrink-0"
                                >
                                    <Icon name={IconName.Upload} className="w-4 h-4" />
                                    {pendingFile ? 'Change document' : 'Attach document'}
                                </button>
                                {pendingFile ? (
                                    <span className="flex items-center gap-1 text-sm text-on-surface-secondary min-w-0">
                                        <Icon name={IconName.FileText} className="w-4 h-4 flex-shrink-0" />
                                        <span className="truncate" title={pendingFile.name}>{pendingFile.name}</span>
                                        <button type="button" onClick={clearFile} className="p-1 text-danger hover:bg-red-50 dark:hover:bg-red-900/30 rounded" aria-label="Remove document">
                                            <Icon name={IconName.X} className="w-4 h-4" />
                                        </button>
                                    </span>
                                ) : (
                                    <span className="hidden sm:inline text-xs text-muted">or drag a file here (max 50 MB) — saved to this class's cloud folder</span>
                                )}
                            </div>
                            <button
                                type="button"
                                onClick={handleSubmit}
                                disabled={submitting}
                                className={`flex items-center gap-2 px-5 py-2 text-sm font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 ${submitting ? 'opacity-50 cursor-not-allowed' : ''}`}
                            >
                                {submitting ? <Icon name={IconName.Spinner} className="w-4 h-4 animate-spin" /> : <Icon name={IconName.Send} className="w-4 h-4" />}
                                {submitting ? 'Posting…' : 'Post'}
                            </button>
                        </div>
                    </div>
                )}

                {loading ? (
                    <div className="flex justify-center p-8">
                        <Icon name={IconName.Spinner} className="w-8 h-8 text-blue-500 animate-spin" />
                    </div>
                ) : announcements.length === 0 ? (
                    <div className="text-center p-6 text-muted">
                        <Icon name={IconName.Bell} className="w-10 h-10 text-muted mx-auto mb-2" />
                        <p className="font-medium text-on-surface-secondary">No posts yet</p>
                        {isTrainerOrAdmin && <p className="text-sm mt-1">Use the box above to share a message, web link or document with the class.</p>}
                    </div>
                ) : (
                    <>
                        <div className="flex items-center justify-between">
                            <p className="text-sm font-semibold text-on-surface-secondary">
                                {announcements.length} {announcements.length === 1 ? 'post' : 'posts'}
                            </p>
                            <button
                                type="button"
                                onClick={() => setNewestFirst(v => !v)}
                                className="text-xs font-medium text-primary hover:underline"
                            >
                                {newestFirst ? 'Newest first — show oldest first' : 'Oldest first — show newest first'}
                            </button>
                        </div>
                        <ul className="space-y-3">
                            {sorted.map(a => (
                                <li key={a.id} className="p-4 bg-surface border border-default rounded-lg">
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="min-w-0 flex-1">
                                            <p className="text-xs font-medium text-muted">
                                                {formatPostedAt(a.createdAt)} · {a.postedBy}
                                            </p>
                                            {a.title && (
                                                <p className="mt-1 font-semibold text-on-surface">{a.title}</p>
                                            )}
                                        </div>
                                        {isTrainerOrAdmin && (
                                            <button
                                                onClick={() => handleDelete(a.id)}
                                                className="p-2 text-danger hover:bg-red-50 dark:hover:bg-red-900/30 rounded-md transition-colors flex-shrink-0"
                                                title="Delete"
                                            >
                                                <Icon name={IconName.Delete} className="w-5 h-5" />
                                            </button>
                                        )}
                                    </div>
                                    {a.message && (
                                        <p className="mt-2 text-sm text-on-surface whitespace-pre-wrap break-words">{linkifyText(a.message)}</p>
                                    )}
                                    {(a.linkUrl || a.fileUrl) && (
                                        <div className="mt-3 flex flex-wrap gap-2">
                                            {a.linkUrl && (
                                                <a
                                                    href={a.linkUrl}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="inline-flex items-center gap-2 max-w-full px-3 py-1.5 text-sm text-blue-600 bg-info-bg rounded-md hover:underline"
                                                >
                                                    <Icon name={IconName.Link} className="w-4 h-4 flex-shrink-0" />
                                                    <span className="truncate">{a.linkUrl}</span>
                                                </a>
                                            )}
                                            {a.fileUrl && (
                                                <a
                                                    href={a.fileUrl}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    download={a.fileName || undefined}
                                                    className="inline-flex items-center gap-2 max-w-full px-3 py-1.5 text-sm text-blue-600 bg-info-bg rounded-md hover:underline"
                                                >
                                                    <Icon name={IconName.Download} className="w-4 h-4 flex-shrink-0" />
                                                    <span className="truncate">{a.fileName || 'Attachment'}</span>
                                                </a>
                                            )}
                                        </div>
                                    )}
                                </li>
                            ))}
                        </ul>
                    </>
                )}
            </div>
        </ContentSection>
    );
};

// --- Course Sessions Section Component (Admin / Developer only) ---
const DAY_SESSION_COUNT = 11;
const EVENING_SESSION_COUNT = 3;
const MODE_OPTIONS = [
    { value: '1', label: '1 - Classroom Facilitated Training' },
    { value: '2', label: '2 - Asynchronous E-learning' },
    { value: '4', label: '4 - On the Job Training' },
    { value: '8', label: '8 - Assessment' },
    { value: '9', label: '9 - Synchronous E-learning' },
    { value: '10', label: '10 - Work-based/Workplace Learning' },
];

const CourseSessionsSection: React.FC<{ courseCode: string }> = ({ courseCode }) => {
    const [timing, setTiming] = React.useState<Record<string, string> | null>(null);
    const [draft, setDraft] = React.useState<Record<string, string>>({});
    const [loading, setLoading] = React.useState(false);
    const [editing, setEditing] = React.useState(false);
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    const [saveSuccess, setSaveSuccess] = React.useState(false);

    React.useEffect(() => {
        if (!courseCode) return;
        setLoading(true);
        setError(null);
        fetch(`/api/admin/course-session-timing?courseCode=${encodeURIComponent(courseCode)}`)
            .then(res => res.json())
            .then(json => { setTiming(json?.data ?? null); })
            .catch(() => setError('Failed to load session timing'))
            .finally(() => setLoading(false));
    }, [courseCode]);

    const startEdit = () => {
        setDraft(timing ? { ...timing } : {});
        setEditing(true);
        setSaveSuccess(false);
    };

    const cancelEdit = () => { setEditing(false); setDraft({}); };

    const setField = (key: string, value: string) => {
        setDraft(prev => ({ ...prev, [key]: value }));
    };

    const handleSave = async () => {
        setSaving(true);
        setError(null);
        try {
            const res = await fetch('/api/admin/course-session-timing', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ courseCode, ...draft }),
            });
            const json = await res.json();
            if (!res.ok || !json.success) throw new Error(json.error || `HTTP ${res.status}`);
            setTiming(json.data ?? draft);
            setEditing(false);
            setDraft({});
            setSaveSuccess(true);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Save failed');
        } finally {
            setSaving(false);
        }
    };

    const buildRows = (t: Record<string, string>) => {
        const rows: { key: string; label: string; startKey: string; endKey: string; modeKey: string }[] = [];
        for (let i = 1; i <= DAY_SESSION_COUNT; i++) {
            rows.push({
                key: `day-${i}`, label: `Session ${i}`,
                startKey: `session_${i}_start_time`,
                endKey: `session_${i}_end_time`,
                modeKey: `session_${i}_mode_of_training`,
            });
        }
        for (let i = 1; i <= EVENING_SESSION_COUNT; i++) {
            rows.push({
                key: `eve-${i}`, label: `Session ${i} Evening`,
                startKey: `session_${i}_evening_start_time`,
                endKey: `session_${i}_evening_end_time`,
                modeKey: `session_${i}_evening_mode_of_training`,
            });
        }
        return rows;
    };

    const inputCls = 'w-full px-2 py-1 text-sm rounded border border-strong bg-surface text-on-surface focus:outline-none focus:ring-1 focus:ring-blue-500 font-mono';

    const source = editing ? draft : (timing ?? {});
    const rows = buildRows(source);
    const hasAnyData = rows.some(r => source[r.startKey] || source[r.endKey] || source[r.modeKey]);

    return (
        <ContentSection title="Course Sessions">
            {loading && (
                <div className="flex items-center gap-2 text-sm text-muted">
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-500" />
                    Loading session timing…
                </div>
            )}
            {error && <p className="text-sm text-red-500 dark:text-red-400">{error}</p>}
            {saveSuccess && !editing && (
                <p className="text-sm text-success mb-2">Saved successfully.</p>
            )}
            {!loading && !timing && !editing && (
                <p className="text-sm text-muted mb-3">No session timing configured for this course.</p>
            )}

            {!loading && (
                <>
                    {(hasAnyData || editing) && (
                        <div className="overflow-x-auto rounded-lg border border-default mb-4">
                            <table className="w-full text-sm border-collapse">
                                <thead className="bg-surface-elevated">
                                    <tr>
                                        {['Session', 'Start Time', 'End Time', 'Mode of Training'].map(h => (
                                            <th key={h} className="px-4 py-3 text-left text-xs font-semibold text-on-surface-secondary uppercase tracking-wider border-b border-default">
                                                {h}
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-default bg-surface">
                                    {rows.map(row => (
                                        <tr key={row.key} className="hover:bg-surface-hover transition-colors">
                                            <td className="px-4 py-2 text-on-surface-secondary font-medium whitespace-nowrap">{row.label}</td>
                                            {editing ? (
                                                <>
                                                    <td className="px-4 py-1.5">
                                                        <input type="time" value={draft[row.startKey] ?? ''} onChange={e => setField(row.startKey, e.target.value)} className={inputCls} />
                                                    </td>
                                                    <td className="px-4 py-1.5">
                                                        <input type="time" value={draft[row.endKey] ?? ''} onChange={e => setField(row.endKey, e.target.value)} className={inputCls} />
                                                    </td>
                                                    <td className="px-4 py-1.5">
                                                        {(() => {
                                                            const stored = draft[row.modeKey] ?? '';
                                                            const knownValues = MODE_OPTIONS.map(o => o.value);
                                                            return (
                                                                <select value={stored} onChange={e => setField(row.modeKey, e.target.value)} className={inputCls}>
                                                                    <option value="">— Select —</option>
                                                                    {stored && !knownValues.includes(stored) && (
                                                                        <option value={stored}>{stored}</option>
                                                                    )}
                                                                    {MODE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                                                                </select>
                                                            );
                                                        })()}
                                                    </td>
                                                </>
                                            ) : (
                                                <>
                                                    <td className="px-4 py-2 text-on-surface font-mono">{source[row.startKey] || '—'}</td>
                                                    <td className="px-4 py-2 text-on-surface font-mono">{source[row.endKey] || '—'}</td>
                                                    <td className="px-4 py-2 text-on-surface-secondary">
                                                        {source[row.modeKey]
                                                            ? (MODE_OPTIONS.find(o => o.value === String(source[row.modeKey]).trim())?.label ?? source[row.modeKey])
                                                            : '—'}
                                                    </td>
                                                </>
                                            )}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}

                    <div className="flex gap-2">
                        {editing ? (
                            <>
                                <button onClick={handleSave} disabled={saving} className="px-4 py-2 text-sm font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 transition-colors">
                                    {saving ? 'Saving…' : 'Save'}
                                </button>
                                <button onClick={cancelEdit} disabled={saving} className="px-4 py-2 text-sm font-medium rounded-md border border-strong text-on-surface-secondary hover:bg-surface-hover transition-colors">
                                    Cancel
                                </button>
                            </>
                        ) : (
                            <button onClick={startEdit} className="px-4 py-2 text-sm font-medium rounded-md border border-strong text-on-surface-secondary hover:bg-surface-hover transition-colors">
                                {timing ? 'Edit' : 'Add Session Timing'}
                            </button>
                        )}
                    </div>
                </>
            )}
        </ContentSection>
    );
};

// --- Certificate Section Component ---
const CertificateSection: React.FC<{ userRole: UserRole }> = ({ userRole }) => {
    const { certificate, selectedCourse } = useLms();
    const [localCertUrl, setLocalCertUrl] = React.useState<string | null>(null);
    const [verification, setVerification] = React.useState<{ checking: boolean, exists?: boolean }>({ checking: false });

    React.useEffect(() => {
        if (certificate?.certificate_url) {
            setLocalCertUrl(certificate.certificate_url);
        }
    }, [certificate?.certificate_url]);

    React.useEffect(() => {
        if (localCertUrl) {
            setVerification({ checking: true });
            fetch(`/api/certificates/verify-drive?url=${encodeURIComponent(localCertUrl)}`)
                .then(res => res.json())
                .then(data => {
                    setVerification({ checking: false, exists: data.exists === true });
                })
                .catch(() => {
                    setVerification({ checking: false, exists: false });
                });
        }
    }, [localCertUrl]);

    // Only show certificate section for learners
    if (userRole !== UserRole.Learner) {
        return null;
    }

    const isCompetent = selectedCourse?.assessmentStatus === 'Competent' || selectedCourse?.assessmentStatus === 'Passed';

    return (
        <ContentSection title="Certificate of Achievement">
            {isCompetent ? (
                <>
                    {localCertUrl ? (
                        verification.checking ? (
                            <div className="text-center p-8 bg-info-bg rounded-xl border border-blue-200 dark:border-blue-800">
                                <Icon name={IconName.Spinner} className="w-16 h-16 text-blue-500 mx-auto mb-4 animate-spin" />
                                <h4 className="text-xl font-bold text-on-surface">Verifying Certificate...</h4>
                                <p className="text-primary mt-1 mb-4">Please wait while we locate your secure certificate record.</p>
                            </div>
                        ) : verification.exists ? (
                            <div className="text-center p-8 bg-success-bg rounded-xl border border-green-200 dark:border-green-800">
                                <Icon name={IconName.CheckCircle} className="w-16 h-16 text-green-500 mx-auto mb-4" />
                                <h4 className="text-xl font-bold text-on-surface">Certificate Ready</h4>
                                <p className="text-success mt-1 mb-6">Your certificate has been formally issued and verified in the secure folder.</p>
                                <a href={localCertUrl} target="_blank" rel="noopener noreferrer" className="inline-block bg-primary text-white font-semibold py-2 px-6 rounded-lg hover:bg-secondary transition-colors shadow-md hover:shadow-lg">
                                    Download Certificate
                                </a>
                            </div>
                        ) : (
                            <div className="text-center p-8 bg-danger-bg rounded-xl border border-red-200 dark:border-red-800">
                                <Icon name={IconName.Close} className="w-16 h-16 text-danger mx-auto mb-4" />
                                <h4 className="text-xl font-bold text-on-surface">Certificate Missing</h4>
                                <p className="text-danger mt-1 mb-4">You have achieved competency, but your certificate file could not be found in the secure folder.</p>
                                <p className="text-sm font-semibold text-muted">Please contact your training provider for assistance.</p>
                            </div>
                        )
                    ) : (
                        <div className="text-center p-8 bg-warning-bg rounded-xl border border-amber-200 dark:border-amber-800">
                            <Icon name={IconName.Clock} className="w-16 h-16 text-warning mx-auto mb-4 animate-pulse" />
                            <h4 className="text-xl font-bold text-on-surface">Certificate Generating</h4>
                            <p className="text-warning mt-1 mb-4">You have achieved competency! Your certificate is currently being securely generated.</p>
                            <p className="text-sm font-semibold text-muted line-clamp-2">Please refresh the page in a few moments.</p>
                        </div>
                    )}
                </>
            ) : (
                <div className="bg-surface-elevated p-4 rounded-md border border-default text-center">
                    <Icon name={IconName.FileText} className="w-12 h-12 text-muted mx-auto mb-3" />
                    <p className="text-on-surface-secondary font-medium">Minimum Attendance Not Fulfilled</p>
                    <p className="text-sm text-muted mt-1">
                        When you have fulfilled the minimum attendance requirement, your certificate will be available here.
                    </p>
                </div>
            )}
        </ContentSection>
    );
};

//---- Course Info Panel ---
// Two cards: "Course Details" holds the course-level facts (title, codes, TSC,
// funding, duration); "Class Details" holds the facts of this one class run
// (trainer, dates, Course Run ID, Digital Attendance ID, class type, venue for a
// Physical class, and status).
const CourseInfoPanel: React.FC<{ course: Course; userRole: UserRole }> = ({ course, userRole }) => {
    const totalDuration = Number(course.trainingHours) + Number(course.assessmentHours);
    // Admin / TP / Developer view the course, not a class run, so run-level fields are hidden.
    const showRunFields = userRole !== UserRole.Developer && userRole !== UserRole.TrainingProvider && userRole !== UserRole.Admin;
    const fmtDate = (v?: string | null) => {
        const d = v ? new Date(v) : null;
        return d && !isNaN(d.getTime()) ? d.toLocaleDateString('en-SG', { year: 'numeric', month: 'short', day: 'numeric' }) : 'N/A';
    };

    const DetailRow = ({ label, value }: { label: string, value: React.ReactNode }) => (
        <div className="flex justify-between items-start gap-4">
            <p className="text-muted flex-shrink-0">{label}</p>
            <div className="font-semibold text-on-surface text-right">{value}</div>
        </div>
    );

    const expiry = course.fundingValidity ? new Date(course.fundingValidity) : null;
    const isExpired = expiry && !isNaN(expiry.getTime()) ? expiry < new Date() : false;
    const trainers = (course.trainerNames || '').split(',').map(t => t.trim()).filter(Boolean);
    const classStatus = (course.classStatus || '').toLowerCase();
    const classStatusStyle: Record<string, string> = {
        cancelled: 'bg-danger-bg text-danger',
        pending:   'bg-warning-bg text-warning',
        confirmed: 'bg-success-bg text-success',
    };

    return (
        <>
            <div className="p-6 border-b dark:border-gray-700">
                <h3 className="font-bold text-lg text-on-surface mb-6">Course Details</h3>
                <div className="space-y-4 text-sm">
                    <DetailRow label="Course Title" value={course.title} />
                    <DetailRow label="Course Ref Code" value={displayCourseCodes(course)} />
                    <DetailRow label="TSC Title" value={course.courseType === 'CASL' ? 'NA' : (course.tscTitle || 'N/A')} />
                    <DetailRow label="TSC Code" value={course.courseType === 'CASL' ? 'NA' : (course.tscCode || 'N/A')} />
                    {course.courseType === 'CASL' && (
                        <DetailRow label="CASL Skills" value={course.caslSkills || 'N/A'} />
                    )}
                    <DetailRow label="Funding Validity Start Date" value={fmtDate(course.fundingValidityStart)} />
                    <DetailRow label="Funding Validity End Date" value={
                        <span className={expiry && isExpired ? 'text-danger' : expiry ? 'text-success' : ''}>
                            {fmtDate(course.fundingValidity)}{expiry && !isNaN(expiry.getTime()) ? (isExpired ? ' (Expired)' : ' (Valid)') : ''}
                        </span>
                    } />
                    <div className="pt-4">
                        <p className="font-semibold text-muted mb-3">Course Duration</p>
                        <div className="space-y-3">
                            <div className="flex justify-between items-baseline">
                                <p className="text-muted">Training Hours:</p>
                                <p className="font-semibold text-on-surface">{course.trainingHours} hrs</p>
                            </div>
                            <div className="flex justify-between items-baseline">
                                <p className="text-muted">Assessment Hours:</p>
                                <p className="font-semibold text-on-surface">{course.assessmentHours} hrs</p>
                            </div>
                            <div className="flex justify-between items-baseline font-bold">
                                <p className="text-on-surface">Total Duration:</p>
                                <p className="text-on-surface">{totalDuration} hrs</p>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            {showRunFields && (
                <div className="p-6 border-b dark:border-gray-700">
                    <h3 className="font-bold text-lg text-on-surface mb-6">Class Details</h3>
                    <div className="space-y-4 text-sm">
                        <DetailRow label={trainers.length > 1 ? 'Trainers' : 'Trainer'} value={
                            trainers.length === 0 ? 'N/A' : trainers.map(t => <div key={t}>{t}</div>)
                        } />
                        <DetailRow label="Class Start Date" value={fmtDate(course.startDate)} />
                        <DetailRow label="Class End Date" value={fmtDate(course.endDate)} />
                        <DetailRow label="Course Run ID" value={course.courseRunId || 'N/A'} />
                        <DetailRow label="Digital Attendance ID" value={course.daId || 'N/A'} />
                        <DetailRow label="Class Type" value={
                            <span className={`px-2 py-0.5 rounded text-xs font-semibold ${
                                course.classType === 'Virtual' ? 'bg-info-bg text-info'
                                : course.classType === 'Hybrid' ? 'bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300'
                                : 'bg-surface-elevated text-on-surface-secondary'
                            }`}>
                                {course.classType || 'Physical'}
                            </span>
                        } />
                        {(course.classType || 'Physical') === 'Physical' && (
                            <DetailRow label="Class Venue" value={course.venue || 'N/A'} />
                        )}
                        <DetailRow label="Class Status" value={
                            <span className={`px-2 py-0.5 rounded text-xs font-semibold ${classStatusStyle[classStatus] || 'bg-surface-elevated text-on-surface-secondary'}`}>
                                {course.classStatus || 'N/A'}
                            </span>
                        } />
                    </div>
                </div>
            )}
        </>
    );
};

// --- Course Sidebar ---
interface CourseSidebarProps {
    userRole: UserRole;
    onSetGradingView: (isGrading: boolean) => void;
    selectedCourse: Course;
    onMobileItemClick?: () => void;
}

type NavItem = { type: 'link'; label: string; icon: IconName } | { type: 'separator' };

const CourseSidebar: React.FC<CourseSidebarProps> = ({ userRole, onSetGradingView, selectedCourse, onMobileItemClick }) => {
    const { setTrainerPage, setSelectedCourse, trainingProviderProfile } = useLms();
    const defaultActive = 'Lesson';
    const [activeItem, setActiveItem] = useState(defaultActive);
    const showLessonPlanForLearner = !!trainingProviderProfile?.showLessonPlanLearnerView;

    const handleItemClick = (label: string) => {
        onSetGradingView(false);
        setActiveItem(label);

        let targetId = toId(label);
        if (label === 'Lesson' || label === 'Lessons') targetId = 'lessons';
        else if (label === 'Lesson Plan' || label === 'Learner Guide' || label === 'Learner Slides') targetId = toId('Courseware Link');
        else if (label === 'Assessment' || label === 'Assessments') targetId = 'assessments';
        else if (label === 'Certificate') targetId = 'certificate';
        else if (label === 'Announcements') targetId = 'announcements';
        else if (label === 'Assessment Summary Record') targetId = toId(label);
        else if (label === 'Course Feedback') targetId = toId('TRAQOM Survey'); // shared "Course Feedback & TRAQOM Survey" card

            const element = document.getElementById(targetId);
            if (element) {
                const yOffset = -90;
                const y = element.getBoundingClientRect().top + window.pageYOffset + yOffset;
                window.scrollTo({ top: y, behavior: 'smooth' });
            }
        if (onMobileItemClick) {
            onMobileItemClick();
        }
    };

    const learnerNavItems: NavItem[] = [
        { type: 'link', label: "E-Attendance", icon: IconName.ClipboardCheck },
        { type: 'link', label: "Announcements", icon: IconName.Bell },
        { type: 'link', label: "Software Download", icon: IconName.Download },
        ...(showLessonPlanForLearner ? [{ type: 'link', label: "Lesson Plan", icon: IconName.BookOpen } as NavItem] : []),
        { type: 'link', label: "Learner Guide", icon: IconName.FileText },
        { type: 'link', label: "Learner Slides", icon: IconName.FileText },
        { type: 'link', label: "Lesson", icon: IconName.BookOpen },
        { type: 'link', label: "TRAQOM Survey", icon: IconName.Edit },
        { type: 'link', label: "Briefing on Assessment", icon: IconName.ClipboardCheck },
        { type: 'link', label: "Assessment", icon: IconName.ClipboardCheck },
        { type: 'link', label: "Certificate", icon: IconName.FileText },
    ];

    // Trainer/staff menu: one entry per section, in the same order the sections appear in the
    // main column. The individual courseware documents all live under "Courseware Link".
    const isTrainerView = userRole === UserRole.Trainer;
    const isCourseSessionsRole = userRole === UserRole.Developer || userRole === UserRole.Admin;
    const trainerNavItems: NavItem[] = [
        // E-Attendance, Course Feedback and Briefing on Assessment sections render for trainers only.
        ...(isTrainerView ? [{ type: 'link', label: "E-Attendance", icon: IconName.ClipboardCheck } as NavItem] : []),
        { type: 'link', label: "SWDA Enrolment", icon: IconName.ClipboardCheck },
        { type: 'link', label: "Announcements", icon: IconName.Bell },
        { type: 'link', label: "Software Download", icon: IconName.Download },
        { type: 'link', label: "Courseware Link", icon: IconName.Link },
        { type: 'link', label: "Lesson", icon: IconName.BookOpen },
        ...(isTrainerView && trainingProviderProfile?.showCertificateDelivery
            ? [{ type: 'link', label: "Course Feedback", icon: IconName.Edit } as NavItem] : []),
        ...(isTrainerView ? [{ type: 'link', label: "Briefing on Assessment", icon: IconName.ClipboardCheck } as NavItem] : []),
        { type: 'link', label: "Assessment", icon: IconName.ClipboardCheck },
        { type: 'link', label: "Assessment Grading", icon: IconName.Edit },
        { type: 'link', label: "Assessment Summary Record", icon: IconName.ClipboardCheck },
        { type: 'link', label: "Post Course Feedback Summary", icon: IconName.Edit },
        { type: 'link', label: "Quiz Results", icon: IconName.ClipboardCheck },
        ...(isCourseSessionsRole ? [{ type: 'link', label: "Course Sessions", icon: IconName.ClipboardCheck } as NavItem] : []),
    ];

    const navItems = userRole === UserRole.Trainer || userRole === UserRole.Developer || userRole === UserRole.TrainingProvider || userRole === UserRole.Admin ? trainerNavItems : learnerNavItems;

    // Role-specific "Critical Reminders" card rendered under the nav. Trainers (and Developers
    // previewing the trainer view) see grading duties; learners see the TRAQOM + assessment
    // submission steps. Each item can deep-link to a section via `target`.
    type CriticalReminder = { text: React.ReactNode; target: string | null };
    const trainerReminders: CriticalReminder[] = [
        {
            text: <><span className="font-bold">TRAQOM is mandatory.</span> If a learner misses the TRAQOM survey, the trainer payout will be delayed.</>,
            target: null,
        },
        {
            text: <>Go to the <span className="font-bold">Assessment Grading</span> section to mark each learner <span className="font-bold">Competent</span> after they submit all the assessments.</>,
            target: 'Assessment Grading',
        },
        {
            text: <><span className="font-bold">Digitally sign</span> the assessment for each learner in the <span className="font-bold">Assessment Grading</span> section.</>,
            target: 'Assessment Grading',
        },
        {
            text: <><span className="font-bold">Trainer payment will not be made</span> for learners who provide an overall course review rating of <span className="font-bold">2 out of 5 or below</span>.</>,
            target: null,
        },
    ];
    const learnerReminders: CriticalReminder[] = [
        {
            text: <><span className="font-bold">TRAQOM is mandatory.</span> Learners must fill up the TRAQOM to be <span className="font-bold">COMPETENT</span>.</>,
            target: 'TRAQOM Survey',
        },
        {
            text: <><span className="font-bold">Download</span> the assessment question as a <span className="font-bold">Word Document</span>.</>,
            target: 'Assessment',
        },
        {
            text: <><span className="font-bold">All questions must be answered.</span> Once completed, <span className="font-bold">submit the assessment online</span>. You must see the <span className="font-bold text-success">green notification</span> that the assessment is submitted successfully.</>,
            target: 'Assessment',
        },
    ];
    const criticalReminders: CriticalReminder[] =
        userRole === UserRole.Trainer || userRole === UserRole.Developer ? trainerReminders
        : userRole === UserRole.Learner ? learnerReminders
        : [];

    return (
        <>
            {(userRole === UserRole.Learner || userRole === UserRole.Trainer || userRole === UserRole.Developer || userRole === UserRole.TrainingProvider || userRole === UserRole.Admin) && <CourseInfoPanel course={selectedCourse} userRole={userRole} />}
            <ul className="space-y-1 p-2">
                {navItems.map((item, index) => {
                    if (item.type === 'separator') {
                        return <li key={`sep-${index}`}><div className="border-t my-2 mx-4" /></li>;
                    }

                    return (
                        <li key={item.label}>
                            <a
                                href={`#${toId(item.label)}`}
                                onClick={(e) => { e.preventDefault(); handleItemClick(item.label); }}
                                className={`flex items-center space-x-3 px-4 py-3 rounded-md font-semibold transition-colors ${activeItem === item.label ? 'bg-primary/10 text-primary' : 'text-on-surface-secondary hover:bg-surface-hover'}`}
                            >
                                <Icon name={item.icon} className="w-5 h-5" />
                                <span>{item.label}</span>
                            </a>
                        </li>
                    );
                })}
            </ul>
            {criticalReminders.length > 0 && (
                <div
                    id="critical-reminders"
                    className="mx-2 mb-2 mt-1 rounded-xl border-2 border-red-400 bg-danger-bg dark:border-red-500/70 p-4"
                >
                    <div className="flex items-center gap-2 mb-3">
                        <Icon name={IconName.Warning} className="w-5 h-5 text-danger flex-shrink-0" />
                        <h4 className="text-sm font-extrabold uppercase tracking-wide text-danger">Critical Reminders</h4>
                    </div>
                    <ol className="space-y-2.5 text-[13px] leading-snug text-on-surface">
                        {criticalReminders.map((item, i) => (
                            <li key={i} className="flex gap-2.5">
                                <span className="flex-shrink-0 w-5 h-5 rounded-full bg-red-600 text-white text-[11px] font-bold flex items-center justify-center mt-px">{i + 1}</span>
                                {item.target ? (
                                    <button
                                        type="button"
                                        onClick={() => handleItemClick(item.target as string)}
                                        className="text-left hover:underline decoration-red-400 underline-offset-2"
                                    >
                                        {item.text}
                                    </button>
                                ) : (
                                    <span>{item.text}</span>
                                )}
                            </li>
                        ))}
                    </ol>
                </div>
            )}
        </>
    );
};

// --- Topic Accordion Component ---
const isUrl = (str: string) => /^https?:\/\//i.test(str) || /^www\./i.test(str);

interface QuizResourceQuestion {
    id: string;
    question: string;
    options: string[];
    // Learner responses carry no answer key; submit-quiz returns it after marking.
    correctIndex?: number;
}

interface TopicAccordionProps {
    topic: Topic;
    progress: number;
    bookmarkedSubtopics: Set<string>;
    onToggleBookmark: (e: React.MouseEvent, subtopicId: string) => void;
    userRole: UserRole;
    completedSubtopics: Set<string>;
    onToggleCompletion: (subtopicId: string) => void;
    completedTopics: Set<string>;
    onToggleTopicCompletion: (topicId: string) => void;
    resourceLinks?: { id: string; topicId: string; type: string; title: string; url: string; instructions?: string; questions?: QuizResourceQuestion[] }[];
    // Quiz-related props: when present, enable the learner-facing Take Quiz
    // flow inside this accordion's subtopic resource rows.
    userId?: string;
    courseId?: string;
    /** course_run.id of this class: quiz scores are recorded and shown per class. */
    courseRunId?: string;
    latestQuizScores?: Record<string, { score: number; total: number }>;
    onQuizSubmitted?: (quizId: string, result: { score: number; total: number }) => void;
    /** Initial open state (default true). Course view mode mounts topics collapsed. */
    defaultOpen?: boolean;
}

export const TopicAccordion: React.FC<TopicAccordionProps> = ({ topic, progress, bookmarkedSubtopics, onToggleBookmark, userRole, completedSubtopics, onToggleCompletion, completedTopics, onToggleTopicCompletion, resourceLinks = [], userId, courseId, courseRunId, latestQuizScores, onQuizSubmitted, defaultOpen }) => {
    const [openQuizId, setOpenQuizId] = React.useState<string | null>(null);
    // Quiz whose QR code is shown full screen (staff view).
    const [qrQuizId, setQrQuizId] = React.useState<string | null>(null);
    // Quiz whose personal QR code the learner is showing (scan with their own phone).
    const [myQrQuizId, setMyQrQuizId] = React.useState<string | null>(null);
    // Class page, trainer and staff: the class's scores on each quiz row.
    const [scoresQuizId, setScoresQuizId] = React.useState<string | null>(null);
    const classQuiz = useClassQuizResults(
        courseRunId,
        userRole === UserRole.Trainer || userRole === UserRole.Developer || userRole === UserRole.Admin || userRole === UserRole.TrainingProvider,
    );
    const [isOpen, setIsOpen] = React.useState(defaultOpen !== false);
    const displayTitle = topic.title.replace('Module', 'Learning Unit');

    const hasSubtopics = topic.subtopics.length > 0;
    // For topics WITH subtopics: all-complete when every subtopic is ticked
    const isAllCompleted = hasSubtopics
        ? topic.subtopics.every(st => completedSubtopics.has(st.id))
        : completedTopics.has(topic.id);

    const handleMarkTopicComplete = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (hasSubtopics) {
            if (isAllCompleted) {
                topic.subtopics.forEach(st => onToggleCompletion(st.id));
            } else {
                topic.subtopics.filter(st => !completedSubtopics.has(st.id)).forEach(st => onToggleCompletion(st.id));
            }
        } else {
            // No subtopics — use topic-level toggle
            onToggleTopicCompletion(topic.id);
        }
    };

    return (
        <Card>
            <button
                className="w-full text-left p-4 flex justify-between items-center"
                onClick={() => setIsOpen(!isOpen)}
            >
                <div className="flex-grow mr-4">
                    <h4 className="font-bold text-lg text-on-surface">{displayTitle}</h4>
                    {userRole === UserRole.Learner && (
                        <div className="flex items-center mt-2 gap-2">
                            <p className="text-sm font-bold text-success w-12 flex-shrink-0">{progress.toFixed(0)}%</p>
                            <div className="flex-1 bg-gray-200 dark:bg-gray-600 rounded-full h-2">
                                <div className="bg-green-500 h-2 rounded-full transition-all duration-300" style={{ width: `${progress}%` }}></div>
                            </div>
                            <button
                                onClick={handleMarkTopicComplete}
                                className={`text-xs font-semibold px-3 py-1.5 rounded-lg border transition-colors flex-shrink-0 ${
                                    isAllCompleted
                                        ? 'bg-success-bg text-success border-green-300 hover:bg-green-200 dark:border-green-700'
                                        : 'bg-surface text-on-surface-secondary border-default hover:bg-surface-elevated hover:text-on-surface'
                                }`}
                            >
                                {isAllCompleted ? '✓ Completed' : 'Mark Complete'}
                            </button>
                        </div>
                    )}
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                    <Icon name={IconName.ChevronDown} className={`w-5 h-5 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                </div>
            </button>
            {isOpen && hasSubtopics && (
                <div className="px-4 pb-2">
                    <ul className="border-t border-default divide-y divide-default">
                            {topic.subtopics.map(subtopic => {
                                const isBookmarked = bookmarkedSubtopics.has(subtopic.id);
                                const isCompleted = completedSubtopics.has(subtopic.id);
                                const titleIsUrl = isUrl(subtopic.title);
                                const subtopicLinks = resourceLinks.filter(rl => rl.topicId === subtopic.id);
                                return (
                                    <li key={subtopic.id} className="py-3">
                                        <div className="flex items-center justify-between">
                                            <label htmlFor={`subtopic-complete-${subtopic.id}`} className="flex items-center flex-grow cursor-pointer group min-w-0">
                                                {userRole === UserRole.Learner && (
                                                    <input
                                                        id={`subtopic-complete-${subtopic.id}`}
                                                        type="checkbox"
                                                        checked={isCompleted}
                                                        onChange={(e) => {
                                                            e.stopPropagation();
                                                            onToggleCompletion(subtopic.id);
                                                        }}
                                                        className="h-5 w-5 rounded border-strong text-primary focus:ring-primary mr-3 flex-shrink-0"
                                                        aria-label={`Mark '${subtopic.title}' as complete`}
                                                    />
                                                )}
                                                <Icon name={IconName.FileText} className="w-5 h-5 text-green-500 mr-3 flex-shrink-0" />
                                                {titleIsUrl ? (
                                                    <a
                                                        href={subtopic.title}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        onClick={e => e.stopPropagation()}
                                                        className={`font-medium text-primary hover:underline truncate transition-colors ${isCompleted ? 'line-through opacity-50' : ''}`}
                                                    >
                                                        {subtopic.title}
                                                    </a>
                                                ) : (
                                                    <span className={`font-medium text-on-surface group-hover:text-primary transition-colors ${isCompleted ? 'line-through text-muted' : ''}`}>
                                                        {subtopic.title}
                                                    </span>
                                                )}
                                            </label>
                                            {(userRole === UserRole.Learner || userRole === UserRole.Trainer) && (
                                                <button
                                                    onClick={(e) => onToggleBookmark(e, subtopic.id)}
                                                    className={`p-2 rounded-full transition-colors flex-shrink-0 ${isBookmarked ? 'text-primary bg-primary/10' : 'text-muted hover:text-primary hover:bg-surface-hover'}`}
                                                    aria-label={isBookmarked ? 'Remove bookmark' : 'Add bookmark'}
                                                >
                                                    <Icon name={isBookmarked ? IconName.Bookmark : IconName.Bookmark} className="w-5 h-5" />
                                                </button>
                                            )}
                                        </div>
                                        {subtopicLinks.length > 0 && (
                                            <div className="ml-11 mt-2 space-y-1.5">
                                                {subtopicLinks.map(rl => {
                                                    // Activity resources can carry free-text instructions
                                                    // instead of a URL. If `instructions` is set and
                                                    // non-empty, render a non-clickable block with the
                                                    // title + text; otherwise fall through to the normal
                                                    // anchor-tag rendering.
                                                    // Quiz: learners get a Take Quiz button that opens
                                                    // the QuizTakerModal. Developers / admins / trainers
                                                    // just see a summary badge (no taker UI — they
                                                    // already author the quiz from CourseEditor).
                                                    const isQuiz = rl.type === 'quiz' && Array.isArray(rl.questions) && rl.questions.length > 0;
                                                    if (isQuiz) {
                                                        const questions = rl.questions as QuizResourceQuestion[];
                                                        const prev = latestQuizScores?.[rl.id] || null;
                                                        const canTake = userRole === UserRole.Learner && !!userId && !!courseId;
                                                        // Staff show the quiz QR code on the classroom screen;
                                                        // learners scan it and take the quiz on their phone.
                                                        const canShowQr = userRole !== UserRole.Learner && !!courseId;
                                                        return (
                                                            <div key={rl.id}>
                                                                <div className="p-2 rounded-md bg-success-bg border border-green-200 dark:border-green-800/50 flex items-center justify-between gap-2">
                                                                    <div className="flex items-center gap-2 min-w-0">
                                                                        <Icon
                                                                            name={IconName.FileText}
                                                                            className="w-3.5 h-3.5 flex-shrink-0 text-success"
                                                                        />
                                                                        <span className="text-sm font-semibold text-success truncate">
                                                                            {rl.title || 'Quiz'}
                                                                        </span>
                                                                        <span className="text-[11px] text-green-600/80 dark:text-green-400/80 flex-shrink-0">
                                                                            · {questions.length} question{questions.length === 1 ? '' : 's'}
                                                                        </span>
                                                                        {prev && (
                                                                            <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-green-200 dark:bg-green-800/60 text-success flex-shrink-0">
                                                                                Last: {prev.score}/{prev.total}
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                    <QuizScoresButton
                                                                        data={classQuiz.data}
                                                                        quizId={rl.id}
                                                                        open={scoresQuizId === rl.id}
                                                                        onToggle={() => {
                                                                            const next = scoresQuizId === rl.id ? null : rl.id;
                                                                            setScoresQuizId(next);
                                                                            if (next) classQuiz.refresh();
                                                                        }}
                                                                    />
                                                                    {canShowQr && (
                                                                        <button
                                                                            type="button"
                                                                            onClick={(e) => {
                                                                                e.stopPropagation();
                                                                                setQrQuizId(rl.id);
                                                                            }}
                                                                            className="btn btn-outline flex-shrink-0 !px-2.5 !py-1 !text-xs gap-1.5"
                                                                            title="Show the quiz QR code full screen"
                                                                        >
                                                                            <Icon name={IconName.QrCode} className="w-4 h-4" />
                                                                            Show QR
                                                                        </button>
                                                                    )}
                                                                    {canTake && (
                                                                        <button
                                                                            type="button"
                                                                            onClick={(e) => {
                                                                                e.stopPropagation();
                                                                                setMyQrQuizId(rl.id);
                                                                            }}
                                                                            className="btn btn-outline flex-shrink-0 !px-2.5 !py-1 !text-xs gap-1.5"
                                                                            title="Show your own QR code: scan it with your phone to take the quiz there"
                                                                        >
                                                                            <Icon name={IconName.QrCode} className="w-4 h-4" />
                                                                            My QR
                                                                        </button>
                                                                    )}
                                                                    {canTake && (
                                                                        <button
                                                                            onClick={(e) => {
                                                                                e.stopPropagation();
                                                                                setOpenQuizId(rl.id);
                                                                            }}
                                                                            className="flex-shrink-0 text-xs font-semibold px-2.5 py-1 rounded-md bg-green-700 text-white hover:bg-green-800 transition-colors"
                                                                        >
                                                                            {prev ? 'Retake Quiz' : 'Take Quiz'}
                                                                        </button>
                                                                    )}
                                                                </div>
                                                                {scoresQuizId === rl.id && classQuiz.data && (
                                                                    <QuizScoresPanel data={classQuiz.data} quizId={rl.id} onRefresh={() => classQuiz.refresh()} />
                                                                )}
                                                                {qrQuizId === rl.id && canShowQr && (
                                                                    <QuizQrOverlay
                                                                        courseId={courseId!}
                                                                        quizId={rl.id}
                                                                        courseRunId={courseRunId || undefined}
                                                                        title={rl.title || 'Quiz'}
                                                                        questionCount={questions.length}
                                                                        onClose={() => setQrQuizId(null)}
                                                                    />
                                                                )}
                                                                {myQrQuizId === rl.id && canTake && (
                                                                    <MyQuizQrOverlay
                                                                        courseId={courseId!}
                                                                        quizId={rl.id}
                                                                        courseRunId={courseRunId || undefined}
                                                                        title={rl.title || 'Quiz'}
                                                                        questionCount={questions.length}
                                                                        onClose={() => setMyQrQuizId(null)}
                                                                        onScore={(result) => onQuizSubmitted?.(rl.id, result)}
                                                                    />
                                                                )}
                                                                {openQuizId === rl.id && canTake && (
                                                                    <QuizTakerModal
                                                                        title={rl.title || 'Quiz'}
                                                                        questions={questions}
                                                                        userId={userId!}
                                                                        courseId={courseId!}
                                                                        quizId={rl.id}
                                                                        courseRunId={courseRunId || undefined}
                                                                        previousScore={prev}
                                                                        onClose={() => setOpenQuizId(null)}
                                                                        onSubmitted={(result) => {
                                                                            onQuizSubmitted?.(rl.id, result);
                                                                        }}
                                                                    />
                                                                )}
                                                            </div>
                                                        );
                                                    }
                                                    const hasInstructions =
                                                        rl.type === 'activity' &&
                                                        typeof rl.instructions === 'string' &&
                                                        rl.instructions.trim().length > 0;
                                                    if (hasInstructions) {
                                                        return (
                                                            <div
                                                                key={rl.id}
                                                                className="p-2 rounded-md bg-purple-50 dark:bg-purple-900/20 border border-purple-200 dark:border-purple-800/50"
                                                            >
                                                                <div className="flex items-center gap-2 mb-1">
                                                                    <Icon
                                                                        name={IconName.Award}
                                                                        className="w-3.5 h-3.5 flex-shrink-0 text-purple-600 dark:text-purple-400"
                                                                    />
                                                                    <span className="text-sm font-semibold text-purple-700 dark:text-purple-300">
                                                                        {rl.title || 'Activity'}
                                                                    </span>
                                                                </div>
                                                                <p className="text-xs text-on-surface-secondary whitespace-pre-wrap leading-relaxed">
                                                                    {rl.instructions}
                                                                </p>
                                                            </div>
                                                        );
                                                    }
                                                    // Embed Video: played inside the page, with a zoom
                                                    // button for the classroom screen.
                                                    if (rl.type === 'youtube' && rl.url) {
                                                        return <EmbeddedVideo key={rl.id} url={rl.url} title={rl.title} />;
                                                    }
                                                    return (
                                                        <a
                                                            key={rl.id}
                                                            href={rl.url}
                                                            target="_blank"
                                                            rel="noopener noreferrer"
                                                            className="flex items-center gap-2 text-sm text-blue-500 hover:text-blue-400 hover:underline"
                                                        >
                                                            <Icon
                                                                name={rl.type === 'youtube' ? IconName.Video : rl.type === 'quiz' ? IconName.FileText : rl.type === 'document' ? IconName.FileText : rl.type === 'activity' ? IconName.Award : IconName.ExternalLink}
                                                                className="w-3.5 h-3.5 flex-shrink-0"
                                                            />
                                                            <span className="truncate">{rl.title || rl.url}</span>
                                                        </a>
                                                    );
                                                })}
                                            </div>
                                        )}
                                    </li>
                                );
                            })}
                    </ul>
                </div>
            )}
        </Card>
    );
}

// --- Main Course Detail Component ---
export const CourseDetail: React.FC = () => {
    const {
        selectedCourse,
        setSelectedCourse,
        courseDetail,
        resourceLinks,
        learningUnits,
        courseAssessments,
        bookmarkedSubtopics,
        completedSubtopics,
        completedTopics,
        toggleBookmark,
        toggleCompletion,
        toggleTopicCompletion,
        setEditingCourse,
        setAdminPage,
        setTrainerPage,
        setPendingAttendanceCourseRunId,
        setPendingGradingCourseRunId,
        currentUser,
        role,
        trainingProviderProfile,
        userRoles,
        switchRole,
    } = useLms();
    const router = useRouter();

    const handleFileDownload = (filePath: string, e?: React.MouseEvent) => {
        if (e) {
            e.preventDefault();
        }

        if (!filePath) return;

        // Remove leading slash if present to normalize the path
        let cleanPath = filePath.startsWith('/') ? filePath.substring(1) : filePath;

        // Fix assessment file paths: if it starts with "assessments/", prepend "uploads/"
        if (cleanPath.startsWith('assessments/')) {
            cleanPath = `uploads/${cleanPath}`;
        }

        // Use the dynamic download API that can handle any file in public directory
        const downloadUrl = getApiUrl(`/api/download/${cleanPath}`);

        // Create a temporary link and trigger download
        const link = document.createElement('a');
        link.href = downloadUrl;
        link.download = extractFilenameFromPath(filePath); // Use original filename
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    };

    const [isGradingView, setIsGradingView] = useState(false);
    const [isLessonsOpen, setIsLessonsOpen] = useState(true);
    // Latest quiz score per quizId for this learner on this course, used
    // to show a "Last: 7/10" badge on the Quiz card without refetching.
    const [latestQuizScores, setLatestQuizScores] = useState<Record<string, { score: number; total: number }>>({});
    const [isAttendanceOpen, setIsAttendanceOpen] = useState(false);
    const [isTraqomOpen, setIsTraqomOpen] = useState(false);
    // Full-window view of the feedback + TRAQOM QR codes so a trainer can project them to the class.
    const [isQrZoomed, setIsQrZoomed] = useState(false);
    useEffect(() => {
        if (!isQrZoomed) return;
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setIsQrZoomed(false); };
        window.addEventListener('keydown', onKey);
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            window.removeEventListener('keydown', onKey);
            document.body.style.overflow = prevOverflow;
        };
    }, [isQrZoomed]);
    const [isCourseMenuOpen, setIsCourseMenuOpen] = useState(false);
    const [showDeleteConfirmation, setShowDeleteConfirmation] = useState(false);

    // Loading state
    const [isLoading, setIsLoading] = useState(true);

    // Developer-specific state
    const [developerCourseDetail, setDeveloperCourseDetail] = useState<any>(null);
    const [developerLearningUnits, setDeveloperLearningUnits] = useState<any[]>([]);
    const [developerAssessments, setDeveloperAssessments] = useState<any[]>([]);

    // Use actual user role from context
    const userRole = role || UserRole.Learner;

    // Load developer-specific data
    useEffect(() => {
        const loadDeveloperData = async () => {
            setIsLoading(true);
            if ((userRole === UserRole.Developer || userRole === UserRole.TrainingProvider || userRole === UserRole.Admin) && selectedCourse?.id) {
                try {
                    // Load developer course detail (use courseId instead of courseRunId)
                    const detailResponse = await fetch(`/api/courses/developer-course-detail?courseId=${selectedCourse.id}&_t=${Date.now()}`);
                    const detailResult = await detailResponse.json();

                    if (detailResult.success) {
                        setDeveloperCourseDetail(detailResult.data);
                    }

                    // Load developer learning units
                    const unitsResponse = await fetch(`/api/courses/developer-learning-units?courseId=${selectedCourse.id}`);
                    const unitsResult = await unitsResponse.json();

                    if (unitsResult.success) {
                        setDeveloperLearningUnits(unitsResult.data);
                    }

                    // Load developer assessments (use courseId instead of courseRunId)
                    const assessmentsResponse = await fetch(`/api/courses/developer-course-assessments?courseId=${selectedCourse.id}`);
                    const assessmentsResult = await assessmentsResponse.json();

                    if (assessmentsResult.success) {
                        setDeveloperAssessments(assessmentsResult.data);
                    }
                } catch (error) {
                    console.error('❌ CourseDetail: Failed to load developer data:', error);
                }
            }
            setIsLoading(false);
        };

        loadDeveloperData();
    }, [userRole, selectedCourse?.id]);

    // For non-developer roles, track when courseDetail from context is loaded
    useEffect(() => {
        if (userRole === UserRole.Learner || userRole === UserRole.Trainer) {
            if (courseDetail) {
                setIsLoading(false);
            } else {
                setIsLoading(true);
            }
        }
    }, [userRole, courseDetail]);

    // Fetch this learner's prior quiz attempts in this class so we can show
    // a "Last: 4/5" badge next to each Quiz resource. Only runs for learners.
    const quizRunId: string = (courseDetail as any)?.courseRunUuid || selectedCourse?.courseRunId || '';
    useEffect(() => {
        if (userRole !== UserRole.Learner) return;
        if (!currentUser?.id || !selectedCourse?.id) return;
        let cancelled = false;
        (async () => {
            try {
                const run = quizRunId ? `&courseRunId=${encodeURIComponent(quizRunId)}` : '';
                const res = await fetch(`/api/courses/quiz-attempts?userId=${currentUser.id}&courseId=${selectedCourse.id}${run}`);
                const data = await res.json();
                if (cancelled || !data?.success || !Array.isArray(data.data)) return;
                // Rows come back ordered by completed_at DESC, so the first
                // row we see per quiz_id is already the latest attempt.
                const latest: Record<string, { score: number; total: number }> = {};
                for (const row of data.data) {
                    if (!latest[row.quiz_id]) {
                        latest[row.quiz_id] = { score: row.score, total: row.total };
                    }
                }
                setLatestQuizScores(latest);
            } catch (err) {
                console.error('❌ CourseDetail: failed to load quiz attempts', err);
            }
        })();
        return () => { cancelled = true; };
    }, [userRole, currentUser?.id, selectedCourse?.id, quizRunId]);

    const handleQuizSubmitted = React.useCallback((quizId: string, result: { score: number; total: number }) => {
        setLatestQuizScores(prev => ({ ...prev, [quizId]: result }));
    }, []);

    if (!selectedCourse) {
        return null;
    }

    // Loading Skeleton Component
    const LoadingSkeleton = () => (
        <div className="animate-pulse space-y-6">
            {/* Back button skeleton */}
            <div className="flex justify-between items-center mb-6">
                <div className="h-10 w-40 bg-gray-200 dark:bg-gray-700 rounded-lg"></div>
                <div className="flex gap-3">
                    <div className="h-10 w-32 bg-gray-200 dark:bg-gray-700 rounded-lg"></div>
                </div>
            </div>

            {/* Content sections skeleton */}
            {[1, 2, 3, 4].map((i) => (
                <Card key={i} className="p-6">
                    <div className="h-6 w-48 bg-gray-200 dark:bg-gray-700 rounded mb-4"></div>
                    <div className="space-y-3">
                        <div className="h-16 bg-surface-elevated rounded-md"></div>
                    </div>
                </Card>
            ))}

            {/* Lessons skeleton */}
            <Card className="p-6">
                <div className="h-6 w-24 bg-gray-200 dark:bg-gray-700 rounded mb-4"></div>
                <div className="space-y-4">
                    {[1, 2, 3].map((i) => (
                        <div key={i} className="p-4 bg-surface-elevated rounded-lg">
                            <div className="h-5 w-64 bg-gray-200 dark:bg-gray-700 rounded mb-2"></div>
                            <div className="h-2 w-full bg-gray-200 dark:bg-gray-700 rounded"></div>
                        </div>
                    ))}
                </div>
            </Card>
        </div>
    );

    // Convert your existing data structure to match the old component's expectations
    // Use developer data if available, otherwise fall back to context data
    const contextDetail = courseDetail;
    const contextUnits = learningUnits;

    const effectiveDetail = (userRole === UserRole.Developer || userRole === UserRole.TrainingProvider || userRole === UserRole.Admin) && developerCourseDetail ? developerCourseDetail : contextDetail;

    // A manually entered meeting link is saved straight to the DB; hold it here
    // so the panel reflects it without waiting for the course detail to refetch.
    const [manualMeetingLink, setManualMeetingLink] = useState<string | null | undefined>(undefined);
    const meetingLinkRunKey = effectiveDetail?.courseRunUuid || selectedCourse?.courseRunId || '';
    useEffect(() => { setManualMeetingLink(undefined); }, [meetingLinkRunKey]);

    const effectiveUnits = (userRole === UserRole.Developer || userRole === UserRole.TrainingProvider || userRole === UserRole.Admin) && developerLearningUnits.length > 0 ? developerLearningUnits : contextUnits;

    const convertedCourse: Course & {
        facilitatorGuideUrl?: string;
        trainerSlidesUrl?: string;
        activitiesUrl?: string;
        labSimulatorUrl?: string;
        practiceExamUrl?: string;
        assessmentPlanUrl?: string;
    } = {
        id: selectedCourse.id || '1',
        title: effectiveDetail?.title || selectedCourse.title,
        courseCode: effectiveDetail?.tgsRef || selectedCourse.courseCode, // Use tgsRef from courseDetail as courseCode
        courseRunId: effectiveDetail?.courseRunId || selectedCourse.courseRunId || selectedCourse.courseCode,
        tscTitle: effectiveDetail?.tscTitle,
        tscCode: effectiveDetail?.tscCode,
        caslSkills: effectiveDetail?.caslSkills,
        trainingHours: effectiveDetail?.trainingHours || selectedCourse.trainingHours,
        assessmentHours: effectiveDetail?.assessmentHours || selectedCourse.assessmentHours,
        startDate: effectiveDetail?.startDate || selectedCourse.startDate,
        endDate: effectiveDetail?.endDate || selectedCourse.endDate,
        courseType: selectedCourse.courseType,
        modeOfLearning: selectedCourse.modeOfLearning,
        classStatus: selectedCourse.classStatus,
        totalAssessments: selectedCourse.totalAssessments,
        daId: effectiveDetail?.digitalAttendanceId,
        trainerNames: effectiveDetail?.trainerNames,
        lessonPlanUrl: effectiveDetail?.lessonPlanUrl,
        learnerGuideUrl: effectiveDetail?.learnerGuideUrl,
        slidesUrl: effectiveDetail?.slidesUrl,
        // Add trainer-specific URLs
        facilitatorGuideUrl: effectiveDetail?.facilitatorGuideUrl,
        trainerSlidesUrl: effectiveDetail?.trainerSlidesUrl,
        activitiesUrl: effectiveDetail?.activitiesUrl,
        labSimulatorUrl: effectiveDetail?.labSimulatorUrl,
        practiceExamUrl: effectiveDetail?.practiceExamUrl,
        assessmentPlanUrl: effectiveDetail?.assessmentPlanUrl,
        courseLink: effectiveDetail?.courseLink,
        skillsfutureLink: effectiveDetail?.skillsfutureLink,
        assessmentRecordLink: effectiveDetail?.assessmentRecordLink,
        assessmentSummaryRecordUrl: effectiveDetail?.assessmentSummaryRecordUrl,
        writtenAssessmentLink: effectiveDetail?.writtenAssessmentLink,
        practicalPerformanceAssessmentLink: effectiveDetail?.practicalPerformanceAssessmentLink,
        classType: (effectiveDetail as any)?.classType || selectedCourse.classType || 'Physical',
        // The course-level detail (staff roles) has no run, so fall back to the run detail's venue.
        venue: (effectiveDetail as any)?.venue || (contextDetail as any)?.venue || null,
        virtualMeetingLink: manualMeetingLink !== undefined
            ? manualMeetingLink
            : ((effectiveDetail as any)?.virtualMeetingLink || selectedCourse.virtualMeetingLink || null),
        virtualMeetingHostLink: (effectiveDetail as any)?.virtualMeetingHostLink || selectedCourse.virtualMeetingHostLink || null,
        virtualMeetingJoinLink: (effectiveDetail as any)?.virtualMeetingJoinLink || selectedCourse.virtualMeetingJoinLink || null,
        virtualMeetingProvider: (effectiveDetail as any)?.virtualMeetingProvider || selectedCourse.virtualMeetingProvider || null,
        fundingValidity: (effectiveDetail as any)?.fundingValidity || selectedCourse.fundingValidity || undefined,
        fundingValidityStart: (effectiveDetail as any)?.fundingValidityStart || (selectedCourse as any).fundingValidityStart || null,
        assessmentMethods: effectiveDetail?.assessmentMethods || undefined,
        publishedAssessmentMethods: effectiveDetail?.publishedAssessmentMethods || {},
        writtenAssessmentPublished: userRole === UserRole.Admin || userRole === UserRole.Developer || userRole === UserRole.TrainingProvider
            ? true
            : effectiveDetail?.writtenAssessmentPublished ?? false,
        practicalAssessmentPublished: userRole === UserRole.Admin || userRole === UserRole.Developer || userRole === UserRole.TrainingProvider
            ? true
            : effectiveDetail?.practicalAssessmentPublished ?? false,
        topics: effectiveUnits?.filter(unit => !isLabsUnit(unit.title)).map((unit, index) => ({
            id: unit.id || `topic-${index}`,
            title: unit.title,
            subtopics: unit.subtopics?.map((subtopic: any) => ({
                id: subtopic.id, // Use real subtopic ID from database
                title: subtopic.title
            })) || []
        })) || selectedCourse.topics || [], // Fallback to selectedCourse topics if no effectiveUnits
        assessments: courseAssessments?.map(assessment => ({
            id: assessment.id,
            title: assessment.title,
            category: assessment.category,
            status: assessment.status,
            file_url: assessment.file_url
        })) || selectedCourse.assessments || [], // Fallback to selectedCourse assessments
        learners: [{
            email: currentUser?.email || "",
            name: currentUser?.fullName || "",
            progressPercent: selectedCourse.progressPercent || 0,
            completedSubtopics: [],
            submissions: []
        }],
        bookmarkedSubtopics: []
    };

    const handleBackToDashboard = () => {
        setSelectedCourse(null);
    };

    const handleEditCourse = async () => {
        if (!selectedCourse?.id) return;

        try {
            const response = await fetch(`/api/courses/edit-data?courseId=${selectedCourse.id}&_t=${Date.now()}`);
            const result = await response.json();

            if (result.success && result.data) {
                setEditingCourse(result.data);
            } else {
                console.error('❌ Failed to load course edit data:', result.message);
                alert('Failed to load course data for editing. Please try again.');
            }
        } catch (error) {
            console.error('❌ Error loading course edit data:', error);
            alert('Failed to load course data for editing. Please try again.');
        }
    };

    const handleDeleteCourse = async () => {
        if (!selectedCourse?.id) return;

        // Show custom confirmation dialog
        setShowDeleteConfirmation(true);
    };

    const confirmDeleteCourse = async () => {
        if (!selectedCourse?.id) return;

        setShowDeleteConfirmation(false);

        try {
            console.log('🗑️ Deleting course:', selectedCourse.id);
            const result = await courseService.deleteCourse(selectedCourse.id.toString());

            if (result.success) {
                console.log('✅ Course deleted successfully');
                alert('Course deleted successfully');
                // Navigate back to course list
                setSelectedCourse(null);
            } else {
                console.error('❌ Failed to delete course:', result.message);
                alert(`Failed to delete course: ${result.message}`);
            }
        } catch (error) {
            console.error('❌ Error deleting course:', error);
            alert('Failed to delete course. Please try again.');
        }
    };

    const handleToggleBookmark = (e: React.MouseEvent, subtopicId: string) => {
        e.preventDefault();
        e.stopPropagation();
        toggleBookmark(subtopicId);
    };

    const handleToggleCompletion = (subtopicId: string) => {
        toggleCompletion(subtopicId);
    };

    const bookmarkedSubtopicsSet = new Set(bookmarkedSubtopics);
    const completedSubtopicsSet = new Set(completedSubtopics);
    const completedTopicsSet = new Set(completedTopics);

    // Certificate Delivery card now points to the customizable feedback form.
    // Admin can override the URL via training_provider.feedback_form_external_link.
    // The QR must point at the SAME class whose title/code/dates are shown on this page.
    // Those come from effectiveDetail (the loaded course detail), so prefer its run UUID.
    // selectedCourse can lag behind it (e.g. "Back to Class" from Attendance/Grading restores
    // a stashed course object without reloading the detail), which previously sent learners
    // to another class's feedback form. Fall back to the selected run, then the course code.
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const feedbackRouteId = effectiveDetail?.courseRunUuid
        || selectedCourse?.courseRunId
        || convertedCourse?.courseCode
        || '';
    const builtInFeedbackUrl = feedbackRouteId ? `${origin}/feedback/${encodeURIComponent(feedbackRouteId)}` : '';
    const certDeliveryLink = trainingProviderProfile?.feedbackFormExternalLink
        || builtInFeedbackUrl
        || trainingProviderProfile?.certificateDeliveryLink
        || 'https://goo.gl/R2eumq';
    const certDeliveryQrCodeUrl = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(certDeliveryLink)}`;
    // TRAQOM: the QR and Open Link go through /traqom/<class UUID>, which ticks TQ on the
    // trainer's grading roster for the learner who scanned it and then redirects to SWDA's
    // official survey link (lib/traqom/scan.ts). Without the class UUID, link straight to it.
    const traqomRunUuid = effectiveDetail?.courseRunUuid
        || (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(selectedCourse?.courseRunId || '') ? selectedCourse!.courseRunId : '');
    const traqomSurveyLink = traqomRunUuid ? `${origin}${traqomScanPath(traqomRunUuid)}` : TRAQOM_SURVEY_URL;
    const traqomQr = (size: number) => (traqomRunUuid ? traqomQrCodeUrl(traqomSurveyLink, size) : TRAQOM_QR_IMAGE);

    const attendanceLink = convertedCourse.daId ? `https://www.myskillsfuture.gov.sg/api/take-attendance/${convertedCourse.daId}` : null;
    // const attendanceQrCodeUrl = attendanceLink ? `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(attendanceLink)}` : null;

    // Helper to check if URL is external (Google Drive, etc.)
    const isExternalUrl = (url?: string) => url?.startsWith('http');

    const isLessonPlanExternal = isExternalUrl(convertedCourse.lessonPlanUrl);
    const isLearnerGuideExternal = isExternalUrl(convertedCourse.learnerGuideUrl);
    const isLearnerSlidesExternal = isExternalUrl(convertedCourse.slidesUrl);

    // Gate materials for Learners: accessible only on/after startDate at 08:30 SGT
    const materialsUnlockTime = (() => {
        const raw = convertedCourse.startDate;
        if (!raw) return null;
        // Convert to SGT date string (handles both DATE strings and TIMESTAMP objects)
        // en-CA locale reliably returns YYYY-MM-DD format
        const sgtDateStr = new Date(raw).toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' });
        // 08:30 SGT = 00:30 UTC
        return new Date(`${sgtDateStr}T00:30:00.000Z`);
    })();
    const isMaterialsUnlocked = userRole !== UserRole.Learner || !materialsUnlockTime || new Date() >= materialsUnlockTime;
    const isTrainerSlidesExternal = isExternalUrl(convertedCourse.trainerSlidesUrl);
    const isActivitiesExternal = isExternalUrl(convertedCourse.activitiesUrl);
    const isFacilitatorGuideExternal = isExternalUrl(convertedCourse.facilitatorGuideUrl);
    const isAssessmentPlanExternal = isExternalUrl(convertedCourse.assessmentPlanUrl);

    return (
        <div className="relative">
            {/* Delete Confirmation Dialog */}
            {showDeleteConfirmation && (
                <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
                    <div className="bg-surface rounded-lg shadow-xl max-w-md w-full mx-auto">
                        <div className="p-6">
                            <div className="flex items-center gap-4 mb-4">
                                <div className="w-12 h-12 bg-danger-bg rounded-full flex items-center justify-center flex-shrink-0">
                                    <Icon name={IconName.Delete} className="w-6 h-6 text-danger" />
                                </div>
                                <div>
                                    <h3 className="text-lg font-semibold text-on-surface mb-1">Delete Course</h3>
                                    <p className="text-sm text-muted">This action cannot be undone</p>
                                </div>
                            </div>

                            <div className="mb-6">
                                <p className="text-on-surface-secondary mb-4">
                                    Are you sure you want to delete the course <strong>"{selectedCourse?.title}"</strong>?
                                </p>
                            </div>

                            <div className="flex gap-3 justify-end">
                                <Button
                                    variant="primary"
                                    onClick={() => setShowDeleteConfirmation(false)}
                                >
                                    Cancel
                                </Button>
                                <Button
                                    onClick={confirmDeleteCourse}
                                    className="bg-red-600 hover:bg-red-700 text-white"
                                >
                                    Delete Course
                                </Button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Show Grading View for Trainers */}
            {userRole === UserRole.Trainer && isGradingView ? (
                <GradingView onBack={() => setIsGradingView(false)} />
            ) : (
                <>
                    {/* Mobile Menu Toggle Button */}
                    <div className="xl:hidden mb-4">
                        <Button onClick={() => setIsCourseMenuOpen(true)} className="w-full justify-center">
                            <Icon name={IconName.Menu} className="w-5 h-5 mr-2" />
                            Course Menu
                        </Button>
                    </div>

                    {/* Mobile Sidebar (Overlay) */}
                    {isCourseMenuOpen && (
                        <div
                            className="fixed inset-0 bg-black/50 z-40 xl:hidden"
                            onClick={() => setIsCourseMenuOpen(false)}
                        >
                            <div
                                className="absolute left-0 top-0 h-full w-72 max-w-[calc(100%-3rem)] bg-surface shadow-xl flex flex-col"
                                onClick={(e) => e.stopPropagation()}
                            >
                                <div className="p-4 flex justify-between items-center border-b dark:border-gray-700 flex-shrink-0">
                                    <h3 className="font-bold dark:text-white">Course Menu</h3>
                                    <button onClick={() => setIsCourseMenuOpen(false)} className="p-2 -mr-2 text-on-surface-secondary hover:text-on-surface">
                                        <Icon name={IconName.X} className="w-6 h-6" />
                                    </button>
                                </div>
                                <div className="overflow-y-auto">
                                    <CourseSidebar
                                        userRole={userRole}
                                        onSetGradingView={setIsGradingView}
                                        selectedCourse={convertedCourse}
                                        onMobileItemClick={() => setIsCourseMenuOpen(false)}
                                    />
                                </div>
                            </div>
                        </div>
                    )}

                    <div className={`xl:grid ${userRole === UserRole.Trainer ? 'xl:grid-cols-[minmax(320px,1fr)_minmax(0,2fr)] xl:gap-6' : 'xl:grid-cols-[320px_minmax(0,1fr)] xl:gap-8'}`}>
                        {/* Desktop Sidebar */}
                        <aside className="hidden xl:block">
                            <Card className="">
                                <CourseSidebar userRole={userRole} onSetGradingView={setIsGradingView} selectedCourse={convertedCourse} />
                            </Card>
                        </aside>

                        {/* Main Content */}
                        <main className="space-y-6">
                            {/* Back Button + Action Buttons */}
                            {(userRole === UserRole.Developer || userRole === UserRole.Admin) && (
                            <div className="mb-6 flex justify-between items-center">
                                {userRole === UserRole.Developer ? (
                                <button
                                    onClick={handleBackToDashboard}
                                    className="px-4 py-2 bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 dark:text-white rounded-lg flex items-center gap-2"
                                >
                                    Back to All Courses
                                </button>
                                ) : <div />}
                                {!isLoading && (
                                <div className="ml-auto flex gap-3">
                                    {userRole === UserRole.Admin && (
                                        <Button onClick={() => setAdminPage(AdminPage.AddCourseRun)} leftIcon={<Icon name={IconName.Add} className="w-4 h-4" />}>
                                            Add Course Run
                                        </Button>
                                    )}
                                    {(userRole === UserRole.Developer || userRole === UserRole.Admin) && (
                                        <Button onClick={handleEditCourse} leftIcon={<Icon name={IconName.Edit} className="w-4 h-4" />}>
                                            Edit Course
                                        </Button>
                                    )}
                                    {(userRole === UserRole.Developer || userRole === UserRole.Admin) && (
                                        <Button onClick={handleDeleteCourse} leftIcon={<Icon name={IconName.Delete} className="w-4 h-4" />}>
                                            Delete Course
                                        </Button>
                                    )}
                                </div>
                                )}
                            </div>
                            )}

                            {/* Show loading skeleton while data is being fetched */}
                            {isLoading ? (
                                <LoadingSkeleton />
                            ) : (
                            <>
                            {/* E-Attendance */}
                            {userRole === UserRole.Trainer && (
                                <div id={toId("E-Attendance")}>
                                    <ContentSection title="E-Attendance">
                                        <button
                                            onClick={() => {
                                                // Pass the UUID for matching in E-Attendance dashboard
                                                // effectiveDetail.courseRunUuid is the UUID, selectedCourse.courseRunId is also UUID from trainer-search
                                                const runUuid = effectiveDetail?.courseRunUuid || selectedCourse?.courseRunId || '';
                                                setPendingAttendanceCourseRunId(String(runUuid));
                                                if (typeof window !== 'undefined' && selectedCourse) {
                                                    try { sessionStorage.setItem('attendanceSourceCourse', JSON.stringify(selectedCourse)); } catch {}
                                                }
                                                setSelectedCourse(null);
                                                setTrainerPage(TrainerPage.EAttendance);
                                            }}
                                            className="flex items-center gap-3 p-3 w-full text-left bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors"
                                        >
                                            <Icon name={IconName.ClipboardCheck} className="w-6 h-6 text-primary flex-shrink-0" />
                                            <div className="flex-1 min-w-0">
                                                <p className="font-semibold text-on-surface">E-Attendance</p>
                                                <p className="text-xs text-muted">
                                                    Open E-Attendance for Course Run {selectedCourse?.courseRunCode || selectedCourse?.courseRunId || convertedCourse.courseRunId || ''}
                                                </p>
                                            </div>
                                            <Icon name={IconName.ExternalLink} className="w-4 h-4 text-muted flex-shrink-0" />
                                        </button>
                                    </ContentSection>
                                </div>
                            )}

                            {/* SWDA Enrolment — QR of the class's enrolment form, for learners not yet enrolled */}
                            {(userRole === UserRole.Trainer || userRole === UserRole.Admin || userRole === UserRole.TrainingProvider || userRole === UserRole.Developer) && (effectiveDetail?.courseRunUuid || selectedCourse?.courseRunId) && (
                                <div id={toId("SWDA Enrolment")}>
                                    <SwdaEnrolmentSection
                                        courseRunUuid={String(effectiveDetail?.courseRunUuid || selectedCourse?.courseRunId || '')}
                                        courseRunId={String(selectedCourse?.courseRunCode || convertedCourse.courseRunId || '')}
                                        courseCode={String(effectiveDetail?.tgsRef || selectedCourse?.courseCode || convertedCourse.courseCode || '')}
                                        isStaff={userRole !== UserRole.Trainer}
                                        onViewEnrolments={userRole === UserRole.Trainer ? () => {
                                            // Same hand-off as the E-Attendance card, then scroll to SWDA Enrolment
                                            const runUuid = effectiveDetail?.courseRunUuid || selectedCourse?.courseRunId || '';
                                            setPendingAttendanceCourseRunId(String(runUuid));
                                            if (typeof window !== 'undefined') {
                                                try {
                                                    if (selectedCourse) sessionStorage.setItem('attendanceSourceCourse', JSON.stringify(selectedCourse));
                                                    sessionStorage.setItem('attendanceScrollTo', 'swda-enrolment');
                                                } catch {}
                                            }
                                            setSelectedCourse(null);
                                            setTrainerPage(TrainerPage.EAttendance);
                                        } : undefined}
                                        onViewEnrolmentsAsAdmin={userRole !== UserRole.Trainer && userRoles.includes(UserRole.Admin) && (selectedCourse?.courseRunCode || convertedCourse.courseRunId) ? async () => {
                                            // Staff (any view, if they hold Admin): Admin → Check Attendance for this run,
                                            // scrolled to SWDA Enrolment. The query is set first so the page reads it on mount.
                                            const code = String(selectedCourse?.courseRunCode || convertedCourse.courseRunId);
                                            await router.replace(`/?adminPage=checkAttendance&courseRunId=${encodeURIComponent(code)}&section=swda-enrolment`, undefined, { shallow: true });
                                            if (role !== UserRole.Admin) await switchRole(UserRole.Admin);
                                            setSelectedCourse(null);
                                            setAdminPage(AdminPage.CheckAttendance);
                                        } : undefined}
                                    />
                                </div>
                            )}

                            {userRole === UserRole.Learner && (
                                <div id={toId("E-Attendance")}>
                                    <ContentSection title="E-Attendance">
                                        {attendanceLink ? (
                                            <a
                                                href={attendanceLink}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="flex items-center gap-3 p-3 w-full text-left bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors"
                                            >
                                                <Icon name={IconName.ClipboardCheck} className="w-6 h-6 text-primary flex-shrink-0" />
                                                <div className="flex-1 min-w-0">
                                                    <p className="font-semibold text-on-surface">E-Attendance</p>
                                                    <p className="text-xs text-muted">
                                                        Open E-Attendance for Course Run {selectedCourse?.courseRunCode || selectedCourse?.courseRunId || convertedCourse.courseRunId || ''}
                                                    </p>
                                                </div>
                                                <Icon name={IconName.ExternalLink} className="w-4 h-4 text-muted flex-shrink-0" />
                                            </a>
                                        ) : (
                                            <p className="text-sm text-muted italic">
                                                E-Attendance link not yet available for this course run.
                                            </p>
                                        )}
                                    </ContentSection>
                                </div>
                            )}

                            {/* Announcements */}
                            <div id={toId("Announcements")}>
                                <AnnouncementsSection
                                    userRole={userRole}
                                    courseRunId={convertedCourse.courseRunId || selectedCourse?.courseRunId || ''}
                                    currentUser={currentUser}
                                />
                            </div>

                            {/* Virtual Meeting */}
                            {(() => {
                                const vmp = (
                                    (convertedCourse as any)?.virtualMeetingProvider ||
                                    inferVirtualMeetingProvider(convertedCourse.virtualMeetingLink) ||
                                    ((trainingProviderProfile as any)?.integrations?.virtualMeetingProvider as 'google_meet' | 'zoom' | 'teams' | undefined) ||
                                    'google_meet'
                                );
                                const providerLabel = vmp === 'zoom' ? 'Zoom' : vmp === 'teams' ? 'Microsoft Teams' : 'Google Meet';
                                const isZoom = vmp === 'zoom';
                                const zoomStartUrl = (convertedCourse as any)?.virtualMeetingHostLink || convertedCourse.virtualMeetingLink || '';
                                const zoomJoinUrl = (convertedCourse as any)?.virtualMeetingJoinLink || '';
                                const isTrainerView = userRole === UserRole.Trainer || userRole === UserRole.Admin || userRole === UserRole.TrainingProvider || userRole === UserRole.Developer;
                                const hasVirtualMeetingLink = isZoom && isTrainerView
                                    ? !!(zoomStartUrl || zoomJoinUrl)
                                    : !!convertedCourse.virtualMeetingLink;
                                return (
                            <div id={toId("Virtual Class Link")}>
                                <ContentSection title="Virtual Class Link" collapsible defaultOpen={false}>
                                    {/* User rule, 2026-12-17: every class has one virtual link, whatever its mode (one class, one Meet, 2026-12-02). */}
                                    <p className="mb-3 text-sm text-on-surface-secondary">
                                        A virtual link is provided for every class, Virtual, Physical and Hybrid, so that the trainer can facilitate the class online.
                                    </p>
                                    {/* A link that was entered manually shows even on a Physical class —
                                        the trainer set it deliberately, so surface it either way. */}
                                    {hasVirtualMeetingLink ? (
                                        isZoom && isTrainerView ? (
                                            <div className="space-y-3">
                                                {zoomStartUrl && (
                                                    <a
                                                        href={zoomStartUrl}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        className="flex items-center gap-3 p-3 w-full bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors"
                                                    >
                                                        <Icon name={IconName.Video} className="w-6 h-6 text-success flex-shrink-0" />
                                                        <div className="flex-1 min-w-0">
                                                            <p className="font-semibold text-on-surface">Start Zoom Meeting</p>
                                                            <p className="text-xs text-warning truncate">
                                                                Trainer-only host URL. Do not share with learners.
                                                            </p>
                                                        </div>
                                                        <Icon name={IconName.ExternalLink} className="w-4 h-4 text-muted flex-shrink-0" />
                                                    </a>
                                                )}
                                                {zoomJoinUrl && (
                                                    <a
                                                        href={zoomJoinUrl}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        className="flex items-center gap-3 p-3 w-full bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors"
                                                    >
                                                        <Icon name={IconName.Video} className="w-6 h-6 text-primary flex-shrink-0" />
                                                        <div className="flex-1 min-w-0">
                                                            <p className="font-semibold text-on-surface">Join as Participant</p>
                                                            <p className="text-xs text-muted truncate">
                                                                {zoomJoinUrl}
                                                            </p>
                                                        </div>
                                                        <Icon name={IconName.ExternalLink} className="w-4 h-4 text-muted flex-shrink-0" />
                                                    </a>
                                                )}
                                            </div>
                                        ) : (
                                            <a
                                                href={convertedCourse.virtualMeetingLink || undefined}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="flex items-center gap-3 p-3 w-full bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors"
                                            >
                                                <Icon name={IconName.Video} className="w-6 h-6 text-success flex-shrink-0" />
                                                <div className="flex-1 min-w-0">
                                                    <p className="font-semibold text-on-surface">{`Join ${providerLabel}`}</p>
                                                    <p className="text-xs text-muted truncate">
                                                        {convertedCourse.virtualMeetingLink}
                                                    </p>
                                                </div>
                                                <Icon name={IconName.ExternalLink} className="w-4 h-4 text-muted flex-shrink-0" />
                                            </a>
                                        )
                                    ) : (
                                        <div className="flex items-center gap-3 p-3 w-full bg-surface-elevated rounded-md border dark:border-gray-600">
                                            <Icon name={IconName.Video} className="w-6 h-6 text-muted flex-shrink-0" />
                                            <div className="flex-1 min-w-0">
                                                <p className="font-semibold text-muted">N/A</p>
                                                <p className="text-xs text-muted">No virtual meeting link for this class</p>
                                            </div>
                                        </div>
                                    )}
                                    <VirtualMeetingLinkEditor
                                        courseRunUuid={effectiveDetail?.courseRunUuid || selectedCourse?.courseRunId || ''}
                                        userRole={userRole}
                                        providerLabel={providerLabel}
                                        currentLink={convertedCourse.virtualMeetingLink}
                                        onSaved={setManualMeetingLink}
                                    />
                                    <ClassPhotoUpload
                                        courseRunUuid={effectiveDetail?.courseRunUuid || selectedCourse?.courseRunId || ''}
                                        userRole={userRole}
                                    />
                                </ContentSection>
                            </div>
                                );
                            })()}

                            {/* WhatsApp Group: the trainer sets the class's group invite link; learners always see this
                                section on their class page (with a "not added yet" note when there is no link), and
                                the check-in form offers the group after their first check-in on Day 1
                                (lib/class/whatsappGroup.ts). */}
                            {(userRole === UserRole.Trainer || userRole === UserRole.Developer || userRole === UserRole.Admin || userRole === UserRole.TrainingProvider) && (
                                <div id={toId("WhatsApp Group")}>
                                    <ContentSection title="WhatsApp Group" collapsible defaultOpen={false}>
                                        <WhatsappGroupPanel courseRunUuid={effectiveDetail?.courseRunUuid || selectedCourse?.courseRunId || ''} />
                                    </ContentSection>
                                </div>
                            )}
                            {userRole === UserRole.Learner && (
                                <LearnerWhatsappGroup
                                    courseRunUuid={effectiveDetail?.courseRunUuid || selectedCourse?.courseRunId || ''}
                                    wrap={(content) => (
                                        <div id={toId("WhatsApp Group")}>
                                            <ContentSection title="WhatsApp Group">{content}</ContentSection>
                                        </div>
                                    )}
                                />
                            )}

                            {/* Software Download: the software this course uses, for every role (lib/course/softwareDownloadRule.ts). */}
                            <div id={toId("Software Download")}>
                                <ContentSection title="Software Download" collapsible={userRole !== UserRole.Learner}>
                                    <SoftwareDownloadPanel
                                        courseId={selectedCourse?.id || ''}
                                        canEdit={userRole === UserRole.Developer || userRole === UserRole.Admin}
                                    />
                                </ContentSection>
                            </div>

                            {/* Courseware - grouped container for Trainer/Developer/Admin/TrainingProvider */}
                            {(userRole === UserRole.Trainer || userRole === UserRole.Developer || userRole === UserRole.Admin || userRole === UserRole.TrainingProvider) && (
                                <div id={toId("Courseware Link")}>
                                    <ContentSection title="Courseware" collapsible>
                                        <div className="space-y-3">
                                            {/* Courseware Link */}
                                            {convertedCourse.courseLink && (
                                                <a
                                                    href={convertedCourse.courseLink}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors"
                                                >
                                                    <Icon name={IconName.ExternalLink} className="w-6 h-6 text-primary flex-shrink-0" />
                                                    <div className="flex-1 min-w-0">
                                                        <p className="font-semibold text-on-surface">Courseware Link</p>
                                                        <p className="text-xs text-muted">Click to open</p>
                                                    </div>
                                                </a>
                                            )}

                                            {/* Lesson Plan */}
                                            {convertedCourse.lessonPlanUrl && (
                                                isLessonPlanExternal ? (
                                                    <a href={convertedCourse.lessonPlanUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors">
                                                        <Icon name={IconName.ExternalLink} className="w-6 h-6 text-primary flex-shrink-0" />
                                                        <div className="flex-1 min-w-0">
                                                            <p className="font-semibold text-on-surface">Lesson Plan</p>
                                                            <p className="text-xs text-muted">Click to open</p>
                                                        </div>
                                                    </a>
                                                ) : (
                                                    <div onClick={(e) => handleFileDownload(convertedCourse.lessonPlanUrl!, e)} className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors cursor-pointer">
                                                        <Icon name={IconName.FileText} className="w-6 h-6 text-danger flex-shrink-0" />
                                                        <div className="flex-1 min-w-0">
                                                            <p className="font-semibold text-on-surface">Lesson Plan</p>
                                                            <p className="text-xs text-muted">Click to download</p>
                                                        </div>
                                                    </div>
                                                )
                                            )}

                                            {/* Learner Guide */}
                                            {convertedCourse.learnerGuideUrl && (
                                                isLearnerGuideExternal ? (
                                                    <a href={convertedCourse.learnerGuideUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors">
                                                        <Icon name={IconName.ExternalLink} className="w-6 h-6 text-primary flex-shrink-0" />
                                                        <div className="flex-1 min-w-0">
                                                            <p className="font-semibold text-on-surface">Learner Guide</p>
                                                            <p className="text-xs text-muted">Click to open</p>
                                                        </div>
                                                    </a>
                                                ) : (
                                                    <div onClick={(e) => handleFileDownload(convertedCourse.learnerGuideUrl!, e)} className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors cursor-pointer">
                                                        <Icon name={IconName.FileText} className="w-6 h-6 text-danger flex-shrink-0" />
                                                        <div className="flex-1 min-w-0">
                                                            <p className="font-semibold text-on-surface">Learner Guide</p>
                                                            <p className="text-xs text-muted">Click to download</p>
                                                        </div>
                                                    </div>
                                                )
                                            )}

                                            {/* Facilitator Guide */}
                                            {convertedCourse.facilitatorGuideUrl && (
                                                isFacilitatorGuideExternal ? (
                                                    <a href={convertedCourse.facilitatorGuideUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors">
                                                        <Icon name={IconName.ExternalLink} className="w-6 h-6 text-primary flex-shrink-0" />
                                                        <div className="flex-1 min-w-0">
                                                            <p className="font-semibold text-on-surface">Facilitator Guide</p>
                                                            <p className="text-xs text-muted">Click to open</p>
                                                        </div>
                                                    </a>
                                                ) : (
                                                    <div onClick={(e) => handleFileDownload(convertedCourse.facilitatorGuideUrl!, e)} className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors cursor-pointer">
                                                        <Icon name={IconName.FileText} className="w-6 h-6 text-danger flex-shrink-0" />
                                                        <div className="flex-1 min-w-0">
                                                            <p className="font-semibold text-on-surface">Facilitator Guide</p>
                                                            <p className="text-xs text-muted">Click to download</p>
                                                        </div>
                                                    </div>
                                                )
                                            )}

                                            {/* Trainer Slides */}
                                            {convertedCourse.trainerSlidesUrl && (
                                                isTrainerSlidesExternal ? (
                                                    <a href={convertedCourse.trainerSlidesUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors">
                                                        <Icon name={IconName.ExternalLink} className="w-6 h-6 text-primary flex-shrink-0" />
                                                        <div className="flex-1 min-w-0">
                                                            <p className="font-semibold text-on-surface">Trainer Slides</p>
                                                            <p className="text-xs text-muted">Click to open</p>
                                                        </div>
                                                    </a>
                                                ) : (
                                                    <div onClick={(e) => handleFileDownload(convertedCourse.trainerSlidesUrl!, e)} className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors cursor-pointer">
                                                        <Icon name={IconName.FileText} className="w-6 h-6 text-warning flex-shrink-0" />
                                                        <div className="flex-1 min-w-0">
                                                            <p className="font-semibold text-on-surface">Trainer Slides</p>
                                                            <p className="text-xs text-muted">Click to download</p>
                                                        </div>
                                                    </div>
                                                )
                                            )}

                                            {/* Activities/Lab */}
                                            {convertedCourse.activitiesUrl && (
                                                isActivitiesExternal ? (
                                                    <a href={convertedCourse.activitiesUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors">
                                                        <Icon name={IconName.ExternalLink} className="w-6 h-6 text-primary flex-shrink-0" />
                                                        <div className="flex-1 min-w-0">
                                                            <p className="font-semibold text-on-surface">Activities/Lab</p>
                                                            <p className="text-xs text-muted">Click to open</p>
                                                        </div>
                                                    </a>
                                                ) : (
                                                    <div onClick={(e) => handleFileDownload(convertedCourse.activitiesUrl!, e)} className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors cursor-pointer">
                                                        <Icon name={IconName.FileText} className="w-6 h-6 text-success flex-shrink-0" />
                                                        <div className="flex-1 min-w-0">
                                                            <p className="font-semibold text-on-surface">Activities/Lab</p>
                                                            <p className="text-xs text-muted">Click to download</p>
                                                        </div>
                                                    </div>
                                                )
                                            )}

                                            {/* Lab Simulator */}
                                            {convertedCourse.labSimulatorUrl && (
                                                <a href={convertedCourse.labSimulatorUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors">
                                                    <Icon name={IconName.ExternalLink} className="w-6 h-6 text-primary flex-shrink-0" />
                                                    <div className="flex-1 min-w-0">
                                                        <p className="font-semibold text-on-surface">Lab Simulator</p>
                                                        <p className="text-xs text-muted">Click to open</p>
                                                    </div>
                                                </a>
                                            )}

                                            {/* Practice Exam */}
                                            {convertedCourse.practiceExamUrl && (
                                                <a href={convertedCourse.practiceExamUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors">
                                                    <Icon name={IconName.ExternalLink} className="w-6 h-6 text-primary flex-shrink-0" />
                                                    <div className="flex-1 min-w-0">
                                                        <p className="font-semibold text-on-surface">Practice Exam</p>
                                                        <p className="text-xs text-muted">Click to open</p>
                                                    </div>
                                                </a>
                                            )}

                                            {/* Assessment Plan */}
                                            {convertedCourse.assessmentPlanUrl && (
                                                isAssessmentPlanExternal ? (
                                                    <a href={convertedCourse.assessmentPlanUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors">
                                                        <Icon name={IconName.ExternalLink} className="w-6 h-6 text-primary flex-shrink-0" />
                                                        <div className="flex-1 min-w-0">
                                                            <p className="font-semibold text-on-surface">Assessment Plan</p>
                                                            <p className="text-xs text-muted">Click to open</p>
                                                        </div>
                                                    </a>
                                                ) : (
                                                    <div onClick={(e) => handleFileDownload(convertedCourse.assessmentPlanUrl!, e)} className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors cursor-pointer">
                                                        <Icon name={IconName.FileText} className="w-6 h-6 text-danger flex-shrink-0" />
                                                        <div className="flex-1 min-w-0">
                                                            <p className="font-semibold text-on-surface">Assessment Plan</p>
                                                            <p className="text-xs text-muted">Click to download</p>
                                                        </div>
                                                    </div>
                                                )
                                            )}

                                            {/* SkillsFuture Link */}
                                            {convertedCourse.skillsfutureLink && (
                                                <a
                                                    href={convertedCourse.skillsfutureLink}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors"
                                                >
                                                    <Icon name={IconName.ExternalLink} className="w-6 h-6 text-primary flex-shrink-0" />
                                                    <div className="flex-1 min-w-0">
                                                        <p className="font-semibold text-on-surface">SkillsFuture Link</p>
                                                        <p className="text-xs text-muted">Click to open</p>
                                                    </div>
                                                </a>
                                            )}

                                            {/* Show message if nothing available */}
                                            {!convertedCourse.courseLink && !convertedCourse.skillsfutureLink && !convertedCourse.lessonPlanUrl && !convertedCourse.learnerGuideUrl && !convertedCourse.facilitatorGuideUrl && !convertedCourse.trainerSlidesUrl && !convertedCourse.activitiesUrl && !convertedCourse.labSimulatorUrl && !convertedCourse.practiceExamUrl && !convertedCourse.assessmentPlanUrl && (
                                                <p className="text-muted text-sm">No courseware available.</p>
                                            )}
                                        </div>
                                    </ContentSection>
                                </div>
                            )}

                            {/* Materials locked banner for Learners */}
                            {!isMaterialsUnlocked && materialsUnlockTime && (
                                <div className="flex items-start gap-3 bg-warning-bg border border-amber-200 dark:border-amber-700 rounded-lg px-4 py-3 mb-2">
                                    <svg className="w-5 h-5 text-amber-500 dark:text-amber-400 flex-shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m0 0v2m0-2h2m-2 0H10m2-6a4 4 0 100-8 4 4 0 000 8zm0 0v1" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 11V7a4 4 0 118 0v4M5 11h14a2 2 0 012 2v7a2 2 0 01-2 2H5a2 2 0 01-2-2v-7a2 2 0 012-2z" /></svg>
                                    <div>
                                        <p className="text-sm font-semibold text-warning">Course materials are not yet available</p>
                                        <p className="text-xs text-warning mt-0.5">
                                            Materials will be accessible from <span className="font-semibold">8:30 AM SGT</span> on{' '}
                                            <span className="font-semibold">
                                                {materialsUnlockTime.toLocaleDateString('en-SG', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Singapore' })}
                                            </span>
                                            , the first day of your course.
                                        </p>
                                    </div>
                                </div>
                            )}

                            {/* Learner-only: Courseware (Lesson Plan, Learner Guide, Learner Slides) */}
                            {userRole !== UserRole.Trainer && userRole !== UserRole.Developer && userRole !== UserRole.Admin && userRole !== UserRole.TrainingProvider && (
                                <div id={toId("Courseware Link")}>
                                    <ContentSection title="Courseware">
                                        {!isMaterialsUnlocked ? (
                                            <p className="text-sm text-warning italic">Available from 8:30 AM SGT on your course start date.</p>
                                        ) : (
                                            <div className="space-y-3">
                                                {/* Lesson Plan (gated by Company Admin Setting) */}
                                                {trainingProviderProfile?.showLessonPlanLearnerView && convertedCourse.lessonPlanUrl && (
                                                    isLessonPlanExternal ? (
                                                        <a href={convertedCourse.lessonPlanUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors">
                                                            <Icon name={IconName.ExternalLink} className="w-6 h-6 text-primary flex-shrink-0" />
                                                            <div className="flex-1 min-w-0">
                                                                <p className="font-semibold text-on-surface">Lesson Plan</p>
                                                                <p className="text-xs text-muted">Click to open</p>
                                                            </div>
                                                        </a>
                                                    ) : (
                                                        <div onClick={(e) => handleFileDownload(convertedCourse.lessonPlanUrl!, e)} className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors cursor-pointer">
                                                            <Icon name={IconName.FileText} className="w-6 h-6 text-danger flex-shrink-0" />
                                                            <div className="flex-1 min-w-0">
                                                                <p className="font-semibold text-on-surface">Lesson Plan</p>
                                                                <p className="text-xs text-muted">Click to download</p>
                                                            </div>
                                                        </div>
                                                    )
                                                )}

                                                {/* Learner Guide */}
                                                {convertedCourse.learnerGuideUrl && (
                                                    isLearnerGuideExternal ? (
                                                        <a href={convertedCourse.learnerGuideUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors">
                                                            <Icon name={IconName.ExternalLink} className="w-6 h-6 text-primary flex-shrink-0" />
                                                            <div className="flex-1 min-w-0">
                                                                <p className="font-semibold text-on-surface">Learner Guide</p>
                                                                <p className="text-xs text-muted">Click to open</p>
                                                            </div>
                                                        </a>
                                                    ) : (
                                                        <div onClick={(e) => handleFileDownload(convertedCourse.learnerGuideUrl!, e)} className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors cursor-pointer">
                                                            <Icon name={IconName.FileText} className="w-6 h-6 text-danger flex-shrink-0" />
                                                            <div className="flex-1 min-w-0">
                                                                <p className="font-semibold text-on-surface">Learner Guide</p>
                                                                <p className="text-xs text-muted">Click to download</p>
                                                            </div>
                                                        </div>
                                                    )
                                                )}

                                                {/* Learner Slides */}
                                                {convertedCourse.slidesUrl && (
                                                    isLearnerSlidesExternal ? (
                                                        <a href={convertedCourse.slidesUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors">
                                                            <Icon name={IconName.ExternalLink} className="w-6 h-6 text-primary flex-shrink-0" />
                                                            <div className="flex-1 min-w-0">
                                                                <p className="font-semibold text-on-surface">Learner Slides</p>
                                                                <p className="text-xs text-muted">Click to open</p>
                                                            </div>
                                                        </a>
                                                    ) : (
                                                        <div onClick={(e) => handleFileDownload(convertedCourse.slidesUrl!, e)} className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors cursor-pointer">
                                                            <Icon name={IconName.FileText} className="w-6 h-6 text-danger flex-shrink-0" />
                                                            <div className="flex-1 min-w-0">
                                                                <p className="font-semibold text-on-surface">Learner Slides</p>
                                                                <p className="text-xs text-muted">Click to download</p>
                                                            </div>
                                                        </div>
                                                    )
                                                )}

                                                {/* Activities/Lab */}
                                                {convertedCourse.activitiesUrl && (
                                                    isActivitiesExternal ? (
                                                        <a href={convertedCourse.activitiesUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors">
                                                            <Icon name={IconName.ExternalLink} className="w-6 h-6 text-primary flex-shrink-0" />
                                                            <div className="flex-1 min-w-0">
                                                                <p className="font-semibold text-on-surface">Activities/Lab</p>
                                                                <p className="text-xs text-muted">Click to open</p>
                                                            </div>
                                                        </a>
                                                    ) : (
                                                        <div onClick={(e) => handleFileDownload(convertedCourse.activitiesUrl!, e)} className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors cursor-pointer">
                                                            <Icon name={IconName.FileText} className="w-6 h-6 text-success flex-shrink-0" />
                                                            <div className="flex-1 min-w-0">
                                                                <p className="font-semibold text-on-surface">Activities/Lab</p>
                                                                <p className="text-xs text-muted">Click to download</p>
                                                            </div>
                                                        </div>
                                                    )
                                                )}

                                                {/* Lab Simulator */}
                                                {convertedCourse.labSimulatorUrl && (
                                                    <a href={convertedCourse.labSimulatorUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors">
                                                        <Icon name={IconName.ExternalLink} className="w-6 h-6 text-primary flex-shrink-0" />
                                                        <div className="flex-1 min-w-0">
                                                            <p className="font-semibold text-on-surface">Lab Simulator</p>
                                                            <p className="text-xs text-muted">Click to open</p>
                                                        </div>
                                                    </a>
                                                )}

                                                {/* Practice Exam */}
                                                {convertedCourse.practiceExamUrl && (
                                                    <a href={convertedCourse.practiceExamUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors">
                                                        <Icon name={IconName.ExternalLink} className="w-6 h-6 text-primary flex-shrink-0" />
                                                        <div className="flex-1 min-w-0">
                                                            <p className="font-semibold text-on-surface">Practice Exam</p>
                                                            <p className="text-xs text-muted">Click to open</p>
                                                        </div>
                                                    </a>
                                                )}

                                                {/* SkillsFuture Link */}
                                                {convertedCourse.skillsfutureLink && (
                                                    <a href={convertedCourse.skillsfutureLink} target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors">
                                                        <Icon name={IconName.ExternalLink} className="w-6 h-6 text-primary flex-shrink-0" />
                                                        <div className="flex-1 min-w-0">
                                                            <p className="font-semibold text-on-surface">SkillsFuture Link</p>
                                                            <p className="text-xs text-muted">Click to open</p>
                                                        </div>
                                                    </a>
                                                )}

                                                {/* Empty state */}
                                                {!convertedCourse.learnerGuideUrl && !convertedCourse.slidesUrl && !convertedCourse.activitiesUrl && !convertedCourse.labSimulatorUrl && !convertedCourse.practiceExamUrl && !convertedCourse.skillsfutureLink && !(trainingProviderProfile?.showLessonPlanLearnerView && convertedCourse.lessonPlanUrl) && (
                                                    <p className="text-muted text-sm">No courseware available.</p>
                                                )}
                                            </div>
                                        )}
                                    </ContentSection>
                                </div>
                            )}

                            {/* Lessons */}
                            <div id="lessons">
                                <Card className="p-0 overflow-hidden">
                                    <button className="w-full text-left p-6 flex justify-between items-center" onClick={() => setIsLessonsOpen(!isLessonsOpen)} aria-expanded={isLessonsOpen}>
                                        <h3 className="text-xl font-bold text-on-surface">Lesson</h3>
                                        <Icon name={IconName.ChevronDown} className={`w-5 h-5 transition-transform duration-200 ${isLessonsOpen ? 'rotate-180' : ''}`} />
                                    </button>
                                    {isLessonsOpen && (
                                        <div className="px-6 pb-6 space-y-4 border-t pt-4">
                                            {convertedCourse.topics.map(topic => {
                                                let topicProgress: number;
                                                if (topic.subtopics.length > 0) {
                                                    const done = topic.subtopics.filter(st => completedSubtopicsSet.has(st.id)).length;
                                                    topicProgress = (done / topic.subtopics.length) * 100;
                                                } else {
                                                    topicProgress = completedTopicsSet.has(topic.id) ? 100 : 0;
                                                }

                                                return (
                                                    <TopicAccordion
                                                        key={topic.id}
                                                        topic={topic}
                                                        progress={topicProgress}
                                                        bookmarkedSubtopics={bookmarkedSubtopicsSet}
                                                        onToggleBookmark={handleToggleBookmark}
                                                        userRole={userRole}
                                                        completedSubtopics={completedSubtopicsSet}
                                                        onToggleCompletion={handleToggleCompletion}
                                                        completedTopics={completedTopicsSet}
                                                        onToggleTopicCompletion={toggleTopicCompletion}
                                                        resourceLinks={resourceLinks.filter(rl => topic.subtopics.some(st => st.id === rl.topicId))}
                                                        userId={currentUser?.id}
                                                        courseId={selectedCourse?.id}
                                                        courseRunId={effectiveDetail?.courseRunUuid || selectedCourse?.courseRunId || undefined}
                                                        latestQuizScores={latestQuizScores}
                                                        onQuizSubmitted={handleQuizSubmitted}
                                                        defaultOpen={userRole !== UserRole.Trainer}
                                                    />
                                                );
                                            })}
                                        </div>
                                    )}
                                </Card>
                            </div>

                            {/* Practice Exam (Tertiary Exams) — trainer/staff register the class's learners.
                                Renders nothing unless the integration is configured and (for trainers) the
                                course is linked to a practice exam. */}
                            {(userRole === UserRole.Trainer || userRole === UserRole.Developer || userRole === UserRole.Admin || userRole === UserRole.TrainingProvider)
                                && (effectiveDetail?.courseRunUuid || selectedCourse?.courseRunId) && (
                                <PracticeExamPanel
                                    id={toId("Practice Exam")}
                                    variant="section"
                                    courseRunUuid={effectiveDetail?.courseRunUuid || selectedCourse?.courseRunId || ''}
                                />
                            )}

                            {/* TRAQOM Survey & Certificate Delivery */}
                            {(userRole === UserRole.Learner || userRole === UserRole.Trainer) && (
                                <div id={toId("TRAQOM Survey")}>
                                    <Card className="p-0 overflow-hidden">
                                        <div className="flex items-center gap-2 p-6">
                                            <button
                                                className="flex-1 min-w-0 text-left flex justify-between items-center gap-3"
                                                onClick={() => setIsTraqomOpen(!isTraqomOpen)}
                                                aria-expanded={isTraqomOpen}
                                            >
                                                <h3 className="text-xl font-bold text-on-surface">{[
                                                    trainingProviderProfile?.showCertificateDelivery ? 'Course Feedback' : null,
                                                    'TRAQOM Survey',
                                                ].filter(Boolean).join(' & ')}</h3>
                                                <Icon name={IconName.ChevronDown} className={`w-6 h-6 text-primary flex-shrink-0 transition-transform ${isTraqomOpen ? 'rotate-180' : ''}`} />
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setIsQrZoomed(true)}
                                                className="p-2 rounded-md text-primary hover:bg-surface-elevated transition-colors flex-shrink-0"
                                                title="Show QR codes full screen"
                                                aria-label="Show QR codes full screen"
                                            >
                                                <Icon name={IconName.ZoomIn} className="w-6 h-6" />
                                            </button>
                                        </div>
                                        {isTraqomOpen && (
                                            <div className="px-6 pb-6 border-t border-default">
                                                <div className={`pt-5 grid grid-cols-1 ${trainingProviderProfile?.showCertificateDelivery ? 'md:grid-cols-2' : ''} gap-4`}>
                                                                    {/* Certificate Delivery Card */}
                                                    {trainingProviderProfile?.showCertificateDelivery && (
                                                    <div className="flex flex-col rounded-xl border border-default overflow-hidden">
                                                        <div className="bg-blue-600 px-4 py-2.5 flex items-center justify-center gap-2">
                                                            <Icon name={IconName.ClipboardCheck} className="w-4 h-4 text-white flex-shrink-0" />
                                                            <span className="text-sm font-semibold text-white">Course Feedback</span>
                                                        </div>
                                                        <div className="flex flex-col items-center p-5 bg-surface flex-1 gap-3">
                                                            <div className="flex flex-col items-center gap-3 w-full">
                                                                <div className="bg-white p-3 rounded-xl border border-default shadow-sm cursor-zoom-in" onClick={() => setIsQrZoomed(true)}>
                                                                    <img
                                                                        src={certDeliveryQrCodeUrl}
                                                                        alt="Course Feedback QR Code"
                                                                        className="w-36 h-36 object-contain"
                                                                    />
                                                                </div>
                                                                <p className="text-sm text-on-surface-secondary text-center">Scan to share your feedback</p>
                                                            </div>
                                                            <div className="w-full flex flex-col gap-2">
                                                                <p className="text-xs text-on-surface-secondary text-center truncate px-1" title={certDeliveryLink}>{certDeliveryLink}</p>
                                                                <div className="flex gap-2">
                                                                    <a
                                                                        href={certDeliveryLink}
                                                                        target="_blank"
                                                                        rel="noopener noreferrer"
                                                                        className="flex-1 text-center text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-lg py-2 transition-colors"
                                                                    >
                                                                        Open Link
                                                                    </a>
                                                                    <button
                                                                        onClick={() => { navigator.clipboard.writeText(certDeliveryLink); alert('Link copied!'); }}
                                                                        className="px-3 py-2 text-sm font-medium border border-default rounded-lg text-on-surface hover:bg-surface-elevated transition-colors"
                                                                    >
                                                                        Copy
                                                                    </button>
                                                                </div>
                                                                {convertedCourse.courseCode && (
                                                                    <p className="text-xs text-on-surface-secondary text-center mt-1">Course Ref: <span className="font-medium text-on-surface">{convertedCourse.courseCode}</span></p>
                                                                )}
                                                            </div>
                                                        </div>
                                                    </div>
                                                    )}

                                                    {/* TRAQOM Survey Card */}
                                                    <div className="flex flex-col rounded-xl border border-default overflow-hidden">
                                                        <div className="bg-teal-600 px-4 py-2.5 flex items-center justify-center gap-2">
                                                            <Icon name={IconName.Edit} className="w-4 h-4 text-white flex-shrink-0" />
                                                            <span className="text-sm font-semibold text-white">TRAQOM Survey</span>
                                                        </div>
                                                        <div className="flex flex-col items-center p-5 bg-surface flex-1 gap-3">
                                                            <div className="flex flex-col items-center gap-3 w-full">
                                                                <div className="bg-white p-3 rounded-xl border border-default shadow-sm cursor-zoom-in" onClick={() => setIsQrZoomed(true)}>
                                                                    <img
                                                                        src={traqomQr(200)}
                                                                        alt="TRAQOM Survey QR Code"
                                                                        className="w-36 h-36 object-contain"
                                                                    />
                                                                </div>
                                                                <p className="text-sm text-on-surface-secondary text-center">Your feedback helps us improve</p>
                                                            </div>
                                                            <div className="w-full flex flex-col gap-2">
                                                                {/* The link shown is the tracked one: clicking or copying it ticks TQ like the QR scan. */}
                                                                <a href={traqomSurveyLink} target="_blank" rel="noopener noreferrer" className="block text-xs text-primary text-center truncate px-1 hover:underline" title={traqomSurveyLink}>{traqomSurveyLink}</a>
                                                                <div className="flex gap-2">
                                                                    <a
                                                                        href={traqomSurveyLink}
                                                                        target="_blank"
                                                                        rel="noopener noreferrer"
                                                                        className="flex-1 text-center text-sm font-medium bg-teal-700 hover:bg-teal-800 text-white rounded-lg py-2 transition-colors"
                                                                    >
                                                                        Open Link
                                                                    </a>
                                                                    <button
                                                                        onClick={() => { navigator.clipboard.writeText(traqomSurveyLink); alert('Link copied!'); }}
                                                                        className="px-3 py-2 text-sm font-medium border border-default rounded-lg text-on-surface hover:bg-surface-elevated transition-colors"
                                                                    >
                                                                        Copy
                                                                    </button>
                                                                </div>
                                                                {convertedCourse.courseRunId && (
                                                                    <p className="text-xs text-on-surface-secondary text-center mt-1">Course Run ID: <span className="font-medium text-on-surface">{convertedCourse.courseRunId}</span></p>
                                                                )}
                                                                <p className="text-xs text-on-surface-secondary text-center">{TRAQOM_ENTRY_HINT}</p>
                                                            </div>
                                                        </div>
                                                    </div>

                                                </div>
                                            </div>
                                        )}
                                    </Card>
                                    {isQrZoomed && (() => {
                                        const panels = [
                                            ...(trainingProviderProfile?.showCertificateDelivery ? [{
                                                title: 'Course Feedback',
                                                titleClass: 'text-blue-300',
                                                // Request a high-res render so the generated QR stays sharp when enlarged.
                                                src: certDeliveryQrCodeUrl.replace('size=200x200', 'size=1000x1000'),
                                                link: certDeliveryLink,
                                                ref: convertedCourse.courseCode ? `Course Ref: ${convertedCourse.courseCode}` : '',
                                                hint: '',
                                            }] : []),
                                            {
                                                title: 'TRAQOM Survey',
                                                titleClass: 'text-teal-300',
                                                src: traqomQr(1000),
                                                link: traqomSurveyLink,
                                                ref: convertedCourse.courseRunId ? `Course Run ID: ${convertedCourse.courseRunId}` : '',
                                                hint: TRAQOM_ENTRY_HINT,
                                            },
                                        ];
                                        // Two codes share the width; a single code can use the full height.
                                        const qrSize = panels.length > 1 ? 'min(62vh, 40vw)' : 'min(66vh, 88vw)';
                                        return createPortal(
                                            <div
                                                className="fixed inset-0 z-[1000] bg-black/90 flex items-center justify-center p-4 cursor-zoom-out"
                                                role="dialog"
                                                aria-modal="true"
                                                aria-label="QR codes full screen"
                                                onClick={() => setIsQrZoomed(false)}
                                            >
                                                <button
                                                    type="button"
                                                    onClick={() => setIsQrZoomed(false)}
                                                    className="absolute top-4 right-4 p-2 rounded-full text-white bg-white/10 hover:bg-white/25 transition-colors"
                                                    aria-label="Close full screen QR codes"
                                                >
                                                    <Icon name={IconName.Close} className="w-7 h-7" />
                                                </button>
                                                <div className="flex items-start justify-center gap-6 md:gap-12 w-full">
                                                    {panels.map(p => (
                                                        <div key={p.title} className="flex flex-col items-center min-w-0">
                                                            <h2 className={`text-xl md:text-4xl font-bold mb-4 ${p.titleClass}`}>{p.title}</h2>
                                                            <div className="bg-white p-3 md:p-5 rounded-2xl">
                                                                <img
                                                                    src={p.src}
                                                                    alt={`${p.title} QR Code`}
                                                                    className="object-contain"
                                                                    style={{ width: qrSize, height: qrSize, imageRendering: 'pixelated' }}
                                                                />
                                                            </div>
                                                            {p.ref && <p className="mt-4 text-base md:text-2xl text-white font-medium">{p.ref}</p>}
                                                            {p.hint && <p className="mt-1 text-sm md:text-lg text-teal-300 font-semibold text-center" style={{ maxWidth: qrSize }}>{p.hint}</p>}
                                                            <a href={p.link} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} className="mt-1 text-xs md:text-sm text-muted break-all text-center hover:underline" style={{ maxWidth: qrSize }}>{p.link}</a>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>,
                                            document.body
                                        );
                                    })()}
                                </div>
                            )}

                            {/* Briefing on Assessment — Training-Provider template, shown to learners & trainers */}
                            {(userRole === UserRole.Learner || userRole === UserRole.Trainer) && (
                                <div id={toId("Briefing on Assessment")}>
                                    <ContentSection title="Briefing on Assessment" collapsible defaultOpen={false}>
                                        <ul className="space-y-2 text-sm text-on-surface-secondary list-disc pl-5">
                                            {(trainingProviderProfile?.briefingOnAssessment && trainingProviderProfile.briefingOnAssessment.trim()
                                                ? trainingProviderProfile.briefingOnAssessment.split('\n').map(line => line.trim()).filter(Boolean)
                                                : DEFAULT_ASSESSMENT_BRIEFING
                                            ).map((point, idx) => (
                                                <li key={idx}>{point}</li>
                                            ))}
                                        </ul>
                                    </ContentSection>
                                </div>
                            )}

                            {/* Assessments */}
                            <div id="assessments">
                                <AssessmentsSection
                                    course={convertedCourse}
                                    userRole={userRole}
                                    developerAssessments={developerAssessments}
                                    courseRunId={selectedCourse?.courseRunId}
                                    courseId={selectedCourse?.id}
                                    setDeveloperAssessments={setDeveloperAssessments}
                                    handleFileDownload={handleFileDownload}
                                />
                            </div>

                            {/* Assessment Summary Record — Learner view */}
                            {userRole === UserRole.Learner && (
                                <div id={toId("Assessment Summary Record")}>
                                    <AssessmentSummarySection
                                        course={convertedCourse}
                                        userRole={userRole}
                                        courseRunUuid={effectiveDetail?.courseRunUuid || selectedCourse?.courseRunId || ''}
                                    />
                                </div>
                            )}

                            {/* Assessment Grading (includes Assessment Record + Grading button) */}
                            {(userRole === UserRole.Trainer || userRole === UserRole.Developer || userRole === UserRole.Admin || userRole === UserRole.TrainingProvider) && (
                                <div id={toId("Assessment Grading")}>
                                    <ContentSection title="Assessment Grading" collapsible>
                                        <div className="space-y-3">
                                            {userRole === UserRole.Trainer && (
                                                <button
                                                    onClick={() => {
                                                        const runUuid = effectiveDetail?.courseRunUuid || selectedCourse?.courseRunId || '';
                                                        setPendingGradingCourseRunId(String(runUuid));
                                                        if (typeof window !== 'undefined' && selectedCourse) {
                                                            try { sessionStorage.setItem('gradingSourceCourse', JSON.stringify(selectedCourse)); } catch {}
                                                        }
                                                        setSelectedCourse(null);
                                                        setTrainerPage(TrainerPage.AssessmentGrading);
                                                    }}
                                                    className="flex items-center gap-3 p-3 w-full text-left bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors"
                                                >
                                                    <Icon name={IconName.Edit} className="w-6 h-6 text-primary flex-shrink-0" />
                                                    <div className="flex-1 min-w-0">
                                                        <p className="font-semibold text-on-surface">Assessment Grading</p>
                                                        <p className="text-xs text-muted">
                                                            Open Assessment Grading for Course Run {selectedCourse?.courseRunCode || selectedCourse?.courseRunId || convertedCourse.courseRunId || ''}
                                                        </p>
                                                    </div>
                                                    <Icon name={IconName.ExternalLink} className="w-4 h-4 text-muted flex-shrink-0" />
                                                </button>
                                            )}
                                            {convertedCourse.assessmentRecordLink && (
                                                <a
                                                    href={convertedCourse.assessmentRecordLink}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors"
                                                >
                                                    <Icon name={IconName.ExternalLink} className="w-6 h-6 text-primary flex-shrink-0" />
                                                    <div className="flex-1 min-w-0">
                                                        <p className="font-semibold text-on-surface">Assessment Record Link</p>
                                                        <p className="text-xs text-muted">Click to open</p>
                                                    </div>
                                                </a>
                                            )}
                                            {!convertedCourse.assessmentRecordLink && userRole !== UserRole.Trainer && (
                                                <p className="text-muted text-sm">No assessment grading available.</p>
                                            )}
                                        </div>
                                    </ContentSection>
                                </div>
                            )}

                            {/* Assessment Summary Record */}
                            {(userRole === UserRole.Trainer || userRole === UserRole.Developer || userRole === UserRole.Admin || userRole === UserRole.TrainingProvider) && (
                                <div id={toId("Assessment Summary Record")}>
                                    <AssessmentSummarySection 
                                        course={convertedCourse} 
                                        userRole={userRole} 
                                        courseRunUuid={effectiveDetail?.courseRunUuid || selectedCourse?.courseRunId || ''} 
                                    />
                                </div>
                            )}

                            {/* Post Course Feedback Summary — links to /class-feedback/[runId] for every response in full */}
                            {(userRole === UserRole.Trainer || userRole === UserRole.Developer || userRole === UserRole.Admin || userRole === UserRole.TrainingProvider) && (effectiveDetail?.courseRunUuid || selectedCourse?.courseRunId) && (
                                <div id={toId("Post Course Feedback Summary")}>
                                    <ClassFeedbackSection
                                        courseRunUuid={String(effectiveDetail?.courseRunUuid || selectedCourse?.courseRunId || '')}
                                        onViewAll={userRole === UserRole.Trainer ? () => {
                                            // In-app page beside the trainer menu, with Back to Class (like E-Attendance)
                                            try {
                                                sessionStorage.setItem('feedbackCourseRunUuid', String(effectiveDetail?.courseRunUuid || selectedCourse?.courseRunId || ''));
                                                if (selectedCourse) sessionStorage.setItem('feedbackSourceCourse', JSON.stringify(selectedCourse));
                                            } catch {}
                                            setSelectedCourse(null);
                                            setTrainerPage(TrainerPage.ClassFeedback);
                                            if (typeof window !== 'undefined') window.scrollTo({ top: 0 });
                                        } : undefined}
                                    />
                                </div>
                            )}

                            {/* Quiz Results — every learner's score per quiz, in this class only */}
                            {(userRole === UserRole.Trainer || userRole === UserRole.Developer || userRole === UserRole.Admin || userRole === UserRole.TrainingProvider) && (effectiveDetail?.courseRunUuid || selectedCourse?.courseRunId) && (
                                <div id={toId("Quiz Results")}>
                                    <ClassQuizResultsSection
                                        courseRunUuid={String(effectiveDetail?.courseRunUuid || selectedCourse?.courseRunId || '')}
                                    />
                                </div>
                            )}

                            {/* Course Sessions — Admin and Developer only */}
                            {(userRole === UserRole.Admin || userRole === UserRole.Developer) && (() => {
                                const courseCode = effectiveDetail?.tgsRef || selectedCourse?.courseCode || convertedCourse.courseCode || '';
                                if (!courseCode) return null;
                                return (
                                    <div id={toId("Course Sessions")}>
                                        <CourseSessionsSection courseCode={courseCode} />
                                    </div>
                                );
                            })()}

                            {/* Certificate */}
                            <div id={toId("Certificate")}>
                                <CertificateSection userRole={userRole} />
                            </div>
                            </>
                            )}
                        </main>
                    </div>
                </>
            )}
        </div>
    );
};
