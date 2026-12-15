"""Exercise the shared profile scheduler without compiling any interpreters."""
import os
import runpy
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

STAGER = Path(__file__).with_name('stage-wasm.py')


class StageProfilesTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.temp = root / 'staging'
        self.temp.mkdir()
        self.assets = root / 'wasm/assets'
        self.assets.mkdir(parents=True)
        scripts = root / 'scripts'
        scripts.mkdir()
        for profile in ('ghchost', 'kics'):
            (scripts / f'stage-{profile}.py').touch()
            (self.assets.parent / f'{profile}.js').touch()
        self.catalog = {'haskell': {}, 'curry_kics2': {}}
        self.registry = {}
        self.stage = runpy.run_path(str(STAGER))['stage_optional_profiles']
        self.stage.__globals__.update(FRONTEND=root, ASSETS=self.assets)

    def assert_profile_present(self, name):
        self.assertTrue((self.assets / name / 'index.json').is_file())

    def stage_runtime(self, script, dest):
        if script == 'stage-kics.py':
            self.assertTrue((dest.parent / 'ghchost/index.json').is_file())
            language, worker = 'curry_kics2', 'kics'
        else:
            self.assertEqual(script, 'stage-ghchost.py')
            language, worker = 'haskell', 'ghchost'
        (dest / 'index.json').write_text('{}')
        return {language: {'worker': worker, 'options': False}}

    def test_dependency_can_read_fresh_private_leaf(self):
        self.stage.__globals__['native_stage'] = self.stage_runtime
        with patch.dict(os.environ, {'ATO_WASM_PORTS': 'kics,ghchost'}):
            self.stage(self.temp, self.registry, self.catalog)
        self.assert_profile_present('kics')
        self.assert_profile_present('ghchost')

    def test_dependency_is_required_even_with_old_public_files(self):
        old = self.assets / 'ghchost'
        old.mkdir()
        self.stage_runtime('stage-ghchost.py', old)
        with patch.dict(os.environ, {'ATO_WASM_PORTS': 'kics'}), self.assertRaisesRegex(ValueError, 'requires'):
            self.stage(self.temp, self.registry, self.catalog)

    def test_failure_does_not_replace_old_public_assets(self):
        old = self.assets / 'ghchost'
        old.mkdir()
        (old / 'index.json').write_text('old')

        def fail_kics(script, dest):
            self.stage_runtime(script, dest)
            if script == 'stage-kics.py':
                raise RuntimeError('failed')
            return {'haskell': {'worker': 'ghchost', 'options': False}}

        self.stage.__globals__['native_stage'] = fail_kics
        with patch.dict(os.environ, {'ATO_WASM_PORTS': 'kics,ghchost'}), self.assertRaisesRegex(RuntimeError, 'failed'):
            self.stage(self.temp, self.registry, self.catalog)
        self.assertEqual((old / 'index.json').read_text(), 'old')
        self.assertFalse((self.assets / 'kics').exists())

    def test_ktye_requires_explicit_opt_in_before_loading_stager(self):
        (self.temp.parent / 'scripts/stage-ktye.py').touch()
        with patch.dict(os.environ, {'ATO_WASM_PORTS': 'ktye', 'ATO_WASM_EXPERIMENTAL': '0'}):
            with self.assertRaisesRegex(ValueError, 'Ktye.*experimental'):
                self.stage(self.temp, self.registry, self.catalog)
        self.assertEqual(self.registry, {})
        self.assertFalse((self.temp / 'ktye').exists())

    def test_held_profile_requires_an_exact_private_checkout_marker(self):
        root = self.temp.parent / 'checkout'
        frontend = root / 'frontend'
        (frontend / 'scripts').mkdir(parents=True)
        (frontend / 'scripts/stage-legacymes.py').touch()
        worker = self.assets.parent / 'legacymes-funky2.js'
        worker.touch()
        self.catalog['funky2'] = {}
        self.stage.__globals__['FRONTEND'] = frontend

        def stage_funky(script, destination):
            self.assertEqual(script, 'stage-legacymes.py')
            self.assertFalse(destination.is_relative_to(root))
            bundle = destination / 'funky2'
            bundle.mkdir(parents=True)
            (bundle / 'PRIVATE-NO-REDISTRIBUTION.md').write_text('private')
            return {'funky2': {'worker': 'legacymes-funky2', 'options': True}}

        self.stage.__globals__['native_stage'] = stage_funky
        with patch.dict(os.environ, {'ATO_WASM_PORTS': 'legacymes', 'ATO_WASM_EXPERIMENTAL': '1',
                                     'ATO_PRIVATE_BUILD_ROOT': str(root)}):
            with self.assertRaisesRegex(ValueError, 'marked private checkout'):
                self.stage(self.temp, self.registry, self.catalog)
            self.assertEqual(self.registry, {})
            self.assertFalse((self.temp / 'legacymes').exists())
            (root / '.ato-private-build').write_text('ATO private build; do not deploy\n')
            self.stage(self.temp, self.registry, self.catalog)
        self.assertEqual(self.registry, {'funky2': {'worker': 'legacymes-funky2', 'options': True}})
        self.assertTrue((self.assets / 'legacymes/funky2/PRIVATE-NO-REDISTRIBUTION.md').is_file())

    def test_chapel_requires_marked_private_checkout_before_staging(self):
        root = self.temp.parent / 'checkout'
        frontend = root / 'frontend'
        (frontend / 'scripts').mkdir(parents=True)
        (frontend / 'scripts/stage-chapel-private.py').touch()
        entry = {'chapel': {'worker': 'chapel-private', 'options': False, 'requiresIsolation': True}}
        self.catalog['chapel'] = {}
        (self.assets.parent / 'chapel-private.js').touch()

        def chapel(script, dest):
            self.assertEqual(script, 'stage-chapel-private.py')
            (dest / 'compiler').mkdir()
            (dest / 'compiler/package.js').write_bytes(b'private')
            return entry

        self.stage.__globals__.update(FRONTEND=frontend, native_stage=chapel)
        with patch.dict(os.environ, {'ATO_WASM_PORTS': 'chapel-private', 'ATO_WASM_EXPERIMENTAL': '1',
                                     'ATO_PRIVATE_BUILD_ROOT': str(root)}, clear=True):
            with self.assertRaisesRegex(ValueError, 'marked private checkout'):
                self.stage(self.temp, self.registry, self.catalog)
            self.assertEqual(self.registry, {})
            self.assertFalse((self.temp / 'chapel-private').exists())
            (root / '.ato-private-build').write_text('ATO private build; do not deploy\n')
            self.stage(self.temp, self.registry, self.catalog)
        self.assertEqual(self.registry, entry)
        self.assertTrue((self.assets / 'chapel-private/compiler/package.js').is_file())

    def test_chapel_is_never_staged_by_default_and_stale_generated_files_are_removed(self):
        (self.temp.parent / 'scripts/stage-chapel-private.py').touch()
        stale = self.assets / 'chapel-private/compiler'
        stale.mkdir(parents=True)
        for name in ('package.js', 'emit-gate.data', 'emit-gate.wasm'):
            (stale / name).write_bytes(b'stale private asset')
        retained = self.assets.parent / 'chapel-private.js'
        retained.write_bytes(b'bootstrap source')
        self.stage.__globals__['native_stage'] = lambda *_: self.fail('unexpected Chapel staging')
        with patch.dict(os.environ, {'ATO_WASM_EXPERIMENTAL': '1', 'ATO_CHAPEL_LOCAL_USE': '1'}, clear=True):
            self.stage(self.temp, self.registry, self.catalog)
        self.assertFalse(stale.parent.exists())
        self.assertEqual(self.registry, {})
        self.assertEqual(retained.read_bytes(), b'bootstrap source')

    def test_scala3_js_assets_require_a_private_build(self):
        (self.temp.parent / 'scripts/stage-scala3-js.py').touch()
        with patch.dict(os.environ, {'ATO_WASM_PORTS': 'scala3-js', 'ATO_WASM_EXPERIMENTAL': '0'}):
            with self.assertRaisesRegex(ValueError, 'Scala.js asset staging is local-only'):
                self.stage(self.temp, self.registry, self.catalog)
        self.assertEqual(self.registry, {})
        self.assertFalse((self.temp / 'scala3-js').exists())

    def test_scala3_js_stages_existing_catalog_id(self):
        (self.temp.parent / 'scripts/stage-scala3-js.py').touch()
        (self.assets.parent / 'scala3-js.js').touch()
        self.catalog['scala3'] = {}
        def stage_scala(script, dest):
            self.assertEqual(script, 'stage-scala3-js.py')
            (dest / 'index.json').write_text('{}')
            return {'scala3': {'worker': 'scala3-js', 'options': False}}

        self.stage.__globals__['native_stage'] = stage_scala
        with patch.dict(os.environ, {'ATO_WASM_PORTS': 'scala3-js', 'ATO_WASM_EXPERIMENTAL': '1'}):
            self.stage(self.temp, self.registry, self.catalog)
        self.assert_profile_present('scala3-js')
        self.assertEqual(self.registry, {'scala3': {'worker': 'scala3-js', 'options': False}})

    def test_ktye_is_removed_from_an_unselected_export(self):
        (self.temp.parent / 'scripts/stage-ktye.py').touch()
        stale = self.assets / 'ktye'
        stale.mkdir()
        (stale / 'k.wasm').touch()
        with patch.dict(os.environ, {'ATO_WASM_PORTS': '', 'ATO_WASM_EXPERIMENTAL': '1'}):
            self.stage(self.temp, self.registry, self.catalog)
        self.assertFalse(stale.exists())
        self.assertEqual(self.registry, {})

    def test_ktye_rejects_unverified_assets_without_writing(self):
        ktye = runpy.run_path(str(STAGER.with_name('stage-ktye.py')))['stage']
        with tempfile.TemporaryDirectory() as tmp:
            unverified = Path(tmp)
            (unverified / 'k.js').write_bytes(b'x' * 61997)
            dest = self.temp / 'ktye'
            dest.mkdir()
            with patch.dict(os.environ, {'ATO_WASM_EXPERIMENTAL': '1', 'ATO_KTYE_BUILD': tmp}):
                with self.assertRaisesRegex(ValueError, 'checksum/size mismatch: k.js'):
                    ktye(dest)
            self.assertEqual(list(dest.iterdir()), [])


    def test_failure_after_native_stage_preserves_previous_export(self):
        root = self.temp.parent
        (root / 'frontend').mkdir()
        (root / 'languages.json').write_text('{}')
        registry = root / 'registry.json'
        registry.write_text('old registry')
        bf = self.assets / 'native-brainfuck.wasm'
        bf.write_bytes(b'old brainfuck')
        lua = self.assets / 'native-lua'
        lua.mkdir()
        (lua / 'lua.js').write_bytes(b'old lua')

        def build(script, dest):
            self.assertEqual(script, 'stage-native.py')
            (dest / bf.name).write_bytes(b'new brainfuck')
            return {'brainfuck': {'worker': 'native-brainfuck', 'options': False}}

        main = self.stage.__globals__['main']
        main.__globals__.update(FRONTEND=root / 'frontend', REGISTRY=registry, native_stage=build)
        with patch.dict(os.environ, {'ATO_WASM_PYTHON': '0', 'ATO_WASM_PORTS': 'missing',
                                     'ATO_WASM_NATIVE': '1', 'ATO_WASM_LUA': '0'}):
            with self.assertRaisesRegex(ValueError, 'Unknown ATO_WASM_PORTS'):
                main()
            self.assertEqual(bf.read_bytes(), b'old brainfuck')
            self.assertEqual((lua / 'lua.js').read_bytes(), b'old lua')
            self.assertEqual(registry.read_text(), 'old registry')
            with patch.dict(os.environ, {'ATO_WASM_PORTS': ''}):
                main()
            self.assertEqual(bf.read_bytes(), b'new brainfuck')
            self.assertFalse(lua.exists())

    def test_legacy_kotlin_requires_explicit_single_pinned_input(self):
        stage = runpy.run_path(str(STAGER.with_name('stage-kotlin.py')))['stage']
        archive = self.temp / 'compiler.zip'
        archive.write_bytes(b'wrong')
        dest = self.temp / 'kotlin'
        dest.mkdir()
        settings = {'ATO_KOTLIN_LAYER': '', 'ATO_KOTLIN_LEGACY_ZIP': str(archive),
                    'ATO_WASM_EXPERIMENTAL': '0'}
        with patch.dict(os.environ, settings), self.assertRaisesRegex(ValueError, 'local testing'):
            stage(dest)
        settings['ATO_WASM_EXPERIMENTAL'] = '1'
        with patch.dict(os.environ, settings), self.assertRaisesRegex(ValueError, 'ZIP SHA-256'):
            stage(dest)
        settings['ATO_KOTLIN_LAYER'] = str(archive)
        with patch.dict(os.environ, settings), self.assertRaisesRegex(ValueError, 'exactly one'):
            stage(dest)
        self.assertEqual(list(dest.iterdir()), [])

    def test_external_pyodide_cache_requires_matching_digest(self):
        with patch.dict(os.environ, {'ATO_PYODIDE_CACHE': str(self.temp)}):
            fetch = runpy.run_path(str(STAGER))['fetch']
        digest = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
        cached = self.temp / digest
        cached.touch()
        with patch('subprocess.run', side_effect=RuntimeError('cache miss')):
            self.assertEqual(fetch('https://example.org/archive', digest), cached)
            cached.write_bytes(b'invalid')
            with self.assertRaisesRegex(RuntimeError, 'cache miss'):
                fetch('https://example.org/archive', digest)

    def test_python_free_stage_removes_stale_pyodide_without_fetching(self):
        main = runpy.run_path(str(STAGER))['main']
        root = self.temp.parent
        frontend = root / 'frontend'
        frontend.mkdir()
        (root / 'languages.json').write_text('{}')
        registry = root / 'registry.json'
        main.__globals__.update(FRONTEND=frontend, ASSETS=self.assets, REGISTRY=registry,
                                fetch=lambda *_: self.fail('unexpected Python download'))
        stale = self.assets / 'pyodide-0.27.7'
        stale.mkdir()
        (stale / 'private.tar').touch()
        with patch.dict(os.environ, {'ATO_WASM_PYTHON': '0', 'ATO_WASM_PORTS': '',
                                     'ATO_WASM_NATIVE': '0', 'ATO_WASM_LUA': '0'}):
            main()
        self.assertFalse(stale.exists())
        self.assertEqual(registry.read_text(), '{}\n')

    def test_python_assets_required_by_aheui_and_yaml(self):
        enabled = self.stage.__globals__['python_enabled']
        for profile in ('aheui', 'yaml'):
            with patch.dict(os.environ, {'ATO_WASM_PYTHON': '0', 'ATO_WASM_PORTS': profile}):
                with self.assertRaisesRegex(ValueError, 'require the Pyodide assets'):
                    enabled()

    def test_asset_root_rejects_unmanaged_private_files_and_symlinks(self):
        validate = self.stage.__globals__['validate_asset_root']
        (self.assets / 'ghchost').mkdir()
        validate()
        manual = self.assets / 'manual-private'
        manual.mkdir()
        with self.assertRaisesRegex(ValueError, 'manual-private'):
            validate()
        manual.rmdir()
        (self.assets / 'kics').symlink_to(self.assets / 'ghchost', target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'kics'):
            validate()

    def test_compiler_inputs_must_come_from_outside_checkout(self):
        for profile in ('gcc', 'gxx', 'objc', 'fortran'):
            with self.subTest(profile=profile), tempfile.TemporaryDirectory() as external:
                root = runpy.run_path(str(STAGER.with_name(f'stage-{profile}.py')))['prebuilt_root']
                inputs = Path(external) / profile
                inputs.mkdir()
                with patch.dict(os.environ, {'ATO_WASM_PREBUILT_ROOT': ''}):
                    with self.assertRaisesRegex(ValueError, 'ATO_WASM_PREBUILT_ROOT'):
                        root()
                with patch.dict(os.environ, {'ATO_WASM_PREBUILT_ROOT': external}):
                    self.assertEqual(root(), inputs.resolve())
                inputs.rmdir()
                inputs.symlink_to(STAGER.parent, target_is_directory=True)
                with patch.dict(os.environ, {'ATO_WASM_PREBUILT_ROOT': external}):
                    with self.assertRaisesRegex(ValueError, 'outside the checkout'):
                        root()


if __name__ == '__main__':
    unittest.main()
