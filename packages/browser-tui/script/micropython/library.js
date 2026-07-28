/*
 * Narrow derivative of MicroPython's ports/webassembly/library.js.
 * MicroPython is distributed under the MIT License.
 */

mergeInto(LibraryManager.library, {
    mp_js_stdout: (pointer, length) =>
        Module["stdout"](HEAPU8.slice(pointer, pointer + length)),

    mp_js_stderr: (pointer, length) =>
        Module["stderr"](HEAPU8.slice(pointer, pointer + length)),

    mp_js_ticks_ms__postset: "var MP_JS_EPOCH = Date.now()",

    mp_js_ticks_ms: () => Date.now() - MP_JS_EPOCH,

    mp_js_time_ms: () => Date.now(),

    mp_js_random_u32: () =>
        globalThis.crypto.getRandomValues(new Uint32Array(1))[0],
});
