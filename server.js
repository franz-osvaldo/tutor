import "dotenv/config";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import rateLimit from "express-rate-limit";
import Anthropic from "@anthropic-ai/sdk";
import { SYSTEM_PROMPT, AREAS } from "./prompt.js";

// ---------- Configuración (se puede cambiar en .env) ----------
const PORT = Number(process.env.PORT || 3000);
const MODEL = process.env.MODEL || "claude-opus-5-5";
const EFFORT = process.env.EFFORT || "medium"; // low | medium | high
const MAX_CHARS = Number(process.env.MAX_CHARS || 4000); // por mensaje del estudiante
const MAX_TURNS = Number(process.env.MAX_TURNS || 60); // mensajes por conversación
const DAILY_LIMIT = Number(process.env.DAILY_LIMIT || 3000); // mensajes por día, todo el sitio
const SESSION_TTL_MS = 6 * 60 * 60 * 1000; // conversaciones inactivas 6 h se borran

// Modelos que aceptan "fallbacks": si el modelo declina una respuesta por sus
// filtros de seguridad, la API la reintenta con otro modelo en la misma llamada.
const MODELS_WITH_FALLBACK = new Set([
  "claude-opus-5-5",
  "claude-opus-5",
  "claude-sonnet-5-5",
  "claude-fable-5-2",
  "claude-fable-5-1",
]);

const here = path.dirname(fileURLToPath(import.meta.url));
const client = new Anthropic(); // lee ANTHROPIC_API_KEY del entorno

// ---------- Conversaciones en memoria ----------
// sessionId -> { messages, carrera, lastUsed, busy }
// Se pierden si el servidor se reinicia; para esta etapa es suficiente.
const sessions = new Map();

setInterval(() => {
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (now - s.lastUsed > SESSION_TTL_MS) sessions.delete(id);
  }
}, 10 * 60 * 1000).unref();

// Límite diario global, para que un enlace abierto no dispare el gasto.
let day = new Date().toDateString();
let usedToday = 0;
function takeDailyQuota() {
  const today = new Date().toDateString();
  if (today !== day) {
    day = today;
    usedToday = 0;
  }
  if (usedToday >= DAILY_LIMIT) return false;
  usedToday++;
  return true;
}

// ---------- App ----------
const app = express();
app.set("trust proxy", 1); // detrás de nginx: usar la IP real del estudiante
app.use(express.json({ limit: "64kb" }));
app.use(express.static(path.join(here, "public")));

const sessionLimiter = rateLimit({ windowMs: 10 * 60 * 1000, limit: 20 });
const chatLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: Number(process.env.MESSAGES_PER_10_MIN || 40),
  message: { error: "Estás enviando muchos mensajes seguidos. Espera unos minutos." },
});

app.get("/api/config", (_req, res) => {
  res.json({ areas: AREAS, maxChars: MAX_CHARS, maxTurns: MAX_TURNS });
});

app.post("/api/session", sessionLimiter, (req, res) => {
  const area = AREAS.find((a) => a.id === req.body?.areaId);
  // Solo se acepta una carrera de la lista del área: nada de texto libre en el contexto.
  const carrera = area?.carreras.find((c) => c.nombre === req.body?.carrera)?.nombre ?? null;
  const id = crypto.randomUUID();
  sessions.set(id, { messages: [], area, carrera, lastUsed: Date.now(), busy: false });
  res.json({ sessionId: id });
});

