var PRESETS = {
    arithIf: [
        "// 01. Arithmetic, Constant Folding & If-Else",
        "int a = 5;",
        "int b = a + 2 * 3 + 0;",
        "if (b > 10) {",
        "    b = b - 1;",
        "}",
        "printf(\"b = %d\\n\", b);"
    ].join("\n"),

    whileSum: [
        "// 02. While Loop: Sum of integers 1..5",
        "int n = 5;",
        "int sum = 0;",
        "while (n > 0) {",
        "    sum = sum + n;",
        "    n = n - 1;",
        "}"
    ].join("\n"),

    factorial: [
        "// 03. While Loop: Factorial (5! = 120)",
        "int num = 5;",
        "int fact = 1;",
        "while (num > 1) {",
        "    fact = fact * num;",
        "    num = num - 1;",
        "}"
    ].join("\n"),

    nestedFlow: [
        "// 04. Nested Control Flow (While + If-Else)",
        "int i = 4;",
        "int score = 0;",
        "while (i > 0) {",
        "    if (i > 2) {",
        "        score = score + 10;",
        "    } else {",
        "        score = score + 5;",
        "    }",
        "    i = i - 1;",
        "}"
    ].join("\n"),

    floatOpt: [
        "// 05. Float Math, Constant Folding & Algebraic Identity",
        "float base = 12.5;",
        "float rate = 2.0 * 1.5;",
        "float copy = base + 0;",
        "float total = copy * 1 + rate;"
    ].join("\n"),

    typedData: [
        "// 06. Character, integer promotion, float, and double I/O",
        "char initial = 'A';",
        "int ordinal = initial + 1;",
        "float price = 19.99f;",
        "double pi = 3.1415926535;",
        "printf(\"%c %i %f %lf\\n\", initial, ordinal, price, pi);"
    ].join("\n"),

    errLexical: [
        "// 07. Phase 1 Error: Lexical Analyzer",
        "int 123abc = 10;",
        "int price$ = 50 @ 2;"
    ].join("\n"),

    errSyntaxSemi: [
        "// 08. Phase 2 Error: Syntax Analyzer (Missing Semicolon)",
        "int x = 10",
        "int y = x + 5;"
    ].join("\n"),

    errSyntaxParen: [
        "// 09. Phase 2 Error: Syntax Analyzer (Unclosed Parenthesis)",
        "int count = 5;",
        "if (count > 0 {",
        "    count = count - 1;",
        "}"
    ].join("\n"),

    errSemUndeclared: [
        "// 10. Phase 3 Error: Semantic Analyzer (Undeclared Variable)",
        "int a = 10;",
        "int b = a + ghostVar;",
        "result = b * 2;"
    ].join("\n"),

    errSemType: [
        "// 11. Phase 3 Error: Semantic Analyzer (Type Mismatch & Redecl)",
        "int items = 3.14;",
        "int items = 20;",
        "float ratio = 1.5;",
        "int badAssign = ratio + 2;"
    ].join("\n")
};

var PHASE_DETAILS = {
    1: {
        title: "Lexical Analyzer",
        func: "lexical_analyzer()",
        desc: "Scans raw source characters, strips comments/whitespace, classifies lexemes into Tokens, and registers identifiers in the Symbol Table."
    },
    2: {
        title: "Syntax Analyzer (AST)",
        func: "syntax_analyzer()",
        desc: "Recursive Descent Parser validates token grammar rules and constructs the hierarchical Abstract Syntax Tree (AST) below."
    },
    3: {
        title: "Semantic Analyzer",
        func: "semantic_visit()",
        desc: "Walks the AST to validate declarations, scopes, numeric promotions, and int/char/float/double assignments, then annotates each expression."
    },
    4: {
        title: "Intermediate Code Generator (TAC)",
        func: "intermediate_code_generator()",
        desc: "Flattens the validated AST into Three-Address Code using declared variable names, temporary registers (t1, t2), and branch labels (L1, L2)."
    },
    5: {
        title: "Code Optimizer (Side-by-Side Diff)",
        func: "code_optimizer()",
        desc: "Compares Raw TAC against Optimized TAC after applying Constant Folding, Algebraic Identity (x+0, x*1), Temporary Fusion, and Dead Temporary Elimination."
    },
    6: {
        title: "Target Code Generator",
        func: "code_generator()",
        desc: ""
    }
};

