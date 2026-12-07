'use strict';

// CompLite's executable backend. It deliberately implements a small, documented
// C subset with a real AST, TAC, optimizer boundary, and resumable stack VM.
class CompileError extends Error {
    constructor(phase, token, message) {
        super(message);
        this.phase = phase;
        this.line = token ? token.line : 1;
        this.column = token ? token.column : 1;
    }
}

function lex(source) {
    const tokens = [];
    let i = 0, line = 1, column = 1;
    const advance = () => {
        const c = source[i++];
        if (c === '\n') { line++; column = 1; } else column++;
        return c;
    };
    const add = (type, lexeme, ln, col, extra = {}) => tokens.push({ type, lexeme, line: ln, column: col, ...extra });
    while (i < source.length) {
        const c = source[i];
        if (/\s/.test(c)) { advance(); continue; }
        if (c === '/' && source[i + 1] === '/') { while (i < source.length && advance() !== '\n') {} continue; }
        if (c === '/' && source[i + 1] === '*') {
            const ln = line, col = column; advance(); advance();
            while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) advance();
            if (i >= source.length) throw new CompileError('Lexical Analyzer', { line: ln, column: col }, 'Unterminated block comment');
            advance(); advance(); continue;
        }
        const ln = line, col = column;
        if (/[A-Za-z_]/.test(c)) {
            let s = ''; while (i < source.length && /[A-Za-z0-9_]/.test(source[i])) s += advance();
            const keywords = { int: 'INT', char: 'CHAR', float: 'FLOAT', double: 'DOUBLE', if: 'IF', else: 'ELSE', while: 'WHILE' };
            add(keywords[s] || 'IDENTIFIER', s, ln, col); continue;
        }
        if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(source[i + 1] || ''))) {
            let s = '', digits = 0;
            while (/[0-9]/.test(source[i] || '')) { s += advance(); digits++; }
            let floating = false;
            if (source[i] === '.') {
                floating = true; s += advance();
                while (/[0-9]/.test(source[i] || '')) { s += advance(); digits++; }
            }
            if (source[i] === 'e' || source[i] === 'E') {
                floating = true; s += advance();
                if (source[i] === '+' || source[i] === '-') s += advance();
                let exponentDigits = 0;
                while (/[0-9]/.test(source[i] || '')) { s += advance(); exponentDigits++; }
                if (!exponentDigits) throw new CompileError('Lexical Analyzer', { line: ln, column: col }, `Invalid numeric literal '${s}'`);
            }
            if (!digits || !Number.isFinite(Number(s))) throw new CompileError('Lexical Analyzer', { line: ln, column: col }, `Invalid numeric literal '${s}'`);
            let literalType = floating ? 'double' : 'int';
            if (source[i] === 'f' || source[i] === 'F') {
                if (!floating) throw new CompileError('Lexical Analyzer', { line: ln, column: col }, `Invalid numeric literal '${s}f'`);
                literalType = 'float'; advance();
            }
            if (/[A-Za-z0-9_.]/.test(source[i] || '')) throw new CompileError('Lexical Analyzer', { line: ln, column: col }, `Invalid numeric literal near '${s + source[i]}'`);
            add(floating ? 'FLOAT_LITERAL' : 'INT_LITERAL', s, ln, col, { literalType }); continue;
        }
        if (c === "'") {
            let raw = advance(), closed = false;
            if (i >= source.length || source[i] === '\n' || source[i] === "'") {
                throw new CompileError('Lexical Analyzer', { line: ln, column: col }, 'Character literal must contain exactly one character');
            }
            raw += advance();
            if (raw[1] === '\\') {
                if (i >= source.length || source[i] === '\n') throw new CompileError('Lexical Analyzer', { line: ln, column: col }, 'Incomplete character escape');
                raw += advance();
                if (raw[2] === 'x') {
                    let count = 0;
                    while (count < 2 && /[0-9A-Fa-f]/.test(source[i] || '')) { raw += advance(); count++; }
                    if (!count) throw new CompileError('Lexical Analyzer', { line: ln, column: col }, 'Hex character escape requires digits');
                }
            }
            if (source[i] === "'") { raw += advance(); closed = true; }
            if (!closed) throw new CompileError('Lexical Analyzer', { line: ln, column: col }, 'Character literal must contain exactly one character');
            add('CHAR_LITERAL', raw, ln, col); continue;
        }
        if (c === '"') {
            let raw = advance(), closed = false;
            while (i < source.length) {
                const ch = advance(); raw += ch;
                if (ch === '"') { closed = true; break; }
                if (ch === '\\') { if (i >= source.length) break; raw += advance(); }
                else if (ch === '\n') throw new CompileError('Lexical Analyzer', { line: ln, column: col }, 'Newline in string literal');
            }
            if (!closed) throw new CompileError('Lexical Analyzer', { line: ln, column: col }, 'Unterminated string literal');
            add('STRING_LITERAL', raw, ln, col); continue;
        }
        const two = source.slice(i, i + 2);
        if (['==', '!=', '<=', '>='].includes(two)) { advance(); advance(); add('OP', two, ln, col); continue; }
        if ('+-*/<>=(){}[];, &'.includes(c) && c !== ' ') { advance(); add('+-*/<>=!'.includes(c) ? 'OP' : 'PUNCT', c, ln, col); continue; }
        throw new CompileError('Lexical Analyzer', { line: ln, column: col }, `Unrecognized character '${c}'`);
    }
    tokens.push({ type: 'EOF', lexeme: 'EOF', line, column });
    return tokens;
}

