/**
 * Code checks for Python files changed by an agent, run by `ai-guard verify`
 * (and so by the Stop hook and the MCP verify tool) and by the PostToolUse hook.
 *
 * They are the Python counterparts of the ESLint rules agents trip over most:
 * unfinished code (stubs and "rest of the code unchanged" elisions), swallowed
 * exceptions, hardcoded secrets, and injection-prone calls. They work on the
 * tolerant lexer in ../integrity/py-source.ts, never execute anything, and are
 * tuned for precision: when the shape is ambiguous they stay quiet.
 */

import path from 'path';
import { scanPython, type PyLogicalLine, type PySource } from '../integrity/py-source.js';
import { isPythonTestSupportPath } from '../integrity/py-facts.js';
import { elisionStrength, NOT_IMPLEMENTED_MESSAGE, OVERRIDE_CONTRACT, STUB_COMMENT_PATTERN } from '../../../src/utils/placeholder-text.js';
import { isHardcodedSecret, providerKey } from '../../../src/rules/security/no-hardcoded-secret.js';

export type PythonCheck =
  | 'placeholder-implementation'
  | 'empty-except'
  | 'hardcoded-secret'
  | 'sql-string-format'
  | 'shell-injection'
  | 'eval-dynamic'
  | 'unsafe-yaml-load'
  | 'tls-verify-disabled'
  | 'undeclared-import';

export interface PythonIssue {
  /** Virtual rule ID, e.g. ai-guard/python/empty-except. */
  ruleId: `ai-guard/python/${PythonCheck}`;
  severity: 'error' | 'warning';
  line: number;
  endLine: number;
  message: string;
  remediation: string;
}

export const PYTHON_CHECKS: Record<PythonCheck, { severity: 'error' | 'warning'; remediation: string }> = {
  'placeholder-implementation': {
    severity: 'error',
    remediation: 'Implement the function, or restore the code that the comment stands in for. If it is meant to be abstract, decorate it with @abstractmethod.',
  },
  'empty-except': {
    severity: 'error',
    remediation: 'Handle the error, re-raise it with context, or catch the specific exception you expect and say in a comment why ignoring it is safe.',
  },
  'hardcoded-secret': {
    severity: 'error',
    remediation: 'Read the value from the environment (os.environ["NAME"]) or a secret manager, and rotate the exposed credential.',
  },
  'sql-string-format': {
    severity: 'error',
    remediation: 'Pass values as query parameters (cursor.execute("... WHERE id = %s", (user_id,))) instead of formatting them into the SQL string.',
  },
  'shell-injection': {
    severity: 'error',
    remediation: 'Pass the command as a list without shell=True (subprocess.run(["git", "log", ref])), or quote each value with shlex.quote.',
  },
  'eval-dynamic': {
    severity: 'error',
    remediation: 'Parse the data instead (json.loads, ast.literal_eval) or dispatch through a dict of allowed functions.',
  },
  'unsafe-yaml-load': {
    severity: 'warning',
    remediation: 'Use yaml.safe_load(...) (or Loader=yaml.SafeLoader).',
  },
  'tls-verify-disabled': {
    severity: 'warning',
    remediation: 'Keep certificate verification on; to trust a private CA, pass verify="/path/to/ca-bundle.pem".',
  },
  'undeclared-import': {
    severity: 'warning',
    remediation: 'Add the package that provides this module to requirements.txt / pyproject.toml, or fix the module name if it does not exist.',
  },
};

export function pythonIssue(check: PythonCheck, line: number, endLine: number, message: string): PythonIssue {
  const meta = PYTHON_CHECKS[check];
  return { ruleId: `ai-guard/python/${check}`, severity: meta.severity, line, endLine, message, remediation: meta.remediation };
}

// ─── String-aware helpers ─────────────────────────────────────────────────────

const LITERAL_CHAR = '\u0001';

/**
 * `code` with every string literal's characters (quotes included) replaced by
 * LITERAL_CHAR, same length, so patterns can be matched on code only and the
 * positions still index into `code`.
 */
