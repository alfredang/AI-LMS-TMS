import pool from '../db';
import { listRunTrainers } from './signatures';

// Signatures for Manual Attendance cells nobody signed at check-in (user rule 2026-12-06, widened
// 2026-12-07): "if the learner or trainer misses the signature, get it from the ASR or the
// assessment grading section". One source of truth for the signed attendance sheet
// (lib/attendance/attendanceSheet.ts) and the E-Attendance page (/api/trainer/attendance-signature):
//
//   learner (present, no check-in signature):
//     1. their signed Assessment Summary Record for this class ('asr');
//     2. their saved learner signature, the one they sign assessments and ASRs with ('grading').
//   trainer (a held session they did not sign):
//     1. the trainer signature on this class's Assessment Summary Records ('asr');
//     2. the saved assessor signature of the class's trainer, the one Assessment Grading signs
//        with ('grading').
//
// A check-in or "Sign as Trainer" signature is never replaced. Read when needed, never copied.

export type FallbackSource = 'asr' | 'grading';
export interface FallbackSig { png: Buffer; dataUrl: string; signedAt: string | null; from: FallbackSource }
export interface FallbackTrainerSig extends FallbackSig { name: string }

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A stored `data:image/png;base64,…` signature as PNG bytes, or null. */
export function pngFromDataUrl(v: unknown): Buffer | null {
  const m = String(v ?? '').match(/^data:image\/png;base64,(.+)$/s);
  if (!m) return null;
  const b = Buffer.from(m[1].replace(/\s+/g, ''), 'base64');
  return b.length > 100 && b.subarray(0, 8).equals(PNG_MAGIC) ? b : null;
}

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const sig = (dataUrl: unknown, signedAt: unknown, from: FallbackSource): FallbackSig | null => {
  const png = pngFromDataUrl(dataUrl);
  return png ? { png, dataUrl: `data:image/png;base64,${png.toString('base64')}`, signedAt: iso(signedAt), from } : null;
};

/**
 * Fallback signatures of a class: per learner (by user id, for `learnerUserIds`) and the trainer's.
 * Each source is best effort: a missing table or column only drops that source.
 */
export async function loadFallbackSignatures(
  courseRunId: string,
  learnerUserIds: Array<string | null | undefined>,
): Promise<{ learners: Map<string, FallbackSig>; trainer: FallbackTrainerSig | null }> {
  const learners = new Map<string, FallbackSig>();
  let trainer: FallbackTrainerSig | null = null;
  const ids = Array.from(new Set(learnerUserIds.filter((x): x is string => !!x)));

  // 1. The class's Assessment Summary Records.
  try {
    const r = await pool.query(
      `SELECT learner_user_id, learner_signature_png, learner_signed_at, trainer_name, trainer_signature_png, trainer_signed_at
         FROM assessment_summary_record
        WHERE course_run_id = $1
        ORDER BY trainer_signed_at DESC NULLS LAST`,
      [courseRunId]
    );
    for (const row of r.rows) {
      if (row.learner_user_id && row.learner_signed_at && !learners.has(row.learner_user_id)) {
        const s = sig(row.learner_signature_png, row.learner_signed_at, 'asr');
        if (s) learners.set(row.learner_user_id, s);
      }
      if (!trainer && row.trainer_signed_at) {
        const s = sig(row.trainer_signature_png, row.trainer_signed_at, 'asr');
        if (s) trainer = { ...s, name: String(row.trainer_name || '').trim() };
      }
    }
  } catch (e: any) {
    console.warn('[attendance signatures] ASR signatures unavailable:', e?.message);
  }

  // 2. Saved signatures from assessment grading, for whoever the ASRs did not cover.
  const missing = ids.filter(id => !learners.has(id));
  if (missing.length) {
    try {
      const r = await pool.query(
        `SELECT user_id, signature_png, updated_at FROM learner_signature
          WHERE user_id = ANY($1::uuid[]) AND signature_png IS NOT NULL`,
        [missing]
      );
      for (const row of r.rows) {
        const s = sig(row.signature_png, row.updated_at, 'grading');
        if (s) learners.set(row.user_id, s);
      }
    } catch (e: any) {
      console.warn('[attendance signatures] saved learner signatures unavailable:', e?.message);
    }
  }
  if (!trainer) {
    try {
      const trainerIds = (await listRunTrainers(courseRunId)).map(t => t.userId).filter((x): x is string => !!x);
      if (trainerIds.length) {
        const r = await pool.query(
          `SELECT ts.assessor_name, ts.signature_png, ts.updated_at, au.full_name
             FROM trainer_assessor_signature ts JOIN app_user au ON au.id = ts.user_id
            WHERE ts.user_id = ANY($1::uuid[]) AND ts.signature_png IS NOT NULL
            ORDER BY array_position($1::uuid[], ts.user_id)
            LIMIT 1`,
          [trainerIds]
        );
        const row = r.rows[0];
        const s = row ? sig(row.signature_png, row.updated_at, 'grading') : null;
        if (s) trainer = { ...s, name: String(row.assessor_name || row.full_name || '').trim() };
      }
    } catch (e: any) {
      console.warn('[attendance signatures] saved assessor signature unavailable:', e?.message);
    }
  }
  return { learners, trainer };
}
