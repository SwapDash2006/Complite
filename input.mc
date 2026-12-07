// Phase 5 demo: constant folding, algebraic identity, temporary-copy deletion, and arrays
int a = 5;
int b = a + 2 * 3 + 0;
int values[3];
values[0] = b * 1;
if (values[0] > 10) {
    values[1] = values[0] - 1;
}
