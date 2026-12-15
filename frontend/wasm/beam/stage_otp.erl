%% Compile the exact OTP forms exported by Popcorn for its Emscripten VM.
-module(stage_otp).
-export([main/0]).

main() ->
    "29" = erlang:system_info(otp_release),
    [Export, Root] = init:get_plain_arguments(),
    {ok, Z} = file:read_file(Export),
    #{otp_version := <<"29.0.6">>, apps := Apps, modules := Modules} =
        binary_to_term(iolist_to_binary(zstd:decompress(Z))),
    build(Root, Apps, Modules).

build(Root, Apps, Modules) ->
    [write_app(Root, App) || App <- Apps],
    %% Keep at most four compilation jobs in flight: some abstract forms
    %% and compiler passes are large, including Unicode property tables.
    compile_modules(Root, Modules),
    Rel = filename:join(Root, "vm"),
    AppVersions = [{App, proplists:get_value(vsn, Props),
                    case App of kernel -> permanent; stdlib -> permanent; _ -> load end}
                   || {application, App, Props} <- Apps],
    Release = {release, {"ATO", "1"}, {erts, "17.0.6"}, AppVersions},
    ok = file:write_file(Rel ++ ".rel", io_lib:format("~tp.~n", [Release])),
    {ok, _, _} = systools:make_script(Rel, [silent, no_dot_erlang, no_warn_sasl,
        {path, [ebin(Root, App) || {application, App, _} <- Apps]}, {outdir, Root}]),
    {ok, Boot} = file:read_file(Rel ++ ".boot"),
    {script, ID, Commands} = binary_to_term(Boot),
    Packaged = sets:from_list([M || #{module := M} <- Modules]),
    ok = file:write_file(Rel ++ ".boot", term_to_binary({script, ID,
        [patch(C, Packaged) || C <- Commands, element(1, C) =/= preLoaded]})),
    ok = file:delete(Rel ++ ".rel"),
    ok = file:delete(Rel ++ ".script"),
    halt(0).

ebin(Root, App) -> filename:join([Root, "lib", atom_to_list(App), "ebin"]).

write_app(Root, Spec = {application, App, Props}) ->
    Path = filename:join(ebin(Root, App), atom_to_list(App) ++ ".app"),
    ok = filelib:ensure_dir(Path),
    Config = case App of
        kernel ->
            Env = proplists:get_value(env, Props, []),
            {application, App, lists:keystore(env, 1, Props, {env,
                lists:keystore(start_distribution, 1, Env, {start_distribution, false})})};
        _ -> Spec
    end,
    ok = file:write_file(Path, unicode:characters_to_binary(io_lib:format("~tp.~n", [Config]))).

write_module(Root, #{app := App, module := M, forms := Forms, options := Extra, chunks := Chunks}) ->
    {ok, M, Beam} = compile:noenv_forms(adapt(M, Forms), [binary, report_errors, deterministic,
        debug_info, no_docs, {extra_chunks, Chunks} | Extra]),
    ok = file:write_file(filename:join(ebin(Root, App), atom_to_list(M) ++ ".beam"), Beam).

patch({path, Paths}, _) ->
    {path, [case filename:split(P) of
        ["$ROOT", "lib", AppVersion, "ebin"] ->
            [App, _] = string:split(AppVersion, "-"),
            filename:join(["$ROOT", "lib", App, "ebin"]);
        _ -> P
    end || P <- Paths]};
patch({primLoad, Modules}, Packaged) ->
    {primLoad, [M || M <- Modules, sets:is_element(M, Packaged)]};
patch(Command, _) -> Command.

%% Popcorn's interactive JS input queue cannot signal EOF. Substitute a finite
%% MEMFS file beneath the standard OTP reader and keep all OTP I/O protocols.
adapt(prim_tty, Forms) ->
    Stdin = parse_function("ato_stdin_read(N) -> "
        "case get('$ato_stdin') of undefined -> "
        "{ok, Fd} = prim_file:open(\"/ATO/input\", [read, raw, binary]), "
        "put('$ato_stdin', Fd), ato_stdin_read(N); "
        "Fd -> case prim_file:read(Fd, N) of "
        "eof -> prim_file:close(Fd), {error, closed}; Data -> Data end end."),
    {Forms0, [{eof, End}]} = lists:split(length(Forms) - 1, Forms),
    [case Form of
        {function, _, reader, 1, _} -> patch_reader(Form);
        {function, _, reader_read, 2, _} -> patch_reader(Form);
        _ -> Form
    end || Form <- Forms0] ++ [Stdin, {eof, End}];
adapt(_, Forms) -> Forms.

parse_function(Source) ->
    {ok, Tokens, _} = erl_scan:string(Source),
    {ok, Form} = erl_parse:parse_form(Tokens),
    Form.

patch_reader({call, L, {atom, _, tty_select}, [{var,_, 'TTY'}, {var,_, 'ReaderRef'}]}) ->
    %% The finite file is always readable, including once its EOF is reached.
    wasm_branch(L, [{op, L, '!', {call, L, {atom, L, self}, []},
                     {tuple, L, [{atom, L, select}, {var, L, 'TTY'}, {var, L, 'ReaderRef'},
                                 {atom, L, ready_input}]}}, {atom, L, ok}],
                {call, L, {atom, L, tty_select}, [{var, L, 'TTY'}, {var, L, 'ReaderRef'}]});
patch_reader({call, L, {atom, _, read_nif}, [TTY, Ref, N]}) ->
    %% Keep readiness true for the subsequent read request. No data prefetch.
    wasm_branch(L, [{op, L, '!', {call, L, {atom, L, self}, []},
                     {tuple, L, [{atom, L, select}, TTY, Ref, {atom, L, ready_input}]}},
                     {call, L, {atom, L, ato_stdin_read}, [N]}],
                {call, L, {atom, L, read_nif}, [TTY, Ref, N]});
patch_reader(T) when is_tuple(T) -> list_to_tuple(patch_reader(tuple_to_list(T)));
patch_reader([H|T]) -> [patch_reader(H)|patch_reader(T)];
patch_reader(T) -> T.

%% Keep references to both NIF stubs: deleting them prevents load_nif entirely.
wasm_branch(L, Browser, Native) ->
    {'case', L, {call, L, {remote, L, {atom, L, erlang}, {atom, L, system_info}},
                 [{atom, L, system_architecture}]},
     [{clause, L, [{string, L, "wasm32-unknown-emscripten"}], [], Browser},
      {clause, L, [{var, L, '_'}], [], [Native]}]}.

compile_modules(_, []) -> ok;
compile_modules(Root, Modules) ->
    {Batch, Rest} = lists:split(min(4, length(Modules)), Modules),
    Workers = [spawn_monitor(fun() -> write_module(Root, M) end) || M <- Batch],
    [receive
        {'DOWN', Ref, process, Pid, normal} -> ok;
        {'DOWN', Ref, process, Pid, Reason} -> error({otp_compile_failed, Reason})
    end || {Pid, Ref} <- Workers],
    compile_modules(Root, Rest).
