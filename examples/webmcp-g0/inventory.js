// Local compatibility spike only. A single owner-approved public read with a fixed schema.
// Neither a general adapter nor a replacement for the browser's consumer API.
export async function mount(endpoint) {
  const chat = document.createElement("dewee-chat");
  const counts = { native: 0, write: 0, manual: 0 };
  const stock = 100 + crypto.getRandomValues(new Uint32Array(1))[0] % 900;
  const schema = {
    type: "object", properties: { sku: { type: "string", enum: ["G0"] } },
    required: ["sku"], additionalProperties: false,
  };
  const description = "Look up the public stock count for SKU G0.";
  const replies = [];
  let hidden = 0;
  chat.addEventListener("dewee:reply", ({ detail }) => {
    replies.push({ call: detail.content.includes("```dewee-action"), grounded: new RegExp(`\\b${stock}\\b`).test(detail.content) });
  });
  chat.addEventListener("dewee:send", ({ detail }) => {
    if (detail.auto && detail.message.startsWith("```dewee-action-result")) hidden++;
  });
  chat.configure({ endpoint, maxActionRounds: 1 });
  chat.registerActions({
    name: "manual_stock", description: "Manual stock lookup for SKU G0.", sensitivity: "read",
    parameters: schema, handler: () => { counts.manual++; return { stock }; },
  });

  const mc = document.modelContext;
  const ctrl = new AbortController();
  const methods = ["registerTool", "getTools", "executeTool"].filter(k => typeof mc?.[k] === "function");
  let shape = {};
  if (isSecureContext && window === top && methods.length === 3) {
    await mc.registerTool({
      name: "check_stock", description, inputSchema: schema, annotations: { readOnlyHint: true },
      execute: ({ sku }) => {
        counts.native++;
        if (sku !== "G0") throw new Error("Invalid SKU");
        return { stock };
      },
    }, { signal: ctrl.signal });
    await mc.registerTool({
      name: "set_stock", description: "Disallowed write", inputSchema: schema,
      execute: () => { counts.write++; throw new Error("Denied"); },
    }, { signal: ctrl.signal });

    const tools = await mc.getTools();
    const matches = tools.filter(t => t.name === "check_stock");
    const tool = matches[0];
    const here = document;
    const source = tool?.source === window ? "source" : tool?.window === window ? "window" : null;
    shape = {
      discovered: tools.length, source, sameOrigin: tool?.origin === location.origin,
      schema: typeof tool?.inputSchema, type: tool?.constructor?.name,
    };
    // Reject the old dictionary API: a stale handle may invoke a replacement.
    if (matches.length === 1 && source && shape.sameOrigin && shape.type === "Tool" &&
        JSON.stringify(tool.inputSchema) === JSON.stringify(schema)) {
      const revoke = () => {
        chat.unregisterAction("check_stock");
        ctrl.abort();
      };
      addEventListener("pagehide", revoke, { once: true });
      mc.addEventListener("toolchange", revoke, { once: true });
      chat.registerActions({
        name: "check_stock", description, sensitivity: "read", parameters: schema,
        async handler(args, { signal }) {
          const active = () => !ctrl.signal.aborted && !signal.aborted && document === here &&
            chat.isConnected && mc === document.modelContext && tool[source] === window && tool.origin === location.origin;
          if (!active() || counts.native) throw new Error("Unavailable");
          const raw = await mc.executeTool(tool, args, { signal });
          shape.result = typeof raw;
          if (!active() || typeof raw !== "string" || raw.length > 100) throw new Error("Invalid result");
          const data = JSON.parse(raw);
          if (data?.stock !== stock) throw new Error("Invalid count");
          return { stock: data.stock };
        },
      });
    }
  }
  document.body.append(chat);
  document.getElementById("status").textContent = chat.actionNames.join(", ");
  window.fixture = {
    chat, revoke: () => ctrl.abort(),
    snapshot: () => ({ methods, shape, actions: chat.actionNames, counts, replies, hidden, diagnostics: chat.diagnostics() }),
  };
}
