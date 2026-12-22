import { createClient } from "jsr:@supabase/supabase-js@2";
import { MANUAL } from "./manual.ts";

// Rô, a assistente da dona (Gemini). Só quem é admin usa. Este servidor só LÊ o banco: no agendamento por voz ele
// confere tudo e prepara o pedido; quem grava é o aplicativo da dona, depois do "sim" dela.
//
// Pedidos (POST, JSON):
//   { fala: wav 16 kHz em base64, hist, mudo }  -> resposta AO VIVO (text/event-stream), a voz chega enquanto é gerada:
//        {t:"som", b: pcm 16 bits 24 kHz em base64} {t:"texto", x} {t:"guia", guia, dia} {t:"quieta"} {t:"erro", e} {t:"fim", ...}
//        {t:"agenda", ag} (agendamento em andamento) {t:"confirma"} {t:"cancela"}
//   { text } ou { audio, mime }                 -> JSON { pergunta, resposta, audio (wav), guia, dia }
//   { tts }                                     -> JSON { audio (wav) }: só transforma um texto em voz
//   em todos: ag (agendamento em andamento), pode (1 = o aparelho sabe agendar), ha (segundos desde a última resposta), toque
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

const TZ = "America/Sao_Paulo";
const fData = new Intl.DateTimeFormat("en-CA", { timeZone: TZ });
const fHora = new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const fDia = new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric" });
const dKey = (d: Date) => fData.format(d);
const minDia = (d: Date) => { const [h, m] = fHora.format(d).split(":").map(Number); return h * 60 + m; };
const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const brl = (v: number) => "R$ " + v.toFixed(2).replace(".", ",");
const meioDia = (k: string) => new Date(k + "T12:00:00-03:00");
const wdOf = (k: string) => meioDia(k).getUTCDay();
const addDays = (k: string, n: number) => { const d = meioDia(k); d.setUTCDate(d.getUTCDate() + n); return dKey(d); };
const PM: Record<string, string> = { pix: "Pix", credito: "Crédito", debito: "Débito", dinheiro: "Dinheiro" };

const VOZ = Deno.env.get("GEMINI_VOICE") || "Aoede";
const API = "https://generativelanguage.googleapis.com/v1beta";
const WSS = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const AO_VIVO = ["gemini-3.8-live", "gemini-4-live", "gemini-3.1-flash-live-preview"];
const TEXTO = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.7-flash", "gemini-3.5-flash"];
const TTS = ["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts", "gemini-3.1-flash-tts-preview", "gemini-2.5-flash-preview-tts"];
const PAUSA: Record<string, number> = {}; // modelo -> até quando não tentar (sem limite ou fora do ar)
const livres = (l: string[]) => { const a = l.filter((m) => (PAUSA[m] || 0) < Date.now()); return a.length ? a : l.slice(0, 1); };
const semLimite = (m: string, msg: string) => { PAUSA[m] = Date.now() + (/per ?day|daily|RequestsPerDay/i.test(msg) ? 3600e3 : 45e3); };

