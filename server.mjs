import { createServer } from "node:http";
import "dotenv/config";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { insightRequestStatus, localRequestAllowed, validateInsightInput, validateInsightOutput } from "./server-policy.mjs";

const port = Number(process.env.PORT ?? 5173);
const hosted = process.env.RENDER === "true";
const isProduction = hosted || process.env.NODE_ENV === "production";
const host = hosted ? "0.0.0.0" : "127.0.0.1";
if(!Number.isInteger(port)||port<1||port>65535)throw Error("Invalid port.");
const contentTypes = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml" };

function json(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff" });
  res.end(JSON.stringify(body));
}

function extractText(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(extractText).join("\n");
  if (!value || typeof value !== "object") return "";
  return typeof value.text === "string" ? value.text : extractText(value.content);
}

async function bodyJson(req) {
  let raw = "", bytes=0;
  for await (const chunk of req) {
    bytes+=chunk.length;
    raw += chunk;
    if (bytes > 20_000) throw new Error("Insight input is too large.");
  }
  return JSON.parse(raw || "{}");
}

async function createInsights(input) {
  const apiUrl = process.env.AI_API_URL;
  const apiKey = process.env.AI_API_KEY;
  if (!apiUrl || !apiKey) throw new Error("AI insights are unavailable in this local run because no server-side model credential is configured.");
  const schema = { name: "productivity_insights", strict: true, schema: { type: "object", properties: { summary: { type: "string" }, patterns: { type: "array", items: { type: "string" }, maxItems: 3 }, suggestions: { type: "array", items: { type: "object", properties: { title: { type: "string" }, action: { type: "string" }, why: { type: "string" } }, required: ["title", "action", "why"], additionalProperties: false }, maxItems: 3 }, boundary: { type: "string" } }, required: ["summary", "patterns", "suggestions", "boundary"], additionalProperties: false } };
  const response = await fetch(`${apiUrl}/v1/chat/completions`, { method: "POST", redirect:"error", signal:AbortSignal.timeout(20_000), headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" }, body: JSON.stringify({ model: "gpt-5-mini", max_completion_tokens: 900, response_format: { type: "json_schema", json_schema: schema }, messages: [{ role: "system", content: "Give practical, non-medical productivity suggestions based only on aggregate dashboard signals. Do not infer identity, personal habits, health, mental state, or private content. Do not claim causality. Return concise JSON only." }, { role: "user", content: `Analyze these privacy-minimized dashboard aggregates: ${JSON.stringify(input)}` }] }) });
  if (!response.ok) throw new Error("The AI insight service did not respond successfully.");
  const payload = await response.json();
  const text = extractText(payload.choices?.[0]?.message?.content);
  if (!text) throw new Error("The AI insight service returned no visible result.");
  return validateInsightOutput(JSON.parse(text));
}

let insightInProgress=false;
async function route(req, res) {
  if(!hosted&&!localRequestAllowed(req,port)){json(res,403,{error:"Local dashboard requests must use localhost."});return true;}
  if(new URL(req.url,"http://localhost").pathname!=="/api/insights")return false;
  // Hosted dashboard is static-only; never spend server credentials for anonymous callers.
  const status=insightRequestStatus(req,port,hosted);
  if(status!==200){json(res,status,{error:status===503?"AI insights require your own local dashboard installation.":status===405?"Use POST.":"AI insights require a same-origin local JSON request."});return true;}
  let input;
  try{input=validateInsightInput(await bodyJson(req));}catch{json(res,400,{error:"Invalid aggregate input."});return true;}
  if(insightInProgress){json(res,429,{error:"Another insight request is in progress."});return true;}
  insightInProgress=true;
  try{json(res,200,await createInsights(input));}
  catch{json(res,503,{error:"AI insights are unavailable. Check your local model configuration."});}
  finally{insightInProgress=false;}
  return true;
}
const app = createServer(async (req, res) => {
  if (await route(req, res)) return;
  if(!["GET","HEAD"].includes(req.method)){res.writeHead(405,{Allow:"GET, HEAD"});res.end();return;}
  const requestPath = new URL(req.url, "http://localhost").pathname;
  const safePath = normalize(requestPath).replace(/^([.][.][/\\])+/, "");
  const target = requestPath.includes(".") ? join(process.cwd(), "dist", safePath) : join(process.cwd(), "dist", "index.html");
  try { const content = await readFile(target); res.writeHead(200, { "Content-Type": contentTypes[extname(target)] ?? "application/octet-stream", "X-Content-Type-Options":"nosniff" }); res.end(req.method==="HEAD"?undefined:content); }
  catch { res.writeHead(404); res.end("Not found"); }
});

if (!isProduction) {
  const { createServer: createViteServer } = await import("vite");
  const vite = await createViteServer({ server: { middlewareMode: true }, appType: "spa" });
  app.removeAllListeners("request");
  app.on("request", async (req, res) => {
    if (await route(req, res)) return;
    vite.middlewares(req, res);
  });
}

app.requestTimeout=30_000;
app.headersTimeout=15_000;
app.listen(port, host, () => console.log(`Digital Life Dashboard running at http://${host}:${port}`));
