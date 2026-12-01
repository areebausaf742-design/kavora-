#!/usr/bin/env node
// Conservative static hints only: no arbitrary code generation or text inference.
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';

const roots = ['src/components', 'src/features'];
const findings = [];
const fixes = [];
async function files(dir) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const result = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...await files(file));
    else if (/\.tsx$/.test(file)) result.push(file);
  }
  return result;
}
const attr = (node, name) => node.properties.find(p => ts.isJsxAttribute(p) && p.name.getText() === name);
function line(source, node) { return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1; }
for (const file of (await Promise.all(roots.map(files))).flat().sort()) {
  const text = await readFile(file, 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  function visit(node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(source);
      const props = node.attributes;
      if (['button', 'Button'].includes(tag)) {
        const label = attr(props, 'aria-label');
        const parent = node.parent;
        const children = ts.isJsxElement(parent) ? parent.children : [];
        const hasText = children.some(child => ts.isJsxText(child) && child.text.trim());
        if (!label && !attr(props, 'aria-labelledby') && !hasText) {
          findings.push({ file, line: line(source, node), rule: 'possible-unlabelled-button' });

        }
        const handler = attr(props, 'onClick');
        if (handler && /\basync\b/.test(handler.getText(source)) && !attr(props, 'disabled') && !attr(props, 'aria-busy')) {
          findings.push({ file, line: line(source, node), rule: 'possible-unguarded-async-button' });
        }
      }
      const classes = attr(props, 'className');
      if (classes?.initializer && ts.isStringLiteral(classes.initializer) && /(?:^|\s)(?:h|w|size)-(?:[1-9]|10)(?:\s|$)/.test(classes.initializer.text) && ['button', 'Button'].includes(tag)) {
        findings.push({ file, line: line(source, node), rule: 'possible-small-touch-target' });
      }
    }
    if (ts.isFunctionLike(node) && node.body && ts.isBlock(node.body)) {
      const statements = node.body.statements.filter(s => ts.isExpressionStatement(s) && /^set[A-Z]\w*\(/.test(s.getText(source)));
      if (statements.length > 1) findings.push({ file, line: line(source, node), rule: 'review-multiple-state-updates' });
    }
    ts.forEachChild(node, visit);
  }
  visit(source);

}
let telemetry = { status: 'not-configured', hotspots: [] };
const url = process.env.UX_TELEMETRY_REPORT_URL;
const token = process.env.UX_TELEMETRY_REPORT_TOKEN;
if (url && token) {
  const endpoint = new URL(url);
  if (endpoint.protocol !== 'https:') throw new Error('UX_TELEMETRY_REPORT_URL must use HTTPS');
  const response = await fetch(endpoint, { headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`Telemetry report failed (${response.status})`);
  const report = await response.json();
  if (!Array.isArray(report.hotspots) || report.hotspots.length > 25) throw new Error('Invalid telemetry report');
  const types = new Set(['rage_click', 'dead_click', 'latency_spike', 'prompt_retry']);
  const selectors = new Set(['button','link','menuitem','option','row','card','input','select','textarea','form','interactive','page','main-thread','route-transition']);
  const routes = new Set(['/','/memory','/artifacts','/providers','/settings','/other', ...['about','appearance','chat','data','personalize','plan','privacy','profile','voice'].map(v => `/settings/${v}`)]);
  const hotspots = report.hotspots.map(h => {
    if (!h || !types.has(h.type) || !selectors.has(h.selector) || !routes.has(h.routePath) || !['mobile','desktop'].includes(h.viewport) || !Number.isSafeInteger(h.eventCount) || h.eventCount < 1 || !Number.isSafeInteger(h.severityScore) || h.severityScore < 0) throw new Error('Invalid hotspot');
    return { type: h.type, routePath: h.routePath, selector: h.selector, viewport: h.viewport, eventCount: h.eventCount, severityScore: h.severityScore };
  });
  hotspots.sort((a,b) => b.severityScore-a.severityScore || b.eventCount-a.eventCount || a.routePath.localeCompare(b.routePath) || a.selector.localeCompare(b.selector) || a.type.localeCompare(b.type) || a.viewport.localeCompare(b.viewport));
  telemetry = { status: 'available', hotspots };

}
const routesToSources = {
  '/': ['src/components/layout/WorkspaceShell.tsx', 'src/components/chat/MessageTurn.tsx'],
  '/memory': ['src/features/memory'], '/artifacts': ['src/features/artifacts'],
  '/providers': ['src/features/providers'], '/settings': ['src/features/settings'],
};
const candidates = telemetry.hotspots.map(hotspot => {
  const route = hotspot.routePath.startsWith('/settings/') ? '/settings' : hotspot.routePath;
  return {
    hotspot,
    evidence: `${hotspot.eventCount} observed events, severity ${hotspot.severityScore}; ${hotspot.viewport} viewport`,
    affectedComponent: null,
    candidateSources: routesToSources[route] ?? [],
    suggestedCorrection: 'Investigate the observed interaction in a browser; generic selectors cannot identify an exact component.',
    risk: 'human-review',
    verification: 'not verified: runtime reproduction and exact attribution required',
  };
});
console.log(JSON.stringify({ telemetry, candidates, staticWarnings: findings, fixes, browserVerification: 'not run: no browser infrastructure configured' }, null, 2));
