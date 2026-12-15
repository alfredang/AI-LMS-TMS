// Enum definitions for the LMS system
export enum View {
  Dashboard = 'dashboard',
  Courses = 'courses',
  Calendar = 'calendar',
  JobSearch = 'jobSearch',
  Create = 'create',
  Admin = 'admin',
  Profile = 'profile',
  HelpAndSupport = 'helpAndSupport',
  UserManagement = 'userManagement',
  ApiEndpoints = 'apiEndpoints',
  AdminManagement = 'adminManagement',
  Scheduler = 'scheduler',
  GoogleAutomations = 'googleAutomations',
  SchedulerSummary = 'schedulerSummary',
  Webhooks = 'webhooks',
  GrantCalculator = 'grantCalculator',
  Documents = 'documents',
  PrivacyPolicy = 'privacyPolicy',
  AcceptableUsePolicy = 'acceptableUsePolicy',
  OtpEmailTemplate = 'otpEmailTemplate',
  CertificateEmailTemplate = 'certificateEmailTemplate',
  FeedbackEmailTemplate = 'feedbackEmailTemplate',
  PasswordResetEmailTemplate = 'passwordResetEmailTemplate',
  WelcomeSigninEmailTemplate = 'welcomeSigninEmailTemplate',
  BriefingOnAssessmentTemplate = 'briefingOnAssessmentTemplate',
  TrainerInvitationEmailTemplate = 'trainerInvitationEmailTemplate',
  MmsAccessEmailTemplate = 'mmsAccessEmailTemplate',
  TrainerResponseEmailTemplates = 'trainerResponseEmailTemplates',
  OrderEnrolmentEmails = 'orderEnrolmentEmails',
  FinalCourseConfirmationEmailTemplate = 'finalCourseConfirmationEmailTemplate',
  TrainerWelcomeEmailTemplate = 'trainerWelcomeEmailTemplate',
  TrainerConfirmationEmailTemplate = 'trainerConfirmationEmailTemplate',
  CourseConfirmationEmailTemplate = 'courseConfirmationEmailTemplate',
  CoursewareAttendanceEmailTemplate = 'coursewareAttendanceEmailTemplate',
  CourseCompletionEmailTemplate = 'courseCompletionEmailTemplate',
  ProformaInvoiceEmailTemplate = 'proformaInvoiceEmailTemplate',
  FinanceManagement = 'financeManagement',
  BillingHistory = 'billingHistory',
  CertificateHistory = 'certificateHistory',
  BrowseCourses = 'browseCourses',
  SsgApiSummary = 'ssgApiSummary',
  WorkflowGuides = 'workflowGuides',
  FeedbackForm = 'feedbackForm',
  FeedbackFormResponses = 'feedbackFormResponses',
  EdTools = 'edTools',
  Tools = 'tools'
}

export enum UserRole {
  Learner = 'learner',
  Trainer = 'trainer',
  Developer = 'developer',
  Admin = 'admin',
  Finance = 'finance',
  Payroll = 'payroll',
  TrainingProvider = 'trainingProvider'
}

