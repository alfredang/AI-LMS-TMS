import { withAuth } from '@lib/auth/withAuth';
import { trainerEmailTemplateHandler } from '../../../lib/email/trainerEmailTemplateHandler';

/**
 * Trainer Class Confirmation email template (job auto_send_funded_class_trainer_confirmation,
 * lib/email/fundedClassEmails.ts): sent 7 days before a confirmed funded class to each trainer
 * assigned to it, after the class's trainers are pushed to TPGateway, To the trainer, Cc this
 * template's CC list. Rendered by lib/email/confirmationEmailTemplate.ts.
 */
export default withAuth(trainerEmailTemplateHandler('trainer_confirmation'), { roles: ['admin', 'trainingProvider'] });