var currentData = null;
var activePhase = 1;

document.addEventListener("DOMContentLoaded", function () {
    var editor = document.getElementById("sourceEditor");
    var presetSelect = document.getElementById("presetSelect");

    editor.value = PRESETS.arithIf;
    syncGutter();

    editor.addEventListener("input", syncGutter);
    editor.addEventListener("scroll", function () {
        document.getElementById("lineNumbers").scrollTop = editor.scrollTop;
    });

    editor.addEventListener("keydown", function (e) {
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            compileSource();
        }
    });

    presetSelect.addEventListener("change", function () {
        editor.value = PRESETS[presetSelect.value];
        syncGutter();
        compileSource();
    });

    document.getElementById("compileBtn").addEventListener("click", compileSource);
    document.getElementById("clearOutputBtn").addEventListener("click", function () {
        document.getElementById("programOutput").textContent = "";
        document.getElementById("runtimeError").textContent = "";
        document.getElementById("runtimeError").hidden = true;
        document.getElementById("programStatus").textContent = "Output cleared";
    });
    document.getElementById("submitInputBtn").addEventListener("click", resumeExecution);

    var cards = document.querySelectorAll(".stage-card");
    for (var i = 0; i < cards.length; i++) {
        (function (card) {
            card.addEventListener("click", function () {
                selectPhase(parseInt(card.dataset.phase, 10));
            });
        })(cards[i]);
    }

    document.getElementById("boxTarget").addEventListener("click", function () {
        selectPhase(6);
    });

    document.getElementById("prevPhaseBtn").addEventListener("click", function () {
        if (activePhase > 1) selectPhase(activePhase - 1);
    });

    document.getElementById("nextPhaseBtn").addEventListener("click", function () {
        if (activePhase < 6) selectPhase(activePhase + 1);
    });

    window.addEventListener("resize", drawBusConnectors);
    setTimeout(drawBusConnectors, 80);

    compileSource();
});

function syncGutter() {
    var editor = document.getElementById("sourceEditor");
    var lines = editor.value.split("\n");
    var totalLines = lines.length;
    var errLines = {};

    if (currentData && currentData.errors) {
        for (var k = 0; k < currentData.errors.length; k++) {
            errLines[currentData.errors[k].line] = true;
        }
    }

    var html = "";
    for (var i = 1; i <= totalLines; i++) {
        var cls = errLines[i] ? "err-line-num" : "";
        html += '<div class="' + cls + '">' + i + '</div>';
    }
    document.getElementById("lineNumbers").innerHTML = html;

    var firstCodeLine = "int a = 5;";
    for (var j = 0; j < lines.length; j++) {
        var trimmed = lines[j].trim();
        if (trimmed && trimmed.indexOf("//") !== 0) {
            firstCodeLine = trimmed;
            break;
        }
    }
    document.getElementById("srcPreview").textContent = firstCodeLine.slice(0, 18);
}

