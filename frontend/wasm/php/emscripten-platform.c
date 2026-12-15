#include <grp.h>
#include <limits.h>
#include <unistd.h>
#include <errno.h>
#include <sys/socket.h>

// Emscripten can otherwise tunnel POSIX sockets through WebSocket. ATO's
// Worker must not make network connections on behalf of a PHP program.
int __wrap_socket(int domain, int type, int protocol) {
    (void)domain;
    (void)type;
    (void)protocol;
    errno = EAFNOSUPPORT;
    return -1;
}

// The Wasm libc declares these APIs but Emscripten 3.1.69 lacks definitions.
// PHP's own fallback for the fd:// range check is INT_MAX; opening an
// unavailable descriptor still fails against the runtime fd table.
int getdtablesize(void) { return INT_MAX; }
int initgroups(const char *user, gid_t group) {
    (void)user;
    (void)group;
    errno = ENOSYS;
    return -1;
}
