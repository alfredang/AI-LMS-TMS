#!/usr/bin/env node
/**
 * Guardrail: every pages/api route says who may call it. A route must be one of
 *   - withAuth(handler, { roles: [...] }) and/or { self: 'field' } (lib/auth/withAuth.ts)
 *   - withServiceAuth(handler), for machines with the API key
 *   - its own check: a call to requireRole / getAuthedUser / isServiceRequest, or, under
 *     external/, a comparison with the API key
 *   - on ANY_SIGNED_IN below: withAuth(handler) without a role, reviewed, with the reason
 *   - on PUBLIC below: no sign-in at all, reviewed, with the reason
 * A bare withAuth(handler) lets every learner call the route, so it fails unless listed.
 * tests/every-route-needs-sign-in.test.ts also calls every route without a sign-in.
 *
 * Run: node scripts/check-api-auth.js   (exits 1 on violations; part of lint and build)
 */
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const API = path.join(__dirname, '..', 'pages', 'api');

// Routes that are public BY DESIGN. Adding to this list is a security
// decision — justify it in the PR.
const PUBLIC = new Set([
  'mobile/auth.ts', // Public OTP entry point: registered learner/trainer only, DB rate limits and single-use codes.
  'mobile/login.ts', // Public password sign-in for the apps: existing learner/trainer accounts only, DB rate limits.
  'mobile/google-start.ts', // Admin Google sign-in for the apps: only stores a state bound to the app's challenge and redirects to Google.
  'mobile/google-exchange.ts', // Single-use 2-minute code + PKCE-style verifier, allow-listed admin emails only, IP rate limit.
  'internal/trainer-payouts.ts', // Server-to-server bridge for the storefront; requires the MOBILE_BRIDGE_SECRET header (timing-safe).
  'internal/class-feedback.ts', // Server-to-server bridge for the storefront; requires the MOBILE_BRIDGE_SECRET header (timing-safe), non-WSQ handover classes only.
  'health.ts', // liveness probe (no data)
  'app-version.ts',
  'favicon.png.ts',
  'auth/login.ts',
  'auth/send-otp.ts',
  // Native Android OTP endpoints implement rate limits and restrict existing mobile roles.
  'android/send-otp.ts',
  'android/login.ts',
  'auth/forgot-password.ts',
  'auth/google-start.ts', // staff Google sign-in: stores a single-use state tied to this browser's cookie, rate limited, redirects to Google
  'auth/google-exchange.ts', // single-use, 2 minutes, only the browser that signed in with Google (HttpOnly cookie); active staff accounts only
  'auth/passkey-options.ts', // starts a passkey sign-in: stores a single-use challenge, names no account, rate limited
  'auth/passkey-login.ts', // signature checked against the stored public key, this site's address and the single-use challenge; active accounts only
  'auth/self-register.ts', // login-screen learner self-enrolment: rate limited, live runs only, OTP-only new accounts
  'auth/verify.ts', // validates the presented token itself
  'auth/logout.ts', // revokes the presented token itself
  'auth/oauth-sync.ts', // service-key gated inside the handler
  'training-provider/info.ts', // login-page branding
  'training-provider/ssg-default-app.ts', // login-page config
  'training-provider/send-feedback.ts', // feedback widget on login screen
  'quickbooks/oauth/callback.ts', // OAuth redirect target (Intuit)
  'integrations/zoom/oauth/callback.ts', // OAuth redirect target (Zoom)
  'integrations/google/oauth-callback.ts', // OAuth redirect target (Google); single-use state nonce
  'files/download.ts', // <a>/<img> asset serving; containment-checked
  'uploads/[...path].ts', // <img> asset serving; containment-checked
  'download/[...path].ts', // <a>/<img> asset serving; containment-checked
  'webhooks/[token].ts', // authenticates via unguessable endpoint_token
  'feedback-form/submit.ts', // public /feedback/[runId] page
  'feedback-form/template.ts', // public /feedback/[runId] page
]);
const PUBLIC_PREFIXES = ['public/'];

/**
 * Any signed-in person may call these. Each one was read (26 Dec 2026): it acts on the caller's own
 * account, or checks the class or the record itself, or answers with nothing personal. Adding a
 * route here is a security decision: give the reason. Prefer { roles } or { self }.
 */
