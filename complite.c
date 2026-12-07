#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <ctype.h>

#define MAX_TOKENS 512
#define MAX_SYMBOLS 128
#define MAX_ERRORS 64
#define MAX_TAC 256
#define MAX_TARGET 512
#define MAX_VM_MEMORY 64
#define MAX_SCOPES 128

/* 
SHARED MODULE 1: SYMBOL TABLE (Left Box in Diagram)
*/
typedef struct {
    char name[32];
    char type[16];      
    int scope;
    int scope_id;
    int mem_addr;
    int line_declared;
    int is_temp;
    int is_array;
    int array_length;
    double runtime_val;
} Symbol;

typedef struct {
    Symbol entries[MAX_SYMBOLS];
    int count;
    int next_addr;
} SymbolTable;

SymbolTable symtab = { .count = 0, .next_addr = 0 };

typedef struct {
    int id;
    int parent_id;
    int depth;
} ScopeInfo;

ScopeInfo scopes[MAX_SCOPES];
int scope_count = 0;
double vm_memory[MAX_VM_MEMORY];

/* The VM models one address per byte. Values are abstract doubles in each
 * addressed cell so the teaching visualizer can represent float/double data. */
int type_size(const char *type) {
    if (strcmp(type, "char") == 0) return 1;
    if (strcmp(type, "double") == 0) return 8;
    return 4; /* int and float */
}

int is_floating_type(const char *type) {
    return strcmp(type, "float") == 0 || strcmp(type, "double") == 0;
}

double convert_vm_value(double value, const char *type) {
    if (strcmp(type, "char") == 0) {
        long long code = (long long)value;
        return (double)((code % 256 + 256) % 256);
    }
    if (strcmp(type, "int") == 0) return (double)((int)value);
    if (strcmp(type, "float") == 0) return (double)((float)value);
    return value;
}

int create_scope(int parent_id) {
    if (scope_count >= MAX_SCOPES) return -1;
    int id = scope_count++;
    scopes[id].id = id;
    scopes[id].parent_id = parent_id;
    scopes[id].depth = parent_id >= 0 ? scopes[parent_id].depth + 1 : 0;
    return id;
}

int symtab_find_same_scope(const char *name, int scope_id) {
    for (int i = symtab.count - 1; i >= 0; i--) {
        if (symtab.entries[i].scope_id == scope_id && strcmp(symtab.entries[i].name, name) == 0) return i;
    }
    return -1;
}

int symtab_lookup_scoped(const char *name, int scope_id) {
    for (int current = scope_id; current >= 0; current = scopes[current].parent_id) {
        int idx = symtab_find_same_scope(name, current);
        if (idx >= 0) return idx;
    }
    return -1;
}

int symtab_name_exists(const char *name) {
    for (int i = 0; i < symtab.count; i++) {
        if (strcmp(symtab.entries[i].name, name) == 0) return 1;
    }
    return 0;
}

int symtab_register(const char *name, const char *type, int scope_id, int line, int is_temp, int is_array, int array_length) {
    if (symtab.count >= MAX_SYMBOLS || scope_id < 0 || scope_id >= scope_count) return -1;
    int count = is_array ? array_length : 1;
    int bytes = count * type_size(type);
    if (count < 1 || bytes < 1 || symtab.next_addr + bytes > MAX_VM_MEMORY) return -1;
    int idx = symtab.count++;
    snprintf(symtab.entries[idx].name, sizeof(symtab.entries[idx].name), "%s", name);
    snprintf(symtab.entries[idx].type, sizeof(symtab.entries[idx].type), "%s", type);
    symtab.entries[idx].scope_id = scope_id;
    symtab.entries[idx].scope = scopes[scope_id].depth;
    symtab.entries[idx].mem_addr = symtab.next_addr;
    symtab.entries[idx].line_declared = line;
    symtab.entries[idx].is_temp = is_temp;
    symtab.entries[idx].is_array = is_array;
    symtab.entries[idx].array_length = is_array ? array_length : 0;
    symtab.entries[idx].runtime_val = 0.0;
    symtab.next_addr += bytes;
    return idx;
}

/* 
SHARED MODULE 2: ERROR HANDLER (Right Box in Diagram)
*/
typedef struct {
    char phase[32];
    int line;
    char message[128];
} CompilerError;

typedef struct {
    CompilerError list[MAX_ERRORS];
    int count;
} ErrorHandler;

ErrorHandler errhandler = { .count = 0 };

void report_error(const char *phase, int line, const char *msg) {
    if (errhandler.count >= MAX_ERRORS) return;
    int idx = errhandler.count++;
    strncpy(errhandler.list[idx].phase, phase, 31);
    errhandler.list[idx].line = line;
    strncpy(errhandler.list[idx].message, msg, 127);
}

/*
 * PHASE 1: LEXICAL ANALYZER
 */
typedef enum {
    TOK_INT, TOK_CHAR, TOK_FLOAT, TOK_DOUBLE, TOK_IF, TOK_ELSE, TOK_WHILE,
    TOK_ID, TOK_NUM, TOK_FNUM, TOK_CNUM,
    TOK_ASSIGN, TOK_PLUS, TOK_MINUS, TOK_MUL, TOK_DIV,
    TOK_EQ, TOK_NEQ, TOK_LT, TOK_GT, TOK_LE, TOK_GE,
    TOK_LPAREN, TOK_RPAREN, TOK_LBRACE, TOK_RBRACE,
    TOK_LBRACKET, TOK_RBRACKET, TOK_SEMI,
    TOK_EOF
} TokenType;

typedef struct {
    TokenType type;
    char type_str[16];
    char lexeme[32];
    char literal_type[16];
    int line;
} Token;

Token tokens[MAX_TOKENS];
int token_count = 0;

void add_token(TokenType type, const char *type_str, const char *lexeme, int line) {
    if (token_count >= MAX_TOKENS || (type != TOK_EOF && token_count >= MAX_TOKENS - 1)) {
        if (token_count == MAX_TOKENS - 1 && type != TOK_EOF) report_error("Lexical Analyzer", line, "Token limit exceeded");
        return;
    }
    tokens[token_count].type = type;
    strncpy(tokens[token_count].type_str, type_str, 15);
    strncpy(tokens[token_count].lexeme, lexeme, 31);
    tokens[token_count].line = line;
    tokens[token_count].literal_type[0] = '\0';
    token_count++;
}

