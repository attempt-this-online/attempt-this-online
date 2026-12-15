/* Independent semantic implementation for ATO; see README.md for source evidence. */
#include <stdint.h>

__attribute__((import_module("ato"), import_name("read_byte"))) extern int read_byte(void);
__attribute__((import_module("ato"), import_name("random_byte"))) extern int random_byte(void);
__attribute__((import_module("ato"), import_name("write")))
extern void write_bytes(int stream, const void *bytes, uint32_t length);

enum dialect { ALPHUCK, BRAINBOOL, BRAINLOVE, TINYBF, EXTENDED, RANDOM, OOOCODE };
enum op {
    INVERTED_LOOP = 1, DEAD_BLOCK, BIT_TOGGLE, SHIFT_LEFT, SHIFT_RIGHT, BIT_NOT,
    BIT_XOR, BIT_AND, BIT_OR, CLOSE_DEAD,
};

/* Compact source in place. All accepted command tokens are ASCII. */
static uint32_t translate(uint8_t *code, uint32_t len, int dialect) {
    uint32_t count = 0;
    if (dialect == TINYBF) {
        uint32_t n = 0;
        for (uint32_t i = 0; i < len; ++i) {
            uint8_t c = code[i];
            if (c == '=' || c == '+' || c == '>' || c == '|') code[n++] = c;
        }
        int reverse = 0;
        for (uint32_t i = 0; i < n; ++i) {
            uint8_t c = code[i];
            if (c == '=' && i + 1 < n && code[i + 1] == '=') {
                code[count++] = '.';
                ++i;
            } else if (c == '|' && i + 2 < n && code[i + 1] == '=' && code[i + 2] == '|') {
                if (reverse) {
                    code[count++] = ']';
                    code[count++] = DEAD_BLOCK;
                    reverse = 0;
                } else code[count++] = ',';
                i += 2;
            } else if (c == '=') reverse ^= 1;
            else if (c == '|') code[count++] = reverse ? ']' : '[';
            else if (c == '+') code[count++] = reverse ? '-' : '+';
            else code[count++] = reverse ? '<' : '>';
        }
        return count;
    }
    if (dialect == OOOCODE) {
        const uint8_t command[] = {'>', '<', '[', ']', '-', '+', '.', ','};
        uint32_t bits = 0, letters = 0;
        for (uint32_t i = 0; i < len; ++i) {
            uint8_t c = code[i];
            int upper = c >= 'A' && c <= 'Z';
            if (!upper && !(c >= 'a' && c <= 'z')) continue;
            bits = bits * 2 + upper;
            if (++letters == 3) {
                code[count++] = command[bits];
                bits = letters = 0;
            }
        }
        return count;
    }
    for (uint32_t i = 0; i < len; ++i) {
        uint8_t c = code[i];
        if (c == '\\') {
            /* Bash read -n1 without -r removes the escape (and escaped LF).
               It skips NUL, including when a backslash is pending. */
            do { ++i; } while (i < len && !code[i]);
            if (i == len) break;
            c = code[i];
            if (c == '\n') continue;
        }
        if (dialect == ALPHUCK) {
            const char letters[] = "aceijops", commands[] = "><+-.,[]";
            for (unsigned j = 0; j < sizeof(letters) - 1; ++j) {
                if (c == letters[j]) { code[count++] = commands[j]; break; }
            }
            continue;
        }
        switch (c) {
        case '>': case '<': case ',': case '.': case '[': case ']':
            code[count++] = c; break;
        case '+': code[count++] = dialect == BRAINBOOL ? BIT_TOGGLE : '+'; break;
        case '-': if (dialect != BRAINBOOL) code[count++] = c; break;
        case '$': case '!':
            if (dialect == EXTENDED || dialect == BRAINLOVE) code[count++] = c;
            break;
        case '(': if (dialect == BRAINLOVE) code[count++] = INVERTED_LOOP; break;
        case ')': if (dialect == BRAINLOVE) code[count++] = ']'; break;
        case '~':
            if (dialect == BRAINLOVE) code[count++] = '~';
            if (dialect == EXTENDED) code[count++] = BIT_NOT;
            break;
        case '@': if (dialect == EXTENDED) code[count++] = c; break;
        case '{': if (dialect == EXTENDED) code[count++] = SHIFT_LEFT; break;
        case '}': if (dialect == EXTENDED) code[count++] = SHIFT_RIGHT; break;
        case '^': if (dialect == EXTENDED) code[count++] = BIT_XOR; break;
        case '&': if (dialect == EXTENDED) code[count++] = BIT_AND; break;
        case '|': if (dialect == EXTENDED) code[count++] = BIT_OR; break;
        case '?': if (dialect == RANDOM) code[count++] = c; break;
        }
    }
    return count;
}

