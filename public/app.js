const STORAGE_KEY = "tutor-socratico";

const $ = (id) => document.getElementById(id);
const messagesEl = $("messages");
const form = $("composer");
const input = $("input");
const sendBtn = $("send");
const newChatBtn = $("newChat");

const SALUDO =
  "Hola, soy tu tutor. No te daré las respuestas: te haré preguntas y te daré pistas para que llegues a ellas por tu cuenta. Así lo que aprendes se queda contigo. Si en algún momento te atascas, pídeme una pista o escribe «explícamelo».\n\n" +
  "Para usar ejemplos cercanos a ti, **¿qué estudiaste?**";

// Estado guardado en el navegador para que recargar la página no borre el chat.
// { sessionId, areaId, carrera, eleccion, transcript: [{ role: "student" | "tutor", text }] }
// "eleccion" es la opción que tocó la persona ("Psicología", "Otra carrera");
// queda en null si empezó a escribir sin elegir.
let state = load();
let areas = [];
let maxTurns = 60;
let busy = false;
const AVISO_DESDE = 10; // mostrar cuántos mensajes quedan cuando falten estos o menos

init();

async function init() {
  try {
    const cfg = await fetch("/api/config").then((r) => r.json());
    if (!Array.isArray(cfg.areas)) throw new Error("respuesta sin áreas");
    areas = cfg.areas;
    input.maxLength = cfg.maxChars;
    if (cfg.maxTurns > 0) maxTurns = cfg.maxTurns;
  } catch {
    notice("No se pudo cargar la página. Revisa tu conexión y recarga.");
    return;
  }
  render();
}

newChatBtn.addEventListener("click", () => {
  if (state?.transcript.length && !confirm("¿Empezar una conversación nueva? La actual se borrará.")) return;
  reset();
});

// Dibuja la conversación completa a partir del estado.
function render() {
  messagesEl.innerHTML = "";
  newChatBtn.hidden = !state;
  // Etiqueta visible de personalización: solo cuando hay una carrera elegida.
  $("adaptado").hidden = !state?.carrera;
  $("adaptadoCarrera").textContent = state?.carrera || "";
  addBubble("tutor", SALUDO);
  if (!state) {
    showCareerPicker();
  } else {
    if (state.eleccion) {
      addBubble("student", state.eleccion);
      addBubble("tutor", followUp());
    }
    if (!state.transcript.length) showSuggestions();
    for (const m of state.transcript) addBubble(m.role, m.text);
  }
  updateLimit();
  input.focus();
}

// Mensajes restantes en esta conversación (el servidor aplica el mismo límite).
function remainingTurns() {
  const sent = state ? state.transcript.filter((m) => m.role === "student").length : 0;
  return Math.max(0, maxTurns - sent);
}

function updateLimit() {
  const el = $("limite");
  const left = remainingTurns();
  const ended = left === 0;
  input.disabled = ended;
  sendBtn.disabled = ended || busy;
  input.placeholder = ended ? "Esta conversación terminó" : "Escribe tu pregunta o tu respuesta…";
  el.classList.toggle("fin", ended);
  if (ended) {
    el.textContent = "Llegaste al límite de esta conversación. Pulsa «Nueva conversación» y cuéntale al tutor dónde quedaste: su último mensaje tiene un resumen.";
  } else if (left <= AVISO_DESDE) {
    el.textContent = left === 1
      ? "Te queda 1 mensaje en esta conversación."
      : `Te quedan ${left} mensajes en esta conversación.`;
  }
  el.hidden = !ended && left > AVISO_DESDE;
}

function followUp() {
  return state.carrera
    ? `Perfecto, usaré ejemplos de ${state.carrera}. ¿Qué quieres entender hoy? Elige una de estas ideas o escribe tu propia pregunta.`
    : "De acuerdo. Cuando me hagas tu pregunta, cuéntame qué estudiaste o a qué te dedicas, así uso ejemplos cercanos. Puedes empezar con una de estas ideas o escribir la tuya.";
}

// Carreras como opciones dentro del chat, agrupadas por área.
function showCareerPicker() {
  const picker = document.createElement("div");
  picker.className = "career-picker";
  picker.id = "suggestions";
  for (const area of areas.filter((a) => a.carreras.length)) {
    const group = document.createElement("div");
    const label = document.createElement("p");
    label.className = "group-label";
    label.textContent = area.nombre;
    const chips = document.createElement("div");
    chips.className = "suggestions";
    for (const c of area.carreras) chips.appendChild(chip(c.nombre, () => choose(area.id, c.nombre, c.nombre)));
    group.append(label, chips);
    picker.appendChild(group);
  }
  const other = document.createElement("div");
  other.className = "suggestions";
  const otherChip = chip("Otra carrera", () => choose("general", null, "Otra carrera"));
  otherChip.classList.add("chip-skip");
  other.appendChild(otherChip);
  picker.appendChild(other);
  messagesEl.appendChild(picker);
}

async function choose(areaId, carrera, eleccion) {
  if (busy) return;
  const chips = messagesEl.querySelectorAll("#suggestions button");
  for (const b of chips) b.disabled = true;
  if (await createSession(areaId, carrera, eleccion)) {
    render();
  } else {
    for (const b of chips) b.disabled = false;
    notice("No se pudo iniciar la conversación. Revisa tu conexión e inténtalo de nuevo.");
  }
}

