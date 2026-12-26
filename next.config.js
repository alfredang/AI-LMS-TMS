const { execSync } = require('child_process');
const COMMIT_HASH = (() => {
  const formatDate = (d) => {
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    return `${dd}-${mm}-${yyyy}`;
  };
  try {
    const isoDate = execSync('git log -1 --format=%ci', { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
    const shortHash = execSync('git log -1 --format=%h', { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
    return `${formatDate(new Date(isoDate))} (${shortHash})`;
  } catch (e) {
    console.warn('[version] git lookup failed, falling back to build date:', e.message);
    return formatDate(new Date());
  }
})();

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  output: 'standalone',
  outputFileTracingRoot: __dirname,
  // This runtime OAuth secret must be mounted on the server, never copied into
  // a standalone artifact by Next's filesystem tracer during a local build.
  outputFileTracingExcludes: {
    '/**': ['./config/google-automations*.private.json', './config/mms-calendar*.private.json'],
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  // Turbopack configuration (Next.js 16 default bundler)
  turbopack: {
    resolveAlias: {
      '@components': './components',
      '@lib': './lib',
      '@hooks': './hooks',
      '@contexts': './contexts',
      '@app-types': './types',
      '@styles': './styles',
      '@utils': './utils',
    },
  },

  // Image optimization
  images: {
    remotePatterns: [
      { protocol: 'https', hostname: 'i.pravatar.cc' },
      { protocol: 'https', hostname: 'avatars.githubusercontent.com' },
    ],
    unoptimized: process.env.NODE_ENV !== 'production',
  },

  serverExternalPackages: ['node-cron', '@anthropic-ai/claude-agent-sdk', '@openai/codex-sdk', 'pdfjs-dist'],

  // Force-include the Claude Agent SDK's runtime files in the standalone
  // bundle. The SDK loads `cli.js` and `vendor/` (ripgrep + audio-capture)
  // dynamically at runtime, which Next.js's static tracer cannot detect,
  // so without this they get stripped from the production image and the
  // SDK throws: "Native CLI binary for linux-x64 not found." Including
  // the whole package directory ensures every runtime asset travels into
  // the standalone output.
  // pdfjs-dist (assessor sign-off PDF stamping) loads its worker,
  // legacy/build/pdf.worker.mjs, via a dynamic import the tracer misses:
  // "Setting up fake worker failed: Cannot find module .../pdf.worker.mjs".
  outputFileTracingIncludes: {
    '/api/**': [
      './database/migrations/create_mms_calendar_intake.sql',
      './node_modules/@anthropic-ai/claude-agent-sdk/**',
      './node_modules/@openai/codex-sdk/**',
      './node_modules/pdfjs-dist/package.json',
      './node_modules/pdfjs-dist/legacy/build/pdf.mjs',
      './node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
    ],
  },

  // Webpack configuration
  webpack: (config, { isServer }) => {
    const path = require('path');

    config.resolve.alias = {
      ...config.resolve.alias,
      '@components': path.resolve(__dirname, 'components'),
      '@lib': path.resolve(__dirname, 'lib'),
      '@hooks': path.resolve(__dirname, 'hooks'),
      '@contexts': path.resolve(__dirname, 'contexts'),
      '@app-types': path.resolve(__dirname, 'types'),
      '@styles': path.resolve(__dirname, 'styles'),
      '@utils': path.resolve(__dirname, 'utils'),
    };

    return config;
  },

  // Sent with every page, file and API answer. The app is not shown inside other sites.
  // The referrer keeps the origin: embedded YouTube videos do not play without it.
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
        ],
      },
    ];
  },

  // Send every /uploads/* request to the API file-serving route. It must be a
  // `beforeFiles` rewrite: a plain rewrite runs only when no file under public/
  // matches, and the uploads volume is mounted under public/, so the static
  // server would hand out anything in it (including server-only key files)
  // without the route's checks.
  async rewrites() {
    return {
      beforeFiles: [
        {
          source: '/uploads/:path*',
          destination: '/api/uploads/:path*',
        },
        // App links: let the tenant's mobile app open /quiz/... links (see the route).
        {
          source: '/.well-known/apple-app-site-association',
          destination: '/api/public/app-links?kind=ios',
        },
        {
          source: '/.well-known/assetlinks.json',
          destination: '/api/public/app-links?kind=android',
        },
      ],
      afterFiles: [],
      fallback: [],
    };
  },

  // Only expose PUBLIC environment variables
  // NEVER expose database credentials or secrets here
  env: {
    NEXT_PUBLIC_COMMIT_HASH: COMMIT_HASH,
  },

  // Silence dev-server request logs for the sidebar badge poll (fires every
  // 60s while admin sidebar is mounted). Errors from the handler still show
  // because they go through console.error, not the request logger.
  logging: {
    incomingRequests: {
      ignore: [/api\/admin\/ca-stuck-count/],
    },
  },
};

module.exports = nextConfig;
