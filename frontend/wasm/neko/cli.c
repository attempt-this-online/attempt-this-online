/* Browser entry point for the original generated nekoc and Neko CLI. */
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int ato_nekoc_main(int argc, char **argv);
int ato_neko_main(int argc, char **argv);

static jmp_buf exit_target;
static int exit_status;

_Noreturn void ato_neko_exit(int status) {
    exit_status = status;
    longjmp(exit_target, 1);
}

int ato_neko_run(int compile, int argc, char *packed) {
    char **argv = calloc((size_t)argc + 2, sizeof(*argv));
    if (!argv) return 1;
    argv[0] = compile ? "nekoc" : "neko";
    for (int i = 0; i < argc; ++i) {
        argv[i + 1] = packed;
        packed += strlen(packed) + 1;
    }
    if (setjmp(exit_target) == 0) {
        exit_status = compile ? ato_nekoc_main(argc + 1, argv) : ato_neko_main(argc + 1, argv);
    }
    fflush(NULL);
    free(argv);
    return exit_status;
}