const ANY_SIGNED_IN = {
  'profile/passkeys.ts': 'own passkeys only; adding one needs a sign-in of the last 15 minutes',
  'admin/supporting-documents-zip.ts': 'submissionReviewAccess: staff roles and Finance / Operations team members',
  'admin/update-profile.ts': 'accountAccess: own account, or an administrator',
  'ai/chat.ts': 'assistant for every role; server-side key, per-account limit',
  'ai/generate.ts': 'writing tools for every role; server-side key, per-account limit',
  'assessments/sign-on-phone.ts': 'link for the caller\'s own signature; class signing needs the class trainer',
  'assessments/submit-link.ts': 'own submissions, or staff and the class trainer',
  'auth/update-password.ts': 'own password with the current one, or an administrator',
  'calendar/class-info.ts': 'class trainer, class member or staff; a member sees no learner list',
  'calendar/my-events.ts': 'always the caller\'s own calendar',
  'certificates/verify-drive.ts': 'says whether a certificate file still exists; no content',
  'course/announcements.ts': 'reading a class\'s posts; deleting needs the class trainer or staff',
  'courses/quiz-attempts.ts': 'own attempts, or teaching staff',
  'courses/quiz-ticket.ts': 'ticket for the caller only',
  'courses/quiz.ts': 'a quiz without its answers; the answers need teaching staff',
  'courses/submit-quiz.ts': 'own attempt, or teaching staff',
  'courses/trainer-detail.ts': 'requireSelfTrainer',
  'courses/trainer-search.ts': 'requireSelfTrainer',
  'google-drive/image.ts': 'profile photos and pictures shared by link only',
  'learner/browse-courses.ts': 'course catalogue and the caller\'s own favourites',
  'learner/certificates.ts': 'own certificates, or staff',
  'learner/signature.ts': 'always the caller\'s own signature',
  'profile-new.ts': 'accountAccess: own account, or an administrator',
  'profile-update.ts': 'accountAccess: own account, or an administrator',
  'profile/developer.ts': 'requireAccountAccess',
  'profile/multi-role.ts': 'requireAccountAccess',
  'profile/theme.ts': 'always the caller\'s own setting',
  'profile/trainer.ts': 'requireAccountAccess',
  'profile/update-developer.ts': 'accountAccess: own account, or an administrator',
  'profile/update-trainer.ts': 'accountAccess: own account, or an administrator',
  'submissions/index.ts': 'own submissions, or staff',
  'submissions/submit.ts': 'own submission, or staff and the class trainer',
  'tickets/create.ts': 'always as the caller',
  'tickets/detail.ts': 'own ticket, or support staff',
  'tickets/list.ts': 'own tickets, or support staff',
  'tickets/reply.ts': 'own ticket, or support staff',
  'upload/admin-file.ts': 'profile photo upload; only the caller\'s own old photo is removed',
  'upload/delete-file.ts': 'only files the caller\'s own profile names, or staff (removeUpload)',
  'upload/developer-file.ts': 'profile upload; only the caller\'s own old file is removed',
  'upload/file.ts': 'stores one submission file; nothing is read or removed',
  'upload/google-drive.ts': 'assessment upload; a learner\'s file goes to their own folder (learnerFolderName)',
  'upload/learner-file.ts': 'profile upload; only the caller\'s own old file is removed',
  'upload/profile-picture-drive.ts': 'stores a profile photo (photo formats only)',
  'upload/profile-picture-from-url.ts': 'stores a profile photo from a public web address',
  'upload/trainer-file.ts': 'profile upload; only the caller\'s own old file is removed',
  'upload/verify-drive.ts': 'says whether an upload arrived; the file list needs the class trainer or staff',
};

const OWN_CHECKS = new Set(['requireRole', 'getAuthedUser', 'isServiceRequest']);

/** What the source of a route says about its callers. `rel` is its path below pages/api. */
function checkRoute(rel, src) {
  if (PUBLIC.has(rel) || PUBLIC_PREFIXES.some((p) => rel.startsWith(p))) return null;
  const source = ts.createSourceFile(rel, src, ts.ScriptTarget.Latest, true);
  let guarded = false;
  let bare = false;
  let reExport = null;
  const visit = (node) => {
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && node.exportClause && ts.isNamedExports(node.exportClause)
      && node.exportClause.elements.some((e) => e.name.text === 'default')) reExport = node.moduleSpecifier.text;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const name = node.expression.text;
      if (name === 'withServiceAuth' || OWN_CHECKS.has(name)) guarded = true;
      if (name === 'withAuth') {
        const options = node.arguments[1];
        const named = !!options && ts.isObjectLiteralExpression(options) && options.properties.some((p) => {
          if (!p.name || !['roles', 'self'].includes(p.name.getText(source))) return false;
          const value = ts.isPropertyAssignment(p) ? p.initializer : p.name;
          return !(ts.isArrayLiteralExpression(value) && value.elements.length === 0) && !(ts.isStringLiteralLike(value) && !value.text);
        });
        if (named) guarded = true; else bare = true;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (reExport) return reExport.startsWith('.') ? null : 'its handler comes from outside pages/api';
  if (bare) return ANY_SIGNED_IN[rel] ? null : 'withAuth(handler) without { roles } or { self } lets every signed-in person in';
  if (guarded) return null;
  if (rel.startsWith('external/') && /x-api-key/.test(src) && /EXTERNAL_API_KEY_FOR_CLAWDBOT/.test(src)) return null;
  return 'no sign-in or key check';
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : /\.tsx?$/.test(p) ? [p] : [];
  });
}

module.exports = { PUBLIC, PUBLIC_PREFIXES, ANY_SIGNED_IN, checkRoute };

if (require.main === module) {
  const routes = walk(API).map((file) => path.relative(API, file).replace(/\\/g, '/')).sort();
  const violations = [];
  for (const rel of routes) {
    const why = checkRoute(rel, fs.readFileSync(path.join(API, rel), 'utf8'));
    if (why) violations.push(`${rel}: ${why}`);
  }
  for (const rel of [...PUBLIC, ...Object.keys(ANY_SIGNED_IN)]) {
    if (!routes.includes(rel)) violations.push(`${rel}: listed in scripts/check-api-auth.js but the route is gone`);
  }
  if (violations.length) {
    console.error(`\n✗ ${violations.length} API route(s) do not say who may call them:\n`);
    violations.forEach((v) => console.error('  pages/api/' + v));
    console.error('\nUse withAuth(handler, { roles: [...] }), { self: \'userId\' } or withServiceAuth(handler) from @lib/auth/withAuth.\n');
    process.exit(1);
  }
  console.log(`✓ API auth coverage OK (${routes.length} route files checked, ${Object.keys(ANY_SIGNED_IN).length} open to every signed-in person)`);
}
