import "dotenv/config";
import { createApp } from "./src/app";
import { resetAiRateLimit } from "./src/shared/middleware/ai-rate-limit";

const app = createApp();
resetAiRateLimit();

const server = app.listen(0, "127.0.0.1");
const port = server.address().port;

async function postRaw(bodyString) {
  const res = await fetch(`http://127.0.0.1:${port}/api/v1/ai/assistant`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: bodyString,
  });
  return { status: res.status, body: await res.text() };
}

const cases = [
  ["widget first message (empty conversation)", '{"message":"phone","conversation":[]}'],
  ["conversation null", '{"message":"phone","conversation":null}'],
  ["conversation missing entirely", '{"message":"phone"}'],
  ["extra key inside conversation msg", '{"message":"phone","conversation":[{"role":"user","text":"hi","extra":1}]}'],
  ["conversation with assistant role", '{"message":"phone","conversation":[{"role":"assistant","text":"hi"}]}'],
  ["role number", '{"message":"phone","conversation":[{"role":0,"text":"hi"}]}'],
  ["message number", '{"message":123}'],
  ["message whitespace only", '{"message":"   "}'],
  ["conversation array containing null", '{"message":"phone","conversation":[null]}'],
  ["conversation as string", '{"message":"phone","conversation":"hi"}'],
  ["empty body object", '{}'],
  ["message null", '{"message":null}'],
  ["conversation message text null", '{"message":"phone","conversation":[{"role":"user","text":null}]}'],
  ["conversation 11 messages", '{"message":"phone","conversation":' + JSON.stringify(Array.from({length:11},()=>({role:"user",text:"hi"}))) + '}'],
];

const out = [];
for (const [name, raw] of cases) {
  const r = await postRaw(raw);
  out.push(`${r.status} | ${name}\n   ${r.body.slice(0, 300)}\n\n`);
}
console.log(out.join("\n"));
server.close();
process.exit(0);
