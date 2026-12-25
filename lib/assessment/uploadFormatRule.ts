/**
 * Which file formats a learner may upload for an assessment (user request, 2026-12-25).
 *
 * Each course has its own list, ticked in the course editor (Course Settings → Assessment Upload
 * Formats). The standard formats are docx, pages and pdf. A course whose list was never saved gets
 * the standard ones plus what its title says it needs: mp4 for a video course, mp3 for music, images
 * for graphics, pptx and xlsx for infographics or Microsoft, and other files for coding, Autodesk and
 * Sketchbook / SketchUp (user rules, 2026-12-25; `suggestedFormats`). A new course is
 * covered the same way, and a saved list always wins. "Other files" takes any file type
 * (Revit, notebooks, ZIP, screenshots ...), never a program.
 *
 * This says only what may be uploaded. What the assessor signs is assessmentDocumentRule.ts: a video,
 * audio, image, slide or other file is extra evidence, never graded or signed, and never holds back AS.
 *
 * Pure, no imports: used by the pages, the API routes and the tests.
 */

export interface UploadFormat {
  key: string;
  /** What the tick box and the upload box say. */
  label: string;
  extensions: string[];
}

/** One entry per tick box, in the order shown. */
export const UPLOAD_FORMATS: UploadFormat[] = [
  { key: 'docx', label: '.docx', extensions: ['docx'] },
  { key: 'pages', label: '.pages', extensions: ['pages'] },
  { key: 'pdf', label: '.pdf', extensions: ['pdf'] },
  { key: 'pptx', label: '.pptx', extensions: ['pptx'] },
  { key: 'xlsx', label: '.xlsx', extensions: ['xlsx'] },
  { key: 'image', label: '.jpg, .jpeg, .png, .gif', extensions: ['jpg', 'jpeg', 'png', 'gif'] },
  { key: 'mp3', label: '.mp3', extensions: ['mp3'] },
  { key: 'mp4', label: '.mp4', extensions: ['mp4'] },
  { key: 'other', label: 'Other files (any type: CAD, notebooks, .zip, .mov …)', extensions: [] },
];

/** Programs and installers: never a learner's work, refused even with Other files ticked. */
const PROGRAMS = ['exe', 'msi', 'bat', 'cmd', 'com', 'scr', 'dmg', 'pkg', 'apk'];

export const STANDARD_FORMATS = ['docx', 'pages', 'pdf'];

const VIDEO = /video|micro drama|\bfilms?\b|premiere pro|after effects|visual effects/i;
const MUSIC = /music|\bsongs?\b|\baudio\b|podcast/i;
// "Infographics" is not a graphics course here: it has its own formats below.
const GRAPHICS = /\bgraphics?\b(?! database)|photo|illustrator|indesign|canva|digital art|image (generation|editing|creation)/i;
const OFFICE = /infographic|microsoft|micosoft|\bcopilot\b|\bazure\b|\bexcel\b|power ?point|power (bi|apps?|automate|platform|query|pivot)\b|sharepoint/i;
// Coding: the learner's work is code, a notebook, a project ZIP. Not "Linear Programming" (a method).
const CODING = /\bcod(e|ing)\b|(?<!linear )programming|python|\bsql\b|software|full stack|\bapis?\b|web3?\b[^,]*\bapps?\b|apps? development|game development|smart contract|(machine|deep|reinforcement) learning|computer vision|\bwith r\b|^r fundamental|\barduino\b|raspberry pi|robot operating|\biot\b|scripting|github|docker|kubernetes|devops|\bcodex\b|agent (framework|sdk|adk|development kit)|agents? adk|autogen|crewai|langflow|model development/i;
const AUTODESK = /autodesk|autocad|\brevit\b|\bbim\b|civil 3d|3ds max|\binventor\b|fusion 360|\bmaya\b/i;
// "Creative Digital Art and Design" is the course taught on Sketchbook; its title does not say so.
const SKETCH = /sketch ?(book|up)|digital art/i;

/** Always in the order of the tick boxes, unknown keys dropped. */
const ordered = (keys: string[]): string[] => UPLOAD_FORMATS.map(f => f.key).filter(k => keys.includes(k));

/** The formats a course starts with: the standard ones plus what its title says it needs. */
export function suggestedFormats(title: string | null | undefined): string[] {
  const t = title || '';
  const keys = [...STANDARD_FORMATS];
  if (VIDEO.test(t)) keys.push('mp4');
  if (MUSIC.test(t)) keys.push('mp3');
  if (GRAPHICS.test(t)) keys.push('image');
  if (OFFICE.test(t)) keys.push('pptx', 'xlsx');
  if (CODING.test(t) || AUTODESK.test(t) || SKETCH.test(t)) keys.push('other');
  return ordered(keys);
}

/** The course's formats: the saved list, else the suggested one. */
export function courseFormats(saved: unknown, title: string | null | undefined): string[] {
  const keys = Array.isArray(saved) ? ordered(saved.filter((k): k is string => typeof k === 'string')) : [];
  return keys.length ? keys : suggestedFormats(title);
}

/** Checks a list sent by the editor. At least one graded format, so a paper can always be submitted. */
export function validateFormats(input: unknown): { ok: true; formats: string[] } | { ok: false; error: string } {
  if (!Array.isArray(input) || input.some(k => !UPLOAD_FORMATS.some(f => f.key === k))) {
    return { ok: false, error: 'Unknown file format' };
  }
  if (!input.some(k => STANDARD_FORMATS.includes(k))) {
    return { ok: false, error: 'Tick at least one of .docx, .pages or .pdf: assessors grade only these.' };
  }
  return { ok: true, formats: ordered(input) };
}

const extensionsOf = (formats: string[]): string[] =>
  UPLOAD_FORMATS.filter(f => formats.includes(f.key)).flatMap(f => f.extensions);

/** ".docx, .pages, .pdf, .mp4", then "other work files" when the course takes them. */
export const formatList = (formats: string[]): string =>
  [...extensionsOf(formats).map(e => `.${e}`), ...(formats.includes('other') ? ['other work files'] : [])].join(', ');

/** For a file input's `accept`. Undefined (any file) when the course takes other files. */
export const formatAccept = (formats: string[]): string | undefined =>
  formats.includes('other') ? undefined : extensionsOf(formats).map(e => `.${e}`).join(',');

export function isAllowedUpload(fileName: string | null | undefined, formats: string[]): boolean {
  const name = (fileName || '').trim();
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? '';
  if (extensionsOf(formats).includes(ext)) return true;
  return !!name && formats.includes('other') && !PROGRAMS.includes(ext);
}

/** What the learner is told about a file that is not allowed. */
export const formatError = (fileNames: string[], formats: string[]): string =>
  `${fileNames.map(n => `"${n}"`).join(', ')} cannot be uploaded for this course. Allowed formats: ${formatList(formats)}.`;

const EVIDENCE_WORDS: Record<string, string> = {
  pptx: 'slides (.pptx)', xlsx: 'spreadsheets (.xlsx)', image: 'images (.jpg, .jpeg, .png, .gif)', mp3: 'audio (.mp3)', mp4: 'video (.mp4)',
  other: 'other work files',
};
/** "... You can also add video (.mp4) as extra evidence of your work." Empty when the course takes only the standard formats. */
export function evidenceHint(formats: string[]): string {
  const words = formats.map(k => EVIDENCE_WORDS[k]).filter(Boolean);
  if (!words.length) return '';
  const list = words.length === 1 ? words[0] : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
  return `Your assessment paper must be .docx, .pages or .pdf. You can also add ${list} as extra evidence of your work.`;
}
