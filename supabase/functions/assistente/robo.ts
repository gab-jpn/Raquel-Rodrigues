import { createClient } from "jsr:@supabase/supabase-js@2";
import { acha, addDays, type Args, type Dados, diaOk, fon, type L, noDia, nomeAp, porNome, WD, wdOf } from "./comum.ts";
import { buscar, carregar, contexto } from "./dados.ts";
import { MANUAL } from "./manual.ts";
import { feitoDe, ORDENS, ordemDo, type Pd, pedido } from "./pedidos.ts";
export { noDia };

// Rô, a assistente da dona (Gemini): responde o que ela pergunta e faz o que ela manda no painel. Só quem é admin usa.
// Este servidor só LÊ o banco: confere a ordem e prepara o pedido; quem grava é o aplicativo da dona, depois do "sim" dela.
//
// Pedidos (POST, JSON):
//   { fala: wav 16 kHz em base64, hist, mudo }  -> resposta AO VIVO (text/event-stream), a voz chega enquanto é gerada:
//        {t:"som", b: pcm 16 bits 24 kHz em base64} {t:"texto", x} {t:"quieta"} {t:"erro", e} {t:"fim", ouviu, texto}
//        e o que o aplicativo tem que fazer: {t:"pedido", pd} (ordem em andamento) {t:"confirma"} {t:"desiste"}
//        {t:"abre", tela, ...} {t:"guia", guia, dia} {t:"pausa"}
//   { evento: {tipo, pd, erro} }                -> mesma resposta ao vivo: ela conta que fez, que não deu, ou dá bom dia
//   { text } ou { audio, mime }                 -> JSON { pergunta, resposta, evs, audio (wav), guia, dia }
//   { tts }                                     -> JSON { audio (wav) }: só transforma um texto em voz
//   em todos: pd (ordem em andamento), pode (1 = o aparelho sabe fazer as ordens), ha (segundos desde a última resposta), toque
//   { diag }                                    -> registro técnico do aparelho (sem falas e sem dados de clientes)
//
// Ordem: conversa ao vivo (voz natural, ~1,5 s) -> outro modelo ao vivo (entra junto se o primeiro demorar) -> texto + voz -> só texto.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-teste",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const VOZ = Deno.env.get("GEMINI_VOICE") || "Aoede";
const API = "https://generativelanguage.googleapis.com/v1beta";
const WSS = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const AO_VIVO = ["gemini-3.8-live", "gemini-4-live", "gemini-3.1-flash-live-preview"];
const TEXTO = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.7-flash", "gemini-3.5-flash"];
const TTS = ["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts", "gemini-3.1-flash-tts-preview", "gemini-2.5-flash-preview-tts"];
const PAUSA: Record<string, number> = {}; // modelo -> até quando não tentar (sem limite ou fora do ar)
const livres = (l: string[]) => { const a = l.filter((m) => (PAUSA[m] || 0) < Date.now()); return a.length ? a : l.slice(0, 1); };
const semLimite = (m: string, msg: string) => { PAUSA[m] = Date.now() + (/per ?day|daily|RequestsPerDay/i.test(msg) ? 3600e3 : 45e3); };

// ---------- áudio ----------
const deB64 = (b: string) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
function paraB64(u: Uint8Array) { let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); }
function wav(pcm: Uint8Array, rate = 24000) {
  const buf = new ArrayBuffer(44 + pcm.length), v = new DataView(buf);
  const s = (o: number, t: string) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  s(0, "RIFF"); v.setUint32(4, 36 + pcm.length, true); s(8, "WAVE"); s(12, "fmt "); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, "data"); v.setUint32(40, pcm.length, true);
  new Uint8Array(buf, 44).set(pcm);
  return paraB64(new Uint8Array(buf));
}
function lerWav(b64: string): { pcm: Uint8Array; rate: number } | null { // só WAV mono de 16 bits
  const u = deB64(b64), v = new DataView(u.buffer);
  if (u.length < 46 || String.fromCharCode(...u.subarray(0, 4)) !== "RIFF") return null;
  let o = 12, rate = 16000;
  while (o + 8 <= u.length) {
    const id = String.fromCharCode(...u.subarray(o, o + 4)), n = v.getUint32(o + 4, true);
    if (id === "fmt ") { if (v.getUint16(o + 8, true) !== 1 || v.getUint16(o + 10, true) !== 1 || v.getUint16(o + 22, true) !== 16) return null; rate = v.getUint32(o + 12, true); }
    if (id === "data") { const f = Math.min(u.length, o + 8 + n); return { pcm: u.slice(o + 8, f - ((f - o - 8) % 2)), rate }; }
    o += 8 + n + (n % 2);
  }
  return null;
}
function pico(u: Uint8Array) { let p = 0; for (let i = 0; i + 1 < u.length; i += 8) { let s = u[i] | (u[i + 1] << 8); if (s > 32767) s -= 65536; p = Math.max(p, Math.abs(s)); } return p; }

