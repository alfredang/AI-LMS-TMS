/**
 * Where the C (Competent) ticks go on an Assessment Summary Record.
 *
 * User rule, 2026-12-20: on a signed ASR every Learning Outcome row is ticked
 * under C (Competent), in every assessment record table, with a big tick.
 *
 * The house template carries one table per assessment method:
 *
 *     Learning Outcomes | TSC Abilities and Knowledge | Please Tick | Remarks
 *                       |                             |   C  | NYC  |
 *     LO1: ...          | K1: ...                     |      |      |
 *
 * and a summary table whose last column asks for the letter instead:
 *
 *     Learning Outcomes | WA-SAQ | CS | Competence (Please Tick) C or NYC
 *
 * This module is pure geometry (no PDF library, no database): given each
 * page's text items and ruled lines it returns the C cell of every Learning
 * Outcome row. A table that runs on to the next page has no header there, so
 * the C column found on one page is carried to the rows at the top of the next.
 * A row broken over two pages is ticked once, in the part that starts with its
 * "LO1" label: when a template labels its outcomes, an unlabelled row is the
 * tail of the row before and gets no second tick.
 */

export interface CellText {
  str: string;
  x: number;
  y: number;
  width: number;
  size: number;
}

/** A ruled line of a table: vertical when x0 = x1, horizontal when y0 = y1. */
export interface RuledLine {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface CellPage {
  width: number;
  height: number;
  items: CellText[];
  lines: RuledLine[];
}

export interface CompetentCell {
  /** 0-based page index */
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /**
   * `tick`: the column is headed C, so a tick says Competent.
   * `letter`: the column is headed "C or NYC", so the letter C is written with the tick.
   */
  mark: 'tick' | 'letter';
}

const C_HEADER_RE = /^C$/;
const NYC_HEADER_RE = /^NYC$/i;
const C_OR_NYC_RE = /^C\s*(?:or|\/)\s*NYC$/i;
const LO_ROW_RE = /^(?:E?LO|LU)\s*\d+\b/i;

/** Lines are drawn half a point off the cell edge; two lines this close are the same edge. */
const EDGE = 2;
/** A row shorter than this is a spacer between the header and the first Learning Outcome. */
const MIN_ROW_HEIGHT = 18;

interface Column {
  left: number;
  right: number;
  mark: CompetentCell['mark'];
}

interface Header {
  item: CellText;
  mark: CompetentCell['mark'];
}

/** A found cell, with whether its row starts with an "LO1" label. */
type Row = CompetentCell & { labelled: boolean };

const isVertical = (l: RuledLine) => Math.abs(l.x0 - l.x1) <= EDGE && Math.abs(l.y0 - l.y1) > EDGE;
const isHorizontal = (l: RuledLine) => Math.abs(l.y0 - l.y1) <= EDGE && Math.abs(l.x0 - l.x1) > EDGE;
const lo = (a: number, b: number) => Math.min(a, b);
const hi = (a: number, b: number) => Math.max(a, b);

function findHeaders(page: CellPage): Header[] {
  const headers: Header[] = [];
  for (const it of page.items) {
    const str = it.str.trim();
    if (C_OR_NYC_RE.test(str)) {
      headers.push({ item: it, mark: 'letter' });
    } else if (C_HEADER_RE.test(str)) {
      // "C" alone is a column header only with "NYC" beside it on the same line.
      const nyc = page.items.some(o =>
        NYC_HEADER_RE.test(o.str.trim()) && Math.abs(o.y - it.y) <= 3 && o.x > it.x && o.x - it.x <= 140);
      if (nyc) headers.push({ item: it, mark: 'tick' });
    }
  }
  return headers.sort((a, b) => b.item.y - a.item.y);
}

/** The cell edges left and right of a header label: the nearest vertical lines that pass its line. */
function columnOf(page: CellPage, header: Header): Column | null {
  const { item } = header;
  const cx = item.x + item.width / 2;
  const crossing = page.lines.filter(l =>
    isVertical(l) && lo(l.y0, l.y1) <= item.y + item.size && hi(l.y0, l.y1) >= item.y - EDGE);
  const lefts = crossing.map(l => l.x0).filter(x => x < cx);
  const rights = crossing.map(l => l.x0).filter(x => x > cx);
  if (lefts.length === 0 || rights.length === 0) return null;
  return { left: Math.max(...lefts), right: Math.min(...rights), mark: header.mark };
}

/** True when a vertical line at `x` runs the whole way from `bottom` to `top`. */
function edgeCovers(page: CellPage, x: number, bottom: number, top: number): boolean {
  return page.lines.some(l =>
    isVertical(l) && Math.abs(l.x0 - x) <= EDGE && lo(l.y0, l.y1) <= bottom + EDGE && hi(l.y0, l.y1) >= top - EDGE);
}

/**
 * The column's cells between `top` and `bottom` that belong to a row with text
 * on its left (the Learning Outcome). `fromPageTop` is for a table carried over
 * from the page before: its first row must start at the page's topmost rule.
 */
function rowsOf(page: CellPage, pageIndex: number, col: Column, top: number, bottom: number, fromPageTop = false): Row[] {
  const rules = page.lines
    .filter(l => isHorizontal(l) && lo(l.x0, l.x1) <= col.left + EDGE && hi(l.x0, l.x1) >= col.right - EDGE)
    .map(l => l.y0);
  const ys = [...new Set(rules.map(y => Math.round(y * 2) / 2))].sort((a, b) => b - a);
  if (fromPageTop) {
    const topmost = Math.max(...page.lines.filter(isHorizontal).map(l => l.y0), -Infinity);
    if (ys.length === 0 || Math.abs(ys[0] - topmost) > EDGE) return [];
  }

  const cells: Row[] = [];
  for (let i = 0; i + 1 < ys.length; i++) {
    const rowTop = ys[i];
    const rowBottom = ys[i + 1];
    if (rowTop > top + EDGE || rowBottom < bottom - EDGE) continue;
    if (rowTop - rowBottom < MIN_ROW_HEIGHT) continue;
    if (!edgeCovers(page, col.left, rowBottom, rowTop) || !edgeCovers(page, col.right, rowBottom, rowTop)) {
      // A carried-over table ends at its first gap; below a header a gap is only a spacer row.
      if (fromPageTop) break;
      continue;
    }
    const inRow = page.items.filter(it => it.x < col.left && it.y > rowBottom && it.y < rowTop && it.str.trim().length > 1);
    if (inRow.length === 0) continue;
    cells.push({
      page: pageIndex, x: col.left, y: rowBottom, width: col.right - col.left, height: rowTop - rowBottom, mark: col.mark,
      labelled: inRow.some(it => LO_ROW_RE.test(it.str.trim())),
    });
  }
  return cells;
}

/** With no ruled lines to go by: one cell beside each "LO1:" label under the header. */
function rowsFromLabels(page: CellPage, pageIndex: number, header: Header, bottom: number): Row[] {
  const { item } = header;
  const cx = item.x + item.width / 2;
  const size = 26;
  return page.items
    .filter(it => LO_ROW_RE.test(it.str.trim()) && it.x < item.x && it.y < item.y && it.y > bottom)
    .map(it => ({ page: pageIndex, x: cx - size / 2, y: it.y + it.size - size, width: size, height: size, mark: header.mark, labelled: true }));
}

/** The C cell of every Learning Outcome row, on every page. */
export function findCompetentCells(pages: CellPage[]): CompetentCell[] {
  const cells: Row[] = [];
  let carried: Column | null = null;

  pages.forEach((page, p) => {
    const headers = findHeaders(page);
    const firstHeaderY = headers.length ? headers[0].item.y : null;

    let continued: Row[] = [];
    if (carried) {
      // Rows above this page's first header, or the whole page when it has none.
      const bottom = firstHeaderY === null ? 0 : firstHeaderY + MIN_ROW_HEIGHT;
      continued = rowsOf(page, p, carried, page.height, bottom, true);
      cells.push(...continued);
    }

    headers.forEach((header, h) => {
      const next = headers[h + 1];
      // Stop above the next table's header row (its label sits inside that row).
      const bottom = next ? next.item.y + next.item.size + MIN_ROW_HEIGHT : 0;
      const col = columnOf(page, header);
      const found = col
        ? rowsOf(page, p, col, header.item.y, bottom)
        : rowsFromLabels(page, p, header, bottom);
      cells.push(...found);
      carried = col;
    });

    // A page with neither a header nor carried-over rows ends the table.
    if (headers.length === 0 && continued.length === 0) carried = null;
  });

  // Labelled outcomes: an unlabelled row is the tail of a row broken over two pages.
  const kept = cells.some(c => c.labelled) ? cells.filter(c => c.labelled) : cells;
  return kept.map(({ labelled: _labelled, ...cell }) => cell);
}

/** The square a tick is drawn in: big, centred in the cell, never touching its edges. */
export function tickSquare(cell: { x: number; y: number; width: number; height: number }, max = 30): { x: number; y: number; width: number; height: number } {
  const size = Math.max(12, Math.min(max, cell.width - 10, cell.height - 8));
  return { x: cell.x + (cell.width - size) / 2, y: cell.y + (cell.height - size) / 2, width: size, height: size };
}
