// RC.1's package root is a Host stub. In a Web profile DSH binds that name to the exports of
// the /client bundle instead. Give the offline client tests those same components, not mocks.
import assert from "node:assert/strict";

type Factory = (load: (name: string) => object) => object;

type Chunk = { id: string; chunk?: string; factory: Factory };

// Just the Bun runtime plugin API used by this preload, without changing the project's Node globals.
declare const Bun: {
  plugin(options: {
    name: string;
    setup(build: {
      module(id: string, load: () => { loader: "object"; exports: object }): void;
    }): void;
  }): void;
};

const id = "@deepseek-ai/dsh-client-ui-primitives";

const modules = new Map<string, object>([
  ["react", await import("react")],
  ["react/jsx-runtime", await import("react/jsx-runtime")],
  ["react-dom", await import("react-dom")],
  ["@deepseek-ai/dsh-client-store", await import("@deepseek-ai/dsh-client-store")],
]);

const factories = new Map<string, Factory>();

/** Resolve the entry and its relative chunks once, as the Web module loader does. */
function load(name: string): object {
  const cached = modules.get(name);

  if (cached) {
    return cached;
  }

  const factory = factories.get(name);
  assert.ok(factory, `Missing client dependency: ${name}`);
  const exports = factory(load);
  modules.set(name, exports);

  return exports;
}

const loader = {
  load(entry: Chunk) {
    assert.equal(entry.id, id);
    factories.set(entry.chunk ? `./${entry.chunk}` : id, entry.factory);
  },
};

Object.assign(globalThis, { window: { __ModuleLoader__: loader } });

try {
  await import("@deepseek-ai/dsh-client-ui-primitives/client");
} finally {
  Reflect.deleteProperty(globalThis, "window");
}

// Markdown allocates an entity decoder and KaTeX checks standards mode at module initialization.
// Do not leave a browser environment behind: the tests use React's server renderer.
Object.assign(globalThis, { document: { createElement: () => ({}), compatMode: "CSS1Compat" } });

try {
  const exports = load(id);
  Bun.plugin({
    name: "dsh-client-primitives",
    setup: (build) => build.module(id, () => ({ loader: "object", exports })),
  });
} finally {
  Reflect.deleteProperty(globalThis, "document");
}
