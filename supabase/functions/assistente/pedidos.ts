// O que a Raquel MANDA fazer no painel. Aqui cada ordem é conferida com a agenda e o caixa (só leitura) e vira um pedido:
// "diga" é o que falta perguntar ou o resumo para ela aceitar; "x" é o que o aplicativo grava depois do sim dela.
import { acha, addDays, type Args, asH, brl, cap, crase, type Dados, diaF, diaOk, dinF, dKey, durF, fHora, fon, hm, horaF, ini0, type L, lista, meioDia, minDia, nomeAp, nrm, ocupa, PM, porNome, WD, wdOf } from "./comum.ts";

export type Pd = { tipo: string; a: Args; x: Args; falta: string[]; pronto: boolean; aviso: string; diga: string; cartao: string[]; botao: string };
const novoPd = (tipo: string, a: Args, botao: string): Pd => ({ tipo, a, x: {}, falta: [], pronto: false, aviso: "", diga: "", cartao: [], botao });
const fecha = (p: Pd, diga: string, ...falta: string[]) => { p.falta = [...new Set([...p.falta, ...falta])]; p.pronto = !p.falta.length; p.diga = diga; return p; };
const txt = (x: unknown, n = 60) => (typeof x === "string" ? x.trim().slice(0, n) : "");
const din = (x: unknown) => { const n = Math.round(Number(x) * 100) / 100; return n > 0 && n < 100000 ? n : 0; };
const atencao = (p: Pd) => (p.aviso ? `Atenção: ${p.aviso}. ` : "");
const CARD = (k: string, h?: string) => `${cap(WD[wdOf(k)])}, ${k.slice(8)}/${k.slice(5, 7)}${h ? " às " + h : ""}`;
const falaAp = (d: Dados, x: L, nome = true) => { const s = new Date(x.starts_at); return `${nome ? nomeAp(x) + ", " : ""}${diaF(d, dKey(s))}, ${asH(minDia(s))}`; };

// ---------- dia, hora e agenda ----------
function futuro(d: Dados, k: string) { // "dia cinco" que já passou é o do mês que vem
  if (!k || k >= d.hoje) return k; const [y, m, dd] = k.split("-").map(Number);
  for (let i = 1; i < 14; i++) { const x = new Date(Date.UTC(y, m - 1 + i, dd, 12)); if (x.getUTCDate() === dd && dKey(x) >= d.hoje) return dKey(x); } return k;
}
const abre = (d: Dados, k: string) => { const h = d.oh.find((x) => x.weekday === wdOf(k)); return h && h.open_min != null ? h as { open_min: number; close_min: number } : null; };
const tarde = (m: number | null) => (m != null && m >= 60 && m < 420 ? m + 720 : m); // para fechar a agenda, "das duas às quatro" é de tarde
const minDe = (h: unknown) => { const m = String(h ?? "").match(/^\s*(\d{1,2})(?:\s*[:hH]\s*(\d{2})?)?/); return m && +m[1] <= 24 && +(m[2] || 0) < 60 ? +m[1] * 60 + +(m[2] || 0) : null; };
function horaCerta(d: Dados, h: unknown, k: string) { // "às duas" pode vir como 02:00: antes de abrir vira a tarde
  let t = minDe(h); if (t == null || t >= 1440) return null; const hs = d.oh.filter((x) => x.open_min != null), f = (k && abre(d, k)) || { open_min: Math.min(...hs.map((x) => x.open_min), 1440), close_min: Math.max(...hs.map((x) => x.close_min), 0) };
  if (t < f.open_min && t + 720 <= f.close_min + 60) t += 720; return t;
}
// confere um dia: horários livres, choque com cliente e avisos (bloqueio, fechado, fora do horário, já passou)
async function confere(d: Dados, k: string, t: number | null, dur: number, pro: string, menos = "") {
  const { ap, bl } = await d.doDia(k), h = abre(d, k), agoraM = minDia(d.agora), aps = ap.filter((x) => !menos || x.id !== menos), livres: number[] = [];
  const clip = (x: L) => { const a = new Date(x.starts_at), b = new Date(x.ends_at); return { x, a: dKey(a) < k ? 0 : minDia(a), b: dKey(b) > k ? 1440 : minDia(b) }; };
  const oc = aps.filter((x) => !x.professional_id || x.professional_id === pro).map(clip).sort((x, y) => x.a - y.a), fe = bl.filter((x) => !x.professional_id || x.professional_id === pro).map(clip);
  if (h) for (let m = h.open_min; m <= h.close_min; m += 15) if (!(k === d.hoje && m < agoraM) && ![...oc, ...fe].some((x) => m < x.b && m + dur > x.a)) livres.push(m);
  let choque = "", aviso = "", sem = false;
  if (t != null) {
    const c = oc.find((x) => t < x.b && t + dur > x.a);
    if (c) {
      const op = [livres.filter((x) => x < t).pop(), livres.find((x) => x > t)].filter((x) => x != null) as number[]; sem = !op.length;
      choque = (t >= c.a ? `${cap(diaF(d, k))}, ${asH(t)}, já tem ${nomeAp(c.x)}, até ${asH(c.b)}. ` : `${cap(diaF(d, k))}, ${asH(t)}, não cabe: esse atendimento leva ${durF(dur)}, e ${asH(c.a)} já tem ${nomeAp(c.x)}. `) +
        (op.length ? `${op.length > 1 ? "Os horários livres mais perto são" : "O horário livre mais perto é"} ${op.map((x) => asH(x)).join(" e ")}. Qual você quer?` : "Nesse dia não tem mais horário livre para esse atendimento. Quer outro dia?");
    } else {
      const f = fe.find((x) => t < x.b && t + dur > x.a);
      aviso = f ? `esse horário está bloqueado${f.x.reason ? ", " + f.x.reason : ""}` : !h ? `${WD[wdOf(k)]} o estúdio não abre` : t < h.open_min || t > h.close_min ? "esse horário é fora do funcionamento" : k === d.hoje && t < agoraM - 5 ? "esse horário já passou" : "";
    }
  }
  const fx: [number, number][] = []; for (const m of livres) { const u = fx[fx.length - 1]; if (u && m - u[1] === 15) u[1] = m; else fx.push([m, m]); }
  const tem = fx.length ? `Tem livre ${fx.slice(0, 3).map(([x, y]) => (x === y ? asH(x) : `${crase(x, "de")}${horaF(x, x < 720 && y >= 720)} ${asH(y)}`)).join(" e ")}.` : "Esse dia não tem horário livre.";
  return { aps, choque, aviso, sem, tem };
}