function decodeString(raw) {
    const body = raw.slice(1, -1);
    return body.replace(/\\([\\"ntr])/g, (_, c) => ({ '\\': '\\', '"': '"', n: '\n', t: '\t', r: '\r' })[c]);
}

function decodeChar(raw) {
    const body = raw.slice(1, -1);
    const escapes = { '0': '\0', n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', "'": "'", '"': '"', '\\': '\\' };
    let value;
    if (body.startsWith('\\x')) value = String.fromCharCode(parseInt(body.slice(2), 16));
    else if (body.startsWith('\\')) value = escapes[body[1]];
    else value = body;
    if (typeof value !== 'string' || [...value].length !== 1) throw new Error('Invalid character literal');
    return value.codePointAt(0) & 255;
}

function parse(tokens) {
    let p = 0, id = 1;
    const peek = () => tokens[p];
    const take = () => tokens[p++];
    const accept = lexeme => peek().lexeme === lexeme ? take() : null;
    const expect = (lexeme, message) => {
        if (peek().lexeme !== lexeme) throw new CompileError('Syntax Analyzer', peek(), message || `Expected '${lexeme}', found '${peek().lexeme}'`);
        return take();
    };
    const node = (kind, label, token, props = {}) => ({ id: id++, kind, label, line: token.line, column: token.column, dataType: 'void', children: [], ...props });
    function primary() {
        const t = peek();
        if (t.type === 'INT_LITERAL' || t.type === 'FLOAT_LITERAL') {
            take(); const kind = t.type === 'INT_LITERAL' ? 'NUM' : 'FNUM';
            return node(kind, `${t.literalType}(${t.lexeme})`, t, { op: t.lexeme, literalType: t.literalType });
        }
        if (t.type === 'CHAR_LITERAL') { take(); const value = decodeChar(t.lexeme); return node('CHAR', `Char(${t.lexeme})`, t, { value, op: String(value) }); }
        if (t.type === 'STRING_LITERAL') { take(); return node('STRING', `String(${t.lexeme})`, t, { value: decodeString(t.lexeme), op: t.lexeme }); }
        if (t.type === 'IDENTIFIER') {
            take();
            if (accept('(')) {
                const args = [];
                if (peek().lexeme !== ')') { do { args.push(expression()); } while (accept(',')); }
                expect(')', "Expected ')' after function arguments");
                return node('CALL', `Call(${t.lexeme})`, t, { op: t.lexeme, args, children: args });
            }
            let result = node('VAR', `Var(${t.lexeme})`, t, { op: t.lexeme });
            while (accept('[')) {
                if (result.kind === 'INDEX') throw new CompileError('Syntax Analyzer', peek(), 'Multidimensional arrays are outside the supported subset');
                const index = expression(); expect(']', "Expected ']' after array index");
                const base = node('ARRAY_BASE', `Base(${t.lexeme})`, t, { op: t.lexeme });
                result = node('INDEX', `ArrayAccess(${t.lexeme})`, t, { op: t.lexeme, base, index, children: [base, index] });
            }
            return result;
        }
        if (accept('(')) { const e = expression(); expect(')', "Expected ')' after expression"); return e; }
        throw new CompileError('Syntax Analyzer', t, `Expected an expression, found '${t.lexeme}'`);
    }
    function unary() {
        if (peek().lexeme === '&' || peek().lexeme === '-' || peek().lexeme === '+') {
            const op = take(); const child = unary();
            return node(op.lexeme === '&' ? 'ADDRESS' : 'UNARY', `Unary(${op.lexeme})`, op, { op: op.lexeme, child, children: [child] });
        }
        return primary();
    }
    function binary(next, ops) {
        let left = next();
        while (ops.includes(peek().lexeme)) {
            const op = take(); const right = next();
            left = node('BINOP', `Op(${op.lexeme})`, op, { op: op.lexeme, left, right, children: [left, right] });
        }
        return left;
    }
    function term() { return binary(unary, ['*', '/']); }
    function additive() { return binary(term, ['+', '-']); }
    function comparison() { return binary(additive, ['<', '>', '<=', '>=', '==', '!=']); }
    function expression() { return comparison(); }
    function declaration() {
        const typeTok = take(), type = typeTok.lexeme, declarations = [];
        do {
            const name = expectIdentifier('Expected variable name in declaration');
            let size = null;
            if (accept('[')) { size = expression(); expect(']', "Expected ']' after array size"); }
            let init = null;
            if (accept('=')) init = expression();
            declarations.push(node('DECL', `${type} ${name.lexeme}${size ? '[...]' : ''}`, name, { op: name.lexeme, varType: type, sizeExpr: size, init, children: [size, init].filter(Boolean) }));
        } while (accept(','));
        expect(';', "Expected ';' after declaration");
        return node('DECL_GROUP', `Declaration(${type})`, typeTok, { varType: type, declarations, children: declarations });
    }
    function expectIdentifier(message) {
        if (peek().type !== 'IDENTIFIER') throw new CompileError('Syntax Analyzer', peek(), message);
        return take();
    }
    function statement() {
        const t = peek();
        if (['INT', 'CHAR', 'FLOAT', 'DOUBLE'].includes(t.type)) return declaration();
        if (accept('{')) {
            const body = [];
            while (peek().lexeme !== '}' && peek().type !== 'EOF') body.push(statement());
            expect('}', "Expected '}' to close block");
            return node('BLOCK', 'Block', t, { children: body });
        }
        if (t.type === 'IF') {
            take(); expect('(', "Expected '(' after if"); const cond = expression(); expect(')', "Expected ')' after if condition");
            const yes = statement(), no = peek().type === 'ELSE' ? (take(), statement()) : null;
            return node('IF', 'IfStmt', t, { cond, yes, no, children: [cond, yes, no].filter(Boolean) });
        }
        if (t.type === 'WHILE') {
            take(); expect('(', "Expected '(' after while"); const cond = expression(); expect(')', "Expected ')' after while condition");
            const body = statement(); return node('WHILE', 'WhileStmt', t, { cond, body, children: [cond, body] });
        }
        if (t.type === 'EOF') throw new CompileError('Syntax Analyzer', t, 'Unexpected end of file');
        // A statement begins with a variable, an indexed variable, or a supported call.
        const lhs = unary();
        if (accept('=')) {
            const rhs = expression(); expect(';', "Expected ';' after assignment");
            return node('ASSIGN', 'Assign', t, { lhs, rhs, children: [lhs, rhs] });
        }
        if (lhs.kind === 'CALL') { expect(';', "Expected ';' after function call"); return node('CALL_STMT', lhs.label, t, { call: lhs, children: [lhs] }); }
        throw new CompileError('Syntax Analyzer', peek(), "Expected '=' or function-call statement");
    }
    const start = tokens[0], body = [];
    while (peek().type !== 'EOF') body.push(statement());
    return node('PROGRAM', 'Program', start, { children: body });
}

function constantValue(n) {
    if (!n) return null;
    if (n.kind === 'NUM' || n.kind === 'FNUM' || n.kind === 'CHAR') return Number(n.op);
    if (n.kind === 'UNARY' && n.op !== '&') { const v = constantValue(n.child); return v === null ? null : n.op === '-' ? -v : v; }
    if (n.kind === 'BINOP') {
        const a = constantValue(n.left), b = constantValue(n.right); if (a === null || b === null) return null;
        return ({ '+': () => a + b, '-': () => a - b, '*': () => a * b, '/': () => b ? a / b : null, '<': () => +(a < b), '>': () => +(a > b), '<=': () => +(a <= b), '>=': () => +(a >= b), '==': () => +(a === b), '!=': () => +(a !== b) })[n.op]?.() ?? null;
    }
    return null;
}

function formatParts(format) {
    const parts = []; let literal = '';
    for (let i = 0; i < format.length; i++) {
        if (format[i] !== '%') { literal += format[i]; continue; }
        if (format[i + 1] === '%') { literal += '%'; i++; continue; }
        if (literal) { parts.push({ literal }); literal = ''; }
        let length = '';
        if (format[i + 1] === 'l') { length = 'l'; i++; }
        const specifier = format[++i] || '';
        const type = !length && (specifier === 'd' || specifier === 'i') ? 'int'
            : !length && specifier === 'c' ? 'char'
            : specifier === 'f' ? (length ? 'double' : 'float') : null;
        if (!type) throw new Error(`Unsupported format specifier %${length}${specifier}`);
        parts.push({ specifier: length + specifier, type });
    }
    if (literal) parts.push({ literal });
    return parts;
}

function semantic(ast) {
    const symbols = [], scopes = [new Map()], errors = []; let nextId = 0, nextAddress = 0, scopeId = 0;
    const typeBytes = type => ({ char: 1, int: 4, float: 4, double: 8 })[type] || 4;
    const numericTypes = ['char', 'int', 'float', 'double'];
    const typeRank = type => ({ char: 0, int: 1, float: 2, double: 3 })[type] ?? -1;
    const promote = type => type === 'char' ? 'int' : type;
    const commonNumeric = (a, b) => {
        const left = promote(a), right = promote(b);
        return typeRank(left) >= typeRank(right) ? left : right;
    };
    const requireAssignable = (target, source, n, name) => {
        if (!numericTypes.includes(target) || !numericTypes.includes(source)) error(n, `Cannot assign ${source} value to ${target} '${name}'`);
        if ((target === 'int' || target === 'char') && (source === 'float' || source === 'double')) {
            error(n, `Cannot assign ${source} value to ${target} '${name}' without an explicit conversion`);
        }
    };
    const error = (n, message) => { throw new CompileError('Semantic Analyzer', { line: n.line, column: n.column }, message); };
    const lookup = name => { for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i].has(name)) return scopes[i].get(name); return null; };
    const add = (n, type, length) => {
        const scope = scopes[scopes.length - 1];
        if (scope.has(n.op)) error(n, `Redeclaration of '${n.op}' in the same scope`);
        const elementSize = typeBytes(type), sizeBytes = elementSize * (length === undefined ? 1 : length);
        if (nextAddress + sizeBytes > 64) error(n, 'Program storage exceeds the 12-bit Stack VM limit of 64 addressable bytes');
        const s = { id: `s${nextId++}`, name: n.op, type, scope: scopeId, address: nextAddress, sizeBytes, elementSize, line: n.line, isTemp: false, length, isArray: length !== undefined, value: length !== undefined ? Array(length).fill(0) : 0 };
        nextAddress += sizeBytes;
        scope.set(n.op, s); symbols.push(s); n.symbolId = s.id; return s;
    };
    const isLvalue = n => n && (n.kind === 'VAR' || n.kind === 'INDEX');
    function expr(n, allowAddress = false) {
        if (!n) return 'void';
        if (n.kind === 'NUM') return n.dataType = 'int';
        if (n.kind === 'FNUM') return n.dataType = n.literalType || 'double';
        if (n.kind === 'CHAR') return n.dataType = 'char';
        if (n.kind === 'STRING') return n.dataType = 'string';
        if (n.kind === 'VAR') {
            const s = lookup(n.op); if (!s) error(n, `Use of undeclared identifier '${n.op}'`);
            if (s.isArray) error(n, `Array '${n.op}' must be indexed`);
            n.symbolId = s.id; return n.dataType = s.type;
        }
        if (n.kind === 'INDEX') {
            const s = lookup(n.op); if (!s) error(n, `Use of undeclared identifier '${n.op}'`);
            if (!s.isArray) error(n, `'${n.op}' is not an array`);
            const it = expr(n.index); if (it !== 'int' && it !== 'char') error(n.index, 'Array index must have an integer type');
            const cv = constantValue(n.index); if (cv !== null && (!Number.isInteger(cv) || cv < 0 || cv >= s.length)) error(n.index, `Array index ${cv} is outside '${n.op}[0..${s.length - 1}]'`);
            n.symbolId = s.id; n.base.symbolId = s.id; n.base.dataType = s.type; return n.dataType = s.type;
        }
        if (n.kind === 'UNARY') {
            const t = expr(n.child); if (n.op === '&') error(n, 'Address-of is only supported for scanf destinations');
            if (!numericTypes.includes(t)) error(n, 'Unary arithmetic requires a numeric value');
            return n.dataType = promote(t);
        }
        if (n.kind === 'BINOP') {
            const a = expr(n.left), b = expr(n.right);
            if (!numericTypes.includes(a) || !numericTypes.includes(b)) error(n, 'Operator requires numeric operands');
            return n.dataType = ['<', '>', '<=', '>=', '==', '!='].includes(n.op) ? 'int' : commonNumeric(a, b);
        }
        if (n.kind === 'CALL') return callType(n);
        error(n, 'Unsupported expression');
    }
    function formatSpecs(n, functionName) {
        if (!n || n.kind !== 'STRING') error(n || ast, `First argument to ${functionName} must be a string-literal format`);
        try { return formatParts(n.value).filter(part => part.specifier); }
        catch (e) { error(n, e.message); }
    }
    function callType(n) {
        if (n.op !== 'printf' && n.op !== 'scanf') error(n, `Unsupported function '${n.op}'`);
        if (!n.args.length) error(n, `${n.op} requires a format string`);
        const specs = formatSpecs(n.args[0], n.op), args = n.args.slice(1);
        if (specs.length !== args.length) error(n, `${n.op} format has ${specs.length} conversion(s) but ${args.length} argument(s)`);
        if (n.op === 'printf') {
            args.forEach((a, i) => {
                const t = expr(a), expected = specs[i].type;
                if (t !== expected) error(a, `Format %${specs[i].format} expects ${expected}, received ${t}`);
            });
        } else {
            args.forEach((a, i) => {
                if (a.kind !== 'ADDRESS' || !isLvalue(a.child)) error(a, 'scanf destination must use &variable or &array[index]');
                const dest = a.child; let t;
                if (dest.kind === 'VAR') {
                    const s = lookup(dest.op); if (!s) error(dest, `Use of undeclared identifier '${dest.op}'`);
                    if (s.isArray) error(dest, `scanf destination array '${dest.op}' requires an index`);
                    dest.symbolId = s.id; t = s.type;
                } else t = expr(dest);
                const expected = specs[i].type;
                if (t !== expected) error(a, `Format %${specs[i].format} expects ${expected}, received ${t} destination`);
            });
        }
        n.specs = specs; return n.dataType = 'void';
    }
    function visit(n) {
        if (n.kind === 'PROGRAM') { for (const c of n.children) visit(c); return; }
        if (n.kind === 'BLOCK') {
            scopes.push(new Map()); scopeId++;
            for (const c of n.children) visit(c);
            scopes.pop(); scopeId--; return;
        }
        if (n.kind === 'DECL_GROUP') {
            for (const d of n.declarations) {
                let len;
        if (d.sizeExpr) {
                    const t = expr(d.sizeExpr), value = constantValue(d.sizeExpr);
                    if (t !== 'int' || value === null || !Number.isInteger(value) || value <= 0 || value > 64) error(d, 'Array size must be a positive integer constant no greater than 64');
                    len = value;
                    if (d.init) error(d, 'Array initialization is outside the supported subset');
                }
                add(d, d.varType, len);
                if (d.init) { const t = expr(d.init); requireAssignable(d.varType, t, d, d.op); }
            }
            return;
        }
        if (n.kind === 'ASSIGN') {
            if (!isLvalue(n.lhs)) error(n.lhs, 'Assignment target must be a variable or array element');
            const rhs = expr(n.rhs), lhs = expr(n.lhs);
            requireAssignable(lhs, rhs, n, n.lhs.op);
            return;
        }
        if (n.kind === 'IF' || n.kind === 'WHILE') {
            const t = expr(n.cond); if (!numericTypes.includes(t)) error(n.cond, 'Condition must be numeric');
            if (n.kind === 'IF') { visit(n.yes); if (n.no) visit(n.no); } else visit(n.body);
            return;
        }
        if (n.kind === 'CALL_STMT') { callType(n.call); return; }
        error(n, 'Unsupported statement');
    }
    try { visit(ast); } catch (e) { if (e instanceof CompileError) errors.push({ phase: e.phase, line: e.line, column: e.column, message: e.message }); else throw e; }
    return { symbols, errors };
}

function generate(ast, symbols) {
    const rawTac = []; let temp = 1, label = 1;
    const typeBytes = type => ({ char: 1, int: 4, float: 4, double: 8 })[type] || 4;
    let nextAddress = symbols.reduce((top, s) => Math.max(top, s.address + (s.sizeBytes || typeBytes(s.type) * (s.length || 1))), 0);
    const symbolById = new Map(symbols.map(s => [s.id, s]));
    const symbolNames = new Set(symbols.map(s => s.name));
    const ref = id => `@${id}`;
    const displayOperand = value => {
        if (typeof value !== 'string') return String(value ?? '');
        const match = value.match(/^@(.+)$/);
        return match ? (symbolById.get(match[1])?.name || match[1]) : value;
    };
    const parseJson = value => { try { return JSON.parse(value); } catch (_) { return value; } };
    const mapValues = (value, fn) => Array.isArray(value) ? value.map(v => mapValues(v, fn))
        : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapValues(v, fn)]))
        : typeof value === 'string' ? fn(value) : value;
    const showReadDestinations = raw => (parseJson(raw) || []).map(d => ({
        name: symbolById.get(d.id)?.name || d.id,
        ...(d.index !== undefined ? { index: displayOperand(d.index) } : {})
    }));
    const newTemp = n => {
        const type = n.dataType === 'void' ? 'int' : n.dataType;
        const sizeBytes = typeBytes(type);
        if (nextAddress + sizeBytes > 64) throw new CompileError('Code Generator', { line: n.line, column: n.column }, 'Temporary storage exceeds the 12-bit Stack VM limit of 64 addressable bytes');
        let name;
        do { name = `t${temp++}`; } while (symbolNames.has(name));
        const symbol = { id: name, name, type, scope: 0, address: nextAddress, sizeBytes, elementSize: sizeBytes, line: n.line, isTemp: true, isArray: false, value: 0 };
        nextAddress += sizeBytes;
        symbols.push(symbol); symbolById.set(name, symbol); symbolNames.add(name);
        return name;
    };
    function textFor(ins) {
        if (ins.op === 'label') return `${ins.result}:`;
        if (ins.op === 'goto') return `goto ${ins.result}`;
        if (ins.op === 'ifFalse') return `ifFalse ${ins.arg1} goto ${ins.result}`;
        if (ins.op === '=') return `${ins.result} = ${ins.arg1}`;
        if (ins.op === 'print') {
            const args = parseJson(ins.arg1).join(', ');
            return `printf(${JSON.stringify(ins.format)}${args ? `, ${args}` : ''})`;
        }
        if (ins.op === 'read') {
            const dests = parseJson(ins.arg1);
            const args = (Array.isArray(dests) ? dests : []).map(d => `&${d.name}${d.index !== undefined ? `[${d.index}]` : ''}`).join(', ');
            return `scanf(${JSON.stringify(ins.format)}${args ? `, ${args}` : ''})`;
        }
        if (ins.op === 'storeIndex') return `${ins.result}[${ins.arg1}] = ${ins.arg2}`;
        if (ins.op === 'loadIndex') return `${ins.result} = ${ins.arg1}[${ins.arg2}]`;
        return `${ins.result} = ${ins.arg1} ${ins.op} ${ins.arg2}`;
    }
    function emit(op, arg1 = '', arg2 = '', result = '', extra = {}) {
        const raw = { arg1Ref: arg1, arg2Ref: arg2, resultRef: result };
        let shownArg1 = displayOperand(arg1), shownArg2 = displayOperand(arg2), shownResult = displayOperand(result);
        if (op === 'print') shownArg1 = JSON.stringify(mapValues(parseJson(arg1), displayOperand));
        if (op === 'read') shownArg1 = JSON.stringify(showReadDestinations(arg1));
        const ins = { index: rawTac.length + 1, op, arg1: shownArg1, arg2: shownArg2, result: shownResult,
            ...raw, text: '', eliminated: false, note: '', ...extra };
        ins.text = textFor(ins);
        rawTac.push(ins);
    }
    function expr(n) {
        if (n.kind === 'NUM' || n.kind === 'FNUM' || n.kind === 'CHAR') return n.op;
        if (n.kind === 'VAR') return ref(n.symbolId);
        if (n.kind === 'INDEX') { const ix = expr(n.index), t = newTemp(n); emit('loadIndex', ref(n.symbolId), ix, t, { resultType: n.dataType }); return t; }
        if (n.kind === 'UNARY') { const v = expr(n.child); if (n.op === '+') return v; const t = newTemp(n); emit('-', '0', v, t, { resultType: n.dataType }); return t; }
        if (n.kind === 'BINOP') { const a = expr(n.left), b = expr(n.right), t = newTemp(n); emit(n.op, a, b, t, { resultType: n.dataType }); return t; }
        throw new Error(`No TAC expression case for ${n.kind}`);
    }
    function stmt(n) {
        if (n.kind === 'PROGRAM' || n.kind === 'BLOCK') { n.children.forEach(stmt); return; }
        if (n.kind === 'DECL_GROUP') { for (const d of n.declarations) if (d.init) emit('=', expr(d.init), '', ref(d.symbolId), { resultType: d.varType }); return; }
        if (n.kind === 'ASSIGN') { const v = expr(n.rhs); if (n.lhs.kind === 'VAR') emit('=', v, '', ref(n.lhs.symbolId), { resultType: n.lhs.dataType }); else emit('storeIndex', expr(n.lhs.index), v, ref(n.lhs.symbolId), { resultType: n.lhs.dataType }); return; }
        if (n.kind === 'CALL_STMT') {
            const c = n.call, fmt = c.args[0].value;
            if (c.op === 'printf') emit('print', JSON.stringify(c.args.slice(1).map(expr)), '', '', { format: fmt });
            else emit('read', JSON.stringify(c.args.slice(1).map(a => a.child.kind === 'VAR' ? { id: a.child.symbolId } : { id: a.child.symbolId, index: expr(a.child.index) })), '', '', { format: fmt });
            return;
        }
        if (n.kind === 'IF') {
            const cond = expr(n.cond), otherwise = `L${label++}`, end = n.no ? `L${label++}` : otherwise;
            emit('ifFalse', cond, '', otherwise); stmt(n.yes);
            if (n.no) { emit('goto', '', '', end); emit('label', '', '', otherwise); stmt(n.no); emit('label', '', '', end); }
            else emit('label', '', '', otherwise);
            return;
        }
        if (n.kind === 'WHILE') {
            const start = `L${label++}`, end = `L${label++}`; emit('label', '', '', start); emit('ifFalse', expr(n.cond), '', end); stmt(n.body); emit('goto', '', '', start); emit('label', '', '', end);
        }
    }
    stmt(ast);
    const optTac = rawTac.map(i => ({ ...i }));
    const numeric = value => /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(String(value));
    const setOperand = (ins, slot, value) => { ins[`${slot}Ref`] = value; ins[slot] = displayOperand(value); };
    const refresh = ins => { ins.text = textFor(ins); };
    for (const ins of optTac) {
        if (!['+', '-', '*', '/'].includes(ins.op)) continue;
        const aText = ins.arg1Ref, bText = ins.arg2Ref;
        if (numeric(aText) && numeric(bText)) {
            const a = Number(aText), b = Number(bText); if (ins.op === '/' && b === 0) continue;
            let v = ins.op === '+' ? a + b : ins.op === '-' ? a - b : ins.op === '*' ? a * b : a / b;
            if (ins.op === '/' && ins.resultType === 'int') v = Math.trunc(v);
            ins.op = '='; setOperand(ins, 'arg1', String(v)); setOperand(ins, 'arg2', '');
            ins.note = 'Constant folded'; refresh(ins); continue;
        }
        let replacement = null;
        if ((ins.op === '+' && bText === '0') || (ins.op === '-' && bText === '0') || (ins.op === '*' && bText === '1') || (ins.op === '/' && bText === '1')) replacement = aText;
        else if ((ins.op === '+' && aText === '0') || (ins.op === '*' && aText === '1')) replacement = bText;
        else if (ins.op === '*' && (aText === '0' || bText === '0')) replacement = '0';
        if (replacement !== null) {
            ins.op = '='; setOperand(ins, 'arg1', replacement); setOperand(ins, 'arg2', '');
            ins.note = 'Algebraic identity'; refresh(ins);
        }
    }
    function containsRef(value, target) {
        if (typeof value === 'string') {
            if (value === target) return true;
            const parsed = parseJson(value);
            return parsed !== value && containsRef(parsed, target);
        }
        if (Array.isArray(value)) return value.some(v => containsRef(v, target));
        if (value && typeof value === 'object') return Object.values(value).some(v => containsRef(v, target));
        return false;
    }
    // Fold a temporary directly into its sole following assignment. This keeps
    // TAC readable while making the removed copy visible in the Phase 5 diff.
    const countUses = target => optTac.reduce((count, ins) => count + (!ins.eliminated
        ? Number(containsRef(ins.arg1Ref, target)) + Number(containsRef(ins.arg2Ref, target))
        : 0), 0);
    for (let i = 0; i + 1 < optTac.length; i++) {
        const producer = optTac[i], copy = optTac[i + 1];
        if (producer.eliminated || !/^t\d+$/.test(producer.resultRef) || copy.eliminated ||
            copy.op !== '=' || copy.arg1Ref !== producer.resultRef || countUses(producer.resultRef) !== 1) continue;
        const destinationId = String(copy.resultRef).startsWith('@') ? copy.resultRef.slice(1) : copy.resultRef;
        const destination = symbolById.get(destinationId);
        if (!destination || destination.type !== producer.resultType) continue;
        producer.resultRef = copy.resultRef;
        producer.result = displayOperand(copy.resultRef);
        producer.note = producer.note ? `${producer.note}; Temporary fused` : 'Temporary fused';
        refresh(producer);
        copy.eliminated = true;
        copy.note = copy.note ? `${copy.note}; Temporary copy eliminated` : 'Temporary copy eliminated';
    }
    // Remove only dead, side-effect-free temporaries. Loads, stores, I/O and division remain observable.
    let changed;
    do {
        changed = false;
        for (let i = 0; i < optTac.length; i++) {
            const ins = optTac[i];
            if (ins.eliminated || !/^t\d+$/.test(ins.resultRef) || !['=', '+', '-', '*', '<', '>', '<=', '>=', '==', '!='].includes(ins.op)) continue;
            const usedLater = optTac.slice(i + 1).some(next => !next.eliminated &&
                (containsRef(next.arg1Ref, ins.resultRef) || containsRef(next.arg2Ref, ins.resultRef)));
            if (!usedLater) { ins.eliminated = true; ins.note = 'Dead temporary eliminated'; changed = true; }
        }
    } while (changed);

    // Twelve-bit stack VM: six opcode bits and six operand/address bits.
    const opcode = { NOP: 0, PUSH: 1, LOAD: 2, STORE: 3, ADD: 4, SUB: 5, MUL: 6, DIV: 7,
        CMP_GT: 8, CMP_LT: 9, CMP_EQ: 10, CMP_NE: 11, CMP_GE: 12, CMP_LE: 13,
        JMP: 14, JZ: 15, PUSHU: 16, LOADX: 17, STOREX: 18, PUSHF: 19, CHECKIDX: 20, PRINT: 21, SCANF: 22,
        PUSHK: 23, FADD: 24, FSUB: 25, FMUL: 26, FDIV: 27, SCALEIDX: 28 };
    const targetCode = [], labels = new Map(), branches = [], floatConstants = [], integerConstants = [], ioDescriptors = [];
    const bin6 = n => (Number(n) & 63).toString(2).padStart(6, '0');
    const codeError = message => { throw new CompileError('Code Generator', { line: 1, column: 1 }, message); };
    function emitTarget(op, operand, asm, comment, extra = {}) {
        if (targetCode.length >= 64) codeError('12-bit Stack VM code exceeds the 6-bit program-address range of 64 instructions');
        if (operand < -32 || operand > 63) codeError(`Operand ${operand} does not fit the 6-bit VM field`);
        const item = { asm, binary: `${bin6(op)} ${bin6(operand)}`, opcode: op, operand, comment, ...extra };
        targetCode.push(item); return targetCode.length - 1;
    }
    const lookupId = value => {
        if (typeof value !== 'string') return null;
        const id = value.startsWith('@') ? value.slice(1) : value;
        return symbolById.get(id) || null;
    };
    function pushOperand(value) {
        if (numeric(value)) {
            const number = Number(value), floating = /[.eE]/.test(String(value));
            if (floating) {
                let index = floatConstants.indexOf(number);
                if (index < 0) { if (floatConstants.length >= 64) codeError('Float constant pool exceeds 64 entries'); index = floatConstants.push(number) - 1; }
                emitTarget(opcode.PUSHF, index, `PUSHF C${index}`, `Push float constant ${number} from constant pool`);
            } else {
                const integer = Math.trunc(number);
                if (!Number.isSafeInteger(number) || number !== integer) codeError(`Integer literal '${value}' cannot be represented by the Stack VM`);
                if (integer >= -32 && integer <= 31) emitTarget(opcode.PUSH, integer, `PUSH ${integer}`, 'Push signed 6-bit immediate constant onto stack');
                else if (integer >= 32 && integer <= 63) emitTarget(opcode.PUSHU, integer, `PUSHU ${integer}`, 'Push unsigned 6-bit immediate constant onto stack');
                else {
                    let index = integerConstants.indexOf(integer);
                    if (index < 0) { if (integerConstants.length >= 64) codeError('Integer constant pool exceeds 64 entries'); index = integerConstants.push(integer) - 1; }
                    emitTarget(opcode.PUSHK, index, `PUSHK K${index}`, `Push integer constant ${integer} from constant pool`, { constantIndex: index, constantValue: integer });
                }
            }
            return;
        }
        const symbol = lookupId(value);
        if (!symbol || symbol.address < 0 || symbol.address > 63) codeError(`TAC operand '${displayOperand(value)}' has no address in the 12-bit VM memory map`);
        emitTarget(opcode.LOAD, symbol.address, `LOAD [${symbol.name}]`, `Load '${symbol.name}' from memory address ${symbol.address}`);
    }
    const arithmeticOpcode = { '+': opcode.ADD, '-': opcode.SUB, '*': opcode.MUL, '/': opcode.DIV,
        '>': opcode.CMP_GT, '<': opcode.CMP_LT, '==': opcode.CMP_EQ, '!=': opcode.CMP_NE,
        '>=': opcode.CMP_GE, '<=': opcode.CMP_LE };
    const floatArithmeticOpcode = { '+': opcode.FADD, '-': opcode.FSUB, '*': opcode.FMUL, '/': opcode.FDIV };
    const arithmeticAsm = { '+': 'ADD', '-': 'SUB', '*': 'MUL', '/': 'DIV', '>': 'CMP_GT', '<': 'CMP_LT',
        '==': 'CMP_EQ', '!=': 'CMP_NE', '>=': 'CMP_GE', '<=': 'CMP_LE' };
    const addressOf = value => { const symbol = lookupId(value); if (!symbol) codeError(`Unknown TAC symbol '${displayOperand(value)}'`); return symbol.address; };
    function addIoDescriptor(descriptor) {
        if (ioDescriptors.length >= 64) codeError('I/O descriptor table exceeds 64 entries');
        ioDescriptors.push(descriptor); return ioDescriptors.length - 1;
    }
    for (const ins of optTac) {
        if (ins.eliminated) continue;
        if (ins.op === 'label') {
            labels.set(ins.resultRef, targetCode.length);
            emitTarget(opcode.NOP, targetCode.length, `${ins.resultRef}:`, 'Branch target address');
        } else if (ins.op === 'goto') {
            const at = emitTarget(opcode.JMP, 0, `JMP ${ins.resultRef}`, 'Unconditional jump');
            branches.push({ at, label: ins.resultRef });
        } else if (ins.op === 'ifFalse') {
            pushOperand(ins.arg1Ref);
            const at = emitTarget(opcode.JZ, 0, `JZ ${ins.resultRef}`, 'Pop condition and jump if it is false');
            branches.push({ at, label: ins.resultRef });
        } else if (ins.op === '=') {
            pushOperand(ins.arg1Ref);
            const address = addressOf(ins.resultRef);
            emitTarget(opcode.STORE, address, `STORE [${lookupId(ins.resultRef).name}]`, `Store top of stack into '${ins.result}' (addr ${address})`);
        } else if (ins.op === 'loadIndex') {
            const array = lookupId(ins.arg1Ref);
            if (!array || !array.isArray) codeError(`Indexed load '${ins.arg1}' does not name an array`);
            pushOperand(ins.arg2Ref);
            emitTarget(opcode.CHECKIDX, array.length - 1, `CHECKIDX <= ${array.length - 1}`, `Trap unless index is in range 0..${array.length - 1}`);
            if (array.elementSize > 1) emitTarget(opcode.SCALEIDX, array.elementSize, `SCALEIDX ${array.elementSize}`, `Scale index by ${array.elementSize}-byte ${array.type} element size`);
            emitTarget(opcode.LOADX, array.address, `LOADX [${array.name}]`, `Load '${array.name}[index]' using base ${array.address}`, { elementSize: array.elementSize, arrayLength: array.length });
            const resultAddress = addressOf(ins.resultRef);
            emitTarget(opcode.STORE, resultAddress, `STORE [${lookupId(ins.resultRef).name}]`, `Store indexed-load result in '${ins.result}'`);
        } else if (ins.op === 'storeIndex') {
            const array = lookupId(ins.resultRef);
            if (!array || !array.isArray) codeError(`Indexed store '${ins.result}' does not name an array`);
            pushOperand(ins.arg1Ref);
            emitTarget(opcode.CHECKIDX, array.length - 1, `CHECKIDX <= ${array.length - 1}`, `Trap unless index is in range 0..${array.length - 1}`);
            if (array.elementSize > 1) emitTarget(opcode.SCALEIDX, array.elementSize, `SCALEIDX ${array.elementSize}`, `Scale index by ${array.elementSize}-byte ${array.type} element size`);
            pushOperand(ins.arg2Ref);
            emitTarget(opcode.STOREX, array.address, `STOREX [${array.name}]`, `Store stack value into '${array.name}[index]' using base ${array.address}`, { elementSize: array.elementSize, arrayLength: array.length });
        } else if (arithmeticOpcode[ins.op] !== undefined) {
            pushOperand(ins.arg1Ref); pushOperand(ins.arg2Ref);
            const floating = ins.resultType === 'float' || ins.resultType === 'double';
            const operation = floating && floatArithmeticOpcode[ins.op] !== undefined ? floatArithmeticOpcode[ins.op] : arithmeticOpcode[ins.op];
            const assembly = floating && floatArithmeticOpcode[ins.op] !== undefined ? `F${arithmeticAsm[ins.op]}` : arithmeticAsm[ins.op];
            emitTarget(operation, 0, assembly, `Pop operands and compute ${ins.op}`);
            const address = addressOf(ins.resultRef);
            emitTarget(opcode.STORE, address, `STORE [${lookupId(ins.resultRef).name}]`, `Store operation result in '${ins.result}'`);
        } else if (ins.op === 'print') {
            const values = parseJson(ins.arg1Ref);
            for (const value of values) pushOperand(value);
            const descriptor = addIoDescriptor({ kind: 'printf', format: ins.format, valueCount: values.length });
            emitTarget(opcode.PRINT, descriptor, `PRINT D${descriptor}`, `Format and print ${values.length} stack value(s) using ${JSON.stringify(ins.format)}`, { descriptor });
        } else if (ins.op === 'read') {
            const destinations = parseJson(ins.arg1Ref);
            const resolved = destinations.map(d => {
                const symbol = symbolById.get(d.id);
                if (!symbol) codeError('scanf destination has no resolved Symbol Table entry');
                if (d.index !== undefined) pushOperand(d.index);
                return { name: symbol.name, address: symbol.address, type: symbol.type, isArray: symbol.isArray, indexOnStack: d.index !== undefined };
            });
            const descriptor = addIoDescriptor({ kind: 'scanf', format: ins.format, destinations: resolved });
            emitTarget(opcode.SCANF, descriptor, `SCANF D${descriptor}`, `Read input into ${resolved.length} destination(s) using ${JSON.stringify(ins.format)}`, { descriptor });
        }
    }
    for (const branch of branches) {
        const destination = labels.get(branch.label);
        if (destination === undefined || destination > 63) codeError(`Branch target '${branch.label}' is missing or outside the 6-bit address range`);
        const instruction = targetCode[branch.at];
        instruction.operand = destination;
        instruction.binary = `${bin6(instruction.opcode)} ${bin6(destination)}`;
    }
    const publicTac = code => code.map(({ arg1Ref, arg2Ref, resultRef, ...visible }) => visible);
    return { rawTac: publicTac(rawTac), optTac: publicTac(optTac), runtimeTac: optTac, targetCode, floatConstants, integerConstants, ioDescriptors };
}