export function maskStrings(code: string): string {
  let out = '';
  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    if (ch === '"' || ch === "'") {
      const triple = code[i + 1] === ch && code[i + 2] === ch;
      const quote = triple ? ch.repeat(3) : ch;
      let j = i + quote.length;
      while (j < code.length) {
        if (code[j] === '\\') { j += 2; continue; }
        if (code.startsWith(quote, j)) { j += quote.length; break; }
        j++;
      }
      const end = Math.min(j, code.length);
      out += LITERAL_CHAR.repeat(end - i);
      i = end;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

interface Arg { text: string; masked: string }

/** Arguments of the call whose `(` is at `open` (positions in both code and masked). */
function callArgs(code: string, masked: string, open: number): Arg[] {
  const args: Arg[] = [];
  let depth = 0;
  let start = open + 1;
  for (let k = open; k < masked.length; k++) {
    const c = masked[k];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth === 0) {
        if (code.slice(start, k).trim() !== '') args.push({ text: code.slice(start, k).trim(), masked: masked.slice(start, k).trim() });
        return args;
      }
    } else if (c === ',' && depth === 1) {
      args.push({ text: code.slice(start, k).trim(), masked: masked.slice(start, k).trim() });
      start = k + 1;
    }
  }
  if (code.slice(start).trim() !== '') args.push({ text: code.slice(start).trim(), masked: masked.slice(start).trim() });
  return args;
}

const isKeywordArg = (a: Arg): boolean => /^[A-Za-z_]\w*\s*=(?!=)/.test(a.masked) || a.masked.startsWith('*');
const positional = (args: Arg[]): Arg[] => args.filter((a) => !isKeywordArg(a));
const keyword = (args: Arg[], name: string): Arg | undefined => args.find((a) => new RegExp(`^${name}\\s*=(?!=)`).test(a.masked));

/**
 * One string literal and nothing else (implicit concatenation of literals counts).
 * Not a single regex: `(?:\u0001+\s*)+$` backtracks exponentially on `'''…''' % x`.
 */
function isLiteralOnly(masked: string): boolean {
  return masked.includes(LITERAL_CHAR) && masked.replace(new RegExp(`[rRuUbB]{0,2}${LITERAL_CHAR}+`, 'g'), '').trim() === '';
}

