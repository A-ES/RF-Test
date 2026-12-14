import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { trackEvent } from "./analytics";

describe("SEC-26: analytics client-side logging security", () => {
  const originalEnv = process.env.NODE_ENV;
  let consoleSpy: any;

  beforeEach(() => {
    (globalThis as any).window = {
      dispatchEvent: vi.fn(),
    };
    (globalThis as any).CustomEvent = class {
      detail: any;
      constructor(type: string, opts?: any) {
        this.detail = opts?.detail;
      }
    };
    consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    delete (globalThis as any).window;
    delete (globalThis as any).CustomEvent;
    process.env.NODE_ENV = originalEnv;
    vi.restoreAllMocks();
  });

  it("does not log payload or userId to client console in production", () => {
    process.env.NODE_ENV = "production";
    trackEvent(
      "insight_viewed",
      { sensitiveToken: "secret_123", secretData: "confidential" },
      { organizationId: "org_1", userId: "user_secret_id" },
    );

    // In production, nothing should be logged to client console
    expect(consoleSpy).not.toHaveBeenCalled();
  });

  it("only logs event name in development and never prints payload or internal IDs", () => {
    process.env.NODE_ENV = "development";
    trackEvent(
      "insight_viewed",
      { sensitiveToken: "secret_123" },
      { organizationId: "org_1", userId: "user_secret_id" },
    );

    expect(consoleSpy).toHaveBeenCalledWith("[ANALYTICS] insight_viewed");
    const args = consoleSpy.mock.calls[0];
    expect(args.length).toBe(1);
    expect(args[0]).not.toContain("user_secret_id");
    expect(args[0]).not.toContain("secret_123");
  });
});
