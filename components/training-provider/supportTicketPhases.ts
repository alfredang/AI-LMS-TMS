import type { FlowPhase } from './TrainingDeliveryFlowChart';

/**
 * General → Support Ticketing Agentic Flow, drawn by TrainingDeliveryFlowChart (user request, 2026-12-22:
 * an animated chart like the rest, in place of the step list). It draws what the ticket routes do:
 * pages/api/tickets/create.ts, reply.ts, update-status.ts (list.ts, detail.ts to read). Its Execution tab
 * (supportTickets in lib/sop/workflowExecutions.ts) names the same steps. Change it with the code.
 */
export const SUPPORT_TICKET_PHASES: FlowPhase[] = [
  { id: 'raise', title: 'Ticket raised', hint: 'Help & Support page', nodes: [
    { id: 't-raise', kind: 'start', who: 'Learner', title: 'User raises a new ticket', lines: [
      'Help & Support → Raise a New Ticket: subject, category and the details of the query',
      'Categories: General, Course, Payment, Technical, LMS, TMS, Courseware, Certificate, Claim, Other',
      'Any signed-in user can raise one, and the ticket is always theirs',
    ] },
    { id: 't-valid', kind: 'decision', who: 'TMS', title: 'Subject and details given?', lines: [], no: {
      title: 'Not saved', lines: ['The form asks for the subject and the details; nothing is stored'],
    } },
    { id: 't-save', kind: 'store', who: 'TMS', title: 'Ticket saved as Open', lines: [
      'A ticket number from its own sequence, e.g. TKT-000001',
      'Category General when none was picked',
    ] },
    { id: 't-mail', kind: 'step', who: 'TMS', title: 'Support is told, the user gets an acknowledgement', lines: [
      'New Support Ticket Raised: to the support email of Company Settings, else the company email',
      'Support Ticket Received: to the user who raised it',
      'An email that cannot go never stops the ticket',
    ] },
  ] },
  { id: 'answer', title: 'Support answers', hint: 'Admin → Support Tickets', nodes: [
    { id: 't-review', kind: 'step', who: 'Admin', title: 'Support staff open the ticket', lines: [
      'Admin, Training Provider and Developer see every ticket; a user sees only their own',
    ] },
    { id: 't-reply', kind: 'step', who: 'Admin', title: 'Staff reply: the ticket moves to In Progress', lines: [
      'The reply is added to the ticket\'s conversation thread',
      'An Open ticket becomes In Progress with the first staff reply',
      'Re: Support Ticket: the reply is emailed to the user',
    ] },
    { id: 't-user-reply', kind: 'step', who: 'Learner', title: 'User replies in the same thread', lines: [
      'On Help & Support, under the ticket; the status stays as it is',
      'New reply on Support Ticket: emailed to the support email',
    ] },
    { id: 't-solved', kind: 'decision', who: 'Admin', title: 'Query resolved?', lines: [], no: {
      title: 'The conversation carries on', lines: ['Staff and the user keep replying in the thread until it is'],
    } },
    { id: 't-close', kind: 'end', who: 'Admin', title: 'Staff set the status to Resolved or Closed', lines: [
      'From the status menu on the ticket (Admin, Training Provider, Developer only)',
      'No email is sent on a status change',
    ] },
  ] },
];
