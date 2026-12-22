import { defineConfig } from "@antelopejs/interface-core/config";

export default defineConfig({
  name: "postmark-playground",
  logging: {
    channelFilter: {
      "*": "INFO",
    },
  },
  modules: {
    postmark: {
      source: {
        type: "local",
        path: "..",
        installCommand: ["pnpm install", "npx tsc"],
      },
      config: {
        serverToken: "",
      },
    },
    playground: {
      source: {
        type: "local",
        path: ".",
        installCommand: ["pnpm install", "npx tsc"],
      },
    },
  },
  envOverrides: {
    POSTMARK_SERVER_TOKEN: "modules.postmark.config.serverToken",
  },
});
