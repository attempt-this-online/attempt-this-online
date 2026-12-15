"""Build the scoped GNU Bash 5.3 and Zsh 5.9 browser interpreters.

Requires emcc 3.1.69, native cc, GNU make, Bash, and ordinary Unix build tools.
Set ATO_SHELL_SOURCE_CACHE to reuse hash-verified archives for offline builds.
"""

import argparse
import hashlib
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
PORT = FRONTEND / 'wasm' / 'shell'
SOURCES = {
    'bash': ('bash-5.3', 'tar.gz', 'https://ftp.gnu.org/gnu/bash/bash-5.3.tar.gz',
             '0d5cd86965f869a26cf64f4b71be7b96f90a3ba8b3d74e27e8e9d9d5550f31ba'),
    'zsh': ('zsh-5.9', 'tar.xz', 'https://downloads.sourceforge.net/project/zsh/zsh/5.9/zsh-5.9.tar.xz',
            '9b8d1ecedd5b5e81fbf1918e876752a7dd948e05c1a0dba10ab863842d45acd5'),
}
NOTICES = ('emscripten-license.txt', 'musl-license.txt', 'compiler-rt-license.txt')
DEFAULT_LANGUAGES = ('bash', 'zsh')


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def unpack(language, cache, work):
    name, suffix, url, expected = SOURCES[language]
    archive = cache / f'{name}.{suffix}'
    if not archive.is_file() or digest(archive) != expected:
        with tempfile.TemporaryDirectory(dir=cache) as temporary:
            incoming = Path(temporary) / archive.name
            subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                            '--proto', '=https', '--proto-redir', '=https', '--max-time', '60',
                            '--output', str(incoming), url], check=True)
            if digest(incoming) != expected:
                raise RuntimeError(f'{name} archive checksum mismatch')
            incoming.replace(archive)
    with tarfile.open(archive, 'r:*') as source:
        source.extractall(work, filter='data')
    return work / name, archive


def command(args, cwd, env):
    subprocess.run(args, cwd=cwd, env=env, check=True)


def linkflags(name):
    return ' '.join([
        '-sENVIRONMENT=worker', '-sMODULARIZE=1', f'-sEXPORT_NAME=createAto{name}',
        '-sDYNAMIC_EXECUTION=0', '-sEXIT_RUNTIME=1', '-sALLOW_MEMORY_GROWTH=1',
        '-sMAXIMUM_MEMORY=268435456', '-sSTACK_SIZE=2097152', '-sSTACK_OVERFLOW_CHECK=2',
        '-sEXPORTED_RUNTIME_METHODS=FS,ENV,callMain',
        '-sINCOMING_MODULE_JS_API=locateFile,noInitialRun,noFSInit,onExit,thisProgram,preRun',
    ])


def build_bash(source, make, env, config):
    # Use the sysroot's POSIX signal types and Bash's getentropy fallback.
    # /dev/fd checks otherwise probe the build host; let Bash handle descriptor redirects.
    command([*config, '--without-bash-malloc', '--disable-nls', '--disable-readline',
             '--disable-history', '--disable-bang-history', '--disable-job-control',
             '--disable-net-redirections', '--disable-process-substitution', '--disable-coprocesses',
             '--disable-threads'], source, {**env, 'CC_FOR_BUILD': 'cc',
                                       'bash_cv_getcwd_malloc': 'yes', 'bash_cv_signal_vintage': 'posix',
                                       'bash_cv_func_sigsetjmp': 'present', 'ac_cv_header_sys_random_h': 'no',
                                       'bash_cv_dev_fd': 'absent', 'bash_cv_dev_stdin': 'absent',
                                       'ac_cv_func_dlopen': 'no', 'ac_cv_lib_dl_dlopen': 'no',
                                       'ac_cv_func_dlclose': 'no', 'ac_cv_func_dlsym': 'no'})
    command([*make, 'Program=bash.js', f'LDFLAGS={linkflags("Bash")}', 'bash.js'], source, env)
    return source