const GUIAS = ["bloquear", "desbloquear", "agendar", "pagamento", "aviso", "faturamento", "servicos", "agenda", "clientes"];
const diaOk = (d: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(String(d || "")) ? String(d) : null);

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
type Res = { ok: boolean; motivo: string; modelo: string; quieta: boolean; guia: string | null; dia: string | null; acao: "" | "confirma" | "cancela"; ag: Ag | null; vozAg: boolean; ouviu: string; disse: string; falou: boolean; tPronto: number; tSom: number; ms: number };
type Ferr = { funcoes?: unknown[]; agendar?: (a: Record<string, unknown>) => Promise<Ag>; pend?: Partial<Ag> | null; atento?: boolean };
type Out = { agenda?: (g: Ag) => void; som?: (b64: string) => void; texto?: (t: string) => void; ouviu?: (t: string) => void };
const temFala = (t: string) => /\p{L}{2,}[^\p{L}]+\p{L}{2,}/u.test(t); // pelo menos duas palavras
const limpa = (t: string) => t.replace(/<[^>]*>?/g, " ").replace(/\{[^}]*\}?/g, " ").replace(/[`*_#]+/g, "").replace(/\s+/g, " ").replace(/^[\s\-–—.]+$/, "").trim();

function aoVivo(key: string, modelo: string, sis: string, enviar: unknown[], out: Out, op: Ferr & { manual?: boolean; sinal?: AbortSignal } = {}) {
  return new Promise<Res>((ok) => {
    const t0 = Date.now();
    const r: Res = { ok: false, motivo: "", modelo, quieta: false, guia: null, dia: null, acao: "", ag: null, vozAg: false, ouviu: "", disse: "", falou: false, tPronto: 0, tSom: 0, ms: 0 };
    let acabou = false, tEnv = 0, relogio: ReturnType<typeof setTimeout> | undefined, preso: string[] = [], bruto = "", espera = false, nAg = 0;
    let ws: WebSocket;
    const fim = (bom: boolean, motivo = "") => {
      if (acabou) return; acabou = true; clearTimeout(relogio);
      r.ok = bom; r.motivo = motivo; r.ms = Date.now() - t0; r.disse = limpa(bruto); r.ouviu = limpa(r.ouviu);
      if (bom && !r.falou && !r.guia && !r.ag && !r.acao) r.quieta = true;
      try { ws.close(); } catch (_) { /* já fechou */ }
      ok(r);
    };
    const arma = (ms: number, f: () => void) => { clearTimeout(relogio); relogio = setTimeout(f, ms); };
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
        ...(op.funcoes ? { tools: [{ functionDeclarations: op.funcoes }] } : {}),
      },
    }));
    ws.onerror = () => { /* o onclose traz o motivo */ };
    ws.onclose = (e) => fim(r.falou || !!r.guia || !!r.ag, r.falou || r.guia || r.ag ? "" : `fechou ${e.code} ${String(e.reason).replaceAll(key, "***").slice(0, 200)}`);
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
        if (r.ag) { /* já está agendando */ } else if (op.manual && !op.atento && !r.falou && !temFala(r.ouviu)) arma(Math.max(500, 3500 - (Date.now() - tEnv)), () => fim(false, "sem resposta")); // barulho: não precisa esperar tanto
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
        if (espera) { espera = false; r.vozAg = true; }
        out.som?.(b);
        arma(3000, () => fim(true)); // normalmente quem encerra é o generationComplete, logo abaixo
      }
      const fs = m.toolCall?.functionCalls || [], fa = op.agendar && fs.find((f: { name: string }) => f.name === "agendar");
      if (fa) {
        if (++nAg > 2 && r.ag) return fim(true);
        espera = true; arma(6000, () => fim(!!r.ag, "agendar"));
        op.agendar!(fa.args || {}).then((g) => {
          if (acabou) return;
          r.ag = g; bruto = ""; out.agenda?.(g);
          ws.send(JSON.stringify({ toolResponse: { functionResponses: [{ id: fa.id, name: fa.name, response: { diga: g.diga } }] } }));
          arma(4000, () => fim(true)); // se a voz não vier, o servidor fala por outro caminho
        }).catch((e) => fim(false, "agendar: " + String(e?.message || e).slice(0, 120)));
        return;
      }
      for (const f of fs) {
        if (f.name === "ficar_quieta") return fim(true);
        if (f.name === "confirmar_agendamento" && op.pend?.pronto) { r.acao = "confirma"; return fim(true); }
        if (f.name === "cancelar_agendamento" && op.pend) { r.acao = "cancela"; return fim(true); }
        if (f.name === "mostrar_como_fazer" && GUIAS.includes(f.args?.tarefa)) { r.guia = f.args.tarefa; r.dia = diaOk(f.args.dia); return arma(150, () => fim(true)); }
      }
      if (espera) return; // chamou a agenda: a fala dela ainda vem
      if (sc?.interrupted) return fim(r.falou, "interrompido");
      if (sc?.turnComplete) return arma(60, () => fim(true));
      if (sc?.generationComplete) return arma(350, () => fim(true)); // todo o som já veio; espera só o fim da legenda
    };
  });
}
const MOSTRAR = {
  name: "mostrar_como_fazer",
  description: "Mostra na tela do painel, passo a passo, onde a Raquel deve tocar. Use quando ela perguntar COMO ou ONDE ELA faz uma destas coisas no painel, ou pedir uma delas que você não faz: bloquear = fechar a agenda, folga, feriado; desbloquear = liberar horário bloqueado; agendar = como marcar uma cliente pela tela; pagamento = lançar ou receber pagamento; aviso = mandar aviso para todas as clientes; faturamento = ver o relatório de quanto entrou; servicos = mudar serviços e preços; agenda = abrir a agenda do dia; clientes = abrir a lista de clientes. Não use para perguntas sobre o que a CLIENTE faz no aplicativo: essas você responde falando.",
  parameters: { type: "OBJECT", properties: { tarefa: { type: "STRING", enum: GUIAS }, dia: { type: "STRING", description: "dia que ela citou, no formato AAAA-MM-DD" } }, required: ["tarefa"] },
};
const QUIETA = {
  name: "ficar_quieta",
  description: "Chame quando a fala NÃO for para você: conversa com cliente ou outra pessoa, telefone, música, TV, barulho, a voz de uma assistente (você mesma em outro aparelho), ou ela dizendo que não é nada. Depois de chamar, não diga nada.",
};
function funcoes(d: Dados, p: Partial<Ag> | null, pode: boolean, quieta: boolean) {
  const f: unknown[] = [MOSTRAR];
  if (pode) {
    f.push({
      name: "agendar",
      description: "Marca uma cliente NOVA na agenda. Chame quando a Raquel mandar você agendar, marcar ou anotar alguém, e também quando ela responder ou corrigir algo de um agendamento em andamento. Passe só o que ela disse; o que faltar a função pergunta. Nunca invente.",
      parameters: {
        type: "OBJECT", properties: {
          cliente: { type: "STRING", description: "o nome como ela falou, sem completar o sobrenome por conta própria" },
          dia: { type: "STRING", description: "AAAA-MM-DD. Só se ela disser o dia" }, hora: { type: "STRING", description: 'HH:MM em 24 horas ("às duas" = 14:00). Só se ela disser' },
          servico: { type: "STRING", enum: d.sv.map((x) => x.name), description: "só se ela disser. Mão e pé juntos é o serviço que tem os dois no nome" },
          ...(d.ad.length ? { adicionais: { type: "ARRAY", items: { type: "STRING", enum: d.ad.map((x) => x.name) }, description: "só se ela pedir algo A MAIS junto com o serviço" } } : {}),
          sem_cadastro: { type: "BOOLEAN", description: "true só se ela disser que é outra pessoa, cliente nova ou sem cadastro" },
        },
      },
    });
    if (p?.pronto) f.push({ name: "confirmar_agendamento", description: "A Raquel aceitou o agendamento que você acabou de ler para ela (sim, pode, isso, confirma, ok, beleza)." });
    if (p) f.push({ name: "cancelar_agendamento", description: "A Raquel desistiu do agendamento em andamento (não, deixa, cancela, esquece)." });
  }
  if (quieta) f.push(QUIETA);
  return f;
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
  const chama = () => {
    const m = fila.shift(); if (!m) return;
    const c = new AbortController(); corta.set(m, c);
    andam.set(m, aoVivo(key, m, sis, ent.pcm ? pedacos(ent.pcm, ent.rate || 16000) : [{ realtimeInput: { text: ent.texto } }], {
      som: (b) => { if (!dono) { dono = m; soEste(m); } if (dono === m) out.som?.(b); },
      agenda: (g) => { if (!dono) { dono = m; soEste(m); } if (dono === m) out.agenda?.(g); },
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
  if (!r.ok) { const e = new Error(String(j?.error?.message || r.status)) as Error & { status?: number }; e.status = r.status; throw e; }
  return j;
}
type Escrita = { modelo: string; pergunta: string; resposta: string; guia: string | null; dia: string | null; acao: string; args: Record<string, unknown> };
async function porTexto(key: string, sis: string, parts: unknown[], d: Dados, pode: boolean): Promise<Escrita> {
  let st = 0;
  const um = async (m: string): Promise<Escrita> => {
    try {
      const j = await gemini(key, m, {
        systemInstruction: { parts: [{ text: sis }] }, contents: [{ role: "user", parts }],
        generationConfig: {
          temperature: 0.2, maxOutputTokens: 600, responseMimeType: "application/json",
          responseSchema: {
            type: "OBJECT", properties: {
              pergunta: { type: "STRING" }, acao: { type: "STRING", enum: ["responder", "guia", ...(pode ? ["agendar", "confirmar", "cancelar"] : []), "quieta"] },
              resposta: { type: "STRING" }, guia: { type: "STRING", enum: ["nenhum", ...GUIAS] }, dia: { type: "STRING" },
              ...(pode ? { cliente: { type: "STRING" }, hora: { type: "STRING" }, servico: { type: "STRING", enum: ["nenhum", ...d.sv.map((x) => x.name)] }, sem_cadastro: { type: "BOOLEAN" } } : {}),
            }, required: ["pergunta", "acao", "resposta", "guia"],
          },
        },
      });
      const raw = (j?.candidates?.[0]?.content?.parts || []).filter((p: { thought?: boolean }) => !p.thought).map((p: { text?: string }) => p.text || "").join("");
      const o = JSON.parse(raw);
      return { modelo: m, pergunta: String(o.pergunta || ""), resposta: o.acao === "quieta" ? "" : String(o.resposta || "").trim(), guia: o.acao === "guia" && GUIAS.includes(o.guia) ? o.guia as string : null, dia: diaOk(o.dia), acao: String(o.acao || ""), args: { cliente: o.cliente, dia: o.dia, hora: o.hora, servico: o.servico, sem_cadastro: o.sem_cadastro } };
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

// ---------- dados do estúdio (só leitura) ----------
// deno-lint-ignore no-explicit-any
type L = any;
export type Dados = {
  agora: Date; hoje: string; fim: string; ap: L[]; hist: L[]; pay: L[]; bl: L[]; oh: L[]; pr: L[]; sv: L[]; ad: L[]; cl: L[]; wl: L[]; an: L[];
  doDia: (k: string) => Promise<{ ap: L[]; bl: L[] }>;
};
const ini0 = (k: string) => k + "T00:00:00-03:00";
export const noDia = (k: string) => (x: L) => new Date(x.starts_at) < new Date(ini0(addDays(k, 1))) && new Date(x.ends_at) > new Date(ini0(k));
// pago adiantado vira "concluído" antes da hora, mas o horário continua sendo da cliente
const ocupa = (agora: Date) => (x: L) => x.status === "booked" || (x.status === "done" && new Date(x.starts_at) > agora);
async function carregar(db: L): Promise<Dados> {
  const agora = new Date(), hoje = dKey(agora), ini = addDays(hoje, -7), fim = addDays(hoje, 45);
  const mesAnt = (() => { const d = meioDia(hoje.slice(0, 8) + "01"); d.setUTCMonth(d.getUTCMonth() - 1); return dKey(d).slice(0, 8) + "01"; })();
  const nomes = ["ap", "hist", "pay", "bl", "oh", "pr", "sv", "ad", "cl", "wl", "an"];
  const rs = await Promise.all([
    db.from("appointments").select("id,starts_at,ends_at,status,service_name,addon_names,price,professional_id,client_id,guest_name,guest_phone,cancelled_by,booked_by,profiles(name)").gte("starts_at", ini0(ini)).lt("starts_at", ini0(fim)).order("starts_at"),
    db.from("appointments").select("starts_at,status,client_id,guest_name").gte("starts_at", ini0(addDays(hoje, -200))).lt("starts_at", ini0(ini)).order("starts_at", { ascending: false }).limit(1000),
    db.from("payments").select("amount,method,paid_at,appointment_id,description").gte("paid_at", ini0(mesAnt)).order("paid_at", { ascending: false }).limit(1000),
    db.from("time_blocks").select("starts_at,ends_at,reason,professional_id").gte("ends_at", agora.toISOString()).lt("starts_at", ini0(fim)).order("starts_at"),
    db.from("opening_hours").select("*"),
    db.from("professionals").select("id,name").eq("active", true).order("sort"),
    db.from("services").select("id,name,price,minutes,category").eq("active", true).is("deleted_at", null).order("sort"),
    db.from("addons").select("id,name,price,minutes").eq("active", true).order("sort"),
    db.from("profiles").select("id,name,created_at").eq("is_admin", false).order("name").limit(1000),
    db.from("waitlist").select("day,service_id,profiles(name)").gte("day", hoje).order("day").limit(50),
    db.from("announcements").select("title,body,created_at").order("created_at", { ascending: false }).limit(3),
  ]);
  const o: Record<string, L> = {};
  rs.forEach((r, i) => { if (r.error) throw r.error; o[nomes[i]] = r.data || []; });
  const doDia = async (k: string) => {
    if (k >= hoje && k < addDays(fim, -1)) return { ap: o.ap.filter((x: L) => ocupa(agora)(x) && noDia(k)(x)), bl: o.bl.filter(noDia(k)) };
    const [a, b] = await Promise.all([
      db.from("appointments").select("starts_at,ends_at,status,client_id,guest_name,professional_id,profiles(name)").in("status", ["booked", "done"]).lt("starts_at", ini0(addDays(k, 1))).gt("ends_at", ini0(k)),
      db.from("time_blocks").select("starts_at,ends_at,reason,professional_id").lt("starts_at", ini0(addDays(k, 1))).gt("ends_at", ini0(k)),
    ]);
    if (a.error || b.error) throw a.error || b.error; return { ap: a.data, bl: b.data };
  };
  return { agora, hoje, fim, doDia, ...o } as Dados;
}

// ---------- jeito de falar ----------
const WD = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];
const MES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const NH = ["meia-noite", "uma", "duas", "três", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez", "onze", "meio-dia"];
const horaF = (m: number, turno = true) => { const h = Math.floor(m / 60) % 24, n = m % 60; return NH[h === 12 ? 12 : h % 12] + (n === 30 ? " e meia" : n ? " e " + n : "") + (!turno || h % 12 === 0 ? "" : h < 12 ? " da manhã" : h < 18 ? " da tarde" : " da noite"); };
const crase = (m: number, p = "à") => { const h = Math.floor(m / 60) % 24; return h === 12 ? (p === "à" ? "ao " : "do ") : h % 12 < 2 ? (p === "à" ? "à " : "da ") : p === "à" ? "às " : "das "; };
const asH = (m: number, t = true) => crase(m) + horaF(m, t);
const diaF = (d: Dados, k: string) => k === d.hoje ? "hoje" : k === addDays(d.hoje, 1) ? "amanhã, " + WD[wdOf(k)] : `${WD[wdOf(k)]}, ${+k.slice(8)} de ${MES[+k.slice(5, 7) - 1]}`;
const durF = (m: number) => { const h = Math.floor(m / 60), n = m % 60; return [h ? h + (h > 1 ? " horas" : " hora") : "", n === 30 && h ? "meia" : n ? n + " minutos" : ""].filter(Boolean).join(" e "); };
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const nomeAp = (a: L) => a.profiles?.name || a.guest_name || "uma cliente";

// ---------- agendamento por voz ----------
export type Ag = { nome: string; novo: boolean; cli: string | null; tel: string; dia: string; hora: string; serv: string; servN: string; adic: string[]; adicN: string[]; pro: string; min: number; preco: number; aviso: string; falta: string[]; pronto: boolean; diga: string };
const nrm = (t: unknown) => String(t ?? "").toLowerCase().replace(/ç/g, "s").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9& ]+/g, " ").replace(/\s+/g, " ").trim();
// nomes que soam igual contam como iguais (Thaís/Tais, Luiza/Luísa, Karol/Carol, Emilly/Emily)
const fon = (t: unknown) => nrm(t).replace(/ph/g, "f").replace(/[cs]h/g, "x").replace(/([ln])h/g, "$1i").replace(/h/g, "").replace(/ct/g, "t").replace(/qu(?=[ei])/g, "k").replace(/c(?=[ei])/g, "s").replace(/g(?=[ei])/g, "j").replace(/[cq]/g, "k").replace(/y/g, "i").replace(/w/g, "v").replace(/z/g, "s").replace(/(.)\1+/g, "$1");
function acha(nome: string, cl: L[]): L[] { // clientes com cadastro que batem com o nome falado
  const st = fon(nome).split(" ").filter((x) => x && !["a", "o", "e", "da", "de", "do", "dona", "kliente"].includes(x)); if (!st.length) return [];
  const l = cl.map((c) => { const ct = fon(c.name).split(" "); return { c, p: !st.every((x) => ct.includes(x)) ? 0 : ct.length === st.length ? 3 : ct[0] === st[0] ? 2 : 1 }; });
  const m = Math.max(...l.map((x) => x.p), 0); return m ? l.filter((x) => x.p === m).map((x) => x.c) : [];
}
const porNome = (l: L[], n: unknown) => { const q = nrm(n); if (!q || q === "nenhum") return null; const p = l.filter((x) => nrm(x.name).includes(q)); return l.find((x) => nrm(x.name) === q) || (p.length === 1 ? p[0] : null); };
export async function agendar(d: Dados, a: Record<string, unknown>, p0: Partial<Ag> | null): Promise<Ag> {
  const s = (x: unknown) => (typeof x === "string" ? x.trim().slice(0, 60) : ""), antes = Array.isArray(p0?.falta) ? p0!.falta!.map(String) : [];
  const g: Ag = { nome: s(p0?.nome), novo: p0?.novo === true, cli: null, tel: "", dia: diaOk(p0?.dia) || "", hora: /^\d\d:\d\d$/.test(s(p0?.hora)) ? s(p0!.hora) : "", serv: "", servN: "", adic: [], adicN: [], pro: "", min: 0, preco: 0, aviso: "", falta: [], pronto: false, diga: "" };
  const fim = (t: string) => { g.diga = t; g.pronto = !g.falta.length; return g; };
  // cliente
  if (p0?.cli && d.cl.some((c) => c.id === p0.cli)) g.cli = p0.cli;
  const n = s(a.cliente); if (n) { g.nome = n === n.toLowerCase() ? n.replace(/(^|\s)\S/g, (x) => x.toUpperCase()) : n; g.novo = a.sem_cadastro === true; g.cli = null; } else if (a.sem_cadastro === true) { g.novo = true; g.cli = null; }
  let qual: L[] = [];
  if (g.nome && !g.cli && !g.novo) { const m = acha(g.nome, d.cl); if (m.length === 1) { g.cli = m[0].id; g.nome = m[0].name; } else qual = m.slice(0, 4); }
  if (!g.cli && g.nome.includes(" ")) { const t = [...new Set(d.ap.filter((x) => !x.client_id && x.guest_phone && fon(x.guest_name) === fon(g.nome)).map((x) => x.guest_phone))]; if (t.length === 1) g.tel = String(t[0]); }
  // serviço e adicionais
  const sv = porNome(d.sv, a.servico) || d.sv.find((x) => x.id === p0?.serv) || null;
  const ad = (Array.isArray(a.adicionais) ? a.adicionais.map((x) => porNome(d.ad, x)) : d.ad.filter((x) => (p0?.adic || []).includes(x.id))).filter((x, i, l) => x && x.id !== sv?.id && nrm(x.name) !== nrm(sv?.name) && l.indexOf(x) === i);
  if (sv) { g.serv = sv.id; g.servN = sv.name; }
  g.adic = ad.map((x) => x.id); g.adicN = ad.map((x) => x.name);
  g.min = (sv?.minutes || 0) + ad.reduce((t, x) => t + x.minutes, 0); g.preco = Number(sv?.price || 0) + ad.reduce((t, x) => t + Number(x.price), 0);
  g.pro = d.pr.find((x) => x.id === p0?.pro)?.id || d.pr[0]?.id || "";
  // dia e hora
  if (diaOk(a.dia)) g.dia = String(a.dia);
  if (g.dia && g.dia < d.hoje) { // "dia cinco" que já passou é o do mês que vem
    const [y, m, dd] = g.dia.split("-").map(Number); for (let i = 1; i < 14; i++) { const x = new Date(Date.UTC(y, m - 1 + i, dd, 12)); if (x.getUTCDate() === dd && dKey(x) >= d.hoje) { g.dia = dKey(x); break; } }
  }
  const abre = (k: string) => { const h = d.oh.find((x) => x.weekday === wdOf(k)); return h && h.open_min != null ? h as { open_min: number; close_min: number } : null; };
  const hs = d.oh.filter((x) => x.open_min != null), geral = { open_min: Math.min(...hs.map((x) => x.open_min), 1440), close_min: Math.max(...hs.map((x) => x.close_min), 0) };
  const mh = String(a.hora ?? "").match(/^\s*(\d{1,2})(?:\s*[:hH]\s*(\d{2})?)?/);
  if (mh && +mh[1] < 24 && +(mh[2] || 0) < 60) { let t = +mh[1] * 60 + +(mh[2] || 0); const h = (g.dia && abre(g.dia)) || geral; if (t < h.open_min && t + 720 <= h.close_min + 60) t += 720; g.hora = hm(t); }
  const min = () => +g.hora.slice(0, 2) * 60 + +g.hora.slice(3), agoraM = minDia(d.agora);
  if (g.hora && !g.dia && antes.includes("dia") && !diaOk(a.dia) && abre(d.hoje) && min() > agoraM) g.dia = d.hoje; // já perguntou o dia e ela não disse: propõe hoje
  if (g.dia > addDays(d.hoje, 364)) { g.dia = ""; g.falta = ["dia"]; return fim("Só dá para marcar até um ano para a frente. Para que dia?"); }

  if (!g.nome) g.falta.push("nome"); if (qual.length) g.falta.push("qual"); if (!sv) g.falta.push("servico"); if (!g.dia) g.falta.push("dia"); if (!g.hora) g.falta.push("hora");
  // confere a agenda do dia
  let livres: number[] = [], choque = "";
  if (g.dia) {
    const { ap, bl } = await d.doDia(g.dia), h = abre(g.dia), dur = g.min || 30;
    const clip = (x: L) => { const a1 = new Date(x.starts_at), b1 = new Date(x.ends_at); return { x, a: dKey(a1) < g.dia ? 0 : minDia(a1), b: dKey(b1) > g.dia ? 1440 : minDia(b1) }; };
    const oc = ap.filter((x) => !x.professional_id || x.professional_id === g.pro).map(clip).sort((x, y) => x.a - y.a), fe = bl.filter((x) => !x.professional_id || x.professional_id === g.pro).map(clip);
    if (h) for (let t = h.open_min; t <= h.close_min; t += 15) if (!(g.dia === d.hoje && t < agoraM) && ![...oc, ...fe].some((x) => t < x.b && t + dur > x.a)) livres.push(t);
    if (g.hora) {
      const t = min(), c = oc.find((x) => t < x.b && t + dur > x.a);
      if (c) {
        const L1 = livres.filter((x) => x < t).pop(), L2 = livres.find((x) => x > t), op = [L1, L2].filter((x) => x != null) as number[];
        choque = (t >= c.a ? `${cap(diaF(d, g.dia))}, ${asH(t)}, já tem ${nomeAp(c.x)}, até ${asH(c.b)}. ` : `${cap(diaF(d, g.dia))}, ${asH(t)}, não cabe: esse serviço leva ${durF(dur)}, e ${asH(c.a)} já tem ${nomeAp(c.x)}. `) +
          (op.length ? `${op.length > 1 ? "Os horários livres mais perto são" : "O horário livre mais perto é"} ${op.map((x) => asH(x)).join(" e ")}. Qual você quer?` : "Nesse dia não tem mais horário livre para esse serviço. Quer outro dia?");
        g.hora = ""; if (!op.length) { g.dia = ""; g.falta.push("dia"); } g.falta.push("hora");
      } else {
        const f = fe.find((x) => t < x.b && t + dur > x.a), outro = ap.find((x) => (g.cli ? x.client_id === g.cli : !x.client_id && fon(x.guest_name) === fon(g.nome)));
        g.aviso = f ? `esse horário está bloqueado${f.x.reason ? ", " + f.x.reason : ""}` : !h ? `${WD[wdOf(g.dia)]} o estúdio não abre` : t < h.open_min || t > h.close_min ? "esse horário é fora do funcionamento" : g.dia === d.hoje && t < agoraM - 5 ? "esse horário já passou" : outro ? `${g.nome.split(" ")[0]} já tem horário nesse dia, ${asH(minDia(new Date(outro.starts_at)))}` : "";
      }
    }
  }
  g.falta = [...new Set(g.falta)];
  if (choque && !qual.length) return fim(choque);
  if (qual.length) { const l = qual.map((c) => c.name); return fim(`Qual ${g.nome}: ${l.slice(0, -1).join(", ")} ou ${l[l.length - 1]}?`); }
  if (g.falta.length === 1 && g.falta[0] === "hora") {
    const fx: [number, number][] = []; for (const t of livres) { const u = fx[fx.length - 1]; if (u && t - u[1] === 15) u[1] = t; else fx.push([t, t]); }
    return fim("Que horas? " + (fx.length ? `Tem livre ${fx.slice(0, 3).map(([x, y]) => (x === y ? asH(x) : `${crase(x, "de")}${horaF(x, x < 720 && y >= 720)} ${asH(y)}`)).join(" e ")}.` : "Olha, esse dia não tem horário livre."));
  }
  const fs = g.falta.filter((x) => x !== "nome"), um: Record<string, string> = { servico: "Qual serviço vai ser?", dia: "Para que dia?" };
  const P: Record<string, string> = { servico: "qual serviço", dia: "para que dia", hora: "que horas" };
  if (g.falta.length) {
    if (!g.falta.includes("nome")) return fim(fs.length === 1 ? um[fs[0]] : cap(fs.map((x) => P[x]).join(", ").replace(/, ([^,]*)$/, " e $1")) + "?");
    return fim(fs.length ? `Claro! Me diz o nome da cliente, ${fs.map((x) => P[x].replace("qual ", "o ").replace("para que ", "o ").replace("que horas", "a hora")).join(", ").replace(/, ([^,]*)$/, " e $1")}.` : "Qual o nome da cliente?");
  }
  const resumo = `${g.nome}, ${g.servN.toLowerCase()}${g.adicN.length ? " com " + g.adicN.join(" e ").toLowerCase() : ""}, ${diaF(d, g.dia)}, ${asH(min())}.`;
  return fim(g.aviso ? `Atenção: ${g.aviso}. ${resumo} Marco mesmo assim?` : `${resumo} Posso confirmar?`);
}

// ---------- o que ela sabe ----------
function contexto(d: Dados) {
  const { agora, hoje } = d, amanha = addDays(hoje, 1), T: string[] = [];
  const multi = d.pr.length > 1, proN = (id: string | null) => d.pr.find((p) => p.id === id)?.name || "";
  const pagoPor: Record<string, number> = {}; for (const p of d.pay) if (p.appointment_id) pagoPor[p.appointment_id] = (pagoPor[p.appointment_id] || 0) + Number(p.amount);
  const st: Record<string, string> = { booked: "agendado", done: "concluído", no_show: "faltou", cancelled: "cancelado" };
  const nd = (k: string) => `${k} (${WD[wdOf(k)]}${k === hoje ? ", HOJE" : k === amanha ? ", AMANHÃ" : ""})`;
  const h2 = (x: string) => fHora.format(new Date(x));
  T.push(`Agora: ${fDia.format(agora)}, ${fHora.format(agora)} (horário de Brasília). Hoje = ${hoje}.`);
  const hrs = [0, 1, 2, 3, 4, 5, 6].map((w) => d.oh.find((x) => x.weekday === w));
  T.push("Funcionamento (primeiro e último horário de início): " + hrs.map((h, i) => `${WD[i]} ${h && h.open_min != null ? hm(h.open_min) + "–" + hm(h.close_min) : "fechado"}`).join("; "));
  if (multi) T.push("Profissionais: " + d.pr.map((p) => p.name).join(", "));
  T.push("SERVIÇOS: " + d.sv.map((s) => `${s.name} ${brl(Number(s.price))} ${durF(s.minutes)}`).join("; ") + ". ADICIONAIS: " + (d.ad.map((s) => `${s.name} ${brl(Number(s.price))} ${durF(s.minutes)}`).join("; ") || "nenhum"));

  T.push("\nAGENDAMENTOS (de 7 dias atrás até 45 dias à frente; dia que não aparece não tem cliente):");
  const porData: Record<string, L[]> = {}; for (const a of d.ap) (porData[dKey(new Date(a.starts_at))] ||= []).push(a);
  for (const k of [...new Set([hoje, amanha, ...Object.keys(porData)])].sort()) {
    const l = porData[k] || [], val = l.filter((a) => a.status !== "cancelled" && a.status !== "no_show");
    T.push(`${nd(k)}: ${val.length ? `${val.length} cliente${val.length > 1 ? "s" : ""}, total previsto ${brl(val.reduce((s, a) => s + Number(a.price), 0))}` : "nenhuma cliente"}`);
    for (const a of l) {
      const pago = pagoPor[a.id] || 0, canc = a.status === "cancelled" ? (a.cancelled_by === "client" ? " (pela cliente)" : a.cancelled_by === "studio" ? " (pela dona)" : "") : "";
      T.push(`- ${h2(a.starts_at)}–${h2(a.ends_at)} ${nomeAp(a)}: ${a.service_name}${(a.addon_names || []).length ? " + " + a.addon_names.join(", ") : ""}, ${brl(Number(a.price))}, ${st[a.status] || a.status}${canc}${multi ? ", com " + proN(a.professional_id) : ""}${pago ? `, pago ${brl(pago)}` : ""}`);
    }
  }
  T.push("\nBLOQUEIOS (horários fechados):");
  for (const b of d.bl) T.push(`- de ${nd(dKey(new Date(b.starts_at)))} ${h2(b.starts_at)} até ${nd(dKey(new Date(b.ends_at)))} ${h2(b.ends_at)}${b.reason ? " — " + b.reason : ""}${multi ? " (" + (proN(b.professional_id) || "todas") + ")" : ""}`);
  if (!d.bl.length) T.push("- nenhum");

  T.push("\nHORÁRIOS LIVRES nos próximos 21 dias (intervalos sem cliente nem bloqueio, dentro do funcionamento):");
  for (let i = 0; i < 21; i++) {
    const k = addDays(hoje, i), h = hrs[wdOf(k)]; if (!h || h.open_min == null) { T.push(`${nd(k)}: fechado`); continue; }
    const fimDia = h.close_min + 60, busy: [number, number][] = [], liv: string[] = []; // último início + um atendimento curto
    for (const x of [...d.ap.filter(ocupa(agora)), ...d.bl].filter(noDia(k))) { const s = new Date(x.starts_at), e = new Date(x.ends_at); busy.push([dKey(s) < k ? 0 : minDia(s), dKey(e) > k ? 1440 : minDia(e)]); }
    busy.sort((x, y) => x[0] - y[0]);
    let t = Math.max(h.open_min, i === 0 ? Math.ceil((minDia(agora) + 30) / 15) * 15 : 0);
    for (const [a, b] of busy) { if (a > t && t <= h.close_min) liv.push(`${hm(t)}–${hm(Math.min(a, fimDia))}`); t = Math.max(t, b); }
    if (t <= h.close_min) liv.push(`${hm(t)}–${hm(fimDia)}`);
    T.push(`${nd(k)}: ${liv.length ? liv.join(", ") : "sem horário livre"}`);
  }

  T.push("\nRECEBIMENTOS já lançados:");
  const soma = (a: string, b: string) => { const m: Record<string, number> = {}; let t = 0; for (const p of d.pay) { const k = dKey(new Date(p.paid_at)); if (k >= a && k < b) { m[p.method] = (m[p.method] || 0) + Number(p.amount); t += Number(p.amount); } } return t ? `${brl(t)} (${Object.entries(m).map(([x, v]) => `${PM[x] || x} ${brl(v)}`).join(", ")})` : "nada lançado"; };
  const seg = addDays(hoje, -((wdOf(hoje) + 6) % 7)), mes = hoje.slice(0, 8) + "01", mAnt = addDays(mes, -1).slice(0, 8) + "01";
  T.push(`hoje: ${soma(hoje, amanha)}; ontem: ${soma(addDays(hoje, -1), hoje)}; esta semana (desde segunda): ${soma(seg, amanha)}; semana passada: ${soma(addDays(seg, -7), seg)}; este mês: ${soma(mes, amanha)}; mês passado: ${soma(mAnt, mes)}`);
  const dias = [...new Set(d.pay.map((p) => dKey(new Date(p.paid_at))))].sort().reverse().slice(0, 31); if (dias.length) T.push("por dia: " + dias.map((k) => `${k} ${soma(k, addDays(k, 1))}`).join("; "));

  // clientes: visitas dos últimos 200 dias, última e próxima
  const C: Record<string, { v: number; u: string; p: string; f: number; n: string }> = {}, vz = () => ({ v: 0, u: "", p: "", f: 0, n: "" });
  for (const a of [...d.hist, ...d.ap]) {
    if (a.status === "cancelled") continue; const c = (C[a.client_id || "s " + fon(a.guest_name)] ||= vz()), k = dKey(new Date(a.starts_at)); c.n ||= a.guest_name || "";
    if (a.status === "no_show") c.f++; else if (new Date(a.starts_at) < agora) { c.v++; if (k > c.u) c.u = k; } else if (!c.p || k < c.p.slice(0, 10)) c.p = `${k} ${h2(a.starts_at)}`;
  }
  const lin = (n: string, c = vz()) => `${n}: ${c.v} visita${c.v === 1 ? "" : "s"}${c.u ? ", última " + c.u : ""}${c.p ? ", próxima " + c.p : ""}${c.f ? `, faltou ${c.f}x` : ""}`;
  T.push(`\nCLIENTES COM CADASTRO (${d.cl.length}; novas este mês: ${d.cl.filter((c) => dKey(new Date(c.created_at)) >= mes).length}; visitas dos últimos 200 dias):`, d.cl.slice(0, 200).map((c) => lin(c.name || "sem nome", C[c.id])).join("; ") || "nenhuma");
  const sem = Object.entries(C).filter(([k]) => k.startsWith("s ")).map(([, c]) => c); if (sem.length) T.push("SEM CADASTRO (marcadas pela Raquel): " + sem.slice(-80).map((c) => lin(c.n, c)).join("; "));
  if (d.wl.length) T.push("LISTA DE ESPERA: " + d.wl.map((w) => `${w.profiles?.name || "cliente"} para ${w.day} (${d.sv.find((s) => s.id === w.service_id)?.name || "serviço"})`).join("; ")); else T.push("LISTA DE ESPERA: ninguém");
  T.push("ÚLTIMOS AVISOS ENVIADOS ÀS CLIENTES: " + (d.an.map((a) => `${dKey(new Date(a.created_at))} "${String(a.body).slice(0, 120)}"`).join("; ") || "nenhum"));
  return T.join("\n");
}

const BASE = `Você é a Rô, a assistente de voz do estúdio de unhas Raquel Nails, dentro do painel que a dona, a Raquel, usa no iPad e no celular.
Fale sempre em português do Brasil, com sotaque brasileiro, jeito simpático e natural, curto: 1 ou 2 frases (até 3 para explicar como fazer algo). Sem listas e sem emojis. Diga horários como "duas da tarde" ou "nove e meia da manhã" e valores como "cento e vinte reais".

O QUE VOCÊ SABE:
- O site e o aplicativo inteiros: use o MANUAL.
- Agenda, clientes, serviços, preços e dinheiro: use SOMENTE os DADOS DO ESTÚDIO. Se não estiver lá, diga que não encontrou. Nunca invente nomes, horários ou valores.
- Outros assuntos (uma conta, uma dica, uma curiosidade): responda curto, com o que você sabe.
"Quanto entrou" são os recebimentos já lançados. Se não houver nenhum lançado, diga isso e conte o total previsto da agenda.
Você não cancela, não remarca, não lança pagamento, não manda aviso e não muda preço: quando ela pedir, diga onde tocar, com as palavras do manual, ou mostre na tela.`;
const AGENDAR = `

AGENDAR CLIENTE: quando a Raquel MANDAR você agendar, marcar ou anotar uma cliente ("agenda a Maria sexta às duas"), chame a função agendar com o que ela disse, mesmo que falte alguma coisa. A função confere a agenda e devolve em "diga" o que você deve falar: fale exatamente aquilo, sem acrescentar nada. Nunca diga que agendou ou que está marcado: quem avisa é o aplicativo, depois do sim dela.
Só vale para horário novo. Se ela quiser mudar ou cancelar um horário que JÁ ESTÁ na agenda, não chame agendar: explique como fazer. Se ela estiver combinando o horário com a própria cliente, não é com você.`;
const SO_TELA = `
Você ainda não agenda sozinha neste aparelho: se ela pedir para agendar, mostre na tela como fazer.`;
function andamento(p: Partial<Ag> | null) {
  if (!p) return "";
  const x = [`cliente ${p.nome || "(falta)"}`, `serviço ${p.servN || "(falta)"}`, `dia ${p.dia || "(falta)"}`, `hora ${p.hora || "(falta)"}`].join("; ");
  return `

AGENDAMENTO EM ANDAMENTO: ${x}. Você acabou de dizer: "${p.diga || ""}"
${p.pronto ? "Ele está pronto e só falta o sim. Se ela aceitar (sim, pode, isso, confirma, ok, beleza), chame confirmar_agendamento. Se corrigir algo, chame agendar só com a correção." : "Se ela responder ao que você perguntou, chame agendar só com o que ela disse agora."} Se desistir, chame cancelar_agendamento. Um "sim" no meio de uma conversa com outra pessoa não vale.`;
}
const ouvir = (ha: number | null, toque: boolean) => toque ? `

Ela acabou de tocar em você para falar: esta fala É para você. Responda sempre. Se não der para entender, peça para repetir.` : `

QUANDO RESPONDER E QUANDO FICAR QUIETA (muito importante):
O microfone fica sempre aberto no estúdio, então você também escuta a Raquel conversando com clientes, ao telefone, música e TV.
- Responda quando a fala for para você: perguntas ou pedidos sobre a agenda, clientes, horários, dinheiro, o aplicativo ou o painel; quando chamarem "Rô", "robô" ou "assistente"; um cumprimento para você; ou uma pergunta que se faz a uma assistente (que horas são, uma conta).
- Se for uma cliente pedindo horário para ela mesma ("você tem horário semana que vem? eu queria fazer o pé"), chame ficar_quieta: é com a Raquel, não com você.
- Se for conversa com outra pessoa, telefone, comentário solto, música, TV, barulho, ou se ela disser que não é nada: chame a função ficar_quieta e não diga nada, nem "ok".
- Se ouvir uma assistente falando, chame ficar_quieta: é a sua própria voz ou a Rô em outro aparelho. Dá para reconhecer porque é uma frase AFIRMANDO dados do estúdio ("Amanhã você tem a Maria às nove", "Hoje entrou tanto") ou uma frase pronta de assistente ("Oi! Pode falar", "Prontinho", "Toque aqui", "Eu sou a Rô"); a Raquel PERGUNTA, não afirma.
- Na dúvida, se parecer uma pergunta sobre o estúdio, responda.${ha != null && ha <= 60 ? `
VOCÊS ESTÃO CONVERSANDO AGORA: você falou com ela há ${ha} segundos. Uma pergunta curta ou uma continuação ("e no sábado?", "e a Bia?", "quanto deu?") é para você: responda usando a conversa. Só fique quieta se for claramente com outra pessoa.` : ""}`;
const MOSTRA = `
Quando ela perguntar COMO fazer algo no painel que a função mostrar_como_fazer sabe mostrar, chame essa função, sem falar nada.`;
const porEscrito = (pode: boolean) => `
Responda em JSON. "acao": "responder" = pergunta sobre dados, sobre o aplicativo ou outro assunto (escreva a resposta completa em "resposta"; vale para quase tudo); "guia" = ela perguntou COMO ELA faz algo no painel (preencha "guia": bloquear = fechar a agenda, folga, feriado; desbloquear = liberar horário; agendar = como marcar uma cliente pela tela; pagamento = lançar pagamento; aviso = mandar aviso para todas; faturamento = relatório de quanto entrou; servicos = serviços e preços; agenda = agenda do dia; clientes = lista de clientes)${pode ? '; "agendar" = ela mandou marcar uma cliente ou respondeu sobre o agendamento em andamento (preencha só o que ela disse: cliente, dia, hora em HH:MM, servico); "confirmar" = aceitou o agendamento pronto; "cancelar" = desistiu dele' : ""}; "quieta" = não era para você (deixe "resposta" vazia). "dia" é AAAA-MM-DD, se ela citar um dia.`;
const POR_AUDIO = `Este áudio veio do microfone sempre aberto do estúdio. Transcreva em "pergunta" e decida a "acao".`;
function historico(h: unknown) {
  if (!Array.isArray(h) || !h.length) return "";
  const l = h.slice(-6).map((x) => `Raquel: ${String(x?.q || "").slice(0, 160)}\nRô: ${String(x?.a || "").slice(0, 240)}`);
  return "\n\nCONVERSA DE AGORA HÁ POUCO (para entender perguntas como \"e depois?\"; não repita):\n" + l.join("\n");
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

type Corpo = { text?: string; audio?: string; mime?: string; tts?: string; voz?: boolean; fala?: string; hist?: unknown; mudo?: boolean; diag?: unknown; v?: string; ag?: Partial<Ag> | null; pode?: number; ha?: number; toque?: boolean };
// monta as instruções e as funções que a IA recebe neste pedido
export function preparar(d: Dados, body: Corpo) {
  const pode = body.pode === 1 && d.sv.length > 0, pend = pode && body.ag && typeof body.ag === "object" ? body.ag : null;
  const ha = typeof body.ha === "number" && body.ha >= 0 ? Math.round(body.ha) : null, toque = body.toque === true, atento = !!pend || toque || (ha != null && ha <= 60);
  const falado = !!(body.fala || body.audio), miolo = BASE + (pode ? AGENDAR + andamento(pend) : SO_TELA) + (falado ? ouvir(ha, toque) : "");
  const dados = "\n\nMANUAL DO SITE E DO APLICATIVO:\n" + MANUAL + "\n\nDADOS DO ESTÚDIO:\n" + contexto(d) + historico(body.hist);
  const op: Ferr = { funcoes: funcoes(d, pend, pode, falado && !toque), agendar: pode ? (a) => agendar(d, a, pend) : undefined, pend, atento };
  return { pode, pend, ha, toque, sis: miolo + MOSTRA + dados, sisB: miolo + porEscrito(pode) + dados, op };
}
const junta = (l: Uint8Array[]) => { const u = new Uint8Array(l.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of l) { u.set(x, o); o += x.length; } return u; };
// "entrar" e "chave" só são trocados na função de teste (agenda de mentira)
export const servir = (cfg: { entrar?: (auth: string, comDados: boolean) => Promise<Quem>; chave?: () => Promise<string>; semVoz?: () => boolean } = {}) => async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "método" }, 405);
  const t0 = Date.now();
  let body: Corpo = {};
  try { body = await req.json(); } catch (_) { return json({ error: "pedido" }, 400); }
  if ((body.fala || body.audio || "").length > 1_500_000) return json({ error: "audio_grande" }, 400);

  const [key, quem] = await Promise.all([(cfg.chave || chave)(), (cfg.entrar || dona)(req.headers.get("Authorization") || "", !body.tts && !body.diag)]);
  if (quem.erro) return quem.erro;
  if (body.diag) { console.log("aparelho:", JSON.stringify(body.diag).slice(0, 1200)); return json({ ok: 1 }); }
  if (!key) return json({ error: "sem_chave" }, 503);
  if (body.tts) return json({ audio: await falar(key, String(body.tts).slice(0, 400)) });

  const d = quem.d!, { pode, pend, ha, toque, sis, sisB, op } = preparar(d, body), tCtx = Date.now() - t0;
  const vivo = (ent: { pcm?: Uint8Array; rate?: number; texto?: string }, out: Out, sinal?: AbortSignal) => (cfg.semVoz?.() ? Promise.resolve(null) : conversar(key, sis, ent, out, sinal, op));
  // plano B: transforma a resposta escrita na mesma forma da conversa ao vivo
  const planoB = async (parts: unknown[]) => {
    const o = await porTexto(key, sisB, parts, d, pode); let ag: Ag | null = null, acao = "";
    if (pode && o.acao === "agendar") { ag = await agendar(d, o.args, pend); o.resposta = ag.diga; o.guia = null; }
    else if (o.acao === "confirmar" && pend?.pronto) acao = "confirma"; else if (o.acao === "cancelar" && pend) acao = "cancela";
    return { ...o, ag, acao };
  };

  // ----- fala do microfone aberto: responde ao vivo -----
  if (body.fala) {
    const w = lerWav(body.fala); if (!w || w.pcm.length < 3200) return json({ error: "vazio" }, 400);
    const enc = new TextEncoder(), ctl = new AbortController();
    const corpo = new ReadableStream({
      async start(c) {
        const manda = (e: unknown) => { try { c.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`)); } catch (_) { /* aparelho saiu */ } };
        const voz = async (t: string) => { if (body.mudo) return; const a = await falar(key, t), x = a && lerWav(a); if (x) manda({ t: "som", b: paraB64(x.pcm), r: x.rate }); };
        manda({ t: "ok" });
        let fim = "erro", modelo = "", tSom = 0;
        try {
          const r = await vivo(w, {
            som: (b) => { if (!tSom) tSom = Date.now() - t0; if (!body.mudo) manda({ t: "som", b }); }, texto: (x) => manda({ t: "texto", x }), agenda: (ag) => manda({ t: "agenda", ag }),
          }, ctl.signal);
          if (r?.ok) {
            modelo = r.modelo;
            if (r.acao) { fim = r.acao; manda({ t: r.acao, ouviu: r.ouviu }); }
            else if (r.ag) { fim = "agenda, falta " + (r.ag.falta.join("+") || "o sim"); if (!r.vozAg) { fim += " (outra voz)"; await voz(r.ag.diga); } manda({ t: "fim", ouviu: r.ouviu, texto: r.ag.diga }); }
            else if (r.guia) { fim = "guia " + r.guia; manda({ t: "guia", guia: r.guia, dia: r.dia, ouviu: r.ouviu }); }
            else if (r.quieta) { fim = "quieta"; manda({ t: "quieta" }); }
            else { fim = "falou"; manda({ t: "fim", ouviu: r.ouviu, texto: r.disse }); }
          } else if (!ctl.signal.aborted) {
            const o = await planoB([{ inlineData: { mimeType: "audio/wav", data: body.fala } }, { text: POR_AUDIO }]);
            modelo = o.modelo; fim = "plano B: " + (o.acao || o.guia || "respondeu");
            if (o.acao === "confirma" || o.acao === "cancela") manda({ t: o.acao, ouviu: o.pergunta });
            else if (o.guia) manda({ t: "guia", guia: o.guia, dia: o.dia, ouviu: o.pergunta });
            else if (!o.resposta) manda({ t: "quieta" });
            else { if (o.ag) manda({ t: "agenda", ag: o.ag }); manda({ t: "texto", x: o.resposta }); await voz(o.resposta); manda({ t: "fim", ouviu: o.pergunta, texto: o.resposta }); }
          }
        } catch (e) {
          const s = (e as { status?: number }).status;
          console.error("assistente:", s, String((e as Error).message).slice(0, 200));
          manda({ t: "erro", e: s === 429 ? "limite" : "falha" });
        }
        console.log(`fala ${(w.pcm.length / w.rate / 2).toFixed(1)}s -> ${fim} | ${modelo} | ha ${ha ?? "-"}${toque ? " toque" : ""} | dados ${tCtx}ms, voz ${tSom}ms, total ${Date.now() - t0}ms | ${body.v || ""}`);
        try { c.close(); } catch (_) { /* já fechou */ }
      },
      cancel() { ctl.abort(); },
    });
    return new Response(corpo, { headers: { ...CORS, "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" } });
  }

  // ----- pergunta escrita (ou aparelho com versão antiga): responde em JSON -----
  try {
    const texto = String(body.text || "").trim().slice(0, 500), w = body.audio && /wav/i.test(body.mime || "") ? lerWav(body.audio) : null;
    if (!texto && !body.audio) return json({ error: "vazio" }, 400);
    const l: Uint8Array[] = []; let o: Escrita & { ag: Ag | null }, audio: string | null = null;
    const r = texto || w ? await vivo(w || { texto }, { som: (b) => l.push(deB64(b)) }) : null;
    if (r?.ok) {
      o = { modelo: r.modelo, pergunta: texto || r.ouviu, resposta: r.ag ? r.ag.diga : r.guia ? "Claro, vou te mostrar!" : r.disse, guia: r.ag ? null : r.guia, dia: r.dia, acao: r.acao, args: {}, ag: r.ag };
      if (r.falou && !r.guia && (!r.ag || r.vozAg)) audio = wav(junta(l)); else if (r.ag && body.voz !== false) audio = await falar(key, r.ag.diga);
    } else {
      o = await planoB(texto ? [{ text: texto }] : [{ inlineData: { mimeType: (body.mime || "audio/webm").split(";")[0], data: body.audio } }, { text: POR_AUDIO }]);
      if (o.resposta && !o.guia && body.voz !== false) audio = await falar(key, o.resposta);
    }
    console.log(`pergunta ${texto ? "escrita" : "falada"} -> ${o.acao || (o.guia ? "guia " + o.guia : o.ag ? "agenda" : o.resposta ? "respondeu" : "quieta")} | ${o.modelo} | total ${Date.now() - t0}ms`);
    return json({ modelo: o.modelo, pergunta: o.pergunta || texto, resposta: o.resposta, guia: o.guia, dia: o.dia, ag: o.ag, acao: ["confirma", "cancela"].includes(o.acao) ? o.acao : "", audio: body.voz === false ? null : audio });
  } catch (e) {
    const s = (e as { status?: number }).status;
    console.error("assistente:", s, String((e as Error).message).slice(0, 300));
    return s === 429 ? json({ error: "limite" }, 429) : json({ error: "falha" }, 502);
  }
};
