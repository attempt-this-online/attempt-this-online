// No quickjs-libc: the embedded engine has no OS process, module, or network APIs.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "quickjs.h"
#include "sources.h"

static char *read_file(const char *path, size_t *size) {
    FILE *file = fopen(path, "rb");
    if (!file) return NULL;
    char *result = NULL;
    if (!fseek(file, 0, SEEK_END)) {
        long length = ftell(file);
        if (length >= 0 && !fseek(file, 0, SEEK_SET)) {
            *size = (size_t)length;
            result = malloc(*size + 1);
            if (result && fread(result, 1, *size, file) == *size) {
                result[*size] = 0;
            } else {
                free(result);
                result = NULL;
            }
        }
    }
    fclose(file);
    return result;
}

static const char *initial_paths[] = {
    "/ATO/code", "/ATO/input", "/ATO/options", "/ATO/arguments", "/request.json",
};

static JSValue read_initial(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    uint32_t index;
    if (!argc || JS_ToUint32(ctx, &index, argv[0])) return JS_EXCEPTION;
    if (index >= sizeof(initial_paths) / sizeof(*initial_paths)) {
        return JS_ThrowRangeError(ctx, "Invalid initial file index");
    }
    size_t size;
    char *bytes = read_file(initial_paths[index], &size);
    if (!bytes) return JS_ThrowInternalError(ctx, "Could not read initial file");
    JSValue result = JS_NewArrayBufferCopy(ctx, (uint8_t *)bytes, size);
    free(bytes);
    return result;
}

static JSValue write_stream(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    if (argc != 2) return JS_ThrowTypeError(ctx, "Expected a stream number and text");
    int stream;
    if (JS_ToInt32(ctx, &stream, argv[0])) return JS_EXCEPTION;
    if (stream != 1 && stream != 2) return JS_ThrowRangeError(ctx, "Invalid stream number");
    size_t size;
    const char *text = JS_ToCStringLen(ctx, &size, argv[1]);
    if (!text) return JS_EXCEPTION;
    // JS_ToCStringLen is UTF-8 for well-formed strings; the JS adapter normalizes lone surrogates.
    fwrite(text, 1, size, stream == 1 ? stdout : stderr);
    JS_FreeCString(ctx, text);
    return JS_UNDEFINED;
}

static JSModuleDef *load_module(JSContext *ctx, const char *name, void *opaque) {
    for (size_t i = 0; i < sizeof(modules) / sizeof(*modules); ++i) {
        if (strcmp(name, modules[i].name)) continue;
        const char *source = modules[i].source;
        JSValue result = JS_Eval(ctx, source, strlen(source), name,
                                JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
        if (JS_IsException(result)) return NULL;
        JSModuleDef *module = JS_VALUE_GET_PTR(result);
        JS_FreeValue(ctx, result);
        return module;
    }
    JS_ThrowReferenceError(ctx, "No bundled module '%s'", name);
    return NULL;
}

static void print_error(JSContext *ctx, JSValueConst err) {
    const char *message = JS_ToCString(ctx, err);
    fprintf(stderr, "%s\n", message ? message : "JavaScript runtime error");
    JS_FreeCString(ctx, message);
    JSValue stack = JS_GetPropertyStr(ctx, err, "stack");
    if (!JS_IsUndefined(stack) && !JS_IsException(stack)) {
        const char *frames = JS_ToCString(ctx, stack);
        if (frames) fputs(frames, stderr);
        JS_FreeCString(ctx, frames);
    }
    JS_FreeValue(ctx, stack);
}

static int handle_error(JSContext *ctx, JSValueConst error) {
    JSValue global = JS_GetGlobalObject(ctx);
    JSValue signal = JS_GetPropertyStr(ctx, global, "__atoExit");
    int intentional_exit = JS_IsObject(signal) && JS_StrictEq(ctx, signal, error);
    JS_FreeValue(ctx, signal);
    JS_FreeValue(ctx, global);
    if (!intentional_exit) print_error(ctx, error);
    return !intentional_exit;
}

static int evaluate(JSContext *ctx, const char *source, const char *name, int flags) {
    JSValue result = JS_Eval(ctx, source, strlen(source), name, flags);
    int status = 0;
    if (JS_IsException(result)) {
        JSValue error = JS_GetException(ctx);
        status = handle_error(ctx, error);
        JS_FreeValue(ctx, error);
    } else if (flags == JS_EVAL_TYPE_MODULE) {
        // Both CLIs are synchronous; a pending module is not a supported successful run.
        JSPromiseStateEnum state = JS_PromiseState(ctx, result);
        if (state == JS_PROMISE_REJECTED) {
            JSValue error = JS_PromiseResult(ctx, result);
            status = handle_error(ctx, error);
            JS_FreeValue(ctx, error);
        } else if (state == JS_PROMISE_PENDING) {
            fputs("Unexpected asynchronous module execution\n", stderr);
            status = 1;
        }
    }
    JS_FreeValue(ctx, result);
    return status;
}

int main(int argc, char **argv) {
    setvbuf(stdout, NULL, _IONBF, 0);
    setvbuf(stderr, NULL, _IONBF, 0);
    if (argc != 2 || (strcmp(argv[1], "knight") && strcmp(argv[1], "k_ok"))) return 1;
    int is_knight = strcmp(argv[1], "knight") == 0;
    JSRuntime *rt = JS_NewRuntime();
    if (!rt) return 1;
    JS_SetMemoryLimit(rt, 128 * 1024 * 1024);
    JS_SetMaxStackSize(rt, 512 * 1024);
    JSContext *ctx = JS_NewContext(rt);
    if (!ctx) {
        JS_FreeRuntime(rt);
        return 1;
    }
    JS_SetModuleLoaderFunc(rt, NULL, load_module, NULL);
    JSValue global = JS_GetGlobalObject(ctx);
    JS_SetPropertyStr(ctx, global, "__atoRead", JS_NewCFunction(ctx, read_initial, "read", 1));
    JS_SetPropertyStr(ctx, global, "__atoWrite", JS_NewCFunction(ctx, write_stream, "write", 2));
    JS_FreeValue(ctx, global);
    int status = evaluate(ctx, shim_source, "<ATO browser adapter>", JS_EVAL_TYPE_GLOBAL);
    if (!status) {
        status = is_knight ? evaluate(ctx, knight_cli, "/opt/knight/knight", JS_EVAL_TYPE_MODULE)
                           : evaluate(ctx, ok_cli, "/opt/ok/repl.js", JS_EVAL_TYPE_GLOBAL);
    }
    if (!status) {
        global = JS_GetGlobalObject(ctx);
        JSValue exit_status = JS_GetPropertyStr(ctx, global, "__atoStatus");
        if (JS_ToInt32(ctx, &status, exit_status)) status = 1;
        JS_FreeValue(ctx, exit_status);
        JS_FreeValue(ctx, global);
    }
    JS_FreeContext(ctx);
    JS_FreeRuntime(rt);
    return status & 255;
}