def build_zsh(source, make, env, config, work):
    adapter = work / 'ato-termcap.o'
    command([env['CC'], '-O2', '-c', str(PORT / 'headless-termcap.c'), '-o', str(adapter)], work, env)
    command([env['AR'], 'rcs', str(work / 'libato-termcap.a'), str(adapter)], work, env)
    # Emscripten has no usable sigsuspend or Linux credential/terminal facilities.
    command([*config, '--disable-dynamic', '--disable-zsh-mem', '--with-term-lib=ato-termcap',
             '--disable-gdbm', '--disable-cap', '--enable-multibyte'], source,
            {**env, 'CFLAGS': '-O2 -DTGOTO_PROTO_MISSING', 'LDFLAGS': f'-L{work}',
             'zsh_cv_sys_path_dev_fd': 'no', 'ac_cv_func_setresuid': 'no',
             'ac_cv_func_setresgid': 'no', 'zsh_cv_sys_sigsuspend': 'no'})
    command([*make, 'EXEEXT=.js', f'EXTRA_LDFLAGS={linkflags("Zsh")}'], source, env)
    return source / 'Src'


def bash_sources(archive, destination):
    # GPL corresponding source: pristine GNU tarball plus the browser-side build and host files.
    with tarfile.open(destination, 'w:gz') as package:
        package.add(archive, f'ato-shell/sources/{archive.name}')
        package.add(Path(__file__), 'ato-shell/frontend/scripts/stage-shell.py')
        package.add(FRONTEND.parent / 'LICENCE.txt', 'ato-shell/LICENCE.txt')
        package.add(FRONTEND.parent / 'languages.json', 'ato-shell/languages.json')
        worker = FRONTEND / 'public' / 'wasm' / 'shell.js'
        package.add(worker, 'ato-shell/frontend/public/wasm/shell.js')
        for name in ('README.md', 'headless-termcap.c', 'smoke.mjs', *NOTICES):
            package.add(PORT / name, f'ato-shell/frontend/wasm/shell/{name}')


def stage(destination=None, *, languages=DEFAULT_LANGUAGES):
    destination = Path(destination or FRONTEND / 'public' / 'wasm' / 'assets' / 'shell').resolve()
    compiler = os.environ.get('EMCC', 'emcc')
    version = subprocess.run([compiler, '--version'], check=True, capture_output=True, text=True).stdout
    if not re.search(r'\b3\.1\.69\b', version.splitlines()[0]):
        raise RuntimeError(f'Expected Emscripten 3.1.69, got: {version}')
    cache = Path(os.environ.get('ATO_SHELL_SOURCE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-shell')).resolve()
    cache.mkdir(parents=True, exist_ok=True)
    destination.mkdir(parents=True, exist_ok=True)
    env = {**os.environ, 'CC': compiler, 'AR': 'emar', 'RANLIB': 'emranlib', 'CFLAGS': '-O2', 'LC_ALL': 'C'}
    make = ['make', f'-j{min(os.cpu_count() or 1, 4)}']
    with tempfile.TemporaryDirectory(dir=destination) as temporary:
        work = Path(temporary)
        staged = work / 'staged'
        staged.mkdir()
        for language in languages:
            source, archive = unpack(language, cache, work)
            guess = next(source.rglob('config.guess'))
            build = subprocess.run(['sh', str(guess)], cwd=source, env=env, check=True,
                                   capture_output=True, text=True).stdout.strip()
            config = ['./configure', f'--build={build}', '--host=wasm32-unknown-emscripten']
            if language == 'bash':
                result = build_bash(source, make, env, config)
                bash_sources(archive, staged / 'bash-browser-source.tar.gz')
                notice = source / 'COPYING'
            else:
                result = build_zsh(source, make, env, config, work)
                notice = source / 'LICENCE'
            shutil.copyfile(notice, staged / f'{language}-license.txt')
            for ext in ('.js', '.wasm'):
                (result / f'{language}{ext}').replace(staged / f'{language}{ext}')
        for notice in NOTICES:
            shutil.copyfile(PORT / notice, staged / notice)
        for path in sorted(staged.iterdir()):
            print(f'Staged {path.name} ({path.stat().st_size} bytes, sha256:{digest(path)})')
            path.replace(destination / path.name)
    return {language: {'worker': 'shell', 'options': True} for language in languages}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    parser.add_argument('--language', action='append', choices=tuple(SOURCES), help='Build only selected shell(s)')
    args = parser.parse_args()
    stage(args.destination, languages=args.language or DEFAULT_LANGUAGES)
