#!/usr/bin/env node
// Conservative static hints only: no arbitrary code generation or text inference.
import { readdir, readFile, writeFile } from 'node:fs/promises';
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
  const edits = [];
  function visit(node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(source);
      const props = node.attributes;
      const spread = props.properties.some(ts.isJsxSpreadAttribute);
      if (['button', 'Button'].includes(tag)) {
        const label = attr(props, 'aria-label');
        const title = attr(props, 'title');
        const parent = node.parent;
        const children = ts.isJsxElement(parent) ? parent.children : [];
        const hasText = children.some(child => ts.isJsxText(child) && child.text.trim());
        if (!label && !attr(props, 'aria-labelledby') && !hasText) {
          findings.push({ file, line: line(source, node), rule: 'possible-unlabelled-button' });
          // A literal existing title is an explicit author-provided label; never
          // infer labels from icons, dynamic expressions, or spread props.
          if (!spread && title?.initializer && ts.isStringLiteral(title.initializer) && title.initializer.text.trim()) {
            edits.push({ at: title.end, value: ` aria-label=${title.initializer.getText(source)}` });
          }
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
  if (edits.length && process.argv.includes('--fix')) {
    let updated = text;
    for (const edit of edits.sort((a, b) => b.at - a.at)) updated = updated.slice(0, edit.at) + edit.value + updated.slice(edit.at);
    // Reparse and reject syntax-invalid changes.
    if (ts.createSourceFile(file, updated, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX).parseDiagnostics.length) throw new Error(`Invalid fix: ${file}`);
    await writeFile(file, updated);
    fixes.push({ file, count: edits.length });
  }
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
  telemetry = { status: 'available', hotspots: Array.isArray(report.hotspots) ? report.hotspots : [] };
}
console.log(JSON.stringify({ telemetry, findings, fixes }, null, 2));
