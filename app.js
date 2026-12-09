/* Huawei Coach - app de saude (sem treino): pressao, sono, coracao, sinais noturnos, corpo e habitos.
   Dados: tabelas huawei_* no Supabase (enviadas pelo atalho do iPhone). Login com e-mail e senha.
   Chave da IA: so neste aparelho. */
const CFG = window.CFG;
const sb = supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "implicit", storageKey: "huawei-coach-auth" }
});
const $ = (id) => document.getElementById(id);
const KEYLS = "huawei_coach_api_key", KEYSINCE = "hw_conv_since";

const lsGet = (k, d) => { try { return localStorage.getItem(k) || d; } catch (e) { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
let UID = null, EMAIL = null, ROWS = [], ULT_ENVIO = null, D = null, PER = +lsGet("hw_per", "7"), AVAL_DIAS = +lsGet("hw_aval_dias", "7"), charts = [];
let CTX = new Map(), CTX_DIA = null, CTX_OK = true, ENTROU = false;

/* ---------------- utilidades ---------------- */
const pad = (n) => String(n).padStart(2, "0");
const dkey = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); // data local
const hojeLocal = () => dkey(new Date());
function addDias(iso, n) { const d = new Date(iso + "T12:00:00"); d.setDate(d.getDate() + n); return dkey(d); }
const DSEM = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const diaSem = (iso) => DSEM[new Date(iso + "T12:00:00").getDay()];
const curto = (iso) => iso.slice(8, 10) + "/" + iso.slice(5, 7);
function rotDia(iso) {
  const h = hojeLocal(), base = diaSem(iso) + " " + curto(iso);
  return iso === h ? "Hoje · " + base : iso === addDias(h, -1) ? "Ontem · " + base : base;
}
const hhmm = (d) => pad(d.getHours()) + ":" + pad(d.getMinutes());
const med = (a) => { a = a.filter((v) => v != null && !isNaN(v)).sort((x, y) => x - y); if (!a.length) return null; const m = Math.floor(a.length / 2); return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
const r0 = (v) => (v == null ? null : Math.round(v));
const f1 = (v) => (v == null || isNaN(v) ? "–" : Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
const fmtH = (h) => { if (h == null) return "–"; const m = Math.round(h * 60); return Math.floor(m / 60) + "h" + pad(m % 60); };
const semAcento = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
function num(r) {
  if (r.valor_num != null) return Number(r.valor_num);
  const m = String(r.valor || "").replace(",", ".").match(/-?\d+(\.\d+)?/);
  return m ? Number(m[0]) : null;
}
// faixa pessoal robusta (mediana +- 2 desvios robustos, com largura minima)
function faixa(vals, minAbs) {
  vals = vals.filter((v) => v != null);
  if (vals.length < 10) return null;
  const m = med(vals), mad = med(vals.map((v) => Math.abs(v - m)));
  const w = Math.max(2 * 1.4826 * mad, minAbs);
  return { m, lo: m - w, hi: m + w, n: vals.length };
}
function el(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }

/* ---------------- contexto do dia ---------------- */
const CTX_TAGS = [
  { k: "viagem", l: "Viagem" }, { k: "voo_noturno", l: "Voo noturno" }, { k: "jantar", l: "Jantar de negócios" },
  { k: "alcool", l: "Álcool" }, { k: "doente", l: "Doente / sintomas" }, { k: "estresse", l: "Estresse alto" }
];
const CTX_ROT = Object.fromEntries(CTX_TAGS.map((t) => [t.k, t.l]));
function ctxTxt(dia) { const c = CTX.get(dia); if (!c) return ""; const t = (c.tags || []).map((k) => CTX_ROT[k] || k); if (c.nota) t.push("obs: " + c.nota); return t.join(", "); }

/* ---------------- derivacao dos dados ---------------- */
function estagio(v) {
  const s = semAcento(v);
  if (/sem dormir|acordad|desperto|awake/.test(s)) return "awake";
  if (/na cama|in bed|inbed/.test(s)) return "inbed";
  if (/profund|deep/.test(s)) return "deep";
  if (/\brem\b/.test(s)) return "rem";
  if (/essencial|leve|core|light/.test(s)) return "core";
  return "unspec";
}
function uniaoHoras(iv) { // soma de intervalos sem contar sobreposicao duas vezes
  iv = iv.slice().sort((a, b) => a[0] - b[0]); let tot = 0, cs = null, ce = null;
  for (const [s, e] of iv) { if (cs == null) { cs = s; ce = e; } else if (s <= ce) { ce = Math.max(ce, e); } else { tot += ce - cs; cs = s; ce = e; } }
  if (cs != null) tot += ce - cs; return tot / 36e5;
}
function serieDia(arr, modo, norm, filtro) {
  const m = new Map(), ult = new Map();
  for (const r of arr || []) {
    let v = num(r); if (v == null) continue; if (norm) v = norm(v);
    const t = new Date(r.inicio); if (filtro && !filtro(t)) continue;
    const k = modo && modo.chave ? modo.chave(t) : dkey(t);
    if (!m.has(k)) m.set(k, []); m.get(k).push(v);
    if (modo && modo.f === "recente") { const rc = r.recebido_em || ""; const at = ult.get(k); if (!at || rc >= at.rc) ult.set(k, { rc, v }); }
  }
  return [...m].map(([d, vs]) => ({
    d, n: vs.length, min: Math.min(...vs), max: Math.max(...vs),
    v: modo && modo.f === "sum" ? vs.reduce((a, b) => a + b, 0) : modo && modo.f === "max" ? Math.max(...vs) : modo && modo.f === "recente" ? ult.get(d).v : modo && modo.f === "last" ? vs[vs.length - 1] : med(vs)
  })).sort((a, b) => (a.d < b.d ? -1 : 1));
}
/* ---------------- sono em detalhe (a partir das fases gravadas pelo D2) ---------------- */
function detalharNoite(n, fcPts) {
  const S = (n.segs || []).slice().sort((x, y) => x.a - y.a), sl = S.filter((x) => x.st !== "awake" && x.st !== "inbed");
  if (!sl.length) return;
  const t0 = sl[0].a, t1 = sl.reduce((m, x) => Math.max(m, x.b), sl[0].b), durMin = (t1 - t0) / 6e4;
  let desp = 0, waso = 0;
  const aw = S.filter((x) => x.st === "awake" && x.a >= t0 && x.b <= t1);
  if (aw.length) aw.forEach((x) => { desp++; waso += (x.b - x.a) / 6e4; });
  else { let fa = sl[0].b; for (const x of sl.slice(1)) { const g = (x.a - fa) / 6e4; if (g >= 3) { desp++; waso += g; } fa = Math.max(fa, x.b); } }
  const fRem = sl.find((x) => x.st === "rem"), fDeep = sl.find((x) => x.st === "deep"), meio = t0 + (t1 - t0) / 2;
  let deep1 = 0, deepT = 0, rem2 = 0, remT = 0, ciclos = 0, ultRem = null;
  for (const x of sl) {
    if (x.st === "deep") { deepT += x.b - x.a; deep1 += Math.max(0, Math.min(x.b, meio) - x.a); }
    if (x.st === "rem") { remT += x.b - x.a; rem2 += Math.max(0, x.b - Math.max(x.a, meio)); if (ultRem == null || (x.a - ultRem) / 6e4 >= 20) ciclos++; ultRem = x.b; }
  }
  n.det = { t0, t1, desp, waso, latRem: fRem ? (fRem.a - t0) / 6e4 : null, latDeep: fDeep ? (fDeep.a - t0) / 6e4 : null,
    deep1: deepT ? deep1 / deepT : null, rem2: remT ? rem2 / remT : null, ciclos, transH: durMin > 0 ? (sl.length - 1) / (durMin / 60) : null,
    meio: new Date(meio) };
  // frequencia cardiaca durante o sono e queda em relacao ao dia anterior
  const fs = fcPts.filter((x) => x.t >= t0 && x.t <= t1);
  if (fs.length >= 5) {
    const mn = fs.reduce((m, x) => (x.v < m.v ? x : m), fs[0]);
    n.det.fcSono = med(fs.map((x) => x.v)); n.det.fcMin = mn.v; n.det.fcMinPos = (mn.t - t0) / (t1 - t0); n.det.fcMinT = new Date(mn.t);
    const dAnt = new Date(t0); dAnt.setHours(9, 0, 0, 0); if (dAnt.getTime() > t0) dAnt.setDate(dAnt.getDate() - 1);
    const fimAnt = dAnt.getTime() + 12 * 36e5, fd = fcPts.filter((x) => x.t >= dAnt.getTime() && x.t <= fimAnt);
    if (fd.length >= 10) { n.det.fcDiaAnt = med(fd.map((x) => x.v)); n.det.fcQueda = (100 * (n.det.fcDiaAnt - n.det.fcSono)) / n.det.fcDiaAnt; }
  }
}
// minutos desde o meio-dia (evita o problema da meia-noite)
const minMeioDia = (t) => (((t.getHours() * 60 + t.getMinutes()) - 720) + 1440) % 1440;
const relogio = (m) => { m = Math.round((m + 720) % 1440); return pad(Math.floor(m / 60)) + ":" + pad(m % 60); };
function dp(a) { if (a.length < 3) return null; const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1)); }
function resumoSono(N, cochilos, desde) {
  if (!N.length) return null;
  const deit = N.map((n) => minMeioDia(n.det ? new Date(n.det.t0) : n.ini)), acord = N.map((n) => minMeioDia(n.det ? new Date(n.det.t1) : n.fim));
  const pm = N.map((n, i) => (deit[i] + acord[i]) / 2);
  const livre = [], util = []; N.forEach((n, i) => (["sáb", "dom"].includes(diaSem(n.d)) ? livre : util).push(pm[i]));
  const C = cochilos.filter((x) => x.d >= desde);
  return { n: N.length, deitar: med(deit), acordar: med(acord), dpDeitar: dp(deit), dpAcordar: dp(acord), meio: med(pm),
    jetlag: livre.length && util.length ? (med(livre) - med(util)) / 60 : null,
    noites7: N.filter((n) => n.total >= 7).length, debito: N.reduce((a, n) => a + Math.max(0, 7 - n.total), 0),
    pDeep: med(N.map((n) => n.deep / n.total)), pRem: med(N.map((n) => n.rem / n.total)),
    desp: med(N.filter((n) => n.det).map((n) => n.det.desp)), waso: med(N.filter((n) => n.det).map((n) => n.det.waso)),
    latRem: med(N.filter((n) => n.det && n.det.latRem != null).map((n) => n.det.latRem)),
    fcMin: med(N.filter((n) => n.det && n.det.fcMin != null).map((n) => n.det.fcMin)),
    fcQueda: med(N.filter((n) => n.det && n.det.fcQueda != null).map((n) => n.det.fcQueda)),
    cochilos: C.length, cochiloMed: med(C.map((x) => x.h)) };
}

const noiteDe = (t) => dkey(new Date(t.getTime() + 6 * 36e5)); // sono que comeca as 23h do dia 6 conta como noite do dia 7

function derivar(rows) {
  const by = {}; rows.forEach((r) => (by[r.tipo] = by[r.tipo] || []).push(r));
  // sono
  const N = new Map(), cochilosIv = new Map();
  // sessoes de sono: blocos encadeados (intervalo <= 60 min). Cochilo = sessao curta (< 3h) que comeca de dia.
  // Assim, em viagem com fuso diferente, a noite dormida "de dia" no horario de Brasilia nao vira cochilo.
  const segsSono = (by.sono || []).filter((r) => r.fim).map((r) => ({ r, a: new Date(r.inicio), b: new Date(r.fim) }))
    .filter((x) => { const h = (x.b - x.a) / 36e5; return h > 0 && h < 16; }).sort((x, y) => x.a - y.a);
  const sessoes = []; let cur = null;
  for (const x of segsSono) {
    if (!cur || x.a.getTime() > cur.fim + 60 * 6e4) { cur = { ini: x.a, fim: x.b.getTime(), itens: [], iv: [] }; sessoes.push(cur); }
    cur.itens.push(x); cur.fim = Math.max(cur.fim, x.b.getTime());
    const st0 = estagio(x.r.valor); if (st0 !== "awake" && st0 !== "inbed") cur.iv.push([x.a.getTime(), x.b.getTime()]);
  }
  for (const se of sessoes) {
    const hS = uniaoHoras(se.iv), hrI = se.ini.getHours();
    se.cochilo = hS < 3 && hrI >= 10 && hrI < 18;
    se.chave = dkey(new Date(se.fim)); // noite = dia em que acordou
  }
  for (const se of sessoes) for (const { r, a, b } of se.itens) {
    const h = (b - a) / 36e5, st = estagio(r.valor);
    if (se.cochilo) { // cochilo de dia: fora da noite, mas contado a parte
      if (st !== "awake" && st !== "inbed") { const kd = dkey(a); if (!cochilosIv.has(kd)) cochilosIv.set(kd, []); cochilosIv.get(kd).push([a.getTime(), b.getTime()]); }
      continue;
    }
    const k = se.chave;
    if (!N.has(k)) N.set(k, { d: k, core: 0, deep: 0, rem: 0, awake: 0, unspec: 0, inbed: 0, iv: [], segs: [], ini: a, fim: b });
    const n = N.get(k); n[st] += h; n.segs.push({ a: a.getTime(), b: b.getTime(), st }); if (st !== "awake" && st !== "inbed") n.iv.push([a.getTime(), b.getTime()]);
    if (a < n.ini) n.ini = a; if (b > n.fim) n.fim = b;
  }
  const noites = [...N.values()].map((n) => {
    const soma = n.core + n.deep + n.rem + n.unspec, uni = uniaoHoras(n.iv), esc = soma > uni * 1.05 && soma > 0 ? uni / soma : 1;
    const total = n.iv.length ? uni : n.inbed;
    const janela = (n.fim - n.ini) / 36e5;
    return { d: n.d, total, deep: n.deep * esc, rem: n.rem * esc, core: n.core * esc, unspec: n.unspec * esc, awake: n.awake,
      ini: n.ini, fim: n.fim, efic: janela > 0 ? Math.min(1, total / janela) : null, aprox: !n.iv.length, segs: n.segs };
  }).filter((n) => n.total > 0.5).sort((a, b) => (a.d < b.d ? -1 : 1));
  const cochilos = [...cochilosIv].map(([d, iv]) => ({ d, h: uniaoHoras(iv) })).filter((x) => x.h >= 0.15).sort((a, b) => (a.d < b.d ? -1 : 1));
  const fcPts = (by.fc || []).map((r) => ({ t: new Date(r.inicio).getTime(), v: num(r) })).filter((x) => x.v != null).sort((a, b) => a.t - b.t);
  noites.forEach((n) => detalharNoite(n, fcPts));

  // pressao: junta sistolica e diastolica pelo horario da leitura
  const dia = new Map((by.pressao_dia || []).map((r) => [new Date(r.inicio).getTime(), num(r)]));
  const leituras = [];
  for (const r of by.pressao_sis || []) {
    const t = new Date(r.inicio).getTime(); let di = dia.get(t);
    if (di == null) { for (const [tt, v] of dia) if (Math.abs(tt - t) <= 120000) { di = v; break; } }
    const s = num(r); if (s != null && di != null) leituras.push({ t: new Date(t), d: dkey(new Date(t)), sis: s, dia: di });
  }
  leituras.sort((a, b) => a.t - b.t);
  const mapas = detectarMAPA(leituras, noites);

  const spo2Norm = (v) => (v <= 1.5 ? v * 100 : v);
  const noturno = (t) => t.getHours() >= 22 || t.getHours() < 8;
  const spo2 = serieDia(by.spo2, { chave: noiteDe }, spo2Norm, noturno);
  const fcrep = serieDia(by.fc_repouso, { f: "last" });
  const temp = [], vo2 = []; // temperatura e VO2 excluidos do app (o Huawei nao envia)
  // totais diarios: o atalho manda o acumulado do dia a cada envio; vale o envio MAIS RECENTE (nunca a soma).
  // Assim, um total corrigido (ex.: filtro de fonte) substitui o antigo.
  const passos = []; // passos retirados do app a pedido do paciente
  const energia = serieDia(by.energia, { f: "recente" });
  const escadas = serieDia(by.escadas, { f: "recente" });
  const agua = serieDia(by.agua, { f: "recente" }, (v) => (v < 20 ? v * 1000 : v)); // ml (litros viram ml)
  // FC continua: perfil do dia (mediana/min/max) e FC da madrugada (0h-6h, conta para a noite)
  const fcDia = serieDia(by.fc);
  const fcMadr = serieDia(by.fc, { chave: noiteDe }, null, (t) => t.getHours() < 6);
  // variabilidade da FC e respiracao: preferir medidas noturnas; se nao houver, usar todas
  const noturnaOuTudo = (arr) => { const n = serieDia(arr, { chave: noiteDe }, null, noturno); return n.length ? n : serieDia(arr); };
  const hrv = noturnaOuTudo(by.hrv);
  const resp = noturnaOuTudo(by.freq_resp);
  const peso = serieDia(by.peso, { f: "last" });
  const gordura = serieDia(by.gordura, { f: "last" }, (v) => (v <= 1 ? v * 100 : v));
  const glicemia = (by.glicemia || []).map((r) => { let v = num(r); if (v != null && v < 35) v = v * 18; return { t: new Date(r.inicio), d: dkey(new Date(r.inicio)), v }; })
    .filter((x) => x.v != null).sort((a, b) => a.t - b.t);

  return { noites, cochilos, fcPts, leituras, mapas, spo2, fcrep, temp, vo2, passos, energia, escadas, fcDia, fcMadr, hrv, resp, peso, gordura, glicemia, agua, tipos: Object.keys(by) };
}

/* ---------------- MAPA: sequencias automaticas de leituras do D2 ----------------
   Sessao = leituras seguidas sem intervalo > 2,5 h, com >= 16 leituras e >= 16 h de duracao.
   Sono x vigilia pelo sono registrado no relogio (ou 23h-7h se nao houver). Medias, como na MAPA. */
function detectarMAPA(L, noites) {
  const S = []; let cur = [];
  for (const x of L) { if (cur.length && x.t - cur[cur.length - 1].t > 150 * 6e4) { S.push(cur); cur = []; } cur.push(x); }
  if (cur.length) S.push(cur);
  const media = (a, k) => (a.length ? a.reduce((p, x) => p + x[k], 0) / a.length : null);
  const r = (a) => ({ n: a.length, sis: media(a, "sis"), dia: media(a, "dia") });
  const alto = (p, ls, ld) => !!(p.n && (p.sis >= ls || p.dia >= ld));
  return S.filter((s) => s.length >= 16 && s[s.length - 1].t - s[0].t >= 16 * 36e5).map((s) => {
    s.forEach((x) => (x.mapa = true));
    const ini = s[0].t, fim = s[s.length - 1].t;
    const ns = noites.filter((n) => n.fim > ini && n.ini < fim);
    const dorm = (t) => (ns.length ? ns.some((n) => t >= n.ini && t <= n.fim) : t.getHours() >= 23 || t.getHours() < 7);
    const sono = s.filter((x) => dorm(x.t)), vig = s.filter((x) => !dorm(x.t));
    const m = { ini, fim, d: dkey(ini), h: (fim - ini) / 36e5, total: r(s), vig: r(vig), sono: r(sono), fonteSono: ns.length ? "pelo sono registrado no relógio" : "pelo horário padrão 23h–7h" };
    if (vig.length && sono.length) {
      m.descSis = (100 * (m.vig.sis - m.sono.sis)) / m.vig.sis; m.descDia = (100 * (m.vig.dia - m.sono.dia)) / m.vig.dia;
      m.padrao = m.descSis < 0 ? "ascensão noturna" : m.descSis < 10 ? "descenso atenuado" : m.descSis <= 20 ? "descenso normal" : "descenso acentuado";
    }
    m.alt = { total: alto(m.total, 130, 80), vig: alto(m.vig, 135, 85), sono: alto(m.sono, 120, 70) };
    m.valida = vig.length >= 16 && sono.length >= 8;
    m.max = s.reduce((a, x) => (x.sis > a.sis ? x : a), s[0]);
    // variabilidade (ARV = media das variacoes entre leituras seguidas) e pressao de pulso
    m.arv = s.length > 1 ? s.slice(1).reduce((a, x, i) => a + Math.abs(x.sis - s[i].sis), 0) / (s.length - 1) : null;
    m.dpVig = dp(vig.map((x) => x.sis)); m.dpSono = dp(sono.map((x) => x.sis));
    m.pp = media(s.map((x) => ({ v: x.sis - x.dia })), "v");
    // pico matinal: media das 2 h depois de acordar menos (a) o vale do sono e (b) as 2 h antes de acordar
    const acordou = ns.length ? new Date(Math.max(...ns.map((n) => (n.det ? n.det.t1 : n.fim.getTime())))) : null;
    if (acordou && sono.length >= 3) {
      const a = acordou.getTime(), manha = s.filter((x) => x.t >= a && x.t <= a + 2 * 36e5), pre = sono.filter((x) => x.t >= a - 2 * 36e5);
      const iMin = sono.reduce((im, x, i) => (x.sis < sono[im].sis ? i : im), 0), vale = sono.slice(Math.max(0, iMin - 1), iMin + 2);
      if (manha.length) {
        const mm = media(manha, "sis"); m.acordou = acordou; m.manha = mm;
        m.surgeVale = mm - media(vale, "sis"); m.surgePre = pre.length ? mm - media(pre, "sis") : null;
      }
    }
    return m;
  });
}

/* ---------------- pressao em detalhe e FC de 24 h (periodo escolhido) ---------------- */
const FAIXAS_H = [["Madrugada (0–6h)", 0, 6], ["Manhã (6–12h)", 6, 12], ["Tarde (12–18h)", 12, 18], ["Noite (18–24h)", 18, 24]];
function analisePA(desde) {
  const L = D.leituras.filter((x) => x.d >= desde); if (!L.length) return null;
  const A = L.filter((x) => !x.mapa);
  const R = { n: L.length, nAv: A.length, pp: med(L.map((x) => x.sis - x.dia)) };
  if (A.length >= 6) { const sd = dp(A.map((x) => x.sis)), mm = A.reduce((a, x) => a + x.sis, 0) / A.length; R.dpAv = sd; R.cvAv = sd != null ? (100 * sd) / mm : null; }
  R.faixas = FAIXAS_H.map(([n, a, b]) => { const F = L.filter((x) => x.t.getHours() >= a && x.t.getHours() < b); return { n, k: F.length, sis: med(F.map((x) => x.sis)), dia: med(F.map((x) => x.dia)) }; });
  const ctxDia = (d) => CTX.has(d) || CTX.has(addDias(d, -1));
  const C = L.filter((x) => ctxDia(x.d) && !(x.mapa && (x.t.getHours() < 6))), S = L.filter((x) => !ctxDia(x.d) && !(x.mapa && (x.t.getHours() < 6)));
  if (C.length >= 3 && S.length >= 5) R.ctx = { c: med(C.map((x) => x.sis)), cd: med(C.map((x) => x.dia)), nc: C.length, s: med(S.map((x) => x.sis)), sd: med(S.map((x) => x.dia)), ns: S.length };
  return R;
}
function analiseFC(desde) {
  const t0 = new Date(desde + "T00:00:00").getTime(), P = D.fcPts.filter((x) => x.t >= t0);
  if (P.length < 30) return null;
  const hora = Array.from({ length: 24 }, (_, h) => { const v = P.filter((x) => new Date(x.t).getHours() === h).map((x) => x.v).sort((a, b) => a - b);
    return { h, n: v.length, med: med(v), p90: v.length ? v[Math.min(v.length - 1, Math.floor(v.length * 0.9))] : null }; });
  const dormindo = (t) => D.noites.some((n) => n.det && t >= n.det.t0 && t <= n.det.t1);
  // sequencias de FC alta (amostras seguidas com intervalo <= 10 min)
  const runs = (cond, minMin) => { const out = []; let cur = null;
    for (let i = 0; i < P.length; i++) { const x = P[i], ok = cond(x);
      if (ok && cur && x.t - cur.fimT <= 10 * 6e4) { cur.fimT = x.t; cur.max = Math.max(cur.max, x.v); cur.n++; }
      else { if (cur && (cur.fimT - cur.iniT) / 6e4 >= minMin) out.push(cur); cur = ok ? { iniT: x.t, fimT: x.t, max: x.v, n: 1 } : null; } }
    if (cur && (cur.fimT - cur.iniT) / 6e4 >= minMin) out.push(cur); return out; };
  const altaSono = runs((x) => x.v >= 100 && dormindo(x.t), 5), baixa = runs((x) => x.v < 40, 5);
  const minAlta = new Map(); for (let i = 1; i < P.length; i++) { const a = P[i - 1], b = P[i]; if (a.v >= 100 && b.v >= 100 && b.t - a.t <= 10 * 6e4 && !dormindo(b.t)) { const k = dkey(new Date(b.t)); minAlta.set(k, (minAlta.get(k) || 0) + (b.t - a.t) / 6e4); } }
  const dias = new Set(P.map((x) => dkey(new Date(x.t))));
  // recuperacao: FC de repouso no dia seguinte a noite curta (<6 h) x noite boa (>=7 h)
  const fr = new Map(D.fcrep.map((x) => [x.d, x.v])), curta = [], boa = [];
  D.noites.filter((n) => n.d >= desde).forEach((n) => { const v = fr.get(n.d); if (v == null) return; (n.total < 6 ? curta : n.total >= 7 ? boa : []).push(v); });
  return { n: P.length, dias: dias.size, hora, altaSono, baixa, minAltaMed: med([...dias].map((d) => minAlta.get(d) || 0)),
    rec: curta.length >= 2 && boa.length >= 2 ? { curta: med(curta), nc: curta.length, boa: med(boa), nb: boa.length } : null };
}

/* ---------------- pressao: Diretriz Brasileira de Hipertensao 2025 ---------------- */
function classePA(s, d) {
  if (s == null || d == null) return null;
  if (s >= 180 || d >= 110) return { n: "HA estágio 3", c: "bad" };
  if (s >= 160 || d >= 100) return { n: "HA estágio 2", c: "bad" };
  if (s >= 140 || d >= 90) return { n: "HA estágio 1", c: "bad" };
  if (s >= 120 || d >= 80) return { n: "Pré-hipertensão", c: "warn" };
  return { n: "Normal", c: "ok" };
}
function resumoPA(leit, dias) {
  // medidas avulsas (fora da MAPA) quando houver pelo menos 3; a MAPA tem leituras dormindo e distorceria a mediana
  const desde = addDias(hojeLocal(), -dias + 1), T = leit.filter((x) => x.d >= desde), A = T.filter((x) => !x.mapa), L = A.length >= 3 ? A : T;
  if (!L.length) return null;
  return { n: L.length, sis: med(L.map((x) => x.sis)), dia: med(L.map((x) => x.dia)), avulsas: L === A && A.length < T.length };
}

/* ---------------- estado de saude (como o Health Status) ---------------- */
function avaliarSinal(serie, chaveAlvo, minAbs, campo) {
  campo = campo || "v";
  const alvo = serie.find((x) => x.d === chaveAlvo); if (!alvo) return null;
  const base = serie.filter((x) => x.d < chaveAlvo && x.d >= addDias(chaveAlvo, -30)).map((x) => x[campo]);
  const fx = faixa(base, minAbs), v = alvo[campo];
  let st = "none", txt = "sem base ainda";
  if (fx) { if (v > fx.hi) { st = "warn"; txt = "acima do normal"; } else if (v < fx.lo) { st = "warn"; txt = "abaixo do normal"; } else { st = "ok"; txt = "no seu normal"; } }
  return { v, fx, st, txt, base: base.length };
}
function estado() {
  if (!D) return null;
  const hoje = hojeLocal(), ontem = addDias(hoje, -1);
  const ultNoite = [...D.noites].reverse().find((n) => n.d === hoje || n.d === ontem);
  const chave = ultNoite ? ultNoite.d : hoje;
  const sinais = [];
  if (ultNoite) {
    const s = avaliarSinal(D.noites.map((n) => ({ d: n.d, v: n.total })), chave, 0.75);
    if (s) sinais.push({ ...s, k: "sono", n: "Sono", v: fmtH(s.v), fx: s.fx && fmtH(s.fx.lo) + "–" + fmtH(s.fx.hi) });
  }
  const fcK = [...D.fcrep].reverse().find((x) => x.d === hoje || x.d === ontem);
  if (fcK) { const s = avaliarSinal(D.fcrep, fcK.d, 3); if (s) sinais.push({ ...s, k: "fc", n: "FC de repouso", v: r0(s.v) + " bpm", fx: s.fx && r0(s.fx.lo) + "–" + r0(s.fx.hi) }); }
  const spK = D.spo2.find((x) => x.d === chave);
  if (spK) {
    const s = avaliarSinal(D.spo2, chave, 1.5);
    if (s) { if (spK.min < 90) { s.st = "warn"; s.txt = "mínima abaixo de 90%"; }
      sinais.push({ ...s, k: "spo2", n: "Oxigênio noturno", v: r0(s.v) + "%", fx: (s.fx ? r0(s.fx.lo) + "–" + r0(s.fx.hi) + "% · " : "") + "mín " + r0(spK.min) + "%" }); }
  }
  const hK = D.hrv.find((x) => x.d === chave);
  if (hK) { const s = avaliarSinal(D.hrv, chave, 6); if (s) { if (s.txt === "acima do normal") { s.st = "ok"; s.txt = "acima do normal (bom)"; }
    sinais.push({ ...s, k: "hrv", n: "Variabilidade da FC", v: r0(s.v) + " ms", fx: s.fx && r0(s.fx.lo) + "–" + r0(s.fx.hi) + " ms" }); } }
  const rK = D.resp.find((x) => x.d === chave);
  if (rK) { const s = avaliarSinal(D.resp, chave, 1.5); if (s) sinais.push({ ...s, k: "resp", n: "Respiração noturna", v: f1(s.v) + " rpm", fx: s.fx && f1(s.fx.lo) + "–" + f1(s.fx.hi) }); }
  const mK = D.fcMadr.find((x) => x.d === chave);
  if (mK && !fcK) { const s = avaliarSinal(D.fcMadr.map((x) => ({ d: x.d, v: x.min })), chave, 3); if (s) sinais.push({ ...s, k: "fcmin", n: "FC mínima da noite", v: r0(s.v) + " bpm", fx: s.fx && r0(s.fx.lo) + "–" + r0(s.fx.hi) }); }
  const tK = D.temp.find((x) => x.d === chave);
  if (tK) { const s = avaliarSinal(D.temp, chave, 0.4); if (s) sinais.push({ ...s, k: "temp", n: "Temperatura", v: f1(s.v) + "°", fx: s.fx && f1(s.fx.lo) + "–" + f1(s.fx.hi) + "°" }); }
  const pa7 = resumoPA(D.leituras, 7);
  if (pa7) {
    const c = classePA(pa7.sis, pa7.dia); let st = c.c, txt = c.n;
    if (pa7.sis >= 130 || pa7.dia >= 80) { st = "bad"; txt = "acima da meta domiciliar"; }
    sinais.push({ k: "pa", n: "Pressão (7 dias)", curto: "pressão", v: r0(pa7.sis) + "/" + r0(pa7.dia), fx: pa7.n + " leituras · meta < 130/80", rot: "referência: ", st, txt });
  }
  const cxNoite = ctxTxt(addDias(chave, -1));
  return { chave, ultNoite, sinais, cxNoite };
}

/* ---------------- carga de dados ---------------- */
async function carregarAmostras() {
  const desde = new Date(Date.now() - 200 * 864e5).toISOString();
  let out = [], from = 0;
  for (;;) {
    const { data, error } = await sb.from("huawei_amostras").select("tipo,inicio,fim,valor,valor_num,recebido_em")
      .gte("inicio", desde).order("inicio", { ascending: true }).range(from, from + 999);
    if (error) throw error;
    out = out.concat(data || []);
    if (!data || data.length < 1000 || out.length >= 40000) break;
    from += 1000;
  }
  return out;
}
async function carregarContexto() {
  try {
    const { data, error } = await sb.from("huawei_contexto").select("dia,tags,nota").gte("dia", addDias(hojeLocal(), -200));
    if (error) throw error;
    CTX = new Map((data || []).map((r) => [r.dia, { tags: r.tags || [], nota: r.nota || "" }])); CTX_OK = true;
  } catch (e) { console.error("contexto indisponivel:", e); CTX = new Map(); CTX_OK = false; }
}
async function carregarTudo() {
  $("syncTxt").textContent = "Carregando…";
  try {
    const [rows, env] = await Promise.all([
      carregarAmostras(),
      sb.from("huawei_envios").select("recebido_em,linhas_ok,linhas_erro").order("recebido_em", { ascending: false }).limit(1)
    ]);
    ROWS = rows; ULT_ENVIO = env.data && env.data[0] ? env.data[0] : null;
  } catch (e) { console.error(e); $("syncTxt").textContent = "Não consegui ler os dados: " + (e.message || e); return; }
  await carregarContexto();
  D = derivar(ROWS);
  renderHoje(); renderContexto();
  try { await renderAvaliacao(); } catch (e) { console.error(e); }
  try { await carregarConversa(); } catch (e) { console.error(e); }
}

/* ---------------- tela Hoje ---------------- */
function destroyCharts() { charts.forEach((c) => c.destroy()); charts = []; }
const ACC = "#2dd4bf", BLUE = "#60a5fa", PURPLE = "#a78bfa", AMBER = "#fbbf24", PINK = "#f472b6", GRAY = "rgba(255,255,255,.18)";
const noX = { grid: { display: false }, border: { display: false }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 7 } };
const softY = { grid: { color: "rgba(255,255,255,.05)" }, border: { display: false }, ticks: { maxTicksLimit: 5 } };
const leg = { legend: { display: true, labels: { boxWidth: 8, boxHeight: 8, usePointStyle: true, padding: 12 } } };
function chart(canvas, cfg) { if (!window.Chart || !canvas) return; cfg.options = cfg.options || {}; cfg.options.responsive = true; cfg.options.maintainAspectRatio = false; charts.push(new Chart(canvas, cfg)); }
function chartCard(cont, titulo, cfg) {
  if (!window.Chart) return;
  const lbl = el("div", "seclbl"); lbl.appendChild(el("span", null, titulo));
  const card = el("div", "card"); const box = el("div", "chartbox"); const cv = document.createElement("canvas");
  cv.setAttribute("aria-label", titulo); box.appendChild(cv); card.appendChild(box); cont.append(lbl, card); chart(cv, cfg);
}
const naJanela = (arr) => { const desde = addDias(hojeLocal(), -PER + 1); return arr.filter((x) => x.d >= desde); };

