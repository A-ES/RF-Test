import { z } from "zod";
import { getSession } from "@/app/lib/session";
import { rateLimit } from "@/app/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_PAYLOAD_BYTES = 10 * 1024; // 10 KB cap

const telemetryErrorSchema = z.object({
  message: z.string().min(1).max(2000),
  stack: z.string().max(4000).optional(),
  componentStack: z.string().max(4000).optional(),
  url: z.string().max(1000).optional(),
  userAgent: z.string().max(500).optional(),
  timestamp: z.string().max(100).optional(),
});

export function stripControlAndNewlines(str?: string): string {
  if (!str) return "";
  // Strip ANSI color/terminal escape sequences, ASCII and Unicode control characters, and newlines
  return str
    .replace(/\x1B\[[0-9;]*[a-zA-Z]/g, "")
    .replace(/[\x00-\x1F\x7F-\x9F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function getClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get("x-real-ip");
  if (realIp) return realIp.trim();
  return "unknown";
}

export async function POST(request: Request): Promise<Response> {
  // SEC-04: Require authentication or strict rate limiting
  const session = await getSession();
  const ip = getClientIp(request);

  if (!session) {
    const rl = rateLimit(`telemetry-err:${ip}`, 10, 60_000);
    if (!rl.allowed) {
      return Response.json(
        { error: "Too many requests. Please try again later." },
        { status: 429 },
      );
    }
  }

  // SEC-04: Cap the payload size (10 KB max)
  const contentLength = request.headers.get("content-length");
  if (contentLength && parseInt(contentLength, 10) > MAX_PAYLOAD_BYTES) {
    return Response.json(
      { error: "Payload exceeds 10KB limit" },
      { status: 413 },
    );
  }

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return Response.json({ error: "Failed to read request body" }, { status: 400 });
  }

  if (rawBody.length > MAX_PAYLOAD_BYTES) {
    return Response.json(
      { error: "Payload exceeds 10KB limit" },
      { status: 413 },
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return Response.json({ error: "Invalid JSON format" }, { status: 400 });
  }

  // SEC-04: Validate with schema
  const parsed = telemetryErrorSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return Response.json(
      { error: "Validation failed", details: parsed.error.issues },
      { status: 400 },
    );
  }

  // SEC-04: Strip control characters and newlines before logging
  const safeLog = {
    level: "client_error",
    message: stripControlAndNewlines(parsed.data.message),
    stack: stripControlAndNewlines(parsed.data.stack),
    componentStack: stripControlAndNewlines(parsed.data.componentStack),
    url: stripControlAndNewlines(parsed.data.url),
    userAgent: stripControlAndNewlines(parsed.data.userAgent),
    timestamp: stripControlAndNewlines(parsed.data.timestamp) || new Date().toISOString(),
    userId: session?.userId ?? null,
    organizationId: session?.organizationId ?? null,
    ip,
  };

  console.error(`[TELEMETRY_ERROR] ${safeLog.message} | URL: ${safeLog.url || "N/A"}`);

  return Response.json({ ok: true });
}
