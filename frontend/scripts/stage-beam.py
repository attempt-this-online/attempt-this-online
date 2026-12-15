"""Stage Popcorn’s genuine OTP WebAssembly VM with offline language frontends."""
import argparse
import gzip
import hashlib
import os
import re
import shutil
import struct
import subprocess
import tarfile
import tempfile
import zipfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
SUPPORT = FRONTEND / 'wasm/beam'
ARCHIVES = {
    'popcorn.tar': ('https://repo.hex.pm/tarballs/popcorn-1.0.2.tar',
                    'a5511ee5cecb721376e8da0886847be470d41a727d0ad71abf87fa5ec8127aa3'),
    'elixir.zip': ('https://builds.hex.pm/builds/elixir/v1.20.4-otp-29.zip',
                   '7863c546cda13fecc949e562e326042451dacf8fd8698a36783cb71eeb223b46'),
    'otp.tar.gz': ('https://codeload.github.com/erlang/otp/tar.gz/refs/tags/OTP-29.0.6',
                   '7583bd4528a92bfcb0eefa70de2b873ad52275f7825bed46910676df8423e409'),
    'osabie.tar.gz': ('https://codeload.github.com/Adriandmen/05AB1E/tar.gz/1d532f3aad3af265691c9c1bc601c246bfa2944e',
                      '6bdbd65e42eadb3bd427bcf379c524f8ea00a94eac53ce7586f9545c807bb3a1'),
    'memoize.tar': ('https://repo.hex.pm/tarballs/memoize-1.4.0.tar',
                    'c73d50feef0d44a9fa9a4d7e13ca53c367b0307aeb48204301d07a01a707b776'),
    'emscripten-license': ('https://raw.githubusercontent.com/emscripten-core/emscripten/6.0.2/LICENSE',
                           '620a78084fc7ca97c0b5dea9abf891f3ffcadfdbf305276f099c9c4e12fc1d86'),
}


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def download(name, cache):
    url, sha = ARCHIVES[name]
    path = cache / name
    if not path.is_file() or digest(path) != sha:
        with tempfile.TemporaryDirectory(dir=cache) as directory:
            incoming = Path(directory) / name
            subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                            '--proto', '=https', '--proto-redir', '=https', '--max-time', '180',
                            '--output', incoming, url], check=True)
            if digest(incoming) != sha:
                raise RuntimeError(f'{name} checksum mismatch')
            incoming.replace(path)
    return path


def extract(path, destination, hex_package=False, members=None):
    with tarfile.open(path, 'r:*') as archive:
        if hex_package:
            with tarfile.open(fileobj=archive.extractfile('contents.tar.gz'), mode='r:gz') as inner:
                inner.extractall(destination, filter='data')
        else:
            archive.extractall(destination, filter='data', members=members)


def replace(text, old, new):
    if text.count(old) != 1:
        raise RuntimeError(f'Unexpected pinned source while replacing {old[:80]}')
    return text.replace(old, new)


def edit(path, old, new):
    path.write_text(replace(path.read_text('utf-8'), old, new), 'utf-8')


def adapt_glue(text):
    # Keep asset fetching fixed to the checked-in loader’s adjacent Wasm file;
    # delete streaming/XHR fallback and the vestigial socket and lazy file APIs.
    start = text.index('async function Ta(')
    end = text.index('function Wa()', start)
    text = text[:start] + ("""async function Va(imports){
const url=new URL("beam.wasm",import.meta.url);
const response=await fetch(url,{credentials:"omit",redirect:"error"});
if(!response.ok)throw new Error(`Could not load BEAM Wasm (${response.status})`);
return WebAssembly.instantiate(await response.arrayBuffer(),imports);
}""") + text[end:]
    start = text.index('var la=[],ma=import.meta.url')
    end = text.index('var qa=console.log.bind', start)
    text = text[:start] + 'var la=[],pa=()=>{throw new Error("External filesystem unavailable")};' + text[end:]
    start = text.index('Sa??=Module.locateFile')
    end = text.index(';return', start)
    text = text[:start] + text[end+1:]
    start = text.index('function Ae(a)')
    end = text.index('var W={},Ce=18;', start)
    # Ae is memoized by MEMFS and other helpers, but has nothing to do for
    # ordinary files now that the JS lazy-file creator is disabled.
    text = text[:start] + ('function Ae(a){}function Be(){throw new Error("External filesystem unavailable")}'
                           + text[end:])
    text = replace(text, 'f=new Uint8Array(e);f.set(c.subarray(d,d+e));ja(b.gb,f)',
                   'ja(b.gb,c.subarray(d,d+e))')
    text = replace(text, 'new WebSocket(e,g)', '(()=>{throw new P(52)})()')
    text = replace(text, 'Na("/dev/tty","/dev/stdin")', 'Na("/ATO/input","/dev/stdin")')
    text = replace(text, 'Module.ENV=Xe;', 'Module.ENV=Xe;Module.useAtoContext=()=>{vd="/ATO/context"};')
    if any(token in text for token in ('XMLHttpRequest', 'WebSocket(', 'eval(')):
        raise RuntimeError('Unexpected host capability in browser BEAM glue')
    return text


