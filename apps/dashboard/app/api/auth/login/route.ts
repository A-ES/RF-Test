import { prisma } from "@/app/lib/db";
import { setSessionCookie } from "@/app/lib/session";
import { withTiming } from "@/app/lib/timing";
import { writeAuditLog } from "@/app/lib/audit";
import { verifyPassword, hashPassword, DUMMY_HASH } from "@rf-intelligence/db";
import { checkAuthRateLimit, recordAuthFailure } from "@/app/lib/auth-rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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
  return withTiming("POST /api/auth/login", async () => {
    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const body = (payload ?? {}) as { email?: unknown; password?: unknown };
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";

    if (!email || !password) {
      return Response.json(
        { error: "Email and password are required" },
        { status: 400 },
      );
    }

    const ip = getClientIp(request);

    // SEC-08: 5 attempts per 15 minutes per IP and email combination with temporary lockout
    const rateLimitCheck = await checkAuthRateLimit({ ip, email, action: "login" });
    if (!rateLimitCheck.allowed) {
      return Response.json(
        { error: "Too many attempts. Please try again later." },
        { status: 429 },
      );
    }

    const user = await prisma.user.findUnique({
      where: { email },
      select: { id: true, passwordHash: true, organizationId: true },
    });

    // Always run scrypt verification even if the user does not exist or has a null
    // passwordHash, burning equivalent CPU time to prevent timing-based email enumeration.
    const hashToVerify = user?.passwordHash ?? DUMMY_HASH;
    const verification = await verifyPassword(password, hashToVerify);
    const valid = user != null && user.passwordHash != null && verification.valid;

    if (!user || !valid) {
      const orgId = user?.organizationId || (await prisma.organization.findFirst({ select: { id: true } }))?.id || "";

      await recordAuthFailure({
        ip,
        email,
        action: "LOGIN_FAILED",
        organizationId: orgId,
        userId: user?.id,
      });

      return Response.json({ error: "Invalid email or password" }, { status: 401 });
    }

    // Opportunistically upgrade legacy SHA-256 hashes to scrypt on successful login
    if (verification.needsRehash) {
      const newHash = await hashPassword(password);
      await prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: newHash },
      });
    }

    await setSessionCookie(user.id);

    // Compute post-login destination based on subscription & onboarding status
    const { getOrganizationOnboardingStatus } = await import("@/app/lib/payment/service");
    const status = await getOrganizationOnboardingStatus(user.organizationId);

    let redirectTo = "/dashboard";
    if (status.completed) {
      redirectTo = "/dashboard";
    } else if (!status.hasActiveSubscription) {
      redirectTo = "/onboarding/plan";
    } else {
      switch (status.currentStep) {
        case 1:
          redirectTo = "/onboarding/plan";
          break;
        case 2:
          redirectTo = "/onboarding/checkout";
          break;
        case 3:
          redirectTo = "/onboarding/identity";
          break;
        case 4:
          redirectTo = "/onboarding/business";
          break;
        case 5:
          redirectTo = "/onboarding/team";
          break;
        case 6:
          redirectTo = "/onboarding/presentation";
          break;
        default:
          redirectTo = "/dashboard";
          break;
      }
    }

    return Response.json({ ok: true, redirectTo });
  });
}
