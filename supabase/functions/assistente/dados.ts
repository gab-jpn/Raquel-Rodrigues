// O que a Rô lê do estúdio (só leitura) e como isso vira texto para a IA. Telefone de cliente nunca vai para a IA.
import { addDays, type Args, brl, type Dados, diaOk, dKey, durF, fDia, fHora, hm, ini0, type L, lista, meioDia, minDia, noDia, nomeAp, acha, fon, ocupa, PM, WD, wdOf } from "./comum.ts";

const CAMPOS = "id,starts_at,ends_at,status,service_id,service_name,addon_ids,addon_names,price,professional_id,client_id,guest_name,guest_phone,cancelled_by,booked_by,confirmed,quiet,notes,profiles(name,phone)";
export async function carregar(db: L): Promise<Dados> {
  const agora = new Date(), hoje = dKey(agora), ini = addDays(hoje, -7), fim = addDays(hoje, 45);
  const mesAnt = (() => { const d = meioDia(hoje.slice(0, 8) + "01"); d.setUTCMonth(d.getUTCMonth() - 1); return dKey(d).slice(0, 8) + "01"; })();
  const nomes = ["ap", "hist", "pay", "bl", "oh", "pr", "svT", "adT", "cl", "wl", "an"];
  const rs = await Promise.all([
    db.from("appointments").select(CAMPOS).gte("starts_at", ini0(ini)).lt("starts_at", ini0(fim)).order("starts_at"),
    db.from("appointments").select("starts_at,status,client_id,guest_name").gte("starts_at", ini0(addDays(hoje, -200))).lt("starts_at", ini0(ini)).order("starts_at", { ascending: false }).limit(1000),
    db.from("payments").select("id,amount,method,paid_at,appointment_id,client_id,description,source").gte("paid_at", ini0(mesAnt)).order("paid_at", { ascending: false }).limit(1000),
    db.from("time_blocks").select("id,starts_at,ends_at,reason,professional_id").gte("ends_at", agora.toISOString()).lt("starts_at", ini0(fim)).order("starts_at"),
    db.from("opening_hours").select("*"),
    db.from("professionals").select("id,name").eq("active", true).order("sort"),
    db.from("services").select("id,name,price,minutes,category,active").is("deleted_at", null).order("sort"),
    db.from("addons").select("id,name,price,minutes,active").order("sort"),
    db.from("profiles").select("id,name,phone,created_at").eq("is_admin", false).order("name").limit(1000),
    db.from("waitlist").select("day,service_id,profiles(name)").gte("day", hoje).order("day").limit(50),
    db.from("announcements").select("title,body,created_at").order("created_at", { ascending: false }).limit(3),
  ]);
  const o: Record<string, L> = {};
  rs.forEach((r, i) => { if (r.error) throw r.error; o[nomes[i]] = r.data || []; });
  o.sv = o.svT.filter((x: L) => x.active); o.ad = o.adT.filter((x: L) => x.active);
  const doDia = async (k: string) => {
    if (k >= hoje && k < addDays(fim, -1)) return { ap: o.ap.filter((x: L) => ocupa(agora)(x) && noDia(k)(x)), bl: o.bl.filter(noDia(k)) };
    const [a, b] = await Promise.all([
      db.from("appointments").select(CAMPOS).in("status", ["booked", "done"]).lt("starts_at", ini0(addDays(k, 1))).gt("ends_at", ini0(k)),
      db.from("time_blocks").select("id,starts_at,ends_at,reason,professional_id").lt("starts_at", ini0(addDays(k, 1))).gt("ends_at", ini0(k)),
    ]);
    if (a.error || b.error) throw a.error || b.error; return { ap: a.data, bl: b.data };
  };
  const busca = async (de: string, ate: string) => {
    const [a, p] = await Promise.all([
      db.from("appointments").select(CAMPOS).gte("starts_at", ini0(de)).lt("starts_at", ini0(addDays(ate, 1))).order("starts_at", { ascending: false }).limit(2000),
      db.from("payments").select("id,amount,method,paid_at,appointment_id,client_id,description,source").gte("paid_at", ini0(de)).lt("paid_at", ini0(addDays(ate, 1))).order("paid_at", { ascending: false }).limit(2000),
    ]);
    if (a.error || p.error) throw a.error || p.error; return { ap: a.data, pay: p.data };
  };
  return { agora, hoje, fim, doDia, busca, ...o } as Dados;
}