export enum AdminPage {
  Dashboard = 'dashboard',
  ClassDetail = 'classDetail',
  ClassManagement = 'classManagement',
  TpgManagement = 'tpgManagement',
  TpgDirectApplication = 'tpgDirectApplication',
  TpgCourseRun = 'tpgCourseRun',
  TpgCourseSession = 'tpgCourseSession',
  TpgEnrollment = 'tpgEnrollment',
  TpgGrant = 'tpgGrant',
  TpgAttendance = 'tpgAttendance',
  TpgAssessment = 'tpgAssessment',
  TpgClaims = 'tpgClaims',
  FundingValidity = 'fundingValidity',
  ViewCourses = 'viewCourses',
  CourseImageGenerator = 'courseImageGenerator',
  ViewTrainers = 'viewTrainers',
  ViewLearners = 'viewLearners',
  UpcomingClasses = 'upcomingClasses',
  ViewClassByDate = 'viewClassByDate',
  OngoingClasses = 'ongoingClasses',
  CompletedClasses = 'completedClasses',
  CreateNewClass = 'createNewClass',
  EditClass = 'editClass',
  EnrollLearners = 'enrollLearners',
  AssignTrainer = 'assignTrainer',
  AddCourse = 'addCourse',
  AddCourseRun = 'addCourseRun',
  ApplyNewGrant = 'applyNewGrant',
  ViewGrantStatus = 'viewGrantStatus',
  GrantCalculator = 'grantCalculator',
  SubmitAssessment = 'submitAssessment',
  UpdateAssessment = 'updateAssessment',
  BulkUpdateAssessment = 'bulkUpdateAssessment',
  ApplyNewClaim = 'applyNewClaim',
  UploadCourseRuns = 'uploadCourseRuns',
  SearchGrant = 'searchGrant',
  CourseRun = 'courseRun',
  SearchEnrolment = 'searchEnrolment',
  ViewEnrolment = 'viewEnrolment',
  RetrieveDirectApplication = 'retrieveDirectApplication',
  UploadDirectApplication = 'uploadDirectApplication',
  ViewDirectApplication = 'viewDirectApplication',
  UpdateDirectApplication = 'updateDirectApplication',
  CompanyApplication = 'companyApplication',
  UploadCompanyApplication = 'uploadCompanyApplication',
  ViewCompanyApplication = 'viewCompanyApplication',
  ViewSyncedEnrolments = 'viewSyncedEnrolments',
  CheckSupportingDocument = 'checkSupportingDocument',
  NonDaInvoice = 'nonDaInvoice',
  UploadEnrolments = 'uploadEnrolments',
  SearchCourseRuns = 'searchCourseRuns',
  ViewCourseRun = 'viewCourseRun',
  EditCourseRun = 'editCourseRun',
  SearchAssessments = 'searchAssessments',
  ViewAssessment = 'viewAssessment',
  CancelEnrolment = 'cancelEnrolment',
  UpdateEnrolment = 'updateEnrolment',
  DeleteCourseRun = 'deleteCourseRun',
  UpdateEnrolmentFees = 'updateEnrolmentFees',
  CourseSessionAttendance = 'courseSessionAttendance',
  CourseSessions = 'courseSessions',
  AddSessions = 'addSessions',
  CourseSessionTiming = 'courseSessionTiming',
  AssignStudent = 'assignStudent',
  SearchPastLearners = 'searchPastLearners',
  SearchTrainers = 'searchTrainers',
  CheckAttendance = 'checkAttendance',
  PastAttendance = 'pastAttendance',
  AutomationLogs = 'automationLogs',
  TrainerFolderLogs = 'trainerFolderLogs',
  AutoCreateCertificatesLog = 'autoCreateCertificatesLog',
  CourseRunDateSyncLogs = 'courseRunDateSyncLogs',
  UpcomingCourseRunsLog = 'upcomingCourseRunsLog',
  SyncTrainerTpgLogs = 'syncTrainerTpgLogs',
  AutoSendTrainerInvitationLog = 'autoSendTrainerInvitationLog',
  AutoSendCoursewareAttendanceLog = 'autoSendCoursewareAttendanceLog',
  AutoSendCourseCompletionLog = 'autoSendCourseCompletionLog',
  AutoGenerateProformaInvoicesLog = 'autoGenerateProformaInvoicesLog',
  AutoGenerateDaInvoicesLog = 'autoGenerateDaInvoicesLog',
  AutoSanitiseDataLog = 'autoSanitiseDataLog',
  MailerliteSyncLog = 'mailerliteSyncLog',
  CourseConfirmationEmailLogs = 'courseConfirmationEmailLogs',
  BackfillEnrollments = 'backfillEnrollments',
  FetchUpcomingEnrolments = 'fetchUpcomingEnrolments',
  UpcomingEnrolment = 'upcomingEnrolment',
  NewEnrolment = 'newEnrolment',
  CreateCertificate = 'createCertificate',
  DeleteCertificate = 'deleteCertificate',
  SendCertificateSG = 'sendCertificateSG',
  SendCertificateGH = 'sendCertificateGH',
  MicrosoftCertificate = 'microsoftCertificate',
  Calendar = 'calendar',
  Scheduler = 'scheduler',
  GoogleAutomations = 'googleAutomations',
  SchedulerSummary = 'schedulerSummary',
  WorkflowGuides = 'workflowGuides',
  SoftwareCredentials = 'softwareCredentials',
  RescheduleCancel = 'rescheduleCancel',
  SupportTickets = 'supportTickets',
  SupportTicketDetail = 'supportTicketDetail',
  SigninRequests = 'signinRequests',
  MasterList = 'masterList',
  FeedbackForm = 'feedbackForm',
  FeedbackFormResponses = 'feedbackFormResponses',
  WsqScheduleSync = 'wsqScheduleSync',
  DuplicateCourseRuns = 'duplicateCourseRuns',
}

