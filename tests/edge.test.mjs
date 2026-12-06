import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import {Miniflare} from "miniflare";
test("hosted rooms share events and documents, enforce access, and serve the lobby artwork with byte ranges",async()=>{
 const mf=new Miniflare({modules:true,scriptPath:"dist/server/index.js",compatibilityDate:"2025-04-01",d1Databases:["DB"],r2Buckets:["BUCKET"]});
 try{
 const db=await mf.getD1Database("DB");const sql=await fs.readFile("drizzle/0000_cuepoint_rooms.sql","utf8");
 for(const statement of sql.split("--> statement-breakpoint"))if(statement.trim())await db.prepare(statement.trim()).run();
 const req=async(path,method="GET",body,token)=>mf.dispatchFetch("https://local.test"+path,{method,headers:{...(token?{Authorization:"Bearer "+token}:{}),"Content-type":"application/json"},body:body===undefined?undefined:JSON.stringify(body)});
 const host=await (await req("/api/rooms","POST",{name:"Host",title:"Joint review"})).json();assert.ok(host.token,JSON.stringify(host));
 const root="/api/rooms/"+host.id+"/";
 const guest=await (await req(root+"join","POST",{name:"Peer",invite:host.invite})).json();assert.ok(guest.token);
 const add=(kind,data,nonce,who=host,target="")=>req(root+"events","POST",{kind,data,nonce,target},who.token);
 assert.equal((await add("doc",{title:"Pilot report",text:"The pilot covered 12 teams."},"doc")).status,200);
 assert.equal((await add("signal",{epoch:"e",description:{type:"hello"}},"sig",host,guest.pid)).status,200);
 assert.equal((await (await req(root+"events","GET",undefined,host.token)).json()).events.length,1);
 assert.equal((await (await req(root+"events","GET",undefined,guest.token)).json()).events.length,2);
 const answer=await (await req(root+"ask","POST",{question:"How many pilot teams?"},guest.token)).json();assert.match(answer.answer,/12 teams/);
 assert.equal((await req(root+"events","GET",undefined,"wrong")).status,403);
 assert.equal((await add("end",{},"bad",guest)).status,403);
 const clip=new Uint8Array(16);clip.set([82,73,70,70]);
 const file=await mf.dispatchFetch("https://local.test"+root+"clips/c1?start=0&end=0",{method:"PUT",headers:{Authorization:"Bearer "+host.token,"Content-Type":"audio/wav"},body:clip});assert.equal(file.status,200,await file.text());
 assert.equal((await mf.dispatchFetch("https://local.test"+root+"clips/c1",{headers:{Authorization:"Bearer "+guest.token}})).status,200);
 assert.equal((await add("end",{},"done")).status,200);assert.equal((await add("chat",{text:"late"},"post")).status,409);
 const art=await mf.dispatchFetch("https://local.test/media/midnight-wave.webp",{headers:{Range:"bytes=10-39"}});assert.equal(art.status,206);assert.equal(art.headers.get("Content-Type"),"image/webp");assert.equal((await art.arrayBuffer()).byteLength,30);
 assert.match(await (await req("/")).text(),/Cuepoint/);
 }finally{await mf.dispose();}
});