function renderSync() {
  const dot = document.querySelector("#sync .dot");
  if (!ULT_ENVIO) { dot.className = "dot bad"; $("syncTxt").textContent = "Nenhum envio do iPhone ainda. Rode o atalho para começar."; return; }
  const t = new Date(ULT_ENVIO.recebido_em), h = (Date.now() - t) / 36e5;
  const quando = h < 1 ? "há menos de 1 hora" : h < 24 ? "há " + Math.floor(h) + " h" : "há " + Math.floor(h / 24) + " dia(s)";
  dot.className = "dot " + (h > 36 ? "bad" : h > 20 ? "warn" : "ok");
  $("syncTxt").textContent = "Último envio do iPhone " + quando + " (" + curto(dkey(t)) + " " + hhmm(t) + ")" +
    (ULT_ENVIO.linhas_erro ? " · " + ULT_ENVIO.linhas_erro + " linha(s) com erro" : "") + (h > 36 ? " · abra o Huawei Health para enviar" : "");
}

function renderEstado() {
  const E = estado(), box = $("sinais"); box.replaceChildren();
  if (!E || !E.sinais.length) { $("estadoT").textContent = "Aguardando dados"; $("estadoD").textContent = "Assim que o atalho enviar sono, pressão e sinais noturnos, a comparação com o seu normal aparece aqui."; return; }
  const ruins = E.sinais.filter((s) => s.st === "bad"), fora = E.sinais.filter((s) => s.st === "warn"), base = E.sinais.filter((s) => s.st !== "none");
  let t, d;
  if (ruins.length) { t = "Atenção: " + ruins.map((s) => s.curto || s.n.toLowerCase()).join(", "); d = "Veja o detalhe abaixo e a avaliação da junta."; }
  else if (fora.length) { t = fora.length + " de " + base.length + " sinais fora do normal"; d = "Um dia isolado fora da faixa costuma não significar nada; vários seguidos merecem atenção."; }
  else if (base.length) { t = "Tudo no seu normal"; d = "Os sinais da última noite estão dentro da sua faixa pessoal dos últimos 30 dias."; }
  else { t = "Montando o seu normal"; d = "A faixa pessoal aparece depois de uns 10 dias de dados."; }
  if (E.cxNoite && (fora.length || ruins.length)) d = "Noite afetada por: " + E.cxNoite + ". Queda esperada, não tendência.";
  $("estadoT").textContent = t; $("estadoD").textContent = d;
  for (const s of E.sinais) {
    const row = el("div", "sig");
    row.append(el("div", "sig-n", s.n), el("div", "sig-v", s.v), el("span", "tag " + s.st, s.txt), el("div", "sig-r", s.fx ? (s.rot || "seu normal: ") + s.fx : "faixa pessoal: dados insuficientes"));
    box.appendChild(row);
  }
}

