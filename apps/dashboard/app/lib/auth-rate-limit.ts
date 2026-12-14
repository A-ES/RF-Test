import { prisma } from "@/app/lib/db";
import { writeAuditLog } from "@/app/lib/audit";

/**
 * SEC-08: Auth rate limiter for serverless Next.js
 *
 * Rules:
 *  - 5 failed attempts per 15 minutes per IP and email combination
 *  - Temporary lockout:
 *      * >= 5 failures in 15 mins -> 15 min lockout
 *      * >= 10 failures in 15 mins -> 30 min lockout
 *  - Generic 429 error message
 *
 * Storage: PostgreSQL `audit_logs` table (works natively across serverless lambdas
 * and cold starts without requiring an external Redis instance) paired with an
 * in-memory cache for ultra-fast local evaluation.
 */

const WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_ATTEMPTS = 5;

interface LockoutState {
  count: number;
  lockoutUntil: number;
  firstAttemptAt: number;
}

// In-memory sliding window cache per serverless instance
const localAttemptStore = new Map<string, LockoutState>();

export function getRateLimitKey(ip: string, email: string): string {
  const cleanIp = ip?.trim() || "unknown";
  const cleanEmail = email?.trim().toLowerCase() || "unknown";
  return `auth_rl:${cleanIp}:${cleanEmail}`;
}

export function resetAuthRateLimits(): void {
  localAttemptStore.clear();
}

export async function checkAuthRateLimit(params: {
  ip: string;
  email: string;
  action?: string;
}): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const now = Date.now();
  const key = getRateLimitKey(params.ip, params.email);

  // 1. Check local instance lockout
  const localRecord = localAttemptStore.get(key);
  if (localRecord && localRecord.lockoutUntil > now) {
    const retryAfterSeconds = Math.ceil((localRecord.lockoutUntil - now) / 1000);
    return { allowed: false, retryAfterSeconds };
  }

  // 2. Query persistent serverless storage (PostgreSQL audit logs)
  let dbFailureCount = 0;
  try {
    const fifteenMinutesAgo = new Date(now - WINDOW_MS);
    const cleanEmail = params.email?.trim().toLowerCase();

    dbFailureCount = await prisma.auditLog.count({
      where: {
        action: { in: ["LOGIN_FAILED", "ACCEPT_INVITATION_FAILED"] },
        createdAt: { gte: fifteenMinutesAgo },
        OR: [
          { entityId: cleanEmail },
          { metadataJson: { contains: cleanEmail } },
        ],
      },
    });
  } catch {
    // If DB is unreachable or in tests without audit table, fallback to local store
    dbFailureCount = localRecord?.count ?? 0;
  }

  const effectiveCount = Math.max(localRecord?.count ?? 0, dbFailureCount);

  if (effectiveCount >= MAX_ATTEMPTS) {
    const lockoutDuration = effectiveCount >= 10 ? 30 * 60 * 1000 : 15 * 60 * 1000;
    const lockoutUntil = now + lockoutDuration;
    localAttemptStore.set(key, {
      count: effectiveCount,
      lockoutUntil,
      firstAttemptAt: localRecord?.firstAttemptAt ?? (now - WINDOW_MS),
    });

    return {
      allowed: false,
      retryAfterSeconds: Math.ceil(lockoutDuration / 1000),
    };
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

export async function recordAuthFailure(params: {
  ip: string;
  email: string;
  action: "LOGIN_FAILED" | "ACCEPT_INVITATION_FAILED";
  organizationId?: string;
  userId?: string;
}): Promise<void> {
  const now = Date.now();
  const key = getRateLimitKey(params.ip, params.email);

  // Update in-memory counter
  const localRecord = localAttemptStore.get(key);
  const newCount = (localRecord && now - localRecord.firstAttemptAt < WINDOW_MS)
    ? localRecord.count + 1
    : 1;

  const lockoutUntil = newCount >= 10
    ? now + 30 * 60 * 1000
    : newCount >= MAX_ATTEMPTS
      ? now + 15 * 60 * 1000
      : 0;

  localAttemptStore.set(key, {
    count: newCount,
    lockoutUntil,
    firstAttemptAt: localRecord?.firstAttemptAt ?? now,
  });

  // Persist to database AuditLog
  try {
    let orgId = params.organizationId;
    if (!orgId && prisma.organization?.findFirst) {
      orgId = (await prisma.organization.findFirst({ select: { id: true } }))?.id;
    }
    orgId = orgId || "default_org";

    await writeAuditLog({
      organizationId: orgId,
      userId: params.userId,
      action: params.action,
      entityType: params.action === "LOGIN_FAILED" ? "User" : "Invitation",
      entityId: params.email?.trim().toLowerCase() || params.ip,
      metadata: {
        email: params.email?.trim().toLowerCase(),
        ip: params.ip,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    // Audit log failure is non-fatal to rate limiting
  }
}