// ---------- agendar ----------
async function agendar(d: Dados, a: Args, antes: string[]): Promise<Pd> {
  const p = novoPd("agendar", a, "Confirmar"); let nome = txt(a.cliente), cli: string | null = null, tel = "", qual: L[] = [], iguais = 0;
  if (nome && nome === nome.toLowerCase()) nome = nome.replace(/(^|\s)\S/g, (x) => x.toUpperCase());
  if (nome && a.sem_cadastro !== true) {
    let m = acha(nome, d.cl); if (m.length > 1 && new Set(m.map((x) => fon(x.name))).size === 1) { iguais = m.length; m = m.slice(0, 1); }
    if (m.length === 1) { cli = m[0].id; nome = m[0].name; } else qual = m.slice(0, 4);
  }
  if (!cli && nome.includes(" ")) { const t = [...new Set(d.ap.filter((x) => !x.client_id && x.guest_phone && fon(x.guest_name) === fon(nome)).map((x) => x.guest_phone))]; if (t.length === 1) tel = String(t[0]); }
  const sv = porNome(d.sv, a.servico), ad = (Array.isArray(a.adicionais) ? a.adicionais : []).map((x) => porNome(d.ad, x)).filter((x, i, l) => x && nrm(x.name) !== nrm(sv?.name) && l.indexOf(x) === i);
  const min = (sv?.minutes || 0) + ad.reduce((t, x) => t + x.minutes, 0), preco = Number(sv?.price || 0) + ad.reduce((t, x) => t + Number(x.price), 0), pro = d.pr[0]?.id || "", obs = txt(a.observacao, 500);
  let dia = futuro(d, diaOk(a.dia) || ""); const t = horaCerta(d, a.hora, dia);
  if (t != null && !dia && antes.includes("dia") && abre(d, d.hoje) && t > minDia(d.agora)) dia = d.hoje; // já perguntou o dia e ela não disse: propõe hoje
  p.a = { cliente: nome, servico: sv?.name || "", adicionais: ad.map((x) => x.name), dia, hora: t == null ? "" : hm(t), observacao: obs, ...(a.sem_cadastro === true ? { sem_cadastro: true } : {}) };
  if (dia > addDays(d.hoje, 364)) { p.a.dia = ""; return fecha(p, "Só dá para marcar até um ano para a frente. Para que dia?", "dia"); }
  if (!nome) p.falta.push("nome"); if (qual.length) p.falta.push("qual"); if (!sv) p.falta.push("servico"); if (!dia) p.falta.push("dia"); if (t == null) p.falta.push("hora");
  const c = dia ? await confere(d, dia, t, min || 30, pro) : null, choque = c?.choque || "";
  if (c && choque) { p.a.hora = ""; p.falta.push("hora"); if (c.sem) { p.a.dia = ""; p.falta.push("dia"); } } else if (c && t != null) {
    const outro = c.aps.find((x) => (cli ? x.client_id === cli : nome && !x.client_id && fon(x.guest_name) === fon(nome)));
    p.aviso = c.aviso || (outro ? `${nome.split(" ")[0]} já tem horário nesse dia, ${asH(minDia(new Date(outro.starts_at)))}` : iguais ? `tem ${iguais} cadastros com esse nome` : "");
  }
  p.x = { cli, nome, tel, serv: sv?.id || "", adic: ad.map((x) => x.id), pro, dia: p.a.dia, hora: p.a.hora, obs };
  p.cartao = ["AGENDAR", nome && nome + (cli ? " (com cadastro)" : " (sem cadastro)"), sv && `${[sv, ...ad].map((x) => x.name).join(" + ")} · ${brl(preco)} · ${durF(min)}`, p.a.dia && CARD(p.a.dia, p.a.hora), obs && "Obs.: " + obs].filter(Boolean) as string[];
  if (qual.length) return fecha(p, `Tem mais de uma ${nome}: ${lista(qual.map((x) => x.name))}. Qual delas?`);
  if (choque) return fecha(p, choque);
  if (p.falta.length === 1 && p.falta[0] === "hora" && c) return fecha(p, "Que horas? " + c.tem);
  const Q: Record<string, string> = { nome: "o nome da cliente", servico: "o serviço", dia: "o dia", hora: "a hora" };
  if (p.falta.length) return fecha(p, p.falta.length === 1 ? ({ nome: "Qual o nome da cliente?", servico: "Qual serviço vai ser?", dia: "Para que dia?" } as Record<string, string>)[p.falta[0]] : `Falta saber ${lista(p.falta.map((x) => Q[x]))}.`);
  return fecha(p, `${atencao(p)}${nome}, ${sv!.name.toLowerCase()}${ad.length ? " com " + lista(ad.map((x) => x.name.toLowerCase())) : ""}, ${diaF(d, dia)}, ${asH(t!)}${obs ? `, com a observação: ${obs}` : ""}. ${p.aviso ? "Marco mesmo assim?" : "Posso confirmar?"}`);
}

