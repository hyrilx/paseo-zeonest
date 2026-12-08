export interface FormulaEvalContext {
  /** Primary parsed JSON response body (also unwrapped as top-level properties when object). */
  res: unknown;
  /** Optional secondary parsed JSON response body. */
  res2?: unknown;
  /** Lowercased response headers map. */
  headers?: Readonly<Record<string, string>>;
  /** Primary HTTP status code. */
  status?: number;
  /** Current timestamp in ms. */
  nowMs?: number;
}

export type FormulaValidationResult =
  | { ok: true }
  | { ok: false; error: string };

export interface JsonFieldSuggestion {
  path: string;
  preview: string;
  valueType: "number" | "string" | "boolean" | "null" | "array" | "object";
  numericValue: number | null;
}

type TokenType =
  | "number"
  | "string"
  | "ident"
  | "op"
  | "lparen"
  | "rparen"
  | "lbracket"
  | "rbracket"
  | "dot"
  | "qdot"
  | "comma"
  | "question"
  | "colon"
  | "eof";

interface Token {
  type: TokenType;
  value: string;
  pos: number;
}

type AstNode =
  | { kind: "literal"; value: unknown }
  | { kind: "ident"; name: string }
  | { kind: "member"; object: AstNode; property: string }
  | { kind: "index"; object: AstNode; index: AstNode }
  | { kind: "call"; name: string; args: AstNode[] }
  | { kind: "unary"; op: "-" | "+" | "!"; arg: AstNode }
  | { kind: "binary"; op: string; left: AstNode; right: AstNode }
  | { kind: "ternary"; cond: AstNode; thenBranch: AstNode; elseBranch: AstNode };

const MAX_EXPRESSION_LENGTH = 1024;
const MAX_AST_DEPTH = 40;
const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);

function tokenize(input: string): Token[] {
  if (input.length > MAX_EXPRESSION_LENGTH) {
    throw new Error(`公式长度超过上限（${MAX_EXPRESSION_LENGTH} 字符）`);
  }
  const tokens: Token[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    const start = i;

    if (ch === "(") {
      tokens.push({ type: "lparen", value: ch, pos: start });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen", value: ch, pos: start });
      i += 1;
      continue;
    }
    if (ch === "[") {
      tokens.push({ type: "lbracket", value: ch, pos: start });
      i += 1;
      continue;
    }
    if (ch === "]") {
      tokens.push({ type: "rbracket", value: ch, pos: start });
      i += 1;
      continue;
    }
    if (ch === ",") {
      tokens.push({ type: "comma", value: ch, pos: start });
      i += 1;
      continue;
    }
    if (ch === ":") {
      tokens.push({ type: "colon", value: ch, pos: start });
      i += 1;
      continue;
    }
    if (ch === ".") {
      tokens.push({ type: "dot", value: ch, pos: start });
      i += 1;
      continue;
    }

    const two = input.slice(i, i + 2);
    if (two === "?.") {
      tokens.push({ type: "qdot", value: two, pos: start });
      i += 2;
      continue;
    }
    if (
      two === "??" ||
      two === "&&" ||
      two === "||" ||
      two === "==" ||
      two === "!=" ||
      two === "<=" ||
      two === ">="
    ) {
      tokens.push({ type: "op", value: two, pos: start });
      i += 2;
      continue;
    }
    if (ch === "?") {
      tokens.push({ type: "question", value: ch, pos: start });
      i += 1;
      continue;
    }
    if ("+-*/%<>!".includes(ch)) {
      tokens.push({ type: "op", value: ch, pos: start });
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      let str = "";
      let closed = false;
      while (i < input.length) {
        const cur = input[i]!;
        if (cur === "\\") {
          i += 1;
          const next = input[i];
          if (next === undefined) throw new Error(`第 ${start + 1} 列字符串转义未闭合`);
          if (next === "n") str += "\n";
          else if (next === "t") str += "\t";
          else if (next === "r") str += "\r";
          else str += next;
          i += 1;
          continue;
        }
        if (cur === quote) {
          closed = true;
          i += 1;
          break;
        }
        str += cur;
        i += 1;
      }
      if (!closed) throw new Error(`第 ${start + 1} 列字符串缺少闭合引号`);
      tokens.push({ type: "string", value: str, pos: start });
      continue;
    }

    if (/[0-9]/.test(ch)) {
      let end = i;
      let sawDot = false;
      while (end < input.length) {
        const cur = input[end]!;
        if (/[0-9]/.test(cur)) {
          end += 1;
        } else if (cur === "." && !sawDot && /[0-9]/.test(input[end + 1] ?? "")) {
          sawDot = true;
          end += 1;
        } else {
          break;
        }
      }
      if (input[end] === "e" || input[end] === "E") {
        let expEnd = end + 1;
        if (input[expEnd] === "+" || input[expEnd] === "-") expEnd += 1;
        if (/[0-9]/.test(input[expEnd] ?? "")) {
          while (expEnd < input.length && /[0-9]/.test(input[expEnd]!)) expEnd += 1;
          end = expEnd;
        }
      }
      tokens.push({ type: "number", value: input.slice(start, end), pos: start });
      i = end;
      continue;
    }

    if (/[a-zA-Z_$]/.test(ch)) {
      let end = i + 1;
      while (end < input.length && /[a-zA-Z0-9_$]/.test(input[end]!)) end += 1;
      tokens.push({ type: "ident", value: input.slice(start, end), pos: start });
      i = end;
      continue;
    }

    throw new Error(`第 ${start + 1} 列包含无法识别的字符「${ch}」`);
  }

  tokens.push({ type: "eof", value: "", pos: input.length });
  return tokens;
}

