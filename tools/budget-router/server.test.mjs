import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { routeTurn, reserveTurn } from "../../apps/server/src/orchestration-v2/TurnBudget.ts";

const request = {project:"p", thread:"t", run:"r", attempt:"a", provider:"fake", model:"standard", text:"Explain this log"};
function fixture(t, override = {}) {
  const root = mkdtempSync(join(tmpdir(),"budget-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const path = join(root,"policy.json");
  const p = {
    automatic:true, dailyStarts:10, dailyPremium:2, dailyInputBytes:10000, maxInputBytes:500,
    routes:["local","economy","standard","premium"].map(tier=>({provider:"fake",model:tier,tier})),
    ...override,
  };
  writeFileSync(path, JSON.stringify({projects:{p,q:p}}));
  return path;
}

test("only same-provider routes and no silent premium selection",t=>{
  const path = fixture(t);
  assert.equal(routeTurn(request,path),"economy");
  assert.equal(routeTurn({...request,text:"Explain security architecture"},path),"standard");
  assert.equal(routeTurn({...request,text:"[manual] Explain this"},path),"standard");
  assert.equal(routeTurn({...request,model:"premium"},path),"premium");
  assert.equal(routeTurn({...request,model:"local"},path),"local");
  assert.throws(()=>routeTurn({...request,provider:"other"},path),/unlisted/);
  assert.equal(routeTurn(request,fixture(t,{automatic:false})),"standard");
});
test("fail closed for absent, malformed, unknown and duplicate policy entries",t=>{
  const path = fixture(t);
  assert.match(reserveTurn(request,path+".missing"),/unavailable/);
  assert.match(reserveTurn({...request,project:"unknown"},path),/unregistered/);
  assert.match(reserveTurn({...request,model:"other"},path),/unlisted/);
  const r = {provider:"fake",model:"standard",tier:"standard"};
  assert.match(reserveTurn(request,fixture(t,{routes:[r,r]})),/duplicate/);
  writeFileSync(path,"{");
  assert.match(reserveTurn(request,path),/unavailable/);
});
test("one-use premium permits bind provider, model, thread and expiration", t=>{
  const premium = {...request,model:"premium"};
  const permit = {threadId:"t",provider:"fake",model:"premium",expires:"2099-01-01",nonce:"unique"};
  const path = fixture(t,{premiumPermit:permit});
  assert.match(reserveTurn(premium,fixture(t)),/approval/);
  assert.match(reserveTurn(premium,fixture(t,{premiumPermit:{...permit,expires:"2000-01-01"}})),/approval/);
  assert.match(reserveTurn({...premium,thread:"other"},path),/approval/);
  assert.equal(reserveTurn(premium,path),undefined);
  assert.equal(reserveTurn(premium,path),undefined);
  assert.match(reserveTurn({...premium,run:"next"},path),/already used/);
});
test("attempt reservations are idempotent, capped and isolated", t=>{
  const path = fixture(t,{dailyStarts:1});
  assert.equal(reserveTurn(request,path),undefined);
  assert.equal(reserveTurn(request,path),undefined);
  assert.match(reserveTurn({...request,attempt:"new"},path),/local only/);
  assert.equal(reserveTurn({...request,project:"q"},path),undefined);
  assert.equal(reserveTurn({...request,run:"other",model:"local"},path),undefined);
  const fresh = fixture(t);
  for (const attempt of ["1","2","3"]) assert.equal(reserveTurn({...request,attempt},fresh),undefined);
  assert.match(reserveTurn({...request,attempt:"4"},fresh),/retry/);
});
test("UTF-8 byte caps are applied to each prompt and daily totals",t=>{
  const path = fixture(t,{dailyInputBytes:3,maxInputBytes:2});
  assert.match(reserveTurn(request,path),/shorten/);
  assert.equal(reserveTurn({...request,text:"é"},path),undefined);
  assert.match(reserveTurn({...request,text:"é",run:"next"},path),/daily input/);
});

// Exercise the actual orchestration snippets with a minimal synchronous Effect harness.
import { readFileSync } from "node:fs";
function block(name,begin,end) {
  const src=readFileSync(new URL("../../apps/server/src/orchestration-v2/"+name+".ts",import.meta.url),"utf8");
  const start=src.indexOf(begin);
  const stop=src.indexOf(end,start);
  assert.ok(start>=0 && stop>start);
  return src.slice(start,stop);
}
test("web and mobile dispatch route before selection; denied start settles before provider work", t=>{
  const path=fixture(t);
  const old=process.env.T3_BUDGET_POLICY;
  t.after(()=>{if(old===undefined) delete process.env.T3_BUDGET_POLICY; else process.env.T3_BUDGET_POLICY=old;});
  process.env.T3_BUDGET_POLICY=path;
  const projection={thread:{projectId:"p",modelSelection:{instanceId:"fake",model:"standard",options:["old"]}}};
  const Effect={try:function* (ops){return ops.try()},sync:function* (f){return f()}};
  const Generator=Object.getPrototypeOf(function*(){}).constructor;
  const select=new Generator("command","projection","Effect","routeTurn","keepRunIds",
    block("Orchestrator","    if (\n      process.env.T3_BUDGET_POLICY","    const activeProviderInstanceId = projection.providerThreads.find(")+
    "return command.modelSelection ?? projection.thread.modelSelection;");
  const selectFor=(source,extras={})=>select({createdBy:"user",creationSource:source,text:request.text,
    attachments:[],dispatchMode:{type:"start_immediately"},...extras},projection,Effect,routeTurn,[]).next().value;
  for(const source of ["web","mobile"]) {
    assert.deepEqual(selectFor(source),{instanceId:"fake",model:"economy"});
    assert.equal(selectFor(source,{attachments:[{}]}).model,"standard");
    assert.equal(selectFor(source,{dispatchMode:{type:"steer_active"}}).model,"standard");
  }
  const start=new Generator("projection","Effect","reserveTurn","run","providerMessage","attempt","settleStartFailure",
    block("ProviderTurnStartService","      const budgetFailure = yield*","      if (\n        expandAssistantCitationsForProvider(providerMessage.text)")+
    "return 'continue';");
  let denied;
  const run={id:"run",threadId:"t",modelSelection:{model:"premium"},providerInstanceId:"fake"};
  function* settle(error){denied=error.message}
  const attempt=()=>start(projection,Effect,reserveTurn,run,request,{id:"a"},settle).next().value;
  assert.equal(attempt(),undefined);
  assert.match(denied,/approval/);
  delete process.env.T3_BUDGET_POLICY;
  assert.equal(attempt(),"continue");
  assert.equal(selectFor("web").model,"standard");
});
test("defaults cover new projects independently without inventing models", t=>{
  const path=fixture(t);
  const config=JSON.parse(readFileSync(path,"utf8"));
  config.defaultProject={...config.projects.p,dailyStarts:1};
  writeFileSync(path,JSON.stringify(config));
  const first={...request,project:"new"};
  assert.equal(reserveTurn(first,path),undefined);
  assert.match(reserveTurn({...first,run:"next"},path),/local only/);
  assert.equal(reserveTurn({...first,project:"other"},path),undefined);
  assert.match(reserveTurn({...first,model:"unlisted"},path),/unlisted/);
  const solo=fixture(t,{routes:[{provider:"fake",model:"standard",tier:"standard"}]});
  assert.equal(routeTurn(request,solo),"standard");
});
