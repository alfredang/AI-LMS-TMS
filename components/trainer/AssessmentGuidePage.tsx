import React from 'react';
import { IconName } from '../ui/Icon';
import { GuideFlow, GuideStep } from './GuideFlow';

/**
 * Trainer Guides → Assessment Guide: from the briefing to a fully signed Assessment Summary
 * Record and attendance sheet. Applies to physical, virtual and hybrid classes alike.
 */
const STEPS: GuideStep[] = [
  {
    title: 'Trainer Publishes the Assessment',
    description: 'The assessment is published for the class so learners can open it from the class page on the LMS.',
    actor: 'trainer',
    icon: IconName.Upload,
  },
  {
    title: 'Trainer Gives the Assessment Briefing',
    description: 'Brief the learners on the assessment: what each part covers, the time allowed, the rules, and how to download and submit it on the LMS. In virtual and hybrid classes, online learners keep their camera on for the whole assessment.',
    actor: 'trainer',
    icon: IconName.Presentation,
  },
  {
    title: 'Learner Does the Assessment',
    description: 'The learner downloads the assessment document from the Assessment section of the class page, fills in their answers, then uploads and submits the completed copy on the LMS.',
    actor: 'learner',
    icon: IconName.Edit,
  },
  {
    title: 'Assessment Filed in the Learner\'s Folder',
    description: 'Each submission is saved in the learner\'s own folder under the class\'s Assessment Records on Google Drive.',
    actor: 'system',
    icon: IconName.Folder,
  },
  {
    title: 'Trainer Checks the Grading, Signs and Marks Competent',
    description: 'On Assessment Grading, check each learner\'s submitted answers (Assessment Records link), sign them with AS (Assessor Sign) and mark the learner Competent.',
    actor: 'trainer',
    icon: IconName.CheckCircle,
    points: [
      'Check that each learner\'s submissions (WA, PP …), CF (Course Feedback) and TQ (TRAQOM) are ticked.',
      'Learners must complete TRAQOM to be Competent.',
    ],
  },
  {
    title: 'Learner Signs the Assessment Summary Record',
    description: 'In the class page\'s Assessment Summary Record section, show the Learner QR. Each learner scans it, signs in with their email code, checks their name and NRIC and signs the Candidate block with their finger. Learners can also sign from their own course page.',
    actor: 'learner',
    icon: IconName.ClipboardCheck,
  },
  {
    title: 'Trainer Signs the Assessment Summary Record',
    description: 'Sign the Assessor block of every learner\'s record: use "Sign on my phone" in the Assessment Summary Record section (it signs every record not yet signed), or the AS tick on Assessment Grading. Do not show your own QR code to the class.',
    actor: 'trainer',
    icon: IconName.ClipboardCheck,
  },
  {
    title: 'Trainer Downloads and Checks the ASR and the Final Attendance Sheet',
    description: 'Before the learners leave, download both records and check that every signature is there.',
    actor: 'trainer',
    icon: IconName.Download,
    points: [
      'Assessment Summary Record: "Download ASR" in the Assessment Summary Record section. Every record must show Learner and Trainer signed (Both = number of learners).',
      'Final attendance sheet: "Download Signed Sheet (PDF)" on E-Attendance. Every session must carry each present learner\'s signature and the trainer\'s signature.',
      'A present learner with no check-in signature gets the signature from their signed Assessment Summary Record, so get every record signed first.',
    ],
  },
  {
    title: 'Records Saved to Google Drive',
    description: 'The signed Assessment Summary Records and the attendance sheets are saved to the class\'s Assessment Summary Records folder on Google Drive, and the combined Assessment Summary Record is emailed to the trainer at 7 PM.',
    actor: 'system',
    icon: IconName.Folder,
  },
  {
    title: 'Certificate Auto-Generation',
    description: 'Certificates of Achievement are generated automatically after the class for learners who completed at least 75% attendance.',
    actor: 'system',
    icon: IconName.Award,
  },
];

const AssessmentGuidePage: React.FC = () => (
  <GuideFlow
    heading="Assessment Guide"
    subheading="Step-by-step guide to running the assessment on the LMS, from the briefing to the signed Assessment Summary Record and attendance sheet."
    note="The same steps apply to physical, virtual and hybrid classes. Everything is signed digitally: there are no paper copies to hand back to staff."
    steps={STEPS}
  />
);

export default AssessmentGuidePage;