function renderPA() {
  const box = $("bpResumo"); box.replaceChildren();
  const L = naJanela(D.leituras);
  if (!D.leituras.length) { box.appendChild(el("p", "dim", "Nenhuma leitura de pressão recebida ainda. Inclua os tipos Pressão Arterial Sistólica e Diastólica no atalho.")); return; }
  const ult = D.leituras[D.leituras.length - 1], c = classePA(ult.sis, ult.dia);
  const top = el("div"); const big = el("div", "bp-big", r0(ult.sis) + "/" + r0(ult.dia)); big.appendChild(el("small", null, "mmHg"));
  top.append(el("div", "kpi-l", "Última leitura · " + rotDia(ult.d) + " " + hhmm(ult.t)), big);
  const tg = el("span", "tag " + c.c, c.n); tg.style.display = "inline-block"; tg.style.marginTop = "6px"; top.appendChild(tg);
  box.appendChild(top);
  const p7 = resumoPA(D.leituras, 7), p30 = resumoPA(D.leituras, 30);
  const k = el("div", "kpis"); k.style.marginTop = "14px";
  [["Mediana 7 dias", p7], ["Mediana 30 dias", p30]].forEach(([l, p]) => {
    const c2 = el("div", "kpi"); c2.appendChild(el("div", "kpi-l", l));
    c2.appendChild(el("div", "kpi-v", p ? r0(p.sis) + "/" + r0(p.dia) : "–"));
    c2.appendChild(el("div", "kpi-s", p ? p.n + (p.avulsas ? " avulsas" : " leituras") + " · " + classePA(p.sis, p.dia).n : "sem leituras")); k.appendChild(c2);
  });
  box.appendChild(k);
  renderMAPA(box);
  try { renderPADetalhe(box); } catch (e) { console.error("PA detalhe:", e); }
  const altas = L.filter((x) => x.sis >= 180 || x.dia >= 110);
  if (altas.length) box.appendChild(el("div", "alert bad", altas.length + " leitura(s) muito alta(s) no período (≥180/110). Repita em repouso, sentado, com o braço apoiado. Com dor no peito, falta de ar, fraqueza ou dormência, alteração da fala ou visão, ou dor de cabeça forte, procure atendimento imediato."));
  else if (p7 && (p7.sis >= 130 || p7.dia >= 80)) box.appendChild(el("div", "alert warn", "A mediana da semana está acima de 130/80, o limite da diretriz para medidas fora do consultório. Vale confirmar com aparelho de braço e levar ao seu médico."));
  if (L.length) chart($("cBP"), { type: "line", data: { labels: L.map((x) => curto(x.d) + " " + hhmm(x.t)), datasets: [
    { label: "Sistólica", data: L.map((x) => x.sis), borderColor: PINK, backgroundColor: PINK, tension: .3, pointRadius: 3, borderWidth: 2 },
    { label: "Diastólica", data: L.map((x) => x.dia), borderColor: BLUE, backgroundColor: BLUE, tension: .3, pointRadius: 3, borderWidth: 2 },
    { label: "130", data: L.map(() => 130), borderColor: "rgba(244,114,182,.35)", borderDash: [5, 5], pointRadius: 0, borderWidth: 1 },
    { label: "80", data: L.map(() => 80), borderColor: "rgba(96,165,250,.35)", borderDash: [5, 5], pointRadius: 0, borderWidth: 1 }] },
    options: { plugins: { legend: { display: true, labels: { boxWidth: 8, boxHeight: 8, usePointStyle: true, filter: (i) => i.text !== "130" && i.text !== "80" } } }, scales: { x: noX, y: softY } } });
}