// ---------- achar um horário que já está na agenda ----------
async function horarios(d: Dados, a: Args, serve: (x: L) => boolean, quando: "futuro" | "recente" | "todos"): Promise<{ l: L[]; diz: string }> {
  const nome = txt(a.cliente), dia = diaOk(a.dia) || "", t = horaCerta(d, a.hora, dia); let base = d.ap;
  if (!nome && !dia && t == null) return { l: [], diz: "De qual cliente?" };
  const filtra = () => {
    const ok = base.filter((x) => serve(x) && (!dia || dKey(new Date(x.starts_at)) === dia)); let l = nome ? acha(nome, ok, nomeAp) : ok;
    if (t != null) { const m = l.filter((x) => minDia(new Date(x.starts_at)) === t); if (m.length || !nome) l = m; }
    if (!dia && quando === "futuro") l = l.filter((x) => new Date(x.ends_at) > d.agora);
    if (!dia && quando === "recente") { const h = l.filter((x) => dKey(new Date(x.starts_at)) <= d.hoje); l = h.length ? [h[h.length - 1]] : l.slice(0, 1); }
    return l;
  };
  if (dia && (dia < addDays(d.hoje, -7) || dia >= addDays(d.fim, -1))) base = (await d.busca(dia, dia)).ap.slice().reverse();
  let l = filtra(); if (!l.length && nome && !dia && quando === "futuro") { base = (await d.busca(d.fim, addDays(d.hoje, 365))).ap.slice().reverse(); l = filtra(); }
  if (l.length) return { l, diz: "" };
  const outros = nome ? acha(nome, d.ap.filter((x) => serve(x) && (quando !== "futuro" || new Date(x.ends_at) > d.agora)), nomeAp) : [];
  return { l, diz: `Não achei ${nome ? nome + " na agenda" : "nenhuma cliente"}${dia ? " de " + diaF(d, dia).replace(/^amanhã.*/, "amanhã") : ""}.${outros.length ? ` Mas ${nomeAp(outros[0])} tem ${lista(outros.slice(0, 3).map((x) => falaAp(d, x, false)))}. É esse?` : " Pode me dizer o nome ou o dia certo?"}` };
}
// ---------- cancelar, remarcar, trocar serviço, faltou, concluir, voltar ----------
const MUDA = ["cancelar", "remarcar", "faltou", "concluir", "voltar"];
async function mudar(d: Dados, a: Args): Promise<Pd> {
  const o: string = MUDA.includes(a.o_que) ? a.o_que : "remarcar", p = novoPd("mudar", { ...a, o_que: o }, ({ cancelar: "Sim, cancelar", remarcar: "Sim, mudar" } as Record<string, string>)[o] || "Confirmar");
  const { l, diz } = await horarios(d, a, o === "voltar" ? (x) => ["cancelled", "no_show"].includes(x.status) || (x.status === "done" && !ocupa(d.agora)(x)) : ocupa(d.agora), o === "faltou" || o === "concluir" ? "recente" : o === "voltar" ? "todos" : "futuro");
  if (!l.length) return fecha(p, diz, "qual");
  if (l.length > 1) { const uma = new Set(l.map(nomeAp)).size === 1; return fecha(p, uma ? `${nomeAp(l[0])} tem ${l.length} horários: ${lista(l.slice(0, 4).map((x) => falaAp(d, x, false)))}. Qual deles?` : `Tem mais de uma: ${lista(l.slice(0, 4).map((x) => falaAp(d, x)))}. Faço uma de cada vez: qual delas?`, "qual"); }
  const x = l[0], s = new Date(x.starts_at), e = new Date(x.ends_at), k0 = dKey(s), t0 = minDia(s), dur0 = Math.round((+e - +s) / 60000), nome = nomeAp(x), ja = x.service_name.toLowerCase();
  p.a = { ...p.a, cliente: nome, dia: k0, hora: hm(t0) }; p.x = { id: x.id, st: x.status, o_que: o, dia: k0, nome, tem: !!(x.profiles?.phone || x.guest_phone) }; p.cartao = [nome, `${x.service_name} · ${brl(Number(x.price))}`, CARD(k0, hm(t0))];
  if (o === "cancelar") { p.x.row = { status: "cancelled" }; p.cartao.unshift("CANCELAR HORÁRIO"); if (x.status === "done") p.aviso = "já está pago, e o dinheiro continua lançado no caixa"; return fecha(p, `${atencao(p)}Cancelo ${falaAp(d, x)}, ${ja}?`); }
  if (o === "faltou") { p.x.row = { status: "no_show" }; p.cartao.unshift("MARCAR FALTA"); if (s > d.agora) p.aviso = "esse horário ainda não chegou"; return fecha(p, `${atencao(p)}Marco falta para ${falaAp(d, x)}?`); }
  if (o === "concluir") { p.x.row = { status: "done" }; p.cartao.unshift("MARCAR COMO CONCLUÍDO"); if (s > d.agora) p.aviso = "esse horário ainda não chegou"; return fecha(p, `${atencao(p)}Marco como concluído o atendimento de ${falaAp(d, x)}?`); }
  if (o === "voltar") {
    p.x.row = { status: "booked" }; p.cartao.unshift("VOLTAR PARA AGENDADO"); const c = await confere(d, k0, t0, dur0, x.professional_id, x.id);
    if (c.choque) return fecha(p, `Não dá para voltar: ${c.choque.split(". ")[0]}.`, "qual"); return fecha(p, `Volto para agendado o horário de ${falaAp(d, x)}?`);
  }
  // remarcar: dia, hora e/ou serviço
  const nd = futuro(d, diaOk(a.novo_dia) || ""), nt = horaCerta(d, a.nova_hora, nd || k0), sv = porNome(d.sv, a.novo_servico), troca = sv && sv.id !== x.service_id ? sv : null; p.cartao.unshift("MUDAR HORÁRIO");
  Object.assign(p.a, { novo_dia: nd, nova_hora: nt == null ? "" : hm(nt), novo_servico: troca?.name || "" });
  if (!nd && nt == null && !troca) return fecha(p, `${nome} está ${diaF(d, k0)}, ${asH(t0)}. Mudar para que dia e que hora?`, "novo");
  const ad = d.adT.filter((y) => (x.addon_ids || []).includes(y.id)), k = nd || k0, t = nt ?? t0, dur = troca ? troca.minutes + ad.reduce((n, y) => n + y.minutes, 0) : dur0, c = await confere(d, k, t, dur, x.professional_id, x.id);
  if (c.choque) { p.a.nova_hora = ""; p.a.novo_dia = c.sem ? "" : k; return fecha(p, c.choque, "novo"); }
  if (k === k0 && t === t0 && !troca) return fecha(p, `${nome} já está nesse horário. Mudar para quando?`, "novo");
  const ini = new Date(`${k}T${hm(t)}:00-03:00`); p.aviso = k === k0 && t === t0 ? "" : c.aviso;
  p.x.row = { starts_at: ini.toISOString(), ends_at: new Date(+ini + dur * 60000).toISOString(), ...(k === k0 && t === t0 ? {} : { confirmed: false, reminder_sent_at: null, auto_reminder_sent_at: null }), ...(troca ? { service_id: troca.id, service_name: troca.name, price: Number(troca.price) + ad.reduce((n, y) => n + Number(y.price), 0) } : {}) };
  p.x.dia = k; if (k !== k0 || t !== t0) { p.cartao[p.cartao.length - 1] = "De " + CARD(k0, hm(t0)); p.cartao.push("Para " + CARD(k, hm(t))); } if (troca) p.cartao.push(`Serviço: ${troca.name} · ${brl(p.x.row.price)}`);
  const anda = k !== k0 || t !== t0 ? `Passo ${nome} de ${diaF(d, k0)}, ${asH(t0)}, para ${k === k0 ? "" : diaF(d, k) + ", "}${asH(t).replace(/^às /, k === k0 ? "as " : "às ").replace(/^à /, k === k0 ? "a " : "à ")}` : "", outro = troca ? `${anda ? "e troco" : "Troco"} o serviço${anda ? "" : ` de ${nome}, ${falaAp(d, x, false)},`} de ${ja} para ${troca.name.toLowerCase()}, que fica ${dinF(p.x.row.price)}` : "";
  return fecha(p, `${atencao(p)}${[anda, outro].filter(Boolean).join(", ")}${p.aviso ? ", mesmo assim?" : "?"}`);
}

