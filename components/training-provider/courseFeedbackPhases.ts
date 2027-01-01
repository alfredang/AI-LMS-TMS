import type { FlowPhase } from './TrainingDeliveryFlowChart';

/**
 * Class Delivery → Course Feedback Agentic Flow, drawn by TrainingDeliveryFlowChart (user request, 2026-12-30:
 * "add the course feedback workflows and execution to the agentic workflows; trigger to ai-mms on the course
 * feedback and add the course review to the storefront for those 3 stars and above; send the course evaluation
 * email to trainers at 7:30pm"). It draws pages/api/feedback-form/submit.ts, pages/api/mobile/feedback.ts,
 * lib/feedback/storefrontReview.ts (rule: storefrontReviewRule.ts) and job auto_send_class_evaluation. Its
 * Execution tab (courseFeedback in lib/sop/workflowExecutions.ts) names the same steps. Change it with the code.
 */
export const COURSE_FEEDBACK_PHASES: FlowPhase[] = [
  { id: 'feedback', title: 'Course Feedback', hint: 'Before the assessment', nodes: [
    { id: 'f-start', kind: 'start', who: 'Learner', title: 'Learner submits the Course Feedback', opens: { id: 'lesson-delivery', label: 'Open Delivery and Assessment Agentic Flow' }, lines: [
      'From the class\'s Course Feedback QR code or link (no sign-in), or in the mobile app',
      'Three star ratings (course, trainer, training environment) and a written comment',
    ] },
    { id: 'f-save', kind: 'store', who: 'TMS', title: 'Saved for the class and tied to the learner', lines: [
      'The CF tick on the grading roster follows from it',
      'The learner sees Thank you at once: nothing below makes them wait',
    ] },
  ] },
  { id: 'review', title: 'Course review on the website', hint: 'At once, for each response', nodes: [
    { id: 'f-once', kind: 'decision', who: 'TMS', title: 'First feedback of this learner for the class?', lines: [], no: {
      title: 'No second review', lines: ['One review per learner per class; the later response still goes to the trainer'] } },
    { id: 'f-send', kind: 'step', who: 'Website', title: 'The TMS sends it to the website (ai-mms)', lines: [
      'The moment it is submitted: the star ratings, the comment and the learner\'s name',
      'Matched to the course page by the current course code',
    ] },
    { id: 'f-sent', kind: 'decision', who: 'TMS', title: 'Website received it?', lines: [], no: {
      title: 'Sent again at 7:30 PM', lines: [
        'Every evening until the website takes it; never twice',
        'If it fails there too, the workflow shows Stopped',
      ] } },
    { id: 'f-rating', kind: 'decision', who: 'Website', title: 'Average 3 stars or more?', lines: [], no: {
      title: 'Held as Pending, not shown', lines: ['It waits on the website in Course Reviews → All Reviews, where staff can approve or reject it', 'The trainer still gets the feedback in the Class Evaluation email'] } },
    { id: 'f-live', kind: 'step', who: 'Website', title: 'Course review published on the course page', lines: [
      'Shown at once with its stars and comment',
    ] },
  ] },
  { id: 'evaluation', title: 'Class Evaluation to the trainer', hint: 'Every day at 7:30 PM', nodes: [
    { id: 'f-evaluation', kind: 'end', who: 'Trainer', title: 'Call the Class Evaluation Subflow', opens: { id: 'class-evaluation', label: 'Open the Class Evaluation Subflow' }, lines: [
      '7:30 PM on the class\'s last day: one email with every learner\'s ratings and comments, no names',
      'To the class trainer(s), Cc the CC Recipients of the job in Scheduler; every rating is included, low ones too',
      'Feedback given later goes with the next 7:30 PM email, up to 14 days after the class ended',
    ] },
  ] },
];