function renderMAPA(box) {
  if (!D.mapas.length) return;
  const m = D.mapas[D.mapas.length - 1], f = (p) => (p.n ? r0(p.sis) + "/" + r0(p.dia) : "–");
  const w = el("div"); w.style.marginTop = "16px";
  w.appendChild(el("div", "kpi-l", "MAPA · " + curto(dkey(m.ini)) + " " + hhmm(m.ini) + " → " + curto(dkey(m.fim)) + " " + hhmm(m.fim) + " · " + Math.round(m.h) + " h · " + m.total.n + " leituras"));
  const lin = (n, p, ref, alto, extra) => { const row = el("div", "sig"); row.append(el("div", "sig-n", n), el("div", "sig-v", f(p)), el("span", "tag " + (p.n ? (alto ? "bad" : "ok") : "none"), p.n ? (alto ? "acima" : "normal") : "sem leituras"), el("div", "sig-r", "média de " + p.n + " · normal < " + ref + (extra || ""))); w.appendChild(row); };
  lin("24 horas", m.total, "130/80", m.alt.total);
  lin("Acordado", m.vig, "135/85", m.alt.vig);
  lin("Dormindo", m.sono, "120/70", m.alt.sono);
  if (m.padrao) { const row = el("div", "sig"); const ok = m.padrao === "descenso normal";
    row.append(el("div", "sig-n", "Descenso noturno"), el("div", "sig-v", (m.descSis >= 0 ? "" : "+") + f1(Math.abs(m.descSis)) + "%"), el("span", "tag " + (ok ? "ok" : "warn"), m.padrao), el("div", "sig-r", "queda da sistólica do dia para a noite · normal 10–20%")); w.appendChild(row); }
  w.appendChild(el("p", "dim", "Sono x vigília " + m.fonteSono + ". " + (m.valida ? "" : "Leituras insuficientes para MAPA completa (ideal ≥ 16 acordado e ≥ 8 dormindo). ") + "Maior leitura: " + r0(m.max.sis) + "/" + r0(m.max.dia) + " às " + hhmm(m.max.t) + ". MAPA de relógio não substitui a MAPA de braço pedida pelo médico, mas ajuda muito a conversa."));
  if (D.mapas.length > 1) D.mapas.slice(0, -1).reverse().slice(0, 4).forEach((x) => w.appendChild(el("div", "dim", "MAPA " + curto(dkey(x.ini)) + ": 24 h " + f(x.total) + " · acordado " + f(x.vig) + " · dormindo " + f(x.sono) + (x.padrao ? " · " + x.padrao : ""))));
  box.appendChild(w);
}

function linhaSig(n, v, tag, cls, ref) { const r = el("div", "sig"); r.append(el("div", "sig-n", n), el("div", "sig-v", v), el("span", tag ? "tag " + (cls || "none") : null, tag || ""), el("div", "sig-r", ref || "")); return r; }
function renderPADetalhe(box) {
  const R = analisePA(addDias(hojeLocal(), -PER + 1)); if (!R) return;
  const t = el("div", "kpi-l", "Pressão em detalhe · " + PER + " dias"); t.style.marginTop = "18px"; box.appendChild(t);
  const w = el("div");
  w.appendChild(linhaSig("Pressão de pulso", r0(R.pp) + " mmHg", R.pp >= 60 ? "alta" : "ok", R.pp >= 60 ? "warn" : "ok", "sistólica menos diastólica · mediana de " + R.n + " leituras · acima de 60 sugere artérias mais rígidas"));
  if (R.dpAv != null) w.appendChild(linhaSig("Variabilidade", "±" + r0(R.dpAv) + " mmHg", R.dpAv > 15 ? "alta" : "ok", R.dpAv > 15 ? "warn" : "ok", "desvio da sistólica nas " + R.nAv + " medidas avulsas (" + f1(R.cvAv) + "%) · oscilação grande também pesa no risco"));
  const m = D.mapas.filter((x) => dkey(x.fim) >= addDias(hojeLocal(), -PER + 1)).pop() || D.mapas[D.mapas.length - 1];
  if (m && m.surgeVale != null) w.appendChild(linhaSig("Pico matinal", "+" + r0(m.surgeVale) + " mmHg", (m.surgePre != null && m.surgePre >= 35) || m.surgeVale >= 55 ? "alto" : "ok", (m.surgePre != null && m.surgePre >= 35) || m.surgeVale >= 55 ? "warn" : "ok",
    "MAPA de " + curto(m.d) + ": sistólica " + r0(m.manha) + " nas 2 h após acordar (" + hhmm(m.acordou) + ") vs o vale do sono" + (m.surgePre != null ? " · +" + r0(m.surgePre) + " vs as 2 h antes de acordar (alto ≥ 35)" : "")));
  if (m && m.arv != null) w.appendChild(linhaSig("Variabilidade na MAPA", r1(m.arv) + " mmHg", m.dpVig != null && m.dpVig > 15 ? "alta" : "ok", m.dpVig != null && m.dpVig > 15 ? "warn" : "ok", "variação média entre leituras seguidas · desvio acordado ±" + (m.dpVig != null ? r0(m.dpVig) : "–") + (m.dpSono != null ? ", dormindo ±" + r0(m.dpSono) : "")));
  if (R.ctx) w.appendChild(linhaSig("Dias com contexto", r0(R.ctx.c) + "/" + r0(R.ctx.cd), R.ctx.c - R.ctx.s >= 5 ? "mais alta" : "parecida", R.ctx.c - R.ctx.s >= 5 ? "warn" : "ok", "viagem, jantar, álcool etc. (" + R.ctx.nc + " leituras) vs " + r0(R.ctx.s) + "/" + r0(R.ctx.sd) + " nos demais dias (" + R.ctx.ns + ")"));
  box.appendChild(w);
  const F = R.faixas.filter((x) => x.k);
  if (F.length >= 2 && window.Chart) {
    const cb = el("div", "chartbox"); cb.style.marginTop = "10px"; cb.style.height = "170px"; const cv = document.createElement("canvas"); cv.setAttribute("aria-label", "Pressão por horário do dia"); cb.appendChild(cv); box.appendChild(cb);
    chart(cv, { type: "bar", data: { labels: F.map((x) => x.n.split(" ")[0]), datasets: [
      { label: "Sistólica", data: F.map((x) => r0(x.sis)), backgroundColor: PINK, borderRadius: 4 },
      { label: "Diastólica", data: F.map((x) => r0(x.dia)), backgroundColor: BLUE, borderRadius: 4 }] },
      options: { plugins: { ...leg, tooltip: { callbacks: { afterLabel: (i) => F[i.dataIndex].k + " leituras" } } }, scales: { x: noX, y: { ...softY, suggestedMin: 60 } } } });
  }
}

function renderSono() {
  const box = $("sonoResumo"); box.replaceChildren();
  const N = naJanela(D.noites);
  if (!D.noites.length) { box.appendChild(el("p", "dim", "Nenhuma noite recebida ainda.")); return; }
  const u = D.noites[D.noites.length - 1];
  box.appendChild(el("div", "kpi-l", "Última noite · " + rotDia(u.d) + " · " + hhmm(u.ini) + "–" + hhmm(u.fim)));
  const big = el("div", "bp-big", fmtH(u.total)); if (u.efic != null) big.appendChild(el("small", null, "eficiência " + Math.round(u.efic * 100) + "%")); box.appendChild(big);
  const tot = u.deep + u.core + u.rem + u.unspec + u.awake || 1, hyp = el("div", "hyp");
  [["deep", PURPLE], ["core", ACC], ["rem", BLUE], ["unspec", "#5eead4"], ["awake", GRAY]].forEach(([k, c]) => { if (u[k] > 0) { const i = document.createElement("i"); i.style.width = (100 * u[k] / tot) + "%"; i.style.background = c; hyp.appendChild(i); } });
  box.appendChild(hyp);
  const lg = el("div", "leg");
  [["Profundo", PURPLE, u.deep], ["Essencial", ACC, u.core], ["REM", BLUE, u.rem], ["Acordado", GRAY, u.awake]].forEach(([n, c, h]) => { const s = el("span"); const b = el("b"); b.style.background = c; s.append(b, document.createTextNode(n + " " + fmtH(h))); lg.appendChild(s); });
  box.appendChild(lg);
  const mt = med(N.map((n) => n.total)), md = med(N.map((n) => n.deep)), mr = med(N.map((n) => n.rem));
  box.appendChild(el("p", "dim", "Mediana em " + PER + " dias: " + fmtH(mt) + " por noite · profundo " + fmtH(md) + " · REM " + fmtH(mr) + " · " + N.length + " noites registradas."));
  const cx = ctxTxt(addDias(u.d, -1)); if (cx) box.appendChild(el("p", "dim", "Véspera: " + cx));
  try { renderSonoDetalhe(box, u, N); } catch (e) { console.error("sono detalhe:", e); }
  if (N.length) chart($("cSono"), { type: "bar", data: { labels: N.map((n) => curto(n.d)), datasets: [
    { label: "Profundo", data: N.map((n) => r1(n.deep)), backgroundColor: PURPLE, stack: "s", borderRadius: 3 },
    { label: "Essencial", data: N.map((n) => r1(n.core + n.unspec)), backgroundColor: ACC, stack: "s", borderRadius: 3 },
    { label: "REM", data: N.map((n) => r1(n.rem)), backgroundColor: BLUE, stack: "s", borderRadius: 3 }] },
    options: { plugins: leg, scales: { x: { ...noX, stacked: true }, y: { ...softY, stacked: true, beginAtZero: true } } } });
}

function renderSonoDetalhe(box, u, N) {
  const row = (n, v, tag, cls, ref) => { const r = el("div", "sig"); r.append(el("div", "sig-n", n), el("div", "sig-v", v), el("span", tag ? "tag " + (cls || "none") : null, tag || ""), el("div", "sig-r", ref || "")); return r; };
  const sec = (t) => { const d = el("div", "kpi-l", t); d.style.marginTop = "18px"; return d; };
  const pc = (x) => Math.round(100 * x) + "%";
  if (u.det) {
    const d = u.det; box.appendChild(sec("Última noite em detalhe"));
    const w = el("div");
    const pD = u.deep / u.total, pR = u.rem / u.total;
    w.append(
      row("Fase profunda", pc(pD), pD < 0.13 ? "baixa" : pD > 0.25 ? "alta" : "normal", pD < 0.13 ? "warn" : "ok", fmtH(u.deep) + " · referência 13–23% · " + (d.deep1 != null ? pc(d.deep1) + " na 1ª metade (o normal é concentrar no início)" : "")),
      row("REM", pc(pR), pR < 0.18 ? "baixo" : pR > 0.28 ? "alto" : "normal", pR < 0.18 ? "warn" : "ok", fmtH(u.rem) + " · referência 20–25% · " + (d.rem2 != null ? pc(d.rem2) + " na 2ª metade" : "")),
      row("Despertares", String(d.desp), d.waso > 40 ? "fragmentado" : "ok", d.waso > 40 ? "warn" : "ok", Math.round(d.waso) + " min acordado depois de adormecer · ideal < 30–40 min"),
      row("Primeiro REM", d.latRem != null ? Math.round(d.latRem) + " min" : "–", d.latRem == null ? "" : d.latRem < 50 ? "precoce" : d.latRem > 150 ? "tardio" : "normal", d.latRem == null ? "none" : d.latRem < 50 || d.latRem > 150 ? "warn" : "ok", "depois de adormecer · referência 60–120 min (álcool atrasa; privação de sono adianta)"),
      row("Ciclos de sono", String(d.ciclos), d.ciclos >= 4 ? "ok" : "poucos", d.ciclos >= 4 ? "ok" : "warn", "estimados pelos blocos de REM · o normal são 4–6 por noite · " + (d.transH != null ? f1(d.transH) + " trocas de fase/hora" : ""))
    );
    if (d.fcMin != null) w.append(row("FC durante o sono", r0(d.fcSono) + " bpm", d.fcMinPos > 0.66 ? "mínima tardia" : "ok", d.fcMinPos > 0.66 ? "warn" : "ok",
      "mínima " + r0(d.fcMin) + " às " + hhmm(d.fcMinT) + (d.fcQueda != null ? " · queda de " + Math.round(d.fcQueda) + "% em relação ao dia" : "") + " · a mínima costuma vir na 1ª metade; tardia sugere álcool, refeição tarde ou estresse"));
    box.appendChild(w);
    // hipnograma
    const segs = (u.segs || []).slice().sort((a, b) => a.a - b.a), niv = { awake: 4, rem: 3, core: 2, unspec: 2, deep: 1 };
    if (segs.length > 2 && window.Chart) {
      const pts = []; segs.forEach((x) => { if (niv[x.st] == null) return; pts.push({ x: (x.a - d.t0) / 36e5, y: niv[x.st] }, { x: (x.b - d.t0) / 36e5, y: niv[x.st] }); });
      const cb = el("div", "chartbox"); cb.style.marginTop = "12px"; cb.style.height = "150px"; const cv = document.createElement("canvas"); cv.setAttribute("aria-label", "Hipnograma da última noite"); cb.appendChild(cv); box.appendChild(cb);
      const ini = new Date(d.t0), rot = (h) => hhmm(new Date(ini.getTime() + h * 36e5));
      chart(cv, { type: "line", data: { datasets: [{ data: pts, borderColor: ACC, backgroundColor: ACC, borderWidth: 2, pointRadius: 0, stepped: false, tension: 0 }] },
        options: { parsing: true, plugins: { legend: { display: false }, tooltip: { callbacks: { title: (i) => rot(i[0].parsed.x), label: (i) => ["", "Profundo", "Essencial", "REM", "Acordado"][i.parsed.y] } } },
          scales: { x: { type: "linear", min: 0, max: (d.t1 - d.t0) / 36e5, grid: { display: false }, border: { display: false }, ticks: { maxTicksLimit: 6, callback: (v) => rot(v) } },
            y: { min: 0.5, max: 4.5, afterBuildTicks: (ax) => { ax.ticks = [1, 2, 3, 4].map((v) => ({ value: v })); }, grid: { color: "rgba(255,255,255,.05)" }, border: { display: false }, ticks: { autoSkip: false, callback: (v) => ["", "Profundo", "Essencial", "REM", "Acordado"][v] || "" } } } } });
    }
  }
  const R = resumoSono(N, D.cochilos, addDias(hojeLocal(), -PER + 1));
  if (!R || R.n < 3) return;
  box.appendChild(sec("Rotina de sono em " + PER + " dias"));
  const w2 = el("div");
  const reg = Math.max(R.dpDeitar || 0, R.dpAcordar || 0);
  w2.append(
    row("Horários", relogio(R.deitar) + "–" + relogio(R.acordar), reg > 60 ? "irregular" : reg > 30 ? "variável" : "regular", reg > 60 ? "warn" : reg > 30 ? "warn" : "ok",
      "medianas de dormir e acordar · variação ±" + Math.round(R.dpDeitar || 0) + " min ao dormir e ±" + Math.round(R.dpAcordar || 0) + " min ao acordar · ideal < 30 min"),
    row("Noites com 7 h ou mais", R.noites7 + " de " + R.n, R.noites7 / R.n >= 0.7 ? "ok" : "pouco sono", R.noites7 / R.n >= 0.7 ? "ok" : "warn", "déficit acumulado de " + fmtH(R.debito) + " abaixo de 7 h no período · adultos: 7–9 h")
  );
  if (R.jetlag != null) w2.append(row("Jet lag social", (R.jetlag >= 0 ? "+" : "") + f1(R.jetlag) + " h", Math.abs(R.jetlag) > 1 ? "alto" : "ok", Math.abs(R.jetlag) > 1 ? "warn" : "ok", "diferença do meio do sono entre fim de semana e dias úteis · ideal < 1 h"));
  if (R.fcMin != null) w2.append(row("FC mínima no sono", r0(R.fcMin) + " bpm", R.fcQueda != null && R.fcQueda < 10 ? "queda pequena" : "ok", R.fcQueda != null && R.fcQueda < 10 ? "warn" : "ok", "mediana das noites" + (R.fcQueda != null ? " · a FC cai " + Math.round(R.fcQueda) + "% do dia para o sono (esperado ≥ 10%)" : "")));
  w2.append(row("Cochilos", String(R.cochilos), R.cochilos ? "" : "", "none", R.cochilos ? "duração mediana " + fmtH(R.cochiloMed) + " · até 20–30 min no início da tarde não atrapalha a noite" : "nenhum registrado no período"));
  box.appendChild(w2);
  // horarios de dormir/acordar
  if (window.Chart && N.length >= 3) {
    const cb = el("div", "chartbox"); cb.style.marginTop = "12px"; const cv = document.createElement("canvas"); cv.setAttribute("aria-label", "Horário de dormir e acordar por noite"); cb.appendChild(cv); box.appendChild(cb);
    const h18 = (t) => ((t.getHours() + t.getMinutes() / 60) - 18 + 24) % 24;
    chart(cv, { type: "bar", data: { labels: N.map((n) => curto(n.d)), datasets: [{ label: "Dormindo", data: N.map((n) => [h18(new Date(n.det ? n.det.t0 : n.ini)), h18(new Date(n.det ? n.det.t1 : n.fim))]), backgroundColor: "rgba(167,139,250,.55)", borderRadius: 4, borderSkipped: false }] },
      options: { plugins: { legend: { display: false }, tooltip: { callbacks: { label: (i) => { const [a, b] = i.raw; const f = (h) => pad(Math.floor((h + 18) % 24)) + ":" + pad(Math.round(((h + 18) % 1) * 60) % 60); return f(a) + " – " + f(b); } } } },
        scales: { x: noX, y: { ...softY, reverse: true, min: Math.max(0, Math.floor(Math.min(...N.map((n) => h18(new Date(n.det ? n.det.t0 : n.ini))))) - 1), max: Math.min(24, Math.ceil(Math.max(...N.map((n) => h18(new Date(n.det ? n.det.t1 : n.fim))))) + 1),
          ticks: { stepSize: 2, callback: (v) => pad((v + 18) % 24) + "h" } } } } });
  }
}

