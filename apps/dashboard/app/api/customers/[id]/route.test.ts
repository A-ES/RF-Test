import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const getSession = vi.fn();
  const customerFindFirst = vi.fn();
  const customerUpdate = vi.fn();

  return {
    getSession,
    customerFindFirst,
    customerUpdate,
    prisma: {
      customer: {
        findFirst: customerFindFirst,
        update: customerUpdate,
      },
    },
  };
});

vi.mock("@/app/lib/session", () => ({ getSession: h.getSession }));
vi.mock("@/app/lib/db", () => ({ prisma: h.prisma }));

import { GET, PATCH } from "./route";

function makeContext(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

describe("Customer Role & Scope Authorization (SEC-06)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const assignedCustomer = {
    id: "cus_assigned",
    organizationId: "org_test",
    name: "Assigned Client",
    assignedEmployeeId: "usr_emp_1",
    orders: [],
    conversations: [],
    customerPrices: [],
  };

  const otherCustomer = {
    id: "cus_other",
    organizationId: "org_test",
    name: "Other Client",
    assignedEmployeeId: "usr_emp_2",
    orders: [],
    conversations: [],
    customerPrices: [],
  };

  it("permits CLIENT_EMPLOYEE to read their assigned customer", async () => {
    h.getSession.mockResolvedValue({
      userId: "usr_emp_1",
      organizationId: "org_test",
      role: "CLIENT_EMPLOYEE",
    });
    h.customerFindFirst.mockResolvedValue(assignedCustomer);

    const res = await GET(
      new Request("http://localhost/api/customers/cus_assigned"),
      makeContext("cus_assigned"),
    );

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.customer.id).toBe("cus_assigned");
  });

  it("blocks CLIENT_EMPLOYEE with 403 when reading unassigned customer", async () => {
    h.getSession.mockResolvedValue({
      userId: "usr_emp_1",
      organizationId: "org_test",
      role: "CLIENT_EMPLOYEE",
    });
    h.customerFindFirst.mockResolvedValue(otherCustomer);

    const res = await GET(
      new Request("http://localhost/api/customers/cus_other"),
      makeContext("cus_other"),
    );

    expect(res.status).toBe(403);
    const data = await res.json();
    expect(data.error).toContain("Forbidden");
  });

  it("allows CLIENT_ADMIN and ADMIN to read any customer in the organization", async () => {
    h.getSession.mockResolvedValue({
      userId: "usr_admin",
      organizationId: "org_test",
      role: "CLIENT_ADMIN",
    });
    h.customerFindFirst.mockResolvedValue(otherCustomer);

    const res = await GET(
      new Request("http://localhost/api/customers/cus_other"),
      makeContext("cus_other"),
    );

    expect(res.status).toBe(200);
  });

  it("blocks non-admin from updating paymentTermsDays or taxId", async () => {
    h.getSession.mockResolvedValue({
      userId: "usr_member",
      organizationId: "org_test",
      role: "MEMBER",
    });
    h.customerFindFirst.mockResolvedValue(assignedCustomer);

    const res = await PATCH(
      new Request("http://localhost/api/customers/cus_assigned", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paymentTermsDays: 60 }),
      }),
      makeContext("cus_assigned"),
    );

    expect(res.status).toBe(403);
    expect(h.customerUpdate).not.toHaveBeenCalled();
  });

  it("blocks CLIENT_EMPLOYEE from updating an unassigned customer", async () => {
    h.getSession.mockResolvedValue({
      userId: "usr_emp_1",
      organizationId: "org_test",
      role: "CLIENT_EMPLOYEE",
    });
    h.customerFindFirst.mockResolvedValue(otherCustomer);

    const res = await PATCH(
      new Request("http://localhost/api/customers/cus_other", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Updated Name" }),
      }),
      makeContext("cus_other"),
    );

    expect(res.status).toBe(403);
    expect(h.customerUpdate).not.toHaveBeenCalled();
  });
});

