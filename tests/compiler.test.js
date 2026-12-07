'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { compile, continueExecution } = require('../compiler');

function compiled(source) {
    const result = compile(source);
    assert.equal(result.success, true, JSON.stringify(result.errors));
    return result;
}

test('multi-variable declarations evaluate initializers in order and printf emits VM values', () => {
    const r = compiled('int a = 5, b = 10, c = a + b; printf("%d %d %d\\n", a, b, c);');
    assert.equal(r.execution.runtimeOutput, '5 10 15\n');
});

test('array stores, indexed loads, and arithmetic use element storage', () => {
    const r = compiled('int arr[3]; arr[0] = 10; arr[1] = 20; arr[2] = arr[0] + arr[1]; printf("%d\\n", arr[2]);');
    assert.equal(r.execution.runtimeOutput, '30\n');
    assert.deepEqual(r.execution.symbolTable.find(s => s.name === 'arr').value, [10, 20, 30]);
});

test('scanf pauses and resumes the same VM without repeating prior output', () => {
    const r = compiled('int a, b; printf("Ready\\n"); scanf("%d %d", &a, &b); printf("Sum = %d\\n", a + b);');
    assert.equal(r.execution.waitingForInput, true);
    assert.equal(r.execution.runtimeOutput, 'Ready\n');
    const partial = continueExecution(r.vm, '7\n');
    assert.equal(partial.waitingForInput, true);
    assert.equal(partial.runtimeOutput, 'Ready\n');
    const resumed = continueExecution(r.vm, '8\n');
    assert.equal(resumed.completed, true);
    assert.equal(resumed.runtimeOutput, 'Ready\nSum = 15\n');
});

test('scanf reads floats and printf uses six decimal places for %f', () => {
    const r = compiled('float price; scanf("%f", &price); printf("Price = %f\\n", price);');
    assert.equal(r.execution.waitingForInput, true);
    const resumed = continueExecution(r.vm, '12.5\n');
    assert.equal(resumed.runtimeOutput, 'Price = 12.500000\n');
});

test('char, float, and double literals, promotions, storage sizes, and format specifiers work', () => {
    const r = compiled("char initial = 'A'; int ordinal = initial + 1; float price = 19.99f; float rate = 0.5f; float total = price + rate; double pi = 3.1415926535; printf(\"%c %i %f %lf\\n\", initial, ordinal, total, pi);");
    assert.equal(r.execution.runtimeOutput, 'A 66 20.490000 3.141593\n');
    const symbols = Object.fromEntries(r.symbolTable.map(s => [s.name, s]));
    assert.deepEqual([symbols.initial.address, symbols.initial.sizeBytes], [0, 1]);
    assert.deepEqual([symbols.ordinal.address, symbols.ordinal.sizeBytes], [1, 4]);
    assert.deepEqual([symbols.price.address, symbols.price.sizeBytes], [5, 4]);
    assert.deepEqual([symbols.pi.address, symbols.pi.sizeBytes], [17, 8]);
    assert.equal(symbols.initial.value, 65);
    assert.equal(symbols.price.value, Math.fround(19.99));
    assert.equal(symbols.total.value, Math.fround(20.49));
    assert.equal(symbols.pi.value, 3.1415926535);
    assert.ok(r.targetCode.some(i => i.asm.startsWith('FADD')));
    assert.ok(r.targetCode.some(i => i.asm.startsWith('PUSHK')));
    assert.ok(r.targetCode.every(i => i.binary === `${(i.opcode & 63).toString(2).padStart(6, '0')} ${(i.operand & 63).toString(2).padStart(6, '0')}`));
});

test('scanf maps %c, %i, %f, and %lf to char, int, float, and double', () => {
    const r = compiled('char letter; int count; float ratio; double measure; scanf("%c %i %f %lf", &letter, &count, &ratio, &measure); printf("%c %d %f %lf", letter, count, ratio, measure);');
    assert.equal(r.execution.waitingForInput, true);
    const resumed = continueExecution(r.vm, 'Z 0x10 2.5 3.1415926535\n');
    assert.equal(resumed.runtimeOutput, 'Z 16 2.500000 3.141593');
    assert.deepEqual(r.vm.symbols.slice(0, 4).map(s => [s.type, s.address, s.sizeBytes]), [
        ['char', 0, 1], ['int', 1, 4], ['float', 5, 4], ['double', 9, 8]
    ]);
});

