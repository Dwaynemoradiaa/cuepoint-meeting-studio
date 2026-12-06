import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {stamp,analytics,assemble,excerptAnswer,meetingChecks,blockers} from "../frontend/src/domain.mjs";
const {rooms}=JSON.parse(fs.readFileSync(new URL("./fixtures/meetings.json",import.meta.url)));
test("the replay returns the booked figure and its ledger",()=>{const result=excerptAnswer("What was Q3 booked sales growth?",rooms[0]);assert.match(result.answer,/18%/);assert.equal(result.refs[0].id,"q3-sales-ledger");assert.equal(new Set(result.refs.map(r=>r.kind+r.id)).size,result.refs.length);});
test("decisions and follow-ups are independently retrievable",()=>{assert.equal(excerptAnswer("Which decisions were made?",rooms[0]).refs[0].kind,"decision");assert.equal(excerptAnswer("Show my follow up tasks",rooms[0]).refs[0].kind,"task");});
test("talk time, timed overlap, and text tone",()=>{const m={speakers:[{id:"a"},{id:"b"}],duration:20,tasks:[],transcript:[{id:"1",speaker:"a",start:0,end:10,text:"Ready to go"},{id:"2",speaker:"b",start:9,end:12,text:"Blocked"},{id:"3",speaker:"b",start:12,end:15,text:"Typed notes",method:"manual"}]};const a=analytics(m);assert.equal(a.seconds,13);assert.equal(a.overlaps,1);assert.equal(a.words,4);assert.equal(a.people[0].listening,10);assert.deepEqual(a.timeline.map(t=>t.label),["Positive","Concern"]);});
test("empty meetings yield empty analytics and no evidence",()=>{const r=assemble({id:"x",title:"Empty",created:0,ended:20},[],[]);const a=analytics(r);assert.equal(a.wpm,null);assert.equal(a.tasks,0);assert.equal(excerptAnswer("growth",r).refs.length,0);assert.deepEqual(blockers([r]),[]);});
test("spoken action creates a source-linked task that can be completed",()=>{const r=assemble({id:"x",title:"Call",created:0,ended:20},[{id:"a",name:"Alex"}],[{kind:"caption",who:"a",nonce:"a1",data:{text:"I'll send the report",start:1,end:3,method:"Whisper"}},{kind:"complete",who:"a",nonce:"a2",data:{id:"auto-a1",done:true}}]);assert.equal(r.tasks[0].source,"a1");assert.ok(r.tasks[0].done);});
test("figure comparison distinguishes 8% from 18%",()=>{const r={...rooms[0],checks:[],docs:[{id:"d",title:"Sales ledger",text:"Sales growth was 18%."}],transcript:[{id:"c",text:"Sales growth was 8%."}]};assert.equal(meetingChecks(r)[0].verdict,"review");});
test("long meeting timestamps show hours in the room and recap",()=>{
  assert.equal(stamp(25),"0:25");
  assert.equal(stamp(3599),"59:59");
  assert.equal(stamp(3600),"1:00:00");
  assert.equal(stamp(17332),"4:48:52");
});