void lexical_analyzer(const char *src) {
    int i = 0, line = 1;
    while (src[i] != '\0') {
        if (src[i] == '\n') { line++; i++; continue; }
        if (isspace((unsigned char)src[i])) { i++; continue; }
        /* Skip UTF-8 non-breaking spaces (0xC2 0xA0) */
        if ((unsigned char)src[i] == 0xC2 && (unsigned char)src[i + 1] == 0xA0) {
            i += 2;
            continue;
        }
        

        /* Skip single-line comments // */
        if (src[i] == '/' && src[i + 1] == '/') {
            while (src[i] != '\0' && src[i] != '\n') i++;
            continue;
        }

        /* Identifiers and Keywords */
        if (isalpha((unsigned char)src[i]) || src[i] == '_') {
            char buf[32] = {0};
            int j = 0, too_long = 0;
            while (isalnum((unsigned char)src[i]) || src[i] == '_') {
                if (j < 31) buf[j++] = src[i]; else too_long = 1;
                i++;
            }
            if (too_long) report_error("Lexical Analyzer", line, "Identifier exceeds the 31-character limit");
            if (strcmp(buf, "int") == 0) add_token(TOK_INT, "KEYWORD_INT", buf, line);
            else if (strcmp(buf, "char") == 0) add_token(TOK_CHAR, "KEYWORD_CHAR", buf, line);
            else if (strcmp(buf, "float") == 0) add_token(TOK_FLOAT, "KEYWORD_FLOAT", buf, line);
            else if (strcmp(buf, "double") == 0) add_token(TOK_DOUBLE, "KEYWORD_DOUBLE", buf, line);
            else if (strcmp(buf, "if") == 0) add_token(TOK_IF, "KEYWORD_IF", buf, line);
            else if (strcmp(buf, "else") == 0) add_token(TOK_ELSE, "KEYWORD_ELSE", buf, line);
            else if (strcmp(buf, "while") == 0) add_token(TOK_WHILE, "KEYWORD_WHILE", buf, line);
            else {
                add_token(TOK_ID, "IDENTIFIER", buf, line);
            }
            continue;
        }

        /* Integer, float, and double constants (a C float has an f suffix). */
        if (isdigit((unsigned char)src[i]) ||
            (src[i] == '.' && isdigit((unsigned char)src[i + 1]))) {
            char buf[32] = {0};
            int j = 0, is_float = 0, too_long = 0, digits = 0;
            while (isdigit((unsigned char)src[i])) {
                if (j < 31) buf[j++] = src[i]; else too_long = 1;
                i++; digits++;
            }
            if (src[i] == '.') {
                is_float = 1;
                if (j < 31) buf[j++] = src[i]; else too_long = 1;
                i++;
                while (isdigit((unsigned char)src[i])) {
                    if (j < 31) buf[j++] = src[i]; else too_long = 1;
                    i++; digits++;
                }
            }
            if (src[i] == 'e' || src[i] == 'E') {
                is_float = 1;
                if (j < 31) buf[j++] = src[i]; else too_long = 1;
                i++;
                if (src[i] == '+' || src[i] == '-') {
                    if (j < 31) buf[j++] = src[i]; else too_long = 1;
                    i++;
                }
                int exponent_digits = 0;
                while (isdigit((unsigned char)src[i])) {
                    if (j < 31) buf[j++] = src[i]; else too_long = 1;
                    i++; exponent_digits++;
                }
                if (!exponent_digits) report_error("Lexical Analyzer", line, "Floating exponent requires digits");
            }
            int is_float_type = 0;
            if (src[i] == 'f' || src[i] == 'F') {
                if (!is_float) report_error("Lexical Analyzer", line, "Float suffix requires a decimal or exponent literal");
                is_float_type = 1; i++;
            }
            if (!digits) report_error("Lexical Analyzer", line, "Numeric literal must contain digits");
            if (isalnum((unsigned char)src[i]) || src[i] == '_' || src[i] == '.') {
                while (isalnum((unsigned char)src[i]) || src[i] == '_' || src[i] == '.') {
                    if (j < 31) buf[j++] = src[i]; else too_long = 1;
                    i++;
                }
                char err[128];
                snprintf(err, sizeof(err), "Invalid numeric identifier '%s'", buf);
                report_error("Lexical Analyzer", line, err);
                continue;
            }
            if (too_long) report_error("Lexical Analyzer", line, "Numeric literal exceeds the 31-character limit");
            add_token(is_float ? TOK_FNUM : TOK_NUM, is_float ? "FLOAT_LITERAL" : "INT_LITERAL", buf, line);
            if (is_float && token_count > 0)
                snprintf(tokens[token_count - 1].literal_type, sizeof(tokens[token_count - 1].literal_type), "%s", is_float_type ? "float" : "double");
            continue;
        }

        /* Character constants are kept as one typed token and decoded by the AST/VM. */
        if (src[i] == '\'') {
            char buf[32] = {0}; int j = 0;
            buf[j++] = src[i++];
            if (src[i] == '\0' || src[i] == '\n' || src[i] == '\'') {
                report_error("Lexical Analyzer", line, "Character literal must contain exactly one character");
                if (src[i] == '\'') buf[j++] = src[i++];
                continue;
            }
            if (src[i] == '\\') {
                buf[j++] = src[i++];
                if (src[i] == '\0' || src[i] == '\n') {
                    report_error("Lexical Analyzer", line, "Incomplete character escape");
                    continue;
                }
                buf[j++] = src[i++];
                if (buf[2] == 'x') {
                    int hex_count = 0;
                    while (isxdigit((unsigned char)src[i]) && hex_count < 2 && j < 30) {
                        buf[j++] = src[i++]; hex_count++;
                    }
                    if (!hex_count) report_error("Lexical Analyzer", line, "Hex escape requires digits");
                }
            } else buf[j++] = src[i++];
            if (src[i] != '\'') {
                report_error("Lexical Analyzer", line, "Character literal must contain exactly one character");
                while (src[i] != '\0' && src[i] != '\n' && src[i] != '\'') i++;
            }
            if (src[i] == '\'') buf[j++] = src[i++];
            buf[j] = '\0';
            add_token(TOK_CNUM, "CHAR_LITERAL", buf, line);
            continue;
        }

        /* Two-character relational operators */
        if (src[i] == '=' && src[i + 1] == '=') { add_token(TOK_EQ, "OP_EQ", "==", line); i += 2; continue; }
        if (src[i] == '!' && src[i + 1] == '=') { add_token(TOK_NEQ, "OP_NEQ", "!=", line); i += 2; continue; }
        if (src[i] == '<' && src[i + 1] == '=') { add_token(TOK_LE, "OP_LE", "<=", line); i += 2; continue; }
        if (src[i] == '>' && src[i + 1] == '=') { add_token(TOK_GE, "OP_GE", ">=", line); i += 2; continue; }

        /* Single-character operators and punctuation */
        switch (src[i]) {
            case '=': add_token(TOK_ASSIGN, "OP_ASSIGN", "=", line); break;
            case '+': add_token(TOK_PLUS, "OP_PLUS", "+", line); break;
            case '-': add_token(TOK_MINUS, "OP_MINUS", "-", line); break;
            case '*': add_token(TOK_MUL, "OP_MUL", "*", line); break;
            case '/': add_token(TOK_DIV, "OP_DIV", "/", line); break;
            case '<': add_token(TOK_LT, "OP_LT", "<", line); break;
            case '>': add_token(TOK_GT, "OP_GT", ">", line); break;
            case '(': add_token(TOK_LPAREN, "LPAREN", "(", line); break;
            case ')': add_token(TOK_RPAREN, "RPAREN", ")", line); break;
            case '{': add_token(TOK_LBRACE, "LBRACE", "{", line); break;
            case '}': add_token(TOK_RBRACE, "RBRACE", "}", line); break;
            case '[': add_token(TOK_LBRACKET, "LBRACKET", "[", line); break;
            case ']': add_token(TOK_RBRACKET, "RBRACKET", "]", line); break;
            case ';': add_token(TOK_SEMI, "SEMICOLON", ";", line); break;
            default: {
                char err[128];
                snprintf(err, sizeof(err), "Unrecognized character '%c'", src[i]);
                report_error("Lexical Analyzer", line, err);
                break;
            }
        }
        i++;
    }
    add_token(TOK_EOF, "EOF", "EOF", line);
}

/*
 * PHASE 2: SYNTAX ANALYZER (Recursive Descent Parser -> AST)
 */
typedef enum {
    AST_PROGRAM, AST_VAR_DECL, AST_ARRAY_DECL, AST_ASSIGN, AST_IF, AST_WHILE,
    AST_BINOP, AST_NUM, AST_FNUM, AST_CNUM, AST_VAR, AST_ARRAY_ACCESS, AST_BLOCK
} ASTNodeType;

typedef struct ASTNode {
    int id;
    ASTNodeType type;
    char label[128];
    char data_type[16]; 
    char op[32];
    int line;
    int array_length;
    int symbol_index;
    struct ASTNode *left;
    struct ASTNode *right;
    struct ASTNode *third; 
    struct ASTNode *next;  
} ASTNode;

int pos = 0;
int ast_id_counter = 1;

ASTNode* create_ast_node(ASTNodeType type, const char *label, int line) {
    ASTNode *node = (ASTNode*)calloc(1, sizeof(ASTNode));
    if (!node) {
        report_error("Syntax Analyzer", line, "Out of memory while constructing the AST");
        return NULL;
    }
    node->id = ast_id_counter++;
    node->type = type;
    snprintf(node->label, sizeof(node->label), "%s", label);
    strcpy(node->data_type, "void");
    node->line = line;
    node->symbol_index = -1;
    return node;
}

Token* peek_tok() { return &tokens[pos]; }
Token* advance_tok() {
    Token *t = &tokens[pos];
    if (t->type != TOK_EOF) pos++;
    return t;
}

int match_tok(TokenType expected, const char *err_msg) {
    if (peek_tok()->type == expected) {
        advance_tok();
        return 1;
    }
    if (err_msg) report_error("Syntax Analyzer", peek_tok()->line, err_msg);
    return 0;
}

ASTNode* parse_expression();
ASTNode* parse_statement();

ASTNode* make_variable_node(const Token *token) {
    char label[128];
    snprintf(label, sizeof(label), "Var(%s)", token->lexeme);
    ASTNode *node = create_ast_node(AST_VAR, label, token->line);
    if (node) snprintf(node->op, sizeof(node->op), "%s", token->lexeme);
    return node;
}

ASTNode* parse_identifier_reference() {
    Token *id = peek_tok();
    if (id->type != TOK_ID) {
        report_error("Syntax Analyzer", id->line, "Expected an identifier");
        return create_ast_node(AST_VAR, "Var(?)", id->line);
    }
    advance_tok();
    ASTNode *base = make_variable_node(id);
    if (peek_tok()->type != TOK_LBRACKET) return base;

    advance_tok();
    ASTNode *index = parse_expression();
    match_tok(TOK_RBRACKET, "Expected ']' after array index");
    char label[128];
    snprintf(label, sizeof(label), "ArrayAccess(%s)", id->lexeme);
    ASTNode *access = create_ast_node(AST_ARRAY_ACCESS, label, id->line);
    if (access) {
        access->left = base;
        access->right = index;
        snprintf(access->op, sizeof(access->op), "%s", id->lexeme);
    }
    return access;
}

ASTNode* parse_factor() {
    Token *t = peek_tok();
    if (t->type == TOK_NUM) {
        advance_tok();
        char lbl[64];
        snprintf(lbl, sizeof(lbl), "Int(%s)", t->lexeme);
        ASTNode *n = create_ast_node(AST_NUM, lbl, t->line);
        if (n) snprintf(n->op, sizeof(n->op), "%s", t->lexeme);
        return n;
    }
    if (t->type == TOK_FNUM) {
        advance_tok();
        char lbl[64];
        snprintf(lbl, sizeof(lbl), "%s(%s)", strcmp(t->literal_type, "float") == 0 ? "Float" : "Double", t->lexeme);
        ASTNode *n = create_ast_node(AST_FNUM, lbl, t->line);
        if (n) {
            snprintf(n->op, sizeof(n->op), "%s", t->lexeme);
            snprintf(n->data_type, sizeof(n->data_type), "%s", t->literal_type[0] ? t->literal_type : "double");
        }
        return n;
    }
    if (t->type == TOK_CNUM) {
        advance_tok();
        const char *body = t->lexeme + 1;
        int value = 0;
        if (body[0] != '\\') value = (unsigned char)body[0];
        else if (body[1] == 'n') value = '\n';
        else if (body[1] == 'r') value = '\r';
        else if (body[1] == 't') value = '\t';
        else if (body[1] == '0') value = '\0';
        else if (body[1] == 'b') value = '\b';
        else if (body[1] == 'f') value = '\f';
        else if (body[1] == 'v') value = '\v';
        else if (body[1] == 'x') value = (int)strtol(body + 2, NULL, 16);
        else value = (unsigned char)body[1];
        char label[64], number[32];
        snprintf(label, sizeof(label), "Char(%s)", t->lexeme);
        ASTNode *n = create_ast_node(AST_CNUM, label, t->line);
        snprintf(number, sizeof(number), "%u", (unsigned)(value & 255));
        if (n) { snprintf(n->op, sizeof(n->op), "%s", number); strcpy(n->data_type, "char"); }
        return n;
    }
    if (t->type == TOK_ID) return parse_identifier_reference();
    if (t->type == TOK_LPAREN) {
        advance_tok();
        ASTNode *expr = parse_expression();
        match_tok(TOK_RPAREN, "Expected closing ')' after expression");
        return expr;
    }
    char err[128];
    snprintf(err, sizeof(err), "Unexpected token '%s' in expression", t->lexeme);
    report_error("Syntax Analyzer", t->line, err);
    advance_tok();
    return create_ast_node(AST_NUM, "Int(0)", t->line);
}

