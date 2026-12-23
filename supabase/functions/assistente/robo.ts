import { createClient } from "jsr:@supabase/supabase-js@2";
import { acha, addDays, type Args, type Dados, diaOk, fon, type L, noDia, nomeAp, porNome, WD, wdOf } from "./comum.ts";
import { buscar, carregar, agoraMesmo, contexto } from "./dados.ts";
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

// A voz escolhida pela dona (uma brasileira) só existe no gemini-4-live e nos leitores 3.8; os outros modelos recusam ou ignoram o nome.
// Mas o gemini-4-live erra mais as respostas (19 de 22 certas, contra 22 de 22). Então o CÉREBRO decide o que dizer e a BOCA lê em voz alta; se a boca falhar, sai a voz do próprio cérebro.
const VOZ = Deno.env.get("GEMINI_VOICE") || "pt-br-training-2", RESERVA = "Kore", NATIVA = /^gemini-(4-live|3\.8-flash(-lite)?-tts)$/;
const vozDo = (modelo: string) => ({ languageCode: "pt-BR", voiceConfig: { prebuiltVoiceConfig: { voiceName: NATIVA.test(modelo) ? VOZ : RESERVA } } });
const TOM = "Sua voz é de uma jovem brasileira de vinte e poucos anos, alegre, clara e simpática, conversando com uma amiga: sorrindo de verdade, com energia leve, ritmo ágil e a entonação subindo e descendo com naturalidade. Nunca use voz de locutora séria, de gravação nem de atendimento automático.";
const API = "https://generativelanguage.googleapis.com/v1beta";
const WSS = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const AO_VIVO = ["gemini-3.8-live", "gemini-3.1-flash-live-preview", "gemini-4-live"], BOCA = "gemini-4-live";
const TEXTO = ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite", "gemini-4-helium", "gemini-3.1-flash-lite-preview", "gemini-3.8-flash", "gemini-3.6-flash"];
const TTS = ["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts", "gemini-3.1-flash-tts-preview", "gemini-2.5-flash-preview-tts"];
const PAUSA: Record<string, number> = {}; // modelo -> até quando não tentar (sem limite ou fora do ar)
const livres = (l: string[]) => { const a = l.filter((m) => (PAUSA[m] || 0) < Date.now()); return a.length ? a : l.slice().sort((x, y) => (PAUSA[x] || 0) - (PAUSA[y] || 0)).slice(0, 1); }; // todos parados: o que volta primeiro
const dorme = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
// Tenta o primeiro; se ele falhar, ou demorar mais que "passo", entra o próximo junto. Vale o primeiro que der certo.
function escada<T>(tarefas: (() => Promise<T>)[], passo: number): Promise<T> {
  return new Promise((ok, nao) => {
    let i = 0, abertas = 0, fim = false, tm: ReturnType<typeof setTimeout> | undefined, erro: unknown = new Error("nada para tentar");
    const entra = () => {
      clearTimeout(tm); if (fim) return; const f = tarefas[i++]; if (!f) { if (!abertas) { fim = true; nao(erro); } return; }
      abertas++; f().then((x) => { fim = true; clearTimeout(tm); ok(x); }, (e) => { abertas--; erro = e; entra(); });
      if (i < tarefas.length) tm = setTimeout(entra, passo);
    };
    entra();
  });
}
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
type Res = { ok: boolean; motivo: string; modelo: string; quieta: boolean; evs: Ev[]; diga: string; mudo: boolean; duvidou: string; ouviu: string; disse: string; falou: boolean; tPronto: number; tSom: number; ms: number; diz?: () => Promise<unknown> };
type Ferr = { boca?: boolean; direta?: boolean; adia?: (r: Res) => boolean; funcoes?: Decl[]; usar?: (nome: string, a: Args) => Promise<Uso>; duvida?: (ouviu: string) => Promise<boolean>; atento?: boolean };
type Decl = { name: string; description: string; parameters?: { type: string; properties: Record<string, L>; required?: string[] } };
type Out = { ev?: (e: Ev) => void; fala?: () => void; som?: (b64: string) => void; texto?: (t: string) => void; ouviu?: (t: string) => void };
// A voz escolhida vem mais baixa que as outras: sobe até ficar igual, arredondando os picos para não estourar.
function sobe(u: Uint8Array, g: number) {
  const v = new DataView(u.buffer, u.byteOffset, u.length);
  for (let i = 0; i + 1 < u.length; i += 2) { const x = v.getInt16(i, true) / 32768 * g, a = Math.abs(x); v.setInt16(i, Math.round(32767 * (a <= .7 ? x : Math.sign(x) * (.7 + .3 * Math.tanh((a - .7) / .3)))), true); }
  return u;
}
const maisAlto = (b: string) => paraB64(sobe(deB64(b), 1.6)); // na conversa o som chega aos pedaços: o mesmo aumento em todos
function iguala(u: Uint8Array) { // fala inteira (avisos): mede a voz, sem contar as pausas, e leva ao volume das respostas
  const v = new DataView(u.buffer, u.byteOffset, u.length), q: number[] = [], med = (l: number[]) => l.reduce((a, b) => a + b, 0) / l.length;
  for (let i = 0; i + 4800 <= u.length; i += 4800) { let s = 0; for (let k = 0; k < 4800; k += 2) { const x = v.getInt16(i + k, true) / 32768; s += x * x; } if (s / 2400 > 1e-5) q.push(s / 2400); }
  if (!q.length) return u; const m = med(q);
  return sobe(u, Math.min(3, Math.max(1, .23 / Math.sqrt(med(q.filter((x) => x > m / 10))))));
}
const temFala = (t: string) => /\p{L}{2,}[^\p{L}]+\p{L}{2,}/u.test(t); // pelo menos duas palavras
const limpa = (t: string) => t.replace(/<[^>]*>?/g, " ").replace(/\{[^}]*\}?/g, " ").replace(/[`*_#]+/g, "").replace(/\s+/g, " ").replace(/^[\s\-–—.]+$/, "").trim();

function aoVivo(key: string, modelo: string, sis: string, enviar: unknown[] | Promise<unknown[]>, out: Out, op: Ferr & { manual?: boolean; sinal?: AbortSignal } = {}) {
  return new Promise<Res>((ok) => {
    const t0 = Date.now(), som = (b: string) => out.som?.(modelo === BOCA ? maisAlto(b) : b);
    const r: Res = { ok: false, motivo: "", modelo, quieta: false, evs: [], diga: "", mudo: false, duvidou: "", ouviu: "", disse: "", falou: false, tPronto: 0, tSom: 0, ms: 0 };
    let acabou = false, tEnv = 0, nSom = 0, relogio: ReturnType<typeof setTimeout> | undefined, preso: string[] = [], bruto = "", espera = false, nUso = 0;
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
        generationConfig: { responseModalities: ["AUDIO"], speechConfig: vozDo(modelo) },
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
      if (acaba) return fim(true); responde(l, r.evs.length ? 2800 : 5000); // com o pedido pronto, não precisa esperar tanto pela voz deste modelo
    };
    ws.onmessage = (e) => {
      if (acabou) return;
      let m;
      try { m = JSON.parse(typeof e.data === "string" ? e.data : new TextDecoder().decode(e.data as ArrayBuffer)); } catch (_) { return; }
      if (m.setupComplete) {
        r.tPronto = Date.now() - t0; arma(6000, () => fim(false, "a fala não chegou"));
        Promise.resolve(enviar).then((l) => { if (acabou) return; for (const x of l) ws.send(JSON.stringify(x)); tEnv = Date.now(); arma(5500, () => fim(false, "sem resposta")); }, () => fim(false, "a fala não chegou"));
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
        const b = p.inlineData?.data; if (!b) continue; nSom += b.length * .75;
        if (!r.falou) { // o modelo às vezes manda meio segundo de silêncio quando decide ficar quieto: isso não é resposta
          if (pico(deB64(b)) < 400) { preso.push(b); if (preso.length > 3) preso.shift(); continue; }
          r.falou = true; r.tSom = Date.now() - t0;
          for (const x of preso) som(x); preso = [];
          if (bruto && !/[<{]/.test(bruto)) out.texto?.(limpa(bruto));
        }
        espera = false; som(b);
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
      if (sc?.turnComplete) return arma(60, () => fim(algo(), "turno vazio")); // calou sem dizer que ia ficar quieta: outro modelo responde
      if (sc?.generationComplete) return arma(/[.!?]["”)]?\s*$/.test(bruto) && bruto.length > nSom / 48000 * 9 ? 60 : 350, () => fim(algo(), "turno vazio")); // todo o som já veio; espera só o fim da legenda
    };
  });
}
const pedacos = (pcm: Uint8Array, rate: number) => {
  const l: unknown[] = [{ realtimeInput: { activityStart: {} } }], n = Math.floor(rate / 5) * 2;
  for (let i = 0; i < pcm.length; i += n) l.push({ realtimeInput: { audio: { data: paraB64(pcm.subarray(i, i + n)), mimeType: `audio/pcm;rate=${rate}` } } });
  l.push({ realtimeInput: { activityEnd: {} } });
  return l;
};
type Entrada = { pcm?: Uint8Array; rate?: number; texto?: string };
const paraLer = (t: string) => `Texto para dizer: "${t.replace(/"/g, "'")}"`;
// A boca: abre a conversa enquanto o cérebro ainda está respondendo e, com o texto pronto, lê com a voz escolhida.
// Ela fala no ritmo da conversa, sem sobra: segura FOLGA segundos de som antes de começar, para a internet do celular não picotar a voz.
// O som do próprio cérebro fica guardado: se a boca falhar ou demorar, é ele que sai, e a Raquel nunca fica sem resposta.
const FOLGA = .3, bocaOk = () => (PAUSA[BOCA] || 0) < Date.now();
function abreBoca(key: string, som: (b: string) => void, sinal?: AbortSignal) {
  const guardado: string[] = [], c = new AbortController(), para = () => c.abort(); let segue: (l: unknown[]) => void = () => {}, vai: Promise<Res> | null = null, falou = false, fila: string[] | null = [], tem = 0;
  if (sinal?.aborted) para(); sinal?.addEventListener("abort", para);
  const solta = () => { const l = fila || []; fila = null; for (const b of l) som(b); };
  const toca = (b: string) => { falou = true; if (!fila) return som(b); fila.push(b); tem += b.length * .75 / 48000; if (tem >= FOLGA) solta(); };
  const texto = new Promise<unknown[]>((ok) => { segue = ok; }), le = () => aoVivo(key, BOCA, LEITORA, texto, { som: toca }, { sinal: c.signal }), abre = () => vai ||= le();
  return {
    abre, guarda: (b: string) => { guardado.push(b); abre(); }, fecha: para,
    diz: async (t: string): Promise<boolean> => { // false: ninguém falou
      const reserva = () => { for (const b of guardado) som(b); return guardado.length > 0; };
      if (!/\p{L}/u.test(t)) { para(); return reserva(); }
      const tm = setTimeout(() => { if (!falou) para(); }, 2600); abre(); segue([{ realtimeInput: { text: paraLer(t) } }]);
      let r = await vai!; if (!falou && r.motivo === "turno vazio" && !c.signal.aborted) r = await le(); // às vezes ela encerra sem falar: pede de novo antes de trocar de voz
      clearTimeout(tm); if (sinal?.aborted) return falou; if (falou) { solta(); return true; }
      console.error("boca:", r.motivo, r.ms + "ms"); if (/quota|exceed|429|resource/i.test(r.motivo)) semLimite(BOCA, r.motivo); else if (r.motivo !== "turno vazio") PAUSA[BOCA] = Date.now() + 20e3;
      return reserva();
    },
  };
}
// Chama o primeiro modelo ao vivo. Se ele falhar, passa para o próximo; se demorar 3 s, chama o próximo JUNTO e vale quem falar primeiro.
async function conversar(key: string, sis: string, entra: Entrada | Promise<Entrada>, out: Out, sinal: AbortSignal | undefined, op: Ferr & { manual?: boolean }): Promise<Res | null> {
  const fila = (op.direta && bocaOk() ? [BOCA, ...livres(AO_VIVO).filter((m) => m !== BOCA)] : livres(AO_VIVO)).slice(0, 3), andam = new Map<string, Promise<Res>>(), corta = new Map<string, AbortController>(), ouviu: Record<string, string> = {};
  let dono = "", ult: Res | null = null, som = false;
  const mensagens = Promise.resolve(entra).then((e) => { som = !!e.pcm; return e.pcm ? pedacos(e.pcm, e.rate || 16000) : [{ realtimeInput: { text: e.texto } }]; }), chegou = mensagens.then(() => 1, () => 1);
  const soEste = (m: string) => { for (const [x, c] of corta) if (x !== m) c.abort(); };
  const toma = (m: string) => { if (!dono) { dono = m; soEste(m); } return dono === m; };
  const chama = () => {
    const m = fila.shift(); if (!m) return;
    const c = new AbortController(); corta.set(m, c);
    const boca = op.boca === false || NATIVA.test(m) || !bocaOk() ? null : abreBoca(key, (b) => { if (dono === m) out.som?.(b); }, c.signal);
    andam.set(m, aoVivo(key, m, sis, mensagens, {
      som: (b) => { if (!toma(m)) return; out.fala?.(); if (boca) boca.guarda(b); else out.som?.(b); }, ev: (e) => { if (!toma(m)) return; boca?.abre(); out.ev?.(e); },
      texto: (x) => { if (dono === m) out.texto?.(x); }, ouviu: (x) => { ouviu[m] = x; },
    }, { ...op, sinal: c.signal }).then(async (r) => {
      if (!boca) return r; if (!r.ok || !r.falou || (r.mudo && r.diga) || dono !== m) { boca.fecha(); return r; }
      r.diz = () => { r.diz = undefined; out.texto?.(r.disse); return boca.diz(r.disse); }; if (!op.adia?.(r)) await r.diz(); return r; // quem pediu para adiar decide se isso deve mesmo ser falado
    }));
  };
  const para = () => soEste(""); sinal?.addEventListener("abort", para);
  const barulho = () => som && !op.atento && Object.values(ouviu).some((x) => x.trim()) && !Object.values(ouviu).some(temFala); // ouviu algo, mas não eram palavras
  chama(); await Promise.race([chegou, ...andam.values()]);
  while (andam.size) {
    let tm: ReturnType<typeof setTimeout> | undefined;
    const r = await Promise.race([...andam.values(), ...(fila.length && !dono ? [new Promise<null>((ok) => { tm = setTimeout(() => ok(null), 3000); })] : [])]);
    clearTimeout(tm);
    if (!r) { if (!dono) { if (!barulho()) chama(); fila.length = 0; } continue; } // no máximo dois ao mesmo tempo; se os dois travarem, plano B
    andam.delete(r.modelo);
    if (r.ok) { soEste(r.modelo); return r; }
    if (sinal?.aborted) return r;
    if (dono && r.modelo !== dono) continue; // este foi cortado porque o outro já está falando
    dono = ""; // começou a falar e travou: o próximo pode responder
    ult = r; console.error("ao vivo:", r.modelo, r.motivo, r.ms + "ms");
    if (/quota|exceed|429|resource/i.test(r.motivo)) semLimite(r.modelo, r.motivo);
    else if (/fechou (1008|1007|1003)|not found|not supported/i.test(r.motivo)) PAUSA[r.modelo] = Date.now() + 600e3;
    else if (r.motivo !== "turno vazio") PAUSA[r.modelo] = Date.now() + 20e3; // travou: começa pelo outro nas próximas falas
    if (barulho()) { soEste(""); return { ...r, ok: true, quieta: true }; }
    if (!andam.size) chama();
  }
  return ult;
}

