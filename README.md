Deployment Link:https://complite.onrender.com

##CompLite

CompLite is a small web app for exploring how a simple C like program is compiled and run. Enter code in the browser and inspect the tokens, syntax tree, semantic checks, intermediate code, optimized code, target instruction preview, and program output.

The browser app uses `compiler.js` for compilation and execution. `server.js` serves the web page and provides the `/compile` and `/resume` endpoints. The separate `complite.c` file is a native C implementation and is not started by the web server.

## Supported language features

The JavaScript compiler supports:

- `char`, `int`, `float`, and `double` variables, including declarations with multiple variables and initial values.
- Arithmetic with `+`, `-`, `*`, and `/`, along with comparisons.
- Blocks, `if` and `else` statements, and `while` loops.
- One dimensional arrays with a constant size from 1 to 64. Total program storage is limited to 64 addressable bytes, so the usable array size depends on its element type and other declared variables. Array values start at zero. Constant invalid indexes are rejected during semantic checking, and indexes determined at runtime are checked during execution.
- `printf` and `scanf` with `%d`, `%i`, `%c`, `%f`, `%lf`, and `%%`. The format must match the variable type. `%f` and `%lf` output six digits after the decimal point.
- String escapes `\n`, `\t`, `\r`, `\\`, and `\"`.

The compiler does not support `for` loops, multidimensional arrays, array initializer lists, general user defined functions, or most other C language features. The address operator `&` is supported only for `scanf` destinations.

## Compiler and execution views

The target preview shows a 12 bit instruction format with a 6 bit opcode and a 6 bit operand or address. This allows up to 64 instruction addresses and 64 addressable bytes of program storage. The preview includes stack operations, arithmetic, branches, and checked array operations. The web app executes the compiler's intermediate instruction stream; it does not run the target preview as machine code.

If `scanf` needs input that has not been supplied, execution can pause and continue when the app sends more input to `/resume`. The web server keeps paused sessions in memory for a short time, so restarting the server clears them.

## Run the web app

Install Node.js 18 or newer. From the project folder, run:

```sh
node server.js
```

Then open <http://localhost:3000> in a browser. To use another port, set the `PORT` environment variable before starting the server. Press Ctrl+C in the terminal to stop it.

## Run the tests

The project uses Node's built in test runner and does not need an npm install step. From the project folder, run:

```sh
node --test