class Parser {
  private index = 0;
  private depth = 0;

  constructor(private readonly tokens: readonly Token[]) {}

  parse(): AstNode {
    const node = this.parseTernary();
    if (this.peek().type !== "eof") {
      throw new Error(`第 ${this.peek().pos + 1} 列出现多余符号「${this.peek().value}」`);
    }
    return node;
  }

  private enter(): void {
    this.depth += 1;
    if (this.depth > MAX_AST_DEPTH) {
      throw new Error("公式嵌套层数过深");
    }
  }

  private leave(): void {
    this.depth -= 1;
  }

  private peek(): Token {
    return this.tokens[this.index]!;
  }

  private consume(): Token {
    const token = this.tokens[this.index]!;
    this.index += 1;
    return token;
  }

  private matchOp(...ops: string[]): string | null {
    const tok = this.peek();
    if (tok.type === "op" && ops.includes(tok.value)) {
      this.consume();
      return tok.value;
    }
    return null;
  }

  private parseTernary(): AstNode {
    this.enter();
    try {
      const cond = this.parseNullish();
      if (this.peek().type === "question") {
        this.consume();
        const thenBranch = this.parseTernary();
        if (this.peek().type !== "colon") {
          throw new Error(`第 ${this.peek().pos + 1} 列三元表达式缺少 ":"`);
        }
        this.consume();
        const elseBranch = this.parseTernary();
        return { kind: "ternary", cond, thenBranch, elseBranch };
      }
      return cond;
    } finally {
      this.leave();
    }
  }

  private parseNullish(): AstNode {
    let left = this.parseOr();
    while (this.matchOp("??")) {
      const right = this.parseOr();
      left = { kind: "binary", op: "??", left, right };
    }
    return left;
  }

  private parseOr(): AstNode {
    let left = this.parseAnd();
    while (this.matchOp("||")) {
      const right = this.parseAnd();
      left = { kind: "binary", op: "||", left, right };
    }
    return left;
  }

  private parseAnd(): AstNode {
    let left = this.parseEquality();
    while (this.matchOp("&&")) {
      const right = this.parseEquality();
      left = { kind: "binary", op: "&&", left, right };
    }
    return left;
  }

  private parseEquality(): AstNode {
    let left = this.parseComparison();
    let op: string | null;
    while ((op = this.matchOp("==", "!="))) {
      const right = this.parseComparison();
      left = { kind: "binary", op, left, right };
    }
    return left;
  }

