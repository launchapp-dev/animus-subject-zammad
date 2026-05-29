import { definePlugin, PluginKind, type Subject, type SubjectBackend, type SubjectCreateRequest, type SubjectListParams, type SubjectPatch, type SubjectStatus } from "@launchapp-dev/animus-plugin-sdk";

const NAME = "animus-subject-zammad";
const VERSION = "0.1.0";
const SUBJECT_KIND = "zammad.ticket";

type NativeValue = number | string;

interface Config {
  baseUrl: string;
  apiBaseUrl: string;
  token: string;
  defaultGroup: NativeValue;
  defaultCustomer: NativeValue;
  query?: string;
  stateMap: Record<SubjectStatus, NativeValue>;
  priorityMap: {
    high: NativeValue;
    medium: NativeValue;
    low: NativeValue;
  };
}

interface ZammadTicket {
  id: number;
  number?: string;
  title?: string;
  group?: string;
  group_id?: number;
  priority?: string;
  priority_id?: number;
  state?: string;
  state_id?: number;
  owner?: string;
  owner_id?: number | null;
  customer?: string;
  customer_id?: number | string | null;
  organization_id?: number | null;
  note?: string | null;
  article_count?: number;
  article_ids?: number[];
  escalation_at?: string | null;
  pending_time?: string | null;
  type?: string | null;
  time_unit?: string | number | null;
  created_at?: string;
  updated_at?: string;
  close_at?: string | null;
  last_contact_at?: string | null;
  preferences?: Record<string, unknown>;
  tags?: string[];
}

type ListResponse = ZammadTicket[];

function optionalEnv(name: string): string | undefined {
  const raw = process.env[name]?.trim();
  return raw === "" ? undefined : raw;
}

function idValue(value: unknown): NativeValue | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return /^\d+$/.test(trimmed) ? Number(trimmed) : trimmed;
}

function nullableIdValue(value: unknown): NativeValue | null | undefined {
  return value === null ? null : idValue(value);
}

function normalizeBaseUrl(raw: string): { baseUrl: string; apiBaseUrl: string } {
  const trimmed = raw.replace(/\/+$/, "");
  if (/\/api\/v1$/i.test(trimmed)) return { baseUrl: trimmed.replace(/\/api\/v1$/i, ""), apiBaseUrl: trimmed };
  return { baseUrl: trimmed, apiBaseUrl: `${trimmed}/api/v1` };
}

function readConfig(): Config {
  const baseUrl = optionalEnv("ZAMMAD_BASE_URL");
  const token = optionalEnv("ZAMMAD_TOKEN") ?? optionalEnv("ZAMMAD_AUTH_TOKEN");
  const defaultGroup = idValue(optionalEnv("ZAMMAD_DEFAULT_GROUP"));
  const defaultCustomer = idValue(optionalEnv("ZAMMAD_DEFAULT_CUSTOMER"));
  if (!baseUrl) throw new Error("ZAMMAD_BASE_URL is required");
  if (!token) throw new Error("ZAMMAD_TOKEN or ZAMMAD_AUTH_TOKEN is required");
  if (defaultGroup === undefined) throw new Error("ZAMMAD_DEFAULT_GROUP is required");
  if (defaultCustomer === undefined) throw new Error("ZAMMAD_DEFAULT_CUSTOMER is required");
  const normalized = normalizeBaseUrl(baseUrl);
  return {
    ...normalized,
    token,
    defaultGroup,
    defaultCustomer,
    query: optionalEnv("ZAMMAD_QUERY"),
    stateMap: {
      ready: idValue(optionalEnv("ZAMMAD_READY_STATE")) ?? "new",
      "in-progress": idValue(optionalEnv("ZAMMAD_IN_PROGRESS_STATE")) ?? "open",
      blocked: idValue(optionalEnv("ZAMMAD_BLOCKED_STATE")) ?? "pending reminder",
      done: idValue(optionalEnv("ZAMMAD_DONE_STATE")) ?? "closed",
      cancelled: idValue(optionalEnv("ZAMMAD_CANCELLED_STATE")) ?? "merged",
    },
    priorityMap: {
      high: idValue(optionalEnv("ZAMMAD_HIGH_PRIORITY")) ?? "3 high",
      medium: idValue(optionalEnv("ZAMMAD_MEDIUM_PRIORITY")) ?? "2 normal",
      low: idValue(optionalEnv("ZAMMAD_LOW_PRIORITY")) ?? "1 low",
    },
  };
}

