// Datas, valores e jeito de falar, usados por todas as partes da Rô.
export const TZ = "America/Sao_Paulo";
const fData = new Intl.DateTimeFormat("en-CA", { timeZone: TZ });
export const fHora = new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
export const fDia = new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric" });
export const dKey = (d: Date) => fData.format(d);
export const minDia = (d: Date) => { const [h, m] = fHora.format(d).split(":").map(Number); return h * 60 + m; };
export const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
export const brl = (v: number) => "R$ " + v.toFixed(2).replace(".", ",");
export const meioDia = (k: string) => new Date(k + "T12:00:00-03:00");
export const wdOf = (k: string) => meioDia(k).getUTCDay();
export const addDays = (k: string, n: number) => { const d = meioDia(k); d.setUTCDate(d.getUTCDate() + n); return dKey(d); };
export const ini0 = (k: string) => k + "T00:00:00-03:00";
export const diaOk = (d: unknown) => { const k = String(d || ""); return /^\d{4}-\d{2}-\d{2}$/.test(k) && !isNaN(+meioDia(k)) && dKey(meioDia(k)) === k ? k : null; };
export const PM: Record<string, string> = { pix: "Pix", credito: "Crédito", debito: "Débito", dinheiro: "Dinheiro" };

// deno-lint-ignore no-explicit-any
export type L = any;
export type Args = Record<string, L>;
export type Dados = {
  agora: Date; hoje: string; fim: string; // a agenda vem de 7 dias atrás até "fim"
  ap: L[]; hist: L[]; pay: L[]; bl: L[]; oh: L[]; pr: L[]; sv: L[]; svT: L[]; ad: L[]; adT: L[]; cl: L[]; wl: L[]; an: L[];
  doDia: (k: string) => Promise<{ ap: L[]; bl: L[] }>; // o que ocupa um dia qualquer
  busca: (de: string, ate: string) => Promise<{ ap: L[]; pay: L[] }>; // tudo de um período qualquer
};
export const noDia = (k: string) => (x: L) => new Date(x.starts_at) < new Date(ini0(addDays(k, 1))) && new Date(x.ends_at) > new Date(ini0(k));
// pago adiantado vira "concluído" antes da hora, mas o horário continua sendo da cliente
export const ocupa = (agora: Date) => (x: L) => x.status === "booked" || (x.status === "done" && new Date(x.starts_at) > agora);

// ---------- jeito de falar ----------
export const WD = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];
export const MES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const NH = ["meia-noite", "uma", "duas", "três", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez", "onze", "meio-dia"];
export const horaF = (m: number, turno = true) => { const h = Math.floor(m / 60) % 24, n = m % 60; return NH[h === 12 ? 12 : h % 12] + (n === 30 ? " e meia" : n ? " e " + n : "") + (!turno || h % 12 === 0 ? "" : h < 12 ? " da manhã" : h < 18 ? " da tarde" : " da noite"); };
export const crase = (m: number, p = "à") => { const h = Math.floor(m / 60) % 24; return h === 12 ? (p === "à" ? "ao " : "do ") : h % 12 < 2 ? (p === "à" ? "à " : "da ") : p === "à" ? "às " : "das "; };
export const asH = (m: number, t = true) => crase(m) + horaF(m, t);
export const diaF = (d: Dados, k: string) => k === d.hoje ? "hoje" : k === addDays(d.hoje, 1) ? "amanhã, " + WD[wdOf(k)] : `${WD[wdOf(k)]}, ${+k.slice(8)} de ${MES[+k.slice(5, 7) - 1]}`;
export const durF = (m: number) => { const h = Math.floor(m / 60), n = m % 60; return [h ? h + (h > 1 ? " horas" : " hora") : "", n === 30 && h ? "meia" : n ? n + " minutos" : ""].filter(Boolean).join(" e "); };
export const dinF = (v: number) => { const r = Math.floor(v + .001), c = Math.round((v - r) * 100); return `${r} ${r === 1 ? "real" : "reais"}${c ? ` e ${c} centavos` : ""}`; };
export const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
export const nomeAp = (a: L) => a.profiles?.name || a.guest_name || "uma cliente";
export const lista = (l: string[], u = "e") => (l.length < 2 ? l.join("") : l.slice(0, -1).join(", ") + ` ${u} ` + l[l.length - 1]);

// ---------- achar pelo nome falado ----------
export const nrm = (t: unknown) => String(t ?? "").toLowerCase().replace(/ç/g, "s").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9& ]+/g, " ").replace(/\s+/g, " ").trim();
// nomes que soam igual contam como iguais (Thaís/Tais, Luiza/Luísa, Karol/Carol, Emilly/Emily)
export const fon = (t: unknown) => nrm(t).replace(/ph/g, "f").replace(/[cs]h/g, "x").replace(/([ln])h/g, "$1i").replace(/h/g, "").replace(/ct/g, "t").replace(/qu(?=[ei])/g, "k").replace(/c(?=[ei])/g, "s").replace(/g(?=[ei])/g, "j").replace(/[cq]/g, "k").replace(/y/g, "i").replace(/w/g, "v").replace(/z/g, "s").replace(/(.)\1+/g, "$1");
// quem da lista bate com o nome falado: igualzinho, senão começo do nome, senão qualquer parte
export function acha(nome: string, l: L[], pega = (c: L) => c.name): L[] {
  const st = fon(nome).split(" ").filter((x) => x && !["a", "o", "e", "da", "de", "do", "dona", "kliente"].includes(x)); if (!st.length) return [];
  const p = l.map((c) => { const ct = fon(pega(c)).split(" "); return { c, p: !st.every((x) => ct.includes(x)) ? 0 : ct.length === st.length ? 3 : ct[0] === st[0] ? 2 : 1 }; });
  const m = Math.max(...p.map((x) => x.p), 0); return m ? p.filter((x) => x.p === m).map((x) => x.c) : [];
}
export const porNome = (l: L[], n: unknown) => { const q = nrm(n); if (!q || q === "nenhum") return null; const p = l.filter((x) => nrm(x.name).includes(q)); return l.find((x) => nrm(x.name) === q) || (p.length === 1 ? p[0] : null); };
