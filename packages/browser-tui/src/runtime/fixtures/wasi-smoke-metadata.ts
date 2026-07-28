export const wasiSmokeFixture = {
  byteLength: 132,
  sha256: "e8462408c3d4dd487d33d58cce3cf32bcf8b960c34b89fd570660b61b729f012",
  allowedImports: [{ module: "wasi_snapshot_preview1", name: "fd_write", kind: "function" }],
  memory: { initialPages: 1, maximumPages: 1 },
  tables: [],
} as const
