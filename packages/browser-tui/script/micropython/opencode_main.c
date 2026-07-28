/*
 * Narrow browser entry points for the OpenCode MicroPython runtime.
 * Derived from MicroPython's ports/webassembly/main.c under the MIT License.
 */

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

#include "py/builtin.h"
#include "py/compile.h"
#include "py/gc.h"
#include "py/mperrno.h"
#include "py/runtime.h"
#include "extmod/vfs.h"
#include "extmod/vfs_posix.h"

#include "emscripten.h"
#include "lexer_dedent.h"

#define CSTACK_SIZE (32 * 1024)
#define OPENCODE_SYSTEM_EXIT (0x100)

EMSCRIPTEN_KEEPALIVE void mp_opencode_init(int pystack_size, int heap_size) {
    mp_cstack_init_with_sp_here(CSTACK_SIZE);

    #if MICROPY_ENABLE_PYSTACK
    mp_obj_t *pystack = (mp_obj_t *)malloc(pystack_size * sizeof(mp_obj_t));
    mp_pystack_init(pystack, pystack + pystack_size);
    #endif

    #if MICROPY_ENABLE_GC
    char *heap = (char *)malloc(heap_size);
    gc_init(heap, heap + heap_size);
    #endif

    mp_init();

    #if MICROPY_VFS_POSIX
    mp_obj_t args[2] = {
        MP_OBJ_TYPE_GET_SLOT(&mp_type_vfs_posix, make_new)(&mp_type_vfs_posix, 0, 0, NULL),
        MP_OBJ_NEW_QSTR(qstr_from_str("/")),
    };
    mp_vfs_mount(2, args, (mp_map_t *)&mp_const_empty_map);
    MP_STATE_VM(vfs_cur) = MP_STATE_VM(vfs_mount_table);
    mp_obj_list_append(mp_sys_path, MP_OBJ_NEW_QSTR(MP_QSTR__slash_lib));
    #endif
}

EMSCRIPTEN_KEEPALIVE int mp_opencode_exec(const char *src, size_t len) {
    nlr_buf_t nlr;
    if (nlr_push(&nlr) == 0) {
        mp_lexer_t *lex = mp_lexer_new_from_str_len_dedent(MP_QSTR__lt_stdin_gt_, src, len, 0);
        qstr source_name = lex->source_name;
        mp_parse_tree_t parse_tree = mp_parse(lex, MP_PARSE_FILE_INPUT);
        mp_obj_t module_fun = mp_compile(&parse_tree, source_name, false);
        mp_call_function_0(module_fun);
        nlr_pop();
        return 0;
    }
    mp_obj_base_t *exception = (mp_obj_base_t *)nlr.ret_val;
    if (mp_obj_is_subclass_fast(MP_OBJ_FROM_PTR(exception->type), MP_OBJ_FROM_PTR(&mp_type_SystemExit))) {
        mp_obj_t value = mp_obj_exception_get_value(MP_OBJ_FROM_PTR(exception));
        mp_int_t status = 0;
        if (value == mp_const_false) {
            status = 0;
        } else if (value == mp_const_true) {
            status = 1;
        } else if (mp_obj_is_int(value)) {
            status = mp_obj_int_get_truncated(value);
        } else if (value != mp_const_none) {
            mp_obj_print_helper(&mp_stderr_print, value, PRINT_STR);
            mp_print_str(&mp_stderr_print, "\n");
            status = 1;
        }
        return OPENCODE_SYSTEM_EXIT | (status & 255);
    }
    mp_obj_print_exception(&mp_stderr_print, MP_OBJ_FROM_PTR(exception));
    return 1;
}

static void gc_scan_func(void *begin, void *end) {
    gc_collect_root((void **)begin, (void **)end - (void **)begin + 1);
}

void gc_collect(void) {
    gc_collect_start();
    emscripten_scan_stack(gc_scan_func);
    emscripten_scan_registers(gc_scan_func);
    gc_collect_end();
}

void nlr_jump_fail(void *val) {
    (void)val;
    while (1) {
    }
}

void MP_NORETURN __fatal_error(const char *msg) {
    (void)msg;
    while (1) {
    }
}

#ifndef NDEBUG
void MP_WEAK __assert_func(const char *file, int line, const char *func, const char *expr) {
    printf("Assertion '%s' failed, at file %s:%d in %s\n", expr, file, line, func);
    __fatal_error("Assertion failed");
}
#endif
