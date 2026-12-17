const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const writer = 'lib/ssg/api/course-api.ts';
const endpoint = /^(?:https?:\/\/[^/]+)?\/?(?:courses\/)?courseRuns\/(?:publish|edit)(?:$|[/?])/i;
const violations = [];

function scan(file) {
  const relative = path.relative(root, file).split(path.sep).join('/');
  if (relative === writer) return;
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  function visit(node) {
    if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) &&
        endpoint.test(node.text)) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      violations.push(`${relative}:${line + 1}`);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

function walk(dir) {
  for (const child of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, child.name);
    if (child.isDirectory()) walk(file);
    else if (/\.[cm]?[jt]sx?$/.test(child.name)) scan(file);
  }
}

for (const directory of ['app', 'pages', 'src', 'lib', 'components', 'hooks', 'utils', 'layouts', 'integrations', 'scripts']) {
  const dir = path.join(root, directory);
  if (fs.existsSync(dir)) walk(dir);
}

if (violations.length) {
  console.error(`Route SSG course-run writes through ${writer}\n${violations.join('\n')}`);
  process.exitCode = 1;
}
