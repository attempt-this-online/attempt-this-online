/* Emscripten's libc declares this API but provides no implementation. */
#include <errno.h>
#include <spawn.h>

int posix_spawnp(pid_t *pid, const char *file,
                 const posix_spawn_file_actions_t *actions,
                 const posix_spawnattr_t *attrs,
                 char *const argv[], char *const envp[]) {
  return ENOSYS;
}