export interface FeedbackFormField {
  id: string;
  label: string;
  type: 'text' | 'email' | 'date' | 'textarea' | 'select' | 'rating1to5';
  required?: boolean;
  options?: string[];
  autofill?: 'course_title' | 'course_code' | 'start_date' | 'end_date' | null;
  readonly?: boolean;
}

export interface FeedbackFormSection {
  id: string;
  title: string;
  fields: FeedbackFormField[];
}

export interface FeedbackFormTemplate {
  id?: string;
  training_provider_id?: string;
  title: string;
  sections: FeedbackFormSection[];
  is_active?: boolean;
}

export interface FeedbackFormResponse {
  id?: string;
  template_id?: string;
  course_run_id?: string;
  user_id?: string;
  learner_email?: string;
  learner_name?: string;
  answers: Record<string, string | number>;
  submitted_at?: string;
}

export enum DeveloperPage {
  GoogleAutomations = 'googleAutomations',
  Dashboard = 'dashboard',
  CourseList = 'courseList',
  CourseImageGenerator = 'courseImageGenerator',
  FundingValidity = 'fundingValidity',
  ExpiredCourseList = 'expiredCourseList',
  CourseChangeControl = 'courseChangeControl',
  SeoMetadata = 'seoMetadata',
  CoursewareTools = 'coursewareTools',
  CpGenerator = 'cpGenerator',
  CpCourseDetails = 'cpCourseDetails',
  CpAboutCourse = 'cpAboutCourse',
  CpWhatYoullLearn = 'cpWhatYoullLearn',
  CpBackgroundA = 'cpBackgroundA',
  CpBackgroundB = 'cpBackgroundB',
  CpLearningOutcomes = 'cpLearningOutcomes',
  CpInstructionalMethods = 'cpInstructionalMethods',
  CpAssessmentMethods = 'cpAssessmentMethods',
  CpLuSequencing = 'cpLuSequencing',
  CpCourseOutline = 'cpCourseOutline',
  CpEntryRequirements = 'cpEntryRequirements',
  CpJobRoles = 'cpJobRoles',
  CpLessonPlan = 'cpLessonPlan',
  CpValidation = 'cpValidation',
  // Courseware Generator
  CwGenerator = 'cwGenerator',
  CwExtractCourseInfo = 'cwExtractCourseInfo',
  CwGenerateApFgLg = 'cwGenerateApFgLg',
  CwGenerateLessonPlan = 'cwGenerateLessonPlan',
  CwGenerateAssessment = 'cwGenerateAssessment',
  CwGenerateSlides = 'cwGenerateSlides',
  CwGenerateBrochure = 'cwGenerateBrochure',
  CwCoursewareAudit = 'cwCoursewareAudit',
}