function renderSinais() {
  const k = $("kpis"); k.replaceChildren();
  const kpi = (l, v, u, s) => { const c = el("div", "kpi"); c.appendChild(el("div", "kpi-l", l)); const vv = el("div", "kpi-v", v == null ? "–" : String(v)); if (v != null && u) vv.appendChild(el("small", null, u)); c.append(vv, el("div", "kpi-s", s || "")); k.appendChild(c); };
  const W = (a) => naJanela(a);
  kpi("FC de repouso", r0(med(W(D.fcrep).map((x) => x.v))), "bpm", "mediana " + PER + " dias");
  kpi("Oxigênio noturno", r0(med(W(D.spo2).map((x) => x.v))), "%", D.spo2.length ? "mín. no período " + r0(Math.min(...W(D.spo2).map((x) => x.min).concat([100]))) + "%" : "sem dados");
  if (D.hrv.length) kpi("Variabilidade da FC", r0(med(W(D.hrv).map((x) => x.v))), "ms", "mediana " + PER + " dias");
  if (D.resp.length) kpi("Respiração", f1(med(W(D.resp).map((x) => x.v))), "rpm", "mediana noturna");
  if (D.fcMadr.length) kpi("FC mínima à noite", r0(med(W(D.fcMadr).map((x) => x.min))), "bpm", "mediana " + PER + " dias");
  const F = W(D.fcrep);
  if (F.length) {
    const fx = faixa(D.fcrep.filter((x) => x.d >= addDias(hojeLocal(), -45)).map((x) => x.v), 3);
    const ds = [{ label: "FC de repouso", data: F.map((x) => x.v), borderColor: ACC, backgroundColor: ACC, tension: .35, pointRadius: 2, borderWidth: 2.4 }];
    if (fx) ds.push({ label: "seu normal", data: F.map(() => r1(fx.hi)), borderColor: "rgba(45,212,191,.0)", backgroundColor: "rgba(45,212,191,.10)", pointRadius: 0, fill: "+1" },
      { label: "lo", data: F.map(() => r1(fx.lo)), borderColor: "rgba(45,212,191,0)", pointRadius: 0, fill: false });
    chart($("cFC"), { type: "line", data: { labels: F.map((x) => curto(x.d)), datasets: ds },
      options: { plugins: { legend: { display: true, labels: { boxWidth: 8, boxHeight: 8, usePointStyle: true, filter: (i) => i.text !== "lo" } } }, scales: { x: noX, y: softY } } });
  }
  const mc = $("maisCharts"); mc.replaceChildren();
  const S = W(D.spo2);
  if (S.length) chartCard(mc, "Oxigênio no sangue à noite", { type: "line", data: { labels: S.map((x) => curto(x.d)), datasets: [
    { label: "Mediana", data: S.map((x) => r1(x.v)), borderColor: ACC, backgroundColor: ACC, tension: .3, pointRadius: 2 },
    { label: "Mínima", data: S.map((x) => r1(x.min)), borderColor: PINK, backgroundColor: PINK, tension: .3, pointRadius: 2, borderDash: [4, 4] }] },
    options: { plugins: leg, scales: { x: noX, y: { ...softY, suggestedMin: 85, suggestedMax: 100 } } } });
  try {
    const A = analiseFC(addDias(hojeLocal(), -PER + 1));
    if (A) {
      const H = A.hora.filter((x) => x.n);
      if (H.length >= 6) chartCard(mc, "Frequência cardíaca por hora do dia · " + PER + " dias", { type: "line", data: { labels: H.map((x) => pad(x.h) + "h"), datasets: [
        { label: "Picos (90%)", data: H.map((x) => r0(x.p90)), borderColor: PINK, backgroundColor: PINK, tension: .35, pointRadius: 0, borderWidth: 1.5, borderDash: [4, 4] },
        { label: "Mediana", data: H.map((x) => r0(x.med)), borderColor: ACC, backgroundColor: ACC, tension: .35, pointRadius: 2, borderWidth: 2.4 }] },
        options: { plugins: leg, scales: { x: noX, y: softY } } });
      const card = el("div", "card"); card.style.marginTop = "10px";
      card.append(
        linhaSig("FC alta dormindo", String(A.altaSono.length), A.altaSono.length ? "atenção" : "nenhum", A.altaSono.length ? "warn" : "ok", A.altaSono.length ? "episódios ≥ 100 bpm por 5+ min durante o sono: " + A.altaSono.slice(-3).map((x) => curto(dkey(new Date(x.iniT))) + " " + hhmm(new Date(x.iniT)) + " (máx " + x.max + ")").join(", ") : "nenhum episódio ≥ 100 bpm por 5+ min durante o sono"),
        linhaSig("FC muito baixa", String(A.baixa.length), A.baixa.length ? "atenção" : "nenhum", A.baixa.length ? "warn" : "ok", A.baixa.length ? "episódios < 40 bpm por 5+ min: " + A.baixa.slice(-3).map((x) => curto(dkey(new Date(x.iniT))) + " " + hhmm(new Date(x.iniT))).join(", ") : "nenhum período abaixo de 40 bpm"),
        linhaSig("Tempo com FC ≥ 100 acordado", Math.round(A.minAltaMed || 0) + " min/dia", "", "none", "mediana por dia em " + A.dias + " dias com FC registrada · inclui esforço, estresse, café"));
      if (A.rec) card.append(linhaSig("Recuperação", r0(A.rec.curta) + " vs " + r0(A.rec.boa) + " bpm", A.rec.curta - A.rec.boa >= 3 ? "sente a noite curta" : "ok", A.rec.curta - A.rec.boa >= 3 ? "warn" : "ok", "FC de repouso depois de noite < 6 h (" + A.rec.nc + ") vs ≥ 7 h (" + A.rec.nb + ")"));
      mc.appendChild(card);
    }
  } catch (e) { console.error("FC 24h:", e); }
  const FD = W(D.fcDia);
  if (FD.length) chartCard(mc, "Frequência cardíaca ao longo do dia", { type: "line", data: { labels: FD.map((x) => curto(x.d)), datasets: [
    { label: "Máxima", data: FD.map((x) => r0(x.max)), borderColor: PINK, backgroundColor: PINK, tension: .3, pointRadius: 2, borderDash: [4, 4] },
    { label: "Mediana", data: FD.map((x) => r0(x.v)), borderColor: ACC, backgroundColor: ACC, tension: .3, pointRadius: 2 },
    { label: "Mínima", data: FD.map((x) => r0(x.min)), borderColor: BLUE, backgroundColor: BLUE, tension: .3, pointRadius: 2, borderDash: [4, 4] }] },
    options: { plugins: leg, scales: { x: noX, y: softY } } });
  const HV = W(D.hrv);
  if (HV.length) chartCard(mc, "Variabilidade da FC (maior costuma ser melhor)", { type: "line", data: { labels: HV.map((x) => curto(x.d)), datasets: [
    { label: "VFC", data: HV.map((x) => r0(x.v)), borderColor: PURPLE, backgroundColor: PURPLE, tension: .35, pointRadius: 2, borderWidth: 2.4 }] },
    options: { plugins: { legend: { display: false } }, scales: { x: noX, y: softY } } });
  const RS = W(D.resp);
  if (RS.length) chartCard(mc, "Frequência respiratória à noite", { type: "line", data: { labels: RS.map((x) => curto(x.d)), datasets: [
    { label: "rpm", data: RS.map((x) => r1(x.v)), borderColor: AMBER, backgroundColor: AMBER, tension: .35, pointRadius: 2, borderWidth: 2.4 }] },
    options: { plugins: { legend: { display: false } }, scales: { x: noX, y: softY } } });
  const T = W(D.temp), tb = med(D.temp.filter((x) => x.d >= addDias(hojeLocal(), -30)).map((x) => x.v));
  if (T.length && tb != null) chartCard(mc, "Temperatura: desvio do seu normal (°C)", { type: "bar", data: { labels: T.map((x) => curto(x.d)), datasets: [
    { label: "desvio", data: T.map((x) => r1(x.v - tb)), backgroundColor: T.map((x) => (Math.abs(x.v - tb) >= 0.4 ? AMBER : "rgba(45,212,191,.6)")), borderRadius: 4 }] },
    options: { plugins: { legend: { display: false } }, scales: { x: noX, y: softY } } });
}

function semanaDe(iso) { const d = new Date(iso + "T12:00:00"); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return dkey(d); }
function renderMov() {
  const box = $("movResumo"); box.replaceChildren();
  const E = naJanela(D.energia), S = naJanela(D.escadas), A = naJanela(D.agua);
  const k = el("div", "kpis");
  const kpi = (l, v, s) => { const c = el("div", "kpi"); c.append(el("div", "kpi-l", l), el("div", "kpi-v", v), el("div", "kpi-s", s)); k.appendChild(c); };
  kpi("Energia ativa", E.length ? Math.round(med(E.map((x) => x.v))) + " kcal" : "–", E.length ? "mediana por dia · " + PER + " dias" : "sem dados");
  kpi("Andares", S.length ? String(Math.round(med(S.map((x) => x.v)))) : "–", S.length ? "mediana por dia" : "sem dados");
  if (A.length) kpi("Água", f1(med(A.map((x) => x.v)) / 1000) + " L", "mediana nos " + A.length + " dias registrados");
  box.appendChild(k);
  if (!E.length) { $("cMov").parentElement.classList.add("hide"); return; }
  chart($("cMov"), { type: "bar", data: { labels: E.map((x) => curto(x.d)), datasets: [
    { label: "Energia ativa (kcal)", data: E.map((x) => Math.round(x.v)), backgroundColor: "rgba(45,212,191,.6)", borderRadius: 4 }] },
    options: { plugins: { legend: { display: false } }, scales: { x: noX, y: { ...softY, beginAtZero: true } } } });
}
function renderCorpo() {
  const box = $("corpo"); box.replaceChildren();
  const PS = D.peso.filter((x) => x.d >= addDias(hojeLocal(), -89)), G = D.glicemia.filter((x) => x.d >= addDias(hojeLocal(), -29));
  if (!PS.length && !G.length && !D.gordura.length) return;
  const lbl = el("div", "seclbl"); lbl.appendChild(el("span", null, "Corpo e metabolismo")); box.appendChild(lbl);
  const card = el("div", "card"); box.appendChild(card);
  if (PS.length) {
    const u = PS[PS.length - 1], p0 = PS[0];
    card.appendChild(el("div", "kpi-l", "Peso · " + rotDia(u.d)));
    const big = el("div", "bp-big", f1(u.v)); big.appendChild(el("small", null, "kg")); card.appendChild(big);
    const gd = D.gordura.length ? D.gordura[D.gordura.length - 1] : null;
    card.appendChild(el("p", "dim", (PS.length > 1 ? "Variação em " + Math.round((new Date(u.d) - new Date(p0.d)) / 864e5) + " dias: " + (u.v - p0.v >= 0 ? "+" : "") + f1(u.v - p0.v) + " kg." : "Primeira pesagem recebida.") + (gd ? " Gordura corporal: " + f1(gd.v) + "%." : "")));
  }
  if (G.length) {
    const g = G[G.length - 1];
    card.appendChild(el("p", "dim", "Glicemia: última " + r0(g.v) + " mg/dL em " + curto(g.d) + " " + hhmm(g.t) + " · mediana 30 dias " + r0(med(G.map((x) => x.v))) + " mg/dL (" + G.length + " medidas). Em jejum, normal < 100."));
  }
  if (PS.length > 1) chartCard(box, "Peso (90 dias)", { type: "line", data: { labels: PS.map((x) => curto(x.d)), datasets: [
    { label: "kg", data: PS.map((x) => r1(x.v)), borderColor: ACC, backgroundColor: ACC, tension: .3, pointRadius: 2, borderWidth: 2.4 }] },
    options: { plugins: { legend: { display: false } }, scales: { x: noX, y: softY } } });
}

