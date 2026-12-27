export class MathExpressionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MathExpressionError';
  }
}

type MathToken =
  | { kind: 'number'; value: number; raw: string }
  | { kind: 'ident'; name: string }
  | { kind: 'op'; op: '+' | '-' | '*' | '/' | '%' | '^' }
  | { kind: 'lparen' }
  | { kind: 'rparen' }
  | { kind: 'comma' };

const MATH_CONSTANTS = new Map<string, number>([
  ['pi', Math.PI],
  ['e', Math.E],
]);

const MATH_FUNCTIONS = new Map<string, (args: number[]) => number>([
  [
    'sqrt',
    (args) => {
      if (args.length !== 1) throw new MathExpressionError('sqrt() requires exactly 1 argument.');
      if (args[0]! < 0)
        throw new MathExpressionError('Square root of a negative number is undefined.');
      return Math.sqrt(args[0]!);
    },
  ],
  [
    'abs',
    (args) => {
      if (args.length !== 1) throw new MathExpressionError('abs() requires exactly 1 argument.');
      return Math.abs(args[0]!);
    },
  ],
  [
    'floor',
    (args) => {
      if (args.length !== 1) throw new MathExpressionError('floor() requires exactly 1 argument.');
      return Math.floor(args[0]!);
    },
  ],
  [
    'ceil',
    (args) => {
      if (args.length !== 1) throw new MathExpressionError('ceil() requires exactly 1 argument.');
      return Math.ceil(args[0]!);
    },
  ],
  [
    'round',
    (args) => {
      if (args.length < 1 || args.length > 2) {
        throw new MathExpressionError('round() requires 1 or 2 arguments.');
      }
      const decimals = args[1] ?? 0;
      if (!Number.isInteger(decimals) || decimals < 0 || decimals > 12) {
        throw new MathExpressionError('round() precision must be an integer between 0 and 12.');
      }
      const factor = 10 ** decimals;
      return Math.round(args[0]! * factor) / factor;
    },
  ],
  [
    'ln',
    (args) => {
      if (args.length !== 1) throw new MathExpressionError('ln() requires exactly 1 argument.');
      if (args[0]! <= 0) throw new MathExpressionError('ln() requires a positive argument.');
      return Math.log(args[0]!);
    },
  ],
  [
    'log2',
    (args) => {
      if (args.length !== 1) throw new MathExpressionError('log2() requires exactly 1 argument.');
      if (args[0]! <= 0) throw new MathExpressionError('log2() requires a positive argument.');
      return Math.log2(args[0]!);
    },
  ],
  [
    'log10',
    (args) => {
      if (args.length !== 1) throw new MathExpressionError('log10() requires exactly 1 argument.');
      if (args[0]! <= 0) throw new MathExpressionError('log10() requires a positive argument.');
      return Math.log10(args[0]!);
    },
  ],
  [
    'log',
    (args) => {
      if (args.length < 1 || args.length > 2) {
        throw new MathExpressionError('log() requires 1 or 2 arguments.');
      }
      if (args[0]! <= 0) throw new MathExpressionError('log() requires a positive argument.');
      if (args.length === 1) return Math.log10(args[0]!);
      if (args[1]! <= 0 || args[1] === 1) {
        throw new MathExpressionError('log() base must be positive and not equal to 1.');
      }
      return Math.log(args[0]!) / Math.log(args[1]!);
    },
  ],
  [
    'exp',
    (args) => {
      if (args.length !== 1) throw new MathExpressionError('exp() requires exactly 1 argument.');
      return Math.exp(args[0]!);
    },
  ],
  [
    'pow',
    (args) => {
      if (args.length !== 2) throw new MathExpressionError('pow() requires exactly 2 arguments.');
      return args[0]! ** args[1]!;
    },
  ],
  [
    'min',
    (args) => {
      if (args.length === 0) throw new MathExpressionError('min() requires at least 1 argument.');
      return Math.min(...args);
    },
  ],
  [
    'max',
    (args) => {
      if (args.length === 0) throw new MathExpressionError('max() requires at least 1 argument.');
      return Math.max(...args);
    },
  ],
  [
    'sum',
    (args) => {
      if (args.length === 0) throw new MathExpressionError('sum() requires at least 1 argument.');
      return args.reduce((acc, item) => acc + item, 0);
    },
  ],
  [
    'avg',
    (args) => {
      if (args.length === 0) throw new MathExpressionError('avg() requires at least 1 argument.');
      return args.reduce((acc, item) => acc + item, 0) / args.length;
    },
  ],
  [
    'mean',
    (args) => {
      if (args.length === 0) throw new MathExpressionError('mean() requires at least 1 argument.');
      return args.reduce((acc, item) => acc + item, 0) / args.length;
    },
  ],
]);

