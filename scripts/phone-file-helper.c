/* Read one ordinary file through directory descriptors without following links. */
#if !defined(__APPLE__) && !defined(_POSIX_C_SOURCE)
#define _POSIX_C_SOURCE 200809L
#endif
#include <sys/types.h>
#include <sys/stat.h>
#include <fcntl.h>
#include <unistd.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <errno.h>
#include <limits.h>

// Darwin and POSIX expose the same nanosecond timestamps under different names.
#ifdef __APPLE__
#define MODIFIED_AT(s) ((s).st_mtimespec)
#define CHANGED_AT(s) ((s).st_ctimespec)
#else
#define MODIFIED_AT(s) ((s).st_mtim)
#define CHANGED_AT(s) ((s).st_ctim)
#endif

static int component(const char *s) {
  return *s && strcmp(s, ".") && strcmp(s, "..");
}
static int walk_dir(int base, char *parts) {
  char *save = NULL;
  for (char *p = strtok_r(parts, "/", &save); p; p = strtok_r(NULL, "/", &save)) {
    if (!component(p)) return -1;
    int next = openat(base, p, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (next < 0) return -1;
    close(base); base = next;
  }
  return base;
}
static int write_all(const void *buffer, size_t n) {
  const char *p = buffer;
  while (n) { ssize_t done = write(STDOUT_FILENO, p, n); if (done < 0 && errno == EINTR) continue; if (done <= 0) return -1; p += done; n -= (size_t)done; }
  return 0;
}
int main(int argc, char **argv) {
  if ((argc != 5 && argc != 12) || argv[1][0] != '/' || argv[2][0] == '/' || strlen(argv[1]) >= PATH_MAX || strlen(argv[2]) >= PATH_MAX) return 1;
  char *end; errno = 0; unsigned long long dev = strtoull(argv[3], &end, 10); if (errno || *end || !*argv[3]) return 1;
  errno = 0; unsigned long long ino = strtoull(argv[4], &end, 10); if (errno || *end || !*argv[4]) return 1;
  char root[PATH_MAX], relative[PATH_MAX]; strcpy(root, argv[1]); strcpy(relative, argv[2]);
  int dir = open("/", O_RDONLY | O_DIRECTORY | O_CLOEXEC); if (dir < 0) return 1;
  dir = walk_dir(dir, root); if (dir < 0) return 1;
  struct stat st; if (fstat(dir, &st) || (unsigned long long)st.st_dev != dev || (unsigned long long)st.st_ino != ino) return 1;
  char *last = strrchr(relative, '/'); char *name = relative;
  if (last) { *last = '\0'; name = last + 1; dir = walk_dir(dir, relative); if (dir < 0) return 1; }
  if (!component(name)) return 1;
  int fd = openat(dir, name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC); close(dir); if (fd < 0) return 1;
  if (fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_nlink != 1 || st.st_size < 0) { close(fd); return 1; }
  size_t remaining = 2u * 1024u * 1024u;
  if (argc == 12) {
    unsigned long long values[7];
    for (int i=0; i<7; i++) { errno=0; values[i]=strtoull(argv[i+5], &end, 10); if(errno || *end || !*argv[i+5]) { close(fd); return 1; } }
    if (values[1]>524288u || (uint64_t)st.st_size>500u*1024u*1024u || values[0]>(uint64_t)st.st_size ||
        values[2]!=(uint64_t)st.st_dev || values[3]!=(uint64_t)st.st_ino || values[4]!=(uint64_t)st.st_size ||
        values[5]!=(uint64_t)MODIFIED_AT(st).tv_sec*1000000000u+(uint64_t)MODIFIED_AT(st).tv_nsec ||
        values[6]!=(uint64_t)CHANGED_AT(st).tv_sec*1000000000u+(uint64_t)CHANGED_AT(st).tv_nsec || lseek(fd,(off_t)values[0],SEEK_SET)<0) { close(fd); return 1; }
    remaining=(size_t)values[1];
  }
  uint64_t size = (uint64_t)st.st_size; unsigned char header[8];
  for (int i=7; i>=0; i--) { header[i]=(unsigned char)(size & 255); size >>= 8; }
  if (write_all(header, sizeof header)) { close(fd); return 1; }
  char buffer[16384];
  while (remaining) { size_t want=remaining<sizeof buffer?remaining:sizeof buffer; ssize_t got=read(fd,buffer,want); if (got < 0 && errno == EINTR) continue; if (got < 0) { close(fd); return 1; } if (!got) break; if (write_all(buffer,(size_t)got)) { close(fd); return 1; } remaining-=(size_t)got; }
  struct stat after;
  if (fstat(fd, &after) || after.st_ino != st.st_ino || after.st_dev != st.st_dev || after.st_nlink != 1 || after.st_size != st.st_size || MODIFIED_AT(after).tv_sec != MODIFIED_AT(st).tv_sec || MODIFIED_AT(after).tv_nsec != MODIFIED_AT(st).tv_nsec || CHANGED_AT(after).tv_sec != CHANGED_AT(st).tv_sec || CHANGED_AT(after).tv_nsec != CHANGED_AT(st).tv_nsec) { close(fd); return 1; }
  close(fd); return 0;
}