function drawBusConnectors() {
    var ribbon = document.getElementById("diagramCanvas");
    var svg = document.getElementById("connectorSvg");
    if (!ribbon || !svg) return;

    var rRect = ribbon.getBoundingClientRect();
    var symBox = document.getElementById("boxSymTab").getBoundingClientRect();
    var errBox = document.getElementById("boxErrHandler").getBoundingClientRect();

    var symX = symBox.left - rRect.left + symBox.width / 2;
    var symY = symBox.top - rRect.top;

    var errX = errBox.left - rRect.left + errBox.width / 2;
    var errY = errBox.top - rRect.top;

    var paths = "";
    for (var i = 1; i <= 6; i++) {
        var card = document.getElementById("phaseBox" + i);
        if (!card) continue;
        var cRect = card.getBoundingClientRect();
        var cx = cRect.left - rRect.left + cRect.width / 2;
        var cy = cRect.bottom - rRect.top;

        paths += '<path d="M ' + symX + ' ' + symY + ' C ' + symX + ' ' + (symY - 12) + ', ' + cx + ' ' + (cy + 12) + ', ' + cx + ' ' + cy + '" fill="none" stroke="#3f3f46" stroke-width="1.1" stroke-dasharray="3,3" />';
        paths += '<path d="M ' + errX + ' ' + errY + ' C ' + errX + ' ' + (errY - 12) + ', ' + cx + ' ' + (cy + 12) + ', ' + cx + ' ' + cy + '" fill="none" stroke="#3f3f46" stroke-width="1.1" stroke-dasharray="3,3" />';
    }
    svg.innerHTML = paths;
}

async function compileSource() {
    // Strip any invisible non-breaking spaces (\u00A0) from copied code
    var rawCode = document.getElementById("sourceEditor").value;
    var code = rawCode.replace(/\u00A0/g, " ");
    document.getElementById("programStatus").textContent = "Compiling";
    document.getElementById("programOutput").textContent = "";
    document.getElementById("runtimeError").textContent = "";
    document.getElementById("runtimeError").hidden = true;
    document.getElementById("submitInputBtn").hidden = true;

    try {
        var res = await fetch("/compile", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code: code, input: document.getElementById("programInput").value })
        });
        var data = await res.json();
        if (!res.ok) throw new Error((data && data.backendError) || ("HTTP " + res.status));

        // Validate that all required compiler output fields exist
        if (
            !data ||
            data.backendError ||
            !data.ast ||
            !Array.isArray(data.tokens) ||
            !Array.isArray(data.symbolTable) ||
            !Array.isArray(data.errors) ||
            !Array.isArray(data.rawTac) ||
            !Array.isArray(data.optTac) ||
            !Array.isArray(data.targetCode)
        ) {
            throw new Error((data && data.backendError) || "Invalid compiler JSON schema");
        }

        currentData = data;
        if (data.waitingForInput) document.getElementById("programInput").value = "";
        document.getElementById("programOutput").textContent = data.runtimeOutput || "";
        updateExecutionUi(data);
    } catch (err) {
        currentData = {
            tokens: [], ast: { id: 1, kind: "PROGRAM", label: "Unavailable", line: 1, dataType: "void", children: [] },
            symbolTable: [], errors: [{ phase: "Compiler Backend", line: 1, column: 1, message: err.message }],
            rawTac: [], optTac: [], targetCode: []
        };
        document.getElementById("programOutput").textContent = "";
        document.getElementById("programStatus").textContent = "Failed";
        document.getElementById("submitInputBtn").hidden = true;
        document.getElementById("runtimeError").textContent = "Compiler service error: " + err.message;
        document.getElementById("runtimeError").hidden = false;
        syncGutter();
        updatePipelineRibbon();
        renderSymbolTable();
        renderErrorConsole();
        selectPhase(1);
        drawBusConnectors();
        return;
    }

    syncGutter();
    updatePipelineRibbon();
    renderSymbolTable();
    renderErrorConsole();

    if (currentData.errors.length > 0) {
        var phaseName = currentData.errors[0].phase;
        if (phaseName.indexOf("Lexical") !== -1) selectPhase(1);
        else if (phaseName.indexOf("Syntax") !== -1) selectPhase(2);
        else if (phaseName.indexOf("Semantic") !== -1) selectPhase(3);
        else selectPhase(activePhase);
    } else {
        selectPhase(activePhase);
    }
    drawBusConnectors();
}

