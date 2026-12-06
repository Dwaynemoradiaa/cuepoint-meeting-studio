import test from "node:test";
import assert from "node:assert/strict";
import {routeSpeech, SpokenQuestions} from "../frontend/src/kid-routing.mjs";
import {readAnswer} from "../frontend/src/kid-stream.mjs";

const team = [{id:"a",name:"Rohit Moradiya",host:true},{id:"b",name:"Priya Shah"},{id:"c",name:"Maya"}];

test("Kid routes named questions, the host role, and the other person in a two-person call", () => {
  assert.equal(routeSpeech("Hey Priya, walk me through TCP.", "a", team).target,"b");
  assert.equal(routeSpeech("Host how does TURN work", "b",team).target,"a");
  assert.equal(routeSpeech("Can you compare the two approaches, Maya?", "a",team).target,"c");
  assert.equal(routeSpeech("How does a cache work?", "b",team.slice(0,2)).target,"a");
  assert.equal(routeSpeech("Rohit, क्या यह ठीक है?", "b",team).target,"a");
  assert.equal(routeSpeech("Team update. Tell me about caching.", "a",team.slice(0,2)).target,"b");
});
test("Kid leaves ambiguous audiences open; unrelated statements never trigger a follow-up", () => {
  const prior={peer:"b",at:1000};
  for(const q of ["What do you think?", "Rohit Moradiya and Maya, can you help?", "Has Priya mentioned this?", "Anyone know why?"]) {
    assert.equal(routeSpeech(q,"a",team,prior,5000).target,undefined,q);
  }
  assert.equal(routeSpeech("And could you explain why?", "a",team,prior,1500).target,"b");
  assert.equal(routeSpeech("And could you explain why?", "a",team,prior,80000).target,undefined);
  assert.equal(routeSpeech("And we shipped it today.", "a",team,prior,1500).question,false);
  const same=[...team,{id:"d",name:"Priya Singh"}];
  assert.equal(routeSpeech("Priya, what is a cache?", "a",same).target,undefined);
  assert.equal(routeSpeech("Priya Singh, what is a cache?", "a",same).target,"d");
});
test("Kid submits a multipart caption once and an opted-out addressee is never reassigned", () => {
  const posts=[];
  const roster={people:team,enabled:{b:true,c:false}};
  const listener=new SpokenQuestions("a",()=>roster,async(...args)=>posts.push(args),assert.fail);
  listener.words({type:"partial",text:"Priya, how does a queue work"});
  listener.words({type:"final",text:"Priya, how does a queue work?",nonce:"s1"});
  listener.words({type:"final",text:"Give an example as well.",nonce:"s2"});
  listener.words({type:"boundary"});
  listener.flush();
  const questions=posts.filter(p=>p[0]==="kid_question");
  assert.equal(questions.length,1); assert.equal(questions[0][2],"b");assert.deepEqual(questions[0][1].refs,["s1","s2"]);
  assert.ok(posts.some(([kind,,target])=>kind==="kid_preview"&&target==="b"));
  listener.words({type:"final",text:"Maya, can you take the next one?",nonce:"s3"});listener.flush();
  assert.equal(posts.filter(p=>p[0]==="kid_question").length,1);
  listener.words({type:"final",text:"Hey Priya?",nonce:"name"});listener.flush();
  assert.equal(posts.filter(p=>p[0]==="kid_question").length,1);
  listener.words({type:"final",text:"What is a stack?",nonce:"stack"});listener.flush();
  assert.equal(posts.filter(p=>p[0]==="kid_question").at(-1)[2],"b");
  listener.reset();
});
function responseFrom(raw) {
  const bytes=new TextEncoder().encode(raw);
  return new Response(new ReadableStream({start(controller){
    for(let i=0;i<bytes.length;i+=3)controller.enqueue(bytes.slice(i,i+3));controller.close();
  }}));
}
test("Kid decodes streaming UTF-8 split across network frames and detects a truncated answer", async()=>{
  let question="",text="";
  const raw='event: question\r\ndata: {"question":"Why?"}\r\n\r\ndata: {"choices":[{"delta":{"content":"હા"}}]}\n\ndata: [DONE]\n\n';
  await readAnswer(responseFrom(raw), m=>{question=m.question;},s=>{text+=s;});
  assert.equal(question,"Why?");assert.equal(text,"હા");
  await assert.rejects(readAnswer(responseFrom(raw.split("data: [DONE]")[0]),()=>{},()=>{}),/ended early/);
});
