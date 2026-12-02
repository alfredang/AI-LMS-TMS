import pool from '../db';
import { basicHash } from './basicClassCalendar';
import type { MmsCalendarReport } from './mmsCalendarService';
import { emailService } from '../services/emailService';

/** One attempted alert per stable incident. Unknown mail outcomes are never blindly resent. */
export async function alertMmsCalendar(scope: string, report: MmsCalendarReport, recipients?: string[]) {
  if (!report.errors && !report.reviews) return {status:'not_needed'};
  if (!recipients?.length) return {status:'not_configured'};
  const facts={errors:report.errors,reviews:report.reviews,reason:report.reason,details:report.reviewDetails || []};
  const hash=basicHash(facts);
  const claimed=(await pool.query("INSERT INTO mms_calendar_alert(scope,issue_hash,state) VALUES($1,$2,'uncertain') ON CONFLICT DO NOTHING RETURNING issue_hash",[scope,hash])).rowCount;
  if (!claimed) return {status:'already_recorded'};
  try {
    const sent=await emailService.sendEmail({to:recipients.join(','),subject:'MMS Calendar processing requires review',avoidDuplicateRetry:true,
      messageId:`<mms-calendar-${hash}@lms.local>`,text:`Run: ${report.id}\nErrors: ${report.errors}\nReviews: ${report.reviews}\n`
        +(report.reviewDetails || []).map(item=>`Registration item ${item.itemId}: ${item.reason}`).join('\n')});
    await pool.query('UPDATE mms_calendar_alert SET state=$3,completed_at=now() WHERE scope=$1 AND issue_hash=$2',[scope,hash,sent.success?'sent':'uncertain']);
    return {status:sent.success?'sent':'uncertain'};
  } catch { return {status:'uncertain'}; }
}
