import { describe, expectTypeOf, it } from "vitest";
import type { ModuleState } from "./contracts";

describe("ModuleState wire contract", () => {
  it("includes the server's cleanup-failure status alongside existing statuses", () => {
    expectTypeOf<ModuleState["status"]>().toEqualTypeOf<"active" | "disabled" | "error" | "failed">();
  });
});
