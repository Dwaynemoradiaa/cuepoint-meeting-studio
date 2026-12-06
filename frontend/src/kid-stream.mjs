// Both runtimes use an authenticated private POST. Only this connection carries answer tokens.
export async function readAnswer(response, onQuestion, onText) {
  if (!response.ok) {
    const failure = await response.json().catch(() => ({}));
    throw Error(failure.detail || "Kid could not open this answer.");
  }
  if (!response.body) throw Error("The answer stream is unavailable in this browser.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "", event = "", data = [], content = false, done = false, finishReason = "";
  function dispatch() {
    const raw = data.join("\n");
    data = [];
    const type = event;
    event = "";
    if (!raw) return;
    if (raw === "[DONE]") { done = true; return; }
    const part = JSON.parse(raw);
    if (type === "question") { onQuestion(part); return; }
    if (part.error) throw Error("The model interrupted this answer. You can try again.");
    const choice = part.choices?.[0];
    const token = choice?.delta?.content;
    if (typeof token === "string" && token) { content = true; onText(token); }
    if (choice?.finish_reason) finishReason = choice.finish_reason;
  }
  function line(value) {
    if (value.endsWith("\r")) value = value.slice(0,-1);
    if (!value) dispatch();
    else if (value.startsWith("event:")) event = value.slice(6).trim();
    else if (value.startsWith("data:")) data.push(value.slice(5).replace(/^ /,""));
  }
  try {
    while (!done) {
      const chunk = await reader.read();
      buffer += decoder.decode(chunk.value, {stream:!chunk.done});
      let end = buffer.indexOf("\n");
      while (end >= 0) {
        line(buffer.slice(0,end));
        buffer = buffer.slice(end+1);
        end = buffer.indexOf("\n");
      }
      if (chunk.done) { if (buffer) line(buffer); dispatch(); break; }
    }
    if (finishReason === "length") throw Error("The model reached its answer limit.");
    if (finishReason && finishReason !== "stop") throw Error("The model stopped before finishing this answer.");
    if (!content || (!done && finishReason !== "stop")) throw Error("The answer stream ended early. You can try again.");
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
