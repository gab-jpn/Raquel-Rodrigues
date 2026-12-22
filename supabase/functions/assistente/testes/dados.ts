// Agenda de mentira para testar a Rô sem encostar nos dados reais do estúdio. "Hoje" é terça, 22/12/2026, 9h10.
import type { Dados, L } from "../comum.ts";
const C = (id: string, name: string, phone = "") => ({ id, name, phone, created_at: "2026-12-05T10:00:00-03:00" });
const cl = [C("c1", "Júlia Lima", "94900000001"), C("c2", "Maria Souza", "94900000002"), C("c3", "Thaís Rocha"), C("c4", "Ana Teste", "94900000004"), C("c5", "Ana Modelo")];
const S = (id: string, name: string, price: number, minutes: number, active = true) => ({ id, name, price, minutes, category: "Mãos", active });
const svT = [S("man", "Manicure", 40, 40), S("ped", "Pedicure", 40, 45), S("pm", "Pé & mão", 70, 90), S("gel", "Esmaltação em gel", 90, 120), S("bli", "Blindagem", 90, 120), S("f1", "Alongamento molde F1", 190, 210), S("man2", "Manutenção de alongamento", 140, 150), S("spa", "Spa dos pés", 150, 90), S("rem", "Remoção de gel", 90, 40), S("troca", "Troca de esmalte", 20, 30), S("fra", "Francesinha", 30, 30, false)];
const adT = [S("pedicure-a", "Pedicure", 40, 40), S("manicure-a", "Manicure", 40, 15)];
const ap = (dia: string, a: string, b: string, quem: string, serv: string, x: Record<string, unknown> = {}): L => {
  const c = cl.find((y) => y.id === quem), s = svT.find((y) => y.id === serv)!;
  return { id: `${dia} ${a}`, starts_at: `${dia}T${a}:00-03:00`, ends_at: `${dia}T${b}:00-03:00`, status: "booked", service_id: s.id, service_name: s.name, addon_ids: [], addon_names: [], price: s.price, professional_id: "raquel", client_id: c?.id || null, guest_name: c ? "" : quem, guest_phone: "", cancelled_by: null, booked_by: "studio", confirmed: false, quiet: false, notes: "", profiles: c ? { name: c.name, phone: c.phone } : null, ...x };
};
const A = [
  ap("2026-10-06", "10:00", "10:40", "c1", "man", { status: "done" }), ap("2026-10-20", "09:00", "12:30", "c2", "f1", { status: "done" }), ap("2026-11-10", "14:00", "16:30", "c2", "man2", { status: "done" }), ap("2026-11-12", "15:00", "15:40", "c1", "man", { status: "no_show" }),
  ap("2026-12-19", "10:00", "10:40", "c1", "man", { status: "cancelled", cancelled_by: "client" }), ap("2026-12-21", "15:00", "16:30", "c3", "pm", { status: "done" }), ap("2026-12-21", "17:00", "17:40", "Rita Exemplo", "man"),
  ap("2026-12-22", "10:00", "10:40", "c4", "man", { confirmed: true }), ap("2026-12-22", "14:00", "16:00", "Bia Exemplo", "gel", { notes: "Alergia a acetona" }),
  ap("2026-12-23", "09:00", "12:30", "c2", "f1"), ap("2026-12-23", "14:00", "14:40", "c1", "man"), ap("2026-12-24", "09:00", "10:30", "Carla Exemplo", "pm"), ap("2026-12-26", "13:30", "15:00", "Paula Exemplo", "pm"), ap("2027-01-06", "10:00", "10:40", "c1", "man"),
];
const P = (id: string, amount: number, method: string, paid_at: string, appointment_id: string | null, client_id: string | null, description = "", source = "manual") => ({ id, amount, method, paid_at: paid_at + ":00-03:00", appointment_id, client_id, description, source });
const pay = [P("p1", 70, "pix", "2026-12-21T16:30", "2026-12-21 15:00", "c3"), P("p2", 25, "dinheiro", "2026-12-21T17:50", null, null, "Venda de esmalte"), P("p3", 190, "pix", "2026-12-20T20:00", "2026-12-23 09:00", "c2", "", "mercadopago"), P("p4", 140, "credito", "2026-11-10T16:30", "2026-11-10 14:00", "c2"), P("p5", 190, "pix", "2026-10-20T12:30", "2026-10-20 09:00", "c2"), P("p6", 40, "dinheiro", "2026-10-06T10:40", "2026-10-06 10:00", "c1")];
const bl = [{ id: "b1", starts_at: "2026-12-25T00:00:00-03:00", ends_at: "2026-12-26T00:00:00-03:00", reason: "Natal", professional_id: null }, { id: "b2", starts_at: "2027-01-11T00:00:00-03:00", ends_at: "2027-01-16T00:00:00-03:00", reason: "Férias", professional_id: null }];

export function dadosTeste(noDia: (k: string) => (x: L) => boolean): Dados {
  const entre = (de: string, ate: string, k: string) => (x: L) => x[k].slice(0, 10) >= de && x[k].slice(0, 10) <= ate;
  return {
    agora: new Date("2026-12-22T09:10:00-03:00"), hoje: "2026-12-22", fim: "2027-02-05", ap: A.filter(entre("2026-12-15", "2027-02-04", "starts_at")), hist: A.filter((x) => x.starts_at < "2026-12-15"), pay: pay.filter((x) => x.paid_at >= "2026-11"), bl,
    oh: [0, 1, 2, 3, 4, 5, 6].map((w) => ({ weekday: w, open_min: w ? 420 : null, close_min: w ? 1140 : null })), pr: [{ id: "raquel", name: "Raquel" }],
    svT, sv: svT.filter((x) => x.active), adT, ad: adT, cl, wl: [{ day: "2026-12-24", service_id: "man", profiles: { name: "Thaís Rocha" } }], an: [{ title: "Raquel Nails", body: "Feliz Natal! Dia 25 o estúdio fica fechado.", created_at: "2026-12-20T10:00:00-03:00" }],
    doDia: (k) => Promise.resolve({ ap: A.filter((x) => x.status === "booked" && noDia(k)(x)), bl: bl.filter(noDia(k)) }),
    busca: (de, ate) => Promise.resolve({ ap: A.filter(entre(de, ate, "starts_at")).reverse(), pay: pay.filter(entre(de, ate, "paid_at")) }),
  };
}