def filesystem_image(source, path):
    with path.open('wb') as file, gzip.GzipFile(filename='', fileobj=file, mode='wb', mtime=0) as out:
        for entry in sorted(source.rglob('*')):
            if not entry.is_file():
                continue
            name = ('/' + entry.relative_to(source).as_posix()).encode('utf-8')
            out.write(struct.pack('<II', len(name), entry.stat().st_size))
            out.write(name)
            with entry.open('rb') as inp:
                shutil.copyfileobj(inp, out)


def build_osabie(work, elixir, env):
    osabie = next(work.glob('05AB1E-*'))
    edit(work / 'memoize/mix.exs', """  defp deps do
    [
      {:ex_doc, ">= 0.0.0", only: :dev, runtime: false}
    ]
  end""", '  defp deps, do: []')
    edit(osabie / 'mix.exs', """{:memoize, "~> 1.4"},
      {:httpoison, "~> 1.8"},
      {:excoveralls, "~> 0.14.4", only: :test},
      {:mock, "~> 0.3.7"}""", '{:memoize, path: "../memoize"}')
    edit(osabie / 'mix.exs', 'main_module: Osabie.CLI', 'main_module: Osabie.CLI,\n      embed_elixir: false')
    gen = osabie / 'lib/commands/gen_commands.ex'
    edit(gen, '    alias HTTPoison\n', '')
    edit(gen, """    def get_url(url) do
        cond do
            url |> String.starts_with?("http") -> HTTPoison.get!(url).body
            true -> HTTPoison.get!("http://" <> url).body
        end
    end""", """    def get_url(_url) do
        raise "HTTP is not supported in this offline browser runtime"
    end""")
    # Elixir 1.20 warns about implicit descending steps in these particular
    # slices, where a negative end is an index measured from the tail.
    for path, spans in {
        'commands/int_commands.ex': ('String.length(curr_roman)..-1',),
        'commands/str_commands.ex': ('1..-1',),
        'commands/gen_commands.ex': ('1..-1', '0..-2'),
        'interp/canvas.ex': ('1..-1', '0..-2'),
        'interp/functions.ex': ('1..-1',),
        'interp/interpreter.ex': ('0..-2',),
        'reading/input.ex': ('0..-4', '3..-1'),
    }.items():
        path = osabie / 'lib' / path
        text = path.read_text('utf-8')
        for span in spans:
            text, count = re.subn(r'(?<![\d-])' + re.escape(span) + r'(?=[,)])', span + '//1', text)
            if not count:
                raise RuntimeError(f'Unexpected 05AB1E slice: {span}')
        path.write_text(text, 'utf-8')
    result = subprocess.run([elixir / 'bin/mix', 'escript.build'], cwd=osabie, env=env,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=180)
    if result.returncode:
        raise RuntimeError(result.stdout)
    return osabie


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public/wasm/assets/beam').resolve()
    cache = Path(os.environ.get('ATO_BEAM_SOURCE_CACHE', FRONTEND / '.next/cache/ato-beam')).resolve()
    cache.mkdir(parents=True, exist_ok=True)
    destination.mkdir(parents=True, exist_ok=True)
    arch = {name: download(name, cache) for name in ARCHIVES}
    with tempfile.TemporaryDirectory(dir=destination) as tmp:
        work = Path(tmp)
        extract(arch['popcorn.tar'], work / 'popcorn', hex_package=True)
        otp_license_prefixes = ('LICENSE.txt', 'LICENSES/', 'erts/emulator/pcre/LICENCE',
                                'erts/emulator/ryu/LICENSE', 'erts/emulator/zlib/zlib.h')
        with tarfile.open(arch['otp.tar.gz']) as source:
            notices = [member for member in source if member.isfile()
                       and member.name.removeprefix('otp-OTP-29.0.6/').startswith(otp_license_prefixes)]
        extract(arch['otp.tar.gz'], work, members=notices)
        elixir = work / 'elixir'
        with zipfile.ZipFile(arch['elixir.zip']) as source:
            source.extractall(elixir)
        for command in ('elixir', 'mix'):
            (elixir / 'bin' / command).chmod(0o755)
        extract(arch['osabie.tar.gz'], work)
        extract(arch['memoize.tar'], work / 'memoize', hex_package=True)
        build_home = work / 'home'
        build_home.mkdir()
        compiler = os.environ.get('ATO_OTP_BIN')
        path = os.environ['PATH'] if compiler is None else f'{Path(compiler).resolve()}:{os.environ["PATH"]}'
        env = {'PATH': path, 'HOME': str(build_home), 'LANG': 'C.UTF-8', 'LC_ALL': 'C.UTF-8',
               'ERL_AFLAGS': '+S 4:4', 'ELIXIR_ERL_OPTIONS': '+fnu', 'HEX_OFFLINE': '1', 'MIX_ENV': 'prod',
               'MIX_HOME': str(build_home / 'mix'), 'CI': 'true'}
        otp_export = work / 'popcorn/priv/otp-apps/otp-apps.zst'
        otp_image = work / 'otp-image'
        otp_image.mkdir()
        try:
            subprocess.run(['erlc', '-o', work, SUPPORT / 'stage_otp.erl'], env=env, check=True, timeout=30)
        except FileNotFoundError as e:
            raise RuntimeError('BEAM staging requires Erlang/OTP 29 (erl and erlc, e.g. ATO_OTP_BIN)') from e
        subprocess.run(['erl', '-pa', work, '-noshell', '-s', 'stage_otp', 'main', '-extra', otp_export, otp_image],
                       env=env, check=True, timeout=360)
        runtime = work / 'popcorn/priv/static/runtimes/core'
        (work / 'beam.emu.mjs').write_text(adapt_glue((runtime / 'beam.emu.mjs').read_text('utf-8')), 'utf-8')
        artifacts = [work / 'beam.emu.mjs', runtime / 'beam.wasm']
        filesystem_image(otp_image, work / 'otp.bin.gz')
        artifacts.append(work / 'otp.bin.gz')
        env['PATH'] = f'{elixir / "bin"}:{env["PATH"]}'
        elixir_image = work / 'elixir-image'
        for app in ('elixir', 'eex', 'ex_unit', 'iex', 'logger', 'mix'):
            shutil.copytree(elixir / 'lib' / app / 'ebin', elixir_image / 'lib' / app / 'ebin')
        filesystem_image(elixir_image, work / 'elixir.bin.gz')
        artifacts.append(work / 'elixir.bin.gz')
        osabie = build_osabie(work, elixir, env)
        artifacts.append(osabie / 'osabie')
        otp = work / 'otp-OTP-29.0.6'
        notices = work / 'LICENSES'
        shutil.copytree(otp / 'LICENSES', notices / 'otp')
        for source, target in (
            (otp / 'LICENSE.txt', 'otp/LICENSE.txt'),
            (otp / 'erts/emulator/pcre/LICENCE', 'otp/PCRE2.txt'),
            (otp / 'erts/emulator/ryu/LICENSE-Apache2', 'otp/Ryu-Apache2.txt'),
            (otp / 'erts/emulator/ryu/LICENSE-Boost', 'otp/Ryu-Boost.txt'),
            (otp / 'erts/emulator/zlib/zlib.h', 'otp/Zlib.h'),
            (work / 'popcorn/LICENSE', 'popcorn.txt'),
            (elixir / 'LICENSE', 'elixir.txt'),
            (osabie / 'LICENSE.txt', '05ab1e.txt'),
            (work / 'memoize/LICENSE', 'memoize.txt'),
            (arch['emscripten-license'], 'emscripten.txt'),
            (SUPPORT / 'README.md', 'ATO-notice.md'),
        ):
            shutil.copyfile(source, notices / target)
        for asset in artifacts:
            print(f'Staged {asset.name} ({asset.stat().st_size} bytes, sha256:{digest(asset)})')
            asset.replace(destination / asset.name)
        shutil.copytree(notices, destination / notices.name, dirs_exist_ok=True)
    return {language: {'worker': 'beam', 'options': True, 'requiresIsolation': True}
            for language in ('erlang', 'elixir', '05ab1e')}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?')
    print(stage(parser.parse_args().destination))