function scanInput(format, buffer, cursor) {
    let pos = cursor; const values = [];
    const skipSpace = () => { while (/\s/.test(buffer[pos] || '') && pos < buffer.length) pos++; };
    for (const part of formatParts(format)) {
        if (part.literal !== undefined) {
            for (let i = 0; i < part.literal.length; i++) {
                if (/\s/.test(part.literal[i])) { while (/\s/.test(part.literal[i] || '') && i < part.literal.length) i++; skipSpace(); i--; continue; }
                if (pos >= buffer.length) return { waiting: true };
                if (buffer[pos] !== part.literal[i]) return { error: `Input did not match scanf format near '${part.literal.slice(i)}'` };
                pos++;
            }
            continue;
        }
        const spec = part.specifier;
        if (part.type === 'char') {
            if (pos >= buffer.length) return { waiting: true };
            values.push(buffer.charCodeAt(pos++));
            continue;
        }
        skipSpace();
        if (pos >= buffer.length) return { waiting: true };
        const remaining = buffer.slice(pos);
        const integerPattern = spec === 'i' ? /^[+-]?(?:0[xX][0-9A-Fa-f]+|0[0-7]*|[1-9][0-9]*)/ : /^[+-]?\d+/;
        const numberPattern = /^[+-]?(?:(?:\d+\.?\d*)|(?:\.\d+))(?:[eE][+-]?\d+)?/;
        const match = remaining.match(part.type === 'int' ? integerPattern : numberPattern);
        if (!match) {
            if (/^[+-]?$/.test(remaining) || (part.type !== 'int' && /^[+-]?(?:\d+\.?\d*|\.\d+)[eE][+-]?$/.test(remaining))) return { waiting: true };
            const inputKind = part.type === 'int' ? 'integer' : part.type === 'char' ? 'character' : part.type;
            return { error: `Invalid ${inputKind} input '${remaining.match(/^\S+/)?.[0] || remaining}'` };
        }
        let value = part.type === 'int' && spec === 'i' ? Number.parseInt(match[0], 0) : Number(match[0]);
        if (!Number.isFinite(value)) return { error: `Invalid numeric input '${match[0]}'` };
        values.push(value); pos += match[0].length;
    }
    return { values, cursor: pos };
}

