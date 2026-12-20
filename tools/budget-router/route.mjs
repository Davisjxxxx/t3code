import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

const tiers = ["local", "economy", "standard", "premium"];
function check(condition, reason) {
  if (!condition) throw new Error(reason);
}

function classify(task) {
  if (/\b(architecture|security|consensus|migration|critical|incident|redesign)\b/i.test(task)) return "premium";
  if (/\b(implement|build|debug|fix|refactor|deploy|integrate|modify|update|write|edit)\b/i.test(task)) return "standard";
  if (/\b(format|typo|proofread|rename|lint)\b/i.test(task)) return "economy";
  if (/\b(summarize|summarise|explain|translate|outline)\b/i.test(task)) return "local";
  return "standard";
}

async function main() {
  process.umask(0o077);
  const { values: args } = parseArgs({ options: {
    tier: {type:"string"}, run: {type:"string"}, premium: {type:"boolean"},
    report: {type:"boolean"}, init: {type:"boolean"}
  }});
  const root = join(homedir(), ".config", "t3-budget");
  const file = join(root, "policy.json");
  const project = realpathSync(".");
  if (args.init) {
    mkdirSync(root, {recursive:true, mode:0o700});
    const {writeFileSync} = await import("node:fs");
    writeFileSync(file, JSON.stringify({
      routes: {local:{provider:"llama.cpp",model:""}, economy:null, standard:null, premium:null},
      projects: {[project]: {dailyStarts:10, dailyPremium:1, maxPromptBytes:12000}}
    }, null, 2)+"\n", {flag:"wx"});
    console.log("Set approved routes in", file);
    return;
  }
  const config = JSON.parse(readFileSync(file,"utf8"));
  const policy = config.projects[project];
  check(policy, "Unregistered project. Run from the registered project root.");
  const {dailyStarts, dailyPremium, maxPromptBytes} = policy;
  check([dailyStarts,dailyPremium,maxPromptBytes].every(n=>Number.isSafeInteger(n)&&n>=0) && dailyStarts>0, "Invalid project limits");
  const db = new DatabaseSync(join(root,"starts.sqlite"));
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS starts(
      project TEXT, day TEXT, tier TEXT, provider TEXT, model TEXT,
      bytes INTEGER, status TEXT, created TEXT DEFAULT CURRENT_TIMESTAMP
    );`);
  const day = new Date().toISOString().slice(0,10);
  if (args.report) {
    console.table(db.prepare(`SELECT project, tier, provider, model, status,
      count(*) AS attempts, sum(bytes) AS promptBytes FROM starts
      WHERE day=? GROUP BY project,tier,provider,model,status`).all(day));
    return;
  }
  const task = readFileSync(0,"utf8").trim();
  const bytes = Buffer.byteLength(task);
  check(bytes && bytes<=maxPromptBytes, "Empty or oversized task. Submit a shorter, self-contained handoff.");
  const tier = args.tier ?? classify(task);
  check(tiers.includes(tier), "Unknown tier");
  const route = config.routes[tier];
  check(route && [route.provider,route.model].every(x=>typeof x==="string" && /^[\w][\w./:@+-]*$/.test(x)), "Missing or invalid "+tier+" route. No fallback.");
  const {provider,model} = route;
  const target = tier+"="+provider+"/"+model;
  db.exec("BEGIN IMMEDIATE");
  const {used, high} = db.prepare(`SELECT count(*) AS used,
    count(*) FILTER(WHERE tier='premium') AS high FROM starts
    WHERE project=? AND day=? AND tier!='local'`).get(project,day);
  console.log({project,target,bytes,used,dailyStarts,high,dailyPremium});
  const percent = 100*used/dailyStarts;
  if (tier!=="local") {
    check(percent<95, "Metered starts paused until UTC midnight");
    check(percent<85, "Local only. No automatic downgrade.");
    check(tier!=="premium" || (percent<70 && high<dailyPremium), "Premium limit reached");
    if (percent>=50) console.warn("Half the start budget used. Consider economy for routine tasks.");
  }
  if (args.run===undefined) {
    console.log("Preview only. To dispatch once, repeat with --run "+target+(tier==="premium"?" --premium":""));
    return;
  }
  check(args.run===target, "Route changed. Preview again.");
  check(tier!=="premium" || args.premium, "Premium approval required");
  const {lastInsertRowid:id} = db.prepare("INSERT INTO starts(project,day,tier,provider,model,bytes,status) VALUES(?,?,?,?,?,?,?)")
    .run(project,day,tier,provider,model,bytes,"reserved");
  db.exec("COMMIT");
  let status = "unconfirmed";
  try {
    if (tier==="local") {
      check(provider==="llama.cpp","Local tier requires llama.cpp");
      const response = await fetch("http://127.0.0.1:11435/v1/chat/completions",{
        method:"POST",redirect:"error",signal:AbortSignal.timeout(120000),
        headers:{"Content-Type":"application/json",...(process.env.T3_LOCAL_KEY?{Authorization:"Bearer "+process.env.T3_LOCAL_KEY}:{})},
        body:JSON.stringify({model,messages:[{role:"user",content:task}],max_tokens:1024,stream:false})
      });
      check(response.ok,"Local HTTP "+response.status);
      const answer = (await response.json()).choices?.[0]?.message?.content;
      check(typeof answer==="string" && answer.trim(),"No local response");
      console.log(answer);
      status="answered";
    } else {
      const brief = "Work on this task only. Do not delegate, switch models, or start other agents. Verify the result and report gaps. Stop if blocked.\n\n"+task;
      const result = spawnSync("t3",["thread","start",project,"-","--provider",provider,"--model",model,"--title","Budget router "+tier+" "+id,"--wait"],
        {input:brief,stdio:["pipe","inherit","inherit"]});
      if (result.error) throw result.error;
      if (result.status===2) status="needs-input";
      check(result.status===0,"T3 exit "+result.status+". Inspect the thread before retrying.");
      status="returned";
    }
  } finally {
    db.prepare("UPDATE starts SET status=? WHERE rowid=?").run(status,id);
  }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
