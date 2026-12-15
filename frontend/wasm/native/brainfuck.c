/* Semantic port of TryItOnline/brainfuck@9ef9a92460bae60188ce45a0ac64c8fb8d0898f8.
 * Upstream is a Bash-to-C transpiler; see README.md for the preserved contract.
 * No WASI, filesystem, clocks, random, network, threads, or libc imports.
 */
#include <stdint.h>
#include <stddef.h>

__attribute__((import_module("ato"), import_name("read_byte")))
extern int read_byte(void);
__attribute__((import_module("ato"), import_name("write")))
extern void write_bytes(int stream, const void *bytes, uint32_t length);

static uint8_t tape[65536];
static uint8_t output[4096];
static uint32_t used;

static void flush(void) {
    if (used) write_bytes(1, output, used);
    used = 0;
}

/* The JS host reserves one uint32_t per source byte, after the source itself.
 * Each open bracket temporarily links to the previous unmatched opening.
 * Thus parsing takes linear time and no additional stack, including deep input.
 */
__attribute__((export_name("run")))
int run(const uint8_t *code, uint32_t length, uint32_t *jumps) {
    uint32_t top = UINT32_MAX;
    for (uint32_t pc = 0; pc < length; ++pc) {
        if (code[pc] == '[') {
            jumps[pc] = top;
            top = pc;
        } else if (code[pc] == ']') {
            if (top == UINT32_MAX) {
                static const char message[] = "Unmatched closing bracket\n";
                write_bytes(2, message, sizeof(message) - 1);
                return 1;
            }
            uint32_t open = top;
            top = jumps[open];
            jumps[open] = pc;
            jumps[pc] = open;
        }
    }
    if (top != UINT32_MAX) {
        static const char message[] = "Unmatched opening bracket\n";
        write_bytes(2, message, sizeof(message) - 1);
        return 1;
    }
    uint16_t pointer = 0;
    for (uint32_t pc = 0; pc < length; ++pc) {
        switch (code[pc]) {
            case '>': ++pointer; break;
            case '<': --pointer; break;
            case '+': ++tape[pointer]; break;
            case '-': --tape[pointer]; break;
            case ',': {
                int value = read_byte();
                tape[pointer] = value > 0 ? value : 0;
                break;
            }
            case '.':
                output[used++] = tape[pointer];
                if (used == sizeof(output)) flush();
                break;
            case '[': if (!tape[pointer]) pc = jumps[pc]; break;
            case ']': if (tape[pointer]) pc = jumps[pc]; break;
        }
    }
    flush();
    return 0;
}
