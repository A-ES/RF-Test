import { getSession } from "@/app/lib/session";
import { prisma } from "@/app/lib/db";
import { writeAuditLog } from "@/app/lib/audit";
import { publishToChannel } from "@/app/lib/realtime/server";
import { orgChannel } from "@/app/lib/realtime/channels";
import type { OrderStatus, Role } from "@prisma/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

/**
 * Strict state machine governing allowed OrderStatus transitions and required roles.
 */
export const ALLOWED_ORDER_TRANSITIONS: Record<
  OrderStatus,
  Partial<Record<OrderStatus, Role[]>>
> = {
  DRAFT: {
    NEEDS_REVIEW: ["ADMIN", "CLIENT_ADMIN", "MEMBER", "CLIENT_EMPLOYEE"],
    APPROVED: ["ADMIN", "CLIENT_ADMIN"],
    CANCELLED: ["ADMIN", "CLIENT_ADMIN", "MEMBER"],
  },
  NEEDS_REVIEW: {
    APPROVED: ["ADMIN", "CLIENT_ADMIN"],
    REJECTED: ["ADMIN", "CLIENT_ADMIN"],
    DRAFT: ["ADMIN", "CLIENT_ADMIN", "MEMBER"],
    CANCELLED: ["ADMIN", "CLIENT_ADMIN"],
  },
  APPROVED: {
    FULFILLING: ["ADMIN", "CLIENT_ADMIN", "MEMBER"],
    DISPATCHED: ["ADMIN", "CLIENT_ADMIN", "MEMBER"],
    CANCELLED: ["ADMIN", "CLIENT_ADMIN"],
  },
  FULFILLING: {
    DISPATCHED: ["ADMIN", "CLIENT_ADMIN", "MEMBER"],
    CANCELLED: ["ADMIN", "CLIENT_ADMIN"],
  },
  DISPATCHED: {
    DELIVERED: ["ADMIN", "CLIENT_ADMIN", "MEMBER"],
  },
  REJECTED: {},
  CANCELLED: {},
  DELIVERED: {},
};

export async function POST(
  request: Request,
  ctx: RouteContext<"/api/orders/[id]/status">,
): Promise<Response> {
  const session = await getSession();
  if (!session) return json({ error: "Unauthorized" }, 401);

  const { id } = await ctx.params;

  let body: { status?: OrderStatus; reason?: string };
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const targetStatus = body.status;
  if (!targetStatus) {
    return json({ error: "target 'status' is required" }, 400);
  }

  const order = await prisma.order.findFirst({
    where: { id, organizationId: session.organizationId },
    select: {
      id: true,
      orderNumber: true,
      draftNumber: true,
      status: true,
      organizationId: true,
    },
  });

  if (!order) {
    return json({ error: "Order not found" }, 404);
  }

  const currentStatus = order.status;
  const transitionsFromCurrent = ALLOWED_ORDER_TRANSITIONS[currentStatus];
  const allowedRolesForTransition = transitionsFromCurrent?.[targetStatus];

  if (!allowedRolesForTransition) {
    return json(
      {
        error: `Invalid status transition from ${currentStatus} to ${targetStatus}`,
        currentStatus,
        targetStatus,
      },
      400,
    );
  }

  const userRole = session.role as Role;
  if (!allowedRolesForTransition.includes(userRole)) {
    return json(
      {
        error: `Forbidden: Role ${userRole} is not authorized to transition order from ${currentStatus} to ${targetStatus}`,
        requiredRoles: allowedRolesForTransition,
      },
      403,
    );
  }

  const updated = await prisma.$transaction(async (tx) => {
    const res = await tx.order.update({
      where: { id: order.id },
      data: {
        status: targetStatus,
        updatedAt: new Date(),
      },
    });

    await tx.orderEvent.create({
      data: {
        orderId: order.id,
        organizationId: session.organizationId,
        type: targetStatus === "CANCELLED" ? "CANCELLED" : "STATUS_UPDATED",
        fromStatus: currentStatus,
        toStatus: targetStatus,
        actorId: session.userId,
        actorKind: "EMPLOYEE",
        actorRole: session.role,
        actorName: session.name,
        payloadJson: JSON.stringify({
          reason: body.reason ?? null,
        }),
      },
    });

    return res;
  });

  await writeAuditLog({
    organizationId: session.organizationId,
    userId: session.userId,
    action: "order.status_transition",
    entityType: "Order",
    entityId: order.id,
    metadata: {
      fromStatus: currentStatus,
      toStatus: targetStatus,
      reason: body.reason ?? null,
      orderNumber: order.orderNumber,
    },
  }).catch(() => {});

  await publishToChannel(
    orgChannel(session.organizationId, "orders"),
    "order.status_changed",
    {
      orderId: order.id,
      fromStatus: currentStatus,
      toStatus: targetStatus,
    },
  ).catch(() => {});

  return json({
    ok: true,
    order: {
      id: updated.id,
      status: updated.status,
    },
  });
}

