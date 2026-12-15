"""Stage original kislyuk yq with Pyodide 0.27.7 and the separate WASI jq profile."""
import argparse
import json
from pathlib import Path
import runpy
import shutil
from zipfile import ZipFile


FRONTEND = Path(__file__).resolve().parents[1]
PORT = FRONTEND / 'wasm' / 'yaml'
# Published upstream wheels, including the Pyodide ABI build of PyYAML.
WHEELS = {
    'yq': (
        'https://files.pythonhosted.org/packages/fd/38/cca2b04f284c788ded19a9401e3049fd1f82d0467c1d6bd361915a77c063/yq-4.4.5-py3-none-any.whl',
        '4e8b4e54979b26554c72a7e669009017a7fdd3fb00bbae0b26f82a86636c289f',
    ),
    'argcomplete': (
        'https://files.pythonhosted.org/packages/74/f5/9373290775639cb67a2fce7f629a1c240dce9f12fe927bc32b2736e16dfc/argcomplete-3.6.3-py3-none-any.whl',
        'f5007b3a600ccac5d25bbce33089211dfd49eab4a7718da3f10e3082525a92ce',
    ),
    'tomlkit': (
        'https://files.pythonhosted.org/packages/bd/75/8539d011f6be8e29f339c42e633aae3cb73bffa95dd0f9adec09b9c58e85/tomlkit-0.13.3-py3-none-any.whl',
        'c89c649d79ee40629a9fda55f8ace8c6a1b42deb912b2a8fd8d942ddadb606b0',
    ),
    'xmltodict': (
        'https://files.pythonhosted.org/packages/d6/45/fc303eb433e8a2a271739c98e953728422fa61a3c1f36077a49e395c972e/xmltodict-0.14.2-py2.py3-none-any.whl',
        '20cc7d723ed729276e808f26fb6b3599f786cbc37e06c65e192ba77c40f20aac',
    ),
    'pyyaml': (
        'https://cdn.jsdelivr.net/pyodide/v0.27.7/full/pyyaml-6.0.2-cp312-cp312-pyodide_2024_0_wasm32.whl',
        '444d034ede13ca0a2961a1215838fb7d4cf6fa98ba7fe5e2a09e5063180af2bf',
    ),
}


def stage(destination):
    destination = Path(destination)
    destination.mkdir(parents=True, exist_ok=True)
    fetch = runpy.run_path(str(FRONTEND / 'scripts' / 'stage-wasm.py'))['fetch']
    notices = destination / 'notices'
    notices.mkdir(exist_ok=True)
    for name in ('bridge.py', 'README.md'):
        shutil.copyfile(PORT / name, destination / name)
    # Pyodide's PyYAML wheel statically links this exact LibYAML build.
    libyaml = fetch('https://codeload.github.com/yaml/libyaml/zip/refs/tags/0.2.1',
                    '56070c9d4bf244a8dcc68e04613e5bbce5c8411ed97cdccc1f4b5fb46aebe5a8')
    with ZipFile(libyaml) as source:
        (notices / 'libyaml-License').write_bytes(source.read('libyaml-0.2.1/LICENSE'))
    filenames = []
    for module, (url, sha256) in WHEELS.items():
        wheel = fetch(url, sha256)
        filename = url.rsplit('/', 1)[-1]
        shutil.copyfile(wheel, destination / filename)
        filenames.append(filename)
        with ZipFile(wheel) as source:
            licenses = [name for name in source.namelist()
                        if '.dist-info/' in name and Path(name).name.startswith(('LICENSE', 'NOTICE'))]
            if not licenses:
                raise ValueError(f'No redistribution notices in {filename}')
            for name in licenses:
                (notices / f'{module}-{Path(name).name}').write_bytes(source.read(name))
    (destination / 'wheels.json').write_text(json.dumps(filenames) + '\n')
    return {'yq': {'worker': 'yaml', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', type=Path)
    stage(parser.parse_args().destination)
