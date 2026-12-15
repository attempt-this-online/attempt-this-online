"""Adapt kislyuk yq's own subprocess calls to a bounded in-worker jq."""

import io
import os
import subprocess
import sys
import threading
from types import SimpleNamespace

import yq
import yq.parser


# The JS side applies a separate ceiling to jq's intermediate stdout when
# yq consumes it. The public stdout/stderr caps are smaller still.
_MAX_INPUT = 8 * 1024 * 1024
_JQ_INPUT = "/ato-jq-stdin"
_JQ_OUTPUT = "/ato-jq-stdout"


class BufferedJqInput:
    def __init__(self):
        self.file = open(_JQ_INPUT, "wb")
        self.size = 0

    def write(self, text):
        data = text.encode("utf-8")
        if len(data) > _MAX_INPUT - self.size:
            raise OSError("transcoded jq input exceeds the 8 MiB browser limit")
        self.file.write(data)
        self.size += len(data)
        return len(text)

    def flush(self):
        self.file.flush()

    def close(self):
        self.file.close()


class JqProcess:
    def __init__(self, args, *, stdin, stdout, close_fds, universal_newlines, bufsize):
        if (not args or args[0] != "jq" or stdin != subprocess.PIPE
                or stdout not in (None, subprocess.PIPE) or not universal_newlines):
            raise OSError("only yq's text-mode jq invocation is available")
        self.args = args
        self.stdin = BufferedJqInput()
        self.capture = stdout == subprocess.PIPE
        self.returncode = None
        self._stdout = None

    @property
    def stdout(self):
        if self.capture and self._stdout is None:
            self.wait()
        return self._stdout

    def wait(self):
        if self.returncode is None:
            self.stdin.close()
            self.returncode = 1  # Do not rerun a trapped jq when yq cleans up.
            self.returncode = launch_jq(self.args, int(self.capture), True)
        if self.capture and self._stdout is None:
            self._stdout = open(_JQ_OUTPUT, encoding="utf-8")
        return self.returncode

    def poll(self):
        return self.returncode

    def kill(self):
        self.returncode = -9
        if self.capture:
            with open(_JQ_OUTPUT, "wb"):
                pass


def jq_help(args):
    if list(args) != ["jq", "--help"]:
        raise OSError("unexpected yq help command")
    status = launch_jq(args, 0, False)
    if status:
        raise subprocess.CalledProcessError(status, args)
    return status


def jq_version(args, *, stderr, text):
    if list(args) != ["jq", "--version"] or stderr != subprocess.STDOUT or not text:
        raise OSError("unexpected yq version command")
    status = launch_jq(args, 2, False)
    with open(_JQ_OUTPUT, encoding="utf-8") as result:
        text = result.read()
    if status:
        raise subprocess.CalledProcessError(status, args, output=text)
    return text


class InlineInputProducer:
    """The worker already has all input, so it needs no native pipe or thread."""

    def __init__(self, *, target):
        self.target = target
        self.ident = None

    def start(self):
        self.ident = threading.get_ident()
        self.target()

    def join(self):
        pass


# Override only names held by the pinned yq modules, not Python's standard
# library. There is deliberately no general subprocess implementation.
yq.subprocess = SimpleNamespace(PIPE=subprocess.PIPE, Popen=JqProcess)
yq.parser.subprocess = SimpleNamespace(
    STDOUT=subprocess.STDOUT, check_call=jq_help, check_output=jq_version
)
yq.threading = SimpleNamespace(
    Thread=InlineInputProducer, Event=threading.Event,
    current_thread=threading.current_thread, main_thread=threading.main_thread,
)

sys.argv = argv.to_py()
os.chdir("/ATO/context")
# Materialize browser stdin as a regular stream, rather than waiting on an
# emulated descriptor using select(2). Keep yq's diagnostic stream name.
raw_input = io.FileIO("/ATO/input", "rb")
raw_input.name = "<stdin>"
sys.stdin = io.TextIOWrapper(io.BufferedReader(raw_input), encoding="utf-8")

exit_code = 0
try:
    yq.cli()
except SystemExit as exc:
    if isinstance(exc.code, int):
        exit_code = exc.code & 255
    elif exc.code is not None:
        print(exc.code, file=sys.stderr)
        exit_code = 1
finally:
    sys.stdout.flush()
    sys.stderr.flush()