function castValue(value, type) {
    const numeric = Number(value);
    if (type === 'char') return ((Math.trunc(numeric) % 256) + 256) % 256;
    if (type === 'int') return Math.trunc(numeric) | 0;
    if (type === 'float') return Math.fround(numeric);
    return numeric;
}

function createVm(program, symbols) {
    const memory = Object.create(null);
    for (const s of symbols) memory[s.id] = s.isArray ? Array(s.length).fill(0) : 0;
    return { pc: 0, memory, output: '', input: '', inputCursor: 0, steps: 0, complete: false, runtimeError: null, program, symbols };
}

function runVm(vm, appendedInput = '') {
    vm.input += appendedInput;
    const code = vm.program, byLabel = new Map(); code.forEach((x, i) => { if (x.op === 'label') byLabel.set(x.result, i); });
    const value = x => {
        if (typeof x === 'number') return x;
        if (/^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(String(x))) return Number(x);
        if (String(x).startsWith('@')) return vm.memory[String(x).slice(1)];
        if (Object.prototype.hasOwnProperty.call(vm.memory, x)) return vm.memory[x];
        throw new Error(`VM read from unknown value '${x}'`);
    };
    const checkedIndex = (id, raw) => {
        const s = vm.symbols.find(x => x.id === id), index = value(raw);
        if (!s || !s.isArray) throw new Error('Indexed memory operation used a non-array');
        if (!Number.isInteger(index) || index < 0 || index >= s.length) throw new Error(`Array index ${index} is outside '${s.name}[0..${s.length - 1}]'`);
        return index;
    };
    const symbolFor = id => vm.symbols.find(s => s.id === id);
    const idFor = ref => String(ref).startsWith('@') ? String(ref).slice(1) : String(ref);
    const writeValue = (ref, v, type) => {
        const id = idFor(ref), symbol = symbolFor(id);
        vm.memory[id] = castValue(v, type || symbol?.type || 'int');
    };
    const formatOutput = (fmt, vals) => {
        let i = 0, out = '';
        for (const part of formatParts(fmt)) {
            if (part.literal !== undefined) { out += part.literal; continue; }
            const v = Number(value(vals[i++]));
            if (part.type === 'char') out += String.fromCharCode(((Math.trunc(v) % 256) + 256) % 256);
            else if (part.type === 'int') out += String(Math.trunc(v));
            else out += v.toFixed(6);
        }
        return out;
    };
    try {
        while (vm.pc < code.length) {
            if (++vm.steps > 100000) throw new Error('Execution step limit exceeded (possible infinite loop)');
            const ins = code[vm.pc];
            if (ins.eliminated || ins.op === 'label') { vm.pc++; continue; }
            const a1 = ins.arg1Ref ?? ins.arg1, a2 = ins.arg2Ref ?? ins.arg2, result = ins.resultRef ?? ins.result;
            if (ins.op === 'goto') { if (!byLabel.has(result)) throw new Error(`Unknown label '${result}'`); vm.pc = byLabel.get(result); continue; }
            if (ins.op === 'ifFalse') { if (!value(a1)) { if (!byLabel.has(result)) throw new Error(`Unknown label '${result}'`); vm.pc = byLabel.get(result); } else vm.pc++; continue; }
            if (ins.op === 'print') { vm.output += formatOutput(ins.format, JSON.parse(a1)); vm.pc++; continue; }
            if (ins.op === 'read') {
                const parsed = scanInput(ins.format, vm.input, vm.inputCursor);
                if (parsed.waiting) return { waitingForInput: true, inputPrompt: `Enter ${formatParts(ins.format).filter(part => part.specifier).length || 1} value(s) for scanf` };
                if (parsed.error) throw new Error(parsed.error);
                const dests = JSON.parse(a1);
                dests.forEach((d, i) => {
                    const symbol = symbolFor(d.id), scanned = castValue(parsed.values[i], symbol?.type || 'int');
                    if (d.index !== undefined) vm.memory[d.id][checkedIndex(d.id, d.index)] = scanned;
                    else vm.memory[d.id] = scanned;
                });
                vm.inputCursor = parsed.cursor; vm.pc++; continue;
            }
            if (ins.op === 'loadIndex') { const id = a1.slice(1), index = checkedIndex(id, a2); writeValue(result, vm.memory[id][index], ins.resultType); vm.pc++; continue; }
            if (ins.op === 'storeIndex') { const id = idFor(result), index = checkedIndex(id, a1); vm.memory[id][index] = castValue(value(a2), ins.resultType || symbolFor(id)?.type); vm.pc++; continue; }
            if (ins.op === '=') { writeValue(result, value(a1), ins.resultType); vm.pc++; continue; }
            const a = Number(value(a1)), b = Number(value(a2));
            const ops = { '+': () => a + b, '-': () => a - b, '*': () => a * b, '/': () => { if (b === 0) throw new Error('Division by zero'); const result = a / b; return ins.resultType === 'int' ? Math.trunc(result) : result; }, '<': () => +(a < b), '>': () => +(a > b), '<=': () => +(a <= b), '>=': () => +(a >= b), '==': () => +(a === b), '!=': () => +(a !== b) };
            if (!ops[ins.op]) throw new Error(`Unsupported VM instruction '${ins.op}'`);
            writeValue(result, ops[ins.op](), ins.resultType); vm.pc++;
        }
        vm.complete = true;
        return { waitingForInput: false };
    } catch (e) { vm.runtimeError = e.message; return { waitingForInput: false, runtimeError: e.message }; }
}