  private parseComparison(): AstNode {
    let left = this.parseAdditive();
    let op: string | null;
    while ((op = this.matchOp("<", "<=", ">", ">="))) {
      const right = this.parseAdditive();
      left = { kind: "binary", op, left, right };
    }
    return left;
  }

  private parseAdditive(): AstNode {
    let left = this.parseMultiplicative();
    let op: string | null;
    while ((op = this.matchOp("+", "-"))) {
      const right = this.parseMultiplicative();
      left = { kind: "binary", op, left, right };
    }
    return left;
  }

  private parseMultiplicative(): AstNode {
    let left = this.parseUnary();
    let op: string | null;
    while ((op = this.matchOp("*", "/", "%"))) {
      const right = this.parseUnary();
      left = { kind: "binary", op, left, right };
    }
    return left;
  }

  private parseUnary(): AstNode {
    const op = this.matchOp("-", "+", "!");
    if (op) {
      return { kind: "unary", op: op as "-" | "+" | "!", arg: this.parseUnary() };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): AstNode {
    let node = this.parsePrimary();
    while (true) {
      const tok = this.peek();
      if (tok.type === "dot" || tok.type === "qdot") {
        this.consume();
        const prop = this.peek();
        if (prop.type === "lbracket") {
          this.consume();
          const index = this.parseTernary();
          if (this.peek().type !== "rbracket") {
            throw new Error(`第 ${this.peek().pos + 1} 列缺少闭合 "]"`);
          }
          this.consume();
          node = { kind: "index", object: node, index };
          continue;
        }
        if (prop.type !== "ident") {
          throw new Error(`第 ${prop.pos + 1} 列属性访问需要有效字段名`);
        }
        this.consume();
        node = { kind: "member", object: node, property: prop.value };
        continue;
      }
      if (tok.type === "lbracket") {
        this.consume();
        const index = this.parseTernary();
        if (this.peek().type !== "rbracket") {
          throw new Error(`第 ${this.peek().pos + 1} 列缺少闭合 "]"`);
        }
        this.consume();
        node = { kind: "index", object: node, index };
        continue;
      }
      break;
    }
    return node;
  }

  private parsePrimary(): AstNode {
    const tok = this.peek();
    if (tok.type === "number") {
      this.consume();
      const parsed = Number(tok.value);
      if (!Number.isFinite(parsed)) throw new Error(`无效数字「${tok.value}」`);
      return { kind: "literal", value: parsed };
    }
    if (tok.type === "string") {
      this.consume();
      return { kind: "literal", value: tok.value };
    }
    if (tok.type === "ident") {
      this.consume();
      if (tok.value === "true") return { kind: "literal", value: true };
      if (tok.value === "false") return { kind: "literal", value: false };
      if (tok.value === "null") return { kind: "literal", value: null };
      if (this.peek().type === "lparen") {
        this.consume();
        const args: AstNode[] = [];
        if (this.peek().type !== "rparen") {
          while (true) {
            args.push(this.parseTernary());
            if (this.peek().type === "comma") {
              this.consume();
              continue;
            }
            break;
          }
        }
        if (this.peek().type !== "rparen") {
          throw new Error(`第 ${this.peek().pos + 1} 列函数调用缺少闭合 ")"`);
        }
        this.consume();
        return { kind: "call", name: tok.value, args };
      }
      return { kind: "ident", name: tok.value };
    }
    if (tok.type === "lparen") {
      this.consume();
      const inner = this.parseTernary();
      if (this.peek().type !== "rparen") {
        throw new Error(`第 ${this.peek().pos + 1} 列括号缺少闭合 ")"`);
      }
      this.consume();
      return inner;
    }
    throw new Error(
      tok.type === "eof"
        ? "公式不完整，缺少表达式"
        : `第 ${tok.pos + 1} 列出现意外符号「${tok.value}」`,
    );
  }
}

export function coerceNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const cleaned = value.trim().replace(/,/g, "");
    if (!cleaned) return null;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof value === "boolean") return value ? 1 : 0;
  return null;
}