function ticketId(id: number | string): string {
  return `${SUBJECT_KIND}:${id}`;
}

function parseTicketId(id: string): string {
  const raw = id.startsWith(`${SUBJECT_KIND}:`) ? id.slice(`${SUBJECT_KIND}:`.length) : id;
  if (/^\d+$/.test(raw)) return raw;
  throw new Error(`expected id '${SUBJECT_KIND}:<ticket-id>', got '${id}'`);
}

function toIso(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const millis = Date.parse(value);
  return Number.isFinite(millis) ? new Date(millis).toISOString() : undefined;
}

function sameValue(actual: unknown, expected: NativeValue | undefined): boolean {
  return expected !== undefined && actual !== undefined && String(actual).toLowerCase() === String(expected).toLowerCase();
}

function stateName(ticket: ZammadTicket): string | undefined {
  return ticket.state ?? (ticket.state_id === undefined ? undefined : String(ticket.state_id));
}

function statusFromTicket(config: Config, ticket: ZammadTicket): SubjectStatus {
  const state = stateName(ticket);
  const lower = (state ?? "").toLowerCase();
  if (sameValue(state, config.stateMap.blocked) || lower.includes("pending") || lower.includes("hold")) return "blocked";
  if (sameValue(state, config.stateMap.cancelled) || lower.includes("merge") || lower.includes("cancel") || lower.includes("removed")) return "cancelled";
  if (sameValue(state, config.stateMap.done) || lower.includes("closed") || lower.includes("done")) return "done";
  if (sameValue(state, config.stateMap["in-progress"]) || lower.includes("open") || lower.includes("progress")) return "in-progress";
  if (sameValue(state, config.stateMap.ready) || lower.includes("new")) return "ready";
  return ticket.owner_id && ticket.owner_id !== 1 ? "in-progress" : "ready";
}

function nativeStateFor(config: Config, status: SubjectStatus | undefined): NativeValue | undefined {
  return status ? config.stateMap[status] : undefined;
}

function priorityFromTicket(config: Config, ticket: ZammadTicket): number | undefined {
  const value = ticket.priority ?? (ticket.priority_id === undefined ? undefined : String(ticket.priority_id));
  const lower = (value ?? "").toLowerCase();
  if (sameValue(value, config.priorityMap.high) || lower.includes("high") || lower.startsWith("3")) return 1;
  if (sameValue(value, config.priorityMap.medium) || lower.includes("normal") || lower.includes("medium") || lower.startsWith("2")) return 3;
  if (sameValue(value, config.priorityMap.low) || lower.includes("low") || lower.startsWith("1")) return 5;
  return undefined;
}

function nativePriorityFor(config: Config, priority: number | undefined): NativeValue | undefined {
  if (priority === undefined) return undefined;
  if (priority <= 2) return config.priorityMap.high;
  if (priority <= 4) return config.priorityMap.medium;
  return config.priorityMap.low;
}

function assigneeFromTicket(ticket: ZammadTicket): string | undefined {
  return ticket.owner ?? (ticket.owner_id === null || ticket.owner_id === undefined ? undefined : String(ticket.owner_id));
}

function labelsFromTicket(ticket: ZammadTicket): string[] {
  const labels = new Set<string>();
  for (const value of [
    ticket.group,
    stateName(ticket),
    ticket.priority,
    ticket.type,
    ticket.customer,
    ...(ticket.tags ?? []),
  ]) {
    if (value) labels.add(String(value));
  }
  return [...labels];
}

function subjectUrl(config: Config, ticket: ZammadTicket): string {
  return `${config.baseUrl}/#ticket/zoom/${ticket.id}`;
}

