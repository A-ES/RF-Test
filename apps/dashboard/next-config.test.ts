import { describe, expect, it } from "vitest";
import nextConfig from "./next.config";

describe("SEC-13: Security headers in next.config.ts", () => {
  it("applies mandatory security headers and report-only CSP", async () => {
    expect(nextConfig.headers).toBeDefined();
    const headersList = await nextConfig.headers!();
    expect(headersList.length).toBeGreaterThan(0);

    const rootHeaders = headersList[0].headers;
    const headerMap = Object.fromEntries(rootHeaders.map((h) => [h.key, h.value]));

    expect(headerMap["X-Frame-Options"]).toBe("DENY");
    expect(headerMap["X-Content-Type-Options"]).toBe("nosniff");
    expect(headerMap["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(headerMap["Strict-Transport-Security"]).toContain("max-age=63072000");
    expect(headerMap["Permissions-Policy"]).toContain("camera=()");
    expect(headerMap["Permissions-Policy"]).toContain("microphone=()");
    expect(headerMap["Permissions-Policy"]).toContain("geolocation=()");
    expect(headerMap["Content-Security-Policy"]).toBe("frame-ancestors 'none';");
    expect(headerMap["Content-Security-Policy-Report-Only"]).toContain("default-src 'self'");
    expect(headerMap["Content-Security-Policy-Report-Only"]).toContain("connect-src");
  });
});

