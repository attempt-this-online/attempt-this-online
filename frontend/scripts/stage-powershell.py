"""Stage the restricted ATO PowerShell 7.4.6 runspace on .NET browser Mono."""

import argparse
import hashlib
import os
import shutil
import subprocess
import tarfile
import tempfile
import zipfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
HOST = FRONTEND / 'wasm' / 'powershell'
SDK = '10.0.404'
RUNTIME = '10.0.15'
RELEASE = 'powershell-7.4.6-linux-x64.tar.gz'
RELEASE_URL = f'https://github.com/PowerShell/PowerShell/releases/download/v7.4.6/{RELEASE}'
RELEASE_SHA = '6f6015203c47806c5cc444c19d8ed019695e610fbd948154264bf9ca8e157561'
CECIL = 'mono.cecil.0.11.6.nupkg'
CECIL_URL = f'https://api.nuget.org/v3-flatcontainer/mono.cecil/0.11.6/{CECIL}'
CECIL_SHA = 'd2a23832aaa948ba9a01acc42b5726e34c5f995958f1b30d45c0e7c70b3a72d5'
ASSEMBLIES = (
    'System.Management.Automation.dll',
    'Microsoft.PowerShell.Commands.Utility.dll',
    'Microsoft.PowerShell.MarkdownRender.dll',
    'Microsoft.ApplicationInsights.dll',
    'Microsoft.Management.Infrastructure.dll',
    'Newtonsoft.Json.dll',
)


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def download(cache, file, url, sha):
    cache.mkdir(parents=True, exist_ok=True)
    target = cache / file
    if not target.is_file() or digest(target) != sha:
        with tempfile.TemporaryDirectory(dir=cache) as tmp:
            incoming = Path(tmp) / file
            subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                            '--proto', '=https', '--proto-redir', '=https', '--max-time', '180',
                            '--output', incoming, url], check=True)
            if digest(incoming) != sha:
                raise RuntimeError(f'{file}: SHA-256 mismatch')
            incoming.replace(target)
    return target


def constrain_js(runtime):
    # This versioned managed-to-JS bridge is not a public extension API. Fail
    # closed when upgrading Mono and re-audit the exports before changing this.
    source = runtime.read_text()
    guards = (
        ('Binding [JSImport] ${o} from ${s} module`);',
         'Binding [JSImport] ${o} from ${s} module`);'
         'if(!(s==="ato"&&o==="write")&&!(s===null&&o==="INTERNAL.mono_wasm_bind_cs_function"))throw Error("Unregistered PowerShell host import");'),
        ('get_global_this:dr,get_dotnet_instance:()=>it,dynamic_import:mr,',
         'get_global_this:()=>{throw Error("PowerShell host access is disabled")},'
         'get_dotnet_instance:()=>{throw Error("PowerShell host access is disabled")},'
         'dynamic_import:()=>{throw Error("PowerShell module imports are disabled")},'),
    )
    for old, new in guards:
        if source.count(old) != 1:
            raise RuntimeError(f'Unexpected shape of Mono {RUNTIME} JS binding: {old}')
        source = source.replace(old, new)
    runtime.write_text(source)


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public' / 'wasm' / 'assets' / 'powershell').resolve()
    cache = Path(os.environ.get('ATO_POWERSHELL_SOURCE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-powershell'))
    exe = shutil.which(os.environ.get('ATO_DOTNET', 'dotnet'))
    if exe is None:
        raise RuntimeError(f'Provide .NET SDK {SDK} on PATH or via ATO_DOTNET')
    dotnet = Path(exe).resolve()
    env = {**os.environ, 'DOTNET_ROOT': str(dotnet.parent), 'DOTNET_CLI_TELEMETRY_OPTOUT': '1',
           'DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE': 'true', 'DOTNET_NOLOGO': '1'}
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        work = Path(tmp)
        for args in (('--version',), ('workload', '--version')):
            if subprocess.check_output([dotnet, *args], env=env, cwd=work, text=True).strip() != SDK:
                raise RuntimeError(f'Expected .NET SDK and wasm-tools workload set {SDK}')
        pack = dotnet.parent / 'packs' / 'Microsoft.NETCore.App.Runtime.Mono.browser-wasm' / RUNTIME
        if not (pack / 'LICENSE.TXT').is_file():
            raise RuntimeError(f'Missing .NET {RUNTIME} browser runtime')
        raw, managed, patch, host, staged = (work / name for name in ('raw', 'managed', 'patch', 'host', 'staged'))
        for directory in (raw, managed, patch, host, staged):
            directory.mkdir()
        archive = download(cache, RELEASE, RELEASE_URL, RELEASE_SHA)
        expected = {*ASSEMBLIES, 'LICENSE.txt', 'ThirdPartyNotices.txt'}
        with tarfile.open(archive, 'r|gz') as release:
            for member in release:
                if member.name in expected and member.isfile():
                    with release.extractfile(member) as incoming, (raw / member.name).open('wb') as out:
                        shutil.copyfileobj(incoming, out)
                    expected.remove(member.name)
        if expected:
            raise RuntimeError(f'Missing expected files in PowerShell release: {sorted(expected)}')
        archive = download(cache, CECIL, CECIL_URL, CECIL_SHA)
        with zipfile.ZipFile(archive) as cecil:
            (patch / 'Mono.Cecil.dll').write_bytes(cecil.read('lib/netstandard2.0/Mono.Cecil.dll'))
        for name in ('BrowserPlatformPatch.csproj', 'BrowserPlatformPatch.cs'):
            shutil.copyfile(HOST / name, patch / name)
        for name in ASSEMBLIES[1:]:
            if name != "Microsoft.Management.Infrastructure.dll":
                shutil.copyfile(raw / name, managed / name)
        subprocess.run([dotnet, 'run', '--project', 'BrowserPlatformPatch.csproj', '-c', 'Release',
                        '-p:NuGetAudit=false', '--', raw / ASSEMBLIES[0], managed / ASSEMBLIES[0],
                        raw / "Microsoft.Management.Infrastructure.dll", managed / "Microsoft.Management.Infrastructure.dll"],
                       cwd=patch, env=env, check=True)
        for name in ('PowerShellBrowser.csproj', 'PowerShellBrowser.cs', 'bootstrap.mjs'):
            shutil.copyfile(HOST / name, host / name)
        bundle = work / 'bundle'
        subprocess.run([dotnet, 'publish', 'PowerShellBrowser.csproj', '-c', 'Release',
                        f'-p:WasmAppDir={bundle}', '-p:NuGetAudit=false'], cwd=host, env=env, check=True)
        shutil.copytree(bundle / '_framework', staged / '_framework',
                        ignore=shutil.ignore_patterns('*.br', '*.gz', '*.map', '*.pdb'))
        constrain_js(staged / '_framework' / 'dotnet.runtime.js')
        for original, new in ((raw / 'LICENSE.txt', 'powershell-license.txt'),
                              (raw / 'ThirdPartyNotices.txt', 'powershell-third-party-notices.txt'),
                              (pack / 'LICENSE.TXT', 'dotnet-license.txt'),
                              (pack / 'THIRD-PARTY-NOTICES.TXT', 'dotnet-third-party-notices.txt')):
            shutil.copyfile(original, staged / new)
        if destination.exists():
            destination.replace(work / 'old')
        staged.replace(destination)
    return {'powershell': {'worker': 'powershell', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    print(stage(parser.parse_args().destination))