const SIT: Record<string, string> = { booked: "agendado", done: "concluído", no_show: "faltou", cancelled: "cancelado" };
const h2 = (x: string) => fHora.format(new Date(x));
const formas = (l: L[]) => { const m: Record<string, number> = {}; for (const p of l) m[p.method] = (m[p.method] || 0) + Number(p.amount); return Object.entries(m).map(([x, v]) => `${PM[x] || x} ${brl(v)}`).join(", "); };
const total = (l: L[], campo = "amount") => l.reduce((s, x) => s + Number(x[campo] || 0), 0);

// agenda, caixa e clientes de agora, em texto
export function contexto(d: Dados) {
  const { agora, hoje } = d, amanha = addDays(hoje, 1), T: string[] = [];
  const multi = d.pr.length > 1, proN = (id: string | null) => d.pr.find((p) => p.id === id)?.name || "";
  const pagoPor: Record<string, L[]> = {}; for (const p of d.pay) if (p.appointment_id) (pagoPor[p.appointment_id] ||= []).push(p);
  const nd = (k: string) => `${k} (${WD[wdOf(k)]}${k === hoje ? ", HOJE" : k === amanha ? ", AMANHÃ" : ""})`;
  T.push(`Agora: ${fDia.format(agora)}, ${fHora.format(agora)} (horário de Brasília). Hoje = ${hoje}.`);
  const hrs = [0, 1, 2, 3, 4, 5, 6].map((w) => d.oh.find((x) => x.weekday === w));
  T.push("Funcionamento (primeiro e último horário de início): " + hrs.map((h, i) => `${WD[i]} ${h && h.open_min != null ? hm(h.open_min) + "–" + hm(h.close_min) : "fechado"}`).join("; "));
  if (multi) T.push("Profissionais: " + d.pr.map((p) => p.name).join(", "));
  const item = (s: L) => `${s.name} ${brl(Number(s.price))} ${durF(s.minutes)}${s.active === false ? " (escondido do site)" : ""}`;
  T.push("SERVIÇOS: " + d.svT.map(item).join("; ") + ". ADICIONAIS: " + (d.adT.map(item).join("; ") || "nenhum"));

  T.push("\nAGENDAMENTOS (de 7 dias atrás até 45 dias à frente; dia que não aparece não tem cliente):");
  const porData: Record<string, L[]> = {}; for (const a of d.ap) (porData[dKey(new Date(a.starts_at))] ||= []).push(a);
  for (const k of [...new Set([hoje, amanha, ...Object.keys(porData)])].sort()) {
    const l = porData[k] || [], val = l.filter((a) => a.status !== "cancelled" && a.status !== "no_show");
    T.push(`${nd(k)}: ${val.length ? `${val.length} cliente${val.length > 1 ? "s" : ""}, total previsto ${brl(total(val, "price"))}` : "nenhuma cliente"}`);
    for (const a of l) {
      const pg = pagoPor[a.id] || [], canc = a.status === "cancelled" ? (a.cancelled_by === "client" ? " (pela cliente)" : a.cancelled_by === "studio" ? " (pela Raquel)" : "") : "";
      T.push(`- ${h2(a.starts_at)}–${h2(a.ends_at)} ${nomeAp(a)}: ${a.service_name}${(a.addon_names || []).length ? " + " + a.addon_names.join(", ") : ""}, ${brl(Number(a.price))}, ${SIT[a.status] || a.status}${canc}${multi ? ", com " + proN(a.professional_id) : ""}${pg.length ? `, pago ${formas(pg)}${pg.some((x) => x.source === "mercadopago") ? " pelo Mercado Pago" : ""}` : ""}${a.confirmed && a.status === "booked" ? ", presença confirmada" : ""}${a.quiet ? ", prefere não conversar" : ""}${a.notes ? `, obs.: "${String(a.notes).slice(0, 150)}"` : ""}`);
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
  const soma = (a: string, b: string) => { const l = d.pay.filter((p) => { const k = dKey(new Date(p.paid_at)); return k >= a && k < b; }); return l.length ? `${brl(total(l))} (${formas(l)})` : "nada lançado"; };
  const seg = addDays(hoje, -((wdOf(hoje) + 6) % 7)), mes = hoje.slice(0, 8) + "01", mAnt = addDays(mes, -1).slice(0, 8) + "01";
  T.push(`hoje: ${soma(hoje, amanha)}; ontem: ${soma(addDays(hoje, -1), hoje)}; esta semana (desde segunda): ${soma(seg, amanha)}; semana passada: ${soma(addDays(seg, -7), seg)}; este mês: ${soma(mes, amanha)}; mês passado: ${soma(mAnt, mes)}`);
  const dias = [...new Set(d.pay.map((p) => dKey(new Date(p.paid_at))))].sort().reverse().slice(0, 31); if (dias.length) T.push("por dia: " + dias.map((k) => `${k} ${soma(k, addDays(k, 1))}`).join("; "));
  const dev = d.ap.filter((a) => (a.status === "booked" ? new Date(a.ends_at) < agora : a.status === "done") && new Date(a.starts_at) < agora && total(pagoPor[a.id] || []) < Number(a.price) - .001);
  T.push("ATENDIMENTOS DOS ÚLTIMOS 7 DIAS SEM PAGAMENTO COMPLETO LANÇADO: " + (dev.map((a) => `${dKey(new Date(a.starts_at))} ${nomeAp(a)}, ${a.service_name}, falta ${brl(Number(a.price) - total(pagoPor[a.id] || []))}`).join("; ") || "nenhum"));

  // clientes: visitas dos últimos 200 dias, última e próxima
  const C: Record<string, { v: number; u: string; p: string; f: number; n: string }> = {}, vz = () => ({ v: 0, u: "", p: "", f: 0, n: "" });
  for (const a of [...d.hist, ...d.ap]) {
    if (a.status === "cancelled") continue; const c = (C[a.client_id || "s " + fon(a.guest_name)] ||= vz()), k = dKey(new Date(a.starts_at)); c.n ||= a.guest_name || "";
    if (a.status === "no_show") c.f++; else if (new Date(a.starts_at) < agora) { c.v++; if (k > c.u) c.u = k; } else if (!c.p || k < c.p.slice(0, 10)) c.p = `${k} ${h2(a.starts_at)}`;
  }
  const lin = (n: string, c = vz()) => `${n}: ${c.v} visita${c.v === 1 ? "" : "s"}${c.u ? ", última " + c.u : ""}${c.p ? ", próxima " + c.p : ""}${c.f ? `, faltou ${c.f}x` : ""}`;
  T.push(`\nCLIENTES COM CADASTRO (${d.cl.length}; novas este mês: ${d.cl.filter((c) => dKey(new Date(c.created_at)) >= mes).length}; visitas dos últimos 200 dias):`, d.cl.slice(0, 200).map((c) => lin(c.name || "sem nome", C[c.id])).join("; ") || "nenhuma");
  const sem = Object.entries(C).filter(([k]) => k.startsWith("s ")).map(([, c]) => c); if (sem.length) T.push("SEM CADASTRO (marcadas pela Raquel): " + sem.slice(-80).map((c) => lin(c.n, c)).join("; "));
  T.push("LISTA DE ESPERA: " + (d.wl.map((w) => `${w.profiles?.name || "cliente"} para ${w.day} (${d.svT.find((s) => s.id === w.service_id)?.name || "serviço"})`).join("; ") || "ninguém"));
  T.push("ÚLTIMOS AVISOS ENVIADOS ÀS CLIENTES: " + (d.an.map((a) => `${dKey(new Date(a.created_at))} "${String(a.body).slice(0, 120)}"`).join("; ") || "nenhum"));
  return T.join("\n");
}

// o que está acontecendo agora; vai no fim das instruções porque "a próxima" se confunde fácil com a cliente de quem acabaram de falar
export function agoraMesmo(d: Dados) {
  const { agora, hoje } = d, ag = d.ap.filter((a) => a.status === "booked"), ja = ag.filter((a) => new Date(a.starts_at) <= agora && new Date(a.ends_at) > agora), v = ag.filter((a) => new Date(a.starts_at) > agora).slice(0, 2);
  const nd = (k: string) => `${WD[wdOf(k)]} ${k}${k === hoje ? ", HOJE" : k === addDays(hoje, 1) ? ", AMANHÃ" : ""}`, diz = (a: L) => `${nomeAp(a)}, ${nd(dKey(new Date(a.starts_at)))}, às ${h2(a.starts_at)}, ${a.service_name}`;
  return `\n\nNESTE MOMENTO: ${fDia.format(agora)}, ${h2(agora.toISOString())}. Em atendimento: ${ja.map((a) => `${nomeAp(a)}, ${a.service_name}, até ${h2(a.ends_at)}`).join("; ") || "ninguém"}. ${v[0] ? `A PRÓXIMA CLIENTE É: ${diz(v[0])}.` : "Não há próxima cliente marcada."}${v[1] ? ` Em seguida vem ${diz(v[1])}.` : ""}\n"A próxima" é sempre ${v[0] ? nomeAp(v[0]) : "contada a partir de agora"}, mesmo que vocês tenham acabado de falar de outra cliente ou de outro dia. Já "e depois dela?" é depois da cliente de quem vocês estão falando. Nomes, horas e valores saem sempre dos DADOS DO ESTÚDIO, nunca da conversa.`;
}

// procura no histórico inteiro: outros meses ou a ficha de uma cliente
export async function buscar(d: Dados, a: Args): Promise<string> {
  const nome = String(a.cliente || "").trim().slice(0, 60); let ate = diaOk(a.ate) || (nome ? addDays(d.hoje, 365) : d.hoje), de = diaOk(a.de) || addDays(nome ? d.hoje : ate, nome ? -1095 : -30);
  if (de > ate) [de, ate] = [ate, de];
  let { ap, pay } = await d.busca(de, ate);
  if (nome) {
    ap = acha(nome, ap, nomeAp); const ids = new Set(ap.map((x) => x.id)), cs = new Set([...ap.map((x) => x.client_id), ...acha(nome, d.cl).map((x) => x.id)].filter(Boolean));
    pay = pay.filter((y) => ids.has(y.appointment_id) || (y.client_id && cs.has(y.client_id)));
    if (!ap.length && !pay.length) return `Nada encontrado para "${nome}" entre ${de} e ${ate}.${cs.size ? " Ela tem cadastro, mas nenhum atendimento." : " Não há cliente com esse nome."}`;
  }
  const pg: Record<string, number> = {}; for (const y of pay) if (y.appointment_id) pg[y.appointment_id] = (pg[y.appointment_id] || 0) + Number(y.amount);
  const val = ap.filter((x) => x.status !== "cancelled" && x.status !== "no_show"), conta = (l: L[], f: (x: L) => string) => { const m: Record<string, number> = {}; for (const x of l) m[f(x)] = (m[f(x)] || 0) + 1; return Object.entries(m).sort((x, y) => y[1] - x[1]).slice(0, 12).map(([k, n]) => `${k} ${n}x`).join(", ") || "nenhum"; };
  const meses = [...new Set([...ap.map((x) => dKey(new Date(x.starts_at)).slice(0, 7)), ...pay.map((y) => dKey(new Date(y.paid_at)).slice(0, 7))])].sort(), noMes = (m: string, k: string) => (x: L) => dKey(new Date(x[k])).startsWith(m);
  const T = [`Período pesquisado: ${de} a ${ate}${nome ? `, cliente: ${lista([...new Set(ap.map(nomeAp))]) || nome}` : ""}.`,
    `Atendimentos: ${ap.length} (${conta(ap, (x) => SIT[x.status])}); clientes diferentes: ${new Set(val.map((x) => x.client_id || fon(x.guest_name))).size}; valor dos serviços: ${brl(total(val, "price"))}.`,
    `Recebido e lançado: ${brl(total(pay))}${pay.length ? ` (${formas(pay)})` : ""}.`, `Por serviço: ${conta(val, (x) => x.service_name)}.`];
  if (!nome) T.push(`Quem mais veio: ${conta(val, nomeAp)}.`);
  if (meses.length > 1) T.push("Por mês: " + meses.map((m) => `${m}: ${val.filter(noMes(m, "starts_at")).length} atendimentos, recebido ${brl(total(pay.filter(noMes(m, "paid_at"))))}`).join("; ") + ".");
  T.push("Mais recentes primeiro:", ...ap.slice(0, 50).map((x) => `- ${dKey(new Date(x.starts_at))} ${h2(x.starts_at)} ${nomeAp(x)}: ${x.service_name}, ${brl(Number(x.price))}, ${SIT[x.status]}${pg[x.id] ? ", pago " + brl(pg[x.id]) : ""}${x.notes ? `, obs.: "${String(x.notes).slice(0, 100)}"` : ""}`));
  return T.join("\n");
}
