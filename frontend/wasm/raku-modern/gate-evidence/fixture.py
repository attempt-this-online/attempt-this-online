#!/usr/bin/env python3
"""Assemble small, single-frame v7 modules; no compiler or prebuilt bytecode.

Formats: MoarVM src/core/{bytecode.c,compunit.c,interp.h,ops.h}.
"""
import argparse
import re
import struct
from pathlib import Path


def emit(root, directory):
    opcodes = {name: int(code) for name, code in re.findall(
        r"^#define MVM_OP_(\w+) (\d+)$", (root / "src/core/ops.h").read_text(), re.M)}
    regtypes = {name: int(code) for name, code in re.findall(
        r"^#define MVM_reg_(\w+) +([0-9]+)$", (root / "src/core/interp.h").read_text(), re.M)}

    def write(name, regs, instructions):
        strings = ["", "ato.vm.gate." + name, "main"]
        code = b""
        for op, fmt, operands in instructions:
            if op == "const_s":
                strings.append(operands[1])
                operands = (operands[0], len(strings) - 1)
            code += struct.pack("<H" + fmt, opcodes[op], *operands)
        locals_ = b"".join(struct.pack("<H", regtypes[t]) for t in regs)
        frame = struct.pack("<6IH3I2H3I", 0, len(code), len(regs), 0, 1, 2,
                            0, 0, 0, 0, 0, 0, 0, 0, 0) + locals_
        heap = b""
        for value in strings:
            data = value.encode("utf-8")
            heap += struct.pack("<I", (len(data) << 1) | 1) + data + bytes((-len(data)) % 4)
        string_offset = 92 + len(frame)
        # Align the string heap; the reader uses uint32 loads for length words.
        pad = bytes(-string_offset % 4)
        string_offset += len(pad)
        opcode_offset = string_offset + len(heap)
        header = b"MOARVM\r\n" + struct.pack("<21I", 7,
            92, 0, 92, 0, 92, 1, 92 + len(frame), 0,
            string_offset, len(strings), 0, 0, opcode_offset, len(code), opcode_offset + len(code), 0,
            0, 1, 0, 0)
        assert len(header) == 92
        (directory / (name + ".moarvm")).write_bytes(header + frame + pad + heap + code)

    write("hello", ["str"], [
        ("const_s", "HI", (0, "hello from pinned MoarVM bytecode ☕")),
        ("say", "H", (0,)), ("return", "", ()),
    ])
    write("exit7", ["int64"], [
        ("const_i64", "Hq", (0, 7)), ("exit", "H", (0,)), ("return", "", ()),
    ])
    write("fd", ["obj", "int64", "str", "str"], [
        ("getstdin", "H", (0,)), ("fileno_fh", "HH", (1, 0)),
        ("coerce_is", "HH", (2, 1)), ("say", "H", (2,)),
        ("const_s", "HI", (2, "/gate-input.txt")), ("const_s", "HI", (3, "r")),
        ("open_fh", "HHH", (0, 2, 3)), ("fileno_fh", "HH", (1, 0)),
        ("coerce_is", "HH", (2, 1)), ("say", "H", (2,)),
        ("close_fh", "H", (0,)), ("return", "", ()),
    ])
    write("socket-disabled", ["obj", "int64"], [
        ("const_i64", "Hq", (1, 0)), ("socket", "HH", (0, 1)), ("return", "", ()),
    ])
    # Compose a native int8 VMArray, then use the real read_fhb/write_fhb ops.
    read = [
        ("knowhow", "H", (0,)), ("const_s", "HI", (6, "P6int")),
        ("newtype", "HHH", (1, 0, 6)),
        ("boothash", "H", (2,)), ("create", "HH", (3, 2)), ("create", "HH", (4, 2)),
        ("bootint", "H", (5,)), ("const_i64", "Hq", (7, 8)), ("box_i", "HHH", (5, 7, 5)),
        ("const_s", "HI", (6, "bits")), ("bindkey_o", "HHH", (3, 6, 5)),
        ("const_s", "HI", (6, "integer")), ("bindkey_o", "HHH", (4, 6, 3)),
        ("composetype", "HHH", (1, 1, 4)),
        ("const_s", "HI", (6, "VMArray")), ("newtype", "HHH", (5, 0, 6)),
        ("create", "HH", (3, 2)), ("create", "HH", (4, 2)),
        ("const_s", "HI", (6, "type")), ("bindkey_o", "HHH", (3, 6, 1)),
        ("const_s", "HI", (6, "array")), ("bindkey_o", "HHH", (4, 6, 3)),
        ("composetype", "HHH", (5, 5, 4)), ("create", "HH", (5, 5)),
        ("getstdin", "H", (0,)), ("const_i64", "Hq", (7, 1024)),
        ("read_fhb", "HHH", (0, 5, 7)), ("getstdout", "H", (1,)),
        ("write_fhb", "HH", (1, 5)),
        ("const_s", "HI", (6, "/gate-input.txt")), ("const_s", "HI", (8, "r")),
        ("open_fh", "HHH", (0, 6, 8)), ("const_i64", "Hq", (7, 1024)),
        ("read_fhb", "HHH", (0, 5, 7)), ("write_fhb", "HH", (1, 5)),
        ("close_fh", "H", (0,)), ("return", "", ()),
    ]
    write("read", ["obj"] * 6 + ["str", "int64", "str"], read)
    write("dylib-disabled", ["str", "str"], [
        ("const_s", "HI", (0, "gate")), ("const_s", "HI", (1, "not-a-real-library")),
        ("loadlib", "HH", (0, 1,)), ("return", "", ()),
    ])
    write("nativecall-disabled", ["obj", "str", "int64"], [
        ("null", "H", (0,)), ("const_s", "HI", (1, "unavailable")),
        ("nativecallbuild", "HHHHHHH", (2, 0, 1, 1, 1, 0, 0)), ("return", "", ()),
    ])
    write("thread-disabled", ["obj"], [
        ("null", "H", (0,)), ("threadrun", "H", (0,)), ("return", "", ()),
    ])
    write("fork-disabled", ["int64"], [
        ("fork", "H", (0,)), ("return", "", ()),
    ])
    (directory / "invalid.moarvm").write_bytes(b"not bytecode\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="unpacked MoarVM 2026.11 source")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    emit(args.source, args.output)