// ---------- pagamentos ----------
async function receber(d: Dados, a: Args): Promise<Pd> {
  const p = novoPd("receber", a, "Confirmar"), nome = txt(a.cliente), dia = diaOk(a.dia) || "", desc = txt(a.descricao, 200); let ap: L = null;
  let ls: { v: number; f: string; c?: boolean }[] = (Array.isArray(a.pagamentos) ? a.pagamentos : []).slice(0, 4).map((x: L) => ({ v: x?.calculado ? 0 : din(x?.valor), f: PM[nrm(x?.forma)] ? nrm(x.forma) : "" })).filter((x: L) => x.v || x.f);
  if (nome) {
    let l = d.ap, pay = d.pay; if (dia && dia < addDays(d.hoje, -7)) ({ ap: l, pay } = await d.busca(dia, d.hoje));
    const pago = (id: string) => pay.filter((y) => y.appointment_id === id).reduce((s, y) => s + Number(y.amount), 0), dd = (x: L) => dKey(new Date(x.starts_at));
    const m = acha(nome, l.filter((x) => ["booked", "done"].includes(x.status) && (!dia || dd(x) === dia)), nomeAp), falta = m.filter((x) => pago(x.id) < Number(x.price) - .001);
    ap = falta.find((x) => dd(x) === d.hoje) || falta.filter((x) => dd(x) < d.hoje).pop() || falta.find((x) => dd(x) > d.hoje) || null;
    if (ap && !dia && new Set(falta.map(nomeAp)).size > 1 && falta.filter((x) => dd(x) === dd(ap)).length > 1) return fecha(p, `Tem mais de uma: ${lista(falta.slice(0, 4).map((x) => falaAp(d, x)))}. De qual delas?`, "qual");
    if (!ap && m.length && !desc) return fecha(p, `${nomeAp(m[0])} já está com tudo pago. Se for outra coisa, me diz do que é.`, "qual");
    if (ap) ap = { ...ap, resta: Math.max(0, Number(ap.price) - pago(ap.id)) };
  }
  if (ap && !ls.length) ls = [{ v: 0, f: "" }];
  const sem = ls.filter((x) => !x.v); if (ap && sem.length) { const r = Math.max(0, ap.resta - ls.reduce((s, x) => s + x.v, 0)), q = Math.floor(r / sem.length * 100) / 100; sem.forEach((x, i) => { x.c = true; x.v = i ? q : Math.round((r - q * (sem.length - 1)) * 100) / 100; }); } // "metade no Pix e metade no dinheiro"
  const semV = !ls.length || ls.some((x) => !x.v), semF = !ls.length || ls.some((x) => !x.f), tot = ls.reduce((s, x) => s + x.v, 0), quem = ap ? nomeAp(ap) : nome;
  p.a = { cliente: quem, dia, descricao: desc, pagamentos: ls.map((x) => ({ valor: x.v, forma: x.f, ...(x.c ? { calculado: true } : {}) })) }; // calculado = o preço do atendimento, que ela não disse
  p.cartao = ["RECEBER PAGAMENTO", quem || desc || "Pagamento avulso", ap && `${ap.service_name} · ${brl(Number(ap.price))} · ${CARD(dKey(new Date(ap.starts_at)), fHora.format(new Date(ap.starts_at)))}`, ...ls.filter((x) => x.v).map((x) => brl(x.v) + (x.f ? " · " + PM[x.f] : ""))].filter(Boolean) as string[];
  if (semV) return fecha(p, `Quanto foi${quem ? " de " + quem : ""}${semF ? ", e foi em Pix, crédito, débito ou dinheiro" : ""}?`, "valor");
  if (semF) return fecha(p, `${quem ? quem + ", " : ""}${dinF(tot)}. Foi em Pix, crédito, débito ou dinheiro?`, "forma");
  const futuroAp = ap && new Date(ap.starts_at) > d.agora, k = ap && !futuroAp ? dKey(new Date(ap.starts_at)) : !ap && dia && dia <= d.hoje ? dia : d.hoje;
  if (ap && tot > ap.resta + .001) p.aviso = `é mais do que falta pagar, que é ${dinF(ap.resta)}`; else if (futuroAp) p.aviso = "o atendimento ainda não aconteceu, então continua agendado, já com o pagamento"; else if (nome && !ap) p.aviso = `não achei ${nome} na agenda, então entra como pagamento avulso`;
  p.x = { linhas: ls.map((x) => ({ appointment_id: ap?.id || null, client_id: ap?.client_id || null, amount: x.v, method: x.f, description: ap ? "" : [nome, desc].filter(Boolean).join(": ").slice(0, 200) })), quando: k === d.hoje ? "" : ap ? ap.starts_at : `${k}T12:00:00-03:00`, conclui: ap?.status === "booked" && !futuroAp ? ap.id : null, dia: k };
  return fecha(p, `${atencao(p)}Lanço ${lista(ls.map((x) => `${dinF(x.v)} ${x.f === "dinheiro" ? "em dinheiro" : "no " + PM[x.f].toLowerCase()}`))}${ap ? " de " + quem : p.x.linhas[0].description ? ", " + p.x.linhas[0].description : ""}${k === d.hoje ? "" : ", " + (ap ? "do atendimento de " : "") + diaF(d, k)}?`);
}
async function apagarPagamento(d: Dados, a: Args): Promise<Pd> {
  const p = novoPd("apagar_pagamento", a, "Sim, excluir"), nome = txt(a.cliente), dia = diaOk(a.dia) || "", v = din(a.valor); let pay = d.pay, aps = d.ap;
  if (dia && dia < dKey(new Date(pay[pay.length - 1]?.paid_at || d.agora))) ({ ap: aps, pay } = await d.busca(dia, dia));
  const quem = (y: L) => { const x = aps.find((z) => z.id === y.appointment_id) || d.hist.find((z) => z.id === y.appointment_id); return x ? nomeAp(x) : d.cl.find((c) => c.id === y.client_id)?.name || y.description || "pagamento avulso"; };
  let l = pay.filter((y) => (!dia || dKey(new Date(y.paid_at)) === dia) && (!v || Math.abs(Number(y.amount) - v) < .01)); if (nome) l = acha(nome, l, quem);
  const um = (y: L) => `${dinF(Number(y.amount))} ${y.method === "dinheiro" ? "em dinheiro" : "no " + PM[y.method].toLowerCase()}, ${quem(y)}, ${diaF(d, dKey(new Date(y.paid_at)))}`;
  if (!l.length) return fecha(p, `Não achei esse pagamento.${pay.length ? ` O último lançado foi ${um(pay[0])}.` : ""} Qual você quer apagar?`, "qual");
  if (!nome && !dia && !v) l = l.slice(0, 1); // "apaga o último pagamento"
  if (l.length > 1) return fecha(p, `Tem ${l.length}: ${lista(l.slice(0, 4).map(um))}. Qual deles?`, "qual");
  if (l[0].source === "mercadopago") return fecha(p, "Esse foi pago online pelo Mercado Pago, e esses não dá para apagar pelo painel. É outro?", "qual");
  p.x = { id: l[0].id, dia: dKey(new Date(l[0].paid_at)) }; p.cartao = ["EXCLUIR PAGAMENTO", `${brl(Number(l[0].amount))} · ${PM[l[0].method]}`, quem(l[0]), CARD(p.x.dia)];
  return fecha(p, `Excluo o pagamento de ${um(l[0])}? O valor sai do caixa.`);
}

