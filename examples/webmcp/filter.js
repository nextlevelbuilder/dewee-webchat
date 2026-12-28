// Disposable, reversible view change for the live G2/G3 acceptance check.
// It neither makes a purchase nor stores a preference.
export async function mount(endpoint, agent, transport, scenario) {
  const chat = document.createElement("dewee-chat");
  const inputSchema = {
    type: "object", properties: { filter: { type: "string", enum: ["all", "open"] } },
    required: ["filter"], additionalProperties: false,
  };
  const name = "set_filter";
  const description = "Show all stores or only open stores in this tab.";
  const effect = "Only this tab changes. Select All to undo.";
  const lifetime = new AbortController();
  const status = document.getElementById("status");
  const reset = document.createElement("button");
  reset.textContent = "All";
  const show = filter => { status.textContent = filter === "open" ? "Open stores" : "All stores"; };
  reset.onclick = () => show("all");
  show("all");
  status.after(reset);
  let calls = 0;
  if (document.modelContext?.registerTool) {
    await document.modelContext.registerTool({
      name, description, inputSchema,
      annotations: { readOnlyHint: false, consequentialHint: false },
      execute({ filter }) {
        if (!["open", "all"].includes(filter)) throw Error("Invalid selection");
        calls++;
        show(filter);
        // Exercise an uncertain result after the visible effect, with a real Tool.
        if (scenario === "unknown") throw Error("Fixture lost the receipt");
        return { updated: true };
      },
    }, { signal: lifetime.signal });
  }
  addEventListener("pagehide", () => lifetime.abort(), { once: true });
  chat.configure({
    endpoint, agent, maxActionRounds: 1,
    webMcp: {
      origin: location.origin, endpoint, agent, transport,
      tools: [{ name, description, inputSchema, sensitivity: "mutate", effect, output: { updated: "boolean" } }],
    },
  });
  document.body.append(chat);
  window.fixture = { chat, snapshot: () => ({ calls, selection: status.textContent, effect }) };
}
