import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';

import { findCompetentCells, tickSquare, type CellPage, type CellText, type RuledLine } from '../lib/assessment/summaryRecordCompetentCells';
import { inspectCompetentCells, stampSummaryRecord } from '../lib/assessment/summaryRecordStamp';

// User rule, 2026-12-20: a signed ASR ticks C (Competent) on every Learning
// Outcome row of every assessment record table.

const text = (str: string, x: number, y: number): CellText => ({ str, x, y, width: str.length * 5.5, size: 11 });
const v = (x: number, y0: number, y1: number): RuledLine => ({ x0: x, y0, x1: x, y1 });
const h = (y: number, x0 = 54, x1 = 741): RuledLine => ({ x0, y0: y, x1, y1: y });

/** Page 1 of the house template (positions from run 1324010's ASR): header, spacer row, LO1 to LO3. */
function recordPage(): CellPage {
  return {
    width: 842,
    height: 596,
    items: [
      text('Learning Outcomes', 115, 449), text('Please Tick', 513, 458.5), text('Remarks', 640, 449),
      text('C', 517.7, 441.6), text('NYC', 552.8, 441.6),
      text('LO1: Implement generative AI models using', 59.3, 411.7), text('K1: Probability theory', 300, 411.7),
      text('LO2: Apply deep learning concepts and', 59.3, 284.5),
      text('LO3: Identify model training requirements and', 59.3, 182.6),
      text('C: Competent; NYC: Not Yet Competent', 54, 60),
    ],
    lines: [
      v(54.5, 79, 470), v(740.5, 79, 470),
      v(294.5, 436, 470), v(294.5, 79, 423),
      v(500.5, 436, 470), v(500.5, 79, 423),
      v(543.5, 436, 456), v(543.5, 79, 423),
      v(585.5, 436, 470), v(585.5, 79, 423),
      h(469.5), h(455.5, 500, 586), h(436.5), h(423.5), h(296.5), h(194.5), h(79.5),
    ],
  };
}

/** The next page: LO4 with no header above it, then a second table with its own header. */
function continuedPage(): CellPage {
  return {
    width: 842,
    height: 596,
    items: [
      text('LO4: Train and refine generative models by', 59.3, 512.9),
      text('1.2. Assessment Record for Case Study', 54, 411),
      text('Please Tick', 513, 383.8), text('C', 517.7, 367.3), text('NYC', 552.8, 367.3),
      text('LO1: Implement generative AI models using', 59.3, 338.5),
      text('LO2: Apply deep learning concepts and', 59.3, 261.9),
    ],
    lines: [
      v(500.5, 472, 524), v(543.5, 472, 524), h(523.5), h(472.5),
      v(500.5, 363, 396), v(500.5, 81, 350), v(543.5, 363, 381), v(543.5, 81, 350),
      h(396.5), h(380.5, 500, 586), h(363.5), h(349.5), h(272.5), h(183.5),
    ],
  };
}

test('every Learning Outcome row gets one C cell, in the C column, not the NYC one', () => {
  const cells = findCompetentCells([recordPage()]);
  assert.equal(cells.length, 3);
  for (const c of cells) {
    assert.equal(c.mark, 'tick');
    assert.equal(c.x, 500.5);
    assert.equal(c.width, 43);
    assert.equal(c.page, 0);
  }
  assert.deepEqual(cells.map(c => [c.y, c.y + c.height]), [[296.5, 423.5], [194.5, 296.5], [79.5, 194.5]]);
});

test('the header row and the empty spacer row under it are never ticked', () => {
  const cells = findCompetentCells([recordPage()]);
  assert.ok(cells.every(c => c.y + c.height <= 423.5), 'no cell above the first Learning Outcome');
});

test('a table that runs on to the next page is ticked there too, and the next table starts from its own header', () => {
  const cells = findCompetentCells([recordPage(), continuedPage()]);
  const second = cells.filter(c => c.page === 1);
  assert.deepEqual(second.map(c => [c.y, c.y + c.height]), [[472.5, 523.5], [272.5, 349.5], [183.5, 272.5]]);
  assert.equal(cells.length, 6);
});

test('rows at the top of a page are not ticked when no table was carried over', () => {
  const cells = findCompetentCells([continuedPage()]);
  assert.deepEqual(cells.map(c => c.y), [272.5, 183.5]);
});

test('the tail of a row broken over two pages gets no second tick', () => {
  const tail: CellPage = {
    width: 842,
    height: 596,
    // The top row carries only the rest of LO3's wording; LO4 follows.
    items: [text('benchmarks and metrics.', 59.3, 512.9), text('LO4: Train and refine generative models', 59.3, 440)],
    lines: [v(500.5, 400, 524), v(543.5, 400, 524), h(523.5), h(472.5), h(400.5)],
  };
  const cells = findCompetentCells([recordPage(), tail]).filter(c => c.page === 1);
  assert.deepEqual(cells.map(c => [c.y, c.y + c.height]), [[400.5, 472.5]]);
});

