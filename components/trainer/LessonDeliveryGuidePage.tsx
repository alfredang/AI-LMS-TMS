import React from 'react';
import { IconName } from '../ui/Icon';
import { GuideFlow, GuideStep } from './GuideFlow';

/**
 * Trainer Guides → Physical / Virtual / Hybrid Class Guide: one class day from the morning
 * attendance to the assessment hand-off. The Assessment Guide picks up from the assessment.
 */
export type LessonDeliveryVariant = 'physical' | 'virtual' | 'hybrid';

const CAMERA_RULE = 'All online learners must keep their camera on and their face visible at all times.';

/** Attendance for one session: SSG e-attendance with Singpass, then the signed Manual Attendance. */
const attendanceSteps = (session: string, variant: LessonDeliveryVariant): GuideStep[] => {
  const online = variant === 'physical' ? '' : variant === 'virtual'
    ? ' Share the E-Attendance screen on Google Meet so online learners can scan the QR codes.'
    : ' Show the QR codes in the room and share the same screen on Google Meet for the online learners.';
  const steps: GuideStep[] = [
    {
      title: `SSG Attendance (${session}): Scan with Singpass`,
      description: `Open E-Attendance and show the SSG e-attendance QR. The trainer and every learner scan it and sign in with Singpass.${online}`,
      actor: 'both',
      icon: IconName.QrCode,
    },
    {
      title: `Sign the Manual Attendance (${session})`,
      description: 'Show the Manual Attendance QR beside the SSG QR. Each learner scans it, checks their name and signs with their finger. The trainer signs the session with "Sign as Trainer". These signatures print on the attendance sheet.',
      actor: 'both',
      icon: IconName.Edit,
    },
  ];
  if (variant !== 'physical') {
    steps.push({
      title: `Take the Class Photo (${session})`,
      description: variant === 'virtual'
        ? `Take a screenshot of the Google Meet gallery with every learner on screen and upload it to the class's assessment folder. ${CAMERA_RULE}`
        : `Take a photo of the classroom and a screenshot of the online learners on Google Meet, and upload both to the class's assessment folder. ${CAMERA_RULE}`,
      actor: 'trainer',
      icon: IconName.ClipboardCheck,
    });
  }
  return steps;
};

const buildSteps = (variant: LessonDeliveryVariant): GuideStep[] => {
  const steps: GuideStep[] = [];

  if (variant !== 'physical') {
    steps.push({
      title: 'Start the Class Google Meet',
      description: 'Join the class\'s Google Meet from the Virtual Class Link on the class page at least 15 minutes before the start. The class has one Meet link for every day. Recording starts by itself when you join; do not stop it.',
      actor: 'trainer',
      icon: IconName.Video,
      points: variant === 'hybrid'
        ? ['Set up the room camera, microphone and screen share so the online learners can see and hear the classroom.']
        : undefined,
    });
  }

  steps.push(...attendanceSteps('AM', variant));

  steps.push(
    {
      title: 'Ice Breaker and Self Introduction',
      description: variant === 'hybrid'
        ? 'Conduct an ice breaker and self introductions, taking turns between the learners in the room and those online.'
        : 'Conduct an ice breaker activity and facilitate self introductions to build rapport among learners.',
      actor: 'trainer',
      icon: IconName.Users,
    },
    {
      title: 'Follow the Lesson Plan to Deliver the Lesson',
      description: 'Follow the Lesson Plan to deliver the lesson. Always contextualise the delivery to the learners\' profile.',
      actor: 'trainer',
      icon: IconName.BookOpen,
      points: variant === 'virtual'
        ? ['Check in with the online learners often and use the chat and breakout rooms for the activities.']
        : variant === 'hybrid'
          ? ['Include the online learners in every discussion and activity, and repeat questions from the room into the microphone.']
          : undefined,
    },
  );

  steps.push(...attendanceSteps('PM', variant));

  steps.push({
    title: 'Show the Course Feedback and TRAQOM QR Codes',
    description: 'On the last day, open the "Course Feedback & TRAQOM Survey" card on the class page and show it full screen. Learners scan each QR code and complete the Course Feedback and the TRAQOM survey.',
    actor: 'trainer',
    icon: IconName.Edit,
    points: [
      'CF and TQ tick by themselves on Assessment Grading as learners complete them.',
      'TRAQOM is mandatory: learners must complete it to be Competent, and a missed survey delays the trainer payout.',
    ],
  });

  steps.push(...attendanceSteps('Assessment', variant));

  steps.push(
    {
      title: 'Give the Assessment Briefing',
      description: 'Brief the learners on the assessment: what each part covers, the time allowed, the rules, and how to download and submit it on the LMS.',
      actor: 'trainer',
      icon: IconName.Presentation,
      points: variant === 'physical'
        ? undefined
        : ['Online learners must keep their camera on and their face visible for the whole assessment.'],
    },
    {
      title: 'Learners Do the Assessment',
      description: 'Learners complete and submit the assessment on the LMS. Follow the Assessment Guide from here.',
      actor: 'learner',
      icon: IconName.Award,
    },
    {
      title: 'Grade, Sign and Check the Records',
      description: 'Follow the Assessment Guide: check the grading, sign and mark Competent, get every Assessment Summary Record signed by the learner and the trainer, then download the Assessment Summary Record and the final attendance sheet and check that both are fully signed.',
      actor: 'trainer',
      icon: IconName.CheckCircle,
    },
    {
      title: 'Class Ended',
      description: 'The class has concluded. Certificates are generated automatically for learners with at least 75% attendance.',
      actor: 'system',
      icon: IconName.Award,
    },
  );

  return steps;
};

const HEADINGS: Record<LessonDeliveryVariant, { heading: string; subheading: string; note?: string }> = {
  physical: {
    heading: 'Physical Class Guide',
    subheading: 'Step-by-step guide to running a class in the classroom, from the morning attendance to the assessment.',
  },
  virtual: {
    heading: 'Virtual Class Guide',
    subheading: 'Step-by-step guide to running a class on Google Meet, from the morning attendance to the assessment.',
    note: 'Every learner joins on Google Meet from their own device. ' + CAMERA_RULE,
  },
  hybrid: {
    heading: 'Hybrid Class Guide',
    subheading: 'Step-by-step guide to running a class with learners in the classroom and on Google Meet at the same time.',
    note: 'Every step applies to both groups: learners in the room and learners online take the same attendance, sign the same records and sit the same assessment. ' + CAMERA_RULE,
  },
};

interface LessonDeliveryGuidePageProps {
  variant?: LessonDeliveryVariant;
}

const LessonDeliveryGuidePage: React.FC<LessonDeliveryGuidePageProps> = ({ variant = 'physical' }) => {
  const { heading, subheading, note } = HEADINGS[variant];
  return <GuideFlow heading={heading} subheading={subheading} note={note} steps={buildSteps(variant)} />;
};

export default LessonDeliveryGuidePage;
