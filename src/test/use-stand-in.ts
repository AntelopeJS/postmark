import type { EmailClientConfig } from "../implementations/email/client";
import { StandIn } from "./stand-in/server";
import { configureStandIn } from "./target";

export interface Harness {
  api: StandIn;
  configure: (overrides: Partial<EmailClientConfig>) => void;
}

export function useStandIn(): () => Harness {
  let harness: Harness | undefined;

  beforeEach(async () => {
    const api = new StandIn();
    const baseUrl = await api.start();
    configureStandIn(baseUrl);
    harness = {
      api,
      configure: (overrides) => configureStandIn(baseUrl, overrides),
    };
  });

  afterEach(() => harness?.api.stop());

  return () => {
    if (!harness) throw new Error("The stand-in starts before each test");
    return harness;
  };
}
