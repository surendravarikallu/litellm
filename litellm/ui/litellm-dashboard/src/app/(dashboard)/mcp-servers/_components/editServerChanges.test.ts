import { describe, expect, it } from "vitest";

import { changesToSend, withStoredFlags } from "./editServerChanges";
import type { EditServerPayload } from "./editServerPayload";

const SAVED = {
  server_id: "srv",
  server_name: "Search",
  alias: "search",
  url: "https://mcp.example.com",
  transport: "http",
  auth_type: "oauth_delegate",
  dcr_bridge: false,
  rpm: 10,
  description: "finds things",
  mcp_info: { server_name: "Search", logo_url: "/logo.png", mcp_server_cost_info: null },
} as unknown as EditServerPayload;

const edited = (changes: Record<string, unknown>) => ({ ...SAVED, ...changes }) as EditServerPayload;

describe("changesToSend", () => {
  it("sends nothing when nothing was edited", () => {
    expect(changesToSend(SAVED, SAVED)).toBeNull();
  });

  it("sends the edited setting and the server it belongs to", () => {
    expect(changesToSend(edited({ rpm: 60 }), SAVED)).toEqual({ server_id: "srv", rpm: 60 });
  });

  it("clears a stored flag the sign-in type no longer uses, so it cannot come back with a later one", () => {
    const built = edited({ rpm: 60, delegate_auth_to_upstream: false, oauth_passthrough: false });
    const before = withStoredFlags({ ...built, rpm: 10 } as EditServerPayload, { delegate_auth_to_upstream: true });
    const expected = { server_id: "srv", rpm: 60, delegate_auth_to_upstream: false };
    expect(changesToSend(built, before)).toEqual(expected);
  });

  it("leaves the sign-in type out of a bridge change, so a stale tab cannot restore an old one", () => {
    expect(changesToSend(edited({ dcr_bridge: true }), SAVED)).toEqual({
      server_id: "srv",
      dcr_bridge: true,
    });
  });

  it("sends a setting cleared to null", () => {
    expect(changesToSend(edited({ rpm: null }), SAVED)).toEqual({ server_id: "srv", rpm: null });
  });

  it("sends the alias with a renamed server, since the server derives one from the other", () => {
    expect(changesToSend(edited({ server_name: "Find" }), SAVED)).toEqual({
      server_id: "srv",
      server_name: "Find",
      alias: "search",
    });
  });

  it("sends the server name with a cleared alias, since the server derives one from the other", () => {
    expect(changesToSend(edited({ alias: "" }), SAVED)).toMatchObject({
      alias: "",
      server_name: "Search",
    });
  });

  it("sends the credentials with a new sign-in type, since the server clears the ones it is not sent", () => {
    const credentials = { scopes: ["read"] };
    const saved = edited({ credentials });
    const next = edited({ credentials, auth_type: "oauth2" });
    expect(changesToSend(next, saved)).toEqual({ server_id: "srv", auth_type: "oauth2", credentials });
  });

  const EXCHANGE = {
    subject_token_type: "urn:ietf:params:oauth:token-type:access_token",
    token_exchange_profile: "rfc8693",
  };

  it.each(["none", "api_key", "bearer_token", "oauth2", "true_passthrough", "oauth_delegate"])(
    "sends the token exchange defaults when the sign-in type changes from %s, though the form already held them",
    (auth_type) => {
      const next = edited({ ...EXCHANGE, auth_type: "oauth2_token_exchange" });
      const sent = changesToSend(next, edited({ ...EXCHANGE, auth_type }));
      expect(sent).toEqual({ server_id: "srv", auth_type: "oauth2_token_exchange", ...EXCHANGE });
    },
  );

  it("sends the token exchange defaults with a new address, since the server clears the ones it is not sent", () => {
    const stored = { ...EXCHANGE, auth_type: "oauth2_token_exchange" };
    const sent = changesToSend(edited({ ...stored, url: "https://new.example.com" }), edited(stored));
    expect(sent).toEqual({ server_id: "srv", url: "https://new.example.com", ...EXCHANGE });
  });

  it("sends the address with a new transport", () => {
    const next = edited({ transport: "sse" });
    expect(changesToSend(next, SAVED)).toMatchObject({ transport: "sse", url: "https://mcp.example.com" });
  });

  it("clears a proxy admin's sign-in settings with a new transport, since both payloads already leave them out", () => {
    const cleared = { delegate_auth_to_upstream: false, issuer: null, token_url: null };
    const saved = edited(cleared);
    const next = edited({ ...cleared, transport: "stdio" });
    expect(changesToSend(next, saved)).toMatchObject({ transport: "stdio", ...cleared });
  });

  it.each([
    ["command", "uvx"],
    ["args", ["-y", "other"]],
  ])("sends what the server checks with a new %s", (field, value) => {
    const program = { transport: "stdio", command: "npx", args: ["-y", "pkg"] };
    const next = edited({ ...program, [field]: value });
    const expected = { server_id: "srv", ...program, [field]: value };
    expect(changesToSend(next, edited(program))).toEqual(expected);
  });

  it("says the allowlist is on when it is emptied, since an empty one alone opens every tool", () => {
    const mcp_info = { ...SAVED.mcp_info, tool_allowlist_enforced: true };
    const saved = edited({ mcp_info, allowed_tools: ["alpha"] });
    const next = edited({ mcp_info, allowed_tools: [] });
    expect(changesToSend(next, saved)).toEqual({ server_id: "srv", allowed_tools: [], mcp_info });
  });

  it("does not recreate a removed cost or lose an explicit logo clear on refresh", () => {
    const next = edited({ mcp_info: { ...SAVED.mcp_info, logo_url: undefined } });
    const current = {
      opened: { mcp_info: SAVED.mcp_info },
      latest: { mcp_info: { server_name: "Search", logo_url: "/logo.png" } },
    };
    const sent = changesToSend(next, SAVED, current);
    expect(JSON.parse(JSON.stringify(sent))).toEqual({ server_id: "srv", mcp_info: { server_name: "Search" } });
    expect(changesToSend(SAVED, SAVED, current)).toBeNull();
  });

  it("checks a token retry against the submitted form even if the server returned newer tool prices", () => {
    const prices = (alpha: number, base: number) => ({
      server_name: "Search",
      mcp_server_cost_info: { default_cost_per_query: base, tool_name_to_cost_per_query: { alpha } },
    });
    const form = edited({ mcp_info: prices(3, 1), rpm: 7 });
    const latest = { mcp_info: prices(4, 1), rpm: 7 };
    const next = edited({ mcp_info: prices(3, 2), rpm: 7 });
    expect(changesToSend(next, form, { opened: form, latest })).toBe("conflict");
  });

  it.each([0, null, 3])("stops a stale default cost edit of %s from replacing a refreshed tool rate", (rate) => {
    const prices = (alpha: number, base: number | null) => ({
      server_name: "Search",
      mcp_server_cost_info: { default_cost_per_query: base, tool_name_to_cost_per_query: { alpha } },
    });
    const opened = { mcp_info: prices(4, 1) };
    const latest = { mcp_info: prices(5, 1) };
    const next = edited({ mcp_info: prices(4, rate) });
    expect(changesToSend(next, edited(opened), { opened, latest })).toBe("conflict");
    expect(changesToSend(next, edited(opened), { opened, latest: opened })).toMatchObject({
      mcp_info: prices(4, rate),
    });
  });

  it.each(["tool_name_to_description", "tool_name_to_display_name"])("protects refreshed keys in %s", (field) => {
    const opened = { [field]: { a: "old" } };
    const latest = { [field]: { a: "old", b: "new" } };
    const next = edited({ [field]: null });
    expect(changesToSend(next, edited(opened), { opened, latest })).toBe("conflict");
  });

  it("does not undo a fresh tool selection when the editor empties an older list", () => {
    const opened = { allowed_tools: ["a"] };
    const latest = { allowed_tools: ["a", "b"] };
    const next = edited({ allowed_tools: [] });
    expect(changesToSend(next, edited(opened), { opened, latest })).toBe("conflict");
  });

  it("sends a proxy admin's info whole, because theirs replaces what is stored", () => {
    const mcp_info = { ...SAVED.mcp_info, logo_url: "/new.png" };
    expect(changesToSend(edited({ mcp_info }), SAVED)).toEqual({ server_id: "srv", mcp_info });
  });
});