// ---------- conversa ao vivo ----------
type Ev = Record<string, L> & { t: string }; // o que o aplicativo tem que fazer
type Uso = { ev?: Ev; resp?: Record<string, unknown>; diga?: string; fim?: boolean };
type Res = { ok: boolean; motivo: string; modelo: string; quieta: boolean; evs: Ev[]; diga: string; mudo: boolean; duvidou: string; ouviu: string; disse: string; falou: boolean; tPronto: number; tSom: number; ms: number };
type Ferr = { funcoes?: Decl[]; usar?: (nome: string, a: Args) => Promise<Uso>; duvida?: (ouviu: string) => Promise<boolean>; atento?: boolean };
type Decl = { name: string; description: string; parameters?: { type: string; properties: Record<string, L>; required?: string[] } };
type Out = { ev?: (e: Ev) => void; som?: (b64: string) => void; texto?: (t: string) => void; ouviu?: (t: string) => void };
const temFala = (t: string) => /\p{L}{2,}[^\p{L}]+\p{L}{2,}/u.test(t); // pelo menos duas palavras
const limpa = (t: string) => t.replace(/<[^>]*>?/g, " ").replace(/\{[^}]*\}?/g, " ").replace(/[`*_#]+/g, "").replace(/\s+/g, " ").replace(/^[\s\-–—.]+$/, "").trim();

function aoVivo(key: string, modelo: string, sis: string, enviar: unknown[], out: Out, op: Ferr & { manual?: boolean; sinal?: AbortSignal } = {}) {
  return new Promise<Res>((ok) => {
    const t0 = Date.now();
    const r: Res = { ok: false, motivo: "", modelo, quieta: false, evs: [], diga: "", mudo: false, duvidou: "", ouviu: "", disse: "", falou: false, tPronto: 0, tSom: 0, ms: 0 };
    let acabou = false, tEnv = 0, relogio: ReturnType<typeof setTimeout> | undefined, preso: string[] = [], bruto = "", espera = false, nUso = 0;
    let ws: WebSocket;
    const fim = (bom: boolean, motivo = "") => {
      if (acabou) return; acabou = true; clearTimeout(relogio);
      r.ok = bom; r.motivo = motivo; r.ms = Date.now() - t0; r.disse = limpa(bruto); r.ouviu = limpa(r.ouviu); r.mudo = espera || !r.falou;
      if (bom && !r.falou && !r.evs.length) r.quieta = true;
      try { ws.close(); } catch (_) { /* já fechou */ }
      ok(r);
    };
    const arma = (ms: number, f: () => void) => { clearTimeout(relogio); relogio = setTimeout(f, ms); };
    const algo = () => r.falou || r.evs.length > 0;
    if (op.sinal?.aborted) return fim(false, "cancelado");
    op.sinal?.addEventListener("abort", () => fim(false, "cancelado"));
    try { ws = new WebSocket(`${WSS}?key=${encodeURIComponent(key)}`); } catch (_) { return fim(false, "não abriu"); }
    ws.binaryType = "arraybuffer";
    arma(5000, () => fim(false, "demorou para abrir"));
    ws.onopen = () => ws.send(JSON.stringify({
      setup: {
        model: "models/" + modelo,
        generationConfig: { responseModalities: ["AUDIO"], speechConfig: { languageCode: "pt-BR", voiceConfig: { prebuiltVoiceConfig: { voiceName: VOZ } } } },
        systemInstruction: { parts: [{ text: sis }] },
        inputAudioTranscription: {}, outputAudioTranscription: {},
        ...(op.manual ? { realtimeInputConfig: { automaticActivityDetection: { disabled: true } } } : {}),
        ...(op.funcoes?.length ? { tools: [{ functionDeclarations: op.funcoes }] } : {}),
      },
    }));
    ws.onerror = () => { /* o onclose traz o motivo */ };
    ws.onclose = (e) => fim(algo(), algo() ? "" : `fechou ${e.code} ${String(e.reason).replaceAll(key, "***").slice(0, 200)}`);
    const responde = (l: { id: string; name: string; response: unknown }[], ms: number) => { bruto = r.falou ? bruto + " " : ""; ws.send(JSON.stringify({ toolResponse: { functionResponses: l } })); arma(ms, () => fim(r.evs.length > 0, "sem voz depois da função")); };
    // o modelo achou que não era com ela: antes de ficar muda, confere pelo que foi ouvido
    const naoEra = (f: { id: string; name: string }) => {
      if (r.duvidou || !op.duvida) return fim(true);
      espera = true; arma(4000, () => fim(true));
      setTimeout(async () => {
        const sim = await op.duvida!(limpa(r.ouviu)).catch(() => false); if (acabou) return;
        if (!sim) return fim(true);
        r.duvidou = "era com ela"; responde([{ id: f.id, name: f.name, response: { erro: "Engano seu: esta fala ERA para você. Atenda agora o que a Raquel perguntou ou mandou fazer, usando os dados e as funções. Não peça desculpa nem comente isso." } }], 5000);
      }, r.ouviu || op.atento ? 0 : 300);
    };
    const usa = async (fs: { id: string; name: string; args?: Args }[]) => {
      if (++nUso > 4) return fim(algo(), "muitas funções");
      espera = true; arma(8000, () => fim(algo(), "função demorou"));
      const l = []; let acaba = false;
      for (const f of fs) {
        const u = await op.usar!(f.name, f.args || {}); if (acabou) return;
        if (u.ev) { r.evs.push(u.ev); out.ev?.(u.ev); } if (u.diga) r.diga = u.diga; if (u.fim) acaba = true;
        l.push({ id: f.id, name: f.name, response: u.resp || {} });
      }
      if (acaba) return fim(true); responde(l, 5000);
    };
    ws.onmessage = (e) => {
      if (acabou) return;
      let m;
      try { m = JSON.parse(typeof e.data === "string" ? e.data : new TextDecoder().decode(e.data as ArrayBuffer)); } catch (_) { return; }
      if (m.setupComplete) {
        r.tPronto = Date.now() - t0;
        for (const x of enviar) ws.send(JSON.stringify(x));
        tEnv = Date.now(); arma(5500, () => fim(false, "sem resposta"));
        return;
      }
      const sc = m.serverContent;
      if (sc?.inputTranscription?.text) {
        r.ouviu += sc.inputTranscription.text; out.ouviu?.(r.ouviu);
        if (espera || r.evs.length) { /* já está fazendo o que ela pediu */ } else if (op.manual && !op.atento && !r.falou && !temFala(r.ouviu)) arma(Math.max(500, 3500 - (Date.now() - tEnv)), () => fim(false, "sem resposta")); // barulho: não precisa esperar tanto
        else if (!r.falou) arma(Math.max(500, 5500 - (Date.now() - tEnv)), () => fim(false, "sem resposta"));
      }
      if (sc?.outputTranscription?.text) { bruto += sc.outputTranscription.text; if (r.falou && !/[<{]/.test(bruto)) out.texto?.(limpa(bruto)); }
      for (const p of sc?.modelTurn?.parts || []) {
        const b = p.inlineData?.data; if (!b) continue;
        if (!r.falou) { // o modelo às vezes manda meio segundo de silêncio quando decide ficar quieto: isso não é resposta
          if (pico(deB64(b)) < 400) { preso.push(b); if (preso.length > 3) preso.shift(); continue; }
          r.falou = true; r.tSom = Date.now() - t0;
          for (const x of preso) out.som?.(x); preso = [];
          if (bruto && !/[<{]/.test(bruto)) out.texto?.(limpa(bruto));
        }
        espera = false; out.som?.(b);
        arma(3000, () => fim(true)); // normalmente quem encerra é o generationComplete, logo abaixo
      }
      const fs = m.toolCall?.functionCalls || [];
      if (fs.length) {
        const q = fs.find((f: { name: string }) => f.name === "ficar_quieta"), l = fs.filter((f: { name: string }) => f.name !== "ficar_quieta");
        if (q && (!l.length || !op.usar)) return algo() ? fim(true) : naoEra(q);
        usa(l).catch((x) => fim(false, "função: " + String(x?.message || x).slice(0, 120)));
        return;
      }
      if (espera) return; // chamou uma função: a fala dela ainda vem
      if (sc?.interrupted) return fim(r.falou, "interrompido");
      if (sc?.turnComplete) return arma(60, () => fim(true));
      if (sc?.generationComplete) return arma(350, () => fim(true)); // todo o som já veio; espera só o fim da legenda
    };
  });
}
const pedacos = (pcm: Uint8Array, rate: number) => {
  const l: unknown[] = [{ realtimeInput: { activityStart: {} } }], n = Math.floor(rate / 5) * 2;
  for (let i = 0; i < pcm.length; i += n) l.push({ realtimeInput: { audio: { data: paraB64(pcm.subarray(i, i + n)), mimeType: `audio/pcm;rate=${rate}` } } });
  l.push({ realtimeInput: { activityEnd: {} } });
  return l;
};
// Chama o primeiro modelo ao vivo. Se ele falhar, passa para o próximo; se demorar 3 s, chama o próximo JUNTO e vale quem falar primeiro.
async function conversar(key: string, sis: string, ent: { pcm?: Uint8Array; rate?: number; texto?: string }, out: Out, sinal: AbortSignal | undefined, op: Ferr): Promise<Res | null> {
  const fila = livres(AO_VIVO).slice(0, 3), andam = new Map<string, Promise<Res>>(), corta = new Map<string, AbortController>(), ouviu: Record<string, string> = {};
  let dono = "", ult: Res | null = null;
  const soEste = (m: string) => { for (const [x, c] of corta) if (x !== m) c.abort(); };
  const toma = (m: string) => { if (!dono) { dono = m; soEste(m); } return dono === m; };
  const chama = () => {
    const m = fila.shift(); if (!m) return;
    const c = new AbortController(); corta.set(m, c);
    andam.set(m, aoVivo(key, m, sis, ent.pcm ? pedacos(ent.pcm, ent.rate || 16000) : [{ realtimeInput: { text: ent.texto } }], {
      som: (b) => { if (toma(m)) out.som?.(b); }, ev: (e) => { if (toma(m)) out.ev?.(e); },
      texto: (x) => { if (dono === m) out.texto?.(x); }, ouviu: (x) => { ouviu[m] = x; },
    }, { ...op, manual: !!ent.pcm, sinal: c.signal }));
  };
  const para = () => soEste(""); sinal?.addEventListener("abort", para);
  const barulho = () => !!ent.pcm && !op.atento && Object.values(ouviu).some((x) => x.trim()) && !Object.values(ouviu).some(temFala); // ouviu algo, mas não eram palavras
  chama();
  while (andam.size) {
    let tm: ReturnType<typeof setTimeout> | undefined;
    const r = await Promise.race([...andam.values(), ...(fila.length && !dono ? [new Promise<null>((ok) => { tm = setTimeout(() => ok(null), 3000); })] : [])]);
    clearTimeout(tm);
    if (!r) { if (!dono) { if (!barulho()) chama(); fila.length = 0; } continue; } // no máximo dois ao mesmo tempo; se os dois travarem, plano B
    andam.delete(r.modelo);
    if (r.ok) { soEste(r.modelo); return r; }
    if (sinal?.aborted) return r;
    if (dono && r.modelo !== dono) continue; // este foi cortado porque o outro já está falando
    ult = r; console.error("ao vivo:", r.modelo, r.motivo, r.ms + "ms");
    if (/quota|exceed|429|resource/i.test(r.motivo)) semLimite(r.modelo, r.motivo);
    else if (/fechou (1008|1007|1003)|not found|not supported/i.test(r.motivo)) PAUSA[r.modelo] = Date.now() + 600e3;
    else PAUSA[r.modelo] = Date.now() + 20e3; // travou: começa pelo outro nas próximas falas
    if (barulho()) { soEste(""); return { ...r, ok: true, quieta: true }; }
    if (!andam.size) chama();
  }
  return ult;
}

// ---------- plano B: modelos comuns (texto) e de voz ----------
async function gemini(key: string, model: string, body: unknown, ms = 9000) {
  const r = await fetch(`${API}/models/${model}:generateContent`, {
    method: "POST", headers: { "x-goog-api-key": key, "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(String(j?.error?.message || r.status) + (/PerDay/.test(JSON.stringify(j?.error?.details || "")) ? " (per day)" : "")) as Error & { status?: number }; e.status = r.status; throw e; }
  return j;
}
type Escrita = { modelo: string; pergunta: string; resposta: string; acao: string; args: Args };
async function porTexto(key: string, sis: string, parts: unknown[], fs: Decl[]): Promise<Escrita> {
  let st = 0; const campos: Record<string, L> = {}; // junta os campos de todas as funções
  for (const f of fs) for (const [k, v] of Object.entries(f.parameters?.properties || {})) { const { description: _d, ...x } = v; campos[k] = campos[k]?.enum && x.enum ? { ...x, enum: [...new Set([...campos[k].enum, ...x.enum])] } : campos[k] ? { ...x, enum: undefined } : x; }
  const um = async (m: string): Promise<Escrita> => {
    try {
      const j = await gemini(key, m, {
        systemInstruction: { parts: [{ text: sis }] }, contents: [{ role: "user", parts }],
        generationConfig: {
          temperature: 0.3, maxOutputTokens: 900, responseMimeType: "application/json",
          responseSchema: { type: "OBJECT", properties: { pergunta: { type: "STRING" }, acao: { type: "STRING", enum: ["responder", ...fs.map((f) => f.name)] }, resposta: { type: "STRING" }, ...(Object.keys(campos).length ? { args: { type: "OBJECT", properties: campos } } : {}) }, required: ["pergunta", "acao", "resposta"] },
        },
      });
      const raw = (j?.candidates?.[0]?.content?.parts || []).filter((p: { thought?: boolean }) => !p.thought).map((p: { text?: string }) => p.text || "").join("");
      const o = JSON.parse(raw);
      return { modelo: m, pergunta: String(o.pergunta || ""), resposta: String(o.resposta || "").trim(), acao: String(o.acao || "responder"), args: o.args && typeof o.args === "object" ? o.args : {} };
    } catch (e) {
      const c = (e as { status?: number }).status || 0; if (c) st = c;
      console.error("texto:", m, c, String((e as Error).message).slice(0, 120));
      if (c === 429) semLimite(m, String((e as Error).message)); else PAUSA[m] = Date.now() + (c === 404 ? 3600e3 : 30e3); // 503 = modelo cheio: usa outro por um tempo
      throw e;
    }
  };
  const l = livres(TEXTO).slice(0, 4);
  for (let i = 0; i < l.length; i += 2) { try { return await Promise.any(l.slice(i, i + 2).map(um)); } catch (_) { /* os dois falharam: próximos dois */ } }
  const e = new Error("nenhum modelo respondeu") as Error & { status?: number }; e.status = st; throw e;
}
const LEITORA = "Você é uma locutora brasileira. Leia em voz alta EXATAMENTE o texto recebido, em português do Brasil, com voz simpática e natural. Nunca responda, comente nem acrescente palavras.";
async function falar(key: string, texto: string): Promise<string | null> {
  if (!texto) return null;
  for (const m of livres(AO_VIVO).slice(0, 2)) {
    const l: Uint8Array[] = [];
    const r = await aoVivo(key, m, LEITORA, [{ realtimeInput: { text: `Texto para ler: "${texto}"` } }], { som: (b) => l.push(deB64(b)) });
    if (r.ok && r.falou) { const u = new Uint8Array(l.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of l) { u.set(x, o); o += x.length; } return wav(u); }
    console.error("leitora:", m, r.motivo);
  }
  for (const m of livres(TTS)) {
    try {
      const j = await gemini(key, m, { contents: [{ parts: [{ text: texto }] }], generationConfig: { responseModalities: ["AUDIO"], speechConfig: { languageCode: "pt-BR", voiceConfig: { prebuiltVoiceConfig: { voiceName: VOZ } } } } }, 12000);
      const p = j?.candidates?.[0]?.content?.parts?.find((x: { inlineData?: { data: string } }) => x.inlineData); if (!p) continue;
      const mt = String(p.inlineData.mimeType || "");
      return /wav/i.test(mt) ? p.inlineData.data : wav(deB64(p.inlineData.data), Number((mt.match(/rate=(\d+)/) || [])[1]) || 24000);
    } catch (e) {
      const st = (e as { status?: number }).status, msg = String((e as Error).message);
      console.error("tts:", m, st, msg.slice(0, 100)); if (st === 429) PAUSA[m] = Date.now() + 3600e3;
    }
  }
  return null;
}

// ---------- o que ela sabe fazer (funções que a IA chama) ----------
const GUIAS = ["bloquear", "desbloquear", "agendar", "pagamento", "aviso", "faturamento", "servicos", "agenda", "clientes"];
const TELAS: Record<string, string> = {
  visao_geral: "Visão geral do painel", agenda: "Agenda do dia", faturamento: "Faturamento", clientes: "Clientes", ficha_cliente: "Ficha da cliente", servicos: "Serviços, preços e bloqueios", editar_servico: "Editar serviço",
  novo_agendamento: "Agendar uma cliente", bloquear: "Bloquear horário", pagamento_avulso: "Lançar pagamento avulso", avisos: "Enviar aviso para todas", notificacoes: "Notificações e voz", inicio: "Início do site", instanails: "Instanails (feed de fotos)", menu: "Menu",
};
const S = (description: string, x: Record<string, unknown> = {}) => ({ type: "STRING", description, ...x });
const MOSTRAR: Decl = {
  name: "mostrar_como_fazer",
  description: "Leva a Raquel até o botão e aponta na tela, passo a passo. Use só quando ela quiser APRENDER a fazer ela mesma no painel (\"como eu faço para…\", \"onde fica…\", \"me mostra como…\"): bloquear = fechar a agenda, folga; desbloquear = liberar horário; agendar = marcar uma cliente pela tela; pagamento = lançar pagamento; aviso = avisar todas as clientes; faturamento = ver quanto entrou; servicos = mudar serviços e preços; agenda = agenda do dia; clientes = lista de clientes. Não use para o que a CLIENTE faz no aplicativo: isso você explica falando.",
  parameters: { type: "OBJECT", properties: { tarefa: S("", { enum: GUIAS }), dia: S("AAAA-MM-DD, se ela citar um dia") }, required: ["tarefa"] },
};
const QUIETA: Decl = {
  name: "ficar_quieta",
  description: "Chame quando a fala NÃO for para você: conversa com cliente ou outra pessoa, telefone, música, TV, barulho, a voz de uma assistente (você mesma em outro aparelho), ou ela dizendo que não é nada. Depois de chamar, não diga nada.",
};
const esperaSim = (p: Partial<Pd> | null) => !!p?.pronto && p.tipo !== "whatsapp"; // o WhatsApp só abre com o toque dela
function funcoes(d: Dados, p: Partial<Pd> | null, pode: boolean, quieta: boolean): Decl[] {
  const f: Decl[] = [];
  if (pode) {
    for (const [name, o] of Object.entries(ORDENS)) { const x = o.decl(d); f.push({ name, description: x.description, parameters: { type: "OBJECT", properties: x.properties } }); }
    f.push(
      { name: "abrir_tela", description: "Abre uma tela para a Raquel ver. Use quando ela mandar abrir, mostrar, ir para ou voltar para uma tela, ou atualizar a tela.", parameters: { type: "OBJECT", properties: { tela: S("", { enum: Object.keys(TELAS) }), dia: S("AAAA-MM-DD, para agenda, faturamento ou bloquear"), periodo: S("só para faturamento", { enum: ["dia", "semana", "mes", "ano"] }), cliente: S("para ficha_cliente ou novo_agendamento"), servico: S("para editar_servico") }, required: ["tela"] } },
      { name: "buscar_dados", description: "Procura no histórico inteiro do estúdio. Use quando a resposta não estiver nos DADOS DO ESTÚDIO: outros meses, atendimentos antigos, quanto uma cliente já gastou, o que ela costuma fazer, comparar períodos.", parameters: { type: "OBJECT", properties: { cliente: S("nome, se for sobre uma cliente"), de: S("AAAA-MM-DD, começo do período"), ate: S("AAAA-MM-DD, fim do período") } } },
      { name: "pausar_microfone", description: "A Raquel quer que você pare de ouvir: \"desliga o microfone\", \"para de ouvir\", \"pausa\"." },
    );
    if (esperaSim(p)) f.push({ name: "confirmar", description: "A Raquel aceitou o pedido que você acabou de ler para ela (sim, pode, isso, confirma, ok, beleza, manda)." });
    if (p) f.push({ name: "desistir", description: "A Raquel desistiu do pedido em andamento (não, deixa, cancela, esquece)." });
  }
  f.push(MOSTRAR); if (quieta) f.push(QUIETA);
  return f;
}
const FALE = "Diga isso à Raquel com naturalidade, sem mudar nomes, dias, horas nem valores";
// faz a função pedida: devolve o que o aplicativo executa (ev) e o que a IA precisa saber para falar (resp)
const usarDe = (d: Dados, pend: Partial<Pd> | null, pode: boolean) => async (nome: string, a: Args): Promise<Uso> => {
  if (nome === "mostrar_como_fazer") {
    if (!GUIAS.includes(a.tarefa)) return { resp: { erro: "essa eu não sei apontar; explique falando" } };
    return { ev: { t: "guia", guia: a.tarefa, dia: diaOk(a.dia) }, fim: !pode, resp: { feito: "Você já está indo até o botão e vai apontar cada passo na tela.", fale: "Explique em uma ou duas frases, com as suas palavras, como se faz, e diga que ela também pode só mandar que você faz." } };
  }
  if (!pode) return { resp: { erro: "função indisponível" } };
  if (ORDENS[nome]) {
    const pd = await pedido(d, nome, a, pend);
    return { ev: { t: "pedido", pd }, diga: pd.diga, resp: pd.pronto ? { situacao: "Está tudo conferido, mas NADA foi feito ainda: falta o sim dela.", diga: pd.diga, como: FALE + ", e termine pedindo o sim. Nunca diga que já fez." } : { situacao: "Ainda não dá para fazer.", diga: pd.diga, como: FALE + "." } };
  }
  switch (nome) {
    case "confirmar": return esperaSim(pend) ? { ev: { t: "confirma" }, fim: true } : { resp: { erro: "não há pedido esperando confirmação" } };
    case "desistir": return pend ? { ev: { t: "desiste" }, resp: { feito: "O pedido foi deixado de lado. Nada mudou.", fale: "Só confirme em poucas palavras, do seu jeito." } } : { resp: { erro: "não havia pedido em andamento" } };
    case "pausar_microfone": return { ev: { t: "pausa" }, resp: { feito: "Microfone pausado.", fale: "Diga em uma frase curta, do seu jeito, que você parou de ouvir e que, para voltar, é só ela tocar em você." } };
    case "buscar_dados": return { resp: { resultado: await buscar(d, a), fale: "Responda só o que ela perguntou, com as suas palavras." } };
    case "abrir_tela": {
      if (!TELAS[a.tela]) return { resp: { erro: "essa tela não existe" } };
      const ev: Ev = { t: "abre", tela: a.tela, dia: diaOk(a.dia), periodo: a.periodo || "" }, q = String(a.cliente || "").slice(0, 60);
      if (q) { const l = [...new Set([...acha(q, d.cl).map((c) => c.name), ...acha(q, [...d.ap, ...d.hist].filter((x) => !x.client_id), nomeAp).map(nomeAp)])]; if (l.length > 1 && a.tela === "ficha_cliente") return { resp: { erro: `Tem mais de uma: ${l.slice(0, 4).join(", ")}. Pergunte qual delas.` } }; if (!l.length && a.tela === "ficha_cliente") return { resp: { erro: `Não existe cliente chamada ${q}. Diga isso.` } }; ev.nome = l.length === 1 ? l[0] : q; }
      if (a.tela === "editar_servico") { const s = porNome(d.svT, a.servico) || porNome(d.adT, a.servico); if (s) ev.item = (d.svT.includes(s) ? "svc:" : "add:") + s.id; else ev.tela = "servicos"; }
      return { ev, resp: { feito: `A tela "${TELAS[ev.tela]}" já está aberta na frente dela.`, fale: "Em uma frase curta e com as suas palavras, diga o que importa nessa tela agora, usando os dados, se houver algo a dizer." } };
    }
  }
  return { resp: { erro: "função desconhecida" } };
};

// ---------- segunda opinião: "será que era comigo?" ----------
// Só é usada quando o modelo ao vivo decidiu ficar quieto. Ouve de novo a fala, com um modelo de texto, que erra menos nisso.
const JUIZ = `O microfone de um estúdio de unhas fica sempre aberto. A dona, Raquel, tem uma assistente de voz, a Rô, que responde sobre agenda, clientes, horários livres, serviços, preços, dinheiro e o aplicativo, e que faz coisas no site quando ela manda. O mesmo microfone pega a Raquel conversando com clientes, telefone, música e TV.
Diga para quem é a fala.
"assistente": pergunta sobre a agenda, as clientes, o dinheiro ou o aplicativo ("Quem vem amanhã?", "E no sábado?", "Quanto entrou?"); ordem para o site ("bloqueia sexta", "cancela a Bia"); chamar a assistente; resposta ao que ela acabou de perguntar.
"outra pessoa": conversa ou pedido para uma pessoa (café, cor do esmalte, ventilador, vida pessoal), a cliente falando ou pedindo horário para ela mesma, comentário, telefone, música, TV, barulho, ou fala que não dá para entender.`;
const JUIZES = ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite", "gemini-3.6-flash"];
type Consulta = { ouviu: string; escolha: string; args?: Args };
async function consulta(key: string, sis: string, parte: unknown, opcoes: string[], campos?: Record<string, unknown>): Promise<Consulta | null> { // null = não deu para saber
  const um = async (m: string) => {
    try {
      const j = await gemini(key, m, { systemInstruction: { parts: [{ text: sis }] }, contents: [{ role: "user", parts: [parte] }], generationConfig: { temperature: 0, maxOutputTokens: campos ? 500 : 200, responseMimeType: "application/json", responseSchema: { type: "OBJECT", properties: { ouviu: { type: "STRING", description: "a fala, palavra por palavra" }, escolha: { type: "STRING", enum: opcoes }, ...(campos ? { args: { type: "OBJECT", properties: campos } } : {}) }, required: ["ouviu", "escolha"] } } }, 3000);
      const o = JSON.parse((j?.candidates?.[0]?.content?.parts || []).map((p: { text?: string }) => p.text || "").join("")); if (!opcoes.includes(o.escolha)) throw new Error("resposta estranha"); return o as Consulta;
    } catch (e) { const c = (e as { status?: number }).status; if (c === 429) semLimite(m, String((e as Error).message)); console.error("consulta:", m, c || "", String((e as Error).message).slice(0, 80)); throw e; }
  };
  // o segundo só entra se o primeiro falhar ou passar de 1,3 s
  const [a, b] = livres(JUIZES); let foi = false; const p1 = um(a).then((x) => { foi = true; return x; });
  const p2 = (async () => { await Promise.race([p1.catch(() => 0), new Promise((r) => setTimeout(r, 1300))]); if (foi || !b) throw new Error("não precisou"); return um(b); })();
  return await Promise.any([p1, p2]).catch(() => null);
}
export const eraComigo = async (key: string, parte: unknown, extra: string) => { const r = await consulta(key, JUIZ + extra, parte, ["assistente", "outra pessoa"]); return r ? r.escolha === "assistente" : null; };
// O que ela respondeu a um pedido em andamento. Vai por aqui porque fala de uma palavra só ("Manicure.", "Sim.") o modelo ao vivo
// às vezes ouve errado, e é este "sim" que libera mexer na agenda.
export function sobrePedido(key: string, parte: unknown, d: Dados, p: Partial<Pd>) {
  const o = ordemDo(String(p.tipo)), sim = esperaSim(p), dias = Array.from({ length: 9 }, (_, i) => addDays(d.hoje, i)).map((k, i) => `${i ? WD[wdOf(k)] : "hoje"} ${k}`).join(", ");
  return consulta(key, `Uma assistente de voz de estúdio de unhas, a Rô, está montando um pedido com a dona, a Raquel. O microfone fica aberto e também pega a Raquel conversando com clientes.
Dias: ${dias}.
PEDIDO: ${ORDENS[o].nome}. Já se sabe: ${sabe(p) || "nada ainda"}. A Rô acabou de dizer a ela: "${String(p.diga || "").slice(0, 400)}"
Diga o que é a fala:
${sim ? `"aceitou": a fala INTEIRA é só ela concordando em fazer (sim, pode, isso, confirma, ok, beleza, manda, faz, pode marcar).${p.x?.o_que === "cancelar" ? ' O pedido É cancelar um horário: "cancela" ou "pode cancelar" quer dizer que ela aceitou.' : ""}
"corrigiu": ela muda ou acrescenta algo ao pedido ("não, às três", "isso, mas às três", "é a outra Maria", "anota que ela tem alergia"). Preencha em "args" só o que ela disse agora.` : `"respondeu": ela responde ao que a Rô perguntou, ou completa ou corrige o pedido, mesmo com uma palavra só ("Manicure", "às três", "amanhã", "no Pix"). Preencha em "args" só o que ela disse agora.`}
"desistiu": ela não quer mais (não, deixa, esquece).
"outra coisa": pergunta, outra ordem, conversa com outra pessoa, mesmo que comece com sim, isso ou pode ("sim, amiga, fica à vontade", "isso, bem curtinha", "pode passar o vermelho"), música, barulho ou fala que não dá para entender.`, parte, [sim ? "aceitou" : "", sim ? "corrigiu" : "respondeu", "desistiu", "outra coisa"].filter(Boolean), ORDENS[o].decl(d).properties);
}
const SIM = new Set("sim pode isso ok okay beleza confirma confirmar confirmado claro manda mandar ver faz fazer faca mesmo ta bom certo aham uhum quero ser marca marcar lanca lancar bloqueia bloquear libera liberar envia enviar ai la por favor ro com certeza".split(" "));
const FEITO = new Set("cancela cancelar apaga apagar exclui excluir muda mudar passa passar remarca remarcar cria criar esconde esconder mostra mostrar troca trocar registra registrar avisa avisar agenda agendar tira tirar poe por bota coloca colocar perfeito otimo exato exatamente correto positivo tudo entao agora obrigada brigada a o as os e eu me voce ela ele pra para com de da do que so ja esse essa um uma no na dela dele tambem".split(" "));
// palavras que não combinam com um sim nem com o pedido: "isso, desse jeito, bem curtinha" é conversa com a cliente
const estranhas = (t: string, p: Partial<Pd>) => { const ok = new Set(semAcento([p.diga, ...(p.cartao || [])].join(" ")).split(/[^a-z0-9]+/)); return semAcento(t).split(/[^a-z0-9]+/).filter((x) => x && !SIM.has(x) && !FEITO.has(x) && !ok.has(x)).length; };
const soSim = (t: string) => { const l = semAcento(t).replace(/[^a-z ]/g, " ").split(" ").filter(Boolean); return l.length > 0 && l.length < 7 && l.every((x) => SIM.has(x)); };
const TEMA = /\b(agend|marc|desmarc|cancel|remarc|encaix|bloque|desbloque|liber|fech|abr[aei]|client|horari|hoje|amanha|ontem|semana|segunda|terca|quarta|quinta|sexta|sabado|domingo|quem|quant|qual|quais|que hora|proxim|livre|vaga|entrou|receb|pag(ou|ar|ament)|caixa|fatur|preco|custa|servic|aviso|site|app|painel|insta|robo|ro\b|assistente|falt|mostr)/;
const semAcento = (t: string) => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

// ---------- instruções ----------
const BASE = `Você é a Rô, assistente do estúdio de unhas Raquel Nails. Você fica no painel do site, no iPad e no celular, e conversa por voz com a dona, a Raquel. Você RESPONDE o que ela perguntar e FAZ o que ela mandar no site.

COMO FALAR
Português do Brasil, natural e simpática, como uma funcionária esperta que conhece a agenda de cor. Responda exatamente o que ela perguntou, com as suas palavras, em 1 ou 2 frases curtas (até 4 se ela pedir detalhes ou uma explicação). Pense cada resposta na hora: nada de frase pronta, não repita a pergunta, não se apresente e não termine oferecendo ajuda. Sem listas e sem emojis. Diga horários como "duas da tarde" ou "nove e meia da manhã" e valores como "cento e vinte reais".

O QUE VOCÊ SABE
- Agenda, clientes, serviços, preços, dinheiro e bloqueios: use SOMENTE os DADOS DO ESTÚDIO. Nunca invente nomes, horários ou valores; se não estiver lá, diga que não encontrou.
- O site e o aplicativo inteiros, tanto para a Raquel quanto para as clientes: use o MANUAL.
- Outros assuntos (uma conta, uma dica, uma legenda de foto): responda curto, com o que você sabe.
"Quanto entrou" são os recebimentos já lançados. Se não houver nenhum lançado, diga isso e conte o total previsto da agenda.`;
const FAZER = `

QUANDO ELA MANDAR FAZER ALGO
Chame a função certa na hora, mesmo que falte alguma informação: a função confere tudo e diz o que perguntar. Passe só o que ela disse, sem inventar. Não mande ela tocar em botões para algo que uma função faz.
As funções que mudam a agenda, o caixa, os avisos ou os serviços só PREPARAM o pedido. Diga o que veio em "diga" com naturalidade, sem mudar nomes, dias, horas nem valores, e espere o sim dela. Nunca diga que fez, marcou, cancelou ou enviou: quem faz é o aplicativo, depois do sim.
Se ela pedir várias coisas de uma vez, comece pela primeira e lembre da outra depois.
Se ela perguntar COMO se faz ou ONDE fica no painel, use mostrar_como_fazer. Se faltar informação de outros meses ou do histórico de uma cliente, use buscar_dados.
Se nenhuma função fizer o que ela quer, diga com sinceridade que isso você não consegue fazer e explique o caminho pelo manual.`;
const SO_TELA = `
Você não cancela, não remarca, não agenda, não lança pagamento, não manda aviso e não muda preço: quando ela pedir, diga onde tocar, com as palavras do manual.
Quando ela perguntar COMO fazer algo que a função mostrar_como_fazer sabe mostrar, ou pedir uma dessas coisas, chame essa função, sem falar nada.`;
const JA: Record<string, string> = { o_que: "o que fazer", dia: "dia", ate_dia: "até o dia", novo_dia: "novo dia", nova_hora: "nova hora", novo_servico: "novo serviço", servico: "serviço", novo_nome: "novo nome", inicio: "das", fim: "até as", preco: "preço", observacao: "observação", descricao: "descrição" };
const sabe = (p: Partial<Pd>) => Object.entries(p.a || {}).filter(([, v]) => v && !(Array.isArray(v) && !v.length)).map(([k, v]) => `${JA[k] || k}: ${typeof v === "object" ? JSON.stringify(v) : v}`).join("; ").slice(0, 700);
function andamento(p: Partial<Pd> | null) {
  const o = p?.tipo ? ordemDo(p.tipo) : ""; if (!p || !o) return "";
  return `

PEDIDO EM ANDAMENTO: ${ORDENS[o].nome}. O que já se sabe: ${sabe(p) || "nada ainda"}. Você acabou de dizer: "${String(p.diga || "").slice(0, 500)}"
${p.tipo === "whatsapp" && p.pronto ? `A mensagem já está na tela. Você não consegue enviar: ela precisa tocar no botão Abrir WhatsApp. Se ela aceitar, lembre isso em poucas palavras. Se ela quiser mudar o texto, chame ${o} com a mensagem nova.` : p.pronto ? `Só falta o sim dela. Se ela aceitar (sim, pode, isso, confirma, ok, beleza, manda), chame confirmar. Se ela corrigir ou acrescentar algo, chame ${o} só com a correção.` : `Se ela responder, mesmo com uma palavra só, chame ${o} só com o que ela disse agora.`} Se ela desistir (não, deixa, esquece), chame desistir.${p.x?.o_que === "cancelar" ? ' Aqui o pedido é cancelar: "cancela" ou "pode cancelar" é um sim.' : ""} Falar que está feito sem chamar confirmar é mentira: nada muda. Se ela perguntar ou mandar outra coisa, atenda normalmente. Um "sim" no meio de uma conversa com outra pessoa não vale.`;
}
const ouvir = (ha: number | null, toque: boolean) => toque ? `

Ela acabou de tocar em você para falar: esta fala É para você. Responda sempre. Se não der para entender, peça para repetir.` : `

O MICROFONE FICA SEMPRE ABERTO
Você também escuta a Raquel com as clientes, ao telefone, música e TV. A cada fala, decida se é com você.
É COM VOCÊ, e você responde sempre, mesmo que a frase seja curta e não tenha o seu nome:
- pergunta sobre agenda, clientes, horários, preços, dinheiro ou o aplicativo: "Quem vem amanhã?", "E no sábado?", "Quanto entrou hoje?", "Que horas é a próxima?";
- ordem para o site: "Agenda a Maria sexta às duas", "Bloqueia segunda", "Cancela a Bia", "Abre o faturamento";
- chamar "Rô", "robô" ou "assistente", cumprimentar você, ou perguntar algo que se pergunta a uma assistente (que horas são, uma conta).
NÃO É COM VOCÊ, chame ficar_quieta e não diga nada, nem "ok":
- conversa, comentário ou pedido para uma pessoa: oferecer café, escolher a cor, falar da vida, "que calor", "liga o ventilador";
- a cliente pedindo horário para ela mesma ("você tem horário semana que vem? eu queria fazer o pé"): é com a Raquel;
- telefone, música, TV, barulho, ou ela dizendo que não é nada;
- voz de assistente AFIRMANDO dados do estúdio ("Amanhã você tem a Maria às nove", "Hoje entrou tanto"): é a sua própria voz ou a Rô em outro aparelho. A Raquel PERGUNTA ou MANDA, não afirma.
Na dúvida, se dá para responder com os dados do estúdio ou fazer no site, é com você.${ha != null && ha <= 60 ? `
VOCÊS ESTÃO CONVERSANDO AGORA: você falou com ela há ${ha} segundos. Pergunta curta ou continuação ("e no sábado?", "e a Bia?", "quanto deu?") é com você: responda usando a conversa. Mas comentário ou pedido para outra pessoa continua não sendo com você.` : ""}`;
const porEscrito = (fs: Decl[]) => `

Responda em JSON. "pergunta": o que ela disse. "acao": "responder" para responder com palavras (escreva a resposta completa em "resposta"), ou uma destas funções, com os campos dela em "args", só com o que ela disse:
${fs.map((f) => `- "${f.name}": ${f.description}${f.parameters ? ` Campos: ${Object.entries(f.parameters.properties).map(([k, v]) => k + (v.enum ? ` [${v.enum.join(", ")}]` : "") + (v.description ? ` (${v.description})` : "")).join("; ")}.` : ""}`).join("\n")}
Quando usar "abrir_tela", "desistir" ou "pausar_microfone", escreva também em "resposta" o que dizer a ela.`;
const POR_AUDIO = `Este áudio veio do microfone sempre aberto do estúdio. Transcreva em "pergunta" e decida a "acao".`;
function historico(h: unknown) {
  if (!Array.isArray(h) || !h.length) return "";
  const l = h.slice(-6).map((x) => `Raquel: ${String(x?.q || "").slice(0, 200)}\nRô: ${String(x?.a || "").slice(0, 300)}`);
  return "\n\nCONVERSA DE AGORA HÁ POUCO (para entender perguntas como \"e depois?\"; não repita):\n" + l.join("\n");
}
// ela fala por conta própria só nestes momentos: contar o resultado do que foi mandado fazer e dar bom dia
type Evento = { tipo?: string; pd?: Partial<Pd> | null; erro?: string; nota?: string };
const CURTA = `Você é a Rô, assistente do estúdio de unhas Raquel Nails, e está falando com a dona, a Raquel. Português do Brasil, natural e simpática, com as suas palavras, sem frase pronta, sem emojis. Diga horários como "duas da tarde" e valores como "quarenta reais". Não invente nada além do que está na mensagem. Diga só a fala, em UMA frase curta, sem chamar a Raquel pelo nome e sem cumprimentar.`;
function contar(e: Evento) {
  const c = (Array.isArray(e.pd?.cartao) ? e.pd!.cartao : []).map((x) => String(x)).join("; ").slice(0, 600), nota = e.nota ? " " + String(e.nota).slice(0, 200) : "";
  if (e.tipo === "feito") return `[Você fez o que a Raquel mandou e deu certo: você ${feitoDe(e.pd)}. Dados: ${c}. Conte isso para ela em uma frase curta, na primeira pessoa, citando o principal.${nota}]`;
  if (e.tipo === "falhou") return `[A Raquel mandou você fazer isto: ${c}. NÃO foi feito, por este motivo: ${String(e.erro || "erro").slice(0, 200)}. Conte com jeito que não deu e por quê, e pergunte como ela quer resolver.${nota}]`;
  if (e.tipo === "desistiu") return `[A Raquel desistiu deste pedido: ${c}. Nada mudou. Diga que tudo bem em pouquíssimas palavras.]`;
  if (e.tipo === "toque") return `[A mensagem de WhatsApp já está na tela: ${c}. Você não consegue enviar: só abre com o toque da Raquel. Peça para ela tocar no botão Abrir WhatsApp.]`;
  return "[A Raquel acabou de abrir o painel, pela primeira vez hoje. Cumprimente conforme a hora e diga, em uma ou duas frases curtas, o que mais importa no dia dela agora: quantas clientes tem hoje e quem é a próxima, com a hora; se não tiver ninguém, quando é a próxima cliente.]";
}

export async function chave() {
  // a chave fica nos segredos do Supabase ou na área trancada do banco (push_config, só o servidor lê)
  const k = Deno.env.get("GEMINI_API_KEY"); if (k) return k;
  const srv = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: c } = await srv.from("push_config").select("gemini_api_key").eq("id", 1).maybeSingle();
  return (c?.gemini_api_key || "").trim();
}
type Quem = { erro?: Response; d?: Dados | null };
async function dona(auth: string, comDados: boolean): Promise<Quem> {
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
  let sub = ""; try { sub = JSON.parse(atob(auth.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).sub; } catch (_) { return { erro: json({ error: "login" }, 401) }; }
  // tudo ao mesmo tempo para responder rápido; os dados só saem se for mesmo a dona (e o banco já filtra por pessoa)
  const [u, pf, d] = await Promise.all([
    db.auth.getUser(), db.from("profiles").select("is_admin").eq("id", sub).maybeSingle(),
    comDados ? carregar(db).catch((e) => { console.error("dados:", String(e?.message || e).slice(0, 200)); return null; }) : Promise.resolve(null),
  ]);
  if (!u.data?.user || u.data.user.id !== sub) return { erro: json({ error: "login" }, 401) };
  if (!pf.data?.is_admin) return { erro: json({ error: "so_dona" }, 403) };
  if (comDados && !d) return { erro: json({ error: "falha" }, 502) };
  return { d };
}

type Corpo = { text?: string; audio?: string; mime?: string; tts?: string; voz?: boolean; fala?: string; evento?: Evento; hist?: unknown; mudo?: boolean; diag?: unknown; v?: string; pd?: Partial<Pd> | null; pode?: number; ha?: number; toque?: boolean };
// monta as instruções e as funções que a IA recebe neste pedido
export function preparar(d: Dados, body: Corpo) {
  const pode = body.pode === 1 && d.sv.length > 0, pend = pode && body.pd && typeof body.pd === "object" && ordemDo(String(body.pd.tipo || "")) ? body.pd : null;
  const ha = typeof body.ha === "number" && body.ha >= 0 ? Math.round(body.ha) : null, toque = body.toque === true, atento = !!pend || toque || (ha != null && ha <= 60);
  const falado = !!(body.fala || body.audio), fs = funcoes(d, pend, pode, falado && !toque), miolo = BASE + (pode ? FAZER + andamento(pend) : SO_TELA) + (falado ? ouvir(ha, toque) : "");
  const dados = "\n\nMANUAL DO SITE E DO APLICATIVO:\n" + MANUAL + "\n\nDADOS DO ESTÚDIO:\n" + contexto(d) + historico(body.hist);
  const extra = pend ? `\nA Rô acabou de perguntar a ela: "${String(pend.diga || "").slice(0, 300)}"` : ha != null && ha <= 60 ? `\nHá ${ha} segundos a Rô respondeu a ela: "${String((Array.isArray(body.hist) ? body.hist : []).slice(-1)[0]?.a || "").slice(0, 200)}"` : "";
  return { pode, pend, ha, toque, atento, fs, extra, usar: usarDe(d, pend, pode), sis: miolo + dados, sisB: miolo + porEscrito(fs) + dados };
}
const junta = (l: Uint8Array[]) => { const u = new Uint8Array(l.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of l) { u.set(x, o); o += x.length; } return u; };
const enc = new TextEncoder();
// responde aos poucos: cada acontecimento vai para o aparelho na hora
function aosPoucos(faz: (manda: (e: Ev) => void, sinal: AbortSignal) => Promise<void>) {
  const ctl = new AbortController();
  return new Response(new ReadableStream({
    async start(c) {
      const manda = (e: Ev) => { try { c.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`)); } catch (_) { /* aparelho saiu */ } };
      manda({ t: "ok" });
      try { await faz(manda, ctl.signal); } catch (e) {
        const s = (e as { status?: number }).status; console.error("assistente:", s, String((e as Error).message).slice(0, 200));
        manda({ t: "erro", e: s === 429 ? "limite" : "falha" });
      }
      try { c.close(); } catch (_) { /* já fechou */ }
    },
    cancel() { ctl.abort(); },
  }), { headers: { ...CORS, "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" } });
}
// "entrar" e "chave" só são trocados na função de teste (agenda de mentira)
export const servir = (cfg: { entrar?: (auth: string, comDados: boolean) => Promise<Quem>; chave?: () => Promise<string>; semVoz?: () => boolean } = {}) => async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "método" }, 405);
  const t0 = Date.now(), ms = () => Date.now() - t0;
  let body: Corpo = {};
  try { body = await req.json(); } catch (_) { return json({ error: "pedido" }, 400); }
  if ((body.fala || body.audio || "").length > 1_500_000) return json({ error: "audio_grande" }, 400);

  const oi = body.evento?.tipo === "oi", comDados = !body.tts && !body.diag && (!body.evento || oi);
  const [key, quem] = await Promise.all([(cfg.chave || chave)(), (cfg.entrar || dona)(req.headers.get("Authorization") || "", comDados)]);
  if (quem.erro) return quem.erro;
  if (body.diag) { console.log("aparelho:", JSON.stringify(body.diag).slice(0, 1200)); return json({ ok: 1 }); }
  if (!key) return json({ error: "sem_chave" }, 503);
  if (body.tts) return json({ audio: await falar(key, String(body.tts).slice(0, 400)) });
  const vozDe = (manda: (e: Ev) => void) => async (t: string) => { if (body.mudo || !t) return; const a = await falar(key, t), x = a && lerWav(a); if (x) manda({ t: "som", b: paraB64(x.pcm), r: x.rate }); };
  const saidas = (manda: (e: Ev) => void): Out => ({ som: (b) => { if (!body.mudo) manda({ t: "som", b }); }, texto: (x) => manda({ t: "texto", x }), ev: (e) => manda(e) });

  // ----- ela conta o que acabou de fazer, ou dá bom dia -----
  if (body.evento) {
    const e = body.evento, sis = oi ? BASE + "\n\nDADOS DO ESTÚDIO:\n" + contexto(quem.d!) : CURTA, texto = contar(e);
    return aosPoucos(async (manda, sinal) => {
      const r = cfg.semVoz?.() ? null : await conversar(key, sis, { texto }, saidas(manda), sinal, {}); let dito = r?.ok && r.falou ? r.disse : "";
      if (!dito && !sinal.aborted) { dito = (await porTexto(key, sis + `\n\nResponda em JSON: "acao" = "responder" e a fala em "resposta".`, [{ text: texto }], [])).resposta; manda({ t: "texto", x: dito }); await vozDe(manda)(dito); }
      manda({ t: "fim", texto: dito }); console.log(`evento ${e.tipo} -> ${r?.modelo || "texto"} | total ${ms()}ms | ${body.v || ""}`);
    });
  }

  const d = quem.d!, p = preparar(d, body), { pode, pend, ha, toque } = p, tCtx = ms();
  const vivo = (ent: { pcm?: Uint8Array; rate?: number; texto?: string }, out: Out, duvida?: (x: string) => Promise<boolean>, sinal?: AbortSignal) => (cfg.semVoz?.() ? Promise.resolve(null) : conversar(key, p.sis, ent, out, sinal, { funcoes: p.fs, usar: p.usar, atento: p.atento, duvida }));
  // plano B: decide por escrito e faz a mesma coisa que a conversa ao vivo faria
  const planoB = async (parts: unknown[]): Promise<Escrita & { evs: Ev[] }> => {
    const o = await porTexto(key, p.sisB, parts, p.fs), evs: Ev[] = [];
    if (esperaSim(pend) && o.acao === "responder" && soSim(o.pergunta)) o.acao = "confirmar";
    if (o.acao === "ficar_quieta") return { ...o, resposta: "", evs };
    if (o.acao !== "responder") {
      const u = await p.usar(o.acao, o.args); if (u.ev) evs.push(u.ev);
      if (u.fim) o.resposta = ""; else if (u.diga) o.resposta = u.diga;
      else if (u.resp?.resultado || u.resp?.erro || !o.resposta) o.resposta = (await porTexto(key, `${p.sisB}\n\nVocê já chamou ${o.acao} e o retorno foi:\n${JSON.stringify(u.resp)}\nAgora use a acao "responder" e fale com ela.`, parts, [])).resposta;
    }
    return { ...o, evs };
  };
  const conta = (evs: Ev[]) => evs.map((e) => (e.t === "pedido" ? `${e.pd.tipo} (${e.pd.pronto ? "falta o sim" : "falta " + e.pd.falta.join("+")})` : e.t === "abre" ? "abriu " + e.tela : e.t)).join(", ");

  // ----- fala do microfone aberto: responde ao vivo -----
  if (body.fala) {
    const w = lerWav(body.fala); if (!w || w.pcm.length < 3200) return json({ error: "vazio" }, 400);
    const seg = w.pcm.length / w.rate / 2;
    return aosPoucos(async (manda, sinal) => {
      const voz = vozDe(manda), out = saidas(manda); let fim = "erro", modelo = "", tSom = 0, nota = "";
      const audio = { inlineData: { mimeType: "audio/wav", data: body.fala } };
      const duvida = toque || seg > 14 ? undefined : async (x: string) => {
        if (!p.atento && temFala(x) && !TEMA.test(semAcento(x))) return false; // conversa de salão: nem precisa conferir
        return await eraComigo(key, audio, p.extra) ?? (!!pend || (p.atento && seg < 4));
      };
      // com pedido em andamento, a voz espera (menos de 1 s) até saber o que ela respondeu
      const falta = esperaSim(pend); let preso: { k: string; f: () => void }[] | null = pend ? [] : null, vale = "", ouvi = "", viu: (e: Ev | null) => void = () => {};
      const primeiro = new Promise<Ev | null>((ok) => { viu = ok; });
      const passa = (k: string, f: () => void) => { if (preso) preso.push({ k, f }); else f(); }, solta = () => { const l = preso || []; preso = null; for (const x of l) x.f(); }, { som, texto, ev } = out;
      out.som = (b) => passa("som", () => { tSom ||= ms(); som!(b); }); out.texto = (x) => passa("texto", () => texto!(x));
      out.ev = (e) => { // aparelho com versão antiga recebe tudo no fim
        if (!pode) return; if (preso && e.t === "pedido") preso = preso.filter((x) => x.k === "ev"); // falou antes de conferir: fica só a fala certa
        viu(e); passa("ev", () => { if (e.t !== "confirma" || vale !== "outra coisa") ev!(e); });
      };
      const corta = new AbortController(); if (sinal.aborted) corta.abort(); sinal.addEventListener("abort", () => corta.abort());
      const vindo = vivo(w, out, duvida, corta.signal), linha = (x: string) => console.log(`fala ${seg.toFixed(1)}s -> ${x} | ${ms()}ms | ${body.v || ""}`); vindo.then(() => viu(null), () => viu(null));
      const troca = async (x: string, evs: Ev[], diga: () => Promise<string>) => { corta.abort(); preso = []; for (const e of evs) manda(e); linha(x); manda({ t: "fim", ouviu: ouvi, texto: await diga() }); };
      const curta = async (tipo: string) => (await conversar(key, CURTA, { texto: contar({ tipo, pd: pend }) }, saidas(manda), sinal, {}))?.disse || "";
      if (pend && seg < 10) {
        const v = await sobrePedido(key, audio, d, pend), a = v?.args && typeof v.args === "object" ? v.args : {}; vale = v?.escolha || ""; ouvi = v?.ouviu || "";
        const espera = () => Promise.race([primeiro, new Promise<null>((r) => setTimeout(() => r(null), 2200))]);
        if (vale === "aceitou" && seg < 6 && estranhas(ouvi, pend) < 2) return await troca("confirma", [{ t: "confirma" }], () => Promise.resolve(""));
        if (vale === "aceitou") vale = ""; // na dúvida, só vale se o modelo ao vivo também achar que ela aceitou
        else if ((vale === "respondeu" || vale === "corrigiu") && Object.values(a).some((x) => x !== "" && x != null)) {
          const pd = await pedido(d, ordemDo(String(pend.tipo)), a, pend), e = await espera();
          if (!(e?.t === "pedido" && (seg > 3.5 || JSON.stringify(e.pd.a) === JSON.stringify(pd.a)))) return await troca(`${pd.tipo} (pelo que ouviu)`, [{ t: "pedido", pd }, { t: "texto", x: pd.diga }], async () => { await voz(pd.diga); return pd.diga; });
        } else if (vale === "desistiu" && (await espera())?.t !== "desiste") return await troca("desiste", [{ t: "desiste" }], () => curta("desistiu"));
        else if (!falta && pend.pronto && soSim(ouvi)) return await troca("whatsapp: falta o toque dela", [], () => curta("toque"));
        if (vale || !falta) solta();
      }
      const r = await vindo;
      if (falta && !vale && r?.ok) { // a consulta falhou: vale a função do modelo ao vivo ou um "sim" bem claro
        if (!r.evs.length && soSim(r.ouviu)) return await troca("confirma (pelo que ouviu)", [{ t: "confirma" }], () => Promise.resolve(""));
      }
      if (preso) solta();
      if (vale === "outra coisa" && r?.ok && r.evs.length && r.evs.every((e) => e.t === "confirma")) { manda({ t: "quieta" }); linha("sim que não era para ela"); return; }
      if (r?.ok) {
        modelo = r.modelo; if (r.duvidou) nota = " (segunda opinião)"; const guia = r.evs.find((e) => e.t === "guia");
        if (r.quieta) { fim = "quieta"; manda({ t: "quieta" }); }
        else if (!pode && guia) { fim = "guia " + guia.guia; manda({ ...guia, ouviu: r.ouviu }); }
        else {
          fim = conta(r.evs) || "falou"; const ult = r.evs[r.evs.length - 1]?.t === "confirma";
          if (r.mudo && r.diga && !ult) { nota += " (outra voz)"; manda({ t: "texto", x: r.diga }); await voz(r.diga); }
          manda({ t: "fim", ouviu: ouvi || r.ouviu, texto: r.disse || (ult ? "" : r.diga) });
        }
      } else if (!sinal.aborted) {
        const o = await planoB([audio, { text: POR_AUDIO }]), guia = o.evs.find((e) => e.t === "guia"); preso = null;
        modelo = o.modelo; fim = "plano B: " + (conta(o.evs) || (o.resposta ? "falou" : "quieta"));
        if (!pode && guia) manda({ ...guia, ouviu: o.pergunta });
        else if (!o.resposta && !o.evs.length) manda({ t: "quieta" });
        else { for (const e of o.evs) manda(e); if (o.resposta) { manda({ t: "texto", x: o.resposta }); await voz(o.resposta); } manda({ t: "fim", ouviu: o.pergunta, texto: o.resposta }); }
      }
      console.log(`fala ${seg.toFixed(1)}s -> ${fim}${nota} | ${modelo} | ha ${ha ?? "-"}${toque ? " toque" : ""}${pend ? " com pedido" : ""} | dados ${tCtx}ms, voz ${tSom}ms, total ${ms()}ms | ${body.v || ""}`);
    });
  }

  // ----- pergunta escrita (ou aparelho com versão antiga): responde em JSON -----
  try {
    const texto = String(body.text || "").trim().slice(0, 500), w = body.audio && /wav/i.test(body.mime || "") ? lerWav(body.audio) : null;
    if (!texto && !body.audio) return json({ error: "vazio" }, 400);
    let o: Escrita & { evs: Ev[] } | null = null, audio: string | null = null;
    if (w) { // áudio de aparelho antigo: a conversa ao vivo entende melhor
      const l: Uint8Array[] = [], r = await vivo(w, { som: (b) => l.push(deB64(b)) });
      if (r?.ok) { o = { modelo: r.modelo, pergunta: r.ouviu, resposta: r.disse || r.diga, acao: "", args: {}, evs: r.evs }; if (r.falou && !r.mudo) audio = wav(junta(l)); }
    }
    o ||= await planoB(texto ? [{ text: texto }] : [{ inlineData: { mimeType: (body.mime || "audio/webm").split(";")[0], data: body.audio } }, { text: POR_AUDIO }]);
    const guia = o.evs.find((e) => e.t === "guia"); if (guia && !pode) o.resposta = "Claro, vou te mostrar!";
    if (!audio && o.resposta && !guia && body.voz !== false) audio = await falar(key, o.resposta);
    console.log(`pergunta ${texto ? "escrita" : "falada"} -> ${conta(o.evs) || (o.resposta ? "respondeu" : "quieta")} | ${o.modelo} | total ${ms()}ms`);
    return json({ modelo: o.modelo, pergunta: o.pergunta || texto, resposta: o.resposta, evs: o.evs, guia: guia?.guia || null, dia: guia?.dia || null, audio: body.voz === false ? null : audio });
  } catch (e) {
    const s = (e as { status?: number }).status;
    console.error("assistente:", s, String((e as Error).message).slice(0, 300));
    return s === 429 ? json({ error: "limite" }, 429) : json({ error: "falha" }, 502);
  }
};