export enum TrainerPage {
  MyCalendar = 'myCalendar',
  EAttendance = 'eAttendance',
  ClassFeedback = 'classFeedback',
  AssessmentGrading = 'assessmentGrading',
  MyClasses = 'myClasses',
  PastAttendance = 'pastAttendance',
  PastAssessment = 'pastAssessment',
  TaskList = 'taskList',
  GenAIAuthoring = 'genAIAuthoring',
  EdTools = 'edTools',
  ProjectMgtTools = 'projectMgtTools',
  ProblemSolvingTools = 'problemSolvingTools',
  CyberSecurityTools = 'cyberSecurityTools',
  DataAnalyticsTools = 'dataAnalyticsTools',
  MLTools = 'mlTools',
  FinanceTools = 'financeTools',
  HRTools = 'hrTools',
  StatTools = 'statTools',
  DoeTools = 'doeTools',
  SpcTools = 'spcTools',
  VideoCreationTools = 'videoCreationTools',
  SustainabilityTools = 'sustainabilityTools',
  NetworkingTools = 'networkingTools',
  K8sTools = 'k8sTools',
  BlockchainTools = 'blockchainTools',
  QuantumTools = 'quantumTools',
  DesignTools = 'designTools',
  VirtualTools = 'virtualTools',
  AgenticAITools = 'agenticAITools',
  TrainingHours = 'trainingHours',
  TrainerGuides = 'trainerGuides',
  LessonDeliveryGuide = 'lessonDeliveryGuide',
  VirtualClassGuide = 'virtualClassGuide',
  HybridClassGuide = 'hybridClassGuide',
  AssessmentGuide = 'assessmentGuide',
  PaymentHistory = 'paymentHistory',
}

// Course related interfaces
export interface Course {
  id: string;
  title: string;
  /** The ORIGINAL registration code. Written back to course.course_code on save,
   *  so it must never be replaced with the renewed code -- past enrolments and
   *  SSG records were created against it. */
  courseCode: string;
  /** The ORIGINAL registration code, unambiguously. Some legacy endpoints fold the
   *  current code into courseCode; this field always carries the original. */
  originalCourseCode?: string;
  /** The code issued at funding renewal; blank when the course was never renewed. */
  newCourseCode?: string;
  /** The code currently in force (newCourseCode when set, else courseCode).
   *  Use this for DISPLAY and search; never write it back to course_code. */
  currentCourseCode?: string;
  courseDuration: number;
  trainingHours: number;
  assessmentHours: number;
  totalAssessments?: number;
  courseType: 'WSQ' | 'CASL' | 'IBF' | 'Non-WSQ';
  tscTitle?: string;
  tscCode?: string;
  /** CASL courses only: the skill area covered (CASL has no TSC; its TSC fields read 'NA'). */
  caslSkills?: string;
  imageUrl?: string;
  modeOfLearning: string[];
  progressPercent?: number;
  paymentStatus?: string;
  assessmentStatus?: string;
  enrollmentDate?: string;
  startDate?: string;
  endDate?: string;
  classStatus?: string;
  /** Trainer list: the class has a real enrolment (lib/class/confirmedClassRule.ts). */
  hasEnrolments?: boolean;
  classType?: string;
  virtualMeetingLink?: string | null;
  virtualMeetingHostLink?: string | null;
  virtualMeetingJoinLink?: string | null;
  virtualMeetingProvider?: 'google_meet' | 'zoom' | 'teams' | string | null;
  enrollmentStatus?: string;
  courseRunId?: string; // Add this for course detail navigation
  courseRunCode?: string; // The actual course run identifier from database
  assignedTrainerName?: string; // Trainer name stored on the course run
  digitalAttendanceId?: string; // RA###### code from course_run.digital_attendance_id
  // Course Editor specific properties
  learningOutcomes?: string;
  description?: string;
  difficulty?: string;
  prerequisite?: string;
  learnerGuideUrl?: string;
  slidesUrl?: string;
  lessonPlanUrl?: string;
  facilitatorGuideUrl?: string;
  assessmentPlanUrl?: string;
  trainerSlidesUrl?: string;
  activitiesUrl?: string;
  labSimulatorUrl?: string;
  practiceExamUrl?: string;
  writtenAssessmentLink?: string;
  practicalPerformanceAssessmentLink?: string;
  writtenAssessmentPublished?: boolean;
  practicalAssessmentPublished?: boolean;
  assessmentMethods?: AssessmentMethods;
  courseFee?: number;
  taxPercent?: number;
  scheduleId?: string;
  courseFeesExcludeGst?: string | number;
  courseFeesIncludeGst?: string | number;
  afterNormalFunding?: string | number;
  afterMcesFunding?: string | number;
  isUtapEligible?: boolean;
  fundingValidity?: string;
  /** Start of the current funding validity window (course_code_history.valid_from of the code in force). */
  fundingValidityStart?: string | null;
  renewedStatus?: string;
  /** Date the funding renewal application was actually made (course.actual_renew_date). */
  actualRenewDate?: string | null;
  /** SSG/TPGateway renewal application number (course.renewal_application_no). */
  renewalApplicationNo?: string | null;
  /** Submission type of the latest matched TPG application in the recent window. */
  submissionType?: string | null;
  /** TRAQOM response rate from the course-related report, in 0–100 percent units. */
  traqomResponseRate?: number | null;
  /** TRAQOM quality rating from the course-related report, on a 0–5 scale. */
  traqomQualityRating?: number | null;
  casScore?: number | null;
  esScore?: number | null;
  courseLink?: string;
  brochureLink?: string;
  skillsfutureLink?: string;
  /** GitHub repository of the course. Developer-only: only the course editor APIs return it, and only to a Developer. */
  githubUrl?: string | null;
  assessmentRecordLink?: string;
  assessmentSummaryRecordUrl?: string;
  topics: Topic[];
  assessments?: Assessment[];
  learners?: any[];
  numOfTrainers?: number;
  trainersList?: string;
  trainersEmailList?: string;
  approvedTrainers?: string[];
  /** Trainers starred as favorites for THIS course (admin/developer) — kept at the front of the approved order. */
  favoriteTrainers?: string[];
}