/** f-string literals in an expression whose interpolations are not all UPPER_CASE constants. */
function hasInterpolation(text: string): boolean {
  // `[^\\]` (not `[\s\S]`) after the escape branch: overlapping branches backtrack exponentially on backslashes.
  const re = /(?:^|[^\w])([rR]?[fF][rR]?)("""|'''|"|')((?:\\[\s\S]|(?!\2)[^\\])*?)\2/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const fields = [...m[3].replace(/\{\{|\}\}/g, '').matchAll(/\{([^{}]*)\}/g)].map((f) => f[1].split(/[!:=]/)[0].trim());
    if (fields.some((f) => f !== '' && !/^[A-Z][A-Z0-9_]*$/.test(f))) return true;
  }
  return false;
}

/**
 * The expression builds a string from values at run time: an f-string with
 * interpolations, `"..." % x`, `"...".format(x)` or `"..." + x`.
 */
function isDynamicString(arg: Arg): boolean {
  if (hasInterpolation(arg.text)) return true;
  const m = arg.masked;
  return new RegExp(`${LITERAL_CHAR}\\s*%`).test(m)
    || new RegExp(`${LITERAL_CHAR}\\s*\\.\\s*format\\s*\\(`).test(m)
    || new RegExp(`${LITERAL_CHAR}\\s*\\+|\\+\\s*[rRuUbBfF]{0,2}${LITERAL_CHAR}`).test(m);
}

const SQL_TEXT = /\bselect\b[\s\S]*\bfrom\b|\binsert\s+(?:or\s+\w+\s+)?into\b|\bupdate\b[\s\S]*\bset\b|\bdelete\s+from\b|\b(?:create|drop|alter|truncate)\s+(?:table|index|view|database|schema)\b/i;

// ─── Blocks ───────────────────────────────────────────────────────────────────

interface Block {
  /** Index of the header line. */
  header: number;
  /** Code after the header's colon on the same line (`def f(): pass`). */
  inline: string;
  /** Direct child statements (bare), or the inline body split on `;`. */
  statements: Array<{ bare: string; code: string; line: number }>;
  /** Any child more deeply nested than the first child. */
  nested: boolean;
  /** Last physical line of the block. */
  endLine: number;
}

function blockOf(lines: PyLogicalLine[], i: number): Block {
  const header = lines[i];
  const colon = depthZeroColon(header.bare);
  const codeColon = depthZeroColon(header.code);
  const inline = colon >= 0 ? header.bare.slice(colon + 1).trim() : '';
  const inlineCode = codeColon >= 0 ? header.code.slice(codeColon + 1).trim() : '';
  if (inline !== '') {
    const bareParts = inline.split(';').map((s) => s.trim()).filter(Boolean);
    const codeParts = inlineCode.split(';').map((s) => s.trim()).filter(Boolean);
    return {
      header: i, inline,
      statements: bareParts.map((bare, k) => ({ bare, code: codeParts[k] ?? bare, line: header.line })),
      nested: false, endLine: header.endLine,
    };
  }
  const statements: Block['statements'] = [];
  let nested = false;
  let childIndent = -1;
  let endLine = header.endLine;
  for (let k = i + 1; k < lines.length && lines[k].indent > header.indent; k++) {
    if (childIndent < 0) childIndent = lines[k].indent;
    if (lines[k].indent > childIndent) nested = true;
    else statements.push({ bare: lines[k].bare, code: lines[k].code, line: lines[k].line });
    endLine = lines[k].endLine;
  }
  return { header: i, inline, statements, nested, endLine };
}

/** Index of the `:` that ends a compound statement header, or -1. */
function depthZeroColon(text: string): number {
  let depth = 0;
  for (let k = 0; k < text.length; k++) {
    const c = text[k];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth = Math.max(0, depth - 1);
    else if (c === ':' && depth === 0 && text[k + 1] !== '=') return k;
  }
  return -1;
}

function commentsBetween(src: PySource, from: number, to: number): string[] {
  return src.comments.filter((c) => c.line >= from && c.line <= to).map((c) => c.text);
}

// ─── Unfinished code ──────────────────────────────────────────────────────────

const DOCSTRING = /^[rRuUbB]{0,2}""$/;
const TRIVIAL = /^(?:pass|\.\.\.|return(?:\s+(?:None|True|False|0|""|\[\]|\{\}|\(\)))?|raise\s+NotImplementedError(?:\s*\(.*\))?)$/;
const ABSTRACT_DECORATOR = /^@(?:(?:abc|typing|typing_extensions)\.)?(?:abstractmethod|abstractproperty|abstractclassmethod|abstractstaticmethod|overload)\b|^@(?:functools\.)?singledispatch(?:method)?\b|\.register\b/;
const ABSTRACT_CLASS_NAME = /^(?:Base|Abstract)[A-Z_]|(?:Base|Mixin|Interface|Protocol|ABC)$/;
const DOCSTRING_STUB_MARKER = /\b(?:todo|fixme|tbd|not yet implemented|not implemented yet|to be implemented|implement (?:this|me|later))\b/i;
const ABSTRACT_BASES =/\b(?:Protocol|ABC|ABCMeta|abc\.ABC)\b|metaclass\s*=/;

interface FunctionContext { decorators: string[]; className: string | null; classBases: string }

function functionContext(lines: PyLogicalLine[], i: number): FunctionContext {
  const decorators: string[] = [];
  for (let k = i - 1; k >= 0 && lines[k].indent === lines[i].indent && lines[k].bare.startsWith('@'); k--) decorators.push(lines[k].bare);
  for (let k = i - 1; k >= 0; k--) {
    if (lines[k].indent >= lines[i].indent) continue;
    const m = /^class\s+([A-Za-z_]\w*)\s*(?:\((.*)\))?\s*:/.exec(lines[k].bare);
    return m ? { decorators, className: m[1], classBases: m[2] ?? '' } : { decorators, className: null, classBases: '' };
  }
  return { decorators, className: null, classBases: '' };
}

function checkStubs(src: PySource, out: PythonIssue[]): void {
  const { lines } = src;
  for (let i = 0; i < lines.length; i++) {
    const m = /^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(lines[i].bare);
    if (!m) continue;
    const block = blockOf(lines, i);
    if (block.nested || block.statements.length === 0) continue;
    const [first, ...rest] = block.statements;
    const docstring = DOCSTRING.test(first.bare) ? first.code : '';
    const body = docstring ? rest : block.statements;
    if (body.length === 0 || body.length > 1 || !TRIVIAL.test(body[0].bare)) continue;
    const ctx = functionContext(lines, i);
    if (ctx.decorators.some((d) => ABSTRACT_DECORATOR.test(d))) continue;
    if (ctx.className && (ABSTRACT_CLASS_NAME.test(ctx.className) || ABSTRACT_BASES.test(ctx.classBases))) continue;

    const raises = /^raise\s+NotImplementedError/.test(body[0].bare);
    const raiseMessage = raises ? body[0].code.replace(/^raise\s+NotImplementedError\s*/, '') : '';
    const comments = commentsBetween(src, lines[i].line, block.endLine).join('\n');
    // A method's "not implemented" message is the usual base-class contract unless it says "yet"/TODO.
    const messageCounts = !ctx.className || /\b(?:yet|todo|tbd|fixme)\b/i.test(raiseMessage);
    if (OVERRIDE_CONTRACT.test(comments) || OVERRIDE_CONTRACT.test(raiseMessage) || OVERRIDE_CONTRACT.test(docstring)) continue;

    // Docstrings and raise messages are prose ("Stub method. Not used for X.", "...outside a stub
    // module..."), so only unambiguous markers count there; comments use the JavaScript rule's set.
    const messageText = stringLiteralText(raiseMessage);
    const marked = STUB_COMMENT_PATTERN.test(comments) || DOCSTRING_STUB_MARKER.test(docstring)
      || (messageCounts && (DOCSTRING_STUB_MARKER.test(messageText) || NOT_IMPLEMENTED_MESSAGE.test(messageText)));
    // A top-level function that only raises NotImplementedError is unfinished; a method may be a base
    // contract, and a nested one is usually a fallback (`except ImportError: def f(): raise NotImplementedError`).
    // An explanatory message ("IDNA 2008 does not use nameprep") makes the raise a deliberate answer.
    const bareRaise = raises && (raiseMessage.replace(/[()\s]/g, '') === '' || NOT_IMPLEMENTED_MESSAGE.test(stringLiteralText(raiseMessage)));
    if (!marked && !(bareRaise && !ctx.className && lines[i].indent === 0)) continue;
    const what = raises ? 'only raises NotImplementedError' : `is only \`${body[0].bare}\``;
    out.push(pythonIssue('placeholder-implementation', lines[i].line, block.endLine,
      `\`${m[1]}\` is a stub: its body ${what}${marked ? ' and is marked as unfinished' : ''}. Calls will silently do nothing or fail at run time.`));
  }
}

/** First logical line starting after physical line `line` (lines are in order). */
function firstLineAfter(lines: PyLogicalLine[], line: number): PyLogicalLine | undefined {
  let lo = 0;
  let hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].line > line) hi = mid;
    else lo = mid + 1;
  }
  return lines[lo];
}

/** The text of the string literals in an expression, joined (`("not " "implemented")` → `not implemented`). */
function stringLiteralText(expr: string): string {
  return [...expr.matchAll(/[rRuUbB]{0,2}("""|'''|"|')((?:\\[\s\S]|(?!\1)[^\\])*?)\1/g)].map((m) => m[2]).join('').trim();
}

function checkElisions(src: PySource, out: PythonIssue[]): void {
  // Consecutive own-line comments at one column are one paragraph: judge the paragraph, not its
  // last line ("...as used for the" / "# other tests." is prose, not an elision).
  const own = src.comments.filter((c) => c.ownLine);
  const paragraphs: Array<typeof own> = [];
  for (const c of own) {
    const last = paragraphs[paragraphs.length - 1];
    const prev = last?.[last.length - 1];
    if (prev && prev.line === c.line - 1 && prev.column === c.column) last.push(c);
    else paragraphs.push([c]);
  }
  for (const paragraph of paragraphs) {
    const comment = paragraph[paragraph.length - 1];
    const text = paragraph.map((c) => c.text.replace(/^#+/, '').trim()).join(' ').trim().toLowerCase();
    const strength = elisionStrength(text);
    if (!strength) continue;
    if (strength === 'weak') {
      // A weak marker counts only when the block ends right after it.
      const next = firstLineAfter(src.lines, comment.line);
      if (next && next.indent >= comment.column) continue;
    }
    out.push(pythonIssue('placeholder-implementation', paragraph[0].line, comment.line,
      `The comment "${paragraph.map((c) => c.text.trim()).join(' ')}" stands in for code that is not there. Code was likely dropped when the file was rewritten.`));
  }
}

// ─── Swallowed exceptions ─────────────────────────────────────────────────────

function checkEmptyExcept(src: PySource, out: PythonIssue[]): void {
  const { lines } = src;
  for (let i = 0; i < lines.length; i++) {
    const m = /^except\*?\s*(.*)$/.exec(lines[i].bare);
    if (!m) continue;
    const colon = depthZeroColon(m[1]);
    const clause = (colon >= 0 ? m[1].slice(0, colon) : m[1]).replace(/\s+as\s+\w+\s*$/, '').trim();
    const broad = clause === '' || /(?:^|[(,\s.])(?:Base)?Exception\s*(?:[),]|$)/.test(clause);
    if (!broad) continue;
    const block = blockOf(lines, i);
    if (block.nested || block.statements.length === 0) continue;
    if (!block.statements.every((s) => s.bare === 'pass' || s.bare === '...')) continue;
    if (commentsBetween(src, lines[i].line, block.endLine).some((c) => c.trim() !== '')) continue;
    out.push(pythonIssue('empty-except', lines[i].line, block.endLine,
      `\`except${clause ? ' ' + clause : ''}: pass\` silently discards every error, including bugs${clause === '' || /BaseException/.test(clause) ? ', KeyboardInterrupt and SystemExit' : ''}.`));
  }
}

// ─── Hardcoded secrets ────────────────────────────────────────────────────────

const STRING_LITERAL = String.raw`[rRuUbBfF]{0,2}(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')`;

function literalValue(literal: string): string | null {
  const m = /^([rRuUbBfF]{0,2})("""|'''|"|')([\s\S]*)\2$/.exec(literal.trim());
  if (!m) return null;
  if (/[fF]/.test(m[1]) && /\{(?!\{)/.test(m[3])) return null;
  return m[3];
}

function checkSecrets(src: PySource, repoPath: string, out: PythonIssue[]): void {
  const inTestFile = isPythonTestSupportPath(repoPath);
  const report = (line: PyLogicalLine, name: string, value: string | null, quoted: boolean): void => {
    if (value === null || !isHardcodedSecret(name, value, { quoted, inTestFile })) return;
    const env = name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').toUpperCase();
    out.push(pythonIssue('hardcoded-secret', line.line, line.endLine,
      `Possible hardcoded secret in \`${name}\`. Read it from the environment instead (os.environ["${env}"]).`));
  };
  for (const line of src.lines) {
    const code = line.code;
    if (!/['"]/.test(code)) continue;
    // NAME = "value", self.api_key: str = "value", settings["api_key"] = "value"
    const assign = SECRET_ASSIGN.exec(code);
    if (assign) {
      if (assign[2]) report(line, literalValue(assign[2]) ?? '', literalValue(assign[3]), true);
      else report(line, assign[1].split('.').pop() ?? assign[1], literalValue(assign[3]), false);
      continue;
    }
    // Matches must start in code, not inside a string (a docstring that shows `f(api_key="...")`).
    const masked = maskStrings(code);
    // f(api_key="value"), def f(token: str = "value")
    for (const kw of code.matchAll(SECRET_KEYWORD)) {
      if (masked[kw.index ?? 0] === LITERAL_CHAR) continue;
      report(line, kw[1], literalValue(kw[2]), false);
    }
    // stripe.StripeClient("sk_live_…"): no name to go by, so only complete provider keys count
    for (const arg of inTestFile ? [] : code.matchAll(POSITIONAL_LITERAL)) {
      const at = (arg.index ?? 0) + arg[0].indexOf(arg[1]);
      if (masked[arg.index ?? 0] === LITERAL_CHAR) continue;
      const key = providerKey(literalValue(code.slice(at, at + arg[1].length)) ?? '');
      if (key) {
        out.push(pythonIssue('hardcoded-secret', line.line, line.endLine,
          `Hardcoded ${key.provider} key in a call. Read it from the environment instead (os.environ["${key.envName}"]), and revoke this key if it was ever committed.`));
      }
    }
    // {"api_key": "value"}
    for (const entry of code.matchAll(SECRET_DICT_ENTRY)) {
      if (masked[entry.index ?? 0] === LITERAL_CHAR) continue;
      const key = literalValue(entry[1]);
      if (key !== null) report(line, key, literalValue(entry[2]), true);
    }
  }
}

const SECRET_ASSIGN = new RegExp(String.raw`^([A-Za-z_][\w.]*)(?:\[\s*(${STRING_LITERAL})\s*\])?\s*(?::[^=]+)?=(?!=)\s*(${STRING_LITERAL})\s*$`);
const SECRET_KEYWORD = new RegExp(String.raw`[(,]\s*([A-Za-z_]\w*)\s*(?::\s*[\w.\[\], |]+)?=(?!=)\s*(${STRING_LITERAL})\s*(?=[,)])`, 'g');
const POSITIONAL_LITERAL = new RegExp(String.raw`[(,]\s*(${STRING_LITERAL})\s*(?=[,)])`, 'g');
const SECRET_DICT_ENTRY = new RegExp(String.raw`[{,]\s*(${STRING_LITERAL})\s*:\s*(${STRING_LITERAL})\s*(?=[,}])`, 'g');

// ─── Injection-prone calls ────────────────────────────────────────────────────

function checkCalls(src: PySource, repoPath: string, out: PythonIssue[]): void {
  const isSetupScript = path.posix.basename(repoPath.replace(/\\/g, '/')) === 'setup.py';
  const inTestFile = isPythonTestSupportPath(repoPath);
  /** eval/exec defined or bound by the module itself (def eval, eval = ..., from x import eval). */
  const ownDefinitions = new Set<string>();
  for (const l of src.lines) {
    const m = /^(?:(?:async\s+)?def\s+(eval|exec)\b|(eval|exec)\s*=(?!=)|from\s+[\w.]+\s+import\b.*\b(eval|exec)\b)/.exec(l.bare);
    if (m) ownDefinitions.add(m[1] ?? m[2] ?? m[3]);
  }
  /** Names assigned a dynamically built SQL string: name -> line. */
  const dynamicSql = new Map<string, PyLogicalLine>();
  const reportedSql = new Set<PyLogicalLine>();

  for (const line of src.lines) {
    const code = line.code;
    const masked = maskStrings(code);

    const assign = /^([A-Za-z_]\w*)\s*(?::[^=]+)?=(?!=)\s*/.exec(masked);
    if (assign) {
      const rhs = { text: code.slice(assign[0].length), masked: masked.slice(assign[0].length) };
      if (isDynamicString(rhs) && SQL_TEXT.test(rhs.text)) dynamicSql.set(assign[1], line);
      else dynamicSql.delete(assign[1]);
    }

    for (const call of masked.matchAll(/(?:\.\s*(execute|executemany|executescript|mogrify|raw)|(?<![\w.])(?:(?:sqlalchemy|sa)\.)?(text)|(?<![\w])(?:pd\.|pandas\.)?(read_sql(?:_query)?))\s*\(/g)) {
      const args = callArgs(code, masked, (call.index ?? 0) + call[0].length - 1);
      const sql = positional(args)[0];
      if (!sql) continue;
      if (isDynamicString(sql) && SQL_TEXT.test(sql.text)) {
        // execute(text(f"...")) is one problem, not two.
        if (reportedSql.has(line)) continue;
        reportedSql.add(line);
        out.push(pythonIssue('sql-string-format', line.line, line.endLine,
          'SQL built by string formatting is passed to the database. Values in the string can change the query (SQL injection).'));
      } else if (/^[A-Za-z_]\w*$/.test(sql.masked) && dynamicSql.has(sql.masked)) {
        const origin = dynamicSql.get(sql.masked)!;
        if (reportedSql.has(origin)) continue;
        reportedSql.add(origin);
        out.push(pythonIssue('sql-string-format', origin.line, origin.endLine,
          `\`${sql.masked}\` is SQL built by string formatting and is executed on line ${line.line}. Values in the string can change the query (SQL injection).`));
      }
    }

    for (const call of masked.matchAll(/(?<![\w.])(?:subprocess\s*\.\s*(run|call|check_call|check_output|Popen|getoutput|getstatusoutput)|os\s*\.\s*(system|popen))\s*\(/g)) {
      const args = callArgs(code, masked, (call.index ?? 0) + call[0].length - 1);
      const command = positional(args)[0];
      if (!command || !isDynamicString(command)) continue;
      const alwaysShell = call[2] !== undefined || call[1] === 'getoutput' || call[1] === 'getstatusoutput';
      const shellArg = keyword(args, 'shell');
      if (!alwaysShell && !(shellArg && /=\s*True\b/.test(shellArg.masked))) continue;
      out.push(pythonIssue('shell-injection', line.line, line.endLine,
        `A shell command is built from run-time values (${call[1] ?? call[2]}${alwaysShell ? '' : ' with shell=True'}). A value containing ; or $( ) runs extra commands.`));
    }

    // Tests eval/exec generated code on purpose (round-trips, grammar tests); setup.py reads its version.
    if (!isSetupScript && !inTestFile) {
      for (const call of masked.matchAll(/(?<![\w.])(eval|exec)\s*\(/g)) {
        // `def eval(image, *args):` (PIL) or a module's own eval: not the builtin.
        if (/\bdef\s+$/.test(masked.slice(0, call.index)) || ownDefinitions.has(call[1])) continue;
        const args = callArgs(code, masked, (call.index ?? 0) + call[0].length - 1);
        const first = positional(args)[0];
        if (!first || isLiteralOnly(first.masked)) continue;
        out.push(pythonIssue('eval-dynamic', line.line, line.endLine,
          `\`${call[1]}()\` runs code built at run time. Anyone who controls the value can run arbitrary Python.`));
      }
    }

    for (const call of masked.matchAll(/(?<![\w.])yaml\s*\.\s*(load|load_all)\s*\(/g)) {
      const args = callArgs(code, masked, (call.index ?? 0) + call[0].length - 1);
      const loader = keyword(args, 'Loader')?.masked.replace(/^Loader\s*=\s*/, '') ?? positional(args)[1]?.masked;
      if (loader && !/\b(?:Unsafe|Full)?Loader\b/.test(loader.replace(/\b(?:C?Safe|Base)Loader\b/g, ''))) continue;
      out.push(pythonIssue('unsafe-yaml-load', line.line, line.endLine, loader
        ? `\`yaml.${call[1]}\` with ${loader} can construct arbitrary Python objects from the document.`
        : `\`yaml.${call[1]}\` without a Loader raises TypeError on PyYAML 6 and constructs arbitrary objects on older versions.`));
    }

    // requests/httpx/boto3-style clients only: other libraries use `verify` for unrelated flags
    // (numpy's array_function_dispatch(verify=False), signature checks).
    const tlsOff = /^[\w.]+\.verify\s*=\s*False$/.test(masked)
      || [...masked.matchAll(/[(,]\s*verify\s*=\s*False\b/g)].some((m) => HTTP_CALL.test(calleeAt(masked, m.index ?? 0)));
    if (tlsOff) {
      out.push(pythonIssue('tls-verify-disabled', line.line, line.endLine,
        '`verify=False` turns off TLS certificate checks; anyone on the network path can read or change the traffic.'));
    }
  }
}

/** Callees that make HTTP(S) requests or build clients that do. */
const HTTP_CALL = /(?:^|\.)(?:get|post|put|patch|delete|head|options|request|stream|send|urlopen|Client|AsyncClient|Session|ClientSession|TCPConnector|PoolManager|HTTPSConnectionPool|client|resource)$/;

/** Dotted name of the call whose argument list contains `index` (the `(` or `,` before an argument). */
function calleeAt(masked: string, index: number): string {
  let depth = 0;
  for (let k = index; k >= 0; k--) {
    const c = masked[k];
    if (c === ')' || c === ']' || c === '}') depth++;
    else if (c === '[' || c === '{') depth--;
    else if (c === '(') {
      if (depth === 0) {
        const before = masked.slice(0, k);
        if (/\bdef\s+\w+\s*$/.test(before)) return '';
        return /([\w.]+)\s*$/.exec(before)?.[1] ?? '';
      }
      depth--;
    }
  }
  return '';
}

// ─── Entry point ──────────────────────────────────────────────────────────────

/** True for files these checks apply to: Python sources, not type stubs. */
export function isCheckablePython(repoPath: string): boolean {
  return /\.py$/i.test(repoPath);
}

/** Findings in one Python file, in line order. Never throws on malformed input. */
export function checkPython(text: string, repoPath: string): PythonIssue[] {
  if (!isCheckablePython(repoPath)) return [];
  const src = scanPython(text);
  const out: PythonIssue[] = [];
  if (!isPythonTestSupportPath(repoPath)) checkStubs(src, out);
  checkElisions(src, out);
  checkEmptyExcept(src, out);
  checkSecrets(src, repoPath, out);
  checkCalls(src, repoPath, out);
  return out.sort((a, b) => a.line - b.line || a.ruleId.localeCompare(b.ruleId));
}
