// Bancada de teste da Rô. Só entra no ar numa função separada e temporária, protegida por senha (aqui fica só o hash dela).
// Usa a agenda de mentira de dados.ts: não lê nem grava nada do estúdio.
import { chave, noDia, servir } from "../robo.ts";
import { dadosTeste } from "./dados.ts";

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const confere = async (s: string, hash: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))) === hash;

export const bancada = (hash: string) => async (req: Request): Promise<Response> => {
  const x = req.headers.get("x-teste") || "";
  if (x.length > 20) return await confere(x, hash) ? ponte(await req.json()) : new Response("não encontrado", { status: 404 });
  const d = dadosTeste(noDia);
  return await servir({
    entrar: async (auth) => (await confere(auth.replace("Bearer ", ""), hash) ? { d } : { erro: new Response("não encontrado", { status: 404 }) }),
    semVoz: () => x.includes("planob"), semTexto: () => x.includes("som"), // força os caminhos de reserva
  })(req);
};

// repassa uma conversa ao vivo montada pelo teste e devolve tudo o que aconteceu
async function ponte(body: unknown): Promise<Response> {
  const key = await chave();
  // deno-lint-ignore no-explicit-any
  const { setup, messages = [], timeout = 25000, v = "v1beta", toolAnswers = {}, audioOut = true, quiet = 0 } = body as any;
  const t0 = Date.now(), log: unknown[] = [], pcm: Uint8Array[] = [];
  let inT = "", outT = "", tFirst = 0, tSent = 0, tSetup = 0, mime = "", bytes = 0, usage: unknown = null;
  const res = await new Promise<Record<string, unknown>>((ok) => {
    let done = false;
    const ws = new WebSocket(`wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.${v}.GenerativeService.BidiGenerateContent?key=${key}`);
    ws.binaryType = "arraybuffer";
    const end = (why: string, extra = {}) => { if (done) return; done = true; clearTimeout(to); try { ws.close(); } catch (_) { /* */ } ok({ why, ms: Date.now() - t0, ...extra }); };
    const to = setTimeout(() => end("tempo"), timeout);
    let tOpen = 0, idle: ReturnType<typeof setTimeout> | undefined;
    ws.onopen = () => { tOpen = Date.now() - t0; log.push(["aberto", tOpen]); ws.send(JSON.stringify({ setup })); };
    ws.onerror = (e) => { log.push(["erro", Date.now() - t0, String((e as ErrorEvent).message || "").replace(key, "***").slice(0, 300)]); };
    ws.onclose = (e) => end("fechou", { code: e.code, reason: String(e.reason).replace(key, "***").slice(0, 500) });
    ws.onmessage = async (e) => {
      const txt = typeof e.data === "string" ? e.data : new TextDecoder().decode(e.data as ArrayBuffer);
      let m; try { m = JSON.parse(txt); } catch (_) { return log.push(["?", txt.slice(0, 200)]); }
      const t = Date.now() - t0;
      if (m.setupComplete) {
        tSetup = t; log.push(["pronto", t]);
        for (const x of messages) { if (x.__wait) await new Promise((r) => setTimeout(r, x.__wait)); else ws.send(JSON.stringify(x)); }
        tSent = Date.now() - t0; log.push(["enviado", tSent]);
      }
      if (m.usageMetadata) usage = m.usageMetadata;
      const sc = m.serverContent;
      if (sc) {
        if (sc.inputTranscription?.text) inT += sc.inputTranscription.text;
        if (sc.outputTranscription?.text) outT += sc.outputTranscription.text;
        for (const p of sc.modelTurn?.parts || []) {
          if (p.inlineData) { if (!tFirst) { tFirst = t; log.push(["1º som", t]); } mime = p.inlineData.mimeType; const b = Uint8Array.from(atob(p.inlineData.data), (ch) => ch.charCodeAt(0)); bytes += b.length; if (audioOut) pcm.push(b); }
          else if (p.text) log.push(["texto", t, String(p.text).slice(0, 300), p.thought ? "pensamento" : ""]);
        }
        const { modelTurn: _a, inputTranscription: _b, outputTranscription: _c, ...rest } = sc;
        if (Object.keys(rest).length) log.push(["sc", t, rest]);
        if (sc.turnComplete) { clearTimeout(idle); idle = setTimeout(() => end("turno completo", { tTurno: t }), quiet); }
      }
      if (m.toolCall) {
        log.push(["ferramenta", t, m.toolCall]);
        const fr = (m.toolCall.functionCalls || []).filter((f: { name: string }) => toolAnswers[f.name] !== undefined)
          .map((f: { id: string; name: string }) => ({ id: f.id, name: f.name, ...toolAnswers[f.name] }));
        if (fr.length) ws.send(JSON.stringify({ toolResponse: { functionResponses: fr } }));
        else { clearTimeout(idle); idle = setTimeout(() => end("ferramenta", { tTurno: t }), 400); }
      }
      if (m.goAway) log.push(["goAway", t, m.goAway]);
      if (m.error) log.push(["error", t, m.error]);
    };
  });
  const all = new Uint8Array(pcm.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of pcm) { all.set(x, o); o += x.length; }
  let bin = ""; for (let i = 0; i < all.length; i += 0x8000) bin += String.fromCharCode(...all.subarray(i, i + 0x8000));
  return new Response(JSON.stringify({ ...res, tSetup, tSent, tFirst, tFala: tFirst ? tFirst - tSent : null, inT, outT, bytes, seg: bytes / 48000, mime, usage, log, audio: audioOut ? btoa(bin) : "" }), { headers: { "Content-Type": "application/json" } });
}