app.post("/api/chat", chatLimiter, async (req, res) => {
  const { sessionId, message } = req.body ?? {};
  const s = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;

  if (!s) return res.status(404).json({ error: "session_expired" });
  if (typeof message !== "string" || !message.trim()) {
    return res.status(400).json({ error: "Escribe un mensaje." });
  }
  if (message.length > MAX_CHARS) {
    return res.status(400).json({ error: `El mensaje es muy largo (máximo ${MAX_CHARS} caracteres).` });
  }
  if (s.busy) return res.status(409).json({ error: "Espera a que el tutor termine de responder." });
  const userTurns = s.messages.filter((m) => m.role === "user").length;
  if (userTurns >= MAX_TURNS) {
    return res.status(429).json({
      error: "Esta conversación llegó a su límite de mensajes. Pulsa «Nueva conversación» y cuéntale al tutor dónde quedaste.",
    });
  }
  if (!takeDailyQuota()) {
    return res.status(429).json({ error: "Se alcanzó el límite de uso de hoy. Vuelve a intentarlo mañana." });
  }

  s.busy = true;
  s.lastUsed = Date.now();

  // La conversación solo crece (nunca se edita lo anterior): así la API
  // reutiliza la caché y el razonamiento previo del modelo sigue siendo válido.
  const newTurn = [{ role: "user", content: message }];
  if (s.messages.length === 0 && s.carrera) {
    newTurn.push({
      role: "system",
      content: `Contexto: la persona estudió o estudia ${s.carrera} (área ${s.area.nombre}). Usa ejemplos y situaciones propios de esa carrera cuando ayuden, pero no asumas por eso su nivel ni que domina el vocabulario técnico.`,
    });
  } else if (s.messages.length === 0 && s.area?.carreras.length) {
    newTurn.push({
      role: "system",
      content: `Contexto: la persona es del área ${s.area.nombre} (carreras como ${s.area.carreras.map((c) => c.nombre).join(", ")}). Usa ejemplos de esa área cuando ayuden, sin asumir por eso su nivel.`,
    });
  }
  // Cerca del límite, el tutor empieza a cerrar y deja un resumen para retomar.
  if (MAX_TURNS >= 5 && userTurns + 1 === MAX_TURNS - 2) {
    newTurn.push({
      role: "system",
      content:
        "A esta conversación le quedan 3 mensajes de la persona, contando este. Empieza a cerrar: ayúdale a consolidar lo que aprendió. En tu respuesta al último mensaje, deja un resumen breve de dónde quedó y qué le faltaría, para que pueda retomarlo en una conversación nueva.",
    });
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no", // nginx: no acumular la respuesta
  });
  const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);

  const params = {
    model: MODEL,
    max_tokens: 16000,
    output_config: { effort: EFFORT },
    cache_control: { type: "ephemeral" },
    system: SYSTEM_PROMPT,
    messages: [...s.messages, ...newTurn],
  };
  if (MODELS_WITH_FALLBACK.has(MODEL)) {
    params.betas = ["server-side-fallback-2026-07-01"];
    params.fallbacks = "default";
  }

  const stream = client.beta.messages.stream(params);
  res.on("close", () => {
    if (!res.writableFinished) stream.abort(); // el estudiante cerró la pestaña
  });
  stream.on("text", (text) => send({ type: "text", text }));

  try {
    const final = await stream.finalMessage();

    if (final.stop_reason === "refusal") {
      send({
        type: "error",
        message: "El tutor no puede responder a ese mensaje. Intenta formularlo de otra manera.",
      });
    } else {
      s.messages.push(...newTurn, { role: "assistant", content: final.content });
      const u = final.usage;
      console.log(
        `[chat] ${sessionId.slice(0, 8)} in=${u.input_tokens} cache_read=${u.cache_read_input_tokens ?? 0} out=${u.output_tokens} hoy=${usedToday}`,
      );
    }
    send({ type: "done" });
  } catch (err) {
    if (!res.writableEnded) send({ type: "error", message: friendlyError(err) });
    if (!(err instanceof Anthropic.APIUserAbortError)) console.error("[chat] error:", err);
  } finally {
    s.busy = false;
    s.lastUsed = Date.now();
    if (!res.writableEnded) res.end();
  }
});

function friendlyError(err) {
  if (err instanceof Anthropic.RateLimitError) {
    return "Hay mucha demanda en este momento. Espera un minuto y vuelve a intentarlo.";
  }
  if (err instanceof Anthropic.AuthenticationError) {
    return "El servidor no está bien configurado (clave de API). Avisa a tu docente.";
  }
  if (err instanceof Anthropic.APIError && err.status === 529) {
    return "El servicio está sobrecargado. Intenta de nuevo en unos minutos.";
  }
  return "Ocurrió un problema al responder. Intenta de nuevo.";
}

app.listen(PORT, () => {
  console.log(`Tutor socrático en http://localhost:${PORT} (modelo ${MODEL}, effort ${EFFORT})`);
});
