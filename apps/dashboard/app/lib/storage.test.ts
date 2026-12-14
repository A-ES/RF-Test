import { describe, expect, it, vi } from "vitest";
import {
  sanitizeDownloadFilename,
  resolveSafeContentType,
  createPresignedDownload,
  ALLOWED_DOWNLOAD_CONTENT_TYPES,
} from "./storage";

vi.mock("@aws-sdk/s3-request-presigner", () => ({
  getSignedUrl: vi.fn(async (_client, command) => {
    return `https://s3.example.com/download?disposition=${encodeURIComponent(
      command.input.ResponseContentDisposition || "",
    )}&contentType=${encodeURIComponent(command.input.ResponseContentType || "")}`;
  }),
}));

describe("SEC-18: Presigned download security", () => {
  it("sanitizes filenames and strips directory traversal and dangerous characters", () => {
    expect(sanitizeDownloadFilename("../../../etc/passwd")).toBe("passwd");
    expect(sanitizeDownloadFilename('invoice"; alert(1);.pdf')).toBe("invoice_alert_1_.pdf");
    expect(sanitizeDownloadFilename("normal-invoice_2026.pdf")).toBe("normal-invoice_2026.pdf");
    expect(sanitizeDownloadFilename("")).toBe("download.bin");
  });

  it("resolves contentType from server-side allowlist and defaults to application/octet-stream", () => {
    // Malicious or disallowed stored types fallback to safe default or extension
    expect(resolveSafeContentType("text/html", "report.html")).toBe("application/octet-stream");
    expect(resolveSafeContentType("image/svg+xml", "icon.svg")).toBe("application/octet-stream");
    expect(resolveSafeContentType("application/x-javascript", "script.js")).toBe("application/octet-stream");

    // Allowlisted types pass through
    expect(resolveSafeContentType("application/pdf", "doc.pdf")).toBe("application/pdf");
    expect(resolveSafeContentType("text/csv", "data.csv")).toBe("text/csv");
    expect(resolveSafeContentType("image/png", "photo.png")).toBe("image/png");

    // Extension inference for allowlisted types when stored type is missing or generic
    expect(resolveSafeContentType(undefined, "invoice.pdf")).toBe("application/pdf");
    expect(resolveSafeContentType(undefined, "unknown.xyz")).toBe("application/octet-stream");
  });

  it("sets ResponseContentDisposition to attachment with sanitized filename in S3 command", async () => {
    process.env.S3_BUCKET = "test-bucket";
    process.env.S3_ACCESS_KEY_ID = "test-key";
    process.env.S3_SECRET_ACCESS_KEY = "test-secret";

    const url = await createPresignedDownload({
      key: "org_123/docs/malicious_payload.html",
      filename: 'report"; malicious=true.html',
      contentType: "text/html", // not on allowlist
    });

    expect(url).toContain("disposition=attachment%3B%20filename%3D%22report_malicious_true.html%22");
    expect(url).toContain("contentType=application%2Foctet-stream");
  });
});