ASTNode* parse_term() {
    ASTNode *node = parse_factor();
    while (peek_tok()->type == TOK_MUL || peek_tok()->type == TOK_DIV) {
        Token *op = advance_tok();
        ASTNode *right = parse_factor();
        char lbl[64];
        snprintf(lbl, sizeof(lbl), "BinOp(%s)", op->lexeme);
        ASTNode *parent = create_ast_node(AST_BINOP, lbl, op->line);
        if (!parent) return node;
        snprintf(parent->op, sizeof(parent->op), "%s", op->lexeme);
        parent->left = node;
        parent->right = right;
        node = parent;
    }
    return node;
}

ASTNode* parse_additive() {
    ASTNode *node = parse_term();
    while (peek_tok()->type == TOK_PLUS || peek_tok()->type == TOK_MINUS) {
        Token *op = advance_tok();
        ASTNode *right = parse_term();
        char lbl[64];
        snprintf(lbl, sizeof(lbl), "BinOp(%s)", op->lexeme);
        ASTNode *parent = create_ast_node(AST_BINOP, lbl, op->line);
        if (!parent) return node;
        snprintf(parent->op, sizeof(parent->op), "%s", op->lexeme);
        parent->left = node;
        parent->right = right;
        node = parent;
    }
    return node;
}

ASTNode* parse_relational() {
    ASTNode *node = parse_additive();
    TokenType tt = peek_tok()->type;
    while (tt == TOK_LT || tt == TOK_GT || tt == TOK_LE || tt == TOK_GE) {
        Token *op = advance_tok();
        ASTNode *right = parse_additive();
        char lbl[64];
        snprintf(lbl, sizeof(lbl), "RelOp(%s)", op->lexeme);
        ASTNode *parent = create_ast_node(AST_BINOP, lbl, op->line);
        if (!parent) return node;
        snprintf(parent->op, sizeof(parent->op), "%s", op->lexeme);
        parent->left = node;
        parent->right = right;
        node = parent;
        tt = peek_tok()->type;
    }
    return node;
}

ASTNode* parse_expression() {
    ASTNode *node = parse_relational();
    TokenType tt = peek_tok()->type;
    while (tt == TOK_EQ || tt == TOK_NEQ) {
        Token *op = advance_tok();
        ASTNode *right = parse_relational();
        char lbl[64];
        snprintf(lbl, sizeof(lbl), "RelOp(%s)", op->lexeme);
        ASTNode *parent = create_ast_node(AST_BINOP, lbl, op->line);
        if (!parent) return node;
        snprintf(parent->op, sizeof(parent->op), "%s", op->lexeme);
        parent->left = node;
        parent->right = right;
        node = parent;
        tt = peek_tok()->type;
    }
    return node;
}

ASTNode* parse_block() {
    int line = peek_tok()->line;
    match_tok(TOK_LBRACE, "Expected '{' to start block");
    ASTNode *block = create_ast_node(AST_BLOCK, "Block", line);
    ASTNode *tail = NULL;
    while (peek_tok()->type != TOK_RBRACE && peek_tok()->type != TOK_EOF) {
        ASTNode *stmt = parse_statement();
        if (stmt) {
            if (!block->left) block->left = stmt;
            else tail->next = stmt;
            tail = stmt;
        }
    }
    match_tok(TOK_RBRACE, "Expected '}' to close block");
    return block;
}

ASTNode* parse_statement() {
    Token *t = peek_tok();
    if (t->type == TOK_INT || t->type == TOK_CHAR || t->type == TOK_FLOAT || t->type == TOK_DOUBLE) {
        Token *type_tok = advance_tok();
        Token *id_tok = peek_tok();
        if (!match_tok(TOK_ID, "Expected variable identifier after type keyword")) return NULL;
        if (peek_tok()->type == TOK_LBRACKET) {
            advance_tok();
            Token *size_tok = peek_tok();
            int length = 0;
            if (size_tok->type == TOK_NUM) {
                char *end = NULL;
                long parsed = strtol(size_tok->lexeme, &end, 10);
                if (end && *end == '\0' && parsed > 0 && parsed <= MAX_VM_MEMORY) length = (int)parsed;
                advance_tok();
            } else {
                report_error("Syntax Analyzer", size_tok->line, "Array size must be a positive integer literal");
                if (size_tok->type != TOK_RBRACKET && size_tok->type != TOK_EOF) advance_tok();
            }
            match_tok(TOK_RBRACKET, "Expected ']' after array size");
            char lbl[128];
            snprintf(lbl, sizeof(lbl), "ArrayDecl(%s %s[%d])", type_tok->lexeme, id_tok->lexeme, length);
            ASTNode *node = create_ast_node(AST_ARRAY_DECL, lbl, type_tok->line);
            if (node) {
                snprintf(node->op, sizeof(node->op), "%s", id_tok->lexeme);
                snprintf(node->data_type, sizeof(node->data_type), "%s", type_tok->lexeme);
                node->array_length = length;
            }
            match_tok(TOK_SEMI, "Expected ';' after array declaration");
            return node;
        }

        char lbl[128];
        snprintf(lbl, sizeof(lbl), "VarDecl(%s %s)", type_tok->lexeme, id_tok->lexeme);
        ASTNode *node = create_ast_node(AST_VAR_DECL, lbl, type_tok->line);
        if (node) {
            snprintf(node->op, sizeof(node->op), "%s", id_tok->lexeme);
            snprintf(node->data_type, sizeof(node->data_type), "%s", type_tok->lexeme);
        }
        if (peek_tok()->type == TOK_ASSIGN) { advance_tok(); if (node) node->left = parse_expression(); }
        match_tok(TOK_SEMI, "Expected ';' after variable declaration");
        return node;
    }
    if (t->type == TOK_ID) {
        ASTNode *target = parse_identifier_reference();
        Token *assign_tok = peek_tok();
        match_tok(TOK_ASSIGN, "Expected '=' in assignment statement");
        ASTNode *expr = parse_expression();
        match_tok(TOK_SEMI, "Expected ';' after assignment statement");
        char lbl[128];
        snprintf(lbl, sizeof(lbl), "Assign(%s)", target ? target->op : "?");
        ASTNode *node = create_ast_node(AST_ASSIGN, lbl, assign_tok->line);
        if (!node) return NULL;
        if (target) snprintf(node->op, sizeof(node->op), "%s", target->op);
        node->left = target;
        node->right = expr;
        return node;
    }
    if (t->type == TOK_IF) {
        Token *if_tok = advance_tok();
        match_tok(TOK_LPAREN, "Expected '(' after 'if'");
        ASTNode *cond = parse_expression();
        match_tok(TOK_RPAREN, "Expected ')' after if condition");
        ASTNode *then_b = (peek_tok()->type == TOK_LBRACE) ? parse_block() : parse_statement();
        ASTNode *else_b = NULL;
        if (peek_tok()->type == TOK_ELSE) {
            advance_tok();
            else_b = (peek_tok()->type == TOK_LBRACE) ? parse_block() : parse_statement();
        }
        ASTNode *node = create_ast_node(AST_IF, "IfStmt", if_tok->line);
        node->left = cond;
        node->right = then_b;
        node->third = else_b;
        return node;
    }
    if (t->type == TOK_WHILE) {
        Token *w_tok = advance_tok();
        match_tok(TOK_LPAREN, "Expected '(' after 'while'");
        ASTNode *cond = parse_expression();
        match_tok(TOK_RPAREN, "Expected ')' after while condition");
        ASTNode *body = (peek_tok()->type == TOK_LBRACE) ? parse_block() : parse_statement();
        ASTNode *node = create_ast_node(AST_WHILE, "WhileStmt", w_tok->line);
        node->left = cond;
        node->right = body;
        return node;
    }
    char err[128];
    snprintf(err, sizeof(err), "Unexpected token '%s' at start of statement", t->lexeme);
    report_error("Syntax Analyzer", t->line, err);
    advance_tok();
    return NULL;
}

ASTNode* syntax_analyzer() {
    ASTNode *prog = create_ast_node(AST_PROGRAM, "Program", 1);
    ASTNode *tail = NULL;
    while (peek_tok()->type != TOK_EOF) {
        ASTNode *stmt = parse_statement();
        if (stmt) {
            if (!prog->left) prog->left = stmt;
            else tail->next = stmt;
            tail = stmt;
        }
    }
    return prog;
}

/* PHASE 3: SEMANTIC ANALYZER */
double constant_value(ASTNode *node, int *known) {
    if (!node) { *known = 0; return 0.0; }
    if (node->type == AST_NUM || node->type == AST_FNUM || node->type == AST_CNUM) {
        *known = 1;
        return atof(node->op);
    }
    if (node->type != AST_BINOP) { *known = 0; return 0.0; }
    int left_known = 0, right_known = 0;
    double left = constant_value(node->left, &left_known);
    double right = constant_value(node->right, &right_known);
    if (!left_known || !right_known) { *known = 0; return 0.0; }
    *known = 1;
    if (strcmp(node->op, "+") == 0) return left + right;
    if (strcmp(node->op, "-") == 0) return left - right;
    if (strcmp(node->op, "*") == 0) return left * right;
    if (strcmp(node->op, "/") == 0) { if (right == 0.0) { *known = 0; return 0.0; } return left / right; }
    if (strcmp(node->op, "==") == 0) return left == right;
    if (strcmp(node->op, "!=") == 0) return left != right;
    if (strcmp(node->op, "<") == 0) return left < right;
    if (strcmp(node->op, ">") == 0) return left > right;
    if (strcmp(node->op, "<=") == 0) return left <= right;
    if (strcmp(node->op, ">=") == 0) return left >= right;
    *known = 0;
    return 0.0;
}

int is_numeric_type(const char *type) {
    return strcmp(type, "char") == 0 || strcmp(type, "int") == 0 ||
           strcmp(type, "float") == 0 || strcmp(type, "double") == 0;
}