function updateExecutionUi(data) {
    var output = document.getElementById("programOutput");
    var runtimeError = document.getElementById("runtimeError");
    var submit = document.getElementById("submitInputBtn");
    output.textContent = data.runtimeOutput || "";
    runtimeError.textContent = data.runtimeError || "";
    runtimeError.hidden = !data.runtimeError;
    submit.hidden = !data.waitingForInput;
    document.getElementById("programStatus").textContent = data.errors && data.errors.length ? "Failed: compilation error"
        : data.runtimeError ? "Failed: runtime error"
        : data.waitingForInput ? (data.inputPrompt || "Waiting for input")
        : data.completed ? "Completed" : "Ready";
}

async function resumeExecution() {
    if (!currentData || !currentData.sessionId) return;
    var inputBox = document.getElementById("programInput");
    var input = inputBox.value;
    document.getElementById("programStatus").textContent = "Running";
    document.getElementById("submitInputBtn").disabled = true;
    try {
        var response = await fetch("/resume", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sessionId: currentData.sessionId, input: input })
        });
        var result = await response.json();
        if (!response.ok || result.backendError) throw new Error(result.backendError || ("HTTP " + response.status));
        currentData.runtimeOutput = result.runtimeOutput;
        currentData.runtimeError = result.runtimeError;
        currentData.waitingForInput = result.waitingForInput;
        currentData.completed = result.completed;
        currentData.inputPrompt = result.inputPrompt;
        currentData.sessionId = result.sessionId;
        currentData.symbolTable = result.symbolTable || currentData.symbolTable;
        inputBox.value = "";
        updateExecutionUi(currentData);
        renderSymbolTable();
    } catch (error) {
        document.getElementById("runtimeError").textContent = error.message;
        document.getElementById("runtimeError").hidden = false;
        document.getElementById("programStatus").textContent = "Failed";
    } finally {
        document.getElementById("submitInputBtn").disabled = false;
    }
}

function updatePipelineRibbon() {
    var errPhases = {};
    for (var k = 0; k < currentData.errors.length; k++) {
        errPhases[currentData.errors[k].phase] = true;
    }

    var mapName = {
        1: "Lexical Analyzer",
        2: "Syntax Analyzer",
        3: "Semantic Analyzer",
        4: "Intermediate Code Generator",
        5: "Code Optimizer",
        6: "Code Generator"
    };

    var halted = false;
    for (var i = 1; i <= 6; i++) {
        var card = document.getElementById("phaseBox" + i);
        var badge = document.getElementById("statusPhase" + i);
        card.classList.remove("phase-error");

        if (errPhases["Compiler Backend"]) {
            badge.textContent = "OFF";
            continue;
        }

        if (errPhases[mapName[i]]) {
            card.classList.add("phase-error");
            badge.textContent = "ERR";
            halted = true;
        } else if (halted && i >= 3) {
            badge.textContent = "SKIP";
        } else {
            badge.textContent = "OK";
        }
    }

    document.getElementById("metaPhase1").textContent = currentData.tokens.length + " Tokens";
    document.getElementById("metaPhase4").textContent = currentData.rawTac.length + " TAC Lines";

    var keptCount = 0;
    for (var j = 0; j < currentData.optTac.length; j++) {
        if (!currentData.optTac[j].eliminated) keptCount++;
    }
    document.getElementById("metaPhase5").textContent = keptCount + " Kept";
    document.getElementById("metaPhase6").textContent = currentData.targetCode.length + " Opcodes";

    document.getElementById("diagSymMeta").textContent = currentData.symbolTable.length + " symbols";
    document.getElementById("diagErrMeta").textContent = currentData.errors.length + " errors";
    document.getElementById("boxErrHandler").classList.toggle("has-error", currentData.errors.length > 0);

    var targetBits = document.getElementById("targetPreviewBits");
    if (currentData.targetCode.length > 0) {
        targetBits.textContent = currentData.targetCode[0].binary;
        targetBits.style.color = "#10b981";
    } else {
        targetBits.textContent = "HALT (ERR)";
        targetBits.style.color = "#ef4444";
    }
}

