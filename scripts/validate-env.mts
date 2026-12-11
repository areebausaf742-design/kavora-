#!/usr/bin/env node
/** Offline validation, shared with /api/health. Never prints env values. */
import { evaluateProductionReadiness } from '../src/server/config/prod-env-check.ts';

if (process.argv.includes('--help')) {
  console.log(
    'npm run validate:env — offline production configuration validation. Loads .env.local via Node; shell variables take precedence. Outputs safe readiness codes only; no network probes or secret values.',
  );
} else if (process.argv.length > 2) {
  console.error('Unsupported option. Use npm run validate:env -- --help.');
  process.exitCode = 2;
} else {
  const report = evaluateProductionReadiness({ ...process.env, NODE_ENV: 'production' });
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.ready ? 0 : 1;
}