int type_rank(const char *type) {
    if (strcmp(type, "double") == 0) return 3;
    if (strcmp(type, "float") == 0) return 2;
    if (strcmp(type, "int") == 0) return 1;
    if (strcmp(type, "char") == 0) return 0;
    return -1;
}

void common_numeric_type(const char *left, const char *right, char *out, size_t out_size) {
    int left_rank = type_rank(left), right_rank = type_rank(right);
    int rank = left_rank > right_rank ? left_rank : right_rank;
    /* Integer promotions convert char operands to int before arithmetic. */
    if (rank < 1) rank = 1;
    snprintf(out, out_size, "%s", rank == 3 ? "double" : rank == 2 ? "float" : "int");
}

int assignment_type_is_invalid(const char *target, const char *source) {
    if (!is_numeric_type(target) || !is_numeric_type(source)) return 1;
    /* The teaching subset diagnoses implicit floating-to-integral narrowing. */
    return (strcmp(target, "int") == 0 || strcmp(target, "char") == 0) && is_floating_type(source);
}

void semantic_visit(ASTNode *node, int scope_id) {
    if (!node) return;
    switch (node->type) {
        case AST_PROGRAM:
            for (ASTNode *cur = node->left; cur; cur = cur->next) semantic_visit(cur, scope_id);
            break;
        case AST_BLOCK: {
            int block_scope = create_scope(scope_id);
            if (block_scope < 0) {
                report_error("Semantic Analyzer", node->line, "Scope table limit exceeded");
                block_scope = scope_id;
            }
            for (ASTNode *cur = node->left; cur; cur = cur->next) semantic_visit(cur, block_scope);
            break;
        }
        case AST_VAR_DECL:
        case AST_ARRAY_DECL: {
            int is_array = node->type == AST_ARRAY_DECL;
            if (symtab_find_same_scope(node->op, scope_id) >= 0) {
                char err[128];
                snprintf(err, sizeof(err), "Redeclaration of '%s' in the same scope", node->op);
                report_error("Semantic Analyzer", node->line, err);
                break;
            }
            if (is_array && node->array_length < 1) {
                report_error("Semantic Analyzer", node->line, "Array size must be a positive element count");
                break;
            }
            int idx = symtab_register(node->op, node->data_type, scope_id, node->line, 0, is_array, node->array_length);
            if (idx < 0) {
                report_error("Semantic Analyzer", node->line, "Symbol or 12-bit VM memory limit exceeded");
                break;
            }
            node->symbol_index = idx;
            if (node->left) {
                semantic_visit(node->left, scope_id);
                if (assignment_type_is_invalid(node->data_type, node->left->data_type)) {
                    char err[128];
                    snprintf(err, sizeof(err), "Type mismatch: cannot initialize %s '%s' with %s", node->data_type, node->op, node->left->data_type);
                    report_error("Semantic Analyzer", node->line, err);
                }
            }
            break;
        }
        case AST_ASSIGN: {
            semantic_visit(node->left, scope_id);
            semantic_visit(node->right, scope_id);
            if (!node->left || (node->left->type != AST_VAR && node->left->type != AST_ARRAY_ACCESS)) {
                report_error("Semantic Analyzer", node->line, "Assignment target must be a variable or array element");
                break;
            }
            int idx = node->left->symbol_index;
            if (idx < 0) break;
            snprintf(node->data_type, sizeof(node->data_type), "%s", symtab.entries[idx].type);
            if (node->right && assignment_type_is_invalid(node->data_type, node->right->data_type)) {
                char err[128];
                snprintf(err, sizeof(err), "Type mismatch: cannot assign %s expression to %s '%s'", node->right->data_type, node->data_type, node->op);
                report_error("Semantic Analyzer", node->line, err);
            }
            break;
        }
        case AST_VAR: {
            int idx = symtab_lookup_scoped(node->op, scope_id);
            if (idx < 0) {
                char err[128];
                snprintf(err, sizeof(err), "Use of undeclared identifier '%s'", node->op);
                report_error("Semantic Analyzer", node->line, err);
                strcpy(node->data_type, "int");
            } else {
                node->symbol_index = idx;
                snprintf(node->data_type, sizeof(node->data_type), "%s", symtab.entries[idx].type);
                if (symtab.entries[idx].is_array) {
                    char err[128];
                    snprintf(err, sizeof(err), "Array '%s' must be indexed", node->op);
                    report_error("Semantic Analyzer", node->line, err);
                }
            }
            break;
        }
        case AST_ARRAY_ACCESS: {
            ASTNode *base = node->left;
            int idx = base ? symtab_lookup_scoped(base->op, scope_id) : -1;
            if (idx < 0) {
                char err[128];
                snprintf(err, sizeof(err), "Use of undeclared array '%s'", node->op);
                report_error("Semantic Analyzer", node->line, err);
                strcpy(node->data_type, "int");
            } else if (!symtab.entries[idx].is_array) {
                char err[128];
                snprintf(err, sizeof(err), "'%s' is not an array", node->op);
                report_error("Semantic Analyzer", node->line, err);
                node->symbol_index = idx;
                snprintf(node->data_type, sizeof(node->data_type), "%s", symtab.entries[idx].type);
            } else {
                node->symbol_index = idx;
                base->symbol_index = idx;
                snprintf(base->data_type, sizeof(base->data_type), "%s", symtab.entries[idx].type);
                snprintf(node->data_type, sizeof(node->data_type), "%s", symtab.entries[idx].type);
                semantic_visit(node->right, scope_id);
                if (node->right && strcmp(node->right->data_type, "int") != 0 && strcmp(node->right->data_type, "char") != 0) {
                    report_error("Semantic Analyzer", node->right->line, "Array index must have type int");
                }
                int known = 0;
                double value = constant_value(node->right, &known);
                if (known && (value < 0 || value >= symtab.entries[idx].array_length || value != (int)value)) {
                    char err[128];
                    snprintf(err, sizeof(err), "Constant index is outside '%s[0..%d]'", node->op, symtab.entries[idx].array_length - 1);
                    report_error("Semantic Analyzer", node->line, err);
                }
            }
            break;
        }
        case AST_NUM:
            strcpy(node->data_type, "int");
            break;
        case AST_FNUM:
            if (strcmp(node->data_type, "float") != 0) strcpy(node->data_type, "double");
            break;
        case AST_CNUM:
            strcpy(node->data_type, "char");
            break;
        case AST_BINOP: {
            semantic_visit(node->left, scope_id);
            semantic_visit(node->right, scope_id);
            if (!node->left || !node->right || !is_numeric_type(node->left->data_type) || !is_numeric_type(node->right->data_type)) {
                report_error("Semantic Analyzer", node->line, "Operator requires numeric operands");
                strcpy(node->data_type, "int");
            } else if (strcmp(node->op, "==") == 0 || strcmp(node->op, "!=") == 0 ||
                       strcmp(node->op, "<") == 0 || strcmp(node->op, ">") == 0 ||
                       strcmp(node->op, "<=") == 0 || strcmp(node->op, ">=") == 0) {
                strcpy(node->data_type, "int");
            } else {
                common_numeric_type(node->left->data_type, node->right->data_type, node->data_type, sizeof(node->data_type));
            }
            break;
        }
        case AST_IF:
        case AST_WHILE: {
            semantic_visit(node->left, scope_id);
            if (node->left && !is_numeric_type(node->left->data_type))
                report_error("Semantic Analyzer", node->line, "Condition must have numeric type");
            semantic_visit(node->right, scope_id);
            if (node->third) semantic_visit(node->third, scope_id);
            break;
        }
    }
}

/*
 * PHASE 4: INTERMEDIATE CODE GENERATOR (Three-Address Code / TAC) */
typedef struct {
    char op[16];     
    char arg1[32];
    char arg2[32];
    char result[32];
    int arg1_symbol;
    int arg2_symbol;
    int result_symbol;
    int arg1_is_float;
    int arg2_is_float;
    int result_is_float;
    char text[128];
    int eliminated;  
    char opt_note[64];
} TACInstr;

TACInstr raw_tac[MAX_TAC];
int raw_tac_count = 0;
int temp_counter = 1;
int label_counter = 1;
int global_scope_id = -1;

int tac_value_is_float(const char *text, int symbol_index) {
    if (symbol_index >= 0 && symbol_index < symtab.count)
        return is_floating_type(symtab.entries[symbol_index].type);
    return text && (strchr(text, '.') || strchr(text, 'e') || strchr(text, 'E'));
}

void format_tac_text(TACInstr *ins) {
    if (strcmp(ins->op, "=") == 0)
        snprintf(ins->text, sizeof(ins->text), "%s = %s", ins->result, ins->arg1);
    else if (strcmp(ins->op, "label") == 0)
        snprintf(ins->text, sizeof(ins->text), "%s:", ins->result);
    else if (strcmp(ins->op, "goto") == 0)
        snprintf(ins->text, sizeof(ins->text), "goto %s", ins->result);
    else if (strcmp(ins->op, "ifFalse") == 0)
        snprintf(ins->text, sizeof(ins->text), "ifFalse %s goto %s", ins->arg1, ins->result);
    else if (strcmp(ins->op, "loadIndex") == 0)
        snprintf(ins->text, sizeof(ins->text), "%s = %s[%s]", ins->result, ins->arg1, ins->arg2);
    else if (strcmp(ins->op, "storeIndex") == 0)
        snprintf(ins->text, sizeof(ins->text), "%s[%s] = %s", ins->result, ins->arg1, ins->arg2);
    else
        snprintf(ins->text, sizeof(ins->text), "%s = %s %s %s", ins->result, ins->arg1, ins->op, ins->arg2);
}