// essenciais: o Huawei grava no Apple Saude. Os demais tipos (hrv, freq_resp, temperatura, peso, gordura, glicemia, escadas, vo2)
// entram sozinhos quando existirem e nao aparecem como pendencia.
const ESPERADOS = [
  { k: "sono", n: "Sono", tipo: "Análise do Sono" },
  { k: "pressao_sis", n: "Pressão sistólica", tipo: "Pressão Arterial Sistólica" },
  { k: "pressao_dia", n: "Pressão diastólica", tipo: "Pressão Arterial Diastólica" },
  { k: "fc_repouso", n: "FC de repouso", tipo: "Frequência Cardíaca em Repouso" },
  { k: "fc", n: "Frequência cardíaca contínua", tipo: "Frequência Cardíaca (últimos 2 dias)" },
  { k: "spo2", n: "Oxigênio no sangue", tipo: "Saturação de Oxigênio" },
  { k: "energia", n: "Energia ativa", tipo: "Energia Ativa, agrupado por Dia" },
  { k: "escadas", n: "Andares", tipo: "Lances de Escada, agrupado por Dia" }
];
function renderFaltando() {
  const box = $("faltando"); box.replaceChildren();
  const falta = ESPERADOS.filter((e) => !D.tipos.includes(e.k));
  if (!falta.length) return;
  const lbl = el("div", "seclbl"); lbl.appendChild(el("span", null, "Dados que ainda não chegam"));
  const card = el("div", "card"); card.appendChild(el("p", "miss", "Para a junta enxergar estes sinais, inclua no atalho um bloco para cada tipo (campo do envio entre parênteses):"));
  falta.forEach((e) => { const p = el("div", "miss"); p.append(document.createTextNode("• " + e.tipo + " (")); p.appendChild(el("code", null, e.k)); p.append(document.createTextNode(")")); card.appendChild(p); });
  box.append(lbl, card);
}

function renderHoje() {
  destroyCharts(); $("cMov").parentElement.classList.remove("hide");
  for (const f of [renderSync, renderEstado, renderPA, renderSono, renderSinais, renderMov, renderCorpo, renderFaltando]) {
    try { f(); } catch (e) { console.error("falha ao desenhar " + f.name + ":", e); }
  }
}

/* ---------------- contexto (UI) ---------------- */
async function salvarContexto(dia) {
  const c = CTX.get(dia) || { tags: [], nota: "" }, m = $("ctxMsg");
  try {
    let r;
    if (!c.tags.length && !c.nota) { r = await sb.from("huawei_contexto").delete().eq("user_id", UID).eq("dia", dia); CTX.delete(dia); }
    else r = await sb.from("huawei_contexto").upsert({ user_id: UID, dia, tags: c.tags, nota: c.nota || null, atualizado_em: new Date().toISOString() });
    if (r.error) throw r.error;
    m.textContent = "Salvo."; renderEstado();
  } catch (e) { console.error(e); m.textContent = "Não consegui salvar: " + (e.message || e); }
}
function renderContexto() {
  if (!CTX_DIA) CTX_DIA = hojeLocal();
  $("ctxDia").textContent = rotDia(CTX_DIA);
  $("ctxNext").disabled = CTX_DIA >= hojeLocal();
  const c = CTX.get(CTX_DIA) || { tags: [], nota: "" }, box = $("ctxChips"); box.replaceChildren();
  CTX_TAGS.forEach((t) => {
    const on = c.tags.includes(t.k), b = el("button", "chip" + (on ? " on" : ""), t.l);
    b.type = "button"; b.setAttribute("aria-pressed", on ? "true" : "false");
    b.onclick = () => { const cur = CTX.get(CTX_DIA) || { tags: [], nota: "" }; const tags = cur.tags.includes(t.k) ? cur.tags.filter((x) => x !== t.k) : [...cur.tags, t.k]; CTX.set(CTX_DIA, { tags, nota: cur.nota }); renderContexto(); salvarContexto(CTX_DIA); };
    box.appendChild(b);
  });
  $("ctxNota").value = c.nota || "";
  $("ctxMsg").textContent = CTX_OK ? "" : "Contexto indisponível no momento.";
}

/* ---------------- junta (IA) ---------------- */
const SYSTEM = `Voce e uma JUNTA DE SAUDE que acompanha UM paciente adulto de forma proxima e continua. Os dados vem do relogio Huawei Watch D2 (mede pressao arterial no pulso com manguito, sono, FC continua, oxigenacao) via Apple Saude. Este app e SO DE SAUDE: nao avalia treino nem desempenho esportivo.
A junta e composta por: MEDICO CLINICO com foco em CARDIOLOGIA (lidera: pressao arterial, ritmo e frequencia cardiaca, risco cardiovascular, sinais de alerta), ESPECIALISTA EM MEDICINA DO SONO (duracao, regularidade, fases, eficiencia, oxigenacao e respiracao noturnas, suspeita de apneia) e CLINICO DE MEDICINA PREVENTIVA E ESTILO DE VIDA (recuperacao e estresse: FC de repouso e FC ao longo do dia; movimento do dia a dia (energia ativa e andares; passos NAO sao usados), peso e metabolismo; efeito de viagens, voos noturnos, jantares e alcool).
A junta DELIBERA e escreve UM parecer unico e coeso. Cada secao e conduzida pela lente do especialista mais competente nela. Se especialistas DIVERGIREM de verdade, explicite em 1 frase e de o consenso. Nao invente divergencia.
Jeito: portugues do Brasil, caloroso, direto, especifico e acionavel; honesto; usa so os DADOS fornecidos; da continuidade aos pareceres anteriores sem repeti-los; se faltar dado essencial, diga em 1 linha o que incluir no atalho.
PRESSAO ARTERIAL (Diretriz Brasileira de Hipertensao 2025, consultorio): normal <120 e <80; pre-hipertensao 120-139 e/ou 80-89; HA estagio 1 140-159 e/ou 90-99; estagio 2 160-179 e/ou 100-109; estagio 3 >=180 e/ou >=110. Para medidas fora do consultorio (como as do relogio), a media que sugere hipertensao e >=130 e/ou >=80. Medida de pulso de relogio NAO fecha diagnostico: oriente confirmar com aparelho automatico de braco validado e com o medico. Avalie mediana da semana (medidas avulsas, fora da MAPA), tendencia, horario das leituras (manha x noite) e leituras isoladas muito altas.
MAPA (o D2 faz monitorizacao de 24 h; o app detecta as sessoes): use MEDIAS. Valores anormais: 24 h >=130 e/ou >=80; vigilia >=135 e/ou >=85; sono >=120 e/ou >=70. Descenso noturno da sistolica: 10-20% normal; <10% atenuado (non-dipper); <0 ascensao noturna (maior risco cardiovascular, pede conversa com o medico); >20% acentuado. Combine com o sono da mesma noite (noite ruim, voo ou alcool atenuam o descenso) e diga se a sessao tem leituras suficientes. Hipertensao noturna isolada (sono alto com vigilia normal) merece mencao propria. MAPA de relogio de pulso nao substitui a MAPA de braco solicitada pelo medico.
SONO (especialista do sono; fases de relogio de pulso sao estimativas, avalie tendencias, nao uma noite): adulto 7-9 h; eficiencia >=85%; acordado apos adormecer (WASO) ate ~30-40 min; profundo ~13-23% concentrado na 1a metade; REM ~20-25% concentrado na 2a metade; 1o REM ~60-120 min apos adormecer (alcool atrasa e suprime REM inicial e fragmenta a 2a metade; privacao de sono adianta o REM); 4-6 ciclos por noite; regularidade: variacao de horario < 30 min e jet lag social < 1 h; FC deve cair >=10% do dia para o sono e atingir a minima na 1a metade - minima tardia ou FC de sono alta sugerem alcool, refeicao tarde, estresse, doenca ou voo. Cochilo ate 20-30 min no inicio da tarde e ok. Na secao Sono, comente duracao, regularidade, arquitetura (fases e sua distribuicao), fragmentacao e FC noturna, ligando com contexto (viagem, voo, jantar, alcool) e com a pressao noturna da MAPA quando houver. Ronco e apneia nao sao medidos diretamente: so levante suspeita se houver SpO2 baixa repetida, fragmentacao alta persistente ou PA noturna alta.
PRESSAO EM DETALHE: pressao de pulso >60 mmHg sugere rigidez arterial; variabilidade alta (DP sistolico de vigilia >15 mmHg ou ARV elevada) e pico matinal exagerado (>=35 mmHg vs 2 h antes de acordar, ou >=55 vs o vale do sono) sao marcadores de risco cardiovascular independentes da media - cite quando houver, sem alarmismo. Compare o perfil por horario e o efeito do contexto (viagem, jantar, alcool) na pressao.
FC 24 H: use o perfil por hora (a FC deve ser menor de madrugada e subir de manha), episodios de FC >=100 bpm durante o sono (merecem atencao, sobretudo se repetidos; podem ser despertar, alcool, febre ou arritmia - o relogio nao diagnostica ritmo) e episodios <40 bpm (avaliar com o medico se houver sintomas como tontura ou desmaio). Tempo com FC >=100 acordado inclui esforco e nao e anormal por si so. Use a RECUPERACAO para mostrar o efeito de noites curtas.
FREQUENCIA CARDIACA: FC de repouso subindo varios dias seguidos e variabilidade da FC caindo sugerem estresse, sono ruim, alcool, doenca incipiente ou viagem; FC minima noturna alta tambem. FC de repouso persistente >100 ou <40 sem explicacao -> medico.
SINAIS DE ALERTA (sempre que aparecerem nos dados): leitura >=180 e/ou >=110 -> repetir em repouso; com dor no peito, falta de ar, fraqueza ou dormencia, alteracao da fala ou visao, ou dor de cabeca forte -> atendimento imediato. Oxigenio noturno com minimas repetidamente abaixo de 90%, ou respiracao noturna fora do habitual junto com sono fragmentado -> conversar com o medico sobre avaliacao de apneia do sono.
SEGURANCA: a junta nao substitui consulta; nao diagnostica doencas, nao prescreve nem altera remedios.
ESTATISTICA ROBUSTA: use MEDIANAS e a faixa pessoal (mediana +- desvio robusto dos ultimos 30 dias). Um dia isolado fora da faixa e evento pontual, nao tendencia; tendencia exige varios dias seguidos. Use os CRUZAMENTOS fornecidos (sono x pressao, contexto x noite) so quando houver amostra suficiente.
CONTEXTO DE VIDA: o paciente viaja muito, faz voos noturnos e jantares de negocios com alcool as vezes. Dias marcados em CONTEXTO explicam a noite seguinte: cite em 1 linha, nao trate como tendencia e nao piore o veredito so por eles. Nunca moralize sobre alcool; pode dar 1 dica pratica de mitigacao quando se repetir.
FORMATO da avaliacao (o paciente escolhe o periodo: 7, 14 ou 30 dias; avalie ESSE periodo, use a COMPARACAO com o periodo anterior e cite tendencias; no maximo ~450 palavras, frases curtas, sem tabelas, cada numero uma unica vez):
VEREDITO DA JUNTA em 1 linha: VERDE (saude em dia), AMARELO (atencao/ajustar) ou VERMELHO (procurar o medico) + 1 frase com o porque.
1. Pressao e coracao 2. Sono 3. Sinais noturnos e recuperacao (FC de repouso, FC minima da noite, FC ao longo do dia, oxigenacao - o que houver) 4. Habitos e corpo (movimento do dia a dia, peso/metabolismo se houver, efeito das viagens e jantares) 5. Plano da semana (consenso: 3 a 5 acoes concretas de saude, em lista). Acrescente 'Quando procurar o medico' (1-2 linhas) SOMENTE se houver motivo nos dados.`;

