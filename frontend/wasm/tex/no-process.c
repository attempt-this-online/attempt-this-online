/* SPDX-License-Identifier: 0BSD */
/* Browser builds must never expose TeX or tex4ht's process hooks. */
#include <errno.h>
#include <stdio.h>

int __wrap_system(const char *command) {
    (void) command;
    errno = ENOSYS;
    return -1;
}

FILE *__wrap_popen(const char *command, const char *mode) {
    (void) command;
    (void) mode;
    errno = ENOSYS;
    return NULL;
}