void emit_tac_symbols(const char *op, const char *arg1, int arg1_symbol,
                      const char *arg2, int arg2_symbol,
                      const char *result, int result_symbol) {
    if (raw_tac_count >= MAX_TAC) return;
    TACInstr *ins = &raw_tac[raw_tac_count++];
    snprintf(ins->op, sizeof(ins->op), "%s", op);
    snprintf(ins->arg1, sizeof(ins->arg1), "%s", arg1 ? arg1 : "");
    snprintf(ins->arg2, sizeof(ins->arg2), "%s", arg2 ? arg2 : "");
    snprintf(ins->result, sizeof(ins->result), "%s", result ? result : "");
    ins->arg1_symbol = arg1_symbol;
    ins->arg2_symbol = arg2_symbol;
    ins->result_symbol = result_symbol;
    ins->arg1_is_float = tac_value_is_float(ins->arg1, arg1_symbol);
    ins->arg2_is_float = tac_value_is_float(ins->arg2, arg2_symbol);
    ins->result_is_float = result_symbol >= 0 && result_symbol < symtab.count &&
                           is_floating_type(symtab.entries[result_symbol].type);
    ins->eliminated = 0;
    ins->opt_note[0] = '\0';
    format_tac_text(ins);
}

void emit_tac(const char *op, const char *arg1, const char *arg2, const char *result) {
    emit_tac_symbols(op, arg1, -1, arg2, -1, result, -1);
}

int create_temp_symbol(const char *type, int line) {
    char name[32];
    do {
        snprintf(name, sizeof(name), "t%d", temp_counter++);
    } while (symtab_name_exists(name));
    int scope_id = global_scope_id >= 0 ? global_scope_id : 0;
    int idx = symtab_register(name, type, scope_id, line, 1, 0, 0);
    if (idx < 0) report_error("Intermediate Code Generator", line, "Temporary or 12-bit VM memory limit exceeded");
    return idx;
}

void gen_tac_expr(ASTNode *node, char *out_place, int *out_symbol) {
    if (!node) { strcpy(out_place, "0"); *out_symbol = -1; return; }
    if (node->type == AST_NUM || node->type == AST_FNUM || node->type == AST_CNUM) {
        snprintf(out_place, 32, "%s", node->op);
        *out_symbol = -1;
        return;
    }
    if (node->type == AST_VAR) {
        snprintf(out_place, 32, "%s", node->op);
        *out_symbol = node->symbol_index;
        return;
    }
    if (node->type == AST_ARRAY_ACCESS) {
        char index_place[32], temp[32];
        int index_symbol = -1;
        gen_tac_expr(node->right, index_place, &index_symbol);
        int temp_symbol = create_temp_symbol(node->data_type, node->line);
        if (temp_symbol < 0) { strcpy(out_place, "0"); *out_symbol = -1; return; }
        snprintf(temp, sizeof(temp), "%s", symtab.entries[temp_symbol].name);
        emit_tac_symbols("loadIndex", node->op, node->symbol_index,
                         index_place, index_symbol, temp, temp_symbol);
        snprintf(out_place, 32, "%s", temp);
        *out_symbol = temp_symbol;
        return;
    }
    if (node->type == AST_BINOP) {
        char left_p[32], right_p[32];
        int left_symbol = -1, right_symbol = -1;
        gen_tac_expr(node->left, left_p, &left_symbol);
        gen_tac_expr(node->right, right_p, &right_symbol);
        int temp_symbol = create_temp_symbol(node->data_type, node->line);
        if (temp_symbol < 0) { strcpy(out_place, "0"); *out_symbol = -1; return; }
        const char *temp = symtab.entries[temp_symbol].name;
        emit_tac_symbols(node->op, left_p, left_symbol, right_p, right_symbol, temp, temp_symbol);
        snprintf(out_place, 32, "%s", temp);
        *out_symbol = temp_symbol;
    }
}

void intermediate_code_generator(ASTNode *node) {
    if (!node) return;
    switch (node->type) {
        case AST_PROGRAM:
        case AST_BLOCK:
            for (ASTNode *cur = node->left; cur != NULL; cur = cur->next)
                intermediate_code_generator(cur);
            break;
        case AST_VAR_DECL:
            if (node->left) {
                char place[32]; int value_symbol = -1;
                gen_tac_expr(node->left, place, &value_symbol);
                emit_tac_symbols("=", place, value_symbol, "", -1, node->op, node->symbol_index);
            }
            break;
        case AST_ARRAY_DECL:
            break;
        case AST_ASSIGN: {
            ASTNode *target = node->left;
            if (target && target->type == AST_ARRAY_ACCESS) {
                char index_place[32], value_place[32];
                int index_symbol = -1, value_symbol = -1;
                gen_tac_expr(target->right, index_place, &index_symbol);
                gen_tac_expr(node->right, value_place, &value_symbol);
                emit_tac_symbols("storeIndex", index_place, index_symbol,
                                 value_place, value_symbol, target->op, target->symbol_index);
            } else if (target) {
                char place[32]; int value_symbol = -1;
                gen_tac_expr(node->right, place, &value_symbol);
                emit_tac_symbols("=", place, value_symbol, "", -1, target->op, target->symbol_index);
            }
            break;
        }
        case AST_IF: {
            char cond_p[32], lbl_else[32], lbl_end[32]; int cond_symbol = -1;
            gen_tac_expr(node->left, cond_p, &cond_symbol);
            snprintf(lbl_else, sizeof(lbl_else), "L%d", label_counter++);
            emit_tac_symbols("ifFalse", cond_p, cond_symbol, "", -1, lbl_else, -1);
            intermediate_code_generator(node->right);
            if (node->third) {
                snprintf(lbl_end, sizeof(lbl_end), "L%d", label_counter++);
                emit_tac("goto", "", "", lbl_end);
                emit_tac("label", "", "", lbl_else);
                intermediate_code_generator(node->third);
                emit_tac("label", "", "", lbl_end);
            } else {
                emit_tac("label", "", "", lbl_else);
            }
            break;
        }
        case AST_WHILE: {
            char cond_p[32], lbl_start[32], lbl_end[32]; int cond_symbol = -1;
            snprintf(lbl_start, sizeof(lbl_start), "L%d", label_counter++);
            snprintf(lbl_end, sizeof(lbl_end), "L%d", label_counter++);
            emit_tac("label", "", "", lbl_start);
            gen_tac_expr(node->left, cond_p, &cond_symbol);
            emit_tac_symbols("ifFalse", cond_p, cond_symbol, "", -1, lbl_end, -1);
            intermediate_code_generator(node->right);
            emit_tac("goto", "", "", lbl_start);
            emit_tac("label", "", "", lbl_end);
            break;
        }
        default: break;
    }
}

/* 
 * PHASE 5: CODE OPTIMIZER
*/
TACInstr opt_tac[MAX_TAC];
int opt_tac_count = 0;

int is_numeric_literal(const char *s) {
    if (!s || !*s) return 0;
    char *end = NULL;
    (void)strtod(s, &end);
    return end != s && end && *end == '\0';
}

int is_temporary_symbol(int symbol_index) {
    return symbol_index >= 0 && symbol_index < symtab.count && symtab.entries[symbol_index].is_temp;
}

int is_computation(const char *op) {
    return strcmp(op, "+") == 0 || strcmp(op, "-") == 0 || strcmp(op, "*") == 0 ||
           strcmp(op, "/") == 0 || strcmp(op, "==") == 0 || strcmp(op, "!=") == 0 ||
           strcmp(op, "<") == 0 || strcmp(op, ">") == 0 || strcmp(op, "<=") == 0 || strcmp(op, ">=") == 0;
}

void refresh_tac(TACInstr *ins) { format_tac_text(ins); }

int tac_uses_symbol(const TACInstr *ins, int symbol_index) {
    return ins->arg1_symbol == symbol_index || ins->arg2_symbol == symbol_index;
}

int count_tac_uses(int symbol_index, int start) {
    int count = 0;
    for (int i = start; i < opt_tac_count; i++) {
        if (!opt_tac[i].eliminated && tac_uses_symbol(&opt_tac[i], symbol_index)) count++;
    }
    return count;
}

void fold_tac_instruction(TACInstr *ins) {
    if (!is_computation(ins->op) || !is_numeric_literal(ins->arg1) || !is_numeric_literal(ins->arg2)) return;
    double a = strtod(ins->arg1, NULL), b = strtod(ins->arg2, NULL), result = 0.0;
    if (strcmp(ins->op, "+") == 0) result = a + b;
    else if (strcmp(ins->op, "-") == 0) result = a - b;
    else if (strcmp(ins->op, "*") == 0) result = a * b;
    else if (strcmp(ins->op, "/") == 0) { if (b == 0.0) return; result = a / b; }
    else if (strcmp(ins->op, "==") == 0) result = a == b;
    else if (strcmp(ins->op, "!=") == 0) result = a != b;
    else if (strcmp(ins->op, "<") == 0) result = a < b;
    else if (strcmp(ins->op, ">") == 0) result = a > b;
    else if (strcmp(ins->op, "<=") == 0) result = a <= b;
    else if (strcmp(ins->op, ">=") == 0) result = a >= b;
    if (strcmp(ins->op, "/") == 0 && !ins->result_is_float) result = (double)((long long)result);
    snprintf(ins->op, sizeof(ins->op), "=");
    snprintf(ins->arg1, sizeof(ins->arg1), "%.12g", result);
    ins->arg1_symbol = -1;
    ins->arg1_is_float = ins->result_is_float;
    ins->arg2[0] = '\0';
    ins->arg2_symbol = -1;
    ins->arg2_is_float = 0;
    snprintf(ins->opt_note, sizeof(ins->opt_note), "Constant Folded");
    refresh_tac(ins);
}

