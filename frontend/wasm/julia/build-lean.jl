using Whisk
@assert VERSION == v"1.12.7"
@assert Base.GIT_VERSION_INFO.commit == "6d172b025e4befc4d274d9fbc9339917a8a86b65"
println(Whisk.build(Whisk.kernel(), only(ARGS); exports = ["whisk_eval", "malloc", "free"],
    trim = :no, compiler = false, project = nothing, jobs = 1))
