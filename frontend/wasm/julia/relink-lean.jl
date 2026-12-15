using Whisk
@assert VERSION == v"1.12.7"
objects_dir, ordered_list, runtime_dir, target = ARGS
objects = [joinpath(objects_dir, name) for name in readlines(ordered_list)]
Whisk.index_runtime(runtime_dir)
println(Whisk.link(objects, target, Whisk.Runtime(VERSION, runtime_dir);
    exports = ["whisk_eval", "malloc", "free"], interpreter = true, compiler = false))