function subjectFromTicket(config: Config, ticket: ZammadTicket): Subject {
  const created = toIso(ticket.created_at) ?? toIso(ticket.updated_at) ?? new Date().toISOString();
  const updated = toIso(ticket.updated_at) ?? toIso(ticket.created_at) ?? created;
  return {
    id: ticketId(ticket.id),
    kind: SUBJECT_KIND,
    title: ticket.title ?? String(ticket.id),
    description: ticket.note ?? undefined,
    status: statusFromTicket(config, ticket),
    created_at: created,
    updated_at: updated,
    labels: labelsFromTicket(ticket),
    assignee: assigneeFromTicket(ticket),
    url: subjectUrl(config, ticket),
    native_status: stateName(ticket),
    priority: priorityFromTicket(config, ticket),
    custom: {
      zammad_id: ticket.id,
      number: ticket.number,
      group_id: ticket.group_id,
      priority_id: ticket.priority_id,
      state_id: ticket.state_id,
      owner_id: ticket.owner_id,
      customer_id: ticket.customer_id,
      organization_id: ticket.organization_id,
      article_count: ticket.article_count,
      article_ids: ticket.article_ids,
      escalation_at: ticket.escalation_at,
      pending_time: ticket.pending_time,
      type: ticket.type,
      time_unit: ticket.time_unit,
      close_at: ticket.close_at,
      last_contact_at: ticket.last_contact_at,
      preferences: ticket.preferences,
      tags: ticket.tags,
    },
  };
}

function matchesFilters(config: Config, ticket: ZammadTicket, params: SubjectListParams): boolean {
  const subject = subjectFromTicket(config, ticket);
  if (config.query) {
    const needle = config.query.toLowerCase();
    const haystack = `${subject.title} ${subject.description ?? ""} ${(subject.labels ?? []).join(" ")}`.toLowerCase();
    if (!haystack.includes(needle)) return false;
  }
  if (params.status && params.status.length > 0 && !params.status.includes(subject.status)) return false;
  if (params.assignee && params.assignee.length > 0 && (!subject.assignee || !params.assignee.includes(subject.assignee))) return false;
  const labels = new Set(subject.labels ?? []);
  if (params.labels_all && !params.labels_all.every((label) => labels.has(label))) return false;
  if (params.labels_any && params.labels_any.length > 0 && !params.labels_any.some((label) => labels.has(label))) return false;
  if (params.updated_since && new Date(subject.updated_at) < new Date(params.updated_since)) return false;
  return true;
}

function listParams(params: SubjectListParams): Record<string, string | undefined> {
  const page = params.cursor && /^\d+$/.test(params.cursor) ? params.cursor : "1";
  return {
    page,
    per_page: String(Math.max(1, Math.min(params.limit ?? 100, 100))),
  };
}

function compact(body: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined));
}

function groupPayload(value: NativeValue | undefined): Record<string, NativeValue> {
  if (value === undefined) return {};
  return typeof value === "number" ? { group_id: value } : { group: value };
}

function customerPayload(value: NativeValue | undefined): Record<string, NativeValue> {
  if (value === undefined) return {};
  return typeof value === "number" ? { customer_id: value } : { customer: value };
}

function ownerPayload(value: NativeValue | null | undefined): Record<string, NativeValue | null> {
  if (value === undefined) return {};
  return typeof value === "number" || value === null ? { owner_id: value } : { owner: value };
}

function statePayload(value: NativeValue | undefined): Record<string, NativeValue> {
  if (value === undefined) return {};
  return typeof value === "number" ? { state_id: value } : { state: value };
}

function priorityPayload(value: NativeValue | undefined): Record<string, NativeValue> {
  if (value === undefined) return {};
  return typeof value === "number" ? { priority_id: value } : { priority: value };
}

function articlePayload(title: string, body: string | undefined, custom: Record<string, unknown> = {}): Record<string, unknown> | undefined {
  if (!body && typeof custom.article_body !== "string") return undefined;
  return compact({
    subject: typeof custom.article_subject === "string" ? custom.article_subject : title,
    body: typeof custom.article_body === "string" ? custom.article_body : body,
    type: typeof custom.article_type === "string" ? custom.article_type : "note",
    internal: typeof custom.article_internal === "boolean" ? custom.article_internal : false,
    content_type: typeof custom.article_content_type === "string" ? custom.article_content_type : "text/plain",
    sender: typeof custom.article_sender === "string" ? custom.article_sender : undefined,
    time_unit: typeof custom.time_unit === "string" || typeof custom.time_unit === "number" ? custom.time_unit : undefined,
  });
}