test('typed arrays allocate byte strides and reject unsafe narrowing assignments', () => {
    const r = compiled("char chars[2]; int numbers[2]; double values[2]; chars[1] = 'q'; values[1] = 3.1415926535; printf(\"%c %lf\", chars[1], values[1]);");
    assert.equal(r.execution.runtimeOutput, 'q 3.141593');
    const arrays = Object.fromEntries(r.symbolTable.filter(s => s.isArray).map(s => [s.name, s]));
    assert.deepEqual([arrays.chars.address, arrays.chars.sizeBytes, arrays.chars.elementSize], [0, 2, 1]);
    assert.deepEqual([arrays.numbers.address, arrays.numbers.sizeBytes, arrays.numbers.elementSize], [2, 8, 4]);
    assert.deepEqual([arrays.values.address, arrays.values.sizeBytes, arrays.values.elementSize], [10, 16, 8]);
    assert.ok(r.targetCode.some(i => i.asm === 'STOREX [chars]' && i.elementSize === 1));
    assert.ok(r.targetCode.some(i => i.asm === 'STOREX [values]' && i.elementSize === 8));
    for (const source of ['int value = 1.5;', 'int value; value = 2.5;', 'float value; scanf("%lf", &value);', 'char value; printf("%d", value);']) {
        assert.equal(compile(source).success, false, source);
    }
});

test('scanf accepts an array element as a C address destination and rejects malformed input', () => {
    const r = compiled('int values[2]; scanf("%d", &values[1]); printf("%d\\n", values[1]);');
    const resumed = continueExecution(r.vm, '9\n');
    assert.equal(resumed.runtimeOutput, '9\n');
    assert.deepEqual(resumed.symbolTable.find(s => s.name === 'values').value, [0, 9]);

    const invalid = compiled('int n; scanf("%d", &n);');
    const failed = continueExecution(invalid.vm, 'not-an-int\n');
    assert.match(failed.runtimeError, /Invalid integer input/);
});

test('arrays, declarations, input, and output compose across a resume', () => {
    const r = compiled('int values[3]; int a = 10, b = 20; values[0] = a; values[1] = b; values[2] = values[0] + values[1]; printf("Values: %d %d %d\\n", values[0], values[1], values[2]); int index; scanf("%d", &index); printf("Selected value = %d\\n", values[index]);');
    assert.equal(r.execution.waitingForInput, true);
    assert.equal(r.execution.runtimeOutput, 'Values: 10 20 30\n');
    const resumed = continueExecution(r.vm, '1\n');
    assert.equal(resumed.runtimeOutput, 'Values: 10 20 30\nSelected value = 20\n');
});

test('while-loop regression and runtime bounds checks', () => {
    const r = compiled('int i = 0, sum = 0; while (i < 3) { sum = sum + i; i = i + 1; } printf("%d\\n", sum);');
    assert.equal(r.execution.runtimeOutput, '3\n');
    const bad = compiled('int a[2], i = 3; printf("%d", a[i]);');
    assert.match(bad.execution.runtimeError, /outside/);
});

test('if/else comparisons and escaped printf strings preserve output order', () => {
    const r = compiled('int value = 0; if (2 >= 1) { value = 4; } else { value = 9; } printf("A\\tB: %d\\n", value);');
    assert.equal(r.execution.runtimeOutput, 'A\tB: 4\n');
});

test('integer division truncates while floating-point division retains fractions', () => {
    const r = compiled('int whole = 5 / 2; float fraction = 5.0 / 2.0; printf("%d %f", whole, fraction);');
    assert.equal(r.execution.runtimeOutput, '2 2.500000');
});