// ---------- fechar e abrir a agenda ----------
function bloquear(d: Dados, a: Args): Pd {
  const p = novoPd("bloquear", a, "Bloquear"), k = futuro(d, diaOk(a.dia) || ""), z = futuro(d, diaOk(a.ate_dia) || "") || k, ini = tarde(minDe(a.inicio)), fi = tarde(minDe(a.fim)), mot = txt(a.motivo, 120);
  p.a = { ...a, dia: k, ate_dia: z === k ? "" : z }; if (!k) return fecha(p, "Qual dia é para bloquear?", "dia");
  const n = Math.round((+meioDia(z) - +meioDia(k)) / 864e5) + 1; if (n < 1 || n > 92) { p.a.ate_dia = ""; return fecha(p, n < 1 ? "O último dia ficou antes do primeiro. Até que dia?" : "Dá para bloquear no máximo três meses de uma vez. Até que dia?", "dia"); }
  const todo = ini == null && fi == null, i = ini ?? 0, f = fi ?? 1440; if (!todo && f <= i) { p.a.fim = ""; return fecha(p, `A partir ${crase(i, "de")}${horaF(i)}, e até que horas?`, "hora"); }
  const em = (x: string, m: number) => (m >= 1440 ? ini0(addDays(x, 1)) : `${x}T${hm(m)}:00-03:00`), rows = todo ? [{ starts_at: ini0(k), ends_at: ini0(addDays(z, 1)) }] : Array.from({ length: n }, (_, j) => ({ starts_at: em(addDays(k, j), i), ends_at: em(addDays(k, j), f) }));
  const dias = n === 1 ? diaF(d, k) : `de ${diaF(d, k)} até ${diaF(d, z)}`, per = todo ? "o dia inteiro" : ini == null ? `até ${asH(f)}` : f >= 1440 ? `a partir ${crase(i, "de")}${horaF(i)}` : `${crase(i, "de")}${horaF(i)} ${asH(f)}`;
  if (rows.every((r) => d.bl.some((b) => new Date(b.starts_at) <= new Date(r.starts_at) && new Date(b.ends_at) >= new Date(r.ends_at)))) { p.a = {}; return fecha(p, `${cap(dias)}, ${per}, já está bloqueado. Quer bloquear outro dia?`, "dia"); }
  const marc = d.ap.filter((x) => x.status === "booked" && new Date(x.ends_at) > d.agora && rows.some((r) => new Date(x.starts_at) < new Date(r.ends_at) && new Date(x.ends_at) > new Date(r.starts_at)));
  if (marc.length) { const q = [...new Set(marc.map(nomeAp))]; p.aviso = `${lista(q.slice(0, 4))} já ${q.length > 1 ? "estão marcadas nesse período e continuam valendo" : "está na agenda nesse período e continua valendo"}`; }
  p.x = { rows: rows.map((r) => ({ ...r, professional_id: null, reason: mot })), dia: k }; p.cartao = ["BLOQUEAR AGENDA", n === 1 ? CARD(k) : `De ${CARD(k)} até ${CARD(z)}`, todo ? "Dia inteiro" : `Das ${hm(i)} às ${f >= 1440 ? "24:00" : hm(f)}`, mot && "Motivo: " + mot].filter(Boolean) as string[];
  return fecha(p, `${atencao(p)}Bloqueio ${dias}, ${per}${mot ? ", com o motivo " + mot : ""}${p.aviso ? ", mesmo assim?" : "?"}`);
}
async function desbloquear(d: Dados, a: Args): Promise<Pd> {
  const p = novoPd("desbloquear", a, "Desbloquear"), k = futuro(d, diaOk(a.dia) || ""), z = futuro(d, diaOk(a.ate_dia) || "") || k, t = tarde(minDe(a.inicio)); p.a = { ...a, dia: k };
  const todos = () => lista([...new Set(d.bl.slice(0, 5).map((b) => { const x = dKey(new Date(b.starts_at)), y = dKey(new Date(+new Date(b.ends_at) - 1)); return x === y ? diaF(d, x) : `de ${diaF(d, x)} até ${diaF(d, y)}`; }))]);
  if (!k) return fecha(p, d.bl.length ? `Qual você quer liberar? Está bloqueado ${todos()}.` : "Não tem nenhum bloqueio marcado.", "dia");
  let l = [...d.bl, ...(k >= addDays(d.fim, -1) ? (await d.doDia(k)).bl : [])].filter((b, i, v) => v.findIndex((y) => y.id === b.id) === i && new Date(b.starts_at) < new Date(ini0(addDays(z, 1))) && new Date(b.ends_at) > new Date(ini0(k)));
  if (t != null) { const q = new Date(`${k}T${hm(Math.min(t, 1439))}:00-03:00`), m = l.filter((b) => new Date(b.starts_at) <= q && new Date(b.ends_at) > q); if (m.length) l = m; }
  if (!l.length) { p.a = {}; return fecha(p, `${cap(diaF(d, k))} não tem bloqueio.${d.bl.length ? ` Está bloqueado ${todos()}. Quer liberar algum?` : ""}`, "dia"); }
  // bloqueio de vários dias: libera só o que ela pediu e guarda o resto
  const A = new Date(ini0(k)), Z = new Date(ini0(addDays(z, 1))), rep: L[] = [];
  for (const b of l) { const r = { professional_id: b.professional_id ?? null, reason: b.reason || "" }; if (new Date(b.starts_at) < A) rep.push({ ...r, starts_at: b.starts_at, ends_at: A.toISOString() }); if (new Date(b.ends_at) > Z) rep.push({ ...r, starts_at: Z.toISOString(), ends_at: b.ends_at }); }
  const q = lista([...new Set(l.map((b) => { const s = new Date(b.starts_at), e = new Date(b.ends_at), i = s < A ? 0 : minDia(s), f = e > Z || dKey(e) !== dKey(s) ? 1440 : minDia(e); return i === 0 && f >= 1440 ? "o dia inteiro" : `${crase(i, "de")}${horaF(i)} ${asH(f)}`; }))]), qd = z === k ? diaF(d, k) : `de ${diaF(d, k)} até ${diaF(d, z)}`;
  p.x = { ids: l.map((b) => b.id), repor: rep, dia: k }; p.cartao = ["DESBLOQUEAR", z === k ? CARD(k) : `De ${CARD(k)} até ${CARD(z)}`, cap(q), ...(rep.length ? ["O resto desse bloqueio continua fechado"] : [])];
  return fecha(p, `Libero ${qd}, ${q}?${rep.length ? " O resto desse bloqueio continua fechado." : ""}`);
}

