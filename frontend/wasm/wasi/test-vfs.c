/* Compile with WASI SDK 34.0: clang test-vfs.c cwd.c -o /tmp/test-vfs.wasm */
#include <assert.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

int main(void)
{
    char buf[64];
    assert(getcwd(buf, sizeof buf) && !strcmp(buf, "/ATO/context"));
    int fd = open("data", O_RDWR | O_CREAT | O_EXCL, 0600);
    assert(fd >= 0);
    assert(write(fd, "abc", 3) == 3);
    assert(pread(fd, buf, 2, 1) == 2 && !memcmp(buf, "bc", 2));
    assert(lseek(fd, 0, SEEK_CUR) == 3);
    assert(ftruncate(fd, 1) == 0);
    assert(ftruncate(fd, 3) == 0);
    assert(pread(fd, buf, 3, 0) == 3 && !memcmp(buf, "a\0\0", 3));
    assert(ftruncate(fd, 33 * 1024 * 1024) == -1 && errno == ENOSPC);
    assert(rename("data", "moved") == 0);
    assert(symlink("moved", "reference") == 0);
    assert(readlink("reference", buf, sizeof buf) == 5 && !memcmp(buf, "moved", 5));
    struct stat s;
    assert(stat("reference", &s) == 0 && S_ISREG(s.st_mode) && s.st_size == 3);
    DIR *dir = opendir(".");
    assert(dir);
    int mask = 0;
    struct dirent *entry;
    while ((entry = readdir(dir))) {
        if (!strcmp(entry->d_name, "moved")) mask |= 1;
        if (!strcmp(entry->d_name, "reference")) mask |= 2;
    }
    assert(closedir(dir) == 0 && mask == 3);
    assert(unlink("moved") == 0);
    assert(stat("reference", &s) == -1 && errno == ENOENT);
    assert(pread(fd, buf, 1, 0) == 1 && buf[0] == 'a');
    assert(close(fd) == 0);
    fd = open("result", O_WRONLY | O_CREAT, 0600);
    assert(fd >= 0 && write(fd, "ok", 2) == 2 && close(fd) == 0);
    return 17;
}
