;; Minimal WASI Preview 1 fixture. It has one capability: writing "ok\n" to fd 1.
(module
  (import "wasi_snapshot_preview1" "fd_write"
    (func $fd_write (param i32 i32 i32 i32) (result i32)))

  (memory (export "memory") 1 1)
  (data (i32.const 16) "ok\0a")

  (func (export "_start")
    ;; ciovec { buffer: 16, length: 3 }, followed by the nwritten result.
    (i32.store (i32.const 0) (i32.const 16))
    (i32.store (i32.const 4) (i32.const 3))
    (drop
      (call $fd_write
        (i32.const 1)
        (i32.const 0)
        (i32.const 1)
        (i32.const 8)))))