// ---------- aviso para todas e WhatsApp de uma ----------
function aviso(a: Args): Pd {
  const p = novoPd("aviso", a, "Enviar para todas"), body = txt(a.mensagem, 300), title = txt(a.titulo) || "Raquel Nails"; p.x = { title, body }; p.cartao = ["AVISO PARA TODAS AS CLIENTES", body];
  return body.length < 3 ? fecha(p, "O que é para avisar às clientes?", "mensagem") : fecha(p, `O aviso ficou assim: "${body}" Mando para todas as clientes?`);
}
function whatsapp(d: Dados, a: Args): Pd {
  const p = novoPd("whatsapp", a, "Abrir WhatsApp"), nome = txt(a.cliente), texto = txt(a.mensagem, 600); if (!nome) return fecha(p, "Para qual cliente?", "qual");
  const l = new Map<string, string>(), so = (x: string) => x.replace(/\D/g, "").slice(-8), dois = new Set<string>(); for (const c of acha(nome, d.cl)) if (c.phone) { if (l.has(c.name) && so(l.get(c.name)!) !== so(c.phone)) dois.add(c.name); l.set(c.name, c.phone); } for (const x of acha(nome, d.ap.filter((y) => !y.client_id), nomeAp)) if (x.guest_phone && !l.has(nomeAp(x))) l.set(nomeAp(x), x.guest_phone);
  if (!l.size) return fecha(p, `Não tenho o telefone de ${nome}.`, "qual"); if (l.size > 1) return fecha(p, `Tem mais de uma: ${lista([...l.keys()].slice(0, 4))}. Qual delas?`, "qual");
  const [n, tel] = [...l][0]; if (dois.has(n)) return fecha(p, `Tem dois cadastros com o nome ${n}, com telefones diferentes, e eu não sei qual é o certo. Abre a ficha dela em Clientes e chama por lá, ou me diz outra cliente.`, "qual"); p.a.cliente = n; p.x = { nome: n, tel, texto }; p.cartao = ["WHATSAPP PARA " + n.toUpperCase(), texto || "Sem mensagem pronta"];
  return fecha(p, `A mensagem para ${n} está pronta na tela. É só tocar no botão Abrir WhatsApp e enviar.`);
}

// ---------- serviços e adicionais ----------
function servico(d: Dados, a: Args): Pd {
  const o: string = ["mudar", "criar", "apagar", "esconder", "mostrar"].includes(a.o_que) ? a.o_que : "mudar", p = novoPd("servico", { ...a, o_que: o }, o === "apagar" ? "Sim, apagar" : "Salvar"), preco = din(a.preco), min = Number(a.minutos) > 0 ? Math.round(Number(a.minutos)) : 0, novo = txt(a.novo_nome), ad = a.adicional === true;
  if (min && (min < 5 || min > (ad ? 240 : 480))) { p.a.minutos = 0; return fecha(p, `O tempo precisa ficar entre 5 minutos e ${ad ? 4 : 8} horas. Quanto tempo leva?`, "tempo"); }
  if (o === "criar") {
    const n = novo || txt(a.servico), tab = ad ? "addons" : "services"; p.x = { o_que: o, tab, row: { name: n, price: preco, minutes: min } }; p.cartao = [ad ? "CRIAR ADICIONAL" : "CRIAR SERVIÇO", n, [preco && brl(preco), min && durF(min)].filter(Boolean).join(" · ")].filter(Boolean);
    const ja = n ? (ad ? d.adT : d.svT).find((x) => nrm(x.name) === nrm(n)) : null; if (ja) { p.a.novo_nome = p.a.servico = ""; return fecha(p, `Já existe ${ja.name}, por ${dinF(Number(ja.price))}. Qual vai ser o nome do novo?`, "nome"); }
    const f = [!n && "o nome", !preco && "o preço", !min && "quanto tempo leva"].filter(Boolean) as string[]; if (f.length) return fecha(p, `Falta saber ${lista(f)}${n ? ` de ${n}` : ""}.`, ...f);
    return fecha(p, `Crio ${ad ? "o adicional" : "o serviço"} ${n}, por ${dinF(preco)}, com ${durF(min)}?`);
  }
  const S = ad ? null : porNome(d.svT, a.servico), s = S || porNome(d.adT, a.servico) || porNome(d.svT, a.servico), eS = !!s && d.svT.includes(s);
  if (!s) { p.a.servico = ""; return fecha(p, `${txt(a.servico) ? `Não achei ${txt(a.servico)}. ` : ""}Qual serviço? Tem ${lista(d.svT.map((x) => x.name))}.`, "servico"); }
  const tp = eS ? "serviço" : "adicional", qual = `o ${tp} ${s.name}`; p.x = { o_que: o, tab: eS ? "services" : "addons", id: s.id, nome: s.name, row: {} }; p.cartao = [`${o === "apagar" ? "APAGAR" : "MUDAR"} ${eS ? "SERVIÇO" : "ADICIONAL"}`, s.name];
  if (o === "apagar") return fecha(p, `Apago ${qual}? Ele sai do site, e o que já foi agendado continua valendo.`);
  if (o === "esconder" || o === "mostrar") {
    const v = o === "mostrar"; if (!!s.active === v) return fecha(p, `${cap(qual)} já está ${v ? "aparecendo no" : "escondido do"} site. É outro?`, "servico");
    p.x.row = { active: v }; p.cartao.push(v ? "Volta a aparecer no site" : "Fica escondido do site"); return fecha(p, `${v ? "Coloco" : "Escondo"} ${qual} ${v ? "de volta no" : "do"} site?`);
  }
  const m: string[] = []; if (preco && preco !== Number(s.price)) { p.x.row.price = preco; m.push(`o preço de ${dinF(Number(s.price))} para ${dinF(preco)}`); p.cartao.push(`Preço: ${brl(Number(s.price))} → ${brl(preco)}`); }
  if (min && min !== s.minutes) { p.x.row.minutes = min; m.push(`o tempo de ${durF(s.minutes)} para ${durF(min)}`); p.cartao.push(`Tempo: ${durF(s.minutes)} → ${durF(min)}`); } if (novo && nrm(novo) !== nrm(s.name)) { p.x.row.name = novo; m.push(`o nome para ${novo}`); p.cartao.push(`Nome: ${novo}`); }
  if (!m.length) return fecha(p, `${cap(qual)} já custa ${dinF(Number(s.price))} e leva ${durF(s.minutes)}. O que é para mudar?`, "mudanca");
  return fecha(p, `Mudo ${lista(m)} n${qual}? O que já foi agendado não muda.`);
}