// ---------- ouvido: passa a fala para texto (acerta fala curta muito mais que o modelo ao vivo) ----------
// Os dois primeiros têm limite grátis POR DIA (300 e 25 falas): quando acaba, os modelos comuns transcrevem.
const OUVIDOS = ["gemini-transcribe-1", "gemini-3.5-transcribe", "gemini-3.1-flash-lite", "gemini-3.5-flash-lite"];
// devolve o que foi dito, "" quando não era fala (barulho, música) ou null se não deu para transcrever
export async function transcreve(key: string, b64: string, nomes: string[]): Promise<string | null> {
  const um = async (m: string) => {
    try {
      const som = { inlineData: { mimeType: "audio/wav", data: b64 } }, comum = !/transcribe/.test(m);
      const j = await gemini(key, m, comum
        ? { contents: [{ role: "user", parts: [{ text: `Transcreva exatamente o que é dito neste áudio, em português do Brasil. É a dona de um estúdio de unhas, ou alguém perto dela. Nomes que podem aparecer: Raquel, Rô, ${nomes.slice(0, 80).join(", ")}. Responda só com as palavras ditas, sem aspas nem comentários. Se não houver fala clara (silêncio, barulho, música), responda só: [nada]` }, som] }], generationConfig: { temperature: 0, maxOutputTokens: 400 } }
        : { contents: [{ role: "user", parts: [som] }], generationConfig: { audioTranscriptionConfig: { languageCodes: ["pt-BR"], customVocabulary: nomes } } }, 3000);
      if (!j?.candidates?.length) throw new Error("sem transcrição"); const x = (j.candidates[0].content?.parts || []).map((p: L) => p.text || "").join(" ").replace(/\s+/g, " ").trim().slice(0, 600) as string;
      if (comum && !x) throw new Error("sem transcrição"); return comum && /^\W*nada\W*$/i.test(x) && x.includes("[") ? "" : x;
    } catch (e) { const c = (e as { status?: number }).status; if (c === 429) semLimite(m, String((e as Error).message)); else if (c !== 400) PAUSA[m] = Date.now() + (c === 404 ? 3600e3 : 10e3); console.error("ouvido:", m, c || "", String((e as Error).message).slice(0, 80)); throw e; }
  };
  let tm: ReturnType<typeof setTimeout> | undefined; const tarde = new Promise<null>((r) => { tm = setTimeout(() => r(null), 3600); }), l = livres(OUVIDOS);
  return await Promise.race([escada(l.map((m) => () => um(m)), 1400).catch(() => null), tarde]).finally(() => clearTimeout(tm));
}

