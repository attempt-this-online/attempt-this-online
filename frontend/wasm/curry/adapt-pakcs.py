# Patch only the PAKCS process orchestration for browser Wasm.
from pathlib import Path


def replace(path, old, new):
    src = path.read_text(encoding='utf-8')
    if src.count(old) != 1:
        raise ValueError(f'Unexpected {path.name}: {old[:80]}')
    path.write_text(src.replace(old, new), encoding='utf-8')


def adapt_frontend(path):
    replace(path / 'src/Curry/Base/Monad.hs', 'import Control.Monad.Identity',
            'import Control.Monad (liftM)\nimport Control.Monad.Identity')
    replace(path / 'src/Curry/Syntax/Utils.hs', 'import Control.Monad.State',
            'import Control.Monad (liftM2, liftM3)\nimport Control.Monad.State')

    replace(path / 'src/Generators/GenAbstractCurry.hs', ', modify, put, when)',
            ', modify, put)\nimport qualified Control.Monad as S (when)')
    warning = path / 'src/Checks/WarnCheck.hs'
    replace(warning, '      csResult = getTyCons\' (qualLookupTypeInfo tc tcEnv)',
            '      orElse (Right cs) _ = Right cs\n'
            '      orElse (Left _) res = res\n'
            '      csResult = getTyCons\' (qualLookupTypeInfo tc tcEnv)')
    warning.write_text(warning.read_text().replace("<|> getTyCons'", "`orElse` getTyCons'"))
    html = path / 'src/Html/CurryHtml.hs'
    replace(html, 'import Data.FileEmbed', 'import qualified Data.ByteString as Embedded')
    css = (path / 'data/currysource.css').read_bytes()
    replace(html, '$(makeRelativeToProject "data/currysource.css" >>= embedFile)',
            'Embedded.pack ' + str(list(css)))
    # CLI communicates the exact output paths without exposing a host filesystem.
    builder = path / 'src/CurryBuilder.hs'
    replace(builder, 'process opts idx m fn deps\n  | optForce opts = compile\n  | otherwise     = smake (tgtDir (interfName fn) : destFiles) deps compile skip',
            'process opts idx m fn deps = do\n'
            '  if optForce opts then compile else smake artifacts deps compile skip\n'
            '  liftIO $ appendFile "/tmp/ato-pakcs-artifacts" (unlines artifacts)')
    replace(builder, '  destFiles = [ gen fn',
            '  artifacts = tgtDir (interfName fn) : destFiles\n  destFiles = [ gen fn')


def adapt_backend(path):
    src = path / 'src'
    (src / 'prologbasics.pl').write_bytes((src / 'swibasics.pl').read_bytes())
    for directive in (':- use_module(library(unix)).', ':- use_module(library(socket)).',
                      ':- swi7 -> true ; use_module(library(readline)).'):
        replace(src / 'prologbasics.pl', directive, '')
    replace(src / 'basics.pl', '''\tappend("rm -rf ",ProgS,RmCmdS),
\tatom_codes(RmCmd,RmCmdS),
\tshellCmd(RmCmd).''', '''\t( exists_directory(NewFile) -> delete_directory_and_contents(NewFile)
        ; exists_file(NewFile) -> delete_file(NewFile)
        ; true ).''')
    replace(src / 'c2p.pl', '''\tappendAtoms(['rm -rf ',MainExprDir],RmdirCmd),
\t(pakcsrc(keepfiles,yes) -> true ; shellCmd(RmdirCmd)).''',
            '''\t(pakcsrc(keepfiles,yes) -> true ; delete_directory_and_contents(MainExprDir)).''')
    replace(path / 'pakcsrc.default', 'bindingoptimization=fast', 'bindingoptimization=no')
    replace(src / 'compiler.pl', '(getConsArity(Name,Arity)\n\t -> Missing=0 % constructors',
            '(getConsArity(Name,_)\n\t -> Missing=0 % constructors')
    compiler = src / 'c2p.pl'
    data = compiler.read_text(encoding='utf-8')
    left = data.index('parseProgram(ProgS,Verbosity,Warnings,Target) :-')
    right = data.index('addImports([],CY,CY).', left)
    compiler.write_text(data[:left] + '''parseProgram(ProgS,Verbosity,Warnings,Target) :-
    getOutDirectory(OutDir),
    atom_codes(Target, TargetCodes), split2words(TargetCodes, TargetWords),
    maplist(atom_codes, Targets, TargetWords),
    (Warnings = no -> Warn = ['-W', none] ; Warn = []),
    (Verbosity < 2 -> Verb = ['--no-verb'] ; Verb = []),
    ((Warnings=yes, pakcsrc(warnoverlapping,no))
      -> Overlap = ['--no-overlap-warn'] ; Overlap = []),
    (pakcsrc(curryextensions,no)
      -> Extensions = ['-XNoFunctionalPatterns', '-XNoAnonFreeVars'] ; Extensions = []),
    getCurryPath(CP), getSysLibPath(SysLibPath),
    append(CP, SysLibPath, ImportPath),
    maplist(atom_concat('-i'), ImportPath, Imports),
    parserOptions(POpts), atom_codes(POpts, POptCodes),
    split2words(POptCodes, ParserWords), maplist(atom_codes, Parser, ParserWords),
    atom_codes(Prog, ProgS), split2dirbase(Prog, _, ProgName),
    append([Targets, ['-o', OutDir, '-D__PAKCS__=306'], Warn, Verb,
            Overlap, Extensions, Imports, Parser, [ProgName]], Args),
    (compileWithCompact([]) -> true
      ; writeLnErr('FlatCurry optimizer subprocesses are unavailable in the browser'), !, fail),
    !,
    (ato_frontend(Args) -> true ; writeLnErr('ERROR occurred during parsing!'), fail).

''' + data[right:], encoding='utf-8')
    (src / 'pakcsversion.pl').write_text('''
:- module(pakcsversion,[compilerVersion/1, compilerMajorVersion/1, compilerMinorVersion/1, compilerRevisionVersion/1, buildVersion/1, buildDate/1, buildDir/1, pkgInstallDir/1, baseVersion/1]).
compilerVersion('PAKCS3.6').
compilerMajorVersion(3).
compilerMinorVersion(6).
compilerRevisionVersion(0).
buildVersion(0).
buildDate('3.6.0 browser port').
buildDir('/opt/pakcs').
pkgInstallDir('').
baseVersion('3.2.0').
'''.lstrip(), encoding='utf-8')