// ---------- as ordens que a IA pode dar ----------
const T = (description: string, x: Record<string, unknown> = {}) => ({ type: "STRING", description, ...x }), N = (description: string) => ({ type: "NUMBER", description });
const CLI = T("o nome como ela falou, sem completar o sobrenome por conta própria"), DIA = T("AAAA-MM-DD, só se ela disser o dia"), HORA = T('HH:MM em 24 horas ("às duas" = 14:00), só se ela disser');
export const ORDENS: Record<string, { tipo: string; nome: string; decl: (d: Dados) => { description: string; properties: Record<string, unknown> } }> = {
  agendar: { tipo: "agendar", nome: "agendar uma cliente", decl: (d) => ({
    description: "Marca um horário NOVO para uma cliente. Use quando ela mandar agendar, marcar, encaixar ou anotar alguém.",
    properties: { cliente: CLI, dia: DIA, hora: HORA, servico: T("só se ela disser. Mão e pé juntos é o serviço que tem os dois no nome", { enum: d.sv.map((x) => x.name) }), ...(d.ad.length ? { adicionais: { type: "ARRAY", items: { type: "STRING", enum: d.ad.map((x) => x.name) }, description: "só se ela pedir algo A MAIS junto com o serviço" } } : {}), observacao: T("recado para anotar no agendamento, só se ela pedir"), sem_cadastro: { type: "BOOLEAN", description: "true só se ela disser que é outra pessoa, cliente nova ou sem cadastro" } } }) },
  mudar_agendamento: { tipo: "mudar", nome: "mexer em um horário da agenda", decl: (d) => ({
    description: "Mexe em um horário que JÁ ESTÁ na agenda: cancelar ou desmarcar; remarcar (mudar o dia, a hora ou o serviço); faltou (a cliente não veio); concluir (já atendeu, sem lançar pagamento); voltar (desfazer cancelamento, falta ou concluído).",
    properties: { o_que: { type: "STRING", enum: MUDA }, cliente: CLI, dia: T("AAAA-MM-DD em que ela ESTÁ marcada hoje, só se for dito"), hora: T("HH:MM em que ela ESTÁ marcada hoje, só se for dito"), novo_dia: T("AAAA-MM-DD para onde vai"), nova_hora: T("HH:MM para onde vai"), novo_servico: T("só se for trocar o serviço", { enum: d.sv.map((x) => x.name) }) } }) },
  receber_pagamento: { tipo: "receber", nome: "lançar um pagamento", decl: () => ({
    description: "Lança um pagamento recebido, de uma cliente da agenda ou avulso (venda, cliente sem horário).",
    properties: { cliente: CLI, dia: T("AAAA-MM-DD do atendimento, só se ela disser"), pagamentos: { type: "ARRAY", description: "um item por forma de pagamento", items: { type: "OBJECT", properties: { valor: N("em reais, só se ela disser"), forma: { type: "STRING", enum: Object.keys(PM), description: "só se ela disser" } } } }, descricao: T("do que é, quando não for um atendimento da agenda") } }) },
  apagar_pagamento: { tipo: "apagar_pagamento", nome: "excluir um pagamento", decl: () => ({
    description: "Exclui um pagamento lançado errado. Chame sempre que ela mandar apagar ou excluir um pagamento. Se ela não disser qual, chame sem nenhum campo: vale o último lançado.", properties: { cliente: CLI, valor: N("em reais"), dia: T("AAAA-MM-DD em que foi lançado") } }) },
  bloquear_agenda: { tipo: "bloquear", nome: "bloquear a agenda", decl: () => ({
    description: "Fecha dia ou horário da agenda: folga, feriado, férias, médico, almoço. Sem início e fim, fecha o dia inteiro.",
    properties: { dia: DIA, ate_dia: T("AAAA-MM-DD do último dia, se forem vários"), inicio: T("HH:MM. Manhã = 00:00 às 12:00; tarde = 12:00 às 18:00; noite = 18:00 às 24:00"), fim: T("HH:MM"), motivo: T("curto; as clientes veem. Só se ela disser") } }) },
  desbloquear_agenda: { tipo: "desbloquear", nome: "desbloquear a agenda", decl: () => ({
    description: "Libera um dia ou horário que está bloqueado.", properties: { dia: DIA, ate_dia: T("AAAA-MM-DD do último dia, se forem vários"), inicio: T("HH:MM, se ela falar de um horário só") } }) },
  enviar_aviso: { tipo: "aviso", nome: "mandar um aviso", decl: () => ({
    description: "Manda um aviso para TODAS as clientes do aplicativo (notificação e mensagem no app).", properties: { mensagem: T("a mensagem pronta para as clientes, escrita por você com o que ela pediu, simpática e curta, no máximo 300 letras, sem começar com a palavra aviso") } }) },
  mandar_whatsapp: { tipo: "whatsapp", nome: "mandar WhatsApp", decl: () => ({
    description: "Prepara uma mensagem de WhatsApp para UMA cliente (confirmar, avisar que mudou, cobrar). Ela só toca no botão e envia.", properties: { cliente: CLI, mensagem: T("a mensagem pronta, escrita por você como se fosse a Raquel falando com a cliente") } }) },
  mudar_servico: { tipo: "servico", nome: "mudar um serviço", decl: () => ({
    description: "Muda preço, tempo ou nome de um serviço ou adicional; cria um novo; apaga; esconde ou mostra no site.",
    properties: { o_que: { type: "STRING", enum: ["mudar", "criar", "apagar", "esconder", "mostrar"] }, servico: T("nome do serviço ou adicional"), preco: N("preço novo em reais"), minutos: N("tempo novo em minutos"), novo_nome: T("nome novo"), adicional: { type: "BOOLEAN", description: "true se for um adicional" } } }) },
};
// como contar que já foi feito
export function feitoDe(p: Partial<Pd> | null | undefined) {
  const q = String(p?.x?.o_que || "");
  return ({ agendar: "marcou o horário na agenda", receber: "lançou o pagamento no caixa", apagar_pagamento: "excluiu o pagamento do caixa", bloquear: "bloqueou a agenda", desbloquear: "liberou a agenda", aviso: "enviou o aviso para todas as clientes", whatsapp: "deixou o WhatsApp pronto" } as Record<string, string>)[p?.tipo || ""] ||
    ({ cancelar: "cancelou o horário desta cliente, e ele ficou livre", remarcar: "mudou o agendamento", faltou: "marcou a falta", concluir: "marcou o atendimento como concluído", voltar: "voltou o horário para agendado", criar: "criou, e já aparece no site", apagar: "apagou do site", esconder: "escondeu do site", mostrar: "colocou de volta no site", mudar: "mudou, e já vale no site" } as Record<string, string>)[q] || "fez o que ela pediu";
}
export const ordemDo = (tipo: string) => Object.keys(ORDENS).find((k) => ORDENS[k].tipo === tipo) || "";