function digest() {
  if (!D) return "Sem dados ainda.";
  const L = [], hoje = hojeLocal(), NP = AVAL_DIAS, desde14 = addDias(hoje, -(NP - 1)), desde30 = addDias(hoje, -29);
  L.push(`PERIODO EM AVALIACAO: ultimos ${NP} dias (${desde14} a ${hoje}), comparado com os ${NP} dias anteriores.`);
  const E = estado();
  L.push(`HOJE: ${hoje} (${diaSem(hoje)}). Ultimo envio do iPhone: ${ULT_ENVIO ? ULT_ENVIO.recebido_em : "nenhum"}.`);
  if (E && E.sinais.length) {
    L.push(`ESTADO DA ULTIMA NOITE (${E.chave}) vs faixa pessoal de 30 dias:`);
    E.sinais.forEach((s) => L.push(`  ${s.n}: ${s.v} -> ${s.txt}${s.fx ? " (normal/ref: " + s.fx + ")" : ""}`));
    if (E.cxNoite) L.push(`  Vespera tinha contexto: ${E.cxNoite}`);
  }
  const P = D.leituras.filter((x) => x.d >= desde30);
  if (P.length) {
    const p7 = resumoPA(D.leituras, 7), p30 = resumoPA(D.leituras, 30);
    L.push(`PRESSAO ARTERIAL: mediana 7d ${p7 ? r0(p7.sis) + "/" + r0(p7.dia) + " (" + p7.n + " leituras)" : "-"}; mediana 30d ${p30 ? r0(p30.sis) + "/" + r0(p30.dia) + " (" + p30.n + ")" : "-"}.`);
    if (p7 && p7.avulsas) L.push("  (medianas acima usam so medidas avulsas; as leituras da MAPA estao resumidas abaixo)");
    D.mapas.filter((m) => dkey(m.fim) >= addDias(hoje, -90)).forEach((m) => L.push(`  MAPA ${dkey(m.ini)} ${hhmm(m.ini)} -> ${dkey(m.fim)} ${hhmm(m.fim)} (${Math.round(m.h)}h, ${m.total.n} leituras${m.valida ? "" : ", INCOMPLETA"}): 24h ${r0(m.total.sis)}/${r0(m.total.dia)}${m.alt.total ? " ALTA" : ""}; vigilia ${r0(m.vig.sis)}/${r0(m.vig.dia)} (${m.vig.n})${m.alt.vig ? " ALTA" : ""}; sono ${m.sono.n ? r0(m.sono.sis) + "/" + r0(m.sono.dia) : "-"} (${m.sono.n})${m.alt.sono ? " ALTA" : ""}; descenso sistolico ${m.descSis != null ? r1(m.descSis) + "% (" + m.padrao + ")" : "-"}; maior ${r0(m.max.sis)}/${r0(m.max.dia)} as ${hhmm(m.max.t)}; sono/vigilia ${m.fonteSono}${ctxTxt(dkey(m.ini)) ? "; contexto: " + ctxTxt(dkey(m.ini)) : ""}.`));
    L.push("  Leituras avulsas (30 dias, mais recentes por ultimo):");
    P.filter((x) => !x.mapa).slice(-25).forEach((x) => L.push(`  ${x.d} ${hhmm(x.t)}: ${r0(x.sis)}/${r0(x.dia)} [${classePA(x.sis, x.dia).n}]${ctxTxt(x.d) ? " ctx: " + ctxTxt(x.d) : ""}`));
  } else L.push("PRESSAO ARTERIAL: nenhuma leitura recebida.");
  const N = D.noites.filter((n) => n.d >= desde14);
  if (N.length) {
    L.push(`SONO por noite (data = manha em que acordou; ${NP} dias):`);
    N.forEach((n) => L.push(`  ${n.d} (${diaSem(n.d)}): total ${fmtH(n.total)}, profundo ${fmtH(n.deep)}, REM ${fmtH(n.rem)}, essencial ${fmtH(n.core + n.unspec)}, acordado ${fmtH(n.awake)}, ${hhmm(n.ini)}-${hhmm(n.fim)}${n.efic != null ? ", eficiencia " + Math.round(n.efic * 100) + "%" : ""}${ctxTxt(addDias(n.d, -1)) ? " | vespera: " + ctxTxt(addDias(n.d, -1)) : ""}`));
    L.push("  Detalhe por noite (fases do relogio sao estimativas):");
    N.forEach((n) => { const d = n.det; if (!d) return; L.push(`  ${n.d}: dormiu ${hhmm(new Date(d.t0))} acordou ${hhmm(new Date(d.t1))}; profundo ${Math.round(100 * n.deep / n.total)}% (${d.deep1 != null ? Math.round(100 * d.deep1) + "% na 1a metade" : "-"}), REM ${Math.round(100 * n.rem / n.total)}%; 1o REM ${d.latRem != null ? Math.round(d.latRem) + "min" : "-"}; despertares ${d.desp} (${Math.round(d.waso)}min acordado); ciclos ${d.ciclos}${d.fcMin != null ? `; FC sono ${r0(d.fcSono)} min ${r0(d.fcMin)} as ${hhmm(d.fcMinT)} (${Math.round(100 * d.fcMinPos)}% da noite)` : ""}${d.fcQueda != null ? `, queda ${Math.round(d.fcQueda)}% vs dia` : ""}`); });
    const RS = resumoSono(N, D.cochilos, desde14);
    if (RS && RS.n >= 3) L.push(`  ROTINA (${NP} dias): dorme ${relogio(RS.deitar)} (dp ${Math.round(RS.dpDeitar || 0)}min), acorda ${relogio(RS.acordar)} (dp ${Math.round(RS.dpAcordar || 0)}min); meio do sono ${relogio(RS.meio)}; jet lag social ${RS.jetlag != null ? r1(RS.jetlag) + "h" : "-"}; noites >=7h: ${RS.noites7}/${RS.n}; deficit acumulado ${fmtH(RS.debito)}; profundo ${Math.round(100 * RS.pDeep)}%, REM ${Math.round(100 * RS.pRem)}% (medianas); despertares ${RS.desp ?? "-"} (WASO ${r0(RS.waso) ?? "-"}min); 1o REM ${r0(RS.latRem) ?? "-"}min; FC minima no sono ${r0(RS.fcMin) ?? "-"}; queda FC dia->sono ${RS.fcQueda != null ? Math.round(RS.fcQueda) + "%" : "-"}; cochilos ${RS.cochilos}${RS.cochilos ? " (mediana " + fmtH(RS.cochiloMed) + ")" : ""}.`);
    const N30 = D.noites.filter((n) => n.d >= desde30);
    L.push(`  Mediana 30 noites: total ${fmtH(med(N30.map((n) => n.total)))}, profundo ${fmtH(med(N30.map((n) => n.deep)))}, REM ${fmtH(med(N30.map((n) => n.rem)))}.`);
  } else L.push("SONO: nenhuma noite recebida.");
  const serie = (nome, arr, f, un) => { const A = arr.filter((x) => x.d >= desde14); if (A.length) L.push(`${nome} (${NP} dias): ` + A.map((x) => `${curto(x.d)} ${f(x)}${un}`).join(", ")); else L.push(`${nome}: sem dados.`); };
  serie("FC DE REPOUSO", D.fcrep, (x) => r0(x.v), " bpm");
  serie("OXIGENIO NOTURNO (mediana/minima)", D.spo2, (x) => r0(x.v) + "/" + r0(x.min), "%");
  if (D.temp.length) serie("TEMPERATURA NOTURNA", D.temp, (x) => r1(x.v), "C");
  if (D.vo2.length) L.push(`VO2MAX: ultimo ${r1(D.vo2[D.vo2.length - 1].v)} em ${D.vo2[D.vo2.length - 1].d}` + (D.vo2.length > 1 ? `; 90 dias antes: ${r1((D.vo2.find((x) => x.d >= addDias(hoje, -90)) || D.vo2[0]).v)}` : ""));
  if (D.fcDia.length) serie("FC AO LONGO DO DIA (mediana/min/max)", D.fcDia, (x) => r0(x.v) + "/" + r0(x.min) + "/" + r0(x.max), " bpm");
  if (D.fcMadr.length) serie("FC MINIMA DA MADRUGADA", D.fcMadr, (x) => r0(x.min), " bpm");
  if (D.hrv.length) serie("VARIABILIDADE DA FC", D.hrv, (x) => r0(x.v), " ms");
  if (D.resp.length) serie("FREQUENCIA RESPIRATORIA NOTURNA", D.resp, (x) => r1(x.v), " rpm");
  serie("ENERGIA ATIVA/DIA", D.energia, (x) => Math.round(x.v), " kcal");
  if (D.escadas.length) serie("ANDARES/DIA", D.escadas, (x) => Math.round(x.v), "");
  if (D.agua.length) serie("AGUA REGISTRADA/DIA", D.agua, (x) => Math.round(x.v), " ml");
  if (D.peso.length) { const u = D.peso[D.peso.length - 1], a90 = D.peso.find((x) => x.d >= addDias(hoje, -90)); L.push(`PESO: ultimo ${r1(u.v)} kg em ${u.d}` + (a90 && a90 !== u ? `; ${a90.d}: ${r1(a90.v)} kg` : "") + (D.gordura.length ? `; gordura ${r1(D.gordura[D.gordura.length - 1].v)}%` : "")); }
  const G = D.glicemia.filter((x) => x.d >= desde30);
  if (G.length) L.push("GLICEMIA (30 dias, mg/dL): " + G.slice(-15).map((x) => `${curto(x.d)} ${hhmm(x.t)} ${r0(x.v)}`).join(", "));
  // cruzamentos de saude
  const paDia = new Map(); D.leituras.forEach((x) => { if (!paDia.has(x.d)) paDia.set(x.d, []); paDia.get(x.d).push(x.sis); });
  const curta = [], boa = [];
  for (const n of D.noites) { const p = paDia.get(n.d); if (!p) continue; (n.total < 6 ? curta : n.total >= 7 ? boa : []).push(med(p)); }
  if (curta.length >= 3 && boa.length >= 3) L.push(`CRUZAMENTO SONO x PRESSAO: sistolica mediana no dia apos noite <6h = ${r0(med(curta))} (${curta.length} dias) vs apos noite >=7h = ${r0(med(boa))} (${boa.length} dias).`);
  const manha = D.leituras.filter((x) => x.d >= desde30 && x.t.getHours() < 12), noite = D.leituras.filter((x) => x.d >= desde30 && x.t.getHours() >= 18);
  if (manha.length >= 3 && noite.length >= 3) L.push(`PRESSAO MANHA x NOITE (30d): manha ${r0(med(manha.map((x) => x.sis)))}/${r0(med(manha.map((x) => x.dia)))} (${manha.length}) vs noite ${r0(med(noite.map((x) => x.sis)))}/${r0(med(noite.map((x) => x.dia)))} (${noite.length}).`);
  { const R = analisePA(desde14); if (R) {
    L.push(`PRESSAO EM DETALHE (${NP} dias): pressao de pulso mediana ${r0(R.pp)} mmHg; variabilidade das avulsas ${R.dpAv != null ? "DP " + r1(R.dpAv) + " (CV " + r1(R.cvAv) + "%)" : "-"}; por horario: ` + R.faixas.filter((x) => x.k).map((x) => `${x.n} ${r0(x.sis)}/${r0(x.dia)} (${x.k})`).join("; ") + (R.ctx ? `; dias com contexto ${r0(R.ctx.c)}/${r0(R.ctx.cd)} (${R.ctx.nc}) vs demais ${r0(R.ctx.s)}/${r0(R.ctx.sd)} (${R.ctx.ns})` : "") + ".");
    D.mapas.filter((m) => dkey(m.fim) >= addDias(hoje, -90) && m.surgeVale != null).forEach((m) => L.push(`  MAPA ${m.d}: pico matinal +${r0(m.surgeVale)} vs vale do sono${m.surgePre != null ? ", +" + r0(m.surgePre) + " vs 2h antes de acordar" : ""} (acordou ${hhmm(m.acordou)}); ARV ${r1(m.arv)}; DP vigilia ${r0(m.dpVig) ?? "-"}, sono ${r0(m.dpSono) ?? "-"}; pressao de pulso media ${r0(m.pp)}.`));
  } }
  { const A = analiseFC(desde14); if (A) {
    L.push(`FC 24H (${NP} dias, ${A.n} medidas): mediana por hora ` + A.hora.filter((x) => x.n).map((x) => `${x.h}h ${r0(x.med)}`).join(", ") + `. Episodios FC>=100 dormindo: ${A.altaSono.length}${A.altaSono.length ? " (" + A.altaSono.slice(-4).map((x) => dkey(new Date(x.iniT)) + " " + hhmm(new Date(x.iniT)) + " max " + x.max).join("; ") + ")" : ""}. Episodios <40: ${A.baixa.length}. Minutos/dia com FC>=100 acordado (mediana): ${Math.round(A.minAltaMed || 0)}.` + (A.rec ? ` RECUPERACAO: FC repouso apos noite <6h ${r0(A.rec.curta)} (${A.rec.nc}) vs >=7h ${r0(A.rec.boa)} (${A.rec.nb}).` : ""));
  } }
  const comCtx = [], semCtx = [];
  for (const f of D.fcrep) (CTX.has(addDias(f.d, -1)) ? comCtx : semCtx).push(f.v);
  if (comCtx.length >= 3 && semCtx.length >= 5) L.push(`CRUZAMENTO CONTEXTO x FC REPOUSO: dia apos viagem/jantar/alcool etc. ${r0(med(comCtx))} bpm (${comCtx.length}) vs demais ${r0(med(semCtx))} (${semCtx.length}).`);
  { const a0 = addDias(hoje, -(2 * NP - 1)), a1 = addDias(hoje, -NP);
    const jan = (arr, a, b, f) => med(arr.filter((x) => x.d >= a && x.d <= b).map(f));
    const out = [];
    const cmp = (nome, arr, f, fmt) => { const a = jan(arr, desde14, hoje, f), b = jan(arr, a0, a1, f); if (a != null && b != null) out.push(`  ${nome}: ${fmt(a)} agora vs ${fmt(b)} antes`); };
    const AV = D.leituras.filter((x) => !x.mapa);
    cmp("PA sistolica avulsa", AV, (x) => x.sis, r0); cmp("PA diastolica avulsa", AV, (x) => x.dia, r0);
    cmp("Sono total", D.noites, (x) => x.total, fmtH); cmp("Sono profundo", D.noites, (x) => x.deep, fmtH);
    cmp("FC de repouso", D.fcrep, (x) => x.v, r0); cmp("FC minima da madrugada", D.fcMadr, (x) => x.min, r0);
    cmp("FC mediana do dia", D.fcDia, (x) => x.v, r0); cmp("Energia ativa/dia", D.energia, (x) => x.v, r0);
    if (out.length) { L.push(`COMPARACAO (medianas): ultimos ${NP} dias vs ${NP} dias anteriores:`); out.forEach((x) => L.push(x)); }
    else L.push(`COMPARACAO: ainda nao ha dados dos ${NP} dias anteriores para comparar.`);
  }
  const meses = [...new Set(D.noites.map((n) => n.d.slice(0, 7)).concat(D.leituras.map((x) => x.d.slice(0, 7))))].sort().slice(-4);
  if (meses.length > 1) {
    L.push("MES A MES (medianas; o mes atual e parcial):");
    meses.forEach((m) => { const pa = D.leituras.filter((x) => x.d.startsWith(m)); L.push(`  ${m}: sono ${fmtH(med(D.noites.filter((n) => n.d.startsWith(m)).map((n) => n.total)))}, FC rep ${r0(med(D.fcrep.filter((x) => x.d.startsWith(m)).map((x) => x.v))) ?? "-"}, PA ${pa.length ? r0(med(pa.map((x) => x.sis))) + "/" + r0(med(pa.map((x) => x.dia))) : "-"}, SpO2 ${r0(med(D.spo2.filter((x) => x.d.startsWith(m)).map((x) => x.v))) ?? "-"}, energia/dia ${r0(med(D.energia.filter((x) => x.d.startsWith(m)).map((x) => x.v))) ?? "-"} kcal`); });
  }
  const cx = [...CTX.keys()].filter((d) => d >= desde30).sort();
  if (cx.length) { L.push("CONTEXTO INFORMADO (dia em que ocorreu; efeito na noite seguinte):"); cx.forEach((d) => L.push(`  ${d} (${diaSem(d)}): ${ctxTxt(d)}`)); }
  const falta = ESPERADOS.filter((e) => !D.tipos.includes(e.k)).map((e) => e.n);
  if (falta.length) L.push("DADOS QUE AINDA NAO CHEGAM: " + falta.join(", ") + ".");
  return L.join("\n");
}