void simplify_tac_instruction(TACInstr *ins) {
    if (!is_computation(ins->op)) return;
    const char *replacement = NULL;
    int replacement_symbol = -1;
    int replacement_is_float = 0;
    if (strcmp(ins->op, "+") == 0 && strcmp(ins->arg2, "0") == 0) {
        replacement = ins->arg1; replacement_symbol = ins->arg1_symbol; replacement_is_float = ins->arg1_is_float;
    } else if (strcmp(ins->op, "+") == 0 && strcmp(ins->arg1, "0") == 0) {
        replacement = ins->arg2; replacement_symbol = ins->arg2_symbol; replacement_is_float = ins->arg2_is_float;
    } else if (strcmp(ins->op, "-") == 0 && strcmp(ins->arg2, "0") == 0) {
        replacement = ins->arg1; replacement_symbol = ins->arg1_symbol; replacement_is_float = ins->arg1_is_float;
    } else if (strcmp(ins->op, "*") == 0 && strcmp(ins->arg2, "1") == 0) {
        replacement = ins->arg1; replacement_symbol = ins->arg1_symbol; replacement_is_float = ins->arg1_is_float;
    } else if (strcmp(ins->op, "*") == 0 && strcmp(ins->arg1, "1") == 0) {
        replacement = ins->arg2; replacement_symbol = ins->arg2_symbol; replacement_is_float = ins->arg2_is_float;
    }
    if (!replacement) return;
    snprintf(ins->op, sizeof(ins->op), "=");
    snprintf(ins->arg1, sizeof(ins->arg1), "%s", replacement);
    ins->arg1_symbol = replacement_symbol;
    ins->arg1_is_float = replacement_is_float;
    ins->arg2[0] = '\0';
    ins->arg2_symbol = -1;
    ins->arg2_is_float = 0;
    snprintf(ins->opt_note, sizeof(ins->opt_note), "Algebraic Identity");
    refresh_tac(ins);
}

void code_optimizer() {
    for (int i = 0; i < raw_tac_count; i++) opt_tac[i] = raw_tac[i];
    opt_tac_count = raw_tac_count;

    /* Constant folding and algebraic simplification retain symbol IDs with operands. */
    for (int i = 0; i < opt_tac_count; i++) {
        fold_tac_instruction(&opt_tac[i]);
        simplify_tac_instruction(&opt_tac[i]);
    }

    /* Propagate only immutable literals into later TAC uses. */
    for (int i = 0; i < opt_tac_count; i++) {
        TACInstr *definition = &opt_tac[i];
        if (strcmp(definition->op, "=") != 0 || !is_temporary_symbol(definition->result_symbol) ||
            !is_numeric_literal(definition->arg1)) continue;
        int temp_symbol = definition->result_symbol;
        for (int j = i + 1; j < opt_tac_count; j++) {
            TACInstr *use = &opt_tac[j];
            if (use->arg1_symbol == temp_symbol) {
                snprintf(use->arg1, sizeof(use->arg1), "%s", definition->arg1);
                use->arg1_symbol = -1;
                use->arg1_is_float = definition->arg1_is_float;
                snprintf(use->opt_note, sizeof(use->opt_note), "Copy Propagated");
                refresh_tac(use);
            }
            if (use->arg2_symbol == temp_symbol) {
                snprintf(use->arg2, sizeof(use->arg2), "%s", definition->arg1);
                use->arg2_symbol = -1;
                use->arg2_is_float = definition->arg1_is_float;
                snprintf(use->opt_note, sizeof(use->opt_note), "Copy Propagated");
                refresh_tac(use);
            }
        }
    }

    /* Re-fold expressions exposed by literal propagation. */
    for (int i = 0; i < opt_tac_count; i++) fold_tac_instruction(&opt_tac[i]);

    /* Fuse a temporary into its sole immediate assignment use. */
    for (int i = 0; i + 1 < opt_tac_count; i++) {
        TACInstr *producer = &opt_tac[i], *copy = &opt_tac[i + 1];
        if (producer->eliminated || !is_temporary_symbol(producer->result_symbol) ||
            strcmp(copy->op, "=") != 0 || copy->arg1_symbol != producer->result_symbol ||
            count_tac_uses(producer->result_symbol, i + 1) != 1) continue;
        if (copy->result_symbol < 0 || copy->result_symbol >= symtab.count ||
            strcmp(symtab.entries[producer->result_symbol].type, symtab.entries[copy->result_symbol].type) != 0) continue;
        snprintf(producer->result, sizeof(producer->result), "%s", copy->result);
        producer->result_symbol = copy->result_symbol;
        refresh_tac(producer);
        if (producer->opt_note[0]) {
            char previous_note[sizeof(producer->opt_note)];
            snprintf(previous_note, sizeof(previous_note), "%s", producer->opt_note);
            snprintf(producer->opt_note, sizeof(producer->opt_note), "%s; Temporary Fused", previous_note);
        } else {
            snprintf(producer->opt_note, sizeof(producer->opt_note), "Temporary Fused");
        }
        copy->eliminated = 1;
        if (copy->opt_note[0]) {
            char previous_note[sizeof(copy->opt_note)];
            snprintf(previous_note, sizeof(previous_note), "%s", copy->opt_note);
            snprintf(copy->opt_note, sizeof(copy->opt_note), "%s; Temporary Copy Eliminated", previous_note);
        } else {
            snprintf(copy->opt_note, sizeof(copy->opt_note), "Temporary Copy Eliminated");
        }
    }

    /* Iterate so dead temporary chains are removed to a fixed point. */
    int changed;
    do {
        changed = 0;
        for (int i = 0; i < opt_tac_count; i++) {
            TACInstr *ins = &opt_tac[i];
            if (ins->eliminated || !is_temporary_symbol(ins->result_symbol) ||
                strcmp(ins->op, "loadIndex") == 0) continue;
            if (count_tac_uses(ins->result_symbol, i + 1) == 0) {
                ins->eliminated = 1;
                snprintf(ins->opt_note, sizeof(ins->opt_note), "Dead Code Eliminated");
                changed = 1;
            }
        }
    } while (changed);
}

/*
 * PHASE 6: TARGET CODE GENERATOR & VIRTUAL MACHINE EXECUTION
 * Each instruction is 12 bits: a 6-bit opcode and a 6-bit operand.
 * Opcodes 0..15 are the original VM operations; 16=PUSHU, 17=LOADX,
 * 18=STOREX, 19=PUSHF (constant-pool index), 20=CHECKIDX (max index),
 * 24..27=floating arithmetic, and 28=SCALEIDX (byte stride for arrays).
*/
typedef struct {
    char asm_code[64];
    char bin_code[32];
    char comment[64];
    char label_name[16];
    char branch_target[16];
    int opcode;
    int operand;
} TargetInstr;

TargetInstr target_code[MAX_TARGET];
int target_count = 0;
double float_constant_pool[MAX_VM_MEMORY];
int float_constant_count = 0;
long long integer_constant_pool[MAX_VM_MEMORY];
int integer_constant_count = 0;

int get_integer_constant(long long value) {
    for (int i = 0; i < integer_constant_count; i++)
        if (integer_constant_pool[i] == value) return i;
    if (integer_constant_count >= MAX_VM_MEMORY || integer_constant_count >= 64) return -1;
    integer_constant_pool[integer_constant_count] = value;
    return integer_constant_count++;
}

void to_6bit_binary(int val, char *out) {
    unsigned int u = (unsigned int)val & 0x3F;
    for (int i = 5; i >= 0; i--) {
        out[5 - i] = ((u >> i) & 1) ? '1' : '0';
    }
    out[6] = '\0';
}

void emit_target(int opcode, int operand, const char *asm_str, const char *comment) {
    if (target_count >= MAX_TARGET) {
        report_error("Code Generator", 0, "Target instruction limit exceeded");
        return;
    }
    if (opcode < 0 || opcode > 63 || operand < -32 || operand > 63) {
        report_error("Code Generator", 0, "Instruction operand does not fit the 6-bit VM field");
        return;
    }
    char op_bin[8], arg_bin[8];
    to_6bit_binary(opcode, op_bin);
    to_6bit_binary(operand, arg_bin);
    snprintf(target_code[target_count].asm_code, sizeof(target_code[target_count].asm_code), "%s", asm_str);
    snprintf(target_code[target_count].bin_code, 31, "%s %s", op_bin, arg_bin);
    snprintf(target_code[target_count].comment, sizeof(target_code[target_count].comment), "%s", comment);
    target_code[target_count].label_name[0] = '\0';
    target_code[target_count].branch_target[0] = '\0';
    target_code[target_count].opcode = opcode;
    target_code[target_count].operand = operand;
    target_count++;
}

void emit_target_label(const char *label) {
    if (target_count > 63) {
        report_error("Code Generator", 0, "12-bit VM code address exceeds the 6-bit branch-address range");
        return;
    }
    char asm_s[64];
    snprintf(asm_s, sizeof(asm_s), "%s:", label);
    int before = target_count;
    emit_target(0, target_count, asm_s, "Branch target address");
    if (target_count > before) snprintf(target_code[target_count - 1].label_name, sizeof(target_code[target_count - 1].label_name), "%s", label);
}

void emit_target_branch(int opcode, const char *label, const char *asm_s, const char *comment) {
    int before = target_count;
    emit_target(opcode, 0, asm_s, comment);
    if (target_count > before) snprintf(target_code[target_count - 1].branch_target, sizeof(target_code[target_count - 1].branch_target), "%s", label);
}

void resolve_target_branches(void) {
    for (int i = 0; i < target_count; i++) {
        TargetInstr *branch = &target_code[i];
        if (!branch->branch_target[0]) continue;
        int destination = -1;
        for (int j = 0; j < target_count; j++) {
            if (strcmp(target_code[j].label_name, branch->branch_target) == 0) { destination = j; break; }
        }
        if (destination < 0 || destination > 63) {
            report_error("Code Generator", 0, "Branch target is missing or outside the 6-bit address range");
            continue;
        }
        branch->operand = destination;
        char op_bin[8], arg_bin[8];
        to_6bit_binary(branch->opcode, op_bin);
        to_6bit_binary(destination, arg_bin);
        snprintf(branch->bin_code, sizeof(branch->bin_code), "%s %s", op_bin, arg_bin);
    }
}

int get_float_constant(double value) {
    for (int i = 0; i < float_constant_count; i++)
        if (float_constant_pool[i] == value) return i;
    if (float_constant_count >= MAX_VM_MEMORY || float_constant_count >= 64) return -1;
    float_constant_pool[float_constant_count] = value;
    return float_constant_count++;
}

