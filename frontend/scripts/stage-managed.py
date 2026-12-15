"""Build ATO's browser Mono runtime for Retina using the .NET 10.0.404 SDK.

Install the workload set with: dotnet workload install wasm-tools --version 10.0.404
Set ATO_DOTNET to the SDK's dotnet executable, and ATO_MANAGED_SOURCE_CACHE to
an optional download cache. See frontend/wasm/managed/README.md.
"""
import argparse
import hashlib
import os
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
HOST = FRONTEND / 'wasm' / 'managed'
SDK = '10.0.404'
RUNTIME = '10.0.15'
RETINA = 'retina-1.2.1'
RETINA_URL = 'https://codeload.github.com/attempt-this-online/retina/tar.gz/refs/tags/v1.2.1'
RETINA_SHA256 = 'bd13f5d76dafee4a8fabf658c9c56991626db45d213f1dadfffb12b3907466e7'


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def retina_source(cache, work):
    cache.mkdir(parents=True, exist_ok=True)
    archive = cache / f'{RETINA}.tar.gz'
    if not archive.is_file() or digest(archive) != RETINA_SHA256:
        with tempfile.TemporaryDirectory(dir=cache) as temp:
            incoming = Path(temp) / archive.name
            subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                            '--proto', '=https', '--proto-redir', '=https', '--max-time', '60',
                            '--output', str(incoming), RETINA_URL], check=True)
            if digest(incoming) != RETINA_SHA256:
                raise RuntimeError(f'{RETINA} archive checksum mismatch')
            incoming.replace(archive)
    with tarfile.open(archive, 'r:gz') as source:
        source.extractall(work, filter='data')
    return work / RETINA


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public' / 'wasm' / 'assets' / 'managed').resolve()
    cache = Path(os.environ.get('ATO_MANAGED_SOURCE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-managed'))
    exe = shutil.which(os.environ.get('ATO_DOTNET', 'dotnet'))
    if exe is None:
        raise RuntimeError(f'Provide the .NET {SDK} SDK on PATH or via ATO_DOTNET')
    dotnet = Path(exe).resolve()
    env = {**os.environ, 'DOTNET_ROOT': str(dotnet.parent), 'DOTNET_CLI_TELEMETRY_OPTOUT': '1',
           'DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE': 'true', 'DOTNET_NOLOGO': '1'}
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination) as temp:
        work = Path(temp)

        def dotnet_version(*args):
            return subprocess.check_output([dotnet, *args], env=env, cwd=work, text=True).strip()

        if dotnet_version('--version') != SDK or dotnet_version('workload', '--version') != SDK:
            raise RuntimeError(f'Expected .NET SDK and wasm-tools workload set {SDK}')
        pack = dotnet.parent / 'packs' / 'Microsoft.NETCore.App.Runtime.Mono.browser-wasm' / RUNTIME
        if not (pack / 'LICENSE.TXT').is_file():
            raise RuntimeError(f'Missing .NET {RUNTIME} browser runtime; install the pinned wasm-tools workload')
        retina = retina_source(cache, work)
        project = work / 'project'
        project.mkdir()
        for name in ('RetinaBrowser.csproj', 'RetinaBrowser.cs', 'bootstrap.mjs'):
            shutil.copyfile(HOST / name, project / name)
        shutil.copytree(retina / 'Retina' / 'Retina', project / 'Source')
        subprocess.run(['patch', '--batch', '--forward', '-p1', '-i', str(HOST / 'retina-browser.patch')],
                       cwd=project / 'Source', check=True)
        output = work / 'bundle'
        subprocess.run([dotnet, 'publish', 'RetinaBrowser.csproj', '-c', 'Release',
                        f'-p:WasmAppDir={output}', '-p:NuGetAudit=false'], cwd=project, env=env, check=True)
        framework = output / '_framework'
        if not (framework / 'dotnet.js').is_file():
            raise RuntimeError(f'Expected the published browser bundle at {framework}')
        staged = work / 'retina'
        shutil.copytree(framework, staged / '_framework',
                        ignore=shutil.ignore_patterns('*.br', '*.gz', '*.map', '*.pdb'))
        shutil.copyfile(retina / 'LICENSE.md', staged / 'retina-license.md')
        shutil.copyfile(pack / 'LICENSE.TXT', staged / 'dotnet-license.txt')
        shutil.copyfile(pack / 'THIRD-PARTY-NOTICES.TXT', staged / 'dotnet-third-party-notices.txt')
        for asset in sorted(p for p in staged.rglob('*') if p.is_file()):
            print(f'Staged {asset.relative_to(work)} ({asset.stat().st_size} bytes, sha256:{digest(asset)})')
        target = destination / 'retina'
        if target.exists():
            target.replace(work / 'old-retina')
        staged.replace(target)
    return {'retina': {'worker': 'managed-retina', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    stage(parser.parse_args().destination)
