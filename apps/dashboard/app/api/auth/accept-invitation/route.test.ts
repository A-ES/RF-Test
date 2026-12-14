import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetRateLimit } from "@/app/lib/rate-limit";
import { resetAuthRateLimits } from "@/app/lib/auth-rate-limit";

// ─── hoisted mocks ────────────────────────────────────────────────────────────

const h = vi.hoisted(() => {
  const invitation = {
    id: "inv_1",
    token: "tok_valid",
    organizationId: "org_a",
    email: "invitee@acme.com",
    role: "MEMBER",
    status: "PENDING",
    expiresAt: new Date(Date.now() + 7 * 86_400_000),
  };

  const invFindUnique = vi.fn(async (args: { where: { id: string } }) =>
    args.where.id === "inv_1" ? { ...invitation } : null,
  );
  const invUpdate = vi.fn(async () => ({}));

  const userFindUnique = vi.fn(async (args: { where: { email: string } }) =>
    args.where.email === "taken@acme.com" ? { id: "usr_taken" } : null,
  );

  const txUser = {
    id: "usr_new",
    name: "New User",
    email: "invitee@acme.com",
    role: "MEMBER",
    organizationId: "org_a",
  };

  // $transaction executes the callback with the same prisma-like object
  const $transaction = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
    const tx = {
      user: {
        create: vi.fn(async () => txUser),
      },
      invitation: {
        update: vi.fn(async () => ({})),
      },
      notificationPreference: {
        create: vi.fn(async () => ({})),
      },
    };
    return fn(tx);
  });

  const auditCreate = vi.fn(async () => ({}));
  const setSessionCookie = vi.fn(async () => {});
  const getSession = vi.fn(async (): Promise<{ userId: string; organizationId: string; name: string; email: string; role: string } | null> => null);

  // verifyInviteToken returns a valid payload by default
  const verifyInviteToken = vi.fn(() => ({ iid: "inv_1", iat: Date.now() }) as { iid: string; iat: number } | null);
  const compareInviteTokenHashes = vi.fn((_provided: string, _stored: string) => true);

  return {
    invitation,
    invFindUnique,
    invUpdate,
    userFindUnique,
    txUser,
    $transaction,
    auditCreate,
    setSessionCookie,
    getSession,
    verifyInviteToken,
    compareInviteTokenHashes,
    prisma: {
      invitation: { findUnique: invFindUnique, update: invUpdate },
      user: { findUnique: userFindUnique },
      auditLog: { create: auditCreate },
      $transaction,
    },
  };
});

vi.mock("@/app/lib/session", () => ({
  getSession: h.getSession,
  setSessionCookie: h.setSessionCookie,
}));
vi.mock("@/app/lib/db", () => ({ prisma: h.prisma }));
vi.mock("@/app/lib/invite-token", () => ({
  verifyInviteToken: h.verifyInviteToken,
  compareInviteTokenHashes: h.compareInviteTokenHashes,
}));

import { POST } from "./route";

