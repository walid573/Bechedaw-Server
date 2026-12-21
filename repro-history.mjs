import "dotenv/config";
import { createApp } from "./src/app";
import { connectToDatabase, disconnectFromDatabase } from "./src/config/mongoose";
import { resetAiRateLimit } from "./src/shared/middleware/ai-rate-limit";
import { setGeminiClientForTesting } from "./src/services/ai";

const fakeClient = {
  models: { generateContent: async () => ({ text: "I found a listing." }) },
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

// Simulate the widget: every turn sends message + FULL prior history
// (all previous user+assistant messages), which grows by 2 per exchange.
const out = [];
let history = [];
for (let turn = 1; turn <= 9; turn++) {
  resetAiRateLimit();
  const body = JSON.stringify({
    message: `question ${turn}`,
    conversation: history,
  });
  const r = await postRaw(body);
  out.push(
    `turn ${turn}: history=${history.length} msgs -> ${r.status} ${r.body.slice(0, 120)}`,
  );
  // widget appends user then assistant to its local messages after success
  if (r.status === 200) {
    history = [...history, { role: "user", text: `question ${turn}` }, { role: "assistant", text: "I found a listing." }];
  } else {
    // On validation failure the widget does NOT append, but a real widget still
    // records the user message. Simulate worst case: history still grows.
    history = [...history, { role: "user", text: `question ${turn}` }];
  }
}
console.log(out.join("\n"));
server.close();
await disconnectFromDatabase();
process.exit(0);
