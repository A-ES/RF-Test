import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST, stripControlAndNewlines } from "./route";
import { resetRateLimit } from "@/app/lib/rate-limit";

const h = vi.hoisted(() => {
  return {
    getSession: vi.fn(),
  };
});

vi.mock("@/app/lib/session", () => ({
  getSession: h.getSession,
}));

function postRequest(body: unknown, headers: Record<string, string> = {}): Request {
  const serialized = typeof body === "string" ? body : JSON.stringify(body);
  return new Request("http://localhost/api/telemetry/errors", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-forwarded-for": "10.0.0.1",
      ...headers,
    },
    body: serialized,
  });
}

describe("SEC-04: Telemetry errors endpoint security", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimit();
    h.getSession.mockResolvedValue(null);
  });

  it("strips control characters, ANSI codes, and newlines to prevent log injection", () => {
    const malicious = "Error occurred\r\n[CRITICAL] Admin credentials leaked\x1B[31m\x00";
    const cleaned = stripControlAndNewlines(malicious);
    expect(cleaned).not.toContain("\r");
    expect(cleaned).not.toContain("\n");
    expect(cleaned).not.toContain("\x1B");
    expect(cleaned).not.toContain("\x00");
    expect(cleaned).toBe("Error occurred [CRITICAL] Admin credentials leaked");
  });

  it("rejects payloads exceeding the 10KB cap with 413", async () => {
    const oversized = {
      message: "x".repeat(11 * 1024),
    };
    const res = await POST(postRequest(oversized));
    expect(res.status).toBe(413);
  });

  it("validates payload against schema and returns 400 for invalid data", async () => {
    const invalid = {
      // message is missing
      stack: "some stack",
    };
    const res = await POST(postRequest(invalid));
    expect(res.status).toBe(400);
  });

  it("enforces strict rate limiting on unauthenticated requests", async () => {
    h.getSession.mockResolvedValue(null);
    const validBody = { message: "Script error", url: "https://app.rf.com/page" };

    for (let i = 0; i < 10; i++) {
      const res = await POST(postRequest(validBody));
      expect(res.status).toBe(200);
    }

    const rateLimitedRes = await POST(postRequest(validBody));
    expect(rateLimitedRes.status).toBe(429);
  });

  it("permits authenticated sessions without hitting anonymous rate limits", async () => {
    h.getSession.mockResolvedValue({
      userId: "usr_1",
      organizationId: "org_1",
      email: "user@test.com",
    });

    const validBody = { message: "Authenticated error report" };
    for (let i = 0; i < 15; i++) {
      const res = await POST(postRequest(validBody));
      expect(res.status).toBe(200);
    }
  });
});