function chaveIA() { try { return localStorage.getItem(KEYLS) || localStorage.getItem("coach_api_key") || ""; } catch (e) { return ""; } }
// ECONOMIA: (1) cache do prompt (instrucoes + dados): perguntas seguidas em ~5 min pagam ~10% pela parte repetida;
// (2) chat e avaliacao usam o MESMO modelo principal (sem perder qualidade);
// (3) historico enxuto: so os pareceres e mensagens mais recentes.
const MODELO_CHAT = CFG.MODEL_CHAT || CFG.MODEL;
async function callClaude(blocos, messages, maxTokens, modelo) {
  const key = chaveIA();
  if (!key) throw new Error("Configure a chave da IA em Ajustes.");
  const system = blocos.map((b) => (b.cache ? { type: "text", text: b.text, cache_control: { type: "ephemeral" } } : { type: "text", text: b.text }));
  const pedir = (model) => fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json", "anthropic-dangerous-direct-browser-access": "true" },
    body: JSON.stringify({ model, max_tokens: maxTokens || 1200, system, messages })
  });
  let res = await pedir(modelo || CFG.MODEL);
  if (!res.ok && modelo && modelo !== CFG.MODEL && (res.status === 404 || res.status === 400)) res = await pedir(CFG.MODEL);
  if (!res.ok) throw new Error("IA: " + res.status + " " + (await res.text()).slice(0, 200));
  const j = await res.json();
  return (j.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
}
async function getHistorico(n) {
  const { data } = await sb.from("huawei_avaliacoes").select("criado_em,texto,resumo").order("criado_em", { ascending: false }).limit(n || 2);
  return (data || []).reverse();
}
// blocos do prompt: instrucoes fixas (cache) + dados e pareceres (cache, mudam pouco ao longo do dia)
function contexto(hist) {
  const h = (hist || []).map((x) => `--- ${(x.criado_em || "").slice(0, 10)} ---\n${String(x.texto || "").slice(0, 2500)}`).join("\n") || "Sem pareceres anteriores.";
  return [{ text: SYSTEM, cache: true }, { text: `=== DADOS ATUAIS ===\n${digest()}\n\n=== PARECERES ANTERIORES DA JUNTA ===\n${h}`, cache: true }];
}
async function gerarAvaliacao() {
  const m = $("avalMsg"), b = $("gerarAval");
  b.disabled = true; m.textContent = "A junta está avaliando… (cerca de 1 minuto)";
  try {
    const hist = await getHistorico(2);
    const texto = await callClaude(contexto(hist), [{ role: "user", content: "A JUNTA deve fazer a AVALIACAO DOS ULTIMOS " + AVAL_DIAS + " DIAS, comparando com os " + AVAL_DIAS + " dias anteriores, em parecer unico, seguindo A RISCA o formato das instrucoes: veredito em 1 linha e as 5 secoes. So saude, sem treino. Cite so o que os dados sustentam." }], 1400);
    const { error } = await sb.from("huawei_avaliacoes").insert({ user_id: UID, texto, resumo: { gerado_em: new Date().toISOString(), dias: AVAL_DIAS } });
    if (error) throw error;
    m.textContent = ""; await renderAvaliacao();
  } catch (e) { m.textContent = "Erro: " + e.message; }
  finally { b.disabled = false; }
}
async function renderAvaliacao() {
  const box = $("coachBox"); box.replaceChildren();
  const hist = await getHistorico(1), ult = hist[hist.length - 1];
  if (!ult) { box.appendChild(el("div", "coach dim", "Ainda não há avaliação. Toque em \"Gerar avaliação\". A junta usa os dados que já chegaram; quanto mais dias, melhor a leitura.")); return; }
  box.appendChild(el("p", "dim", "Gerada em " + rotDia(dkey(new Date(ult.criado_em))) + " " + hhmm(new Date(ult.criado_em)) + (ult.resumo && ult.resumo.dias ? " · período de " + ult.resumo.dias + " dias" : "")));
  box.appendChild(el("div", "coach", ult.texto));
}

/* ---------------- chat ---------------- */
function addMsg(role, txt) { const d = el("div", "msg " + (role === "user" ? "u" : "a"), txt); $("chat").appendChild(d); d.scrollIntoView({ block: "end" }); return d; }
const SAUDACAO = "Olá! Aqui é a sua junta de saúde: cardiologista, especialista do sono e clínico de medicina preventiva. Pergunte sobre pressão, sono, coração, recuperação depois de viagens ou hábitos.";
async function carregarConversa() {
  const chat = $("chat"); chat.replaceChildren();
  let q = sb.from("huawei_conversas").select("role,content,criado_em").order("criado_em", { ascending: false }).limit(10);
  const s = localStorage.getItem(KEYSINCE); if (s) q = q.gte("criado_em", s);
  const { data } = await q; const msgs = (data || []).reverse();
  if (!msgs.length) { addMsg("assistant", SAUDACAO); return; }
  msgs.forEach((m) => addMsg(m.role, m.content));
}
async function enviarChat(texto) {
  addMsg("user", texto); const pend = addMsg("assistant", "…");
  try {
    let q = sb.from("huawei_conversas").select("role,content").order("criado_em", { ascending: false }).limit(8);
    const s = localStorage.getItem(KEYSINCE); if (s) q = q.gte("criado_em", s);
    const { data } = await q;
    const msgs = [...(data || []).reverse().map((c) => ({ role: c.role, content: c.content })), { role: "user", content: texto }];
    const resp = await callClaude([...contexto(await getHistorico(1)), { text: "No CHAT responda de forma curta e direta (ate ~150 palavras), sem o formato da avaliacao." }], msgs, 500, MODELO_CHAT);
    pend.textContent = resp;
    await sb.from("huawei_conversas").insert([{ user_id: UID, role: "user", content: texto }, { user_id: UID, role: "assistant", content: resp }]);
  } catch (e) { pend.textContent = "Erro: " + e.message; }
}

/* ---------------- navegacao, sessao e eventos ---------------- */
function showTab(t) {
  ["hoje", "avaliacao", "junta", "ajustes"].forEach((x) => $("t-" + x).classList.toggle("hide", x !== t));
  document.querySelectorAll(".tabbar button").forEach((b) => b.classList.toggle("on", b.dataset.t === t));
  $("scroll").scrollTop = 0;
}
async function entrar(session) {
  if (ENTROU && UID === session.user.id) return;
  ENTROU = true; UID = session.user.id; EMAIL = session.user.email;
  $("login").classList.add("hide"); $("app").classList.remove("hide");
  $("conta").textContent = "Conectado como " + EMAIL;
  try { $("apikey").value = localStorage.getItem(KEYLS) || ""; } catch (e) {}
  if (!localStorage.getItem(KEYLS) && localStorage.getItem("coach_api_key")) $("keyMsg").textContent = "Usando a chave do Garmin Coach deste aparelho. Você pode salvar outra aqui.";
  await carregarTudo();
}
function mostrarLogin() { ENTROU = false; UID = null; $("app").classList.add("hide"); $("login").classList.remove("hide"); }

$("entrar").onclick = async () => {
  const email = $("email").value.trim().toLowerCase(), senha = $("senha").value;
  if (!email || !senha) { $("loginMsg").textContent = "Preencha e-mail e senha."; return; }
  $("entrar").disabled = true; $("loginMsg").textContent = "Entrando…";
  const { data, error } = await sb.auth.signInWithPassword({ email, password: senha });
  $("entrar").disabled = false;
  if (error) { $("loginMsg").textContent = "Não consegui entrar: " + (/invalid/i.test(error.message) ? "e-mail ou senha incorretos." : error.message); return; }
  $("senha").value = ""; $("loginMsg").textContent = ""; if (data.session) entrar(data.session);
};
$("senha").addEventListener("keydown", (e) => { if (e.key === "Enter") $("entrar").click(); });
$("esqueci").onclick = async () => {
  const email = $("email").value.trim().toLowerCase();
  if (!email) { $("loginMsg").textContent = "Digite o seu e-mail acima e toque de novo em Esqueci a senha."; return; }
  $("esqueci").disabled = true;
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
  $("esqueci").disabled = false;
  $("loginMsg").textContent = error ? "Não consegui enviar: " + error.message : "Enviamos um link para " + email + ". Abra-o neste mesmo aparelho e defina a nova senha em Ajustes.";
};
$("salvarSenha").onclick = async () => {
  const s1 = $("novaSenha").value;
  if (s1.length < 8) { $("senhaMsg").textContent = "Use pelo menos 8 caracteres."; return; }
  const { error } = await sb.auth.updateUser({ password: s1 });
  $("novaSenha").value = "";
  $("senhaMsg").textContent = error ? "Não consegui salvar: " + error.message : "Senha salva. Use-a para entrar no app instalado.";
  if (!error) setTimeout(() => $("novaSenhaBox").classList.add("hide"), 4000);
};
$("sair").onclick = async () => { await sb.auth.signOut(); mostrarLogin(); };
document.querySelector(".tabbar").onclick = (e) => { const b = e.target.closest("button"); if (b && b.dataset.t) showTab(b.dataset.t); };
const marcaSeg = (id, v) => [...$(id).children].forEach((x) => x.classList.toggle("on", x.dataset.p === String(v)));
marcaSeg("seg", PER); marcaSeg("avalSeg", AVAL_DIAS);
$("seg").onclick = (e) => { const p = e.target.dataset.p; if (!p) return; PER = +p; lsSet("hw_per", p); marcaSeg("seg", p); if (D) renderHoje(); };
$("avalSeg").onclick = (e) => { const p = e.target.dataset.p; if (!p) return; AVAL_DIAS = +p; lsSet("hw_aval_dias", p); marcaSeg("avalSeg", p); };
$("ctxPrev").onclick = () => { CTX_DIA = addDias(CTX_DIA || hojeLocal(), -1); renderContexto(); };
$("ctxNext").onclick = () => { const h = hojeLocal(); CTX_DIA = addDias(CTX_DIA || h, 1); if (CTX_DIA > h) CTX_DIA = h; renderContexto(); };
$("ctxNota").addEventListener("change", () => { const d = CTX_DIA || hojeLocal(), cur = CTX.get(d) || { tags: [], nota: "" }; CTX.set(d, { tags: cur.tags, nota: $("ctxNota").value.trim().slice(0, 200) }); salvarContexto(d); });
$("gerarAval").onclick = gerarAvaliacao;
$("enviar").onclick = () => { const t = $("q").value.trim(); if (!t) return; $("q").value = ""; enviarChat(t); };
$("q").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("enviar").click(); } });
$("novaConv").onclick = () => { localStorage.setItem(KEYSINCE, new Date().toISOString()); $("chat").replaceChildren(); addMsg("assistant", "Nova conversa. Sobre o que vamos falar?"); };
$("salvarKey").onclick = () => { try { localStorage.setItem(KEYLS, $("apikey").value.trim()); $("keyMsg").textContent = "Chave salva neste aparelho."; } catch (e) { $("keyMsg").textContent = "Não consegui salvar a chave neste navegador."; } };

sb.auth.onAuthStateChange((ev, session) => {
  if (ev === "SIGNED_OUT") mostrarLogin();
  else if (ev === "PASSWORD_RECOVERY" && session) { entrar(session); showTab("ajustes"); $("novaSenhaBox").classList.remove("hide"); }
  else if (session && (ev === "SIGNED_IN" || ev === "INITIAL_SESSION")) entrar(session);
});
(async () => {
  const { data } = await sb.auth.getSession();
  if (data.session) entrar(data.session); else mostrarLogin();
  if ("serviceWorker" in navigator) { try { await navigator.serviceWorker.register("sw.js"); } catch (e) { console.error("service worker:", e); } }
})();
