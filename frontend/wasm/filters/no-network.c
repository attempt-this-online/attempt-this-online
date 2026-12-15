#include <errno.h>
#include <sys/socket.h>

/* Emscripten sockets can proxy to WebSockets; browser filters must not. */
int __wrap_socket(int domain, int type, int protocol) {
    (void)domain;
    (void)type;
    (void)protocol;
    errno = EAFNOSUPPORT;
    return -1;
}
