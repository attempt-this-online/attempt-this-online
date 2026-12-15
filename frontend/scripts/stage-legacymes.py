"""Private Funky2 prototype. Do not deploy, publish or stage into the checkout."""
import argparse
import hashlib
import os
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path

FRONTEND = Path(__file__).resolve().parents[1]
HOST = FRONTEND / 'wasm' / 'legacymes'
SDK = '10.0.404'
RUNTIME = '10.0.15'
ARCHIVE_SHA256 = 'f6cec2fdf0df19b587bbf4abf0876ba980c24fa65ba84af2d26e58d70af0bef5'


def stage(destination):
    if os.environ.get('ATO_PRIVATE_FUNKY2') != '1':
        raise RuntimeError('No redistribution license. Local builds require ATO_PRIVATE_FUNKY2=1.')
    dest = Path(destination).resolve()
    if dest.is_relative_to(FRONTEND.parent) or FRONTEND.parent.is_relative_to(dest):
        raise RuntimeError('Use a private scratch directory outside the checkout')
    archive = Path(os.environ['ATO_FUNKY2_ARCHIVE'])
    with archive.open('rb') as stream:
        if hashlib.file_digest(stream, 'sha256').hexdigest() != ARCHIVE_SHA256:
            raise ValueError('Wrong Funky2 v1.1 source digest')
    exe = shutil.which(os.environ.get('ATO_DOTNET', 'dotnet'))
    if not exe:
        raise RuntimeError(f'.NET {SDK} SDK with wasm-tools required')
    dotnet = Path(exe).resolve()
    env = {**os.environ, 'DOTNET_ROOT': str(dotnet.parent), 'DOTNET_CLI_TELEMETRY_OPTOUT': '1',
           'DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE': 'true', 'DOTNET_NOLOGO': '1'}
    dest.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest) as temp:
        work = Path(temp)
        for args in (['--version'], ['workload', '--version']):
            if subprocess.check_output([dotnet, *args], env=env, cwd=work, text=True).strip() != SDK:
                raise RuntimeError(f'Expected .NET {SDK} SDK and wasm-tools workload set')
        pack = dotnet.parent / 'packs' / 'Microsoft.NETCore.App.Runtime.Mono.browser-wasm' / RUNTIME
        with tarfile.open(archive, 'r:gz') as tar:
            tar.extractall(work, filter='data')
        proj = work / 'Funky2-1.1'
        # Compile the original interpreter; exclude platform-bound rendering and sound.
        for path in ('Funky2.csproj', 'NativeWindowNTCustom.cs', 'NativeWindowMouseEventArgsWorking.cs',
                     'Helpers.cs', 'Libs/LibSound.cs', 'Libs/LibDraw.cs'):
            (proj / path).unlink()
        entry = proj / 'Executor.cs'
        entry.write_text(entry.read_text().replace('static void Main(', 'public static void Main('))
        # Wasm assemblies are memory-loaded and have no installation directory.
        fs = proj / 'FunkyFile.cs'
        fs.write_text(fs.read_text().replace('Path.GetDirectoryName(System.Reflection.Assembly.GetExecutingAssembly().Location)',
                                             '"/ATO/context"'))
        for name in ('FunkyBrowser.cs', 'FunkyBrowser.csproj', 'Unsupported.cs'):
            shutil.copyfile(HOST / name, proj / name)
        shutil.copyfile(HOST.parent / 'managed' / 'bootstrap.mjs', proj / 'bootstrap.mjs')
        output = work / 'bundle'
        subprocess.run([dotnet, 'publish', 'FunkyBrowser.csproj', '-c', 'Release',
                        f'-p:WasmAppDir={output}', '-p:NuGetAudit=false'], cwd=proj, env=env, check=True)
        staged = work / 'private'
        shutil.copytree(output / '_framework', staged / '_framework',
                        ignore=shutil.ignore_patterns('*.br', '*.gz', '*.map', '*.pdb'))
        for name in ('LICENSE.TXT', 'THIRD-PARTY-NOTICES.TXT'):
            shutil.copyfile(pack / name, staged / ('DOTNET-' + name))
        shutil.copyfile(HOST / 'README.md', staged / 'PRIVATE-NO-REDISTRIBUTION.md')
        target = dest / 'funky2'
        if target.exists():
            target.replace(work / 'old')
        staged.replace(target)
    return {'funky2': {'worker': 'legacymes-funky2', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', help='Private scratch assets leaf (never deploy)')
    stage(parser.parse_args().destination)