void push_operand(const char *operand, int symbol_index, int is_float) {
    if (is_numeric_literal(operand)) {
        char asm_s[64];
        if (is_float) {
            int constant_index = get_float_constant(strtod(operand, NULL));
            if (constant_index < 0) {
                report_error("Code Generator", 0, "Float constant pool limit exceeded");
                return;
            }
            snprintf(asm_s, sizeof(asm_s), "PUSHF C%d", constant_index);
            char cmt[64];
            snprintf(cmt, sizeof(cmt), "Push float constant %.12g from constant pool", strtod(operand, NULL));
            emit_target(19, constant_index, asm_s, cmt);
        } else {
            long value = strtol(operand, NULL, 10);
            if (value < -32 || value > 63) {
                int constant_index = get_integer_constant(value);
                if (constant_index < 0) {
                    report_error("Code Generator", 0, "Integer constant pool limit exceeded");
                    return;
                }
                snprintf(asm_s, sizeof(asm_s), "PUSHK K%d", constant_index);
                char cmt[64];
                snprintf(cmt, sizeof(cmt), "Push integer constant %ld from constant pool", value);
                emit_target(23, constant_index, asm_s, cmt);
            } else if (value <= 31) {
                snprintf(asm_s, sizeof(asm_s), "PUSH %s", operand);
                emit_target(1, (int)value, asm_s, "Push signed 6-bit immediate constant onto stack");
            } else {
                snprintf(asm_s, sizeof(asm_s), "PUSHU %s", operand);
                emit_target(16, (int)value, asm_s, "Push unsigned 6-bit immediate constant onto stack");
            }
        }
    } else {
        if (symbol_index < 0 || symbol_index >= symtab.count) {
            report_error("Code Generator", 0, "TAC operand has no resolved Symbol Table entry");
            return;
        }
        int addr = symtab.entries[symbol_index].mem_addr;
        char asm_s[64], cmt[64];
        snprintf(asm_s, sizeof(asm_s), "LOAD [%s]", symtab.entries[symbol_index].name);
        snprintf(cmt, sizeof(cmt), "Load '%s' from memory address %d", operand, addr);
        emit_target(2, addr, asm_s, cmt);
    }
}

void emit_array_bounds_check(int array_symbol) {
    if (array_symbol < 0 || array_symbol >= symtab.count || !symtab.entries[array_symbol].is_array) {
        report_error("Code Generator", 0, "Indexed TAC operation does not reference an array symbol");
        return;
    }
    int max_index = symtab.entries[array_symbol].array_length - 1;
    char asm_s[64], comment[64];
    snprintf(asm_s, sizeof(asm_s), "CHECKIDX <= %d", max_index);
    snprintf(comment, sizeof(comment), "Trap unless stack index is in range 0..%d", max_index);
    emit_target(20, max_index, asm_s, comment);
}

void code_generator() {
    for (int i = 0; i < opt_tac_count; i++) {
        TACInstr *ins = &opt_tac[i];
        if (ins->eliminated) continue;

        if (strcmp(ins->op, "label") == 0) {
            emit_target_label(ins->result);
        }
        else if (strcmp(ins->op, "goto") == 0) {
            char asm_s[64];
            snprintf(asm_s, sizeof(asm_s), "JMP %s", ins->result);
            emit_target_branch(14, ins->result, asm_s, "Unconditional jump");
        }
        else if (strcmp(ins->op, "ifFalse") == 0) {
            push_operand(ins->arg1, ins->arg1_symbol, ins->arg1_is_float);
            char asm_s[64];
            snprintf(asm_s, sizeof(asm_s), "JZ %s", ins->result);
            emit_target_branch(15, ins->result, asm_s, "Jump if top of stack is zero (false)");
        }
        else if (strcmp(ins->op, "=") == 0) {
            push_operand(ins->arg1, ins->arg1_symbol, ins->arg1_is_float);
            int idx = ins->result_symbol;
            if (idx < 0 || idx >= symtab.count) { report_error("Code Generator", 0, "TAC destination has no Symbol Table entry"); continue; }
            int addr = symtab.entries[idx].mem_addr;
            char asm_s[64], cmt[64];
            snprintf(asm_s, sizeof(asm_s), "STORE [%s]", symtab.entries[idx].name);
            snprintf(cmt, sizeof(cmt), "Store top of stack into '%s' (addr %d)", ins->result, addr);
            emit_target(3, addr, asm_s, cmt);
        }
        else if (strcmp(ins->op, "loadIndex") == 0) {
            push_operand(ins->arg2, ins->arg2_symbol, ins->arg2_is_float);
            if (ins->arg1_symbol < 0 || ins->arg1_symbol >= symtab.count || ins->result_symbol < 0 ||
                !symtab.entries[ins->arg1_symbol].is_array || ins->result_symbol >= symtab.count) {
                report_error("Code Generator", 0, "Indexed load has an unresolved array or destination");
                continue;
            }
            emit_array_bounds_check(ins->arg1_symbol);
            int element_size = type_size(symtab.entries[ins->arg1_symbol].type);
            if (element_size > 1) {
                char scale_asm[32], scale_comment[64];
                snprintf(scale_asm, sizeof(scale_asm), "SCALEIDX %d", element_size);
                snprintf(scale_comment, sizeof(scale_comment), "Scale array index by %d-byte element size", element_size);
                emit_target(28, element_size, scale_asm, scale_comment);
            }
            int base = symtab.entries[ins->arg1_symbol].mem_addr;
            char asm_s[64];
            snprintf(asm_s, sizeof(asm_s), "LOADX [%s]", symtab.entries[ins->arg1_symbol].name);
            emit_target(17, base, asm_s, "Load array element at base address plus stack index");
            int addr = symtab.entries[ins->result_symbol].mem_addr;
            snprintf(asm_s, sizeof(asm_s), "STORE [%s]", symtab.entries[ins->result_symbol].name);
            emit_target(3, addr, asm_s, "Store indexed-load result in temporary");
        }
        else if (strcmp(ins->op, "storeIndex") == 0) {
            push_operand(ins->arg1, ins->arg1_symbol, ins->arg1_is_float);
            if (ins->result_symbol < 0 || ins->result_symbol >= symtab.count) {
                report_error("Code Generator", 0, "Indexed store has an unresolved array destination");
                continue;
            }
            emit_array_bounds_check(ins->result_symbol);
            int element_size = type_size(symtab.entries[ins->result_symbol].type);
            if (element_size > 1) {
                char scale_asm[32], scale_comment[64];
                snprintf(scale_asm, sizeof(scale_asm), "SCALEIDX %d", element_size);
                snprintf(scale_comment, sizeof(scale_comment), "Scale array index by %d-byte element size", element_size);
                emit_target(28, element_size, scale_asm, scale_comment);
            }
            push_operand(ins->arg2, ins->arg2_symbol, ins->arg2_is_float);
            int base = symtab.entries[ins->result_symbol].mem_addr;
            char asm_s[64];
            snprintf(asm_s, sizeof(asm_s), "STOREX [%s]", symtab.entries[ins->result_symbol].name);
            emit_target(18, base, asm_s, "Store stack value at base address plus stack index");
        }
        else {
            push_operand(ins->arg1, ins->arg1_symbol, ins->arg1_is_float);
            push_operand(ins->arg2, ins->arg2_symbol, ins->arg2_is_float);
            if (strcmp(ins->op, "+") == 0) emit_target(ins->result_is_float ? 24 : 4, 0, ins->result_is_float ? "FADD" : "ADD", "Pop 2 values, push sum");
            else if (strcmp(ins->op, "-") == 0) emit_target(ins->result_is_float ? 25 : 5, 0, ins->result_is_float ? "FSUB" : "SUB", "Pop 2 values, push difference");
            else if (strcmp(ins->op, "*") == 0) emit_target(ins->result_is_float ? 26 : 6, 0, ins->result_is_float ? "FMUL" : "MUL", "Pop 2 values, push product");
            else if (strcmp(ins->op, "/") == 0) emit_target(ins->result_is_float ? 27 : 7, 0, ins->result_is_float ? "FDIV" : "DIV", "Pop 2 values, push quotient");
            else if (strcmp(ins->op, ">") == 0) emit_target(8, 0, "CMP_GT", "Compare greater than");
            else if (strcmp(ins->op, "<") == 0) emit_target(9, 0, "CMP_LT", "Compare less than");
            else if (strcmp(ins->op, "==") == 0) emit_target(10, 0, "CMP_EQ", "Compare equal");
            else if (strcmp(ins->op, "!=") == 0) emit_target(11, 0, "CMP_NEQ", "Compare not equal");
            else if (strcmp(ins->op, ">=") == 0) emit_target(12, 0, "CMP_GE", "Compare greater or equal");
            else if (strcmp(ins->op, "<=") == 0) emit_target(13, 0, "CMP_LE", "Compare less or equal");

            int idx = ins->result_symbol;
            if (idx < 0 || idx >= symtab.count) { report_error("Code Generator", 0, "TAC result has no Symbol Table entry"); continue; }
            int addr = symtab.entries[idx].mem_addr;
            char asm_s[64], cmt[64];
            snprintf(asm_s, sizeof(asm_s), "STORE [%s]", symtab.entries[idx].name);
            snprintf(cmt, sizeof(cmt), "Store result into '%s' (addr %d)", ins->result, addr);
            emit_target(3, addr, asm_s, cmt);
        }
    }
    resolve_target_branches();
}

double eval_operand(const char *text, int symbol_index) {
    if (is_numeric_literal(text)) return strtod(text, NULL);
    if (symbol_index >= 0 && symbol_index < symtab.count) {
        int addr = symtab.entries[symbol_index].mem_addr;
        if (addr >= 0 && addr < MAX_VM_MEMORY) return vm_memory[addr];
    }
    return 0.0;
}

int find_tac_label(const char *label) {
    for (int i = 0; i < opt_tac_count; i++) {
        if (!opt_tac[i].eliminated && strcmp(opt_tac[i].op, "label") == 0 && strcmp(opt_tac[i].result, label) == 0)
            return i;
    }
    return -1;
}

