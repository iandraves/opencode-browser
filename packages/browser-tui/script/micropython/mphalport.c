/*
 * Narrow derivative of MicroPython's ports/webassembly/mphalport.c.
 * MicroPython is distributed under the MIT License.
 */

#include <stddef.h>
#include <stdint.h>

#include "py/mphal.h"
#include "library.h"

extern void mp_js_stdout(const char *str, size_t len);
extern void mp_js_stderr(const char *str, size_t len);

static void stderr_print_strn(void *env, const char *str, size_t len) {
    (void)env;
    mp_js_stderr(str, len);
}

const mp_print_t mp_stderr_print = {NULL, stderr_print_strn};

mp_uint_t mp_hal_stdout_tx_strn(const char *str, size_t len) {
    mp_js_stdout(str, len);
    return len;
}

void mp_hal_delay_ms(mp_uint_t ms) {
    uint32_t start = mp_hal_ticks_ms();
    while (mp_hal_ticks_ms() - start < ms) {
    }
}

void mp_hal_delay_us(mp_uint_t us) {
    uint32_t start = mp_hal_ticks_us();
    while (mp_hal_ticks_us() - start < us) {
    }
}

mp_uint_t mp_hal_ticks_us(void) {
    return mp_js_ticks_ms() * 1000;
}

mp_uint_t mp_hal_ticks_ms(void) {
    return mp_js_ticks_ms();
}

mp_uint_t mp_hal_ticks_cpu(void) {
    return 0;
}

uint64_t mp_hal_time_ms(void) {
    return (uint64_t)mp_js_time_ms();
}

uint64_t mp_hal_time_ns(void) {
    return mp_hal_time_ms() * 1000000ULL;
}

extern int mp_interrupt_char;

int mp_hal_get_interrupt_char(void) {
    return mp_interrupt_char;
}
