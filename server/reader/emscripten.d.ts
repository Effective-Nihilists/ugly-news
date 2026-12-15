// @jsquash's codec .d.ts files name this global namespace without referencing the file
// that declares it, which would leave every codec typed as an error. This is the part
// codec-wasm.ts uses.
declare namespace EmscriptenWasm {
  interface ModuleOpts {
    noInitialRun?: boolean;
    instantiateWasm?: (
      imports: WebAssembly.Imports,
      done: (instance: WebAssembly.Instance) => void,
    ) => WebAssembly.Exports;
  }

  interface Module {
    noInitialRun: boolean;
  }

  type ModuleFactory<T extends Module = Module> = (
    moduleOverrides?: ModuleOpts,
  ) => Promise<T>;
}
