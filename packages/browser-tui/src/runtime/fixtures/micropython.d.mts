type MicroPythonFileSystem = {
  mkdir(path: string, mode?: number): void
  readFile(path: string): Uint8Array
  writeFile(path: string, data: Uint8Array, options?: { canOwn?: boolean }): void
  chmod(path: string, mode: number): void
  chdir(path: string): void
}

type MicroPythonModule = {
  FS: MicroPythonFileSystem
  _free(pointer: number): void
  _malloc(bytes: number): number
  _mp_opencode_exec(pointer: number, bytes: number): number
  _mp_opencode_init(pystackWords: number, heapBytes: number): void
  lengthBytesUTF8(value: string): number
  stringToUTF8(value: string, pointer: number, maximumBytes: number): number
}

type MicroPythonModuleOptions = {
  wasmBinary: Uint8Array
  stdout(value: number | Uint8Array): void
  stderr(value: number | Uint8Array): void
}

declare function createMicroPythonModule(options: MicroPythonModuleOptions): Promise<MicroPythonModule>

export default createMicroPythonModule
