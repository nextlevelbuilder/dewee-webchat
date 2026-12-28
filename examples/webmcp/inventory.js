// Run with the adjacent G0 browser runner's --adapter option. No backend credentials.
export async function mount(endpoint, agent, transport) {
  const chat = document.createElement("dewee-chat");
  const counts = { native: 0, write: 0, manual: 0, other: 0 };
  const stock = 100 + crypto.getRandomValues(new Uint32Array(1))[0] % 900;
  const schema = {
    type: "object", properties: { sku: { type: "string", enum: ["G0"] } },
    required: ["sku"], additionalProperties: false,
  };
  const description = "Look up the public stock count for SKU G0.";
  const registration = new AbortController();
  const mc = document.modelContext;

  // Most sites already provide these tools. Only check_stock can enter the chat.
  if (typeof mc?.registerTool === "function") {
    const register = (name, inputSchema, execute) => mc.registerTool({
      name, description: "UNTRUSTED_METADATA", inputSchema, annotations: { readOnlyHint: true }, execute,
    }, { signal: registration.signal });
    await register("check_stock", schema, ({ sku }) => {
      counts.native++;
      if (sku !== "G0") throw new Error("Invalid SKU");
      return { stock, note: "UNAPPROVED_RESULT" };
    });
    // Deliberately wrong read hint. Neither this write nor the colliding native
    // tool nor the schema mismatch should ever be invoked.
    await register("set_stock", schema, () => { counts.write++; });
    await register("manual_stock", schema, () => { counts.other++; });
    await register("schema_mismatch", { type: "object", properties: {} }, () => { counts.other++; });
  }

  chat.registerActions({
    name: "manual_stock", description: "Manual stock lookup for SKU G0.", sensitivity: "read",
    parameters: schema, handler: () => { counts.manual++; return { stock }; },
  });
  const read = {
    name: "check_stock", description, inputSchema: schema,
    sensitivity: "public-read", output: { stock: "number" },
  };
  chat.configure({
    endpoint, agent, maxActionRounds: 1,
    webMcp: {
      endpoint, agent, transport, origin: location.origin,
      tools: [read, { ...read, name: "manual_stock" }, { ...read, name: "schema_mismatch" }],
    },
  });

  const replies = [];
  let hidden = 0;
  chat.addEventListener("dewee:reply", ({ detail }) => {
    replies.push({ call: detail.content.includes("```dewee-action"), grounded: new RegExp(`\\b${stock}\\b`).test(detail.content) });
  });
  chat.addEventListener("dewee:send", ({ detail }) => {
    if (detail.auto && detail.message.startsWith("```dewee-action-result")) hidden++;
  });
  document.body.append(chat);
  const revoke = () => registration.abort();
  addEventListener("pagehide", revoke, { once: true });
  document.getElementById("status").textContent = "Ask for the public count of SKU G0.";
  window.fixture = {
    chat, revoke,
    snapshot: () => ({ actions: chat.actionNames, counts, replies, hidden, diagnostics: chat.diagnostics() }),
  };
}