function padTwo(n) {
    return String(n).padStart(2, "0");
}

function selectPhase(phaseNum) {
    activePhase = phaseNum;

    var cards = document.querySelectorAll(".stage-card");
    for (var c = 0; c < cards.length; c++) {
        cards[c].classList.toggle("active", parseInt(cards[c].dataset.phase, 10) === phaseNum);
    }

    var meta = PHASE_DETAILS[phaseNum];
    document.getElementById("phaseStepLabel").textContent = "PHASE 0" + phaseNum + " / 06";
    document.getElementById("inspectorTitle").textContent = meta.title;
    document.getElementById("inspectorFunc").textContent = meta.func;
    document.getElementById("inspectorDesc").textContent = meta.desc;

    var canvas = document.getElementById("inspectorContent");
    if (!currentData) return;

    if (phaseNum === 1) {
        var tokHtml = '<div class="token-stream">';
        for (var i = 0; i < currentData.tokens.length; i++) {
            var t = currentData.tokens[i];
            var cls = "tok-op";
            if (t.type.indexOf("KEYWORD") === 0 || ["INT", "CHAR", "FLOAT", "DOUBLE", "IF", "ELSE", "WHILE"].indexOf(t.type) !== -1) cls = "tok-kw";
            else if (t.type === "IDENTIFIER") cls = "tok-id";
            else if (t.type.indexOf("LITERAL") !== -1) cls = "tok-num";

            tokHtml += '<div class="tok-card ' + cls + '">';
            tokHtml += '<div class="tok-meta"><span>#' + (i + 1) + '</span><span>L' + t.line + '</span></div>';
            tokHtml += '<div class="tok-val">' + escapeHtml(t.lexeme) + '</div>';
            tokHtml += '<div class="tok-meta"><span>' + t.type + '</span></div>';
            tokHtml += '</div>';
        }
        tokHtml += '</div>';
        canvas.innerHTML = tokHtml;
    }
    else if (phaseNum === 2 || phaseNum === 3) {
        var showTypes = (phaseNum === 3);
        canvas.innerHTML = '<div class="ast-svg-wrap">' + renderGraphicalAstSvg(currentData.ast, showTypes) + '</div>';
    }
    else if (phaseNum === 4) {
        if (currentData.rawTac.length === 0) {
            canvas.innerHTML = '<div class="diag-item-err">Intermediate Code Generation halted due to upstream errors.</div>';
            return;
        }
        var tacHtml = '<div class="tac-pane">';
        tacHtml += '<div class="tac-pane-head"><span>Unoptimized Three-Address Code (TAC)</span><span>' + currentData.rawTac.length + ' Instructions</span></div>';
        for (var r = 0; r < currentData.rawTac.length; r++) {
            var ins = currentData.rawTac[r];
            tacHtml += '<div class="tac-line">' + escapeHtml(ins.text) + '</div>';
        }
        tacHtml += '</div>';
        canvas.innerHTML = tacHtml;
    }
    else if (phaseNum === 5) {
        if (currentData.optTac.length === 0) {
            canvas.innerHTML = '<div class="diag-item-err">Code Optimization halted due to upstream errors.</div>';
            return;
        }
        var activeCount = 0;
        for (var k = 0; k < currentData.optTac.length; k++) {
            if (!currentData.optTac[k].eliminated) activeCount++;
        }

        var leftRows = "";
        for (var m = 0; m < currentData.rawTac.length; m++) {
            var rIns = currentData.rawTac[m];
            leftRows += '<div class="tac-line">';
            leftRows += '<span><strong style="color:#71717a;">' + padTwo(rIns.index) + '</strong> &nbsp; ' + escapeHtml(rIns.text) + '</span>';
            leftRows += '</div>';
        }

        var rightRows = "";
        for (var n = 0; n < currentData.optTac.length; n++) {
            var oIns = currentData.optTac[n];
            var rowClass = oIns.eliminated ? "tac-line pruned" : "tac-line";
            var noteBadge = oIns.note ? '<span class="tac-tag">' + escapeHtml(oIns.note) + '</span>' : "";
            rightRows += '<div class="' + rowClass + '">';
            rightRows += '<span><strong style="color:#71717a;">' + padTwo(oIns.index) + '</strong> &nbsp; ' + escapeHtml(oIns.text) + '</span>';
            rightRows += noteBadge;
            rightRows += '</div>';
        }

        var splitHtml = '<div class="tac-split">';
        splitHtml += '<div class="tac-pane"><div class="tac-pane-head"><span>Before (Raw TAC)</span><span>' + currentData.rawTac.length + ' lines</span></div>' + leftRows + '</div>';
        splitHtml += '<div class="tac-pane"><div class="tac-pane-head"><span>After (Optimized TAC)</span><span style="color:#10b981;">' + activeCount + ' active lines</span></div>' + rightRows + '</div>';
        splitHtml += '</div>';
        canvas.innerHTML = splitHtml;
    }
    else if (phaseNum === 6) {
        if (currentData.targetCode.length === 0) {
            canvas.innerHTML = '<div class="diag-item-err">Target Code Generation halted due to upstream errors.</div>';
            return;
        }
        var tbl = '<table class="clean-table"><thead><tr><th>Offset</th><th>Stack VM Assembly</th><th>12-Bit Target Code (6-bit opcode + 6-bit operand)</th></tr></thead><tbody>';
        for (var idx = 0; idx < currentData.targetCode.length; idx++) {
            var row = currentData.targetCode[idx];
            var hex = idx.toString(16).padStart(2, "0").toUpperCase();
            tbl += '<tr>';
            tbl += '<td class="mono" style="color:#71717a;">0x' + hex + '</td>';
            tbl += '<td class="mono"><strong style="color:#f97316;">' + escapeHtml(row.asm) + '</strong></td>';
            tbl += '<td class="mono" style="color:#10b981;">' + row.binary + '</td>';
            tbl += '</tr>';
        }
        tbl += '</tbody></table>';
        canvas.innerHTML = tbl;
    }
}

