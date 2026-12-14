import { getSession, setSessionCookie } from "@/app/lib/session";
import { prisma } from "@/app/lib/db";
import { verifyInviteToken, compareInviteTokenHashes } from "@/app/lib/invite-token";
import { writeAuditLog } from "@/app/lib/audit";
import { hashPassword } from "@rf-intelligence/db";
import { rateLimit } from "@/app/lib/rate-limit";
import { checkAuthRateLimit, recordAuthFailure } from "@/app/lib/auth-rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

/**
 * Accepts an invitation token and sets the invited user's password.
 *
 * Flow:
 *   1. Verify the HMAC-signed token (checks signature + TTL).
 *   2. Load the Invitation row and cross-check it is still PENDING and not
 *      past its DB-stored expiresAt.
 *   3. Validate the new password.
 *   4. Hash the password (SHA-256 — upgrade to bcrypt/argon2 before
 *      production; no bcrypt/argon2 package is installed in this repo).
 *   5. Create the User row with the hashed password.
 *   6. Mark the invitation ACCEPTED.
 *   7. Seed default notification preferences.
 *   8. Write an audit log entry.
 *   9. Issue a session cookie and return the new user.
 */
export async function POST(request: Request): Promise<Response> {
  // SEC-08 & SEC-12: Rate limiting on accept-invitation route
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";

  const ipCheck = await checkAuthRateLimit({ ip, email: "anonymous", action: "accept-invitation" });
  if (!ipCheck.allowed) {
    return json({ error: "Too many attempts. Please try again later." }, 429);
  }

  const rl = rateLimit(`accept-invite:${ip}`, 10, 60_000);
  if (!rl.allowed) {
    return json({ error: "Too many attempts. Please try again later." }, 429);
  }

  // Already logged-in users should not accept invitations.
  const existing = await getSession();
  if (existing) return json({ error: "Already authenticated" }, 409);

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const body = (payload ?? {}) as Record<string, unknown>;
  const token = typeof body.token === "string" ? body.token.trim() : "";
  const name =
    typeof body.name === "string" ? body.name.trim() : "";
  const password =
    typeof body.password === "string" ? body.password : "";

  if (!token) return json({ error: "Invitation token is required" }, 400);
  if (!name) return json({ error: "Name is required" }, 400);
  if (password.length < MIN_PASSWORD_LENGTH) {
    return json(
      { error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` },
      400,
    );
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return json({ error: "Password is too long" }, 400);
  }

  // 1. Verify cryptographic signature + TTL.
  const decoded = verifyInviteToken(token);
  if (!decoded) {
    await recordAuthFailure({ ip, email: "invalid_token", action: "ACCEPT_INVITATION_FAILED" });
    return json({ error: "Invitation link is invalid or has expired" }, 400);
  }

  // 2. Load the invitation row.
  const invitation = await prisma.invitation.findUnique({
    where: { id: decoded.iid },
    select: {
      id: true,
      token: true,
      organizationId: true,
      email: true,
      role: true,
      jobTitle: true,
      status: true,
      expiresAt: true,
    },
  });

  if (!invitation) {
    await recordAuthFailure({ ip, email: "unknown", action: "ACCEPT_INVITATION_FAILED" });
    return json({ error: "Invitation not found" }, 404);
  }

  // SEC-08: Check rate limit for IP and email combination
  const emailRateLimit = await checkAuthRateLimit({ ip, email: invitation.email, action: "accept-invitation" });
  if (!emailRateLimit.allowed) {
    return json({ error: "Too many attempts. Please try again later." }, 429);
  }

  // SEC-12: Compare tokens with timingSafeEqual against stored hash
  if (!compareInviteTokenHashes(token, invitation.token)) {
    await recordAuthFailure({
      ip,
      email: invitation.email,
      action: "ACCEPT_INVITATION_FAILED",
      organizationId: invitation.organizationId,
    });
    return json({ error: "Invitation link is invalid or has expired" }, 400);
  }
  if (invitation.status !== "PENDING") {
    await recordAuthFailure({
      ip,
      email: invitation.email,
      action: "ACCEPT_INVITATION_FAILED",
      organizationId: invitation.organizationId,
    });
    return json(
      {
        error:
          invitation.status === "ACCEPTED"
            ? "This invitation has already been accepted"
            : "This invitation is no longer valid",
      },
      410,
    );
  }
  if (invitation.expiresAt < new Date()) {
    await prisma.invitation.update({
      where: { id: invitation.id },
      data: { status: "EXPIRED" },
    });
    return json({ error: "Invitation link has expired" }, 410);
  }

  // Check the email isn't already taken (race-condition guard).
  const collision = await prisma.user.findUnique({
    where: { email: invitation.email },
    select: { id: true },
  });
  if (collision) {
    return json({ error: "An account with that email already exists" }, 409);
  }

  // 3-4. Hash the password with scrypt.
  const passwordHash = await hashPassword(password);

  const initials = name
    .split(" ")
    .map((w) => w[0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase() || name.slice(0, 2).toUpperCase();

  // 5-7. Create user, mark invitation accepted, seed prefs — all in one tx.
  const user = await prisma.$transaction(async (tx) => {
    const newUser = await tx.user.create({
      data: {
        organizationId: invitation.organizationId,
        name,
        email: invitation.email,
        passwordHash,
        sessionVersion: 1,
        role: invitation.role,
        avatarInitials: initials,
        jobTitle: invitation.jobTitle,
      },
      select: { id: true, name: true, email: true, role: true, organizationId: true },
    });

    await tx.invitation.update({
      where: { id: invitation.id },
      data: { status: "ACCEPTED", acceptedAt: new Date() },
    });

    await tx.notificationPreference.create({
      data: {
        userId: newUser.id,
        organizationId: invitation.organizationId,
      },
    });

    return newUser;
  });

  // 8. Audit log.
  await writeAuditLog({
    organizationId: invitation.organizationId,
    userId: user.id,
    action: "INVITATION_ACCEPTED",
    entityType: "Invitation",
    entityId: invitation.id,
    metadata: { email: invitation.email, role: invitation.role },
  });

  // 9. Issue session cookie.
  await setSessionCookie(user.id);

  return json(
    {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
      },
    },
    201,
  );
}
