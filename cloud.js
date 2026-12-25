// Cloud copy in Supabase: a port of Sources/DailyTodoCore/Cloud.swift (same table, same rules).
//
// One row per user in table todo_doc: rev (bumped by every write) and data (the todo-data.json
// document). A sync round: fetch the document if its rev changed, merge record by record, and
// write back only if the rev is still the one we merged with (compare-and-swap); if another
// device wrote in between, fetch, merge and try again.

import { merge, purgeTombstones, sameRecords, toDocument, TOMBSTONE_LIFETIME_MS } from "./core.js";

export class CloudError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind; // "signedOut" | "auth" | "http" | "busy"
  }
}

/** Minimal Supabase REST client: password sign-in, token refresh, and the todo_doc row. */
export class Supabase {
  /**
   * session: {accessToken, refreshToken, expiresAt (ms), userID, email} or null.
   * onSession(session|null) is called whenever it changes, to persist it.
   * fetchFn is injectable for tests.
   */
  constructor(url, key, session, onSession = () => {}, fetchFn = (...a) => fetch(...a)) {
    this.url = url.replace(/\/+$/, "");
    this.key = key;
    this.session = session;
    this.onSession = onSession;
    this.fetch = fetchFn;
  }

  setSession(s) {
    this.session = s;
    this.onSession(s);
  }

  // Supabase Auth: POST /auth/v1/token
  async token(grant, body) {
    const res = await this.fetch(`${this.url}/auth/v1/token?grant_type=${grant}`, {
      method: "POST",
      headers: { apikey: this.key, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (res.status !== 200) {
      const msg = json.error_description || json.msg || json.message || json.error || `HTTP ${res.status}`;
      throw new CloudError([400, 401, 403, 422].includes(res.status) ? "auth" : "http", msg);
    }
    return { accessToken: json.access_token, refreshToken: json.refresh_token,
      expiresAt: Date.now() + json.expires_in * 1000, userID: json.user.id, email: json.user.email || "" };
  }

  async signIn(email, password) {
    this.setSession(await this.token("password", { email, password }));
  }

  async refresh() {
    if (!this.session) throw new CloudError("signedOut", "Signed out");
    try {
      this.setSession(await this.token("refresh_token", { refresh_token: this.session.refreshToken }));
    } catch (e) {
      if (e.kind !== "auth") throw e; // offline: keep the session and try later
      this.setSession(null);
      throw new CloudError("signedOut", "Signed out");
    }
  }

  /** PostgREST call on /rest/v1/todo_doc with our token (refreshed when needed). Returns [status, json]. */
  async rest(method, query, body, prefer, expect) {
    if (!this.session) throw new CloudError("signedOut", "Signed out");
    // refresh a minute early so a request never goes out with a token about to expire
    if (this.session.expiresAt < Date.now() + 60e3) await this.refresh();
    const send = () => this.fetch(`${this.url}/rest/v1/todo_doc${query ? "?" + query : ""}`, {
      method,
      headers: { apikey: this.key, Authorization: `Bearer ${this.session.accessToken}`,
        "Content-Type": "application/json", ...(prefer ? { Prefer: prefer } : {}) },
      body: body == null ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
    let res = await send();
    if (res.status === 401) { // token revoked server-side: refresh once and retry
      await this.refresh();
      res = await send();
    }
    const text = await res.text();
    if (!expect.includes(res.status)) {
      let msg = text.slice(0, 200);
      try { const j = JSON.parse(text); msg = j.message || j.error || msg; } catch { /* not JSON */ }
      throw new CloudError("http", `Server error ${res.status}: ${msg}`);
    }
    return [res.status, text ? JSON.parse(text) : null];
  }

  /** {kind: "unchanged" | "missing" | "doc", rev, data}. knownRev 0 = never seen: always fetch. */
  async fetchDoc(knownRev) {
    // "rev=neq.N" makes an unchanged document cost an empty reply ("[]")
    const [, rows] = await this.rest("GET", `select=rev,data${knownRev > 0 ? `&rev=neq.${knownRev}` : ""}`, null, null, [200]);
    if (!rows.length) return { kind: knownRev > 0 ? "unchanged" : "missing" };
    return { kind: "doc", rev: rows[0].rev, data: rows[0].data };
  }

  /** Write doc if the server still has rev expectedRev (0 = no row yet). New rev, or null if someone wrote first. */
  async putDoc(doc, expectedRev) {
    const body = { rev: expectedRev + 1, data: toDocument(doc) };
    if (expectedRev === 0) {
      // 409 = a row appeared since we looked
      const [status] = await this.rest("POST", "", body, "return=minimal", [201, 409]);
      return status === 201 ? 1 : null;
    }
    // compare-and-swap: only updates the row if nobody bumped rev since our fetch
    const [, rows] = await this.rest("PATCH", `rev=eq.${expectedRev}&select=rev`, body, "return=representation", [200]);
    return rows.length ? expectedRev + 1 : null;
  }
}

/** Keeps local data in step with the cloud document. One round at a time. */
export class CloudSync {
  constructor(client, normalize) {
    this.client = client;
    this.normalize = normalize; // cleans up a fetched document (ids, defaults)
    this.knownRev = 0; // rev of the cloud document we last saw (0 = none)
    this.cloudData = null; // its contents
  }

  /** One round: returns local merged with the cloud copy. On return the cloud holds the same records. */
  async round(local, now = new Date()) {
    let merged = { ...local }; // purgeTombstones below replaces arrays: keep the caller's object intact
    for (let attempt = 0; attempt < 5; attempt++) {
      const f = await this.client.fetchDoc(this.knownRev);
      if (f.kind === "missing") { this.knownRev = 0; this.cloudData = null; }
      if (f.kind === "doc") { this.knownRev = f.rev; this.cloudData = this.normalize(f.data); }
      // merge even when unchanged, so a write can never drop records the cloud has
      if (this.cloudData) merged = merge(merged, this.cloudData);
      // every client drops old tombstones the same way, or they would bounce between devices
      purgeTombstones(merged, now.getTime() - TOMBSTONE_LIFETIME_MS);
      if (this.cloudData && sameRecords(merged, this.cloudData)) return merged;
      const rev = await this.client.putDoc(merged, this.knownRev);
      if (rev != null) {
        this.knownRev = rev;
        this.cloudData = merged;
        return merged;
      }
      this.knownRev = 0; // another device wrote first: fetch the whole document and merge again
    }
    throw new CloudError("busy", "Another device kept writing; will retry.");
  }
}
