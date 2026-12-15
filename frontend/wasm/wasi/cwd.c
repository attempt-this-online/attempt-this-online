/* Establish the ATO runner directory before the upstream main(). */
#include <stdlib.h>
#include <unistd.h>

__attribute__((constructor)) static void set_runner_directory(void)
{
    const char *dir = getenv("PWD");
    if (dir && chdir(dir) != 0)
        _Exit(125);
}
