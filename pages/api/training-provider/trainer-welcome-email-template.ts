import { withAuth } from '@lib/auth/withAuth';
import { trainerEmailTemplateHandler } from '../../../lib/email/trainerEmailTemplateHandler';

/**
 * Trainer Welcome to TIA TMS email template (job auto_send_funded_class_trainer_welcome,
 * lib/email/fundedClassEmails.ts): sent to each trainer assigned to a confirmed funded class,
 * To the trainer, Cc this template's CC list. Rendered by lib/email/confirmationEmailTemplate.ts.
 */
export default withAuth(trainerEmailTemplateHandler('trainer_welcome'), { roles: ['admin', 'trainingProvider'] });
