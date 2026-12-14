import { beforeEach, describe, expect, it } from "vitest";
import { chatStore, type ChatSession } from "./chat-store";

describe("SEC-20: Ask-RF chat history in sessionStorage", () => {
  let sessionStorageMock: Record<string, string> = {};

  beforeEach(() => {
    sessionStorageMock = {};
    (globalThis as any).window = {
      sessionStorage: {
        getItem: (key: string) => sessionStorageMock[key] ?? null,
        setItem: (key: string, val: string) => {
          sessionStorageMock[key] = val;
        },
        removeItem: (key: string) => {
          delete sessionStorageMock[key];
        },
        get length() {
          return Object.keys(sessionStorageMock).length;
        },
        key: (idx: number) => Object.keys(sessionStorageMock)[idx] ?? null,
      },
      dispatchEvent: () => true,
    };
  });

  it("stores and retrieves chats using sessionStorage, never touching localStorage", () => {
    const chat: ChatSession = {
      id: "chat_1",
      title: "Test Chat",
      organizationId: "org_1",
      userId: "user_1",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [{ id: "m1", sender: "user", text: "Hello", timestamp: new Date().toISOString() }],
    };

    expect(chatStore.save(chat)).toBe(true);
    expect(Object.keys(sessionStorageMock).length).toBe(1);

    const loaded = chatStore.get("org_1", "user_1", "chat_1");
    expect(loaded?.title).toBe("Test Chat");
  });

  it("clears chat history on logout", () => {
    const chat: ChatSession = {
      id: "chat_2",
      title: "Sensitive Prompt Session",
      organizationId: "org_1",
      userId: "user_1",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [{ id: "m2", sender: "user", text: "Secret inquiry", timestamp: new Date().toISOString() }],
    };
    chatStore.save(chat);
    expect(chatStore.list("org_1", "user_1").length).toBe(1);

    chatStore.clear("org_1", "user_1");
    expect(chatStore.list("org_1", "user_1").length).toBe(0);
    expect(Object.keys(sessionStorageMock).length).toBe(0);
  });
});

