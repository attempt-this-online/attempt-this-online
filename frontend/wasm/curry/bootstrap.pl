% runcurry's PAKCS invocation, with byte-preserving argv transfer instead of sh.
:- set_prolog_flag(double_quotes, codes).
:- ensure_loaded('/opt/pakcs/src/c2p.pl').

ato_main :-
    set_prolog_flag(encoding, utf8),
    current_prolog_flag(argv, All),
    append(Options, ['--'|ProgramArguments], All), !,
    processDArgs(Options, Props, CurryArgs),
    readRcFile(Props),
    checkAndSetTmpDir,
    pakcsrc(defaultparams, Defaults),
    atom_codes(Defaults, Codes),
    split2words(Codes, DefaultWords),
    maplist(atom_codes, DefaultArgs, DefaultWords),
    processArgs(no, DefaultArgs),
    processArgs(no, ['--nocolor', ':set', v0, ':set', parser, '-Wnone', ':set', '-time'|CurryArgs]),
    processReplCmd("load", ["/ATO/code.curry"]),
    exitCode(LoadStatus),
    (LoadStatus = 0 -> true ; halt(LoadStatus)),
    retract(rtArgs(_)), asserta(rtArgs(ProgramArguments)),
    processReplCmd("eval", ["main"]),
    exitCode(Status), halt(Status).
ato_main :- halt(1).

% A synchronous mailbox to one fixed Wasm frontend, never a shell or JS eval.
ato_frontend(Args) :-
    setup_call_cleanup(open('/tmp/ato-frontend-args', write, S, [encoding(utf8)]),
                       ato_write_args(S, Args), close(S)),
    js_run_script('ato-pakcs-frontend'),
    setup_call_cleanup(open('/tmp/ato-frontend-status', read, R),
                       read_term(R, Status, []), close(R)),
    Status = 0.

ato_write_args(_, []).
ato_write_args(S, [Arg|Args]) :-
    format(S, '~a~c', [Arg, 0]),
    ato_write_args(S, Args).
