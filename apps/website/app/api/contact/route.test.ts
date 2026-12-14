import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST, resetContactRateLimits } from "./route";

vi.mock("nodemailer", () => ({
  default: {
    createTransport: vi.fn(() => ({
      sendMail: vi.fn(async () => ({ messageId: "mock_msg_123" })),
    })),
  },
}));

function postRequest(body: unknown, ip = "1.2.3.4"): Request {
  return new Request("http://localhost/api/contact", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-forwarded-for": ip,
    },
    body: JSON.stringify(body),
  });
}

describe("SEC-15: Website contact endpoint security", () => {
  beforeEach(() => {
    resetContactRateLimits();
    process.env.GMAIL_APP_PASSWORD = "mock_password";
  });

  it("rejects line breaks in name and email to prevent header injection", async () => {
    const res = await POST(
      postRequest({
        firstName: "Alice\r\nBcc: victim@example.com",
        lastName: "Smith",
        contactNumber: "1234567890",
        email: "alice@example.com",
      }),
    );

    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.message).toContain("Invalid characters detected");
  });

  it("silently traps bot submissions when honeypot field is populated", async () => {
    const res = await POST(
      postRequest({
        firstName: "Bot",
        lastName: "Spammer",
        contactNumber: "1234567890",
        email: "bot@example.com",
        website: "https://spam-link.ru", // Honeypot
      }),
    );

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
  });

  it("enforces maximum field length constraints", async () => {
    const longName = "A".repeat(51);
    const res = await POST(
      postRequest({
        firstName: longName,
        lastName: "Valid",
        contactNumber: "1234567890",
        email: "alice@example.com",
      }),
    );

    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.errors.firstName).toContain("must not exceed 50 characters");
  });

  it("enforces per-IP rate limiting (rejects after 5 requests with 429)", async () => {
    const ip = "192.168.1.100";
    const body = {
      firstName: "Rate",
      lastName: "Tester",
      contactNumber: "1234567890",
      email: "rate@example.com",
    };

    for (let i = 0; i < 5; i++) {
      const res = await POST(postRequest(body, ip));
      expect(res.status).toBe(200);
    }

    const rateLimitedRes = await POST(postRequest(body, ip));
    expect(rateLimitedRes.status).toBe(429);
    const data = await rateLimitedRes.json();
    expect(data.message).toContain("Too many requests");
  });
});

