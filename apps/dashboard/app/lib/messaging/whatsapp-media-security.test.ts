import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  isAllowedMetaMediaHost,
  downloadMetaMediaSafe,
  MAX_MEDIA_DOWNLOAD_SIZE_BYTES,
} from "./whatsapp";

describe("WhatsApp Media Handling Security (SEC-16)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("identifies allowlisted Meta CDN hosts correctly", () => {
    expect(isAllowedMetaMediaHost("lookaside.fbsbx.com")).toBe(true);
    expect(isAllowedMetaMediaHost("scontent.xx.fbcdn.net")).toBe(true);
    expect(isAllowedMetaMediaHost("graph.facebook.com")).toBe(true);
    expect(isAllowedMetaMediaHost("mmg.whatsapp.net")).toBe(true);
    expect(isAllowedMetaMediaHost("evil.com")).toBe(false);
    expect(isAllowedMetaMediaHost("lookaside.fbsbx.com.attacker.com")).toBe(false);
  });

  it("sends Bearer token to allowlisted host and downloads content", async () => {
    const fakeData = Buffer.from("audio-bytes");
    const fetchMock = vi.fn(async (_url: string, options: any) => {
      expect(options.headers.Authorization).toBe("Bearer test-token");
      return new Response(fakeData, {
        status: 200,
        headers: {
          "content-type": "audio/ogg",
          "content-length": String(fakeData.length),
        },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await downloadMetaMediaSafe(
      "https://lookaside.fbsbx.com/v21.0/media/12345",
      "test-token",
    );

    expect(result.buffer).toEqual(fakeData);
    expect(result.mimeType).toBe("audio/ogg");
  });

  it("rejects initial media URLs pointing to non-allowlisted hosts", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      downloadMetaMediaSafe("https://untrusted-host.com/media/12345", "test-token"),
    ).rejects.toThrow(/Untrusted media host rejected/);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects redirects to non-allowlisted hosts without sending token", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("lookaside.fbsbx.com")) {
        return new Response(null, {
          status: 302,
          headers: {
            location: "https://evil-exfiltration.com/trap",
          },
        });
      }
      return new Response("bad", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      downloadMetaMediaSafe(
        "https://lookaside.fbsbx.com/v21.0/media/12345",
        "test-token",
      ),
    ).rejects.toThrow(/Untrusted redirect host/);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("allows redirects to other allowlisted Meta CDN hosts", async () => {
    const fakeData = Buffer.from("redirected-audio");
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("lookaside.fbsbx.com")) {
        return new Response(null, {
          status: 302,
          headers: {
            location: "https://scontent.whatsapp.net/v/audio.ogg",
          },
        });
      }
      return new Response(fakeData, {
        status: 200,
        headers: {
          "content-type": "audio/ogg",
          "content-length": String(fakeData.length),
        },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await downloadMetaMediaSafe(
      "https://lookaside.fbsbx.com/v21.0/media/12345",
      "test-token",
    );

    expect(result.buffer).toEqual(fakeData);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("enforces maximum download size via Content-Length", async () => {
    const fetchMock = vi.fn(async () => {
      return new Response("huge", {
        status: 200,
        headers: {
          "content-length": String(MAX_MEDIA_DOWNLOAD_SIZE_BYTES + 100),
        },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      downloadMetaMediaSafe(
        "https://lookaside.fbsbx.com/v21.0/media/12345",
        "test-token",
      ),
    ).rejects.toThrow(/exceeds limit/);
  });
});