static int link(uint8_t *code, uint32_t len, uint32_t *jump) {
    uint32_t top = UINT32_MAX;
    for (uint32_t i = 0; i < len; ++i) {
        switch (code[i]) {
        case '[': case INVERTED_LOOP: case DEAD_BLOCK:
            jump[i] = top;
            top = i;
            break;
        case ']': {
            if (top == UINT32_MAX) {
                static const char message[] = "Unmatched closing block\n";
                write_bytes(2, message, sizeof(message) - 1);
                return 1;
            }
            uint32_t open = top;
            top = jump[open];
            jump[i] = open;
            jump[open] = i;
            if (code[open] == DEAD_BLOCK) code[i] = CLOSE_DEAD;
            break;
        }
        case '~':
            if (top == UINT32_MAX) {
                static const char message[] = "Break outside a loop\n";
                write_bytes(2, message, sizeof(message) - 1);
                return 1;
            }
            jump[i] = top;
            break;
        }
    }
    if (top != UINT32_MAX) {
        static const char message[] = "Unmatched opening block\n";
        write_bytes(2, message, sizeof(message) - 1);
        return 1;
    }
    return 0;
}

__attribute__((export_name("run")))
int run(uint8_t *code, uint32_t len, uint32_t *jump, int dialect, unsigned flags) {
    len = translate(code, len, dialect);
    if (link(code, len, jump)) return 1;
    static uint8_t tape[65536], out[4096];
    uint16_t p = 0;
    unsigned used = 0, remaining = 0, filled = 0;
    uint8_t storage = 0, input_bits = 0, output_bits = 0;
    for (uint32_t i = 0; i < len; ++i) {
        uint8_t value = tape[p];
        switch (code[i]) {
        case '>': ++p; break;
        case '<': --p; break;
        case '+': ++tape[p]; break;
        case '-': --tape[p]; break;
        case BIT_TOGGLE: tape[p] = !value; break;
        case ',':
            if (dialect != BRAINBOOL) {
                int next = read_byte();
                tape[p] = next < 0 ? 0 : next;
            } else if (flags & 1) {
                if (!remaining) { input_bits = read_byte(); remaining = 8; }
                tape[p] = (input_bits >> --remaining) & 1;
            } else tape[p] = read_byte() == '1';
            break;
        case '.':
            if (dialect == BRAINBOOL) {
                if (flags & 2) {
                    output_bits = (output_bits << 1) | value;
                    if (++filled != 8) break;
                    value = output_bits;
                    filled = output_bits = 0;
                } else value |= '0';
            }
            out[used++] = value;
            if (used == sizeof(out)) { write_bytes(1, out, used); used = 0; }
            break;
        case '[': if (!value) i = jump[i]; break;
        case INVERTED_LOOP: if (value) i = jump[i]; break;
        case ']': i = jump[i] - 1; break;
        case DEAD_BLOCK: i = jump[i]; break;
        case CLOSE_DEAD: break;
        case '~': i = jump[jump[i]]; break;
        case '@': goto done;
        case '$': storage = value; break;
        case '!': tape[p] = storage; break;
        case SHIFT_LEFT: tape[p] = value << 1; break;
        case SHIFT_RIGHT: tape[p] = value >> 1; break;
        case BIT_NOT: tape[p] = ~value; break;
        case BIT_XOR: tape[p] ^= storage; break;
        case BIT_AND: tape[p] &= storage; break;
        case BIT_OR: tape[p] |= storage; break;
        case '?': tape[p] = random_byte(); break;
        }
    }
done:
    if (used) write_bytes(1, out, used);
    return 0;
}