export interface CourseDetail {
  title: string;
  tgsRef: string;
  tscTitle: string;
  tscCode: string;
  /** CASL courses only: the skill area covered (CASL has no TSC). */
  caslSkills?: string;
  courseRunId: string;
  courseRunUuid: string;
  digitalAttendanceId: string;
  /** Trainer name(s) of this class run, comma-separated. */
  trainerNames?: string;
  trainingHours: number;
  assessmentHours: number;
  lessonPlanUrl: string;
  learnerGuideUrl: string;
  slidesUrl: string;
  facilitatorGuideUrl?: string;
  trainerSlidesUrl?: string;
  activitiesUrl?: string;
  labSimulatorUrl?: string;
  practiceExamUrl?: string;
  assessmentPlanUrl?: string;
  courseLink?: string;
  brochureLink?: string;
  skillsfutureLink?: string;
  /** GitHub repository of the course. Developer-only: only the course editor APIs return it, and only to a Developer. */
  githubUrl?: string | null;
  assessmentRecordLink?: string;
  assessmentSummaryRecordUrl?: string;
  writtenAssessmentLink?: string;
  practicalPerformanceAssessmentLink?: string;
  writtenAssessmentPublished?: boolean;
  practicalAssessmentPublished?: boolean;
  assessmentMethods?: Record<string, { enabled: boolean; link: string }>;
  publishedAssessmentMethods?: Record<string, boolean>;
  startDate?: string;
  endDate?: string;
  classType?: string;
  virtualMeetingLink?: string | null;
  virtualMeetingHostLink?: string | null;
  virtualMeetingJoinLink?: string | null;
  virtualMeetingProvider?: 'google_meet' | 'zoom' | 'teams' | string | null;
  fundingValidity?: string;
  certificate: string;
}

export interface LearningUnit {
  id: string;
  title: string;
  position: number;
  subtopics: {
    id: string;
    title: string;
    position: number;
  }[];
}

export interface CourseAssessment {
  id: string;
  title: string;
  category: string;
  file_url: string;
  deadline: string;
  status: string;
  accessCode?: string;
  published?: boolean; // Add this for trainer assessments
}

