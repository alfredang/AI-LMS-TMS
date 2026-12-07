import assert from 'node:assert/strict';
import test from 'node:test';
import {
  missingTrainerSeqNos,
  ssgErrorText,
  ssecEqaFromEducation,
  ssgIdType,
  editRunTrainersWithAutoAdd,
} from '../lib/ssg/tpProfileAutoAdd';
import { classifySsgError } from '../pages/api/external/sync-trainer-to-tpg';
import { TrainerType } from '../lib/ssg/models/course-runs';

// The two replies SSG gave on 2026-12-08 (runs 1362797 and 1414798).
const NOT_IN_PROFILE = {
  code: '400',
  message: 'Invalid input parameter(s).',
  details: [{ field: 'CourseRun_1362797 Trainer_SeqNo_1:Existing_Trainer_NotFound', message: 'This trainer does not exists in the TP Profile.' }],
};
const OLD_COURSE_CODE = {
  code: '400',
  message: 'Invalid input parameter(s).',
  details: [{ field: 'CourseReferenceNumber', message: 'CourseRunId is unmatched with courseRefNo.' }],
};

test('reads the missing trainer position from SSG details', () => {
  assert.deepEqual(missingTrainerSeqNos(NOT_IN_PROFILE), [1]);
  assert.deepEqual(
    missingTrainerSeqNos({ details: [{ field: 'CourseRun_1 Trainer_SeqNo_2:Existing_Trainer_NotFound' }, { field: 'CourseRun_1 Trainer_SeqNo_3:Existing_Trainer_NotFound' }] }),
    [2, 3]
  );
  assert.deepEqual(missingTrainerSeqNos(OLD_COURSE_CODE), []);
  assert.deepEqual(missingTrainerSeqNos({ message: 'Invalid input parameter(s).' }), []);
});

test('classification uses the details, not the generic message', () => {
  assert.equal(classifySsgError(ssgErrorText(NOT_IN_PROFILE), 400), 'no_tpg_profile');
  assert.equal(classifySsgError(ssgErrorText(OLD_COURSE_CODE), 400), 'course_code_mismatch');
});

test('education text maps to an SSEC-EQA code', () => {
  assert.equal(ssecEqaFromEducation('PhD in Computer Science'), '92');
  assert.equal(ssecEqaFromEducation('Master of Business Administration'), '81');
  assert.equal(ssecEqaFromEducation('Bachelor of Science (Cyber Forensics), Murdoch University'), '71');
  assert.equal(ssecEqaFromEducation('Diploma in ICT, Singapore Polytechnic'), '51');
  assert.equal(ssecEqaFromEducation('Diploma in Marketing, SIM'), '62');
  assert.equal(ssecEqaFromEducation('ACTA'), null);
});

test('ID type follows the ID number and nationality', () => {
  assert.equal(ssgIdType('S1234567A', 'Singaporean'), 'SP');
  assert.equal(ssgIdType('S1234567A', 'Singapore PR'), 'SB');
  assert.equal(ssgIdType('G1234567X', null), 'SO');
  assert.equal(ssgIdType('A1234567', null), 'OT');
});

test('a push SSG accepts, or rejects for another reason, is sent once', async () => {
  const trainers = [{ trainerTypeCode: TrainerType.EXISTING, trainerTypeDescription: 'Existing', trainerIdNumber: 'S0000000A' }];
  for (const reply of [{ status: 200, error: {} }, { status: 400, error: OLD_COURSE_CODE }]) {
    let calls = 0;
    const api = { editCourseRunTrainerOnly: async () => { calls++; return reply; } };
    const out = await editRunTrainersWithAutoAdd(api, { ssgRunId: '1', courseReferenceNumber: 'TGS-1', trainers, courseRunUuid: 'x' });
    assert.equal(calls, 1);
    assert.deepEqual(out.addedToTpProfile, []);
    assert.equal(out.editRes, reply);
  }
});
