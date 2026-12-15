"""Stage experimental JavaBox for local testing only (not approved for redistribution).

Copy exact locked upstream files into ATO_JVM_CACHE to avoid downloads, or let
this script populate the cache. Requires JDK 21 javac to build the bootstrap.
See frontend/wasm/jvm/README.md for the host/browser requirements and notices.
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import tarfile
import zipfile
import tempfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
DEMO = 'https://javabox-demo.brian-fec.workers.dev'
JAVABOX_REV = '506756b78cacedc23026fb4445e4cb57e11048b1'
OPENJDK_REV = 'e339656cdd1c9e09aaf1c4ca9a87c399e3df56a7'
LIBFFI_REV = '0b72a27b7cd647eb31f15144dcfeacde864de9f1'
APL_REV = '5eb0a4205e27afa6122096a25008474eec562dc0'
FILES = {
    'apl.tar.gz': (f'https://codeload.github.com/dzaima/APL/tar.gz/{APL_REV}',
        '08f98151cb77fa2e71734e989a2b76ebbb8c0fd9dd4a404b8244daf5143a36af'),
    'quipu.jar': ('https://github.com/cgccuser/quipu/releases/download/v0.1.0/quipu-assembly-0.1.0.jar',
        '1606ab3d3349bcd0917a7f4745455a43908df8f7fead52e5de6496e5b10a8c04'),
}
DEMO_RUNTIME = {
    'javabox-direct.wasm': (f'{DEMO}/javabox-direct.wasm',
        'a6adde60e065bd9f82632556c5450fc1f39c1fd6e585fcb5e9fca8ba825c9236'),
    'javabox-direct.mjs': (f'{DEMO}/javabox-direct.mjs',
        'f8043bfdd5b6be95a2dd71394ea10d3a036b4c98456fa138abd44dfa25ba4b7c'),
    'javabox-direct.data': (f'{DEMO}/javabox-direct.data',
        '837c057b64e361f482d9bdc05961be23d1dc5afd77578c9d0bae4aed34ee9831'),
}
SOURCE_RUNTIME = {
    'javabox-direct.data': '47a18d3be8283f20f13882b52de58bf28ac04bbade02877df7aaf8bd3c9c115d',
    'javabox-direct.mjs': '5ecad5f95d138ef30c8358b54ae8755dc6038c2438faa33a0e13c9f07e7274ab',
    'javabox-direct.wasm': '5f084d2a2eede31e95c9751300021acd4b01ccddbe85ba1e3c4bd06512eb8a91',
}
NOTICES = {
    'JavaBox-LICENSE.txt': (f'https://raw.githubusercontent.com/bmarti44/javabox/{JAVABOX_REV}/LICENSE',
        'ee91e8a75a44c608989c4ae562cf9c5b0b9a1642276105ff19dd85938b5525a8'),
    'OpenJDK-LICENSE.txt': (f'https://raw.githubusercontent.com/bmarti44/openjdk/{OPENJDK_REV}/LICENSE',
        '4b9abebc4338048a7c2dc184e9f800deb349366bdf28eb23c2677a77b4c87726'),
    'libffi-LICENSE.txt': (f'https://raw.githubusercontent.com/bmarti44/libffi-emscripten/{LIBFFI_REV}/LICENSE',
        '67894089811f93fca47a76f85e017da6f8582d4ba0905963c6e0f1ad6df7a195'),
    'Quipu-LICENSE.txt': ('https://raw.githubusercontent.com/cgccuser/quipu/v0.1.0/LICENSE',
        '58d1e17ffe5109a7ae296caafcadfdbe6a7d176f0bc4ab01e12a689b0499d8bd'),
}


SOURCE_NOTICES = {
    'Emscripten-LICENSE.txt':
        ('https://raw.githubusercontent.com/emscripten-core/emscripten/dc80f645ee70178c11666de0c3860d9e064d50e4/LICENSE',
         '620a78084fc7ca97c0b5dea9abf891f3ffcadfdbf305276f099c9c4e12fc1d86'),
    'musl-COPYRIGHT.txt':
        ('https://raw.githubusercontent.com/emscripten-core/emscripten/dc80f645ee70178c11666de0c3860d9e064d50e4/system/lib/libc/musl/COPYRIGHT',
         'f9bc4423732350eb0b3f7ed7e91d530298476f8fec0c6c427a1c04ade22655af'),
    'compiler-rt-LICENSE.txt':
        ('https://raw.githubusercontent.com/emscripten-core/emscripten/dc80f645ee70178c11666de0c3860d9e064d50e4/system/lib/compiler-rt/LICENSE.TXT',
         '1a8f1058753f1ba890de984e48f0242a3a5c29a6a8f2ed9fd813f36985387e8d'),
    'libcxx-LICENSE.txt':
        ('https://raw.githubusercontent.com/emscripten-core/emscripten/dc80f645ee70178c11666de0c3860d9e064d50e4/system/lib/libcxx/LICENSE.TXT',
         '539dd7aed86e8a4f12cbdd0e6c50c189c7d74847e4fecc64ce2c6ee3a01da38b'),
    'libcxxabi-LICENSE.txt':
        ('https://raw.githubusercontent.com/emscripten-core/emscripten/dc80f645ee70178c11666de0c3860d9e064d50e4/system/lib/libcxxabi/LICENSE.TXT',
         'e2b35be49f7284a45b7baca8fc7b3ab7440e7902392b2528a457816b5bb2a15c'),
    'libunwind-LICENSE.txt':
        ('https://raw.githubusercontent.com/emscripten-core/emscripten/dc80f645ee70178c11666de0c3860d9e064d50e4/system/lib/libunwind/LICENSE.TXT',
         'b5efebcaca80879234098e52d1725e6d9eb8fb96a19fce625d39184b705f7b6d'),
}


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def checked_file(cache, name, url, expected):
    target = cache / name
    if target.is_file() and digest(target) == expected:
        return target
    with tempfile.TemporaryDirectory(dir=cache) as temp:
        download = Path(temp) / name
        subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                        '--proto', '=https', '--proto-redir', '=https', '--max-time', '180',
                        '--output', str(download), url], check=True)
        if digest(download) != expected:
            raise RuntimeError(f'{name} does not match the reviewed local-experiment checksum')
        download.replace(target)
    return target


def exact_replace(text, before, after):
    if text.count(before) != 1:
        raise RuntimeError(f'JavaBox pinned glue patch did not match exactly once: {before}')
    return text.replace(before, after)


def write_runtime(assets, work, bootstrap, *, source_build=False):
    text = assets['javabox-direct.mjs'].read_text()
    pattern = r'(?<=loadPackage\(\{files:\[)(.*?)(?=\],remote_package_size:(\d+)\})'
    manifest = re.search(pattern, text)
    if not manifest or int(manifest[2]) != assets['javabox-direct.data'].stat().st_size:
        raise RuntimeError('Invalid packaged JavaBox data manifest')
    paths = re.findall(r'\{filename:"(/[-a-zA-Z0-9._$/]+)",start:(\d+),end:(\d+)\}', manifest[1])
    if len(paths) != manifest[1].count('filename:'):
        raise RuntimeError('Unrecognized JavaBox data entry')
    entries = []
    with assets['javabox-direct.data'].open('rb') as source, (work / 'javabox-direct.data').open('wb') as out:
        for path, start, end in paths:
            if not path.startswith('/opt/jdk/'):
                continue
            source.seek(int(start))
            at = out.tell()
            size = int(end) - int(start)
            while size > 0:
                chunk = source.read(min(size, 1024 * 1024))
                if not chunk:
                    raise RuntimeError(f'Truncated runtime file: {path}')
                out.write(chunk)
                size -= len(chunk)
            entries.append(f'{{filename:"{path}",start:{at},end:{out.tell()}}}')
        for entry in sorted(bootstrap.glob('CompileServer*.class')):
            at = out.tell()
            out.write(entry.read_bytes())
            entries.append(f'{{filename:"/opt/javabox/{entry.name}",start:{at},end:{out.tell()}}}')
        packed_size = out.tell()
    text = exact_replace(text, f'{manifest[1]}],remote_package_size:{manifest[2]}}}',
                         f'{",".join(entries)}],remote_package_size:{packed_size}}}')
    # The upstream web demo keeps its pthread alive indefinitely. ATO needs native exit status
    # (including System.exit) and synchronous teardown of the Emscripten thread pool on exit.
    if source_build:
        if text.count('var noExitRuntime=false;') != 1:
            raise RuntimeError('Source-built JavaBox must be linked with EXIT_RUNTIME=1')
        # Enforce ordinary bytecode verification for both platform and user classes.
        text = exact_replace(text, 'if(Module["arguments"])arguments_=Module["arguments"];',
                             'arguments_=[...(Module["arguments"]??[]),"-Xverify:all"];')
        # The source port's FileInputStream.available0 seeks on fd 0. ATO Workers
        # have written finite input to MEMFS by the last callback before the
        # JVM launcher starts (preRun or onRuntimeInitialized). Use that file
        # as fd 0 instead of the nonseekable callback device.
        ready = 'Module["onRuntimeInitialized"]?.();'
        text = exact_replace(text, ready, ready +
                             'if(Module["stdin"]&&FS.analyzePath("/ATO/input").exists){'
                             'FS.close(FS.getStream(0));'
                             'if(FS.open("/ATO/input",0).fd!==0)throw Error("Expected ATO stdin at fd 0");}')
    else:
        text = exact_replace(text, 'var noExitRuntime=true;', 'var noExitRuntime=false;')
    # Do not let Emscripten emulate native sockets via browser WebSockets.
    text = exact_replace(text, 'WebSocketConstructor=WebSocket',
                         'throw new Error("Network sockets are disabled by ATO")')
    (work / 'javabox-direct.mjs').write_text(text)
    shutil.copyfile(assets['javabox-direct.wasm'], work / 'javabox-direct.wasm')
    shutil.copyfile(assets['quipu.jar'], work / 'quipu.jar')


def build_apl(archive, javac, jar, work, notices):
    build = work / 'apl-build'
    build.mkdir()
    with tarfile.open(archive, 'r:gz') as source:
        source.extractall(build, filter='data')
    apl = build / f'APL-{APL_REV}'
    classes = build / 'classes'
    classes.mkdir()
    subprocess.run([javac, '--release', '18', '-encoding', 'UTF-8', '-Xmaxerrs', '1000',
                    '-d', str(classes),
                    *(str(path) for path in sorted((apl / 'src' / 'APL').rglob('*.java')))], check=True)
    subprocess.run([jar, '--create', '--file', str(work / 'APL.jar'), '--main-class', 'APL.Main',
                    '--date=2022-01-01T00:00:00Z', '-C', str(classes), '.'], check=True)
    shutil.copyfile(apl / 'LICENSE', notices / 'dzaima-APL-LICENSE.txt')
    shutil.rmtree(build)


def stage(destination, *, source_build=None):
    destination = Path(destination).resolve()
    mode = 'source-build' if source_build is not None else 'demo-comparison'
    old_mapping = destination / 'jvm-provenance.json'
    if old_mapping.is_file() and json.loads(old_mapping.read_text()).get('mode') != mode:
        raise RuntimeError('Use separate stage directories for demo and source-built JavaBox')
    if source_build is not None and not old_mapping.is_file() and any(
            (destination / name).exists() for name in SOURCE_RUNTIME):
        raise RuntimeError('Source-built JavaBox needs a fresh or source-built stage directory')
    runtime = {}
    if source_build is not None:
        source_build = Path(source_build).resolve()
        if source_build == destination:
            raise RuntimeError('Source-built inputs and staging destination must be separate')
        for name, expected in SOURCE_RUNTIME.items():
            target = source_build / name
            if not target.is_file() or digest(target) != expected:
                raise RuntimeError(f'{target} is missing or does not match the reviewed source-build SHA-256')
            runtime[name] = target
    javac = os.environ.get('ATO_JVM_JAVAC', 'javac')
    version = subprocess.run([javac, '-version'], capture_output=True, check=True, text=True).stdout
    if not re.search(r'\bjavac 21\b', version):
        raise RuntimeError(f'JavaBox bootstrap requires JDK 21 javac, got {version.strip()}')
    jar = os.environ.get('ATO_JVM_JAR') or str(Path(shutil.which(javac)).resolve().with_name('jar'))
    cache = Path(os.environ.get('ATO_JVM_CACHE', FRONTEND / '.next' / 'cache' / 'ato-jvm'))
    cache.mkdir(parents=True, exist_ok=True)
    if source_build is None:
        runtime = {name: checked_file(cache, name, *spec) for name, spec in DEMO_RUNTIME.items()}
    assets = {name: checked_file(cache, name, *spec) for name, spec in FILES.items()} | runtime
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination) as temp:
        work = Path(temp)
        bootstrap = work / 'classes'
        bootstrap.mkdir()
        subprocess.run([javac, '--release', '21', '-encoding', 'UTF-8', '-g:none',
                        '-d', str(bootstrap), str(FRONTEND / 'wasm' / 'jvm' / 'CompileServer.java')], check=True)
        write_runtime(assets, work, bootstrap, source_build=source_build is not None)
        shutil.rmtree(bootstrap)
        notices = work / 'notices'
        notices.mkdir()
        notice_specs = NOTICES if source_build is None else NOTICES | SOURCE_NOTICES
        for name, spec in notice_specs.items():
            shutil.copyfile(checked_file(cache, name, *spec), notices / name)
        shutil.copyfile(FRONTEND / 'wasm' / 'jvm' / 'README.md', notices / 'README.md')
        if source_build is not None:
            shutil.copyfile(FRONTEND.parent / 'docs' / 'browser-jvm-source-build.md',
                            notices / 'source-build-report.md')
            for name in ('javabox-recipe.patch', 'unix-dispatcher.patch', 'jmod-target.py'):
                shutil.copyfile(FRONTEND / 'wasm' / 'jvm' / 'source-build' / name, notices / name)
        mapping = {
            'mode': mode,
            'local_only': True,
            'runtime_inputs': {name: digest(path) for name, path in sorted(runtime.items())},
            'staged_runtime': {name: digest(work / name) for name in sorted(runtime)},
        }
        (notices / 'provenance.json').write_text(json.dumps(mapping, indent=2) + '\n')
        with zipfile.ZipFile(assets['quipu.jar']) as archive:
            for name in ('LICENSE_scala-library-2.13.6', 'NOTICE_scala-library-2.13.6'):
                (notices / f'Quipu-{name}.txt').write_bytes(archive.read(name))
        build_apl(assets['apl.tar.gz'], javac, jar, work, notices)
        for notice in sorted(notices.iterdir()):
            notice.rename(work / f'jvm-{notice.name}')
        notices.rmdir()
        for asset in sorted(work.iterdir()):
            print(f'Staged {asset.name} ({asset.stat().st_size} bytes, sha256:{digest(asset)})')
            asset.replace(destination / asset.name)
    return {language: {'worker': 'jvm', 'options': True, 'requiresIsolation': True} for language in ('java', 'quipu', 'apl_dzaima')}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', help='Local experiment asset directory')
    parser.add_argument('--source-build', type=Path, metavar='DIR',
                        help='Use the reviewed local source-built JavaBox trio in DIR, never download demo files')
    args = parser.parse_args()
    stage(args.destination, source_build=args.source_build)
