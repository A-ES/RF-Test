import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const getSession = vi.fn();
  const orderFindFirst = vi.fn();
  const orderUpdate = vi.fn();
  const orderEventCreate = vi.fn();
  const writeAuditLog = vi.fn(async () => {});
  const publishToChannel = vi.fn(async () => true);

  return {
    getSession,
    orderFindFirst,
    orderUpdate,
    orderEventCreate,
    writeAuditLog,
    publishToChannel,
    prisma: {
      order: { findFirst: orderFindFirst, update: orderUpdate },
      orderEvent: { create: orderEventCreate },
      $transaction: vi.fn(async (cb: any) =>
        cb({
          order: { update: orderUpdate },
          orderEvent: { create: orderEventCreate },
        }),
      ),
    },
  };
});

vi.mock("@/app/lib/session", () => ({ getSession: h.getSession }));
vi.mock("@/app/lib/db", () => ({ prisma: h.prisma }));
vi.mock("@/app/lib/audit", () => ({ writeAuditLog: h.writeAuditLog }));
vi.mock("@/app/lib/realtime/server", () => ({ publishToChannel: h.publishToChannel }));

import { POST } from "./route";

function makeContext(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

describe("Order Status Transition State Machine (SEC-09)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const baseOrder = {
    id: "ord_1",
    orderNumber: "ORD-0001",
    draftNumber: "DFT-0001",
    status: "DRAFT",
    organizationId: "org_test",
  };

  it("permits MEMBER to transition DRAFT -> NEEDS_REVIEW", async () => {
    h.getSession.mockResolvedValue({
      userId: "usr_mem",
      organizationId: "org_test",
      role: "MEMBER",
      name: "Member User",
    });
    h.orderFindFirst.mockResolvedValue(baseOrder);
    h.orderUpdate.mockResolvedValue({ ...baseOrder, status: "NEEDS_REVIEW" });

    const res = await POST(
      new Request("http://localhost/api/orders/ord_1/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "NEEDS_REVIEW" }),
      }),
      makeContext("ord_1"),
    );

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.order.status).toBe("NEEDS_REVIEW");
  });

  it("blocks non-admin from DRAFT -> APPROVED with 403", async () => {
    h.getSession.mockResolvedValue({
      userId: "usr_mem",
      organizationId: "org_test",
      role: "MEMBER",
    });
    h.orderFindFirst.mockResolvedValue(baseOrder);

    const res = await POST(
      new Request("http://localhost/api/orders/ord_1/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "APPROVED" }),
      }),
      makeContext("ord_1"),
    );

    expect(res.status).toBe(403);
    const data = await res.json();
    expect(data.error).toContain("Forbidden");
  });

  it("permits ADMIN to transition DRAFT -> APPROVED", async () => {
    h.getSession.mockResolvedValue({
      userId: "usr_admin",
      organizationId: "org_test",
      role: "ADMIN",
      name: "Admin User",
    });
    h.orderFindFirst.mockResolvedValue(baseOrder);
    h.orderUpdate.mockResolvedValue({ ...baseOrder, status: "APPROVED" });

    const res = await POST(
      new Request("http://localhost/api/orders/ord_1/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "APPROVED" }),
      }),
      makeContext("ord_1"),
    );

    expect(res.status).toBe(200);
  });

  it("rejects illegal transitions like DRAFT -> DELIVERED with 400", async () => {
    h.getSession.mockResolvedValue({
      userId: "usr_admin",
      organizationId: "org_test",
      role: "ADMIN",
    });
    h.orderFindFirst.mockResolvedValue(baseOrder);

    const res = await POST(
      new Request("http://localhost/api/orders/ord_1/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "DELIVERED" }),
      }),
      makeContext("ord_1"),
    );

    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toContain("Invalid status transition");
  });

  it("rejects transitions from terminal state CANCELLED with 400", async () => {
    h.getSession.mockResolvedValue({
      userId: "usr_admin",
      organizationId: "org_test",
      role: "ADMIN",
    });
    h.orderFindFirst.mockResolvedValue({ ...baseOrder, status: "CANCELLED" });

    const res = await POST(
      new Request("http://localhost/api/orders/ord_1/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "APPROVED" }),
      }),
      makeContext("ord_1"),
    );

    expect(res.status).toBe(400);
  });
});

