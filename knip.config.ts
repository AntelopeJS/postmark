import { antelopeKnipConfig } from "@antelopejs/tooling-configs/knip";

export default antelopeKnipConfig({
  ignoreBinaries: ["openssl"],
  ignoreDependencies: ["@types/mocha"],
});
