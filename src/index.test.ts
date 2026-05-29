import { describe, expect, it } from "vitest";
import { assigneeFromTicket, createPayload, labelsFromTicket, listParams, matchesFilters, nativePriorityFor, nativeStateFor, nextCursor, normalizeBaseUrl, parseTicketId, priorityFromTicket, statusFromTicket, subjectFromTicket, toIso, updatePayload } from "./index.js";

const config = {
  baseUrl: "https://zammad.example.test",
  apiBaseUrl: "https://zammad.example.test/api/v1",
  token: "token",
  defaultGroup: "2nd Level",
  defaultCustomer: "guess:sam@example.test",
  query: "strict install",
  stateMap: {
    ready: "new",
    "in-progress": "open",
    blocked: "pending reminder",
    done: "closed",
    cancelled: "merged",
  },
  priorityMap: {
    high: "3 high",
    medium: "2 normal",
    low: "1 low",
  },
};

const ticket = {
  id: 42,
  number: "22042",
  title: "Strict install fails",
  group: "2nd Level",
  group_id: 2,
  priority: "3 high",
  priority_id: 3,
  state: "open",
  state_id: 2,
  owner: "sam",
  owner_id: 7,
  customer: "customer@example.test",
  customer_id: 9,
  note: "Signature verification fails.",
  article_count: 2,
  article_ids: [10, 11],
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
  pending_time: null,
  type: "Incident",
  tags: ["installer", "release"],
};

describe("Zammad ticket subject mapping", () => {
  it("normalizes base URLs and parses ids", () => {
    expect(normalizeBaseUrl("https://zammad.example/api/v1")).toEqual({ baseUrl: "https://zammad.example", apiBaseUrl: "https://zammad.example/api/v1" });
    expect(normalizeBaseUrl("https://zammad.example/")).toEqual({ baseUrl: "https://zammad.example", apiBaseUrl: "https://zammad.example/api/v1" });
    expect(parseTicketId("zammad.ticket:42")).toBe("42");
    expect(parseTicketId("42")).toBe("42");
    expect(() => parseTicketId("zammad.ticket:bad/id")).toThrow(/expected id/);
  });

  it("maps status, labels, assignee, and priority", () => {
    expect(statusFromTicket(config, ticket)).toBe("in-progress");
    expect(statusFromTicket(config, { ...ticket, state: "new", owner_id: 1 })).toBe("ready");
    expect(statusFromTicket(config, { ...ticket, state: "pending reminder" })).toBe("blocked");
    expect(statusFromTicket(config, { ...ticket, state: "closed" })).toBe("done");
    expect(statusFromTicket(config, { ...ticket, state: "merged" })).toBe("cancelled");
    expect(nativeStateFor(config, "done")).toBe("closed");
    expect(labelsFromTicket(ticket)).toEqual(["2nd Level", "open", "3 high", "Incident", "customer@example.test", "installer", "release"]);
    expect(assigneeFromTicket(ticket)).toBe("sam");
    expect(priorityFromTicket(config, ticket)).toBe(1);
    expect(nativePriorityFor(config, 5)).toBe("1 low");
  });

  it("builds list/create/update payloads", () => {
    expect(listParams({ limit: 250, cursor: "2" })).toEqual({ page: "2", per_page: "100" });
    expect(createPayload(config, { kind: "zammad.ticket", title: "New ticket", description: "Details", status: "blocked", assignee: "sam", priority: 3, custom: { type: "Incident" } })).toEqual({
      title: "New ticket",
      group: "2nd Level",
      customer: "guess:sam@example.test",
      state: "pending reminder",
      priority: "2 normal",
      owner: "sam",
      type: "Incident",
      article: {
        subject: "New ticket",
        body: "Details",
        type: "note",
        internal: false,
        content_type: "text/plain",
      },
    });
    expect(updatePayload(config, { status: "done", assignee: null, comment: "Fixed", custom: { subject: "Resolved", priority: 5, article_internal: true } })).toEqual({
      title: "Resolved",
      state: "closed",
      priority_id: 5,
      owner_id: null,
      article: {
        subject: "Update via Animus",
        body: "Fixed",
        type: "note",
        internal: true,
        content_type: "text/plain",
      },
    });
  });

  it("applies filters, dates, and pagination", () => {
    expect(toIso("2026-01-01T00:00:00Z")).toBe("2026-01-01T00:00:00.000Z");
    expect(matchesFilters(config, ticket, { labels_all: ["Incident"], assignee: ["sam"] })).toBe(true);
    expect(matchesFilters(config, ticket, { labels_all: ["Support"] })).toBe(false);
    expect(matchesFilters(config, ticket, { status: ["ready"] })).toBe(false);
    expect(matchesFilters(config, ticket, { updated_since: "2026-02-01T00:00:00.000Z" })).toBe(false);
    expect(nextCursor({ limit: 2, cursor: "4" }, [ticket, { ...ticket, id: 43 }])).toBe("5");
    expect(nextCursor({ limit: 2 }, [ticket])).toBeNull();
  });

  it("emits required Animus subject fields", () => {
    expect(subjectFromTicket(config, ticket)).toMatchObject({
      id: "zammad.ticket:42",
      kind: "zammad.ticket",
      title: "Strict install fails",
      description: "Signature verification fails.",
      assignee: "sam",
      native_status: "open",
      status: "in-progress",
      priority: 1,
      labels: ["2nd Level", "open", "3 high", "Incident", "customer@example.test", "installer", "release"],
      url: "https://zammad.example.test/#ticket/zoom/42",
    });
  });
});