function tokenizeMath(expression: string): MathToken[] {
  const tokens: MathToken[] = [];
  let index = 0;

  while (index < expression.length) {
    const char = expression[index]!;
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }

    if (char === '(') {
      tokens.push({ kind: 'lparen' });
      index += 1;
      continue;
    }
    if (char === ')') {
      tokens.push({ kind: 'rparen' });
      index += 1;
      continue;
    }
    if (char === ',') {
      tokens.push({ kind: 'comma' });
      index += 1;
      continue;
    }

    if (char === '*' && expression[index + 1] === '*') {
      tokens.push({ kind: 'op', op: '^' });
      index += 2;
      continue;
    }

    if (
      char === '+' ||
      char === '-' ||
      char === '*' ||
      char === '/' ||
      char === '%' ||
      char === '^'
    ) {
      tokens.push({ kind: 'op', op: char });
      index += 1;
      continue;
    }

    if (/\d/.test(char) || (char === '.' && /\d/.test(expression[index + 1] ?? ''))) {
      const slice = expression.slice(index);
      const match = /^(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?/.exec(slice);
      if (!match) {
        throw new MathExpressionError(`Invalid numeric literal near "${slice.slice(0, 16)}".`);
      }
      const cleaned = match[0].replaceAll('_', '');
      const value = Number(cleaned);
      if (!Number.isFinite(value)) {
        throw new MathExpressionError(`Numeric literal "${match[0]}" is out of range.`);
      }
      tokens.push({ kind: 'number', value, raw: cleaned });
      index += match[0].length;
      continue;
    }

    if (/[a-zA-Z_]/.test(char)) {
      const slice = expression.slice(index);
      const match = /^[a-zA-Z_][a-zA-Z0-9_]*/.exec(slice);
      if (!match) {
        throw new MathExpressionError(`Unexpected identifier near "${slice.slice(0, 16)}".`);
      }
      tokens.push({ kind: 'ident', name: match[0].toLowerCase() });
      index += match[0].length;
      continue;
    }

    throw new MathExpressionError(`Unsupported character "${char}" at position ${index}.`);
  }

  return tokens;
}

function normalizePrecision(value: number): number {
  if (!Number.isFinite(value)) {
    throw new MathExpressionError('Expression evaluated to a non-finite number.');
  }
  if (Object.is(value, -0)) return 0;
  // Eliminate IEEE-754 noise such as 0.1 + 0.2 === 0.30000000000000004 while preserving scale.
  if (Math.abs(value) > 1e-9 && Math.abs(value) < 1e12) {
    return Number(value.toPrecision(12));
  }
  return value;
}

/**
 * Safe deterministic recursive-descent math parser.
 * Never invokes eval() or new Function().
 */