void simulate_vm() {
    int pc = 0, steps = 0;
    while (pc < opt_tac_count && steps < 2000) {
        steps++;
        TACInstr *ins = &opt_tac[pc];
        if (ins->eliminated || strcmp(ins->op, "label") == 0) { pc++; continue; }
        if (strcmp(ins->op, "goto") == 0) {
            int target = find_tac_label(ins->result);
            if (target < 0) { report_error("Virtual Machine", 0, "Unresolved TAC jump label"); break; }
            pc = target;
            continue;
        }
        if (strcmp(ins->op, "ifFalse") == 0) {
            if (eval_operand(ins->arg1, ins->arg1_symbol) == 0.0) {
                int target = find_tac_label(ins->result);
                if (target < 0) { report_error("Virtual Machine", 0, "Unresolved TAC conditional label"); break; }
                pc = target;
                continue;
            }
            pc++; continue;
        }
        double a = eval_operand(ins->arg1, ins->arg1_symbol);
        double b = eval_operand(ins->arg2, ins->arg2_symbol);
        if (strcmp(ins->op, "loadIndex") == 0 || strcmp(ins->op, "storeIndex") == 0) {
            int array_id = strcmp(ins->op, "loadIndex") == 0 ? ins->arg1_symbol : ins->result_symbol;
            double index_value = strcmp(ins->op, "loadIndex") == 0 ? b : a;
            int index = (int)index_value;
            if (array_id < 0 || array_id >= symtab.count || !symtab.entries[array_id].is_array ||
                index_value != index || index < 0 || index >= symtab.entries[array_id].array_length) {
                report_error("Virtual Machine", 0, "Array index is outside the declared bounds");
                break;
            }
            int address = symtab.entries[array_id].mem_addr + index * type_size(symtab.entries[array_id].type);
            if (strcmp(ins->op, "loadIndex") == 0) {
                if (ins->result_symbol >= 0 && ins->result_symbol < symtab.count)
                    vm_memory[symtab.entries[ins->result_symbol].mem_addr] =
                        convert_vm_value(vm_memory[address], symtab.entries[array_id].type);
            } else {
                vm_memory[address] = convert_vm_value(b, symtab.entries[array_id].type);
            }
            pc++;
            continue;
        }
        double res = a;
        if (strcmp(ins->op, "+") == 0) res = a + b;
        else if (strcmp(ins->op, "-") == 0) res = a - b;
        else if (strcmp(ins->op, "*") == 0) res = a * b;
        else if (strcmp(ins->op, "/") == 0) res = (b != 0) ? (a / b) : 0;
        else if (strcmp(ins->op, ">") == 0) res = (a > b);
        else if (strcmp(ins->op, "<") == 0) res = (a < b);
        else if (strcmp(ins->op, "==") == 0) res = (a == b);
        else if (strcmp(ins->op, "!=") == 0) res = (a != b);
        else if (strcmp(ins->op, ">=") == 0) res = (a >= b);
        else if (strcmp(ins->op, "<=") == 0) res = (a <= b);
        if (strcmp(ins->op, "=") == 0 || is_computation(ins->op)) {
            int dst = ins->result_symbol;
            if (dst >= 0 && dst < symtab.count)
                vm_memory[symtab.entries[dst].mem_addr] = convert_vm_value(res, symtab.entries[dst].type);
        }
        pc++;
    }
    if (steps >= 2000 && pc < opt_tac_count) report_error("Virtual Machine", 0, "Execution step limit exceeded");
    for (int i = 0; i < symtab.count; i++) {
        if (symtab.entries[i].mem_addr >= 0 && symtab.entries[i].mem_addr < MAX_VM_MEMORY)
            symtab.entries[i].runtime_val = vm_memory[symtab.entries[i].mem_addr];
    }
}

/*
 * JSON SERIALIZER (Outputs all 6 phases + Symbol Table + Errors for Web UI)
 */
void print_escaped(const char *s) {
    while (*s) {
        if (*s == '\"') printf("\\\"");
        else if (*s == '\\') printf("\\\\");
        else if (*s == '\n') printf("\\n");
        else putchar(*s);
        s++;
    }
}

void print_ast_json(ASTNode *node) {
    if (!node) { printf("null"); return; }
    printf("{\"id\":%d,\"label\":\"", node->id);
    print_escaped(node->label);
    printf("\",\"dataType\":\"%s\",\"line\":%d,\"children\":[", node->data_type, node->line);

    int first = 1;
    if (node->type == AST_PROGRAM || node->type == AST_BLOCK) {
        for (ASTNode *cur = node->left; cur != NULL; cur = cur->next) {
            if (!first) printf(",");
            print_ast_json(cur);
            first = 0;
        }
    } else {
        if (node->left) { print_ast_json(node->left); first = 0; }
        if (node->right) { if (!first) printf(","); print_ast_json(node->right); first = 0; }
        if (node->third) { if (!first) printf(","); print_ast_json(node->third); }
    }
    printf("]}");
}

int main(int argc, char *argv[]) {
    char source[8192] = {0};
    if (argc > 1) {
        FILE *fp = fopen(argv[1], "r");
        if (!fp) {
            fprintf(stderr, "Could not open input file: %s\n", argv[1]);
            return 1;
        }
        size_t n = fread(source, 1, sizeof(source) - 1, fp);
        source[n] = '\0';
        fclose(fp);
    } else {
        strcpy(source, "// Phase 5 demo: constant folding, algebraic identity, temporary-copy deletion, and arrays\n"
                       "int a = 5;\n"
                       "int b = a + 2 * 3 + 0;\n"
                       "int values[3];\n"
                       "values[0] = b * 1;\n"
                       "if (values[0] > 10) {\n"
                       "    values[1] = values[0] - 1;\n"
                       "}\n");
    }

    /* Run all 6 phases in sequence */
    lexical_analyzer(source);
    ASTNode *ast = syntax_analyzer();
    if (errhandler.count == 0) {
        global_scope_id = create_scope(-1);
        if (global_scope_id < 0) report_error("Semantic Analyzer", 0, "Could not create global scope");
        else semantic_visit(ast, global_scope_id);
    }
    if (errhandler.count == 0) {
        intermediate_code_generator(ast);
        if (errhandler.count == 0) {
            code_optimizer();
            code_generator();
            if (errhandler.count == 0) simulate_vm();
        }
    }

    /* Emit JSON for the Web Visualizer */
    printf("{\n");
    printf("  \"tokens\": [\n");
    for (int i = 0; i < token_count; i++) {
        printf("    {\"type\":\"%s\",\"lexeme\":\"", tokens[i].type_str);
        print_escaped(tokens[i].lexeme);
        printf("\",\"line\":%d}%s\n", tokens[i].line, (i + 1 < token_count) ? "," : "");
    }
    printf("  ],\n");

    printf("  \"ast\": ");
    print_ast_json(ast);
    printf(",\n");

    printf("  \"symbolTable\": [\n");
    for (int i = 0; i < symtab.count; i++) {
        Symbol *s = &symtab.entries[i];
        printf("    {\"name\":\"%s\",\"type\":\"%s\",\"scope\":%d,\"address\":%d,\"sizeBytes\":%d,\"elementSize\":%d,\"line\":%d,\"isTemp\":%s,\"isArray\":%s,\"length\":%d,\"value\":%.17g,\"elements\":[",
               s->name, s->type, s->scope, s->mem_addr, type_size(s->type) * (s->is_array ? s->array_length : 1), type_size(s->type), s->line_declared,
               s->is_temp ? "true" : "false", s->is_array ? "true" : "false", s->array_length, s->runtime_val);
        if (s->is_array) {
            for (int j = 0; j < s->array_length; j++) {
                if (j) putchar(',');
                printf("%.17g", vm_memory[s->mem_addr + j * type_size(s->type)]);
            }
        }
        printf("]}%s\n", (i + 1 < symtab.count) ? "," : "");
    }
    printf("  ],\n");

    printf("  \"errors\": [\n");
    for (int i = 0; i < errhandler.count; i++) {
        printf("    {\"phase\":\"%s\",\"line\":%d,\"message\":\"", errhandler.list[i].phase, errhandler.list[i].line);
        print_escaped(errhandler.list[i].message);
        printf("\"}%s\n", (i + 1 < errhandler.count) ? "," : "");
    }
    printf("  ],\n");

    printf("  \"rawTac\": [\n");
    for (int i = 0; i < raw_tac_count; i++) {
        printf("    {\"index\":%d,\"op\":\"%s\",\"arg1\":\"%s\",\"arg2\":\"%s\",\"result\":\"%s\",\"text\":\"",
               i + 1, raw_tac[i].op, raw_tac[i].arg1, raw_tac[i].arg2, raw_tac[i].result);
        print_escaped(raw_tac[i].text);
        printf("\"}%s\n", (i + 1 < raw_tac_count) ? "," : "");
    }
    printf("  ],\n");

    printf("  \"optTac\": [\n");
    for (int i = 0; i < opt_tac_count; i++) {
        printf("    {\"index\":%d,\"text\":\"", i + 1);
        print_escaped(opt_tac[i].text);
        printf("\",\"eliminated\":%s,\"note\":\"%s\"}%s\n",
               opt_tac[i].eliminated ? "true" : "false", opt_tac[i].opt_note,
               (i + 1 < opt_tac_count) ? "," : "");
    }
    printf("  ],\n");

    printf("  \"targetCode\": [\n");
    for (int i = 0; i < target_count; i++) {
        printf("    {\"asm\":\"");
        print_escaped(target_code[i].asm_code);
        printf("\",\"binary\":\"%s\",\"opcode\":%d,\"operand\":%d,\"comment\":\"",
               target_code[i].bin_code, target_code[i].opcode, target_code[i].operand);
        print_escaped(target_code[i].comment);
        printf("\"}%s\n", (i + 1 < target_count) ? "," : "");
    }
    printf("  ],\n");
    printf("  \"floatConstants\": [\n");
    for (int i = 0; i < float_constant_count; i++) {
        printf("    {\"index\":%d,\"value\":%.12g}%s\n", i, float_constant_pool[i],
               (i + 1 < float_constant_count) ? "," : "");
    }
    printf("  ],\n  \"integerConstants\": [\n");
    for (int i = 0; i < integer_constant_count; i++) {
        printf("    {\"index\":%d,\"value\":%lld}%s\n", i, integer_constant_pool[i],
               (i + 1 < integer_constant_count) ? "," : "");
    }
    printf("  ]\n}\n");

    return 0;
}
