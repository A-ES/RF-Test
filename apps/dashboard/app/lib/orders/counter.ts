/**
 * Atomic Order, Document and Invoice sequential number generator.
 *
 * Implements SEC-10:
 * Concurrency Safety:
 * Backed by PostgreSQL atomic upsert on @@unique([organizationId, key]) in org_counters table:
 * INSERT INTO org_counters (...) ON CONFLICT (organization_id, key)
 * DO UPDATE SET next_value = org_counters.next_value + 1
 * RETURNING next_value;
 *
 * Parallel requests cannot produce duplicate numbers.
 * Unique constraints on (organizationId, orderNumber) and (organizationId, invoiceNumber)
 * guarantee absolute database-level uniqueness across concurrent requests.
 */

import { nextNumber, formatSequenceNumber } from "@rf-intelligence/db";
import type { PrismaClient, Prisma } from "@prisma/client";

export { nextNumber, formatSequenceNumber };

export async function generateOrderNumber(
  organizationId: string,
  client?: PrismaClient | Prisma.TransactionClient,
): Promise<string> {
  const num = await nextNumber(organizationId, "ORDER", client);
  return formatSequenceNumber(num, "ORD-", 4);
}

export async function generateDocumentNumber(
  organizationId: string,
  prefix = "DOC-",
  client?: PrismaClient | Prisma.TransactionClient,
): Promise<string> {
  const num = await nextNumber(organizationId, "INVOICE", client);
  return formatSequenceNumber(num, prefix, 4);
}

export async function generateDraftNumber(
  organizationId: string,
  client?: PrismaClient | Prisma.TransactionClient,
): Promise<string> {
  const num = await nextNumber(organizationId, "DRAFT", client);
  return formatSequenceNumber(num, "DFT-", 4);
}