test('TAC preserves source names, optimizes constants and identities, and emits 12-bit stack words', () => {
    const r = compiled('int a = 5; int b = a + 2 * 3 + 0; if (b > 10) { b = b - 1; } printf("b = %d\\n", b);');
    assert.equal(r.execution.runtimeOutput, 'b = 10\n');
    assert.match(r.rawTac.map(i => i.text).join('\n'), /t1 = 2 \* 3/);
    assert.ok(r.optTac.some(i => i.text === 't1 = 6' && i.note === 'Constant folded'));
    assert.ok(r.optTac.some(i => i.note.includes('Algebraic identity')));
    assert.ok(r.optTac.some(i => i.note === 'Temporary copy eliminated'));
    assert.ok(r.optTac.filter(i => !i.eliminated).length < r.rawTac.length);
    assert.doesNotMatch(JSON.stringify({ rawTac: r.rawTac, optTac: r.optTac }), /@s\d+/);
    assert.equal(r.targetFormat, '12-bit Stack VM (6-bit opcode + 6-bit operand)');
    assert.ok(r.targetCode.some(i => /^PUSHU?\b/.test(i.asm)));
    const addressOf = name => r.symbolTable.find(symbol => symbol.name === name).address;
    const loadA = r.targetCode.find(i => i.asm === 'LOAD [a]');
    const loadT1 = r.targetCode.find(i => i.asm === 'LOAD [t1]');
    const storeB = r.targetCode.find(i => i.asm === 'STORE [b]');
    const storeT1 = r.targetCode.find(i => i.asm === 'STORE [t1]');
    assert.ok(loadA);
    assert.ok(loadT1);
    assert.ok(storeB);
    assert.ok(storeT1);
    assert.equal(loadA.operand, addressOf('a'));
    assert.equal(loadT1.operand, addressOf('t1'));
    assert.equal(storeB.operand, addressOf('b'));
    assert.equal(storeT1.operand, addressOf('t1'));
    const bits6 = value => (value & 63).toString(2).padStart(6, '0');
    assert.ok(r.targetCode.every(i => i.binary === `${bits6(i.opcode)} ${bits6(i.operand)}`));
    assert.ok(r.targetCode.every(i => i.binary.replace(' ', '').length === 12));
});

test('array access AST groups the base and index and generates checked indexed stack operations', () => {
    const r = compiled('int arr[2]; arr[1] = 4; printf("%d", arr[1]);');
    assert.equal(r.execution.runtimeOutput, '4');
    const declarationName = r.tokens.findIndex(token => token.lexeme === 'arr');
    assert.deepEqual(r.tokens.slice(declarationName, declarationName + 4).map(token => token.lexeme), ['arr', '[', '2', ']']);
    const pending = [r.ast]; let access;
    while (pending.length) {
        const node = pending.pop();
        if (node.kind === 'INDEX') { access = node; break; }
        pending.push(...(node.children || []));
    }
    assert.equal(access.label, 'ArrayAccess(arr)');
    assert.deepEqual(access.children.map(node => node.kind), ['ARRAY_BASE', 'NUM']);
    assert.ok(r.targetCode.some(i => /^LOADX\b/.test(i.asm)));
    assert.ok(r.targetCode.some(i => /^STOREX\b/.test(i.asm)));
    assert.ok(r.targetCode.some(i => /^CHECKIDX\b/.test(i.asm)));
    const arrayAddress = r.symbolTable.find(symbol => symbol.name === 'arr').address;
    assert.ok(r.targetCode.some(i => i.asm === 'LOADX [arr]' && i.operand === arrayAddress));
    assert.ok(r.targetCode.some(i => i.asm === 'STOREX [arr]' && i.operand === arrayAddress));
    assert.ok(r.targetCode.some(i => /^STORE \[t\d+\]$/.test(i.asm)));
});

test('displayed TAC names remain readable while private IDs preserve shadowed storage', () => {
    const r = compiled('int value = 1; { int value = 2; printf("%d", value); } printf("%d", value);');
    assert.equal(r.execution.runtimeOutput, '21');
    assert.equal(r.symbolTable.filter(s => s.name === 'value').length, 2);
    assert.ok(r.rawTac.some(i => i.text.includes('value')));
    assert.doesNotMatch(JSON.stringify({ rawTac: r.rawTac, optTac: r.optTac }), /@s\d+/);
});

test('temporary names do not collide with user-defined identifiers', () => {
    const r = compiled('int t1 = 3; int result = t1 + 2 * 3;');
    assert.ok(r.rawTac.some(i => i.text === 't2 = 2 * 3'));
    assert.ok(r.rawTac.some(i => i.text === 't3 = t1 + t2'));
});

test('invalid C subset input reports compiler diagnostics', () => {
    for (const source of [
        'int a; a = missing;',
        'int a, a;',
        'int a[0];',
        'int a; printf("%d %d", a);',
        'int a; scanf("%f", &a);',
        'int a; a = 2',
        'int a[2][2];'
    ]) {
        const r = compile(source);
        assert.equal(r.success, false, source);
        assert.ok(r.errors.length, source);
    }
    const invalidPrintf = compile('printf(10);');
    assert.equal(invalidPrintf.success, false);
    assert.match(invalidPrintf.errors[0].message, /First argument to printf must be a string-literal format/);
});