function getProperty(target: unknown, key: string | number): unknown {
  if (target === null || target === undefined) return undefined;
  if (typeof key === "string" && FORBIDDEN_KEYS.has(key)) return undefined;
  if (Array.isArray(target)) {
    const index = typeof key === "number" ? key : Number(key);
    if (!Number.isInteger(index)) return undefined;
    const resolved = index < 0 ? target.length + index : index;
    return target[resolved];
  }
  if (typeof target === "object") {
    const record = target as Record<string, unknown>;
    const strKey = String(key);
    if (Object.prototype.hasOwnProperty.call(record, strKey)) {
      return record[strKey];
    }
  }
  return undefined;
}

function invokeBuiltin(name: string, args: unknown[], nowMs: number): unknown {
  switch (name) {
    case "num": {
      const n = coerceNumber(args[0]);
      if (n !== null) return n;
      return args.length > 1 ? (coerceNumber(args[1]) ?? 0) : null;
    }
    case "str": {
      const value = args[0];
      if (value === null || value === undefined) return "";
      return String(value);
    }
    case "min": {
      const nums = args.map(coerceNumber).filter((v): v is number => v !== null);
      return nums.length > 0 ? Math.min(...nums) : null;
    }
    case "max": {
      const nums = args.map(coerceNumber).filter((v): v is number => v !== null);
      return nums.length > 0 ? Math.max(...nums) : null;
    }
    case "clamp": {
      const val = coerceNumber(args[0]);
      const lo = coerceNumber(args[1]) ?? 0;
      const hi = coerceNumber(args[2]) ?? 100;
      if (val === null) return null;
      return Math.min(hi, Math.max(lo, val));
    }
    case "round": {
      const val = coerceNumber(args[0]);
      if (val === null) return null;
      const digits = Math.min(8, Math.max(0, Math.trunc(coerceNumber(args[1]) ?? 0)));
      const factor = 10 ** digits;
      return Math.round(val * factor) / factor;
    }
    case "floor": {
      const val = coerceNumber(args[0]);
      return val === null ? null : Math.floor(val);
    }
    case "ceil": {
      const val = coerceNumber(args[0]);
      return val === null ? null : Math.ceil(val);
    }
    case "abs": {
      const val = coerceNumber(args[0]);
      return val === null ? null : Math.abs(val);
    }
    case "pct": {
      const used = coerceNumber(args[0]);
      const limit = coerceNumber(args[1]);
      if (used === null || limit === null || limit <= 0) return null;
      return Math.min(100, Math.max(0, (used / limit) * 100));
    }
    case "coalesce": {
      for (const arg of args) {
        if (arg !== null && arg !== undefined && arg !== "") return arg;
      }
      return null;
    }
    case "sum": {
      const list = args[0];
      const field = typeof args[1] === "string" ? args[1] : undefined;
      if (!Array.isArray(list)) return coerceNumber(list) ?? 0;
      let total = 0;
      for (const item of list) {
        const raw = field ? getProperty(item, field) : item;
        const n = coerceNumber(raw);
        if (n !== null) total += n;
      }
      return total;
    }
    case "len": {
      const value = args[0];
      if (Array.isArray(value) || typeof value === "string") return value.length;
      if (value && typeof value === "object") return Object.keys(value).length;
      return 0;
    }
    case "find": {
      const list = args[0];
      const field = typeof args[1] === "string" ? args[1] : "";
      const expected = args[2];
      if (!Array.isArray(list) || !field) return null;
      for (const item of list) {
        if (getProperty(item, field) === expected) return item;
      }
      return null;
    }
    case "format": {
      const val = coerceNumber(args[0]);
      if (val === null) return "";
      const digits = Math.min(8, Math.max(0, Math.trunc(coerceNumber(args[1]) ?? 2)));
      return val.toFixed(digits);
    }
    case "lower":
      return typeof args[0] === "string" ? args[0].toLowerCase() : "";
    case "upper":
      return typeof args[0] === "string" ? args[0].toUpperCase() : "";
    case "now":
      return nowMs;
    default:
      throw new Error(`不支持的函数「${name}()」`);
  }
}

