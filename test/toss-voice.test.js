const test = require("node:test");
const assert = require("node:assert/strict");
const { frames } = require("../app/toss-bridge");
const { Listener, recognize } = require("../app/toss-voice");
const tick = () => new Promise(setImmediate);
function feed(mic, loud, quiet) {
  for (let i=0; i<loud+quiet; i++)
    mic.push(Buffer.alloc(640, i<loud ? 12 : 0));
}
test("fragmented OHM1 and OHM2, including packet markers", () => {
  for (const sync of [false,true]) {
    const packet = Buffer.concat([Buffer.from(sync?"OHM2":"OHM1"),
      Buffer.from([16,1,16,0]), Buffer.alloc(sync?4:0,7), Buffer.alloc(640,3)]);
    const parts = [];
    const receive = frames(b=>parts.push(b));
    for (const b of packet) receive(Buffer.from([b]));
    assert.deepEqual(parts,[Buffer.alloc(640,3)]);
  }
  assert.throws(()=>frames(()=>{})(Buffer.alloc(8)));
});
test("quiet stays local, one wake followed by one request, no late result",async()=>{
  const output=[], sizes=[];
  const mic = new Listener(s=>output.push(s),async pcm=>{
    sizes.push(pcm.length);
    return sizes.length===1 ? "야 하나야" : "유튜브 틀어";
  });
  feed(mic,0,450);
  assert.deepEqual(sizes,[]);
  feed(mic,30,20);
  feed(mic,32,35);
  await tick();
  assert.deepEqual(output,["ready","probe 야 하나야"]);
  mic.reply("follow");
  await tick();
  assert.deepEqual(output.slice(2),["transcribing","text 유튜브 틀어","ready"]);
  feed(mic,340,0);
  mic.stop();
  await tick();
  assert.equal(sizes.at(-1),300*640);
  assert.equal(output.at(-1),"ready");
});
test("no follow-up on miss, request expires, network failure stops",async()=>{
  let good = true;
  const out=[];
  const mic = new Listener(s=>out.push(s),async()=>{
    if (!good) throw Error();
    return "Hey Opensky";
  });
  feed(mic,40,20);
  await tick();
  mic.reply("reset");
  assert.equal(out.at(-1),"ready");
  feed(mic,80,20);
  await tick();
  mic.reply("follow");
  feed(mic,0,440);
  assert.equal(out.at(-1),"ready");
  good = false;
  feed(mic,32,20);
  await tick();
  assert.equal(out.at(-1),"error");
});
test("OpenAI receives only a WAV and Korean transcription options (mock)",async()=>{
  const result=await recognize(Buffer.alloc(640),"fixture",new AbortController().signal,async(url,options)=>{
    assert.equal(url,"https://api.openai.com/v1/audio/transcriptions");
    assert.equal(options.redirect,"error");
    assert.equal(options.body.get("model"),"gpt-transcribe");
    assert.equal(options.body.get("languages[]"),"ko");
    assert.equal(options.body.get("file").size,684);
    return {ok:true,json:async()=>({text:"야\n하나야"})};
  });
  assert.equal(result,"야 하나야");
});
test("the first syllable after a quick positive wake check is retained", async()=>{
  const sizes=[];
  const mic=new Listener(()=>{},async pcm=>{ sizes.push(pcm.length); return "야 하나야"; });
  feed(mic,28,20);
  await tick();
  mic.reply("follow");
  feed(mic,17,35);
  await tick();
  assert.equal(sizes[1],52*640);
});
