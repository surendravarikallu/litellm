import type { MCPServer } from "@/components/mcp_tools/types";

import type { EditServerPayload as Payload } from "./editServerPayload";

export type SavedEdit = { form: Payload; server: MCPServer };
// What a save that got no answer sent. It may or may not be stored, so it goes again.
export type Unanswered = { readonly keys: readonly string[]; readonly info: readonly string[] };
export type EditServerChanges = Readonly<Record<string, unknown>> & { readonly server_id: string };

// The form holds these defaults before they are stored.
const TOKEN_EXCHANGE_DEFAULTS = ["subject_token_type", "token_exchange_profile"];

// The server derives, checks or clears one of these because of the other.
const SENT_TOGETHER: readonly (readonly [string, readonly string[]])[] = [
  ["url", ["issuer", ...TOKEN_EXCHANGE_DEFAULTS]],
  ["server_name", ["alias"]],
  ["alias", ["server_name"]],
  ["auth_type", ["issuer", "credentials", ...TOKEN_EXCHANGE_DEFAULTS]],
  ["transport", ["url", "spec_path", "command", "args"]],
  ["command", ["transport", "args"]],
  ["args", ["transport", "command"]],
];

// The form clears these for a transport without sign-in, which a comparison of two payloads cannot see.
const CLEARED_BY_TRANSPORT: readonly string[] = [
  "delegate_auth_to_upstream",
  "oauth_passthrough",
  "dcr_bridge",
  "issuer",
  "authorization_url",
  "token_url",
  "registration_url",
  "token_exchange_endpoint",
  "audience",
  "subject_token_type",
  "token_exchange_profile",
];

/** A payload leaves out a flag its sign-in type does not use, so the stored flags come from the server itself. */
export const withStoredFlags = (payload: Payload, stored: Partial<MCPServer>): Payload => ({
  ...payload,
  delegate_auth_to_upstream: Boolean(stored.delegate_auth_to_upstream),
  oauth_passthrough: Boolean(stored.oauth_passthrough),
  dcr_bridge: Boolean(stored.dcr_bridge),
});

export const changedKeys = (next: Readonly<Record<string, unknown>>, saved: Readonly<Record<string, unknown>>) =>
  Object.keys({ ...saved, ...next }).filter((key) => JSON.stringify(next[key]) !== JSON.stringify(saved[key]));

const pick = (source: Readonly<Record<string, unknown>>, keys: readonly string[]) =>
  Object.fromEntries(keys.filter((key) => key in source).map((key) => [key, source[key]]));

// The admin update replaces the whole object. Keep unedited keys from the most recent row.
type Refresh = { opened: Partial<MCPServer> | Payload; latest: Partial<MCPServer>; resend?: Unanswered };
const infoChanges = (next: Payload, saved: Payload, refresh?: Refresh) => {
  // Without the flag, the server reads an empty allowlist as "every tool".
  const flag = changedKeys(next, saved).includes("allowed_tools") ? ["tool_allowlist_enforced"] : [];
  const resent = refresh?.resend?.info ?? [];
  const changed = [...new Set([...changedKeys({ ...next.mcp_info }, { ...saved.mcp_info }), ...flag, ...resent])];
  if (changed.length === 0) return {};
  const latest = refresh ? refresh.latest.mcp_info : next.mcp_info;
  const newer = refresh ? changedKeys({ ...latest }, { ...refresh.opened.mcp_info }) : [];
  if (newer.some((key) => changed.includes(key) && !resent.includes(key))) return null;
  const info: Readonly<Record<string, unknown>> = { ...next.mcp_info };
  return { mcp_info: { ...(latest ?? { server_name: next.mcp_info.server_name }), ...pick(info, changed) } };
};

export const changesToSend = (
  next: Payload,
  saved: Payload,
  refresh?: Refresh,
  typedIssuer = false,
): EditServerChanges | "conflict" | null => {
  const changed = changedKeys(next, saved).filter((key) => key !== "mcp_info");
  const companions = SENT_TOGETHER.filter(([field]) => changed.includes(field)).flatMap(([, others]) => others);
  const cleared = changed.includes("transport") ? CLEARED_BY_TRANSPORT : [];
  const resent = refresh?.resend?.keys ?? [];
  // A client belongs to the sign-in server the form shows, and typing the shown issuer pins it.
  const newClient = ["client_id", "client_secret"].some((key) => next.credentials?.[key] !== saved.credentials?.[key]);
  const issuer = typedIssuer || newClient ? ["issuer"] : [];
  const keys = [...new Set([...changed, ...companions, ...cleared, ...issuer, ...resent])];
  const info = infoChanges(next, saved, refresh);
  // The list finds and loses an issuer on its own, so an untouched one is someone's edit only after a newer save.
  const own = typedIssuer || changed.includes("issuer");
  const resaved = Date.parse(refresh?.latest.updated_at ?? "") > Date.parse(String(refresh?.opened.updated_at));
  const differs = refresh ? changedKeys({ ...refresh.latest }, { ...refresh.opened }) : [];
  const newer = differs.filter((key) => key !== "issuer" || own || resaved);
  if (info === null || newer.some((key) => keys.includes(key) && !resent.includes(key))) return "conflict";
  const fields = { ...pick(next, keys), ...info };
  return Object.keys(fields).length > 0 ? { ...fields, server_id: next.server_id } : null;
};