function createPayload(config: Config, params: SubjectCreateRequest): Record<string, unknown> {
  const custom = params.custom ?? {};
  const group = idValue(custom.group) ?? config.defaultGroup;
  const customer = idValue(custom.customer) ?? idValue(custom.customer_id) ?? config.defaultCustomer;
  return compact({
    title: params.title,
    note: typeof custom.note === "string" ? custom.note : undefined,
    ...groupPayload(group),
    ...customerPayload(customer),
    ...statePayload(idValue(custom.state) ?? nativeStateFor(config, params.status)),
    ...priorityPayload(idValue(custom.priority) ?? nativePriorityFor(config, params.priority)),
    ...ownerPayload(idValue(params.assignee) ?? idValue(custom.owner)),
    organization_id: idValue(custom.organization_id),
    pending_time: typeof custom.pending_time === "string" ? custom.pending_time : undefined,
    type: typeof custom.type === "string" ? custom.type : undefined,
    time_unit: typeof custom.time_unit === "string" || typeof custom.time_unit === "number" ? custom.time_unit : undefined,
    article: articlePayload(params.title, params.description, custom),
  });
}

function updatePayload(config: Config, patch: SubjectPatch): Record<string, unknown> {
  const custom = patch.custom ?? {};
  return compact({
    title: typeof custom.title === "string" ? custom.title : typeof custom.subject === "string" ? custom.subject : undefined,
    note: typeof custom.note === "string" ? custom.note : undefined,
    ...groupPayload(idValue(custom.group)),
    ...customerPayload(idValue(custom.customer) ?? idValue(custom.customer_id)),
    ...statePayload(idValue(custom.state) ?? nativeStateFor(config, patch.status)),
    ...priorityPayload(idValue(custom.priority) ?? nativePriorityFor(config, typeof custom.priority === "number" ? custom.priority : undefined)),
    ...ownerPayload(patch.assignee === undefined ? nullableIdValue(custom.owner) : nullableIdValue(patch.assignee)),
    organization_id: idValue(custom.organization_id),
    pending_time: typeof custom.pending_time === "string" || custom.pending_time === null ? custom.pending_time : undefined,
    type: typeof custom.type === "string" || custom.type === null ? custom.type : undefined,
    time_unit: typeof custom.time_unit === "string" || typeof custom.time_unit === "number" || custom.time_unit === null ? custom.time_unit : undefined,
    article: patch.comment ? articlePayload(typeof custom.article_subject === "string" ? custom.article_subject : "Update via Animus", patch.comment, custom) : undefined,
  });
}

class ZammadClient {
  constructor(private readonly config: Config) {}

  async request<T>(path: string, init: RequestInit = {}, params: Record<string, string | undefined> = {}): Promise<T> {
    const url = new URL(`${this.config.apiBaseUrl}${path}`);
    for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, value);
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Token token=${this.config.token}`);
    headers.set("Accept", "application/json");
    if (init.body !== undefined && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    const response = await fetch(url, { ...init, headers });
    const text = await response.text();
    if (!response.ok) throw new Error(`Zammad API ${response.status} ${response.statusText}: ${text.slice(0, 500)}`);
    if (!text) return undefined as T;
    return JSON.parse(text) as T;
  }

  async list(params: SubjectListParams): Promise<ListResponse> {
    return this.request<ListResponse>("/tickets", {}, listParams(params));
  }

  async get(id: string): Promise<ZammadTicket> {
    return this.request<ZammadTicket>(`/tickets/${encodeURIComponent(id)}`);
  }

  async create(params: SubjectCreateRequest): Promise<ZammadTicket> {
    return this.request<ZammadTicket>("/tickets", {
      method: "POST",
      body: JSON.stringify(createPayload(this.config, params)),
    });
  }

  async update(id: string, patch: SubjectPatch): Promise<ZammadTicket> {
    return this.request<ZammadTicket>(`/tickets/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(updatePayload(this.config, patch)),
    });
  }
}

function nextCursor(params: SubjectListParams, result: ListResponse): string | null {
  const limit = Math.max(1, Math.min(params.limit ?? 100, 100));
  const page = params.cursor && /^\d+$/.test(params.cursor) ? Number(params.cursor) : 1;
  return result.length >= limit ? String(page + 1) : null;
}

