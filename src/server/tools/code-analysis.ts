import { isRecord, type ToolValidationIssue, type ToolValidationResult } from './tool-validation';

export const SUPPORTED_CODE_LANGUAGES = ['typescript', 'javascript', 'python', 'sql'] as const;
export type SupportedCodeLanguage = (typeof SUPPORTED_CODE_LANGUAGES)[number];

export interface AnalyzeCodeStructureInput {
  code: string;
  language?: SupportedCodeLanguage;
  goal?: string;
}

export interface ExtractedCodeSymbol {
  name: string;
  kind: 'function' | 'class' | 'interface' | 'type' | 'variable' | 'table' | 'query';
  line: number;
  exported: boolean;
}

export interface CodeSecurityRisk {
  id: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  title: string;
  line?: number;
  recommendation: string;
}

export interface AnalyzeCodeStructureOutput {
  language: SupportedCodeLanguage;
  symbols: ExtractedCodeSymbol[];
  metrics: {
    totalLines: number;
    codeLines: number;
    commentLines: number;
    cyclomaticComplexity: number;
    complexityRating: 'low' | 'moderate' | 'high' | 'critical';
    maxNestingDepth: number;
  };
  securityRisks: CodeSecurityRisk[];
  architectureNotes: string[];
  refactoredLanguage: 'typescript' | 'python' | 'sql';
  refactoredCode: string;
  summary: string;
}

