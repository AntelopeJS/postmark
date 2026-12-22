import { defineConfig } from "@antelopejs/interface-core/config";

export default defineConfig({
  name: "postmark-test",
  cacheFolder: ".antelope/cache",
  modules: {
    local: {
      source: { type: "local", path: "." },
      config: { serverToken: "each-suite-sets-its-own" },
    },
  },
  test: {
    folder: "dist/test",
  },
});
