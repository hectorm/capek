import { setImmediate } from "node:timers/promises";

import type { Mock } from "vitest";
import { createPinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useChatStore } from "#layers/ai/app/stores/chat";

const { readSession, listMessages } = vi.hoisted(() => ({
  readSession: vi.fn(),
  listMessages: vi.fn().mockResolvedValue({ messages: [] }),
}));

vi.mock("nuxt/app", () => ({
  useNuxtApp: () => ({
    $trpc: { ai: { chatSession: { read: { query: readSession } }, chatMessage: { list: { query: listMessages } } } },
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

const prompt = (mcpServerId: string, scope: string | null = null): object => {
  return { type: "authorization", mcpServerId, name: mcpServerId, scope };
};

// An answer asks the user to connect MCP servers and stays in progress until its end
const startAnswer = (...prompts: object[]): { response: Response; end: () => Promise<void> } => {
  const { readable, writable } = new TransformStream<Uint8Array>();
  const writer = writable.getWriter();
  const events = prompts.map((part) => `event: part\ndata: ${JSON.stringify(part)}\n\n`).join("");
  void writer.write(new TextEncoder().encode(events));
  return {
    response: new Response(readable, { headers: { "Content-Type": "text/event-stream" } }),
    end: () => writer.close(),
  };
};

const sentBody = (post: Mock<typeof fetch>, call: number): Record<string, unknown> => {
  return JSON.parse(post.mock.calls[call]?.[1]?.body as string) as Record<string, unknown>;
};

// The server saves the messages of each answer with the IDs that the store sent
const savedMessages = (post: Mock<typeof fetch>): Promise<object> => {
  const messages = post.mock.calls.flatMap((_call, index) => {
    const body = sentBody(post, index);
    return [
      { id: body.userMessageId, role: "user", content: body.message },
      { id: body.assistantMessageId, role: "assistant", content: "" },
    ];
  });
  return Promise.resolve({ messages });
};

describe("chat selection", () => {
  it("keeps the selected session when an earlier read finishes last", async () => {
    const store = useChatStore(createPinia());
    const earlier = Promise.withResolvers<{ id: string }>();
    readSession.mockReturnValueOnce(earlier.promise).mockResolvedValueOnce({ id: "second" });

    const firstSelection = store.selectSession("first");
    await store.selectSession("second");
    earlier.resolve({ id: "first" });
    await firstSelection;

    expect(store.currentSession?.id).toBe("second");
    expect(listMessages).toHaveBeenCalledTimes(1);
  });

  it("keeps loading the current messages when a cancelled read finishes", async () => {
    const store = useChatStore(createPinia());
    const earlier = Promise.withResolvers<{ messages: [] }>();
    const current = Promise.withResolvers<{ messages: [] }>();
    listMessages.mockReturnValueOnce(earlier.promise).mockReturnValueOnce(current.promise);
    const controller = new AbortController();

    const firstLoad = store.fetchMessages("first", controller.signal);
    controller.abort();
    const secondLoad = store.fetchMessages("second");
    earlier.resolve({ messages: [] });
    await firstLoad;
    expect(store.messages.has("first")).toBe(false);
    expect(store.isLoadingMessages).toBe(true);

    current.resolve({ messages: [] });
    await secondLoad;
    expect(store.messages.has("second")).toBe(true);
    expect(store.isLoadingMessages).toBe(false);
  });
});

describe("chat history", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps older messages loaded during a resend when the answer and refresh fail", async () => {
    const store = useChatStore(createPinia());
    const post = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", () => post.promise);
    listMessages
      .mockResolvedValueOnce({
        messages: [{ id: "target", role: "user", content: "original" }],
        nextCursor: ["old", "cursor"],
      })
      .mockResolvedValueOnce({ messages: [{ id: "older", role: "user", content: "older" }] })
      .mockRejectedValueOnce(new Error("Offline"));

    await store.fetchMessages("chat");
    const send = store.sendMessage("chat", "revised", "target");
    await store.loadOlderMessages("chat");
    post.resolve(
      new Response('event: error\ndata: "failed"\n\n', { headers: { "Content-Type": "text/event-stream" } }),
    );

    await expect(send).rejects.toThrow("Failed to send message");
    expect(store.messages.get("chat")?.map((m) => m.content)).toEqual(["older", "revised"]);
    expect(store.hasOlderMessages("chat")).toBe(false);
  });

  it("keeps the new turn when an aborted send finishes during the next one", async () => {
    const store = useChatStore(createPinia());
    const earlier = Promise.withResolvers<Response>();
    const current = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(earlier.promise).mockReturnValueOnce(current.promise));

    const first = store.sendMessage("chat", "first");
    store.abortStream("chat");
    const second = store.sendMessage("chat", "second");

    earlier.reject(new DOMException("Aborted", "AbortError"));
    await first;
    expect(store.messages.get("chat")?.map((m) => m.content)).toEqual(["second", ""]);
    current.resolve(Response.json({}));
    await second;
  });

  it("asks once in a chat for an MCP server and leaves the earlier answer when the user connects it", async () => {
    const store = useChatStore(createPinia());
    const first = startAnswer(prompt("first"), prompt("second"), prompt("first", "search"));
    const second = startAnswer(prompt("first"), prompt("third"));
    const post = vi.fn<typeof fetch>().mockResolvedValueOnce(first.response).mockResolvedValueOnce(second.response);
    vi.stubGlobal("fetch", post);
    listMessages.mockImplementationOnce(() => savedMessages(post)).mockImplementationOnce(() => savedMessages(post));
    const shownPrompts = (): unknown[] | undefined => {
      return store.messages.get("chat")?.map((m) => store.authorizations.get(m.id));
    };

    void first.end();
    await store.sendMessage("chat", "Hello");
    void second.end();
    await store.sendMessage("chat", "Hello again");
    expect(shownPrompts()).toEqual([
      undefined,
      [prompt("second"), prompt("first", "search")],
      undefined,
      [prompt("third")],
    ]);

    await store.completeAuthorization("chat", "first");
    expect(shownPrompts()).toEqual([undefined, [prompt("second")], undefined, [prompt("third")]]);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("answers the last message again when the user connects an MCP server that its answer asked for", async () => {
    const store = useChatStore(createPinia());
    const answer = startAnswer(prompt("first"), prompt("second"));
    const post = vi.fn<typeof fetch>().mockResolvedValueOnce(answer.response).mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal("fetch", post);
    listMessages.mockImplementationOnce(() => savedMessages(post));

    void answer.end();
    await store.sendMessage("chat", "Hello");
    await store.completeAuthorization("chat", "other");
    expect(post).toHaveBeenCalledTimes(1);

    await store.completeAuthorization("chat", "first");
    expect(sentBody(post, 1)).toMatchObject({ message: "Hello", replaceMessageId: sentBody(post, 0).userMessageId });
  });

  it("waits for the answer in progress to answer again with the connected MCP server", async () => {
    const store = useChatStore(createPinia());
    const answer = startAnswer(prompt("server"));
    const post = vi.fn<typeof fetch>().mockResolvedValueOnce(answer.response).mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal("fetch", post);
    listMessages.mockImplementationOnce(() => savedMessages(post));

    const send = store.sendMessage("chat", "Hello");
    await vi.waitFor(() => {
      expect(store.authorizations.size).toBe(1);
    });
    const completion = store.completeAuthorization("chat", "server");
    await setImmediate();
    expect(post).toHaveBeenCalledTimes(1);

    await answer.end();
    await send;
    await completion;
    expect(sentBody(post, 1)).toMatchObject({ message: "Hello", replaceMessageId: sentBody(post, 0).userMessageId });
  });

  it("keeps the latest messages and cursor when an earlier refresh finishes last", async () => {
    const store = useChatStore(createPinia());
    const earlier = Promise.withResolvers<{ messages: { id: string }[]; nextCursor: string[] }>();
    listMessages
      .mockReturnValueOnce(earlier.promise)
      .mockResolvedValueOnce({ messages: [{ id: "original" }, { id: "reply" }] });

    const first = store.fetchMessages("chat");
    await store.fetchMessages("chat");
    expect(store.isLoadingMessages).toBe(false);
    earlier.resolve({ messages: [{ id: "original" }], nextCursor: ["old", "cursor"] });
    await first;

    expect(store.messages.get("chat")?.map((m) => m.id)).toEqual(["original", "reply"]);
    expect(store.hasOlderMessages("chat")).toBe(false);
  });
});
