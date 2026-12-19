import { DurableObject } from "cloudflare:workers";

const ADMIN_PIN_PREFIX = "ttorai-club-admin-v1:";
const ADMIN_PIN_HASH = "44c061c4260854a7aed8f0c892eef937c3daf53fdd2d3afeda7315e5c25478d8";
const SITE_URL = "https://ttorai-club.vongvongs.workers.dev/";
const VOTE_TITLE = "총무 선출 방식 투표";
const VOTE_OPTIONS = [
  "비밀투표, 동점이면 추첨",
  "희망자 우선, 없으면 전원 추첨",
  "순번제로 돌아가며 맡기",
];
const ELIGIBLE_MEMBERS = [
  "안봉식",
  "권용환",
  "김경태",
  "김기연",
  "김기태",
  "김성민",
  "나일신",
  "남석현",
  "박천호",
  "방유석",
  "이동현",
  "이준형",
  "임동희",
  "장순국",
  "전종우",
  "정민철",
  "황재윤",
];
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const VOTE_OBJECT_NAME = "treasurer-method-vote";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function bytesToHex(buffer) {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return bytesToHex(digest);
}

function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function pinMatches(pin) {
  if (typeof pin !== "string") return false;
  const digest = await sha256Hex(ADMIN_PIN_PREFIX + pin.trim());
  return timingSafeEqual(digest, ADMIN_PIN_HASH);
}

function randomCode() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let code = "";
  for (const byte of bytes) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  return code;
}

function normalizeCode(raw) {
  return String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/[\s-]/g, "");
}

