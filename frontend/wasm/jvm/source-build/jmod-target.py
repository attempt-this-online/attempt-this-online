"""Package the built target java.base for jlink with the pinned Temurin JMODs."""
import argparse
import shutil
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZipFile


def build(base_jmod, target_classes, dispatcher_patch, output, jmod):
    output.mkdir(parents=True, exist_ok=True)
    if list(output.iterdir()):
        raise ValueError('JMOD output must be a fresh directory')
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        work = Path(tmp)
        classes = work / 'classes'
        classes.mkdir()
        for source in target_classes.iterdir():
            if source.name.startswith('_'):
                continue  # OpenJDK make bookkeeping, not runtime resources.
            if source.is_dir():
                shutil.copytree(source, classes / source.name)
            else:
                shutil.copyfile(source, classes / source.name)
        shutil.copytree(dispatcher_patch, classes, dirs_exist_ok=True)
        with ZipFile(base_jmod) as archive:
            for name in archive.namelist():
                if name.split('/')[0] in ('conf', 'legal', 'lib') and not name.endswith(
                        ('.dylib', '/jspawnhelper', '/shaders.metallib')):
                    archive.extract(name, work)
        command = [jmod, 'create', '--target-platform', 'macos-amd64',
                   '--module-version', '21.0.10', '--class-path', str(classes),
                   '--date', '2026-01-20T00:00:00Z']
        for flag, name in [('config', 'conf'), ('legal-notices', 'legal'), ('libs', 'lib')]:
            if (work / name).is_dir():
                command.extend(['--' + flag, str(work / name)])
        subprocess.run([*command, output / base_jmod.name], check=True)
    for neighbor in sorted(base_jmod.parent.glob('*.jmod')):
        if neighbor != base_jmod:
            (output / neighbor.name).symlink_to(neighbor.resolve())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('base_jmod', type=Path, help='Pinned Temurin macOS java.base.jmod')
    parser.add_argument('target_classes', type=Path, help='Cross-built jdk/modules/java.base')
    parser.add_argument('dispatcher_patch', type=Path, help='Classes compiled from the Unix dispatcher patch')
    parser.add_argument('output', type=Path, help='Fresh directory for jlink input')
    parser.add_argument('jmod', help='Host JDK 21 jmod executable')
    build(**vars(parser.parse_args()))