function postRequest(body: unknown, ip?: string): Request {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (ip) {
    headers["x-forwarded-for"] = ip;
  }
  return new Request("http://localhost/api/auth/accept-invitation", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

const VALID_BODY = {
  token: "valid_token",
  name: "New User",
  password: "securepassword",
};

beforeEach(() => {
  vi.clearAllMocks();
  resetRateLimit();
  resetAuthRateLimits();
});

describe("POST /api/auth/accept-invitation", () => {
  it("creates a user, marks invitation accepted, and sets a session cookie", async () => {
    const res = await POST(postRequest(VALID_BODY));
    expect(res.status).toBe(201);
    const data = (await res.json()) as { user: { email: string; role: string } };
    expect(data.user.email).toBe("invitee@acme.com");
    expect(data.user.role).toBe("MEMBER");

    // Transaction ran
    expect(h.$transaction).toHaveBeenCalled();

    // Audit logged
    expect(h.auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: "INVITATION_ACCEPTED" }),
      }),
    );

    // Session cookie set
    expect(h.setSessionCookie).toHaveBeenCalledWith("usr_new");
  });

  it("returns 400 for an invalid token signature", async () => {
    h.verifyInviteToken.mockReturnValueOnce(null);
    const res = await POST(postRequest(VALID_BODY));
    expect(res.status).toBe(400);
    expect(h.$transaction).not.toHaveBeenCalled();
  });

  it("returns 404 when the invitation row doesn't exist", async () => {
    h.verifyInviteToken.mockReturnValueOnce({ iid: "inv_ghost", iat: Date.now() });
    const res = await POST(postRequest(VALID_BODY));
    expect(res.status).toBe(404);
  });

  it("returns 410 for an already-accepted invitation", async () => {
    h.invFindUnique.mockResolvedValueOnce({ ...h.invitation, status: "ACCEPTED" });
    const res = await POST(postRequest(VALID_BODY));
    expect(res.status).toBe(410);
    expect(h.$transaction).not.toHaveBeenCalled();
  });

  it("returns 410 for an expired invitation", async () => {
    h.invFindUnique.mockResolvedValueOnce({
      ...h.invitation,
      expiresAt: new Date(Date.now() - 1000),
    });
    const res = await POST(postRequest(VALID_BODY));
    expect(res.status).toBe(410);
    expect(h.$transaction).not.toHaveBeenCalled();
  });

  it("returns 409 when the email is already taken (race condition guard)", async () => {
    h.userFindUnique.mockResolvedValueOnce({ id: "usr_taken" });
    // Override to return the invitation's email
    h.invFindUnique.mockResolvedValueOnce({
      ...h.invitation,
      email: "taken@acme.com",
    });
    h.verifyInviteToken.mockReturnValueOnce({ iid: "inv_1", iat: Date.now() });
    const res = await POST(postRequest(VALID_BODY));
    expect(res.status).toBe(409);
    expect(h.$transaction).not.toHaveBeenCalled();
  });

  it("SEC-12: returns 400 when provided token does not match stored hash", async () => {
    h.verifyInviteToken.mockReturnValueOnce({ iid: "inv_1", iat: Date.now() });
    h.compareInviteTokenHashes.mockReturnValueOnce(false);

    const res = await POST(postRequest(VALID_BODY));
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toContain("invalid or has expired");
  });

  it("SEC-12: enforces rate limiting on accept-invitation route (returns 429)", async () => {
    const ip = "192.168.10.99";
    for (let i = 0; i < 10; i++) {
      await POST(postRequest({ token: "invalid" }, ip));
    }
    const rateLimitedRes = await POST(postRequest({ token: "invalid" }, ip));
    expect(rateLimitedRes.status).toBe(429);
    const data = await rateLimitedRes.json();
    expect(data.error).toContain("Too many attempts");
  });

  it("SEC-08: rate limits accept-invitation to 5 attempts per 15 minutes per IP and email combination with generic 429", async () => {
    const ip = "192.168.10.120";
    h.verifyInviteToken.mockReturnValue({ iid: "inv_1", iat: Date.now() });
    h.compareInviteTokenHashes.mockReturnValue(false); // failures

    for (let i = 0; i < 5; i++) {
      const res = await POST(postRequest(VALID_BODY, ip));
      expect(res.status).toBe(400);
    }

    const limitedRes = await POST(postRequest(VALID_BODY, ip));
    expect(limitedRes.status).toBe(429);
    const json = await limitedRes.json();
    expect(json.error).toBe("Too many attempts. Please try again later.");
  });

  it("returns 400 when the token is missing", async () => {
    const res = await POST(postRequest({ name: "New", password: "password123" }));
    expect(res.status).toBe(400);
  });

  it("returns 400 when name is missing", async () => {
    const res = await POST(postRequest({ token: "valid_token", password: "password123" }));
    expect(res.status).toBe(400);
  });

  it("returns 400 when password is too short", async () => {
    const res = await POST(postRequest({ token: "valid_token", name: "User", password: "short" }));
    expect(res.status).toBe(400);
  });

  it("returns 409 when already authenticated", async () => {
    h.getSession.mockResolvedValueOnce({
      userId: "usr_existing",
      organizationId: "org_a",
      name: "Existing",
      email: "e@acme.com",
      role: "MEMBER" as const,
    });
    const res = await POST(postRequest(VALID_BODY));
    expect(res.status).toBe(409);
    expect(h.$transaction).not.toHaveBeenCalled();
  });
});
