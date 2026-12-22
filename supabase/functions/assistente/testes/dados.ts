// Agenda de mentira para testar a Rô sem encostar nos dados reais do estúdio.
const ap = (dia: string, a: string, b: string, nome: string, serv: string, preco: number, x: Record<string, unknown> = {}) => ({ id: dia + a, starts_at: `${dia}T${a}:00-03:00`, ends_at: `${dia}T${b}:00-03:00`, status: "booked", service_name: serv, addon_names: [], price: preco, professional_id: "raquel", client_id: null, guest_name: nome, guest_phone: "", cancelled_by: null, booked_by: "studio", profiles: null, ...x });
const C = (id: string, name: string) => ({ id, name, created_at: "2026-12-05T10:00:00-03:00" });
export function dadosTeste(noDia: (k: string) => (x: unknown) => boolean) {
  const cl = [C("c1", "Júlia Lima"), C("c2", "Maria Souza"), C("c3", "Thaís Rocha"), C("c4", "Ana Teste"), C("c5", "Ana Modelo")];
  const p = (id: string) => ({ client_id: id, guest_name: "", profiles: { name: cl.find((c) => c.id === id)!.name } });
  const A = [ap("2026-12-22", "10:00", "11:00", "", "Manicure", 40, p("c4")), ap("2026-12-22", "14:00", "15:30", "Bia Exemplo", "Esmaltação em gel", 90), ap("2026-12-23", "09:00", "12:30", "", "Alongamento molde F1", 190, p("c2")), ap("2026-12-23", "14:00", "14:40", "", "Manicure", 40, p("c1")), ap("2026-12-24", "09:00", "10:30", "Carla Exemplo", "Pé & mão", 70), ap("2026-12-26", "13:30", "15:00", "Paula Exemplo", "Pé & mão", 70)];
  const bl = [{ starts_at: "2026-12-25T00:00:00-03:00", ends_at: "2026-12-26T00:00:00-03:00", reason: "Natal", professional_id: null }];
  const S = (id: string, name: string, price: number, minutes: number) => ({ id, name, price, minutes, category: "" });
  return {
    agora: new Date("2026-12-22T09:10:00-03:00"), hoje: "2026-12-22", fim: "2027-02-05", ap: A, hist: [], pay: [{ amount: 80, method: "pix", paid_at: "2026-12-21T15:00:00-03:00", appointment_id: null, description: "" }, { amount: 40, method: "dinheiro", paid_at: "2026-12-21T17:00:00-03:00", appointment_id: null, description: "" }], bl,
    oh: [0, 1, 2, 3, 4, 5, 6].map((w) => ({ weekday: w, open_min: w ? 420 : null, close_min: w ? 1140 : null })), pr: [{ id: "raquel", name: "Raquel" }],
    sv: [S("man", "Manicure", 40, 40), S("ped", "Pedicure", 40, 45), S("pm", "Pé & mão", 70, 90), S("gel", "Esmaltação em gel", 90, 120), S("bli", "Blindagem", 90, 120), S("f1", "Alongamento molde F1", 190, 210), S("man2", "Manutenção de alongamento", 140, 150), S("spa", "Spa dos pés", 150, 90), S("rem", "Remoção de gel", 90, 40), S("troca", "Troca de esmalte", 20, 30)],
    ad: [S("pedicure-a", "Pedicure", 40, 40), S("manicure-a", "Manicure", 40, 15)], cl, wl: [], an: [],
    doDia: (k: string) => Promise.resolve({ ap: A.filter((x) => x.status === "booked" && noDia(k)(x)), bl: bl.filter(noDia(k)) }),
  };
}