function renderGraphicalAstSvg(root, showTypes) {
    if (!root) return "<p>No AST generated.</p>";

    var levels = [];
    function measure(node, depth) {
        if (!levels[depth]) levels[depth] = [];
        var item = { node: node, depth: depth, x: 0, y: depth * 68 + 36, children: [] };
        levels[depth].push(item);
        if (node.children) {
            for (var i = 0; i < node.children.length; i++) {
                if (node.children[i]) {
                    item.children.push(measure(node.children[i], depth + 1));
                }
            }
        }
        return item;
    }

    var leafCounter = 0;
    function assignX(item) {
        if (item.children.length === 0) {
            item.x = leafCounter * 145 + 85;
            leafCounter++;
        } else {
            for (var i = 0; i < item.children.length; i++) {
                assignX(item.children[i]);
            }
            var first = item.children[0].x;
            var last = item.children[item.children.length - 1].x;
            item.x = (first + last) / 2;
        }
    }

    var treeRoot = measure(root, 0);
    assignX(treeRoot);

    var width = Math.max(560, leafCounter * 145 + 60);
    var height = Math.max(220, levels.length * 68 + 30);

    var edgesSvg = "";
    var nodesSvg = "";

    function draw(item) {
        for (var i = 0; i < item.children.length; i++) {
            var child = item.children[i];
            var midY = (item.y + child.y) / 2;
            edgesSvg += '<path d="M ' + item.x + ' ' + (item.y + 16) + ' C ' + item.x + ' ' + midY + ', ' + child.x + ' ' + midY + ', ' + child.x + ' ' + (child.y - 16) + '" fill="none" stroke="#3f3f46" stroke-width="1.4" />';
            draw(child);
        }

        var label = item.node.label;
        var typeStr = (showTypes && item.node.dataType && item.node.dataType !== "void") ? " : " + item.node.dataType : "";
        var fullText = label + typeStr;
        var boxW = Math.max(88, Math.round(fullText.length * 7.2 + 20));
        var strokeColor = (showTypes && item.node.dataType !== "void") ? "#10b981" : "#52525b";

        nodesSvg += '<g transform="translate(' + (item.x - boxW / 2) + ', ' + (item.y - 16) + ')">';
        nodesSvg += '<rect width="' + boxW + '" height="32" rx="6" fill="#18181c" stroke="' + strokeColor + '" stroke-width="1.2" />';
        nodesSvg += '<text x="' + (boxW / 2) + '" y="20" text-anchor="middle" fill="#f4f4f6" font-family="JetBrains Mono, monospace" font-size="11">' + escapeHtml(fullText) + '</text>';
        nodesSvg += '</g>';
    }

    draw(treeRoot);
    return '<svg width="' + width + '" height="' + height + '" viewBox="0 0 ' + width + ' ' + height + '">' + edgesSvg + nodesSvg + '</svg>';
}

