import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import {Miniflare} from "miniflare";
import {readAnswer} from "../frontend/src/kid-stream.mjs";

test("edge Kid streams only to the recipient and assigns an open question once", async()=>{
  const calls=[];
  const mf = new Miniflare({modules:true,scriptPath:"dist/server/index.js",compatibilityDate:"2025-04-01",
    d1Databases:["DB"],r2Buckets:["BUCKET"],bindings:{GEMINI_API_KEY:"local-fixture"},
    outboundService: async request => {
      assert.equal(request.url,"https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
      assert.equal(request.headers.get("Authorization"),"Bearer local-fixture");
      calls.push(await request.json());
      return new Response('data: {"choices":[{"delta":{"content":"Private stream."}}]}\n\ndata: [DONE]\n\n',{headers:{"Content-Type":"text/event-stream"}});
    }});
  try {
    const db = await mf.getD1Database("DB");
    for (const sql of (await fs.readFile("drizzle/0000_cuepoint_rooms.sql","utf8")).split("--> statement-breakpoint")) {
      if (sql.trim()) await db.prepare(sql.trim()).run();
    }
    const request=(path,data,who)=>mf.dispatchFetch("https://cuepoint.test/api/"+path,{
      method:data?"POST":"GET",headers:{"Content-Type":"application/json",...(who?{Authorization:"Bearer "+who.token}:{})},
      body:data?JSON.stringify(data):undefined});
    const host=await(await request("rooms",{name:"Host",title:"Room"})).json();
    const room="rooms/"+host.id+"/";
    const a=await(await request(room+"join",{name:"Priya",invite:host.invite})).json();
    const b=await(await request(room+"join",{name:"Maya",invite:host.invite})).json();
    const emit=(who,kind,data,nonce,target="")=>request(room+"events",{kind,data,nonce,target},who);
    for(const p of [a,b,host]) assert.equal((await emit(p,"kid_state",{enabled:true},"on")).status,200);
    assert.equal((await emit(host,"caption",{text:"Why is a queue useful?",start:0,end:0},"spoken")).status,200);
    const direct=await(await emit(host,"kid_question",{refs:["spoken"],turn:"direct"},"q",a.pid)).json();
    assert.equal((await request(room+"kid",{seq:direct.seq,claim:true},b)).status,404);
    assert.equal((await request(room+"kid",{seq:direct.seq},host)).status,404);
    const res=await request(room+"kid",{seq:direct.seq},a);
    assert.equal(res.status,200,res.status===200?"":await res.text());
    let text="";
    await readAnswer(res,m=>assert.equal(m.question,"Why is a queue useful?"),v=>{text+=v;});
    assert.equal(text,"Private stream.");assert.equal(calls.length,1);
    const group=await(await emit(host,"kid_question",{refs:["spoken"],turn:"open"},"q2")).json();
    assert.equal((await request(room+"kid",{seq:group.seq},b)).status,409);
    const claim=await Promise.all([a,b].map(p=>request(room+"kid",{seq:group.seq,claim:true},p)));
    const accepted=claim.filter(r=>r.status===200);
    assert.equal(accepted.length,1);assert.ok([404,409].includes(claim.find(r=>r.status!==200).status));
    await Promise.all(claim.map(r=>r.text()));assert.equal(calls.length,2);
    const history=await(await request(room+"events",undefined,b)).json();
    assert.ok(history.events.some(e=>e.kind==="kid_taken"&&e.data.seq===group.seq));
    assert.ok(history.events.every(e=>e.kind!=="kid_use"&&e.seq!==direct.seq));
    assert.ok(!JSON.stringify(history).includes("Private stream."));
  } finally {await mf.dispose();}
});