function buildBackend(): SubjectBackend {
  let cached: { client: ZammadClient; config: Config } | null = null;
  const runtime = (): { client: ZammadClient; config: Config } => {
    if (!cached) {
      const config = readConfig();
      cached = { client: new ZammadClient(config), config };
    }
    return cached;
  };
  return {
    async list(params) {
      const { client, config } = runtime();
      const result = await client.list(params);
      const tickets = result.filter((ticket) => matchesFilters(config, ticket, params));
      return {
        subjects: tickets.map((ticket) => subjectFromTicket(config, ticket)),
        next_cursor: nextCursor(params, result),
        fetched_at: new Date().toISOString(),
      };
    },
    async get(params) {
      const { client, config } = runtime();
      return subjectFromTicket(config, await client.get(parseTicketId(params.id)));
    },
    async create(params) {
      const { client, config } = runtime();
      return subjectFromTicket(config, await client.create(params));
    },
    async update(params) {
      const { client, config } = runtime();
      return subjectFromTicket(config, await client.update(parseTicketId(params.id), params.patch));
    },
    async status(params) {
      const { client, config } = runtime();
      return subjectFromTicket(config, await client.update(parseTicketId(params.id), { status: params.status }));
    },
    schema() {
      return {
        kinds: [SUBJECT_KIND],
        status_values: ["ready", "in-progress", "blocked", "done", "cancelled"],
        supports_watch: false,
        supports_create: true,
        supports_pagination: true,
        native_status_values: ["new", "open", "pending reminder", "closed", "merged"],
        status_dispatch_hints: [
          { native_status: "new", status: "ready" },
          { native_status: "open", status: "in-progress" },
          { native_status: "pending reminder", status: "blocked" },
          { native_status: "closed", status: "done" },
          { native_status: "merged", status: "cancelled" },
        ],
        custom_fields: ["zammad_id", "number", "group_id", "priority_id", "state_id", "owner_id", "customer_id", "organization_id", "article_count", "article_ids", "escalation_at", "pending_time", "type", "time_unit", "close_at", "last_contact_at", "preferences", "tags"],
      };
    },
    async health() {
      try {
        const { client } = runtime();
        await client.list({ limit: 1 });
        return { status: "healthy", uptime_ms: null, memory_usage_bytes: null, last_error: null };
      } catch (err) {
        return { status: "unhealthy", uptime_ms: null, memory_usage_bytes: null, last_error: String(err) };
      }
    },
  };
}

export { ZammadClient, assigneeFromTicket, createPayload, labelsFromTicket, listParams, matchesFilters, nativePriorityFor, nativeStateFor, nextCursor, normalizeBaseUrl, parseTicketId, priorityFromTicket, statusFromTicket, subjectFromTicket, toIso, updatePayload };

const plugin = definePlugin({
  kind: PluginKind.SubjectBackend,
  name: NAME,
  version: VERSION,
  description: "Zammad tickets subject backend plugin for Animus",
  subject_kinds: [SUBJECT_KIND],
  env_required: [
    { name: "ZAMMAD_BASE_URL", description: "Zammad instance URL or API v1 base URL, for example https://zammad.example.com.", required: true },
    { name: "ZAMMAD_TOKEN", description: "Zammad HTTP token. ZAMMAD_AUTH_TOKEN is accepted as an alias.", required: true, sensitive: true },
    { name: "ZAMMAD_DEFAULT_GROUP", description: "Default Zammad group name or id used for create calls.", required: true },
    { name: "ZAMMAD_DEFAULT_CUSTOMER", description: "Default Zammad customer email, id, or guess:email value used for create calls.", required: true },
    { name: "ZAMMAD_QUERY", description: "Optional local text query applied to list calls.", required: false },
    { name: "ZAMMAD_READY_STATE", description: "Native Zammad state for Animus ready.", required: false },
    { name: "ZAMMAD_IN_PROGRESS_STATE", description: "Native Zammad state for Animus in-progress.", required: false },
    { name: "ZAMMAD_BLOCKED_STATE", description: "Native Zammad state for Animus blocked.", required: false },
    { name: "ZAMMAD_DONE_STATE", description: "Native Zammad state for Animus done.", required: false },
    { name: "ZAMMAD_CANCELLED_STATE", description: "Native Zammad state for Animus cancelled.", required: false },
    { name: "ZAMMAD_HIGH_PRIORITY", description: "Native Zammad priority for high Animus priority.", required: false },
    { name: "ZAMMAD_MEDIUM_PRIORITY", description: "Native Zammad priority for medium Animus priority.", required: false },
    { name: "ZAMMAD_LOW_PRIORITY", description: "Native Zammad priority for low Animus priority.", required: false },
  ],
  impl: buildBackend(),
});

function isDirectRun(): boolean {
  const entry = process.argv[1] ?? "";
  return entry.endsWith("index.cjs") || entry.endsWith("index.js") || entry.endsWith(NAME);
}

if (isDirectRun()) {
  plugin.run().catch((err) => {
    process.stderr.write(`[${NAME}] fatal: ${String(err)}\n`);
    process.exit(1);
  });
}