test('the summary table, headed "C or NYC", is marked with the letter C', () => {
  const page: CellPage = {
    width: 842,
    height: 596,
    items: [
      text('Learning Outcomes', 214, 461.7), text('WA-SAQ', 507, 461.7), text('CS', 626, 461.7),
      text('(Please Tick)', 708.8, 464.7), text('C or NYC', 716.5, 446.1),
      text('LO1: Implement generative AI models', 59.3, 407.8), text('√', 526.9, 402.3),
      text('LO2: Apply deep learning concepts', 59.3, 369.1),
      text('C:', 144.6, 204.5), text('Competent,', 157.9, 204.5), text('NYC:', 212.3, 204.5),
    ],
    lines: [
      v(54.5, 226, 499), v(795.5, 226, 499),
      v(477.5, 433, 499), v(477.5, 226, 419), v(582.5, 433, 499), v(582.5, 226, 419),
      v(686.5, 433, 499), v(686.5, 226, 419),
      h(498.5, 54, 795), h(433.5, 54, 795), h(418.5, 54, 795), h(380.5, 54, 795), h(328.5, 54, 795),
    ],
  };
  const cells = findCompetentCells([page]);
  assert.deepEqual(cells.map(c => c.mark), ['letter', 'letter']);
  assert.ok(cells.every(c => c.x === 686.5 && c.width === 109));
});

test('"C" in a legend or on its own is not a column header', () => {
  const page = recordPage();
  page.items = page.items.filter(it => it.str !== 'NYC');
  assert.deepEqual(findCompetentCells([page]), []);
});

test('with no ruled lines the tick goes beside each LO label, under the C header', () => {
  const page = recordPage();
  page.lines = [];
  const cells = findCompetentCells([page]);
  assert.equal(cells.length, 3);
  const cx = 517.7 + 5.5 / 2;
  for (const c of cells) assert.ok(Math.abs(c.x + c.width / 2 - cx) < 0.01);
});

test('the tick is big, centred and inside its cell', () => {
  const cell = { x: 500.5, y: 296.5, width: 43, height: 127 };
  const sq = tickSquare(cell);
  assert.equal(sq.width, 30);
  assert.equal(sq.x + sq.width / 2, cell.x + cell.width / 2);
  assert.equal(sq.y + sq.height / 2, cell.y + cell.height / 2);
  const narrow = tickSquare({ x: 0, y: 0, width: 30, height: 20 });
  assert.ok(narrow.width <= 20 && narrow.x >= 0 && narrow.y >= 0);
});

// ── through a real PDF ────────────────────────────────────────────────────────

async function asrPdf(): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const draw = (cp: CellPage) => {
    const page = pdf.addPage([cp.width, cp.height]);
    for (const it of cp.items) page.drawText(it.str.replace('√', 'v'), { x: it.x, y: it.y, size: it.size, font });
    for (const l of cp.lines) page.drawLine({ start: { x: l.x0, y: l.y0 }, end: { x: l.x1, y: l.y1 }, thickness: 1 });
    return page;
  };
  draw(recordPage());
  draw(continuedPage());
  const last = pdf.addPage([842, 596]);
  const t = (s: string, x: number, y: number) => last.drawText(s, { x, y, size: 11, font });
  t('This candidate has been assessed as', 54, 513.7);
  t('COMPETENT', 90, 475.7); t('NOT YET COMPETENT', 90.6, 450.4);
  t('Candidate Name (As in NRIC)', 65.5, 413.8); t('Assessor Name', 466.7, 413.8);
  t('NRIC (Last 3 digits & alphabet)', 63.4, 379.3); t('NRIC (Last 3 digits & alphabet)', 429.7, 379.3);
  t('Candidate Signature', 89, 344.8); t('Assessor Signature', 457.8, 344.8);
  t('Date:', 126, 312.6); t('Date:', 492.4, 312.6);
  t('By signing, the candidate is agreeing to accept the assessment', 59.3, 284.9);
  t('By signing, the assessor is agreeing to have duly assessed the', 423.8, 284.9);
  return Buffer.from(await pdf.save());
}

test('stampSummaryRecord reads the table rules from the PDF and ticks every Learning Outcome row', async () => {
  const template = await asrPdf();
  const cells = await inspectCompetentCells(template);
  assert.equal(cells.length, 6);
  assert.deepEqual(cells.map(c => c.page), [0, 0, 0, 1, 1, 1]);

  const stamped = await stampSummaryRecord(template, { outcome: 'competent' });
  assert.equal(stamped.tableNotFound, false);
  assert.equal(stamped.outcomeRowsTicked, 6);
  assert.equal(stamped.outcomeTicked, 'competent');
  assert.notEqual(stamped.buffer.length, template.length);
});

test('stampSummaryRecord ticks no Learning Outcome row when no outcome is asked for', async () => {
  const stamped = await stampSummaryRecord(await asrPdf(), {});
  assert.equal(stamped.outcomeRowsTicked, 0);
});
