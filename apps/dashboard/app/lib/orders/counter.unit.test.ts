import { describe, expect, it, vi } from "vitest";
import {
  generateOrderNumber,
  generateDocumentNumber,
  generateDraftNumber,
  formatSequenceNumber,
} from "./counter";

describe("Atomic Number Generation (SEC-10)", () => {
  it("formats numbers with proper prefixes and zero padding", () => {
    expect(formatSequenceNumber(1, "ORD-", 4)).toBe("ORD-0001");
    expect(formatSequenceNumber(42, "DOC-", 4)).toBe("DOC-0042");
    expect(formatSequenceNumber(999, "DFT-", 4)).toBe("DFT-0999");
  });

  it("calls atomic upsert with increment and formats order number", async () => {
    const upsertMock = vi.fn(async () => ({ nextValue: 6 }));
    const mockClient = {
      orgCounter: {
        upsert: upsertMock,
      },
    } as any;

    const orderNumber = await generateOrderNumber("org_1", mockClient);

    expect(orderNumber).toBe("ORD-0005");
    expect(upsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          organizationId_key: {
            organizationId: "org_1",
            key: "ORDER",
          },
        },
        update: {
          nextValue: {
            increment: 1,
          },
        },
      }),
    );
  });

  it("generates document and draft numbers atomically", async () => {
    const upsertMock = vi.fn(async () => ({ nextValue: 12 }));
    const mockClient = {
      orgCounter: {
        upsert: upsertMock,
      },
    } as any;

    const docNumber = await generateDocumentNumber("org_1", "INV-", mockClient);
    expect(docNumber).toBe("INV-0011");

    const draftNumber = await generateDraftNumber("org_1", mockClient);
    expect(draftNumber).toBe("DFT-0011");
  });
});