function evalAst(node: AstNode, ctx: FormulaEvalContext, nowMs: number): unknown {
  switch (node.kind) {
    case "literal":
      return node.value;
    case "ident": {
      if (node.name === "res") return ctx.res;
      if (node.name === "res2") return ctx.res2;
      if (node.name === "headers") return ctx.headers ?? {};
      if (node.name === "status") return ctx.status ?? null;
      return getProperty(ctx.res, node.name);
    }
    case "member": {
      const obj = evalAst(node.object, ctx, nowMs);
      return getProperty(obj, node.property);
    }
    case "index": {
      const obj = evalAst(node.object, ctx, nowMs);
      const idx = evalAst(node.index, ctx, nowMs);
      if (typeof idx === "number" || typeof idx === "string") {
        return getProperty(obj, idx);
      }
      return undefined;
    }
    case "call": {
      const args = node.args.map((arg) => evalAst(arg, ctx, nowMs));
      return invokeBuiltin(node.name, args, nowMs);
    }
    case "unary": {
      const val = evalAst(node.arg, ctx, nowMs);
      if (node.op === "!") return !val;
      const n = coerceNumber(val);
      if (n === null) return null;
      return node.op === "-" ? -n : n;
    }
    case "ternary": {
      const cond = evalAst(node.cond, ctx, nowMs);
      return cond
        ? evalAst(node.thenBranch, ctx, nowMs)
        : evalAst(node.elseBranch, ctx, nowMs);
    }
    case "binary": {
      if (node.op === "??") {
        const left = evalAst(node.left, ctx, nowMs);
        return left !== null && left !== undefined ? left : evalAst(node.right, ctx, nowMs);
      }
      if (node.op === "&&") {
        const left = evalAst(node.left, ctx, nowMs);
        return left ? evalAst(node.right, ctx, nowMs) : left;
      }
      if (node.op === "||") {
        const left = evalAst(node.left, ctx, nowMs);
        return left ? left : evalAst(node.right, ctx, nowMs);
      }
      const left = evalAst(node.left, ctx, nowMs);
      const right = evalAst(node.right, ctx, nowMs);
      switch (node.op) {
        case "+": {
          if (typeof left === "string" || typeof right === "string") {
            const leftNum = coerceNumber(left);
            const rightNum = coerceNumber(right);
            if (
              typeof left === "string" &&
              typeof right === "string" &&
              (leftNum === null || rightNum === null)
            ) {
              return left + right;
            }
            if (leftNum === null || rightNum === null) {
              return `${left ?? ""}${right ?? ""}`;
            }
            return leftNum + rightNum;
          }
          const a = coerceNumber(left);
          const b = coerceNumber(right);
          return a === null || b === null ? null : a + b;
        }
        case "-": {
          const a = coerceNumber(left);
          const b = coerceNumber(right);
          return a === null || b === null ? null : a - b;
        }
        case "*": {
          const a = coerceNumber(left);
          const b = coerceNumber(right);
          return a === null || b === null ? null : a * b;
        }
        case "/": {
          const a = coerceNumber(left);
          const b = coerceNumber(right);
          if (a === null || b === null || b === 0) return null;
          return a / b;
        }
        case "%": {
          const a = coerceNumber(left);
          const b = coerceNumber(right);
          if (a === null || b === null || b === 0) return null;
          return a % b;
        }
        case "==":
          return left === right || (coerceNumber(left) !== null && coerceNumber(left) === coerceNumber(right));
        case "!=":
          return !(left === right || (coerceNumber(left) !== null && coerceNumber(left) === coerceNumber(right)));
        case "<":
        case "<=":
        case ">":
        case ">=": {
          const a = coerceNumber(left);
          const b = coerceNumber(right);
          if (a === null || b === null) return false;
          if (node.op === "<") return a < b;
          if (node.op === "<=") return a <= b;
          if (node.op === ">") return a > b;
          return a >= b;
        }
        default:
          return null;
      }
    }
  }
}

export function parseFormula(expression: string): AstNode {
  const trimmed = expression.trim();
  if (!trimmed) throw new Error("公式不能为空");
  return new Parser(tokenize(trimmed)).parse();
}

