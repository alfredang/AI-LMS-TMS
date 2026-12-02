import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { MmsCoursewareClass } from './coursewareFeed';

export interface CoursewareDb { query(sql: string, values?: any[]): Promise<{ rows: any[] }> }
export async function ensureCoursewareSchema(db: CoursewareDb) {
    await db.query(await readFile(path.join(process.cwd(), 'database/migrations/add_mms_courseware_delivery.sql'), 'utf8'));
}
export interface DeliveryIdentity {
    providerId: string; origin: string; row: MmsCoursewareClass; person: { name: string; email: string };
    date: string; batchId: string; actor?: string;
}
export async function claimCoursewareDelivery(db: CoursewareDb, item: DeliveryIdentity): Promise<number | null> {
    // An abandoned attempt may have been accepted by Gmail; never automatically reclaim it.
    await db.query("UPDATE mms_courseware_delivery SET status='review',last_error='Delivery interrupted; check Gmail before resending.',updated_at=now() WHERE provider_id=$1 AND mms_origin=$2 AND status='sending' AND updated_at < now()-interval '15 minutes'", [item.providerId, item.origin]);
    const result = await db.query(`INSERT INTO mms_courseware_delivery
        (provider_id,mms_origin,mms_run_id,class_id,course_code,course_title,learner_email,learner_name,processing_date,batch_id,status,requested_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'sending',$11)
        ON CONFLICT(provider_id,mms_origin,mms_run_id,learner_email,purpose) DO UPDATE
        SET status='sending',attempts=mms_courseware_delivery.attempts+1,processing_date=EXCLUDED.processing_date,
            batch_id=EXCLUDED.batch_id,updated_at=now(),last_error=NULL,requested_by=EXCLUDED.requested_by
        WHERE mms_courseware_delivery.status IN ('pending','failed') AND mms_courseware_delivery.attempts<3
        RETURNING id`, [item.providerId, item.origin, item.row.run_id, item.row.class_id, item.row.course_code,
        item.row.course_title, item.person.email, item.person.name, item.date, item.batchId, item.actor || 'scheduler']);
    return result.rows[0]?.id ?? null;
}
export async function finishCoursewareDelivery(db: CoursewareDb, id: number, status: 'sent' | 'failed' | 'review' | 'skipped', messageId: string | null, error: string | null) {
    await db.query(`UPDATE mms_courseware_delivery SET status=$2,message_id=$3,last_error=$4,updated_at=now() WHERE id=$1 AND status='sending'`, [id, status, messageId, error]);
}
export function deliveryFailure(error: any): { status: 'failed' | 'review'; message: string } {
    const status = Number(error?.response?.status || error?.code);
    // Only a definite rejection permits retry; timeouts and unknown outcomes require review.
    if (Number.isInteger(status) && status >= 400 && status < 500 && status !== 408)
        return { status: 'failed', message: `Email provider rejected the request (HTTP ${status}).` };
    return { status: 'review', message: 'Email delivery outcome is uncertain; check Gmail before resending.' };
}