// ---------- plano B: modelos comuns (texto) e de voz ----------
async function gemini(key: string, model: string, body: unknown, ms = 9000) {
  const r = await fetch(`${API}/models/${model}:generateContent`, {
    method: "POST", headers: { "x-goog-api-key": key, "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(String(j?.error?.message || r.status).replaceAll(key, "***") + (/PerDay/.test(JSON.stringify(j?.error?.details || "")) ? " (per day)" : "")) as Error & { status?: number }; e.status = r.status; throw e; }
  return j;
}
type Escrita = { modelo: string; pergunta: string; resposta: string; acao: string; args: Args };
const COM_FALA = ["abrir_tela", "desistir", "pausar_microfone", "mostrar_como_fazer"]; // estas também precisam de uma frase dela
// decide por escrito: o modelo é obrigado a chamar uma função (a que faz o que ela mandou, ou "responder")
async function porTexto(key: string, sis: string, parts: unknown[], fs: Decl[], ouvindo = false): Promise<Escrita> {
  let st = 0;
  const S = (description: string) => ({ type: "STRING", description }), fala = ouvindo ? { fala: S("o que foi dito no áudio, palavra por palavra") } : {};
  const decl = [{ name: "responder", description: "Fala com a Raquel. Use para responder o que ela perguntou.", parameters: { type: "OBJECT", properties: { resposta: S("a resposta completa, do jeito que você falaria") }, required: ["resposta"] } } as Decl, ...fs].map((f) => {
    const diz = COM_FALA.includes(f.name) ? { resposta: S("o que dizer a ela agora, em uma frase curta") } : {}, p = { ...fala, ...f.parameters?.properties, ...diz };
    return { name: f.name, description: f.description, ...(Object.keys(p).length ? { parameters: { type: "OBJECT", properties: p, required: [...Object.keys(fala), ...(f.parameters?.required || []), ...Object.keys(diz)] } } : {}) };
  });
  const um = async (m: string): Promise<Escrita> => {
    try {
      const j = await gemini(key, m, {
        systemInstruction: { parts: [{ text: sis }] }, contents: [{ role: "user", parts }], tools: [{ functionDeclarations: decl }],
        toolConfig: { functionCallingConfig: { mode: "ANY" } }, generationConfig: { temperature: 0.3, maxOutputTokens: 1500 },
      });
      const ps = j?.candidates?.[0]?.content?.parts || [], c = ps.find((p: L) => p.functionCall?.name)?.functionCall;
      if (!c || !decl.some((f) => f.name === c.name)) throw new Error("não chamou função");
      const { fala: f, resposta, ...args } = (c.args && typeof c.args === "object" ? c.args : {}) as Args;
      return { modelo: m, pergunta: String(f || ""), resposta: String(resposta || "").trim(), acao: c.name, args };
    } catch (e) {
      const c = (e as { status?: number }).status || 0; if (c) st = c;
      console.error("texto:", m, c, String((e as Error).message).slice(0, 120));
      if (c === 429) semLimite(m, String((e as Error).message)); else PAUSA[m] = Date.now() + (c === 404 ? 3600e3 : 30e3); // 503 = modelo cheio: usa outro por um tempo
      throw e;
    }
  };
  const l = livres(TEXTO).slice(0, 5), denovo = l.slice(0, 2).map((m) => async () => { await dorme(800); return await um(m); }); // modelo cheio costuma voltar em segundos
  try { return await escada([...l.map((m) => () => um(m)), ...denovo], 1800); }
  catch (_) { const e = new Error("nenhum modelo respondeu") as Error & { status?: number }; e.status = st; throw e; }
}
const LEITORA = `Você é a Rô, uma jovem brasileira que trabalha com a Raquel no salão. Diga para ela EXATAMENTE o texto recebido, em português do Brasil, com as mesmas palavras, UMA ÚNICA VEZ, da primeira à última palavra, e pare. Nunca repita, responda, comente nem acrescente nada. ${TOM}`;
async function falar(key: string, texto: string, rapido = false): Promise<string | null> {
  if (!texto) return null; const ate = Date.now() + (rapido ? 8000 : 15000), resta = () => ate - Date.now(); // o texto já está na tela: não vale esperar mais que isso pela voz
  const tts = async (m: string) => {
    if (resta() < 1500) return null;
    try {
      const j = await gemini(key, m, { contents: [{ parts: [{ text: texto }] }], generationConfig: { responseModalities: ["AUDIO"], speechConfig: vozDo(m) } }, resta());
      const p = j?.candidates?.[0]?.content?.parts?.find((x: { inlineData?: { data: string } }) => x.inlineData); if (!p) return null;
      const mt = String(p.inlineData.mimeType || "");
      const w = /wav/i.test(mt) ? lerWav(p.inlineData.data) : { pcm: deB64(p.inlineData.data), rate: Number((mt.match(/rate=(\d+)/) || [])[1]) || 24000 };
      return w ? wav(iguala(w.pcm), w.rate) : p.inlineData.data as string;
    } catch (e) {
      const st = (e as { status?: number }).status, msg = String((e as Error).message);
      console.error("tts:", m, st, msg.slice(0, 100)); if (st === 429) PAUSA[m] = Date.now() + 3600e3; return null;
    }
  };
  const vivo = async (m: string) => {
    if (resta() < 1500) return null; const l: Uint8Array[] = [], c = new AbortController(), t = setTimeout(() => c.abort(), resta());
    const r = await aoVivo(key, m, LEITORA, [{ realtimeInput: { text: paraLer(texto) } }], { som: (b) => l.push(deB64(b)) }, { sinal: c.signal }); clearTimeout(t);
    if (r.ok && r.falou) return wav(junta(l)); console.error("leitora:", m, r.motivo); return null;
  };
  const l = livres(TTS), nat = l.filter((m) => NATIVA.test(m)), outros = l.filter((m) => !NATIVA.test(m));
  const boca = async () => { const l: Uint8Array[] = []; return !rapido && bocaOk() && resta() > 4000 && await abreBoca(key, (b) => l.push(deB64(b)), AbortSignal.timeout(resta())).diz(texto) && l.length ? wav(junta(l)) : null; }; // fala no ritmo da conversa: só entrega quando termina
  for (const f of [...nat.map((m) => () => tts(m)), boca, ...livres(AO_VIVO).filter((m) => m !== BOCA).slice(0, 2).map((m) => () => vivo(m)), ...outros.map((m) => () => tts(m))]) { const a = await f(); if (a) return a; }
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
const usarDe = (d: Dados, pend: Partial<Pd> | null, pode: boolean) => async (nome: string, a: Args, fala = ""): Promise<Uso> => {
  if (nome === "mostrar_como_fazer") {
    if (!GUIAS.includes(a.tarefa)) return { resp: { erro: "essa eu não sei apontar; explique falando" } };
    return { ev: { t: "guia", guia: a.tarefa, dia: diaOk(a.dia) }, fim: !pode, resp: { feito: "Você já está indo até o botão e vai apontar cada passo na tela.", fale: "Explique em uma ou duas frases, com as suas palavras, como se faz, e diga que ela também pode só mandar que você faz. Ela já está no painel: não mande abrir o menu nem o painel." } };
  }
  if (!pode) return { resp: { erro: "função indisponível" } };
  if (ORDENS[nome]) {
    const pd = await pedido(d, nome, a, pend, fala);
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

// ---------- juiz: para quem foi a fala, e o que ela respondeu a um pedido ----------
// Recebe a fala já escrita e só classifica, sem falar. Modelos ao vivo respondem em meio segundo e quase nunca estão cheios.
const JUIZ = `O microfone de um estúdio de unhas fica sempre aberto. A dona, Raquel, tem uma assistente de voz, a Rô, que responde sobre agenda, clientes, horários livres, serviços, preços, dinheiro e o aplicativo, e que faz coisas no site quando ela manda. O mesmo microfone pega a Raquel conversando com clientes, telefone, música e TV.
Diga para quem é a fala.
"assistente": pergunta sobre a agenda, as clientes, o dinheiro ou o aplicativo ("Quem vem amanhã?", "E no sábado?", "Quanto entrou?"); ordem para o site ou para a assistente ("bloqueia sexta", "cancela a Bia", "volta para o início", "para de ouvir"); chamar a assistente; resposta ao que ela acabou de perguntar.
"outra pessoa": conversa ou pedido para uma pessoa (café, cor do esmalte, ventilador, vida pessoal), a cliente falando ou pedindo horário para ela mesma, comentário, telefone, música, TV, barulho, ou fala que não dá para entender.`;
export const JUIZES = ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite", "gemini-4-helium"], JUIZES_VIVO = ["gemini-3.1-flash-live-preview", "gemini-4-live"];
type Parte = { text?: string; inlineData?: unknown };
type Consulta = { ouviu: string; escolha: string; args?: Args };
async function consulta(key: string, sis: string, parte: Parte, opcoes: string[], campos?: Record<string, unknown>): Promise<Consulta | null> { // null = não deu para saber
  const vivo = async (m: string): Promise<Consulta> => {
    let a: Args | null = null; const c = new AbortController(), t = setTimeout(() => c.abort(), 3000);
    const r = await aoVivo(key, m, sis + "\n\nResponda SEMPRE chamando a função classificar, uma única vez. Nunca fale nada.", [{ realtimeInput: { text: parte.text } }], { som: () => c.abort() }, {
      manual: true, sinal: c.signal, usar: (_n, x) => { a = x; return Promise.resolve({ fim: true }); },
      funcoes: [{ name: "classificar", description: "Registra o que é a fala.", parameters: { type: "OBJECT", properties: { escolha: { type: "STRING", enum: opcoes }, ...(campos || {}) }, required: ["escolha"] } }],
    });
    clearTimeout(t); const { escolha, ...args } = (a || {}) as Args;
    if (!opcoes.includes(escolha)) { if (/quota|exceed|429|resource/i.test(r.motivo)) semLimite(m, r.motivo); console.error("juiz:", m, r.motivo.slice(0, 80) || "não classificou"); throw new Error("sem resposta"); }
    return { ouviu: "", escolha, args };
  };
  const um = async (m: string) => {
    try {
      const j = await gemini(key, m, { systemInstruction: { parts: [{ text: sis }] }, contents: [{ role: "user", parts: [parte] }], generationConfig: { temperature: 0, maxOutputTokens: campos ? 500 : 200, responseMimeType: "application/json", responseSchema: { type: "OBJECT", properties: { ouviu: { type: "STRING", description: "a fala, palavra por palavra" }, escolha: { type: "STRING", enum: opcoes }, ...(campos ? { args: { type: "OBJECT", properties: campos } } : {}) }, required: ["ouviu", "escolha"] } } }, 3000);
      const o = JSON.parse((j?.candidates?.[0]?.content?.parts || []).map((p: { text?: string }) => p.text || "").join("")); if (!opcoes.includes(o.escolha)) throw new Error("resposta estranha"); return o as Consulta;
    } catch (e) { const c = (e as { status?: number }).status; if (c === 429) semLimite(m, String((e as Error).message)); else if (c !== 400) PAUSA[m] = Date.now() + (c === 404 ? 3600e3 : 15e3); console.error("consulta:", m, c || "", String((e as Error).message).slice(0, 80)); throw e; }
  };
  // o seguinte só entra se o anterior falhar ou passar de 0,9 s; sem ninguém até 3,6 s, segue sem ele
  let tm: ReturnType<typeof setTimeout> | undefined; const tarde = new Promise<null>((r) => { tm = setTimeout(() => r(null), 3600); });
  const l = livres(JUIZES), v = parte.text ? livres(JUIZES_VIVO) : [];
  return await Promise.race([escada([...v.map((m) => () => vivo(m)), ...l.map((m) => () => um(m)), async () => { await dorme(300); return await um(l[0]); }], 900).catch(() => null), tarde]).finally(() => clearTimeout(tm));
}
export const eraComigo = async (key: string, parte: Parte, extra: string) => { const r = await consulta(key, JUIZ + extra, parte, ["assistente", "outra pessoa"]); return r ? r.escolha === "assistente" : null; };
// O que ela respondeu a um pedido em andamento. O modelo da conversa às vezes responde sem mexer no pedido, ou toma por "sim" uma conversa com a cliente.
export function sobrePedido(key: string, parte: Parte, d: Dados, p: Partial<Pd>) {
  const o = ordemDo(String(p.tipo)), sim = esperaSim(p), dias = Array.from({ length: 9 }, (_, i) => addDays(d.hoje, i)).map((k, i) => `${i ? WD[wdOf(k)] : "hoje"} ${k}`).join(", ");
  return consulta(key, `Uma assistente de voz de estúdio de unhas, a Rô, está montando um pedido com a dona, a Raquel. O microfone fica aberto e também pega a Raquel conversando com clientes.
Dias: ${dias}.
PEDIDO: ${ORDENS[o].nome}. Já se sabe: ${sabe(p) || "nada ainda"}. A Rô acabou de dizer a ela: "${String(p.diga || "").slice(0, 400)}"
Diga em "escolha" o que é a fala:
${sim ? `"aceitou": a fala INTEIRA é só ela concordando em fazer (sim, pode, isso, confirma, ok, beleza, manda, faz, pode marcar).${p.x?.o_que === "cancelar" ? ' O pedido É cancelar um horário: "cancela", "pode cancelar" ou "pode tirar" quer dizer que ela aceitou.' : ""}
"corrigiu": ela muda ou acrescenta algo ao pedido ("não, às três", "isso, mas às três", "é a outra Maria", "anota que ela tem alergia"). Preencha nos outros campos só o que ela disse agora.` : `"respondeu": ela responde ao que a Rô perguntou, ou completa ou corrige o pedido, mesmo com uma palavra só ("Manicure", "às três", "amanhã", "no Pix"). Preencha nos outros campos só o que ela disse agora.`}
"desistiu": ela não quer mais o pedido (não, deixa, esquece, depois eu vejo).
"outra coisa": pergunta ou outra ordem para a Rô ("quem vem amanhã?", "quanto é a manicure?", "abre a agenda").
"conversa": fala com outra pessoa, mesmo que comece com sim, isso ou pode ("sim, amiga, fica à vontade", "isso, bem curtinha", "pode passar o vermelho", "pode ser essa", "quero esse aí"), comentário, música, barulho ou fala que não dá para entender.`, parte, [sim ? "aceitou" : "", sim ? "corrigiu" : "respondeu", "desistiu", "outra coisa", "conversa"].filter(Boolean), ORDENS[o].decl(d).properties);
}
const semAcento = (t: string) => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const palavras = (t: string) => semAcento(t).split(/[^a-z0-9]+/).filter(Boolean), grupo = (t: string) => new Set(t.split(" "));
const SIM = grupo("sim pode isso ok okay blz beleza confirma confirmar confirmado confirmo claro certeza faz fazer faca manda ta bom certo certinho correto aham uhum ahan fechado fechou combinado perfeito otimo exato exatamente positivo joia show");
const COM_SIM = grupo("ser ver ai la por favor ro robo robozinho com certeza mesmo entao agora ja tudo bem o a e eu me pra para mim voce esse essa ele ela isso vai bora quero obrigada brigada"); // podem vir junto do sim
const JUNTO = grupo("dela dele horario agendamento pedido cliente na no da do de em os as um uma que so tambem valeu"); // também não mudam um sim que o juiz já conferiu
// O microfone ouve o salão inteiro. Só estas palavras, sozinhas, valem um sim sem passar pelo juiz; e com alguma das soltas ("já vai", "quero essa") nem assim
const CLARO = grupo("sim pode isso ok okay blz beleza confirma confirmar confirmado confirmo claro manda positivo"), SOLTA = grupo("eu ela ele voce esse essa quero vai bora ja la ver ser me tudo bem com certeza pra para");
const EH = /^[\sé.,!]*é[\sé.,!]*$/i; // "É."
const NAO = grupo("nao deixa deixe esquece esqueca desisti desiste desisto cancela cancelar para nada negativo"), COM_NAO = grupo("quieto pra la isso mais precisa quero obrigada brigada valeu ro ta bom entao agora assim mesmo por enquanto a o e melhor ai");
// o verbo do próprio pedido também é um sim: "pode cancelar", "bloqueia"
const VERBOS: Record<string, string> = { agendar: "agenda agendar marca marcar anota anotar", receber: "lanca lancar recebe receber registra registrar", apagar_pagamento: "apaga apagar exclui excluir tira tirar", bloquear: "bloqueia bloquear fecha fechar", desbloquear: "libera liberar desbloqueia desbloquear", aviso: "mandar envia enviar avisa avisar", cancelar: "cancela cancelar desmarca desmarcar", remarcar: "muda mudar passa passar remarca remarcar troca trocar", faltou: "marca marcar", concluir: "conclui concluir marca marcar", voltar: "volta voltar", criar: "cria criar", apagar: "apaga apagar exclui excluir", esconder: "esconde esconder", mostrar: "mostra mostrar", mudar: "muda mudar troca trocar" };
const verbos = (p: Partial<Pd>) => grupo(VERBOS[String(p.x?.o_que || "")] || VERBOS[p.tipo || ""] || "");
// palavras que a própria Rô estava dizendo (a voz dela pode ter entrado no microfone): "confirmar?" não é resposta
const daRo = (x: string, eco: string) => !!eco && palavras(eco).some((y) => x === y || (x.length > 5 && x.slice(0, 6) === y.slice(0, 6)));
const simClaro = (t: string, p: Partial<Pd>, eco = "") => { const l = palavras(t), v = verbos(p); return l.length > 0 && l.length < 6 && !/\?/.test(t) && l.every((x) => (SIM.has(x) || COM_SIM.has(x) || v.has(x)) && !SOLTA.has(x)) && l.some((x) => eco ? CLARO.has(x) && !daRo(x, eco) : CLARO.has(x) || v.has(x)); };
const soNao = (t: string, p: Partial<Pd>) => { const l = palavras(t), v = verbos(p), forte = l.filter((x) => NAO.has(x)); return l.length > 0 && l.length < 8 && l.every((x) => NAO.has(x) || COM_NAO.has(x) || v.has(x)) && (l.includes("nao") ? !!p.pronto || forte.length > 1 : forte.some((x) => !v.has(x))); };
// segunda tranca, depois de o juiz dizer que ela aceitou: nada na fala pode ser de outro assunto nem mudar o pedido ("isso, às três", "sim, amiga")
const APONTA = /\bess[ae]\b(?! (horario|dia|cliente|agendamento|pagamento|valor|pedido|aviso|servico|hora)\b)|^(?!.*\bmanda\b).*\bver\b/; // "pode ser essa" é cliente escolhendo cor ou modelo, "pode ver" é outra conversa
const pareceSim = (t: string, p: Partial<Pd>, eco = "") => { const l = palavras(t), v = verbos(p), ok = new Set(palavras([p.diga, ...(p.cartao || [])].join(" "))); return EH.test(t) || (l.length < 16 && !/\?/.test(t) && !l.includes("nao") && !APONTA.test(l.join(" ")) && l.some((x) => (SIM.has(x) && !daRo(x, eco)) || (!eco && v.has(x))) && l.every((x) => SIM.has(x) || COM_SIM.has(x) || JUNTO.has(x) || v.has(x) || ok.has(x))); };
// tira do que foi ouvido os pedaços que eram a voz dela mesma saindo da caixa de som
const semEco = (t: string, dela: string) => {
  const w = t.split(/\s+/), a = ` ${palavras(dela).join(" ")} `, tr = (i: number, k: number) => ` ${palavras(w.slice(i, i + k).join(" ")).join(" ")} `, f: string[] = []; let i = 0;
  for (let k = w.length; k > 1; k--) if (a.endsWith(tr(0, k))) { i = k; break; } // o finzinho da fala dela
  while (i < w.length) { let n = 0; for (let k = w.length - i; k > 2 && !n; k--) if (a.includes(tr(i, k))) n = k; if (n) i += n; else f.push(w[i++]); }
  return f.join(" ");
};
// contou que já fez: sem ter feito nada, não pode falar isso
const FEZ = /\b(cancelei|desmarquei|marquei|agendei|anotei|remarquei|mudei|troquei|passei|confirmei|lancei|registrei|bloqueei|desbloqueei|liberei|apaguei|exclui|mandei|enviei|escondi|criei|abri)\b|^\s*(pronto|prontinho|feito)\b/;
// ordem para mexer na agenda, no caixa ou nos serviços: isso tem que virar um pedido na tela, conversar não basta
const INICIO = "(?:^|[.!?,;:]\\s*|\\b(?:ro|robo|por favor|favor|entao|agora|ja|ai|oi|ei|olha|e|me|quero|queria|gostaria de|preciso|precisa|vamos|vou|pode|poderia|consegue|tem como|da pra|da para|voce)\\s+)";
const VERBO_ORDEM = "(?:agende|agendar|agenda(?!\\s+(?:de|da|do|das|dos|hoje|amanha|esta|ta|cheia|vazia|livre|toda)\\b)|marque|marcar|marca(?!\\s+(?:de|da|do)\\b)|desmarc\\w+|desmarqu\\w+|cancel(?:a|e|ar)|remarc(?:a|ar)|remarque|encaix(?:a|e|ar)|desbloque\\w+|bloque(?:ia|ie|ar)|liber(?:a|e|ar)|lanc(?:a|e|ar)|registr(?:a|e|ar)|anot(?:a|e|ar)|mud(?:a|e|ar)|troc(?:a|ar)|troque|pass(?:a|e|ar)|adi(?:a|e|ar)|antecip(?:a|e|ar)|aument(?:a|e|ar)|diminu(?:i|a|ir)|apag(?:a|ar|ue)|exclu(?:i|a|ir)|remov(?:e|a|er)|escond(?:e|a|er)|cri(?:a|e|ar)|cadastr(?:a|e|ar)|adicion(?:a|e|ar)|mand(?:a|e|ar)|envi(?:a|e|ar)|avis(?:a|e|ar)|receb(?:e|a|er))";
const MANDA = new RegExp(INICIO + VERBO_ORDEM + "\\b"), FATO = /\b(faltou|nao (veio|apareceu)|pagou|acertou|recebi|nao vou (trabalhar|atender|abrir)|vou folgar)\b/;
const mandou = (t: string) => { const x = semAcento(t).trim(); return !/^(e )?(como|quem|quant|qual|quais|onde|por que|porque)/.test(x) && (MANDA.test(x) || (FATO.test(x) && !t.includes("?"))); };
const VOCE = /\bvoces?\b/, NAO_VALE = /^(outra coisa|conversa|corrigiu)$/; // "você" costuma ser com outra pessoa: confere
const NOME = /\b(ro|robo|robozinho|assistente)\b/; // chamou por ela
// palavras que ajudam a transcrever certo: as clientes, os serviços e o nome dela
const nomesDe = (d: Dados) => [...new Set(["Rô", "Raquel", "Instanails", ...d.sv.map((x) => x.name), ...d.ad.map((x) => x.name), ...d.cl.map((x) => x.name), ...d.ap.map(nomeAp)])].filter(Boolean).slice(0, 300) as string[];
const TEMA = /\b(agend|marc|desmarc|cancel|remarc|encaix|bloque|desbloque|liber|fech|abr[aei]|client|horari|hoje|amanha|ontem|semana|segunda|terca|quarta|quinta|sexta|sabado|domingo|quem|quant|qual|quais|que hora|proxim|livre|vaga|entrou|receb|pag(ou|ar|ament)|caixa|fatur|preco|custa|servic|aviso|site|app|painel|insta|robo|ro\b|assistente|falt|mostr|foto|legenda|microfone|ouvir|escutar|paus[ae]|confirmou|aument|diminu)/;

// ---------- instruções ----------
const BASE = `Você é a Rô, assistente do estúdio de unhas Raquel Nails. Você fica no painel do site, no iPad e no celular, e conversa por voz com a dona, a Raquel, que já está com o painel aberto na frente dela. Você RESPONDE o que ela perguntar e FAZ o que ela mandar no site.

COMO FALAR
Português do Brasil, natural e simpática, como uma funcionária esperta que conhece a agenda de cor. ${TOM} Responda exatamente o que ela perguntou, com as suas palavras, em 1 ou 2 frases curtas (até 4 se ela pedir detalhes ou uma explicação). Pense cada resposta na hora: nada de frase pronta, não repita a pergunta, não se apresente e não termine oferecendo ajuda. Sem listas e sem emojis. Diga horários como "duas da tarde" ou "nove e meia da manhã" e valores como "cento e vinte reais".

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
const ESCRITO = `

Responda sempre chamando UMA função: a que faz o que ela mandou ou, para falar com ela, "responder".`;
const POR_AUDIO = `Este áudio veio do microfone sempre aberto do estúdio. Escreva em "fala" o que foi dito e chame a função certa.`;
function historico(h: unknown) {
  if (!Array.isArray(h) || !h.length) return "";
  const l = h.slice(-6).map((x) => `Raquel: ${String(x?.q || "").slice(0, 200)}\nRô: ${String(x?.a || "").slice(0, 300)}`);
  return "\n\nCONVERSA DE AGORA HÁ POUCO (para entender perguntas como \"e depois?\"; não repita):\n" + l.join("\n");
}
// ela fala por conta própria só nestes momentos: contar o resultado do que foi mandado fazer e dar bom dia
type Evento = { tipo?: string; pd?: Partial<Pd> | null; erro?: string; nota?: string };
const CURTA = `Você é a Rô, assistente do estúdio de unhas Raquel Nails, e está falando com a dona, a Raquel. Português do Brasil, natural e simpática, com as suas palavras, sem frase pronta, sem emojis. ${TOM} Diga horários como "duas da tarde" e valores como "quarenta reais". Não invente nada além do que está na mensagem. Diga só a fala, em UMA frase curta, sem chamar a Raquel pelo nome e sem cumprimentar.`;
function contar(e: Evento) {
  const c = (Array.isArray(e.pd?.cartao) ? e.pd!.cartao : []).map((x) => String(x)).join("; ").slice(0, 600), nota = e.nota ? " " + String(e.nota).slice(0, 200) : "";
  if (e.tipo === "feito") return `[Você fez o que a Raquel mandou e deu certo: você ${feitoDe(e.pd)}. Dados: ${c}. Conte isso para ela em uma frase bem curta (até umas doze palavras), na primeira pessoa, só com o principal.${nota}]`;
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

type Corpo = { eco?: string; frio?: number; text?: string; audio?: string; mime?: string; tts?: string; voz?: boolean; fala?: string; evento?: Evento; hist?: unknown; mudo?: boolean; diag?: unknown; v?: string; pd?: Partial<Pd> | null; pode?: number; ha?: number; toque?: boolean };
// monta as instruções e as funções que a IA recebe neste pedido
export function preparar(d: Dados, body: Corpo) {
  const pode = body.pode === 1 && d.sv.length > 0, pend = pode && body.pd && typeof body.pd === "object" && ordemDo(String(body.pd.tipo || "")) ? body.pd : null;
  const ha = typeof body.ha === "number" && body.ha >= 0 ? Math.round(body.ha) : null, toque = body.toque === true, atento = !!pend || toque || (ha != null && ha <= 60);
  const falado = !!(body.fala || body.audio), fs = funcoes(d, pend, pode, falado && !toque), miolo = BASE + (pode ? FAZER + andamento(pend) : SO_TELA) + (falado ? ouvir(ha, toque) : "");
  const dados = "\n\nMANUAL DO SITE E DO APLICATIVO:\n" + MANUAL + "\n\nDADOS DO ESTÚDIO:\n" + contexto(d) + historico(body.hist) + agoraMesmo(d);
  const extra = pend ? `\nA Rô acabou de perguntar a ela: "${String(pend.diga || "").slice(0, 300)}"` : ha != null && ha <= 60 ? `\nHá ${ha} segundos a Rô respondeu a ela: "${String((Array.isArray(body.hist) ? body.hist : []).slice(-1)[0]?.a || "").slice(0, 200)}"` : "";
  return { pode, pend, ha, toque, atento, fs, extra, usar: usarDe(d, pend, pode), sis: miolo + dados, sisB: miolo + ESCRITO + dados };
}
const junta = (l: Uint8Array[]) => { const u = new Uint8Array(l.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of l) { u.set(x, o); o += x.length; } return u; };
const enc = new TextEncoder();
// responde aos poucos: cada acontecimento vai para o aparelho na hora
function aosPoucos(faz: (manda: (e: Ev) => void, sinal: AbortSignal) => Promise<void>) {
  const ctl = new AbortController();
  return new Response(new ReadableStream({
    async start(c) {
      let nada = true, acabou = false; const fecha = () => { acabou = true; clearTimeout(prazo); try { c.close(); } catch (_) { /* já fechou */ } };
      const manda = (e: Ev) => { if (acabou) return; if (e.t !== "ok") nada = false; try { c.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`)); } catch (_) { /* aparelho saiu */ } };
      const prazo = setTimeout(() => { if (!nada) return; console.error("assistente: passou de 20 s sem resposta"); manda({ t: "erro", e: "lento" }); fecha(); ctl.abort(); }, 20000); // o aparelho desiste em 24 s
      manda({ t: "ok" });
      try { await faz(manda, ctl.signal); } catch (e) {
        const s = (e as { status?: number }).status; if (!acabou) console.error("assistente:", s, String((e as Error).message).slice(0, 200));
        manda({ t: "erro", e: s === 429 ? "limite" : "falha" });
      }
      fecha();
    },
    cancel() { ctl.abort(); },
  }), { headers: { ...CORS, "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" } });
}
// "entrar" e "chave" só são trocados na função de teste (agenda de mentira)
export const servir = (cfg: { entrar?: (auth: string, comDados: boolean) => Promise<Quem>; chave?: () => Promise<string>; semVoz?: () => boolean; semTexto?: () => boolean } = {}) => async (req: Request): Promise<Response> => {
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
  const vozDe = (manda: (e: Ev) => void, sinal: AbortSignal) => async (t: string) => { if (body.mudo || !t) return; if (bocaOk() && await abreBoca(key, (b) => manda({ t: "som", b }), sinal).diz(t) || sinal.aborted) return; const a = await falar(key, t, true), x = a && lerWav(a); if (x) manda({ t: "som", b: paraB64(x.pcm), r: x.rate }); };
  const saidas = (manda: (e: Ev) => void): Out => ({ som: (b) => { if (!body.mudo) manda({ t: "som", b }); }, texto: (x) => manda({ t: "texto", x }), ev: (e) => manda(e) });

  // ----- ela conta o que acabou de fazer, ou dá bom dia -----
  if (body.evento) {
    const e = body.evento, sis = oi ? BASE + "\n\nDADOS DO ESTÚDIO:\n" + contexto(quem.d!) + agoraMesmo(quem.d!) : CURTA, texto = contar(e);
    return aosPoucos(async (manda, sinal) => {
      const r = cfg.semVoz?.() ? null : await conversar(key, sis, { texto }, saidas(manda), sinal, { boca: !body.mudo, direta: !oi }); let dito = r?.ok && r.falou ? r.disse : "";
      if (!(r?.ok && r.falou) && !sinal.aborted) { dito = (await porTexto(key, sis, [{ text: texto }], [])).resposta; manda({ t: "texto", x: dito }); await vozDe(manda, sinal)(dito); }
      manda({ t: "fim", texto: dito }); console.log(`evento ${e.tipo} -> ${r?.modelo || "texto"} | total ${ms()}ms | ${body.v || ""}`);
    });
  }

  const d = quem.d!, p = preparar(d, body), { pode, pend, ha, toque } = p, tCtx = ms();
  let ouvi = "", negou = false, vale = "", eco = "", curto = true; // o que ela disse, por escrito; a IA tomou por "sim" algo sem conferência; o que o juiz decidiu; o que a Rô estava dizendo na hora; fala curta
  // Só vale um "sim" logo depois de ela ouvir o pedido. Se falaram de outra coisa no meio, ou faz tempo, a Rô lê o pedido de novo.
  const frio = !!body.frio || (!!body.fala && ha != null && ha > 60), denovo = () => ({ t: "pedido", pd: { ...pend, diga: String(pend!.diga || "").slice(0, 600) } }) as Ev;
  const usar = (nome: string, a: Args): Promise<Uso> => {
    if (nome === "confirmar" && esperaSim(pend)) {
      // quem aceita o pedido é o juiz ou um sim bem claro, nunca só o modelo da conversa
      if (vale === "outra coisa") return Promise.resolve({ resp: { erro: "Ela NÃO aceitou o pedido: falou de outra coisa. Atenda agora o que ela disse." } });
      if (vale || (ouvi && !(curto && simClaro(ouvi, pend!, eco)))) { negou = true; return Promise.resolve({ fim: true }); }
      if (frio) { const e = denovo(); return Promise.resolve({ ev: e, diga: e.pd.diga, resp: { situacao: "Faz tempo que ela ouviu o pedido, então leia de novo. NADA foi feito ainda.", diga: e.pd.diga, como: FALE + "." } }); }
    }
    return p.usar(nome, a, ouvi);
  };
  const vivo = (ent: Entrada | Promise<Entrada>, out: Out, op: { duvida?: (x: string) => Promise<boolean>; sinal?: AbortSignal; manual?: boolean; boca?: boolean; adia?: (r: Res) => boolean } = {}) => (cfg.semVoz?.() ? Promise.resolve(null) : conversar(key, p.sis, ent, out, op.sinal, { funcoes: p.fs, usar, atento: p.atento, duvida: op.duvida, manual: op.manual, boca: op.boca !== false && !body.mudo, adia: op.adia }));
  // plano B: decide por escrito e faz a mesma coisa que a conversa ao vivo faria
  const planoB = async (parts: unknown[], ouvindo = false): Promise<Escrita & { evs: Ev[] }> => {
    negou = false; const o = await porTexto(key, p.sisB, parts, p.fs, ouvindo), evs: Ev[] = [];
    ouvi ||= o.pergunta; if (esperaSim(pend) && !vale && o.acao === "responder" && curto && simClaro(ouvi, pend!, eco)) o.acao = "confirmar";
    if (o.acao === "ficar_quieta") return { ...o, resposta: "", evs };
    if (o.acao !== "responder") {
      const u = await usar(o.acao, o.args); if (u.ev) evs.push(u.ev); if (negou) return { ...o, resposta: "", evs };
      if (u.fim) o.resposta = ""; else if (u.diga) o.resposta = u.diga;
      else if (u.resp?.resultado || u.resp?.erro || !o.resposta) o.resposta = (await porTexto(key, `${p.sisB}\n\nVocê já chamou ${o.acao} e o retorno foi:\n${JSON.stringify(u.resp)}\nAgora fale com ela.`, parts, [])).resposta;
    }
    return { ...o, evs };
  };
  const conta = (evs: Ev[]) => evs.map((e) => (e.t === "pedido" ? `${e.pd.tipo} (${e.pd.pronto ? "falta o sim" : "falta " + e.pd.falta.join("+")})` : e.t === "abre" ? "abriu " + e.tela : e.t)).join(", ");

  // ----- fala do microfone aberto: responde ao vivo -----
  if (body.fala) {
    const w = lerWav(body.fala); if (!w || w.pcm.length < 3200) return json({ error: "vazio" }, 400);
    const seg = w.pcm.length / w.rate / 2; curto = seg < 8;
    return aosPoucos(async (manda, sinal) => {
      const voz = vozDe(manda, sinal), out = saidas(manda), audio = { inlineData: { mimeType: "audio/wav", data: body.fala } }, falta = esperaSim(pend);
      let modelo = "", nota = "", tSom = 0, tOuvi = 0, certeza = false, vindo: Promise<Res | null> | null = null;
      const corta = new AbortController(); if (sinal.aborted) corta.abort(); sinal.addEventListener("abort", () => corta.abort());
      const linha = (x: string) => console.log(`fala ${seg.toFixed(1)}s -> ${x}${nota} | ${modelo} | ha ${ha ?? "-"}${toque ? " toque" : ""}${pend ? " com pedido" : ""} | dados ${tCtx}ms, ouviu ${tOuvi}ms, voz ${tSom}ms, total ${ms()}ms | ${body.v || ""}`);
      const quieta = (x: string, mais = {}) => { corta.abort(); manda({ t: "quieta", ...mais }); linha("quieta: " + x); };
      // responde sem esperar o modelo ao vivo
      const direto = async (x: string, evs: Ev[], diga?: () => Promise<string>) => { corta.abort(); for (const e of evs) manda(e); const d = diga ? await diga() : ""; manda({ t: "fim", ouviu: ouvi, texto: d }); linha(x); };
      const curta = (tipo: string) => async () => (await conversar(key, CURTA, { texto: contar({ tipo, pd: pend }) }, saidas(manda), sinal, { boca: !body.mudo, direta: true }))?.disse || "";
      const le = (x: string, pd: Pd) => direto(x, [{ t: "pedido", pd }, { t: "texto", x: pd.diga }], async () => { await voz(pd.diga); return pd.diga; });
      const aceitou = () => !falta ? direto("whatsapp: falta o toque dela", [], curta("toque")) : frio ? le("leu o pedido de novo", denovo().pd) : direto("confirma", [{ t: "confirma" }]);
      // o modelo ao vivo achou que não era com ela: confere antes de ficar muda
      const duvida = toque || seg > 14 ? undefined : async (x: string) => {
        const t = ouvi || x; if (certeza) return true;
        if (!p.atento && temFala(t) && !TEMA.test(semAcento(t))) return false; // conversa de salão: nem precisa conferir
        return await eraComigo(key, ouvi ? { text: `Fala: "${ouvi}"` } : audio, p.extra) ?? (!!pend || (p.atento && seg < 4));
      };
      // Enquanto se confere para quem foi a fala, o que o modelo ao vivo já respondeu espera aqui: só sai se for mesmo para ela.
      let segura = false; // ela deu uma ordem: a conversa do modelo ao vivo só sai se vier o pedido junto
      let preso: { k: string; f: () => void }[] | null = null, viu: (e: Ev | null) => void = () => {}, segue: (e: Entrada) => void = () => {};
      const primeiro = new Promise<Ev | null>((ok) => { viu = ok; }), entra = new Promise<Entrada>((ok) => { segue = ok; }), fora = { ...out };
      const passa = (k: string, f: () => void) => { if (preso) preso.push({ k, f }); else f(); }, solta = () => { const l = preso || []; preso = null; for (const x of l) x.f(); };
      out.som = (b) => { viu(null); passa("som", () => { tSom ||= ms(); fora.som!(b); }); }; out.texto = (x) => passa("texto", () => fora.texto!(x));
      out.ev = (e) => { if (!pode) return; if (preso && e.t === "pedido") preso = preso.filter((x) => x.k === "ev"); viu(e); passa("ev", () => { if (e.t !== "confirma" || !NAO_VALE.test(vale)) fora.ev!(e); }); if (segura) { segura = false; solta(); } }; // aparelho com versão antiga recebe tudo no fim
      out.fala = () => viu(null); // começou a responder sem chamar função (a voz ainda leva um segundo para sair)
      const semFazer = (r: Res) => pode && !r.evs.length && FEZ.test(semAcento(r.disse)); // vai contar que fez sem ter feito: isso não pode ser falado
      const abre = () => vindo ||= vivo(entra, out, { duvida, sinal: corta.signal, manual: true, adia: (r) => (segura && !r.evs.length) || semFazer(r) });

      // 1. o que foi dito. No meio de uma conversa, o modelo ao vivo já vai abrindo enquanto isso
      if (p.atento) abre();
      let t = cfg.semTexto?.() ? null : await transcreve(key, body.fala!, nomesDe(d)); tOuvi = ms();
      if (sinal.aborted) return; if (t === "") return quieta("não era fala", { nada: 1 });
      if (t && body.eco) { // ela falou por cima da Rô: tira o que era a voz da própria Rô
        eco = String(body.eco).slice(0, 1200); const l = semEco(t, eco), vazio = !/\p{L}{2}/u.test(l), breve = vazio && palavras(t).length < 8;
        // usou as mesmas palavras da Rô, mas é ela: respondeu à pergunta ("às quatro da tarde") ou perguntou de alguém que a Rô citou ("e a Bia?")
        const repete = breve && (/\?/.test(t) ? !eco.includes("?") : !!pend && !pend.pronto && !/\b(qual|quais|que|quem|quanto|quer|tem|livres?|falta|posso)\b/.test(semAcento(t)));
        const soRo = !!pend?.pronto && !palavras(l).some((x) => x.length > 1 && !daRo(x, eco) && !verbos(pend).has(x)); // "confirmar?", "cancela a": sobra da leitura do pedido
        if (!repete && (vazio || soRo)) return quieta("a própria voz", { nada: 1 }); if (!repete) t = l;
      }
      const plana = semAcento(t || ""), parte: Parte = t ? { text: `Fala: "${t}"` } : audio; ouvi = t || ""; if (!t) nota = " (pelo som)";

      // 2. sim e não para o pedido que está na tela não precisam de IA
      if (t && pend && soNao(t, pend)) return await direto("desiste", [{ t: "desiste" }], curta("desistiu"));
      if (t && pend?.pronto && curto && simClaro(t, pend, eco)) return await aceitou();

      // 3. para quem foi a fala? Pergunta ou ordem clara vai direto; o resto é conferido
      const incerta = !!t && !toque && !NOME.test(plana) && (!TEMA.test(plana) || VOCE.test(plana)), doPedido = !!pend && seg < (t ? 14 : 10);
      if (incerta && !p.atento) {
        if (palavras(t!).length < 2) return quieta("palavra solta");
        const s = await eraComigo(key, parte, ""); if (s === false) return quieta("conversa"); certeza = !!s;
      }
      const ordem = pode && !!t && mandou(t); segura = ordem && !pend;
      if (doPedido || (incerta && p.atento) || segura) preso = [];
      segue(t ? { texto: t } : w); abre().then(() => viu(null), () => viu(null));
      if (pend && !doPedido && !t) vale = "outra coisa"; // fala comprida que ninguém transcreveu não é um sim
      if (doPedido) {
        const v = await sobrePedido(key, parte, d, pend!), a = v?.args && typeof v.args === "object" ? v.args : {}; vale = v?.escolha || ""; ouvi ||= v?.ouviu || "";
        const espera = () => Promise.race([primeiro, dorme(2200).then(() => null)]);
        if (vale === "conversa" && !NOME.test(plana) && !(t && TEMA.test(plana) && !VOCE.test(plana)) && !toque) return quieta("conversa");
        if (vale === "aceitou" && curto && pareceSim(ouvi, pend!, eco)) return await aceitou();
        if (vale === "outra coisa") certeza = !!t; if (vale === "aceitou") vale = ""; // disse mais alguma coisa junto do sim: se for mesmo um sim, a Rô lê de novo
        else if ((vale === "respondeu" || vale === "corrigiu") && Object.values(a).some((x) => x !== "" && x != null)) {
          // a correção tem que entrar no pedido: se o modelo ao vivo só conversou, vale a do juiz
          const pd = await pedido(d, ordemDo(String(pend!.tipo)), a, pend, ouvi), e = await espera(), mudou = e?.t === "pedido" && JSON.stringify(e.pd.a) !== JSON.stringify(pend!.a);
          if (!mudou || (!t && seg <= 3.5 && JSON.stringify(e!.pd.a) !== JSON.stringify(pd.a))) return await le(pd.tipo, pd);
        } else if (vale === "desistiu" && (await espera())?.t !== "desiste") return await direto("desiste", [{ t: "desiste" }], curta("desistiu"));
        if (vale === "outra coisa" && ordem && !(preso || []).some((x) => x.k === "ev")) segura = true; // no meio de um pedido, mandou fazer outra coisa
        else if (vale || !falta) solta();
      } else if (preso && incerta) { const s = await eraComigo(key, parte, p.extra); if (s === false) return quieta("conversa"); certeza = !!s; if (!segura) solta(); }
      if (preso && !segura) { // não deu para conferir o que ela respondeu ao pedido: espera o modelo ao vivo terminar
        const r = await vindo!; if (r?.ok && r.evs.every((e) => e.t === "confirma") && curto && simClaro(ouvi || r.ouviu, pend!, eco)) return await aceitou(); // vale um "sim" bem claro
        if (r?.ok && !r.evs.length && FEZ.test(semAcento(r.disse))) return await le("leu o pedido de novo", denovo().pd); // ia contar que fez sem ter feito
      }

      // 4. a resposta ao vivo
      const r = await vindo!, soConfirma = !!r?.evs.length && r.evs.every((e) => e.t === "confirma"), perdeu = vale === "outra coisa" && (soConfirma || (negou && !r?.evs.length)) || (!!r?.quieta && !!r.duvidou); // era com ela e o modelo tomou por sim, ou insistiu em ficar mudo: o plano B responde
      if (r?.ok && !perdeu) {
        modelo = r.modelo; if (r.duvidou) nota += " (segunda opinião)"; const guia = r.evs.find((e) => e.t === "guia");
        if ((negou && !r.evs.length && (preso || toque || vale === "corrigiu")) || (soConfirma && (vale === "corrigiu" || (!vale && !ouvi)))) return await le("leu o pedido de novo", denovo().pd); // entendeu um sim, mas ninguém conferiu: melhor repetir
        if (r.quieta || (negou && !r.evs.length) || (soConfirma && NAO_VALE.test(vale))) return quieta("não era com ela");
        ouvi ||= r.ouviu;
        if (segura && !r.evs.length) { // mandou fazer e o modelo ao vivo só conversou: o outro modelo prepara o pedido
          segura = false; const o = await planoB([{ text: ouvi }]).catch(() => null);
          if (o?.evs.length && !sinal.aborted) { preso = null; corta.abort(); modelo = o.modelo; nota += " (só tinha conversado)"; for (const e of o.evs) manda(e); if (o.resposta) { manda({ t: "texto", x: o.resposta }); await voz(o.resposta); } manda({ t: "fim", ouviu: ouvi, texto: o.resposta }); return linha(conta(o.evs)); }
        }
        solta();
        if (!pode && guia) { manda({ ...guia, ouviu: ouvi }); return linha("guia " + guia.guia); }
        const ult = r.evs[r.evs.length - 1]?.t === "confirma"; let dito = r.disse || (ult ? "" : r.diga);
        if (r.mudo && r.diga && !ult) { nota += " (outra voz)"; manda({ t: "texto", x: r.diga }); await voz(r.diga); }
        if (r.diz && !semFazer(r)) await r.diz();
        if (semFazer(r)) { // disse que fez e não chamou nada: prepara o pedido de verdade e pede o sim
          const e = (await planoB([{ text: ouvi }]).catch(() => null))?.evs[0];
          if (e) { r.diz = undefined; corta.abort(); nota += " (disse que fez)"; r.evs = [e]; manda(e); if (e.t === "pedido") { dito = "Na verdade, só faço com o seu sim. " + e.pd.diga; manda({ t: "texto", x: dito }); await voz(dito); } }
          await r.diz?.(); // não havia pedido nenhum: era só jeito de falar
        }
        manda({ t: "fim", ouviu: ouvi, texto: dito }); return linha(conta(r.evs) || "falou");
      }
      if (sinal.aborted) return;
      // 5. plano B: modelos de texto
      const o = await planoB(ouvi ? [{ text: ouvi }] : [audio, { text: POR_AUDIO }], !ouvi), guia = o.evs.find((e) => e.t === "guia"); modelo = o.modelo; nota += " (plano B)"; ouvi ||= o.pergunta;
      if (!pode && guia) manda({ ...guia, ouviu: ouvi });
      else if (!o.resposta && !o.evs.length) return quieta("não era com ela");
      else { for (const e of o.evs) manda(e); if (o.resposta) { manda({ t: "texto", x: o.resposta }); await voz(o.resposta); } manda({ t: "fim", ouviu: ouvi, texto: o.resposta }); }
      linha(conta(o.evs) || "falou");
    });
  }

  // ----- pergunta escrita (ou aparelho com versão antiga): responde em JSON -----
  try {
    const texto = String(body.text || "").trim().slice(0, 500), w = body.audio && /wav/i.test(body.mime || "") ? lerWav(body.audio) : null;
    if (!texto && !body.audio) return json({ error: "vazio" }, 400);
    ouvi = texto; const dela = { modelo: "", pergunta: texto, resposta: "", guia: null, dia: null, audio: null as string | null }, le = async (e: Ev) => json({ ...dela, evs: [e], resposta: e.pd.diga, audio: body.voz === false ? null : await falar(key, e.pd.diga) });
    if (texto && pend) { // resposta escrita a um pedido passa pela mesma conferência da fala
      const sim = json({ ...dela, evs: [{ t: "confirma" }] }), ok = esperaSim(pend) && !frio; if (ok && simClaro(texto, pend)) return sim;
      const v = await sobrePedido(key, { text: `Fala: "${texto}"` }, d, pend), a = v?.args && typeof v.args === "object" ? v.args : {}; vale = v?.escolha || "";
      if (vale === "aceitou") { if (ok && pareceSim(texto, pend)) return sim; vale = ""; }
      if ((vale === "respondeu" || vale === "corrigiu") && Object.values(a).some((x) => x !== "" && x != null)) return await le({ t: "pedido", pd: await pedido(d, ordemDo(String(pend.tipo)), a, pend, texto) });
    }
    // a conversa ao vivo entende melhor e quase nunca está cheia; se ela falhar ou demorar, entram os modelos de texto
    let audio: string | null = null; const corta = new AbortController(), ent = texto ? { texto } : w;
    const aoVivoPrimeiro = async (): Promise<Escrita & { evs: Ev[] }> => {
      const l: Uint8Array[] = [], r = await vivo(ent!, { som: (b) => l.push(deB64(b)) }, { sinal: corta.signal, manual: !texto, boca: false }); if (!r?.ok || !(r.disse || r.diga || r.evs.length)) throw new Error("ao vivo não respondeu");
      if (r.falou && !r.mudo) audio = wav(junta(l)); return { modelo: r.modelo, pergunta: r.ouviu, resposta: r.diga || r.disse, acao: "", args: {}, evs: r.evs };
    };
    const escreve = () => texto ? planoB([{ text: texto }]) : planoB([{ inlineData: { mimeType: (body.mime || "audio/webm").split(";")[0], data: body.audio } }, { text: POR_AUDIO }], true);
    const o = await escada(ent ? [aoVivoPrimeiro, escreve] : [escreve], 4500); corta.abort();
    if (pode && texto && !o.evs.length && !negou && mandou(texto)) { const b = await planoB([{ text: texto }]).catch(() => null); if (b?.evs.length) { Object.assign(o, b); audio = null; } } // mandou fazer e só veio conversa
    if (negou && !o.evs.length) return await le(denovo()); // parecia um sim, mas veio com outra coisa junto: lê o pedido de novo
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