async function createSession(areaId, carrera, eleccion) {
  try {
    const r = await fetch("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ areaId, carrera }),
    });
    if (!r.ok) throw new Error();
    const { sessionId } = await r.json();
    state = { sessionId, areaId, carrera, eleccion, transcript: [] };
    save();
    newChatBtn.hidden = false;
    return true;
  } catch {
    return false;
  }
}

function showSuggestions() {
  // Preguntas de la carrera elegida; si no eligió una, las generales.
  const area = areas.find((a) => a.id === state.areaId) || areas.find((a) => a.id === "general");
  if (!area) return;
  const carrera = area.carreras.find((c) => c.nombre === state.carrera);
  const preguntas = carrera?.preguntas?.length ? carrera.preguntas : area.preguntas;
  const wrap = document.createElement("div");
  wrap.className = "suggestions";
  wrap.id = "suggestions";
  for (const q of preguntas) {
    wrap.appendChild(chip(q, () => {
      if (busy) return;
      input.value = q;
      form.requestSubmit();
    }));
  }
  messagesEl.appendChild(wrap);
}

function chip(text, onClick) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "chip";
  b.textContent = text;
  b.addEventListener("click", onClick);
  return b;
}

function reset() {
  localStorage.removeItem(STORAGE_KEY);
  state = null;
  render();
}

// ---------- Envío ----------
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    form.requestSubmit();
  }
});
input.addEventListener("input", autoGrow);

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text || busy) return;

  // Si escribió sin elegir carrera, se crea la sesión sin contexto de carrera.
  if (!state) {
    setBusy(true);
    const ok = await createSession("general", null, null);
    setBusy(false);
    if (!ok) {
      notice("No se pudo iniciar la conversación. Revisa tu conexión e inténtalo de nuevo.");
      return;
    }
  }

  input.value = "";
  autoGrow();
  $("suggestions")?.remove();
  addBubble("student", text);
  setBusy(true);

  const bubble = addBubble("tutor", "");
  bubble.innerHTML = '<span class="typing"><span></span><span></span><span></span></span>';
  let reply = "";

  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: state.sessionId, message: text }),
    });

    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      bubble.remove();
      if (data.error === "session_expired") {
        notice("Esta conversación expiró en el servidor. Pulsa «Nueva conversación» para empezar otra.");
      } else {
        notice(data.error || "No se pudo enviar el mensaje.");
        input.value = text; // devolver el texto para reenviarlo
      }
      return;
    }

    // Leer la respuesta en tiempo real (Server-Sent Events).
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let failed = null;

    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf("\n\n")) !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 2);
        if (!line.startsWith("data:")) continue;
        const evt = JSON.parse(line.slice(5));
        if (evt.type === "text") {
          reply += evt.text;
          bubble.innerHTML = renderMarkdown(reply);
          scrollDown();
        } else if (evt.type === "error") {
          failed = evt.message;
        }
      }
    }

    if (failed || !reply) {
      bubble.remove();
      notice(failed || "No llegó respuesta. Intenta de nuevo.");
      input.value = text;
      return;
    }

    state.transcript.push({ role: "student", text }, { role: "tutor", text: reply });
    save();
    updateLimit();
  } catch {
    bubble.remove();
    notice("Se perdió la conexión. Intenta de nuevo.");
    input.value = text;
  } finally {
    setBusy(false);
  }
});

function setBusy(b) {
  busy = b;
  const ended = remainingTurns() === 0;
  sendBtn.disabled = b || ended;
  if (!b && !ended) input.focus();
}

// ---------- Utilidades de interfaz ----------
function addBubble(role, text) {
  const div = document.createElement("div");
  div.className = `msg ${role}`;
  if (role === "tutor") div.innerHTML = renderMarkdown(text);
  else div.textContent = text;
  messagesEl.appendChild(div);
  scrollDown();
  return div;
}

function notice(text) {
  const div = document.createElement("div");
  div.className = "msg notice";
  div.textContent = text;
  messagesEl.appendChild(div);
  scrollDown();
}

function scrollDown() {
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function autoGrow() {
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight}px`;
}

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORAGE_KEY));
    return s && s.sessionId && Array.isArray(s.transcript) ? s : null;
  } catch {
    return null;
  }
}

function save() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

// Markdown mínimo y seguro: primero se escapa todo el HTML y después se
// aplican negritas, cursivas, código y listas.
function renderMarkdown(src) {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const inline = (s) =>
    esc(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>");

  const out = [];
  const parts = src.split(/```/);
  parts.forEach((part, i) => {
    if (i % 2 === 1) {
      const code = part.replace(/^[^\n]*\n/, ""); // quitar el nombre del lenguaje
      out.push(`<pre><code>${esc(code)}</code></pre>`);
      return;
    }
    for (const block of part.split(/\n{2,}/)) {
      const lines = block.split("\n").filter((l) => l.trim());
      if (!lines.length) continue;
      if (lines.every((l) => /^\s*[-*•]\s+/.test(l))) {
        out.push(`<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*[-*•]\s+/, ""))}</li>`).join("")}</ul>`);
      } else if (lines.every((l) => /^\s*\d+[.)]\s+/.test(l))) {
        out.push(`<ol>${lines.map((l) => `<li>${inline(l.replace(/^\s*\d+[.)]\s+/, ""))}</li>`).join("")}</ol>`);
      } else {
        out.push(`<p>${lines.map((l) => inline(l.replace(/^#+\s*/, ""))).join("<br>")}</p>`);
      }
    }
  });
  return out.join("");
}