export interface TrainerAssessment {
  assessment_id: string;
  assessment_title: string;
  category: string;
  status: string;
  deadline: string | null;
  published: boolean;
  published_at: string | null;
  course_run_id: string;
  course_title: string;
  trainer_id: string;
}

export interface Submission {
  submission_id: string;
  file_name: string;
  submitted_at: string;
  file_url: string;
  assessment_id: string;
  assessment_title: string;
  assessment_category: string;
  assessment_status: string;
  assessment_file_url: string;
  enrollment_id: string;
  course_run_id: string;
  course_id: string;
  course_title: string;
}

// Interface definitions
export interface TrainingProviderProfile {
  uen?: string;
  companyLogoUrl: string;
  companyName: string;
  companyShortname?: string;
  companyWebsite?: string;
  companyEmail?: string;
  supportEmail?: string;
  contactTel?: string;
  companyAddress?: string;
  showLessonPlanLearnerView?: boolean;
  showCertificateDelivery?: boolean;
  certificateDeliveryLabel?: string;
  certificateDeliveryLink?: string;
  feedbackFormEnabled?: boolean;
  feedbackFormExternalLink?: string;
  briefingOnAssessment?: string;
}

export interface CurrentUserProfile {
  profilePictureUrl?: string;
  name: string;
}

export interface QuizQuestion {
  question: string;
  options: string[];
  correctAnswer: string;
}

export interface Quiz {
  topic: string;
  questions: QuizQuestion[];
}

// Course Editor Types
export interface Topic {
  id: string;
  title: string;
  subtopics: Subtopic[];
}

export interface Subtopic {
  id: string;
  title: string;
  content?: string;
}

export interface Assessment {
  id: string;
  title: string;
  category: AssessmentCategory;
  status: string;
  fileUrl?: string;
}

export enum AssessmentCategory {
  WrittenExam = 'Written Exam',
  OnlineExam = 'Online Exam',
  Project = 'Project',
  Assignments = 'Assignments',
  OralInterview = 'Oral Interview',
  Demonstration = 'Demonstration',
  PracticalExam = 'Practical Exam',
  RolePlay = 'Role Play',
  OralQuestioning = 'Oral Questioning',
}

// Assessment method keys used in assessmentMethods JSON field
export type AssessmentMethodKey =
  | 'writtenAssessment'
  | 'practicalExam'
  | 'caseStudy'
  | 'rolePlay'
  | 'oralQuestioning'
  | 'project'
  | 'assignment';

export interface AssessmentMethodConfig {
  enabled: boolean;
  link: string;
}

export type AssessmentMethods = Record<AssessmentMethodKey, AssessmentMethodConfig>;

export const ASSESSMENT_METHOD_LABELS: Record<AssessmentMethodKey, string> = {
  writtenAssessment: 'Written Exam',
  practicalExam: 'Practical Exam',
  caseStudy: 'Case Study',
  rolePlay: 'Role Play',
  oralQuestioning: 'Oral Questioning',
  project: 'Project',
  assignment: 'Assignment',
};

export const DEFAULT_ASSESSMENT_METHODS: AssessmentMethods = {
  writtenAssessment: { enabled: true, link: '' },
  practicalExam: { enabled: true, link: '' },
  caseStudy: { enabled: false, link: '' },
  rolePlay: { enabled: false, link: '' },
  oralQuestioning: { enabled: false, link: '' },
  project: { enabled: false, link: '' },
  assignment: { enabled: false, link: '' },
};

export enum ModeOfLearning {
  Physical = 'Physical',
  Virtual = 'Virtual',
  Hybrid = 'Hybrid',
}

export interface CalendarEvent {
  id: string;
  title: string;
  type: 'quiz' | 'assignment' | 'lecture' | 'grading' | 'class';
  date: string;
  courseTitle?: string;
  category?: string;
  status?: string;
  description?: string;
  priority?: 'high' | 'medium' | 'low';
}

// Chat Message interface
export interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
}