describe("changesToSend and the issuer", () => {
  const ISSUER = "https://id.example.com";
  const form = (changes: Record<string, unknown> = {}) => edited({ auth_type: "oauth2", issuer: ISSUER, ...changes });
  const row = (issuer: string | null, updated_at = "2026-01-01T00:00:00Z") => ({ issuer, updated_at });

  it.each([
    ["URL", { url: "https://new.example.com" }],
    ["sign-in type", { auth_type: "oauth_delegate" }],
    ["client ID", { credentials: { client_id: "app" } }],
    ["client secret", { credentials: { client_secret: "typed" } }],
  ])("sends the issuer the form shows with a new %s", (_name, change) => {
    expect(changesToSend(form(change), form())).toMatchObject({ ...change, issuer: ISSUER });
  });

  it("sends an empty issuer with a new client, as the form holds it", () => {
    const next = form({ issuer: null, credentials: { client_id: "app" } });
    expect(changesToSend(next, form({ issuer: null }))).toMatchObject({ issuer: null });
  });

  it.each([
    ["description", { description: "new" }],
    ["rate limit", { rpm: 60 }],
    ["scopes", { credentials: { scopes: ["read"] } }],
    ["tool selection", { allowed_tools: ["alpha"] }],
    ["headers", { static_headers: { "X-New": "1" } }],
  ])("leaves an unchanged issuer out of a %s edit", (_name, change) => {
    expect(changesToSend(form(change), form())).not.toHaveProperty("issuer");
  });

  it("sends the shown issuer when the admin typed it, so it is stored", () => {
    expect(changesToSend(form(), form(), undefined, true)).toEqual({ server_id: "srv", issuer: ISSUER });
  });

  it.each([
    ["the list found an issuer the form opened without", null, ISSUER],
    ["the list lost the discovered issuer", ISSUER, null],
    ["the list moved on from the previous issuer", "https://old.example.com", ISSUER],
  ])("raises no conflict when %s", (_name, before, after) => {
    const next = form({ issuer: before, credentials: { client_id: "app" } });
    const refresh = { opened: row(before), latest: row(after) };
    expect(changesToSend(next, form({ issuer: before }), refresh)).toMatchObject({ issuer: before });
  });

  it.each([
    ["client", { credentials: { client_id: "app" } }],
    ["URL", { url: "https://new.example.com" }],
  ])("stops a new %s when someone else saved a different issuer", (_name, change) => {
    const refresh = { opened: row(ISSUER), latest: row("https://other.example.com", "2026-01-01T00:00:01Z") };
    expect(changesToSend(form(change), form(), refresh)).toBe("conflict");
  });

  it("sends the same issuer again after a save that got no answer", () => {
    const resend = { keys: ["credentials", "issuer"], info: [] };
    const next = form({ credentials: { client_id: "app" } });
    const refresh = { opened: row(ISSUER), latest: row(ISSUER, "2026-01-01T00:00:01Z"), resend };
    expect(changesToSend(next, form(), refresh)).toMatchObject({ issuer: ISSUER });
  });
});