function formatSymbolValue(value, type) {
    function one(item) {
        if (type === "char") {
            var code = ((Math.trunc(Number(item)) % 256) + 256) % 256;
            var ch = String.fromCharCode(code);
            var escapes = { "\0": "\\0", "\n": "\\n", "\r": "\\r", "\t": "\\t", "'": "\\'", "\\": "\\\\" };
            return "'" + (escapes[ch] || ch) + "'";
        }
        if (type === "float") return Number(item).toFixed(2);
        if (type === "double") return String(Number(item));
        return String(Math.trunc(Number(item)));
    }
    return Array.isArray(value) ? "[" + value.map(one).join(", ") + "]" : one(value);
}

function renderSymbolTable() {
    var tbody = document.getElementById("symtabBody");
    document.getElementById("symCount").textContent = currentData.symbolTable.length + " Entries";

    var html = "";
    for (var i = 0; i < currentData.symbolTable.length; i++) {
        var s = currentData.symbolTable[i];
        var hex = s.address.toString(16).padStart(2, "0").toUpperCase();
        var tColor = (s.type === "unresolved") ? "#ef4444" : "#f4f4f6";
        var valFormatted = formatSymbolValue(s.value, s.type);
        var displayType = s.type + (s.isArray ? "[" + s.length + "]" : "");

        html += '<tr>';
        html += '<td class="mono" style="color:#71717a;">0x' + hex + '</td>';
        html += '<td class="mono"><strong>' + escapeHtml(s.name) + '</strong></td>';
        html += '<td><span class="type-pill" style="color:' + tColor + '">' + displayType + '</span></td>';
        html += '<td class="mono">' + s.scope + '</td>';
        html += '<td class="mono" style="color:#10b981;">' + escapeHtml(valFormatted) + '</td>';
        html += '</tr>';
    }
    tbody.innerHTML = html;
}

function renderErrorConsole() {
    var list = document.getElementById("errorList");
    var badge = document.getElementById("errCountBadge");
    var errs = currentData.errors;

    badge.textContent = errs.length + (errs.length === 1 ? " Error" : " Errors");
    badge.className = "badge-pill " + (errs.length === 0 ? "badge-ok" : "badge-err");

    if (errs.length === 0) {
        list.innerHTML = '<div class="diag-item-ok">&#10003; Zero lexical, syntax, or semantic errors detected across all 6 phases.</div>';
    } else {
        var errHtml = "";
        for (var i = 0; i < errs.length; i++) {
            var e = errs[i];
            var location = 'Line ' + e.line + (e.column ? ':' + e.column : '') + ':';
            errHtml += '<div class="diag-item-err"><strong>[' + escapeHtml(e.phase) + '] ' + location + '</strong> ' + escapeHtml(e.message) + '</div>';
        }
        list.innerHTML = errHtml;
    }
}

function escapeHtml(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