function voteStub(env) {
  return env.VOTE.get(env.VOTE.idFromName(VOTE_OBJECT_NAME));
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

export class TreasurerVote extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS voters (
          name TEXT PRIMARY KEY,
          code TEXT NOT NULL UNIQUE,
          used INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS ballots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          choice INTEGER NOT NULL
        );
      `);
    });
  }

  meta(key) {
    const row = this.sql.exec("SELECT value FROM meta WHERE key = ?", key).toArray()[0];
    return row ? row.value : null;
  }

  setMeta(key, value) {
    this.sql.exec(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      String(value),
    );
  }

  status() {
    return this.meta("status") || "idle";
  }

  votedCount() {
    const row = this.sql.exec("SELECT COUNT(*) AS n FROM voters WHERE used = 1").toArray()[0];
    return Number(row?.n || 0);
  }

  tallies() {
    const counts = [0, 0, 0];
    for (const row of this.sql.exec("SELECT choice, COUNT(*) AS n FROM ballots GROUP BY choice")) {
      const choice = Number(row.choice);
      if (choice >= 0 && choice < counts.length) counts[choice] = Number(row.n);
    }
    return counts;
  }

  closeVote(reason) {
    if (this.status() !== "open") return;
    const counts = this.tallies();
    const max = Math.max(...counts);
    const tied = counts.map((count, index) => (count === max ? index : -1)).filter((index) => index >= 0);
    let winner = tied[0];
    let tieBreak = 0;
    if (tied.length > 1) {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      winner = tied[buf[0] % tied.length];
      tieBreak = 1;
    }
    this.setMeta("status", "closed");
    this.setMeta("close_reason", reason);
    this.setMeta("winner", winner);
    this.setMeta("tie_break", tieBreak);
    this.setMeta("tied_options", JSON.stringify(tied.length > 1 ? tied : []));
    this.setMeta("closed_at", new Date().toISOString());
  }

  publicState() {
    const status = this.status();
    const body = {
      title: VOTE_TITLE,
      options: VOTE_OPTIONS,
      status,
      votedCount: this.votedCount(),
      eligibleCount: ELIGIBLE_MEMBERS.length,
    };
    if (status === "closed") {
      body.tallies = this.tallies();
      body.winner = Number(this.meta("winner"));
      body.tieBreak = this.meta("tie_break") === "1";
      try {
        body.tiedOptions = JSON.parse(this.meta("tied_options") || "[]");
      } catch {
        body.tiedOptions = [];
      }
      body.closeReason = this.meta("close_reason") || "treasurer";
    }
    return body;
  }

  generateCodes() {
    const status = this.status();
    if (status === "closed") {
      return { error: "마감된 투표입니다. 다시 진행하려면 초기화해 주세요.", status: 409 };
    }
    if (status === "idle") {
      const used = new Set();
      for (const name of ELIGIBLE_MEMBERS) {
        let code = randomCode();
        while (used.has(code)) code = randomCode();
        used.add(code);
        this.sql.exec("INSERT INTO voters (name, code, used) VALUES (?, ?, 0)", name, code);
      }
      this.setMeta("status", "open");
    }
    return { ok: true, codes: this.listCodes() };
  }

  listCodes() {
    return this.sql
      .exec("SELECT name, code, used FROM voters")
      .toArray()
      .sort((a, b) => ELIGIBLE_MEMBERS.indexOf(a.name) - ELIGIBLE_MEMBERS.indexOf(b.name))
      .map((row) => ({ name: row.name, code: row.code, voted: Number(row.used) === 1 }));
  }

  participation() {
    const voted = [];
    const pending = [];
    const rows = this.sql.exec("SELECT name, used FROM voters").toArray();
    const byName = new Map(rows.map((row) => [row.name, Number(row.used) === 1]));
    for (const name of ELIGIBLE_MEMBERS) {
      if (byName.get(name)) voted.push(name);
      else pending.push(name);
    }
    return { voted, pending, votedCount: voted.length, eligibleCount: ELIGIBLE_MEMBERS.length };
  }

  castVote(code, option) {
    const status = this.status();
    if (status === "idle") {
      return { error: "투표가 아직 시작되지 않았습니다.", code: "not_open", status: 409 };
    }
    if (status === "closed") {
      return { error: "투표가 마감되었습니다.", code: "closed", status: 409 };
    }
    if (!Number.isInteger(option) || option < 0 || option >= VOTE_OPTIONS.length) {
      return { error: "투표 항목을 선택해 주세요.", code: "invalid_option", status: 400 };
    }
    const normalized = normalizeCode(code);
    if (!normalized) {
      return { error: "투표 코드가 올바르지 않습니다.", code: "wrong_code", status: 400 };
    }
    const voter = this.sql.exec("SELECT name, used FROM voters WHERE code = ?", normalized).toArray()[0];
    if (!voter) {
      return { error: "투표 코드가 올바르지 않습니다.", code: "wrong_code", status: 400 };
    }
    if (Number(voter.used) === 1) {
      return { error: "이미 사용된 투표 코드입니다.", code: "already_used", status: 409 };
    }
    this.sql.exec("UPDATE voters SET used = 1 WHERE code = ?", normalized);
    this.sql.exec("INSERT INTO ballots (choice) VALUES (?)", option);
    if (this.votedCount() >= ELIGIBLE_MEMBERS.length) this.closeVote("all_voted");
    return { ok: true, state: this.publicState() };
  }

  resetVote() {
    this.sql.exec("DELETE FROM ballots");
    this.sql.exec("DELETE FROM voters");
    this.sql.exec("DELETE FROM meta");
    return { ok: true, state: this.publicState() };
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();

    if (path === "/internal/public" && method === "GET") {
      return json(this.publicState());
    }
    if (path === "/internal/cast" && method === "POST") {
      const body = await readJson(request);
      const result = this.castVote(body?.code, Number(body?.option));
      if (result.error) return json({ error: result.error, code: result.code }, result.status);
      return json(result);
    }
    if (path === "/internal/admin" && method === "GET") {
      return json({
        state: this.publicState(),
        codes: this.status() === "idle" ? [] : this.listCodes(),
        participation: this.status() === "idle" ? { voted: [], pending: ELIGIBLE_MEMBERS.slice(), votedCount: 0, eligibleCount: ELIGIBLE_MEMBERS.length } : this.participation(),
        siteUrl: SITE_URL,
      });
    }
    if (path === "/internal/admin/open" && method === "POST") {
      const result = this.generateCodes();
      if (result.error) return json({ error: result.error }, result.status);
      return json({
        ok: true,
        codes: result.codes,
        state: this.publicState(),
        participation: this.participation(),
      });
    }
    if (path === "/internal/admin/close" && method === "POST") {
      if (this.status() === "idle") return json({ error: "아직 시작되지 않은 투표입니다." }, 409);
      if (this.status() === "closed") return json({ error: "이미 마감된 투표입니다.", state: this.publicState() }, 409);
      this.closeVote("treasurer");
      return json({ ok: true, state: this.publicState() });
    }
    if (path === "/internal/admin/reset" && method === "POST") {
      return json(this.resetVote());
    }
    return json({ error: "not found" }, 404);
  }
}

async function requireAdmin(request) {
  const pin = request.headers.get("X-Treasurer-Pin") || "";
  if (!(await pinMatches(pin))) {
    return json({ error: "총무 PIN이 일치하지 않습니다." }, 401);
  }
  return null;
}

async function forward(stub, path, request) {
  const url = new URL(request.url);
  url.pathname = path;
  return stub.fetch(new Request(url, request));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) {
      return env.ASSETS.fetch(request);
    }

    if (!env.VOTE) {
      return json({ error: "투표 저장소가 아직 준비되지 않았습니다." }, 503);
    }

    const stub = voteStub(env);
    const path = url.pathname;
    const method = request.method.toUpperCase();

    if (path === "/api/vote" && method === "GET") {
      return forward(stub, "/internal/public", request);
    }
    if (path === "/api/vote" && method === "POST") {
      return forward(stub, "/internal/cast", request);
    }

    if (path.startsWith("/api/vote/admin")) {
      const denied = await requireAdmin(request);
      if (denied) return denied;
      if (path === "/api/vote/admin" && method === "GET") {
        return forward(stub, "/internal/admin", request);
      }
      if (path === "/api/vote/admin/open" && method === "POST") {
        return forward(stub, "/internal/admin/open", request);
      }
      if (path === "/api/vote/admin/close" && method === "POST") {
        return forward(stub, "/internal/admin/close", request);
      }
      if (path === "/api/vote/admin/reset" && method === "POST") {
        return forward(stub, "/internal/admin/reset", request);
      }
    }

    return json({ error: "not found" }, 404);
  },
};