// ---------- juntar com o que ela já tinha dito ----------
const plano = (t: string) => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
// "cancela a Júlia", com o pedido da Maria na tela, é outro pedido. "Não, é a Júlia" é correção do mesmo.
const MANDOU: Record<string, RegExp> = { agendar: /\b(agend|marc|encaix|anot)/, mudar: /\b(cancel|desmarc|remarc|mud|pass|troc|falt|conclu)/, receber: /\b(receb|lanc|registr|pag)/, apagar_pagamento: /\b(apag|exclu|tir)/, bloquear: /\b(bloque|fech)/, desbloquear: /\b(liber|desbloque|abr)/, whatsapp: /\b(mand|envi|avis|zap|whats|escrev)/, servico: /\b(mud|cri|apag|escond|mostr|coloc|aument|baix|diminu)/ };
const SOBRE: Record<string, string> = { servico: "servico", bloquear: "dia", desbloquear: "dia" }; // de quem é cada pedido; o resto é da cliente
function mudouAlvo(tipo: string, ant: Args, n: Args) {
  const k = SOBRE[tipo] || "cliente", x = txt(ant[k]), y = txt(n[k]); if (!x || !y) return false; if (k === "dia") return x !== y; if (k === "servico") return fon(x) !== fon(y);
  const l = fon(x).split(" "); return !fon(y).split(" ").every((w) => l.includes(w));
}
// "fala" é o que ela disse agora
export async function pedido(d: Dados, ordem: string, n: Args, p0: Partial<Pd> | null, fala = ""): Promise<Pd> {
  const tipo = ORDENS[ordem].tipo, f = plano(fala); n = { ...(n || {}) };
  let junto = p0?.tipo === tipo && !!p0.a && typeof p0.a === "object"; const outro = junto && mudouAlvo(tipo, p0!.a!, n);
  // em agendar e serviço, só o nome trocado ("marca pra Júlia") ainda é o mesmo pedido
  const cheio = !["agendar", "servico"].includes(tipo) || /\b(tambem|agora|outra|mais)\b/.test(f) || ["dia", "hora", "servico", "preco", "minutos", "novo_nome"].some((k) => k !== SOBRE[tipo] && n[k]);
  if (outro && cheio && MANDOU[tipo]?.test(f) && !/^\W*(nao|quer dizer|alias|ops|opa|errei|corrig)/.test(f)) junto = false;
  const ant: Args = junto ? p0!.a! : {}, a: Args = { ...ant }, antes = junto && Array.isArray(p0!.falta) ? p0!.falta!.map(String) : [];
  if (outro && tipo === "mudar") { delete a.dia; delete a.hora; } // eram do horário da outra cliente
  if (outro && tipo === "whatsapp") delete a.mensagem;
  if (tipo === "mudar" && junto && (antes.includes("novo") || (p0!.pronto && ant.o_que === "remarcar")) && !outro) { // "sexta às três" de quem está remarcando é o horário novo
    if (n.dia && !n.novo_dia && n.dia !== ant.dia) n.novo_dia = n.dia; if (n.hora && !n.nova_hora && n.hora !== ant.hora) n.nova_hora = n.hora; delete n.dia; delete n.hora;
  }
  for (const [k, v] of Object.entries(n)) if (v !== "" && v != null && !(Array.isArray(v) && !v.length)) a[k] = v;
  if (junto && Array.isArray(n.adicionais) && !n.adicionais.length && /\b(sem|tira|tirar|retira|retirar|remove|so|somente)\b/.test(f)) a.adicionais = []; // "sem a francesinha"
  if (junto && txt(n.cliente) && n.sem_cadastro !== true) delete a.sem_cadastro;
  // "no Pix", depois de já ter dito o valor; "quarenta no Pix" troca tudo
  if (junto && Array.isArray(ant.pagamentos) && ant.pagamentos.length && Array.isArray(n.pagamentos) && n.pagamentos.length === 1) {
    const u = n.pagamentos[0] || {}, v = din(u.valor), fo = nrm(u.forma);
    a.pagamentos = v && ant.pagamentos.length > 1 ? [{ valor: v, forma: fo }] : ant.pagamentos.map((x: L) => ({ ...(v ? { valor: v } : { valor: x.valor, ...(x.calculado ? { calculado: true } : {}) }), forma: fo || x.forma }));
  }
  switch (tipo) {
    case "agendar": return await agendar(d, a, antes);
    case "mudar": return await mudar(d, a);
    case "receber": return await receber(d, a);
    case "apagar_pagamento": return await apagarPagamento(d, a);
    case "bloquear": return bloquear(d, a);
    case "desbloquear": return await desbloquear(d, a);
    case "aviso": return aviso(a);
    case "whatsapp": return whatsapp(d, a);
    default: return servico(d, a);
  }
}
