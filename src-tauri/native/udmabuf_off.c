/*
 * Linux only. Preloaded into WebKit's web process by Kova when the system GStreamer is 1.28.0,
 * 1.28.1 or 1.28.2 (see src/webkit_env.rs).
 *
 * Those versions leak a buffer pool, its thread and its file descriptors for every video that is
 * decoded on the processor and shown through GStreamer's GL upload: the pool's thread holds a
 * reference to the pool, so the pool is never freed. Fixed upstream in 1.28.3. The pool comes
 * from the "udmabuf" upload path, which GStreamer skips when it finds no udmabuf allocator, so
 * this file reports that there is none. GStreamer 1.28.9 offers the same switch as the
 * GST_DISABLE_UDMABUF environment variable.
 *
 * The preload is inherited by every program started after it, so everything that is not WebKit's
 * web process is handed the real answer.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <stddef.h>
#include <string.h>

typedef void *(*allocator_get)(void);

__attribute__((visibility("default"))) void *gst_udmabuf_allocator_get(void)
{
    if (strcmp(program_invocation_short_name, "WebKitWebProcess") == 0)
        return NULL;

    /* Asking the library by name finds the real function, not this one. */
    void *library = dlopen("libgstallocators-1.0.so.0", RTLD_LAZY | RTLD_NOLOAD);
    if (library == NULL)
        return NULL;
    allocator_get real = (allocator_get)dlsym(library, "gst_udmabuf_allocator_get");
    void *allocator = real != NULL ? real() : NULL;
    dlclose(library);
    return allocator;
}
