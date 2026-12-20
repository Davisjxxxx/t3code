import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";

type Tier = "local" | "economy" | "standard" | "premium";
interface Route {
  provider: string;
  model: string;
  tier: Tier;
}
interface Policy {
  automatic?: boolean;
  dailyStarts: number;
  dailyPremium: number;
  dailyInputBytes: number;
  maxInputBytes: number;
  routes: Route[];
  premiumPermit?: { threadId: string; model: string; provider: string; nonce: string; expires: string };
}
interface Request {
  project: string;
  provider: string;
  model: string;
  text: string;
}
interface Start extends Request {
  thread: string;
  run: string;
  attempt: string;
}

function requireBudget(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error("T3 budget: " + message);
}

function readPolicy(path: string, project: string): Policy {
  requireBudget(isAbsolute(path), "use an absolute policy path");
  const config = JSON.parse(readFileSync(path, "utf8")) as { projects: Record<string, Policy> };
  const p = config.projects[project];
  requireBudget(Object.hasOwn(config.projects, project) && p, "unregistered project " + project);
  requireBudget(
    [p.dailyStarts, p.dailyPremium, p.dailyInputBytes, p.maxInputBytes].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) && Array.isArray(p.routes),
    "invalid limits or routes",
  );
  const seen = new Set<string>();
  for (const r of p.routes) {
    const key = JSON.stringify([r.provider, r.model]);
    requireBudget(
      typeof r.provider === "string" && typeof r.model === "string" &&
      r.provider.trim() && r.model.trim() && !seen.has(key) &&
      ["local", "economy", "standard", "premium"].includes(r.tier),
      "duplicate or invalid route",
    );
    seen.add(key);
  }
  return p;
}

function lookup(p: Policy, input: Request) {
  const route = p.routes.find((r) => r.provider === input.provider && r.model === input.model);
  requireBudget(route, "unlisted provider/model " + input.provider + "/" + input.model);
  return route;
}

// No provider switch, premium promotion, or inference about unknown models.
export function routeTurn(input: Request, path = process.env.T3_BUDGET_POLICY) {
  if (path === undefined) return input.model;
  const p = readPolicy(path, input.project);
  const current = lookup(p, input);
  if (current.tier === "local" || current.tier === "premium") return input.model;
  const text = input.text.trim();
  if (p.automatic !== true && !/^\[auto\]\s/i.test(text)) return input.model;
  if (text.startsWith("/") || /^\[manual\]\s/i.test(text)) return input.model;
  const simple = /^(?:\[auto\]\s+)?(?:summari[sz]e|explain|format|proofread|translate|outline)\b/i.test(text)
    && !/\b(?:security|design|architecture|debug|implement|deploy|migration|fix|audit|review)\b/i.test(text);
  const tier = simple ? "economy" : "standard";
  if (current.tier === tier) return input.model;
  const target = p.routes.find((r) => r.provider === input.provider && r.tier === tier);
  requireBudget(target, "no approved " + tier + " route for this provider");
  return target.model;
}

// Return a user-facing failure for the normal turn-start failure event. No prompt is persisted.
export function reserveTurn(input: Start, path = process.env.T3_BUDGET_POLICY): string | undefined {
  if (path === undefined) return;
  try {
    const p = readPolicy(path, input.project);
    const { tier } = lookup(p, input);
    const bytes = Buffer.byteLength(input.text);
    requireBudget(bytes <= p.maxInputBytes, "shorten the prompt");
    const db = new DatabaseSync(path + ".sqlite");
    try {
      db.exec(`PRAGMA busy_timeout=250;
        CREATE TABLE IF NOT EXISTS turns(
          project TEXT, day TEXT, thread TEXT, run TEXT, attempt TEXT,
          provider TEXT, model TEXT, tier TEXT, bytes INTEGER, permit TEXT UNIQUE,
          PRIMARY KEY(project,run,attempt)
        );
        CREATE INDEX IF NOT EXISTS daily ON turns(project,day);
        BEGIN IMMEDIATE`);
      const existing = db.prepare("SELECT * FROM turns WHERE project=? AND run=? AND attempt=?")
        .get(input.project, input.run, input.attempt);
      if (existing) {
        requireBudget(existing.provider === input.provider && existing.model === input.model &&
          existing.thread === input.thread && existing.bytes === bytes && existing.tier === tier,
          "reserved attempt changed");
        db.exec("COMMIT");
        return;
      }
      const previous = db.prepare("SELECT count(*) AS attempts FROM turns WHERE project=? AND run=?")
        .get(input.project, input.run);
      requireBudget(previous && Number(previous.attempts) < 3, "two retry attempts already reserved");
      const day = new Date().toISOString().slice(0, 10);
      let nonce: string | null = null;
      if (tier !== "local") {
        const totals = db.prepare(`SELECT count(*) AS used, COALESCE(sum(bytes),0) AS volume,
          count(*) FILTER (WHERE tier='premium') AS high FROM turns
          WHERE project=? AND day=? AND tier!='local'`).get(input.project, day);
        requireBudget(totals, "cannot read ledger");
        const used = Number(totals.used);
        requireBudget(used * 100 < p.dailyStarts * 85, "local only until UTC midnight");
        requireBudget(Number(totals.volume) + bytes <= p.dailyInputBytes, "daily input limit");
        if (tier === "premium") {
          requireBudget(used * 100 < p.dailyStarts * 70 && Number(totals.high) < p.dailyPremium,
            "premium limit reached");
          const permit = p.premiumPermit;
          requireBudget(permit && permit.threadId === input.thread && permit.model === input.model &&
            permit.provider === input.provider && Date.parse(permit.expires) > Date.now() &&
            typeof permit.nonce === "string" && permit.nonce.trim(), "one-use host approval required for thread " + input.thread);
          nonce = permit.nonce;
          requireBudget(!db.prepare("SELECT 1 FROM turns WHERE permit=?").get(nonce), "approval already used");
        }
      }
      db.prepare("INSERT INTO turns VALUES(?,?,?,?,?,?,?,?,?,?)").run(
        input.project, day, input.thread, input.run, input.attempt, input.provider, input.model, tier, bytes, nonce,
      );
      db.exec("COMMIT");
    } finally {
      db.close();
    }
  } catch (cause) {
    return cause instanceof Error && cause.message.startsWith("T3 budget:")
      ? cause.message : "T3 budget: policy or ledger unavailable. Check the host configuration.";
  }
}