export function validateFormula(expression: string): FormulaValidationResult {
  try {
    parseFormula(expression);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export function evaluateFormula(expression: string, ctx: FormulaEvalContext): unknown {
  const ast = parseFormula(expression);
  return evalAst(ast, ctx, ctx.nowMs ?? Date.now());
}

export function evaluateNumberFormula(expression: string, ctx: FormulaEvalContext): number | null {
  if (!expression.trim()) return null;
  return coerceNumber(evaluateFormula(expression, ctx));
}

export function evaluateTextOrFormula(raw: string, ctx: FormulaEvalContext): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!trimmed.startsWith("=")) return trimmed;
  const expr = trimmed.slice(1).trim();
  if (!expr) return null;
  const value = evaluateFormula(expr, ctx);
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text || null;
}

const VALID_IDENT = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;

export function formatFieldPath(prefix: string, key: string): string {
  if (VALID_IDENT.test(key)) {
    return prefix ? `${prefix}.${key}` : key;
  }
  const escaped = key.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return prefix ? `${prefix}["${escaped}"]` : `res["${escaped}"]`;
}

export function flattenJsonFields(
  value: unknown,
  options: { prefix?: string; maxFields?: number; maxDepth?: number } = {},
): JsonFieldSuggestion[] {
  const results: JsonFieldSuggestion[] = [];
  const maxFields = options.maxFields ?? 120;
  const maxDepth = options.maxDepth ?? 6;

  function visit(current: unknown, path: string, depth: number): void {
    if (results.length >= maxFields || depth > maxDepth) return;
    if (current === null) {
      if (path) results.push({ path, preview: "null", valueType: "null", numericValue: null });
      return;
    }
    if (typeof current === "number") {
      if (path) {
        results.push({
          path,
          preview: String(current),
          valueType: "number",
          numericValue: Number.isFinite(current) ? current : null,
        });
      }
      return;
    }
    if (typeof current === "boolean") {
      if (path) results.push({ path, preview: String(current), valueType: "boolean", numericValue: null });
      return;
    }
    if (typeof current === "string") {
      if (path) {
        const truncated = current.length > 48 ? `${current.slice(0, 48)}…` : current;
        results.push({
          path,
          preview: JSON.stringify(truncated),
          valueType: "string",
          numericValue: coerceNumber(current),
        });
      }
      return;
    }
    if (Array.isArray(current)) {
      if (path && current.length === 0) {
        results.push({ path, preview: "[]", valueType: "array", numericValue: null });
        return;
      }
      const limit = Math.min(current.length, 10);
      for (let idx = 0; idx < limit; idx += 1) {
        const nextPath = path ? `${path}[${idx}]` : `res[${idx}]`;
        visit(current[idx], nextPath, depth + 1);
      }
      return;
    }
    if (typeof current === "object") {
      const entries = Object.entries(current as Record<string, unknown>);
      if (path && entries.length === 0) {
        results.push({ path, preview: "{}", valueType: "object", numericValue: null });
        return;
      }
      for (const [key, child] of entries) {
        if (FORBIDDEN_KEYS.has(key)) continue;
        visit(child, formatFieldPath(path, key), depth + 1);
      }
    }
  }

  visit(value, options.prefix ?? "", 0);
  return results;
}

export const FORMULA_HELPER_DOCS = [
  { syntax: "data.usage", description: "读取主响应 JSON 的嵌套字段" },
  { syntax: "res2.total_usage", description: "读取附加第二接口响应的字段" },
  { syntax: 'headers["x-ratelimit-remaining"]', description: "读取小写响应头" },
  { syntax: "pct(used, limit)", description: "计算已用百分比（自动夹逼 0~100）" },
  { syntax: "num(val, 0)", description: "将字符串数字安全转为数值" },
  { syntax: "round(val, 2)", description: "按小数位四舍五入" },
  { syntax: "clamp(val, 0, 100)", description: "将数值限制在区间内" },
  { syntax: 'find(list, "currency", "USD")', description: "从数组中按字段值匹配首项" },
  { syntax: 'sum(list, "amount")', description: "对数组元素或指定字段求和" },
  { syntax: "a ?? b", description: "空值回退运算符" },
] as const;