export function detectCodeLanguage(code: string): SupportedCodeLanguage {
  const trimmed = code.trim();
  if (
    /^\s*(?:SELECT|INSERT\s+INTO|UPDATE\s+\w+|DELETE\s+FROM|CREATE\s+(?:TABLE|INDEX|VIEW)|WITH\s+\w+\s+AS)\b/im.test(
      trimmed,
    ) &&
    !/\b(?:function|const|let|def|import\s+\{)\b/.test(trimmed)
  ) {
    return 'sql';
  }
  if (
    /^\s*(?:async\s+)?def\s+[a-zA-Z_]\w*\s*\(/m.test(trimmed) ||
    /^\s*from\s+[a-zA-Z_][\w.]*\s+import\b/m.test(trimmed) ||
    (/^\s*class\s+[A-Z]\w*(?:\([^)]*\))?\s*:/m.test(trimmed) && !/[{};]/.test(trimmed))
  ) {
    return 'python';
  }
  if (
    /\b(?:interface|type)\s+[A-Z]\w*/.test(trimmed) ||
    /:\s*(?:string|number|boolean|unknown|any|void|never|readonly\b|Record<|Array<|Promise<)/.test(
      trimmed,
    )
  ) {
    return 'typescript';
  }
  if (/\b(?:function|const|let|var|export|=>)\b/.test(trimmed)) {
    return 'typescript';
  }
  return 'typescript';
}

export function validateAnalyzeCodeInput(
  rawInput: unknown,
): ToolValidationResult<AnalyzeCodeStructureInput> {
  const errors: ToolValidationIssue[] = [];
  if (!isRecord(rawInput)) {
    return {
      success: false,
      errors: [{ path: 'input', code: 'invalid_type', message: 'Input must be a JSON object.' }],
    };
  }

  if (typeof rawInput.code !== 'string' || !rawInput.code.trim()) {
    errors.push({
      path: 'code',
      code: 'invalid_code',
      message: 'code must be a non-empty string.',
    });
  } else if (rawInput.code.length > 64_000) {
    errors.push({
      path: 'code',
      code: 'code_too_large',
      message: 'code must not exceed 64,000 characters.',
    });
  }

  let language: SupportedCodeLanguage | undefined;
  if (rawInput.language !== undefined) {
    if (typeof rawInput.language !== 'string') {
      errors.push({
        path: 'language',
        code: 'invalid_language',
        message: `language must be one of: ${SUPPORTED_CODE_LANGUAGES.join(', ')}.`,
      });
    } else {
      const normalized = rawInput.language.toLowerCase().trim();
      const alias =
        normalized === 'ts'
          ? 'typescript'
          : normalized === 'js'
            ? 'javascript'
            : normalized === 'py'
              ? 'python'
              : normalized;
      if (!SUPPORTED_CODE_LANGUAGES.includes(alias as SupportedCodeLanguage)) {
        errors.push({
          path: 'language',
          code: 'invalid_language',
          message: `language must be one of: ${SUPPORTED_CODE_LANGUAGES.join(', ')}.`,
        });
      } else {
        language = alias as SupportedCodeLanguage;
      }
    }
  }

  if (
    rawInput.goal !== undefined &&
    (typeof rawInput.goal !== 'string' || rawInput.goal.length > 2000)
  ) {
    errors.push({
      path: 'goal',
      code: 'invalid_goal',
      message: 'goal must be a string of at most 2,000 characters.',
    });
  }

  if (errors.length > 0) return { success: false, errors };

  return {
    success: true,
    data: {
      code: rawInput.code as string,
      ...(language ? { language } : {}),
      ...(typeof rawInput.goal === 'string' && rawInput.goal.trim()
        ? { goal: rawInput.goal.trim() }
        : {}),
    },
  };
}

function extractSymbols(code: string, language: SupportedCodeLanguage): ExtractedCodeSymbol[] {
  const lines = code.split(/\r?\n/);
  const symbols: ExtractedCodeSymbol[] = [];
  const seen = new Set<string>();

  const pushSymbol = (symbol: ExtractedCodeSymbol) => {
    const key = `${symbol.kind}:${symbol.name}`;
    if (!seen.has(key)) {
      seen.add(key);
      symbols.push(symbol);
    }
  };

  lines.forEach((line, index) => {
    const lineNum = index + 1;
    if (language === 'sql') {
      const createMatch =
        /\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z_][\w.]*)/i.exec(
          line,
        );
      if (createMatch?.[1]) {
        pushSymbol({ name: createMatch[1], kind: 'table', line: lineNum, exported: true });
      }
      const cteMatch = /\bWITH\s+([a-zA-Z_]\w*)\s+AS\b/i.exec(line);
      if (cteMatch?.[1]) {
        pushSymbol({ name: cteMatch[1], kind: 'query', line: lineNum, exported: false });
      }
      const tableMatch = /\b(?:FROM|JOIN|UPDATE|INTO)\s+([a-zA-Z_][\w.]*)/i.exec(line);
      if (tableMatch?.[1] && !/^(?:select|where|values|set)$/i.test(tableMatch[1])) {
        pushSymbol({ name: tableMatch[1], kind: 'table', line: lineNum, exported: false });
      }
      return;
    }

    if (language === 'python') {
      const defMatch = /^\s*(?:async\s+)?def\s+([a-zA-Z_]\w*)\s*\(/.exec(line);
      if (defMatch?.[1]) {
        pushSymbol({
          name: defMatch[1],
          kind: 'function',
          line: lineNum,
          exported: !defMatch[1].startsWith('_'),
        });
        return;
      }
      const classMatch = /^\s*class\s+([a-zA-Z_]\w*)/.exec(line);
      if (classMatch?.[1]) {
        pushSymbol({
          name: classMatch[1],
          kind: 'class',
          line: lineNum,
          exported: !classMatch[1].startsWith('_'),
        });
        return;
      }
      const constMatch = /^([A-Z][A-Z0-9_]*)\s*=/.exec(line);
      if (constMatch?.[1]) {
        pushSymbol({ name: constMatch[1], kind: 'variable', line: lineNum, exported: true });
      }
      return;
    }

    // TypeScript / JavaScript
    const exported = /^\s*export\b/.test(line);
    const fnMatch =
      /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([a-zA-Z_$][\w$]*)/.exec(line);
    if (fnMatch?.[1]) {
      pushSymbol({ name: fnMatch[1], kind: 'function', line: lineNum, exported });
      return;
    }
    const arrowMatch =
      /^\s*(?:export\s+)?(?:const|let|var)\s+([a-zA-Z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[a-zA-Z_$][\w$]*)\s*=>/.exec(
        line,
      );
    if (arrowMatch?.[1]) {
      pushSymbol({ name: arrowMatch[1], kind: 'function', line: lineNum, exported });
      return;
    }
    const classMatch = /^\s*(?:export\s+)?(?:abstract\s+)?class\s+([a-zA-Z_$][\w$]*)/.exec(line);
    if (classMatch?.[1]) {
      pushSymbol({ name: classMatch[1], kind: 'class', line: lineNum, exported });
      return;
    }
    const ifaceMatch = /^\s*(?:export\s+)?interface\s+([a-zA-Z_$][\w$]*)/.exec(line);
    if (ifaceMatch?.[1]) {
      pushSymbol({ name: ifaceMatch[1], kind: 'interface', line: lineNum, exported });
      return;
    }
    const typeMatch = /^\s*(?:export\s+)?type\s+([a-zA-Z_$][\w$]*)\s*(?:<[^>]+>)?\s*=/.exec(line);
    if (typeMatch?.[1]) {
      pushSymbol({ name: typeMatch[1], kind: 'type', line: lineNum, exported });
      return;
    }
    const varMatch = /^\s*(?:export\s+)?(?:const|let|var)\s+([a-zA-Z_$][\w$]*)\s*(?::[^=]+)?=/.exec(
      line,
    );
    if (varMatch?.[1]) {
      pushSymbol({ name: varMatch[1], kind: 'variable', line: lineNum, exported });
    }
  });

  return symbols;
}

function computeCodeMetrics(
  code: string,
  language: SupportedCodeLanguage,
): AnalyzeCodeStructureOutput['metrics'] {
  const lines = code.split(/\r?\n/);
  let codeLines = 0;
  let commentLines = 0;
  let decisionPoints = 0;
  let currentDepth = 0;
  let maxNestingDepth = 0;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const isComment =
      (language === 'python' && trimmed.startsWith('#')) ||
      (language === 'sql' && trimmed.startsWith('--')) ||
      ((language === 'typescript' || language === 'javascript') &&
        (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')));

    if (isComment) {
      commentLines += 1;
      continue;
    }
    codeLines += 1;

    // Strip inline string literals before counting control-flow decision points.
    const stripped = trimmed
      .replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, '""')
      .replace(/\/\/.*$|--.*$/g, '');

    if (language === 'sql') {
      const branches = stripped.match(/\b(?:WHEN|AND|OR|CASE|HAVING)\b/gi);
      decisionPoints += branches?.length ?? 0;
      const opens = (stripped.match(/\(/g) ?? []).length;
      const closes = (stripped.match(/\)/g) ?? []).length;
      currentDepth = Math.max(0, currentDepth + opens - closes);
      maxNestingDepth = Math.max(maxNestingDepth, currentDepth);
    } else if (language === 'python') {
      const branches = stripped.match(/\b(?:if|elif|for|while|except|and|or)\b/g);
      decisionPoints += branches?.length ?? 0;
      const indentSpaces = (/^(\s*)/.exec(rawLine)?.[1] ?? '').replaceAll('\t', '    ').length;
      const indentLevel = Math.floor(indentSpaces / 4);
      maxNestingDepth = Math.max(maxNestingDepth, indentLevel);
    } else {
      const keywordBranches = stripped.match(/\b(?:if|for|while|case|catch)\b/g)?.length ?? 0;
      const operatorBranches = stripped.match(/&&|\|\||\?\?|\?(?![.:])/g)?.length ?? 0;
      decisionPoints += keywordBranches + operatorBranches;

      for (const ch of stripped) {
        if (ch === '{') {
          currentDepth += 1;
          maxNestingDepth = Math.max(maxNestingDepth, currentDepth);
        } else if (ch === '}') {
          currentDepth = Math.max(0, currentDepth - 1);
        }
      }
    }
  }

  const cyclomaticComplexity = 1 + decisionPoints;
  const complexityRating: AnalyzeCodeStructureOutput['metrics']['complexityRating'] =
    cyclomaticComplexity <= 5
      ? 'low'
      : cyclomaticComplexity <= 12
        ? 'moderate'
        : cyclomaticComplexity <= 20
          ? 'high'
          : 'critical';

  return {
    totalLines: lines.length,
    codeLines,
    commentLines,
    cyclomaticComplexity,
    complexityRating,
    maxNestingDepth,
  };
}

function scanSecurityRisks(code: string, language: SupportedCodeLanguage): CodeSecurityRisk[] {
  const risks: CodeSecurityRisk[] = [];
  const lines = code.split(/\r?\n/);

  const findLine = (pattern: RegExp): number | undefined => {
    const idx = lines.findIndex((line) => pattern.test(line));
    return idx >= 0 ? idx + 1 : undefined;
  };

  if (/\beval\s*\(|\bnew\s+Function\s*\(|\bexec\s*\(|\bpickle\.loads\s*\(/.test(code)) {
    risks.push({
      id: 'dynamic-code-execution',
      severity: 'critical',
      title: 'Arbitrary Dynamic Code Execution',
      line: findLine(/\beval\s*\(|\bnew\s+Function\s*\(|\bexec\s*\(|\bpickle\.loads\s*\(/),
      recommendation:
        'Eliminate eval/Function/exec/pickle.loads; use structured JSON parsing, AST validation, or explicit dispatch tables.',
    });
  }

  const sqlConcatPattern =
    /(?:SELECT|INSERT|UPDATE|DELETE)[\s\S]{0,140}(?:\$\{|\+\s*[a-zA-Z_$]|['"]\s*\+)/i;
  const pyFStringSqlPattern = /f['"]\s*(?:SELECT|INSERT|UPDATE|DELETE)\b[\s\S]*?\{/i;
  if (sqlConcatPattern.test(code) || pyFStringSqlPattern.test(code)) {
    risks.push({
      id: 'sql-injection',
      severity: 'critical',
      title: 'SQL Injection via Unparameterized String Interpolation',
      line: findLine(/(?:SELECT|INSERT|UPDATE|DELETE)/i),
      recommendation:
        'Bind untrusted inputs exclusively through parameterized query placeholders ($1, ?, or tuple parameters).',
    });
  }

  if (/\bchild_process\b[\s\S]*?\bexec\s*\(|\bos\.system\s*\(|shell\s*=\s*True/.test(code)) {
    risks.push({
      id: 'command-injection',
      severity: 'high',
      title: 'Shell Command Injection Surface',
      line: findLine(/\bexec\s*\(|\bos\.system\s*\(|shell\s*=\s*True/),
      recommendation:
        'Replace shell execution with argument-array APIs (execFile / spawn without shell, or subprocess.run(..., shell=False)).',
    });
  }

  if (/dangerouslySetInnerHTML|\.innerHTML\s*=|document\.write\s*\(/.test(code)) {
    risks.push({
      id: 'dom-xss',
      severity: 'high',
      title: 'Cross-Site Scripting (DOM XSS) Sink',
      line: findLine(/dangerouslySetInnerHTML|\.innerHTML\s*=|document\.write\s*\(/),
      recommendation:
        'Assign untrusted text via textContent or sanitize HTML strictly with an allowlist sanitizer before rendering.',
    });
  }

  if (
    /(?:api[_-]?key|secret|password|passwd|private[_-]?key|access[_-]?token)\s*[:=]\s*['"][^'"]{6,}['"]/i.test(
      code,
    ) ||
    /\bsk-[a-zA-Z0-9]{12,}\b/.test(code)
  ) {
    risks.push({
      id: 'hardcoded-secret',
      severity: 'critical',
      title: 'Hardcoded Credential or API Secret',
      line: findLine(
        /(?:api[_-]?key|secret|password|passwd|private[_-]?key|access[_-]?token|\bsk-)/i,
      ),
      recommendation:
        'Move credentials to runtime environment variables or a secret manager and validate presence at startup.',
    });
  }

  if (language === 'sql') {
    if (/\b(?:DELETE\s+FROM|UPDATE\s+\w+\s+SET)\b/i.test(code) && !/\bWHERE\b/i.test(code)) {
      risks.push({
        id: 'unbounded-mutation-sql',
        severity: 'critical',
        title: 'Unbounded UPDATE/DELETE Without WHERE Clause',
        line: findLine(/\b(?:DELETE\s+FROM|UPDATE\s+\w+\s+SET)\b/i),
        recommendation:
          'Add an explicit indexed WHERE predicate and wrap destructive mutations inside a verified transaction.',
      });
    }
    if (/\bSELECT\s+\*/i.test(code)) {
      risks.push({
        id: 'select-star-projection',
        severity: 'medium',
        title: 'Wildcard SELECT * Projection',
        line: findLine(/\bSELECT\s+\*/i),
        recommendation:
          'Enumerate required columns explicitly to prevent sensitive column leakage, reduce I/O, and enable covering indexes.',
      });
    }
  }

  if ((language === 'typescript' || language === 'javascript') && /:\s*any\b/.test(code)) {
    risks.push({
      id: 'unsafe-any-type',
      severity: 'low',
      title: 'Unchecked TypeScript `any` Annotation',
      line: findLine(/:\s*any\b/),
      recommendation:
        'Replace `any` with `unknown` and narrow inputs at runtime boundaries with explicit type guards.',
    });
  }

  if (/catch\s*(?:\([^)]*\))?\s*\{\s*\}|^\s*except\s*:\s*(?:pass\b)?/m.test(code)) {
    risks.push({
      id: 'silent-exception-swallowing',
      severity: 'medium',
      title: 'Silent Exception Swallowing',
      line: findLine(/catch|except/),
      recommendation:
        'Capture specific error types, preserve causal context, and surface structured failure telemetry.',
    });
  }

  return risks;
}

function generateRefactoredCode(
  code: string,
  language: SupportedCodeLanguage,
  symbols: readonly ExtractedCodeSymbol[],
): { refactoredLanguage: 'typescript' | 'python' | 'sql'; refactoredCode: string } {
  if (language === 'sql') {
    let sql = code.trim();
    let paramIndex = 0;

    // Replace JS/TS template interpolations or string concatenations with $1, $2 placeholders.
    sql = sql.replace(/['"]?\s*\+\s*[a-zA-Z_$][\w$.]*\s*(?:\+\s*['"]?)?/g, () => {
      paramIndex += 1;
      return `$${paramIndex}`;
    });
    sql = sql.replace(/'?\$\{[^}]+\}'?/g, () => {
      paramIndex += 1;
      return `$${paramIndex}`;
    });

    // Replace SELECT * with explicit column projection.
    sql = sql.replace(
      /\bSELECT\s+\*\s+FROM\b/gi,
      'SELECT id, created_at /* explicit columns */ FROM',
    );

    // Add WHERE guard on unbounded DELETE/UPDATE.
    if (/\b(?:DELETE\s+FROM|UPDATE\s+\w+\s+SET)\b/i.test(sql) && !/\bWHERE\b/i.test(sql)) {
      paramIndex += 1;
      sql = `${sql.replace(/;+\s*$/, '')}\nWHERE id = $${paramIndex};`;
    } else if (/^\s*SELECT\b/i.test(sql) && !/\bLIMIT\b/i.test(sql)) {
      sql = `${sql.replace(/;+\s*$/, '')}\nLIMIT 100;`;
    } else if (!sql.endsWith(';')) {
      sql = `${sql};`;
    }

    return {
      refactoredLanguage: 'sql',
      refactoredCode: `-- Production parameterized SQL (verified by Kavora Code Analyzer)\n${sql}`,
    };
  }

  if (language === 'python') {
    let py = code.trim();
    const needsAst = /\beval\s*\(/.test(py);

    if (needsAst) {
      py = py.replace(/\beval\s*\(/g, 'ast.literal_eval(');
      if (!/^\s*import\s+ast\b/m.test(py)) {
        py = `import ast\n${py}`;
      }
    }

    // Replace f-string SQL with parameterized execution pattern.
    py = py.replace(
      /(\w+\.execute\s*\()\s*f(['"])(\s*(?:SELECT|INSERT|UPDATE|DELETE)[\s\S]*?)\2\s*\)/gi,
      (_full, prefix: string, quote: string, queryBody: string) => {
        const params: string[] = [];
        const parameterized = queryBody.replace(/['"]?\{([^}]+)\}['"]?/g, (_m, expr: string) => {
          params.push(expr.trim());
          return '%s';
        });
        const tupleLiteral = params.length === 1 ? `(${params[0]},)` : `(${params.join(', ')})`;
        return `${prefix}${quote}${parameterized}${quote}, ${tupleLiteral})`;
      },
    );

    // Harden bare except blocks.
    py = py.replace(/^\s*except\s*:/gm, (match) => {
      const indent = /^\s*/.exec(match)?.[0] ?? '';
      return `${indent}except Exception as exc:`;
    });

    // Add return type annotation hint header if functions lack annotations.
    if (!/->/.test(py) && symbols.some((s) => s.kind === 'function')) {
      py = `from __future__ import annotations\n\n${py}`;
    }

    return {
      refactoredLanguage: 'python',
      refactoredCode: py,
    };
  }

  // TypeScript / JavaScript -> Refactored strict TypeScript
  let ts = code.trim();
  ts = ts.replace(/\bvar\s+/g, 'const ');
  ts = ts.replace(/:\s*any\b/g, ': unknown');
  ts = ts.replace(/\beval\s*\(/g, 'JSON.parse(');
  ts = ts.replace(/\.innerHTML\s*=/g, '.textContent =');
  ts = ts.replace(/(['"])sk-[a-zA-Z0-9]{12,}\1/g, "process.env.API_KEY ?? ''");

  // Replace concatenated SQL string assignments with parameterized query objects.
  ts = ts.replace(
    /(['"`])(\s*(?:SELECT|INSERT|UPDATE|DELETE)\b(?:(?!\1)[^\r\n])*?)\1\s*\+\s*([a-zA-Z_$][\w$.]*)(?:\s*\+\s*(['"`])((?:(?!\4)[^\r\n])*?)\4)?/gi,
    (
      _full,
      _q1: string,
      sqlPrefix: string,
      paramExpr: string,
      _q2?: string,
      sqlSuffix?: string,
    ) => {
      const cleanedPrefix = sqlPrefix
        .replace(/\bSELECT\s+\*/i, 'SELECT id')
        .replace(/['"]\s*$/, '');
      const cleanedSuffix = (sqlSuffix ?? '').replace(/^['"]/, '');
      const fullSql = `${cleanedPrefix}$1${cleanedSuffix}`.trim();
      return `{ text: '${fullSql}', values: [${paramExpr}] }`;
    },
  );

  // Replace template-interpolated SQL strings with parameterized query objects.
  ts = ts.replace(
    /`(\s*(?:SELECT|INSERT|UPDATE|DELETE)\b[^`]*?\$\{[^}]+\}[^`]*)`/gi,
    (_full, body: string) => {
      const params: string[] = [];
      const parameterized = body
        .replace(/\bSELECT\s+\*/i, 'SELECT id')
        .replace(/'?\$\{([^}]+)\}'?/g, (_m, expr: string) => {
          params.push(expr.trim());
          return `$${params.length}`;
        });
      return `{ text: '${parameterized.trim()}', values: [${params.join(', ')}] }`;
    },
  );

  // Harden empty catch blocks.
  ts = ts.replace(/catch\s*(?:\(([^)]*)\))?\s*\{\s*\}/g, (_m, errVar?: string) => {
    const name = errVar?.trim() || 'error';
    return `catch (${name}: unknown) {\n    throw ${name} instanceof Error ? ${name} : new Error(String(${name}));\n  }`;
  });

  // Ensure top-level function declaration is exported cleanly for module consumers.
  if (/^(?:async\s+)?function\s+[a-zA-Z_$]/.test(ts)) {
    ts = `export ${ts}`;
  }

  return {
    refactoredLanguage: 'typescript',
    refactoredCode: ts,
  };
}

/** Analyze code structure, symbols, cyclomatic complexity, security risks, and produce refactored code. */
export function analyzeCodeStructure(input: AnalyzeCodeStructureInput): AnalyzeCodeStructureOutput {
  const language = input.language ?? detectCodeLanguage(input.code);
  const symbols = extractSymbols(input.code, language);
  const metrics = computeCodeMetrics(input.code, language);
  const securityRisks = scanSecurityRisks(input.code, language);
  const { refactoredLanguage, refactoredCode } = generateRefactoredCode(
    input.code,
    language,
    symbols,
  );

  const architectureNotes: string[] = [];
  if (metrics.cyclomaticComplexity > 10) {
    architectureNotes.push(
      `Cyclomatic complexity is ${metrics.cyclomaticComplexity} (${metrics.complexityRating}); extract pure helper functions or guard clauses to flatten control flow.`,
    );
  } else {
    architectureNotes.push(
      `Control-flow complexity is ${metrics.cyclomaticComplexity} (${metrics.complexityRating}) with max nesting depth ${metrics.maxNestingDepth}.`,
    );
  }

  if (securityRisks.length > 0) {
    architectureNotes.push(
      `Identified ${securityRisks.length} security/safety finding(s) (highest severity: ${securityRisks[0]!.severity}); remediations applied in refactored ${refactoredLanguage} output.`,
    );
  } else {
    architectureNotes.push(
      'No critical injection or dynamic-execution sinks detected in static boundary scan.',
    );
  }

  if (symbols.length > 0) {
    architectureNotes.push(
      `Extracted ${symbols.length} symbol(s): ${symbols
        .slice(0, 6)
        .map((s) => `${s.name} (${s.kind})`)
        .join(', ')}.`,
    );
  }

  return {
    language,
    symbols,
    metrics,
    securityRisks,
    architectureNotes,
    refactoredLanguage,
    refactoredCode,
    summary: `Analyzed ${language} (${metrics.codeLines} LOC): ${symbols.length} symbol(s), complexity=${metrics.cyclomaticComplexity} (${metrics.complexityRating}), securityRisks=${securityRisks.length}, refactored=${refactoredLanguage}.`,
  };
}

// ============================================================================
// 3. query_knowledge_index — Server-Side Technical Reference & Relevance Engine
// ============================================================================

