import "dotenv/config";
import { createApp } from "./src/app";
import { connectToDatabase, disconnectFromDatabase } from "./src/config/mongoose";
import { resetAiRateLimit } from "./src/shared/middleware/ai-rate-limit";
import { setGeminiClientForTesting } from "./src/services/ai";

// Deterministic Gemini stub so the response is a real success path,
// not a live quota call.
const fakeClient = {
  models: {
    generateContent: async () => ({
      text: "I found 1 matching listing: ID-123",
    }),
  },
};
setGeminiClientForTesting(fakeClient);

await connectToDatabase();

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
  ["widget first message (no conversation)", '{"message":"phone"}'],
  ["widget empty conversation", '{"message":"phone","conversation":[]}'],
  ["widget multi-turn valid", '{"message":"find phone","conversation":[{"role":"user","text":"hi"},{"role":"assistant","text":"hello"},{"role":"user","text":"find phone"}]}'],
  ["valid + 11 conversation", '{"message":"phone","conversation":' + JSON.stringify(Array.from({length:11},()=>({role:"user",text:"hi"}))) + '}'],
  ["empty message (should be 400)", '{"message":""}'],
];

const out = [];
for (const [name, raw] of cases) {
  resetAiRateLimit();
  const r = await postRaw(raw);
  out.push(`${r.status} | ${name}\n   ${r.body.slice(0, 300)}\n\n`);
}
console.log(out.join("\n"));

server.close();
await disconnectFromDatabase();
process.exit(0);