function compile(source) {
    let tokens = [], ast = null, semantics = { symbols: [], errors: [] }, generated = { rawTac: [], optTac: [], targetCode: [], floatConstants: [], integerConstants: [], ioDescriptors: [] };
    try {
        tokens = lex(source);
        ast = parse(tokens);
        semantics = semantic(ast);
        if (semantics.errors.length) return result(false);
        generated = generate(ast, semantics.symbols);
        const vm = createVm(generated.runtimeTac, semantics.symbols);
        const status = runVm(vm);
        const execution = { ...status, completed: vm.complete, runtimeOutput: vm.output,
            symbolTable: vm.symbols.map(s => ({ ...s, value: s.isArray ? [...vm.memory[s.id]] : vm.memory[s.id] })) };
        // Publish the VM's post-execution values in the main symbol table so
        // the visualizer and API consumers see the same state as execution.
        return { ...result(true), symbolTable: execution.symbolTable, execution, vm };
    } catch (e) {
        const error = e instanceof CompileError ? e : new CompileError('Compiler', { line: 1, column: 1 }, e.message || String(e));
        return { ...result(false), errors: [{ phase: error.phase, line: error.line, column: error.column, message: error.message }] };
    }
    function result(success) {
        return {
            success,
            tokens,
            ast: ast || { id: 1, kind: 'PROGRAM', label: 'Program', line: 1, dataType: 'void', children: [] },
            symbolTable: semantics.symbols.map(s => ({ ...s, value: s.isArray ? [...s.value] : s.value })),
            errors: semantics.errors,
            rawTac: generated.rawTac,
            optTac: generated.optTac,
            targetCode: generated.targetCode,
            floatConstants: generated.floatConstants,
            integerConstants: generated.integerConstants,
            ioDescriptors: generated.ioDescriptors,
            targetFormat: '12-bit Stack VM (6-bit opcode + 6-bit operand)'
        };
    }
}

function continueExecution(vm, input) {
    const status = runVm(vm, input);
    const symbolTable = vm.symbols.map(s => ({ ...s, value: s.isArray ? [...vm.memory[s.id]] : vm.memory[s.id] }));
    return { ...status, completed: vm.complete, runtimeOutput: vm.output, symbolTable };
}

module.exports = { compile, continueExecution };
