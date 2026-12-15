/* The browser runner has file descriptors but no terminal database or TTY. */
int tgetent(char *buf, const char *term) { return 0; }
int tgetflag(const char *id) { return 0; }
int tgetnum(const char *id) { return -1; }
char *tgetstr(const char *id, char **area) { return 0; }
char *tgoto(const char *cap, int col, int row) { return 0; }
int tputs(const char *str, int lines, int (*put)(int)) { return -1; }
