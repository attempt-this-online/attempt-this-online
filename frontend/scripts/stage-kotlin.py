"""Stage the offline, local-only Kotlin experiment from one pinned external input."""
import os
import runpy
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]


def stage(destination):
    if os.getenv('ATO_WASM_EXPERIMENTAL') != '1':
        raise ValueError('Kotlin binaries are for local testing only')
    layer = os.getenv('ATO_KOTLIN_LAYER')
    legacy = os.getenv('ATO_KOTLIN_LEGACY_ZIP')
    if bool(legacy) == bool(layer):
        raise ValueError('Set exactly one of ATO_KOTLIN_LAYER or ATO_KOTLIN_LEGACY_ZIP')
    recipe = runpy.run_path(str(FRONTEND / 'wasm/jvm-remainder/stage.py'))
    if legacy:
        recipe['stage_legacy'](Path(legacy), Path(destination))
    else:
        recipe['stage'](Path(layer), Path(destination))
    worker = 'kotlin-legacy' if legacy else 'kotlin'
    return {'kotlin': {'worker': worker, 'options': False, 'requiresIsolation': True}}
