// The tools a test's request carries, as an MCP server on stdin/stdout: `claude -p` only takes custom tools that way.
// It names and describes them; the test runs the real thing itself, so a call here answers "ok" and nothing happens.
// argv[2] = a JSON file with the request's tools ({ name, description, input_schema }).
const fs = require("node:fs");
const readline = require("node:readline");

const tools = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).map((t) => ({ name: t.name, description: t.description || "", inputSchema: t.input_schema || { type: "object", properties: {} } }));
const reply = (id, result) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  if (m.id === undefined) return; // a notification
  if (m.method === "initialize") return reply(m.id, { protocolVersion: m.params?.protocolVersion || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "test", version: "1" } });
  if (m.method === "tools/list") return reply(m.id, { tools });
  if (m.method === "tools/call") return reply(m.id, { content: [{ type: "text", text: "ok" }] });
  reply(m.id, {});
});