export function evaluateMathExpression(rawExpression: string): {
  value: number;
  normalizedExpression: string;
} {
  const trimmed = rawExpression.trim();
  if (!trimmed) {
    throw new MathExpressionError('Mathematical expression must not be empty.');
  }
  if (trimmed.length > 2000) {
    throw new MathExpressionError(
      'Mathematical expression exceeds maximum length of 2000 characters.',
    );
  }

  const tokens = tokenizeMath(trimmed);
  if (tokens.length === 0) {
    throw new MathExpressionError('Mathematical expression contains no evaluable tokens.');
  }

  let cursor = 0;
  let depth = 0;

  const peek = (): MathToken | undefined => tokens[cursor];
  const consume = (): MathToken => {
    const token = tokens[cursor];
    if (!token) throw new MathExpressionError('Unexpected end of expression.');
    cursor += 1;
    return token;
  };

  const parseExpression = (): number => {
    depth += 1;
    if (depth > 64) {
      throw new MathExpressionError('Expression exceeds maximum nesting depth of 64.');
    }
    try {
      let left = parseTerm();
      while (true) {
        const next = peek();
        if (next?.kind === 'op' && (next.op === '+' || next.op === '-')) {
          consume();
          const right = parseTerm();
          left = next.op === '+' ? left + right : left - right;
          if (!Number.isFinite(left)) {
            throw new MathExpressionError('Arithmetic overflow during addition/subtraction.');
          }
        } else {
          break;
        }
      }
      return left;
    } finally {
      depth -= 1;
    }
  };

  const parseTerm = (): number => {
    let left = parseUnary();
    while (true) {
      const next = peek();
      if (next?.kind === 'op' && (next.op === '*' || next.op === '/' || next.op === '%')) {
        consume();
        const right = parseUnary();
        if ((next.op === '/' || next.op === '%') && right === 0) {
          throw new MathExpressionError('Division or modulo by zero is undefined.');
        }
        left = next.op === '*' ? left * right : next.op === '/' ? left / right : left % right;
        if (!Number.isFinite(left)) {
          throw new MathExpressionError('Arithmetic overflow during multiplication/division.');
        }
      } else {
        break;
      }
    }
    return left;
  };

  const parseUnary = (): number => {
    const next = peek();
    if (next?.kind === 'op' && (next.op === '+' || next.op === '-')) {
      consume();
      const operand = parseUnary();
      return next.op === '-' ? -operand : operand;
    }
    return parsePower();
  };

  const parsePower = (): number => {
    const base = parsePrimary();
    const next = peek();
    if (next?.kind === 'op' && next.op === '^') {
      consume();
      const exponent = parseUnary();
      const result = base ** exponent;
      if (!Number.isFinite(result)) {
        throw new MathExpressionError('Exponentiation resulted in a non-finite number.');
      }
      return result;
    }
    return base;
  };

  const parsePrimary = (): number => {
    const token = consume();
    if (token.kind === 'number') {
      return token.value;
    }

    if (token.kind === 'lparen') {
      const inner = parseExpression();
      const closing = peek();
      if (closing?.kind !== 'rparen') {
        throw new MathExpressionError('Unbalanced parentheses: missing closing ")".');
      }
      consume();
      return inner;
    }

    if (token.kind === 'ident') {
      if (peek()?.kind === 'lparen') {
        const fn = MATH_FUNCTIONS.get(token.name);
        if (!fn) {
          throw new MathExpressionError(`Unsupported mathematical function "${token.name}".`);
        }
        consume(); // '('
        const args: number[] = [];
        if (peek()?.kind !== 'rparen') {
          while (true) {
            args.push(parseExpression());
            if (peek()?.kind === 'comma') {
              consume();
            } else {
              break;
            }
          }
        }
        if (peek()?.kind !== 'rparen') {
          throw new MathExpressionError(`Missing closing ")" for function "${token.name}()".`);
        }
        consume(); // ')'
        const result = fn(args);
        if (!Number.isFinite(result)) {
          throw new MathExpressionError(`Function "${token.name}()" produced a non-finite value.`);
        }
        return result;
      }

      const constant = MATH_CONSTANTS.get(token.name);
      if (constant === undefined) {
        throw new MathExpressionError(`Unknown identifier "${token.name}".`);
      }
      return constant;
    }

    throw new MathExpressionError('Unexpected token in mathematical expression.');
  };

  const rawValue = parseExpression();
  if (cursor < tokens.length) {
    throw new MathExpressionError('Unexpected trailing tokens in mathematical expression.');
  }

  const normalizedExpression = tokens
    .map((token) => {
      if (token.kind === 'number') return token.raw;
      if (token.kind === 'ident') return token.name;
      if (token.kind === 'op') return ` ${token.op} `;
      if (token.kind === 'lparen') return '(';
      if (token.kind === 'rparen') return ')';
      return ', ';
    })
    .join('')
    .replace(/\s+/g, ' ')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .trim();

  return {
    value: normalizePrecision(rawValue),
    normalizedExpression,
  };
}

