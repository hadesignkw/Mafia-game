import { DurableObject } from "cloudflare:workers";
import { Parl } from "./parl.js";
import { Acct, PACKS, hashPass, sha, same, rand, cleanEmail, okEmail, cleanName } from "./acct.js";
import { Live } from "./live.js";
import { Score, KINDS } from "./score.js";
export { Parl, Acct, Live, Score };

/* =========== قوانين اللعبة =========== */
const ROLE_N = {
  mafia: "مافيا", cop: "الشريف 👮",
  doctor: "الدكتور", sniper: "القناص", citizen: "فداوي",
};
const isM = (r) => r === "mafia";
const mafiaCount = (n) => 2 + Math.floor((n - 6) / 4); // ٦–٩:٢ · ١٠–١٣:٣ · ١٤–١٧:٤
const MIN_PLAYERS = 6;
const MAX_PLAYERS = 30;
const TALK = 40;
const TALK_LOCAL = 60;
const SNIPE_SEC = 60, SNIPE_ASK = 5; // القناص: دقيقة يختار، بعدها «تحتاج وقت؟» ٥ ثواني // القاضي الآلي: كل واحد دقيقة
// أقصى عدد مافيا: لازم يبقى الشريف والدكتور والقناص، والمافيا أقل من الشعب
const maxMafia = (n, c = 1, d = 1) => Math.max(1, Math.min(n - (c + d + 1), Math.floor((n - 1) / 2)));
const DEF_SET = { mode: "default", mafia: 2, talk: TALK, cops: 1, docs: 1, cap: MAX_PLAYERS };
const NIGHTS = ["الأولى", "الثانية", "الثالثة", "الرابعة", "الخامسة", "السادسة", "السابعة", "الثامنة", "التاسعة", "العاشرة"];
const nightName = n => "الليلة " + (NIGHTS[n - 1] || n); // الليلة الأولى، الثانية… (بعد العاشرة رقم)
const STEPS0 = ["police", "mafia"]; // الليلة الأولى: الشريف يفتش، والمافيا يتعارفون ويختارون النصاب
const STEPS = ["mafia", "doctor", "police"];
const STEPS_ADV = ["all"]; // الإعدادات المتقدمة: بعد الليلة الأولى الكل يختار بنفس الوقت
// الأغلبية: إذا فيه اختيار واحد فايز يرجع، وإذا تعادل يرجع المتعادلين
function plurality(picks) {
  const t = Object.create(null);
  for (const v of picks) if (v) t[v] = (t[v] || 0) + 1;
  const max = Math.max(0, ...Object.values(t));
  const top = Object.keys(t).filter((k) => t[k] === max);
  return { winner: max && top.length === 1 ? top[0] : null, tied: top.length > 1 ? top : [] };
}
const ROOM_TTL = 12 * 3600e3;
const EMPTY_TTL = 30 * 60e3; // غرفة ما دخلها أحد تنمسح بعد نص ساعة
const MAX_SPECT = 20; // أقصى عدد متفرجين
const HOST_GRACE = 5 * 60e3; // الأون لاين: المضيف إذا انقطع ٥ دقايق واللعبة ما بدت (أو خلصت) تتسكر الغرفة
const RATE = { n: 25, ms: 2000 }; // أقصى عدد رسايل من الجهاز الواحد (٢٥ كل ثانيتين)
/* ---------- الأون لاين: القاضي الآلي ---------- */
const NIGHT0_SEC = 30; // الليلة الأولى بكل الأوضاع: ٣٠ ثانية للنصاب والتفتيش، وبعدها يطلع الصبح بروحه
const FAKE_LAST = 4; // آخر ٤ ثواني من الليلة الأولى: إذا النصاب ما تحدد، ينختار عنهم الحين عشان يشوفه قبل الصبح
const DUSK_SEC = 7; // شاشة «الليل» تاخذ ٧ ثواني (محد يقدر يدوس فيها)، فتنضاف عشان الـ٣٠ ثانية تكون كاملة
const ON = { deal: 20, night0: NIGHT0_SEC + DUSK_SEC, police: 45, doctor: 45, mafia: 60, all: 60, tieMore: 20, pre: 8, vote: 25, result: 8, sniper: 45, grace: 60 };
const HOST_CMDS = new Set(["settings", "start", "kick", "newGame"]);
const IDLE_SEC = 15; // «تشك بمنو؟»: آخر ١٥ ثانية من الليل، اللي ما اختار ينطرد
const CHAT_MAX = 80; // الغرفة تنمسح بعد ١٢ ساعة بدون استخدام

const DEMO_NAMES = ["أحمد", "يوسف", "فهد", "ناصر", "بدر", "سالم", "مشعل", "عبدالله", "خالد", "سعود", "فيصل", "راشد", "حمد", "علي", "محمد"];
const tok = () => crypto.randomUUID().replace(/-/g, "");
const sid = () => crypto.randomUUID().slice(0, 8);
const json = (o, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
// يشيل الحروف المخفية وحروف قلب الاتجاه عشان محد ينتحل اسم غيره أو يخربط السطور
const INVIS = /[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;
const clean = (v, max) => String(v || "").normalize("NFKC").replace(INVIS, "").trim().replace(/\s+/g, " ").slice(0, max);

/* =========== الحسابات والرصيد =========== */
// مطفي إلا إذا BILLING = "on". وهو مطفي، اللعبة مجانية مثل قبل
const billingOn = (env) => env.BILLING === "on";
const acctStub = (env) => env.ACCT.get(env.ACCT.idFromName("main"));
const liveStub = (env) => env.LIVE.get(env.LIVE.idFromName("main"));
const bearer = (req) => (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
// بوابة الدفع: للحين ما فيه بوابة. لما نختار وحدة (ماي فاتورة، تاب...) نركّبها هني
const PAY_PROVIDER = null;
async function acctApi(req, env, url) {
  if (url.pathname === "/api/acct/config") return json({ billing: billingOn(env), packs: PACKS, pay: !!PAY_PROVIDER });
  if (!billingOn(env)) return json({ error: "not found" }, 404);
  const A = acctStub(env), tk = bearer(req), ip = req.headers.get("cf-connecting-ip") || "local";
  let body = {};
  if (req.method === "POST") {
    if (Number(req.headers.get("content-length") || 0) > 4096) return json({ error: "طلب كبير واجد." }, 413);
    let t = ""; try { t = await req.text(); } catch {}
    if (t.length > 4096) return json({ error: "طلب كبير واجد." }, 413);
    try { const b = JSON.parse(t); body = b && typeof b === "object" && !Array.isArray(b) ? b : {}; } catch {}
  }
  const out = (r) => json(r, r && r.error ? 400 : 200);
  const str = (v, max) => (typeof v === "string" ? v : "").slice(0, max);
  switch (url.pathname) {
    case "/api/acct/signup": {
      if (req.method !== "POST") return json({ error: "POST" }, 405);
      const email = cleanEmail(str(body.email, 200)), name = cleanName(str(body.name, 100)), pass = str(body.password, 1000);
      if (!name) return out({ error: "اكتب اسمك." });
      if (!okEmail(email)) return out({ error: "اكتب إيميل صحيح." });
      if (pass.length < 6) return out({ error: "كلمة السر لازم ٦ حروف أو أكثر." });
      if (pass.length > 200) return out({ error: "كلمة السر طويلة واجد." });
      const c = await A.signupCheck(email, ip);
      if (c.error) return out(c);
      const salt = rand(16);
      return out(await A.signupSave(email, name, salt, await hashPass(pass, salt), ip));
    }
    case "/api/acct/login": {
      if (req.method !== "POST") return json({ error: "POST" }, 405);
      const email = cleanEmail(str(body.email, 200)), pass = str(body.password, 200);
      const st = await A.loginStart(email, ip);
      if (st.error) return out(st);
      return out(await A.loginFinish(email, await hashPass(pass, st.salt), ip));
    }
    case "/api/acct/logout": return json(await A.logout(tk));
    case "/api/acct/me": { const r = await A.me(tk); return json(r, r.error ? 401 : 200); }
    case "/api/acct/history": { const r = await A.history(tk); return json(r, r.error ? 401 : 200); }
    case "/api/acct/buy": {
      if (req.method !== "POST") return json({ error: "POST" }, 405);
      if (!PAY_PROVIDER) return json({ error: "الدفع مو متاح للحين، قريباً إن شاء الله." }, 503);
      const o = await A.order(tk, body.pack);
      if (o.error) return json(o, 400);
      return json({ error: "الدفع مو متاح للحين." }, 503); // هني ننشئ رابط الدفع من البوابة ونرجعه
    }
  }
  // إضافة رصيد يدوي (تجربة أو تعويض): يشتغل بس إذا فيه مفتاح ADMIN_KEY سري بكلاودفلير
  if (url.pathname === "/api/acct/admin/grant" && req.method === "POST") {
    if (!env.ADMIN_KEY || !same(await sha(bearer(req)), await sha(env.ADMIN_KEY))) return json({ error: "not found" }, 404);
    const n = parseInt(body.games, 10), ref = str(body.ref, 100);
    if (!(n >= -100 && n <= 100) || !n) return json({ error: "عدد غلط" }, 400);
    if (!ref) return json({ error: "لازم ref عشان ما تنضاف مرتين" }, 400);
    return out(await A.grant(cleanEmail(str(body.email, 200)), n, "admin", "admin:" + ref));
  }
  // رد البوابة بعد الدفع: نتأكد من البوابة نفسها قبل لا نضيف الرصيد (ما نصدق الرابط بروحه)
  if (url.pathname === "/api/pay/callback") return json({ error: "الدفع مو متاح للحين." }, 501);
  return json({ error: "not found" }, 404);
}

/* حد الطلبات لكل جهاز/شبكة (تقريبي، لكل نسخة من السيرفر) عشان محد يفتح آلاف الغرف أو يدوّر على أرقامها */
const HITS = new Map();
function tooMany(req, kind, n, ms) {
  const k = kind + "|" + (req.headers.get("cf-connecting-ip") || "local"), now = Date.now();
  let b = HITS.get(k);
  if (!b || now - b.t > ms) { b = { n: 0, t: now }; HITS.set(k, b); }
  if (HITS.size > 50000) for (const [kk, v] of HITS) if (now - v.t > 3600e3) HITS.delete(kk);
  return ++b.n > n;
}
const slow = () => json({ error: "طلبات واجد، جرّب بعد شوي." }, 429);

/* =========== المدخل =========== */
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/api/create" || url.pathname === "/api/demo" || url.pathname === "/api/parl/create") { if (req.method === "POST" && tooMany(req, "create", 30, 10 * 60e3)) return slow(); }
    if (url.pathname === "/api/exists" || url.pathname === "/api/parl/exists") { if (tooMany(req, "exists", 60, 60e3)) return slow(); }
    if (url.pathname.startsWith("/api/acct/") || url.pathname.startsWith("/api/pay/")) return acctApi(req, env, url);
    if ((url.pathname === "/api/create" || url.pathname === "/api/demo") && req.method === "POST") {
      // وضع التجربة: غرفة فيها لاعبين وهميين يتحكم فيهم القاضي من جهاز واحد
      const demo = url.pathname === "/api/demo" ? Math.min(15, Math.max(MIN_PLAYERS, parseInt(url.searchParams.get("n") || "8", 10) || 8)) : 0;
      // الغرفة الحقيقية (مو التجربة): لازم حساب فيه رصيد، والخصم يصير لما تبدي اللعبة
      let acct = null;
      if (!demo && billingOn(env)) {
        const c = await acctStub(env).check(bearer(req));
        if (c.error) return json(c, c.code === "login" ? 401 : 402);
        acct = c.email;
      }
      for (let i = 0; i < 25; i++) {
        const code = String(1000 + Math.floor(Math.random() * 9000));
        // القاضي الآلي (وجه لوجه): نفس محرك الأون لاين بس بدون صوت ولا شات
        const local = !demo && url.searchParams.get("local") === "1";
        const r = await env.ROOM.get(env.ROOM.idFromName(code)).create(code, demo, !demo && (local || url.searchParams.get("online") === "1"), acct, local);
        if (r) return json(r);
      }
      return json({ error: "ما قدرت أفتح غرفة، جرّب مرة ثانية." }, 503);
    }
    if (url.pathname === "/api/exists") {
      const code = url.searchParams.get("code") || "";
      if (!/^\d{4}$/.test(code)) return json({ ok: false });
      return json({ ok: await env.ROOM.get(env.ROOM.idFromName(code)).exists() });
    }
    if (url.pathname === "/api/rtc" && req.method === "POST") {
      // الصوت بالأون لاين: الغرفة تتأكد منو يسمع منو، وبعدين تكلم كلاودفلير
      const code = url.searchParams.get("code") || "";
      if (!/^\d{4}$/.test(code)) return json({ error: "bad code" }, 400);
      return env.ROOM.get(env.ROOM.idFromName(code)).fetch(req);
    }
    if (url.pathname === "/api/ws") {
      const code = url.searchParams.get("code") || "";
      if (!/^\d{4}$/.test(code)) return new Response("bad code", { status: 400 });
      if (req.headers.get("Upgrade") !== "websocket") return new Response("websocket only", { status: 426 });
      return env.ROOM.get(env.ROOM.idFromName(code)).fetch(req);
    }
    /* ---------- تسجيل برلمان ---------- */
    if (url.pathname === "/api/parl/create" && req.method === "POST") {
      const mp = url.searchParams.get("mode"), mode = mp === "manual" ? "manual" : mp === "free" ? "free" : "players";
      const name = url.searchParams.get("name") || "";
      for (let i = 0; i < 25; i++) {
        const code = String(1000 + Math.floor(Math.random() * 9000));
        const r = await env.PARL.get(env.PARL.idFromName(code)).create(code, mode, name);
        if (r) return json(r);
      }
      return json({ error: "ما قدرت أفتح جلسة، جرّب مرة ثانية." }, 503);
    }
    if (url.pathname === "/api/parl/exists") {
      const code = url.searchParams.get("code") || "";
      if (!/^\d{4}$/.test(code)) return json({ ok: false });
      return json(await env.PARL.get(env.PARL.idFromName(code)).exists());
    }
    if (url.pathname === "/api/parl/ws") {
      const code = url.searchParams.get("code") || "";
      if (!/^\d{4}$/.test(code)) return new Response("bad code", { status: 400 });
      if (req.headers.get("Upgrade") !== "websocket") return new Response("websocket only", { status: 426 });
      return env.PARL.get(env.PARL.idFromName(code)).fetch(req);
    }
    /* ---------- القيد المشترك (بلوت، هند، تركس) ---------- */
    if (url.pathname === "/api/score/create" && req.method === "POST") {
      if (tooMany(req, "score", 30, 10 * 60e3)) return slow();
      let b = null; try { const t = await req.text(); if (t.length <= 20000) b = JSON.parse(t); } catch {}
      if (!b || !KINDS.includes(b.kind)) return json({ error: "القيد مو واضح." }, 400);
      const id = tok().slice(0, 16), key = tok();
      const o = await env.SCORE.get(env.SCORE.idFromName(id)).create(b.kind, b.s, key);
      return o.ok ? json({ id, key }) : json({ error: "ما قدرت أشارك القيد، جرّب مرة ثانية." }, 400);
    }
    if (url.pathname === "/api/score/ws") {
      if (tooMany(req, "scorews", 120, 60e3)) return slow();
      const id = url.searchParams.get("id") || "";
      if (!/^[0-9a-f]{16}$/.test(id)) return new Response("bad id", { status: 400 });
      if (req.headers.get("Upgrade") !== "websocket") return new Response("websocket only", { status: 426 });
      return env.SCORE.get(env.SCORE.idFromName(id)).fetch(req);
    }
    // صفحة الأدمن: الغرف الشغالة الحين. تفتح بس بالرابط السري (مفتاح ADMIN_LINK بكلاودفلير، ٢٠ حرف أو أكثر)
    if (url.pathname === "/api/admin/live" && req.method === "POST") {
      const fb = HITS.get("adminbad|" + (req.headers.get("cf-connecting-ip") || "local"));
      if (fb && fb.n >= 10 && Date.now() - fb.t < 10 * 60e3) return slow(); // ١٠ محاولات غلط خلال ١٠ دقايق
      let k = ""; try { k = String((await req.json()).k || ""); } catch {}
      if (!env.ADMIN_LINK || String(env.ADMIN_LINK).length < 20 || !k || !same(await sha(k), await sha(env.ADMIN_LINK))) { tooMany(req, "adminbad", 10, 10 * 60e3); return json({ error: "not found" }, 404); }
      const code = String(url.searchParams.get("code") || "");
      if (code) { // تفاصيل غرفة وحدة: الأسماء والأدوار وكل شي
        if (!/^\d{4,6}$/.test(code)) return json({ error: "رقم غلط" }, 400);
        return json({ now: Date.now(), room: await env.ROOM.get(env.ROOM.idFromName(code)).adminView() });
      }
      return json({ now: Date.now(), rooms: await liveStub(env).list() });
    }
    if (url.pathname.startsWith("/api/")) return json({ error: "not found" }, 404);
    return env.ASSETS.fetch(req);
  },
};

/* =========== الغرفة =========== */
export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.s = null;
    ctx.blockConcurrencyWhile(async () => { this.s = (await ctx.storage.get("s")) || null; });
  }

  alive() { return !!this.s && Date.now() - (this.s.touched || 0) < ROOM_TTL; }
  async exists() { return this.alive(); }

  async create(code, demo = 0, online = false, acct = null, local = false) {
    if (this.alive()) return null;
    const judgeToken = tok();
    this.s = {
      code, judgeToken, createdAt: Date.now(), touched: Date.now(),
      settings: { ...DEF_SET, ...(online && local ? { talk: TALK_LOCAL } : {}) }, players: {}, lobby: [], order: [], phase: "lobby", step: null, round: 0, gen: 0, canVote: false,
      alive: {}, roles: {}, fakeCop: null, notes: {}, night: blankNight(), votes: {}, voteOrder: [], voteTurn: 0,
      sniperPending: null, winner: null, announce: "", timer: null, event: null, log: [], demo: !!demo,
      online: !!online, local: !!(online && local), hostPid: null, deadline: null, chats: { mafia: [], grave: [], town: [] }, offSince: {},
      acct: acct || null, // صاحب الغرفة: منه تنخصم الألعاب
      hostKey: online ? tok() : null, // الأون لاين: مفتاح المضيف (مو مفتاح القاضي)
    };
    const players = [];
    for (let i = 0; i < demo; i++) {
      const pid = sid(), token = tok(), name = DEMO_NAMES[i];
      this.s.players[pid] = { name, token, at: Date.now() + i };
      this.s.lobby.push(pid);
      players.push({ id: pid, name, token });
    }
    await this.save(); this.report();
    // غرفة محد دخلها خلال نص ساعة تنمسح، عشان الأرقام ما تخلص
    await this.ctx.storage.setAlarm(Date.now() + EMPTY_TTL);
    // الأون لاين ما فيها قاضي: نعطي اللي فتحها مفتاح المضيف بس، عشان ما يشوف أدوار أحد
    return online ? { code, token: null, host: this.s.hostKey, players } : { code, token: judgeToken, players };
  }

  async alarm() {
    // غرفة فاضية: ما دخلها أحد وما فيها أحد متصل
    if (this.s && !Object.keys(this.s.players).length && !this.ctx.getWebSockets().length && Date.now() - this.s.createdAt >= EMPTY_TTL - 1000) {
      this.report(true); this.s = null; await this.ctx.storage.deleteAll(); return;
    }
    // المضيف منقطع من ٥ دقايق واللعبة واقفة: نسكر الغرفة (وما ينخصم شي لأن اللعبة ما بدت)
    if (this.s && this.s.online && this.s.hostIdleSince && !this.hostOn() && Date.now() >= this.s.hostIdleSince + HOST_GRACE - 500) {
      await this.closeRoom("المضيف انقطع أكثر من ٥ دقايق، والغرفة تسكّرت.");
      return;
    }
    if (this.s && this.s.idleDl && Date.now() >= this.s.idleDl - 80) {
      const s = this.s; s.idleGo = true;
      try { this.next(true); } catch (e) { console.log("idle", e && e.stack); } finally { s.idleGo = false; s.idleDl = null; }
      await this.save(); this.broadcast(); await this.schedule();
      return;
    }
    if (this.s && this.s.snipeDl && Date.now() >= this.s.snipeDl - 80) {
      try { this.snipeTick(); } catch (e) { console.log("snipe", e && e.stack); }
      await this.save(); this.broadcast(); await this.schedule();
      return;
    }
    if (this.s && this.s.phase === "night0" && this.s.deadline && !this.s.night.fakeClosed && Date.now() >= this.fakeAt() - 80 && Date.now() < this.s.deadline - 80) {
      try { this.autoFake(); } catch (e) { console.log("fake", e && e.stack); }
      await this.save(); this.broadcast(); await this.schedule();
      return;
    }
    if (this.s && this.s.deadline && (this.au() || this.s.phase === "night0") && Date.now() >= this.s.deadline - 80) {
      this.s.deadline = null;
      try { this.tick(); } catch (e) { console.log("tick", e && e.stack); }
      await this.save(); this.broadcast(); await this.schedule(); this.rtcEnforce();
      return;
    }
    if (this.s && Date.now() - (this.s.touched || 0) < ROOM_TTL) {
      await this.ctx.storage.setAlarm((this.s.touched || Date.now()) + ROOM_TTL + 60e3);
      return;
    }
    for (const ws of this.ctx.getWebSockets()) try { ws.close(4000, "expired"); } catch {}
    this.report(true);
    this.s = null;
    await this.ctx.storage.deleteAll();
  }

  async save() { this.s.touched = Date.now(); await this.ctx.storage.put("s", this.s); }
  // صفحة الأدمن: كل شي بالغرفة (أسماء، أدوار، الليل، التصويت، السجل)
  async adminView() {
    const s = this.s;
    if (!this.alive()) return null;
    const on = this.onlineSet(), ids = s.phase === "lobby" ? s.lobby : s.order;
    const extra = Object.keys(s.players).filter((i) => !ids.includes(i));
    const n = s.night || {}, name = (i) => (i && i !== "none" ? this.nm(i) : i === "none" ? "ما عنده شك" : null);
    const pmap = (o) => Object.entries(o && typeof o === "object" ? o : {}).map(([a, b]) => ({ by: this.nm(a), to: name(b) }));
    return {
      code: s.code, phase: s.phase, round: s.round || 0, step: s.step || null, winner: s.winner || null,
      mode: s.online ? (s.local ? "قاضي آلي" : "أون لاين") : (s.assist && s.assistOn ? "قاضي + مساعد" : "قاضي"),
      judgeOn: this.ctx.getWebSockets().some((w) => (w.deserializeAttachment() || {}).judge),
      players: [...ids, ...extra].map((i) => ({
        name: this.nm(i), role: s.phase === "lobby" ? null : s.roles[i] || null, fake: this.isFake(i),
        alive: s.phase === "lobby" ? true : !!s.alive[i], why: s.phase === "lobby" ? null : (s.why || {})[i] || null, online: on.has(i), kicked: !!s.players[i]?.kicked,
        spect: (s.spect || []).includes(i) || !ids.includes(i), host: s.online && i === s.hostPid,
      })),
      speaker: s.timer && s.timer.pid ? { name: this.nm(s.timer.pid), endsAt: s.timer.endsAt } : null,
      night: (s.phase === "night" || s.phase === "night0") || n.kill ? {
        kill: name(n.kill), mafia: pmap(n.sugg), fake: pmap(n.fake), cop: pmap(this.qmap()), doctor: pmap(this.smap()), guess: pmap(n.guess),
      } : null,
      votes: pmap(s.votes),
      chats: s.online ? { mafia: (s.chats?.mafia || []).slice(-30), grave: (s.chats?.grave || []).slice(-30), town: (s.chats?.town || []).slice(-30) } : null,
      log: (s.log || []).slice(-40),
    };
  }
  // صفحة الأدمن: نبلّغ بحالة الغرفة (بس إذا تغيرت) — بدون أدوار ولا أي سر
  report(gone = false) {
    try {
      const s = this.s, code = (s && s.code) || this.lastCode;
      if (!code || !this.env.LIVE) return;
      this.lastCode = code;
      let info = null;
      if (!gone && s) {
        const socks = this.ctx.getWebSockets().filter((w) => w !== this.closingWs).map((w) => w.deserializeAttachment() || {});
        const ids = s.phase === "lobby" ? s.lobby : s.order;
        info = {
          phase: s.phase, round: s.round || 0, players: ids.length,
          alive: s.phase === "lobby" ? ids.length : ids.filter((i) => s.alive[i]).length,
          connected: socks.filter((a) => a.pid || a.judge).length,
          mode: s.online ? (s.local ? "قاضي آلي" : "أون لاين") : (s.assist && s.assistOn ? "قاضي + مساعد" : "قاضي"),
          demo: !!s.demo, createdAt: s.createdAt, winner: s.phase === "over" ? s.winner || null : null,
        };
      }
      const key = JSON.stringify(info);
      if (key === this.lastRep) return;
      this.lastRep = key;
      const p = this.env.LIVE.get(this.env.LIVE.idFromName("main")).put(code, info).catch(() => { this.lastRep = null; });
      if (this.ctx.waitUntil) this.ctx.waitUntil(p);
    } catch (e) { console.log("report", e && e.stack); }
  }
  // المنبه: وقت الخطوة الجاية بالأون لاين، وإلا وقت مسح الغرفة
  // متفرج ما لقى مكان باللعبة الجاية: نعلمه ونفصله
  dropFull(id) { for (const w of this.ctx.getWebSockets()) if ((w.deserializeAttachment() || {}).pid === id) { this.send(w, { t: "gone", text: "العدد اكتمل باللعبة الجديدة، ما لقينا لك مكان." }); w.serializeAttachment({}); } }
  hostOn() { const h = this.s && this.s.hostPid; return !!h && this.ctx.getWebSockets().some((w) => w !== this.closing && (w.deserializeAttachment() || {}).pid === h); }
  async schedule() {
    if (!this.s) return;
    const s = this.s, ttl = (s.touched || Date.now()) + ROOM_TTL + 60e3;
    // عداد المضيف المنقطع: يبدأ بس إذا اللعبة واقفة (انتظار أو خلصت)
    const idle = s.online && s.hostPid && !this.hostOn() && (s.phase === "lobby" || s.phase === "over");
    const was = s.hostIdleSince || null;
    s.hostIdleSince = idle ? was || Date.now() : null;
    if (s.hostIdleSince !== was) await this.ctx.storage.put("s", s);
    const at = [ttl];
    if (s.deadline && (this.au() || s.phase === "night0")) at.push(s.deadline);
    if (s.phase === "night0" && s.deadline && !s.night.fakeClosed) at.push(this.fakeAt());
    if (s.snipeDl) at.push(s.snipeDl);
    if (s.idleDl) at.push(s.idleDl);
    if (s.hostIdleSince) at.push(s.hostIdleSince + HOST_GRACE);
    await this.ctx.storage.setAlarm(Math.min(...at));
  }

  async fetch(req) {
    if (req && new URL(req.url).pathname === "/api/rtc") return this.rtc(req);
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({});
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== "string" || raw.length > 2000) return; // رسالة كبيرة أو غريبة
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== "object" || Array.isArray(m) || m.t === "ping") return;
    // حد الرسايل: اللي يغرّق السيرفر برسايل تنرمى رسايله
    const now = Date.now(), rl = (this.rl = this.rl || new WeakMap()), b = rl.get(ws) || { n: 0, t: now };
    if (now - b.t > RATE.ms) { b.n = 0; b.t = now; }
    b.n++; rl.set(ws, b);
    if (b.n > RATE.n) { if (b.n > RATE.n * 8) try { ws.close(4008, "flood"); } catch {} return; }
    if (!this.alive()) { this.send(ws, { t: "gone" }); return; }
    const att = ws.deserializeAttachment() || {};
    const s = this.s;
    // أي رقم لاعب يجي من الجهاز لازم يكون لاعب حقيقي بالغرفة (مو اسم خاصية مثل constructor أو __proto__)
    // «ما عندي شك بأحد» بالتخمين بس
    for (const k of ["id", "by"]) if (k in m && !(typeof m[k] === "string" && Object.hasOwn(s.players, m[k])) && !(k === "id" && m.id === "none" && ((m.t === "act" && (m.k === "guess" || m.k === "fguess" || m.k === "vote")) || m.t === "voteFor"))) delete m[k];
    // حالة المايك نفسها ما تغيرت: ما نرسل شي للكل
    if (m.t === "vstate" && att.pid && s.vst && s.vst[att.pid] && s.vst[att.pid].on === !!m.on && s.vst[att.pid].mute === !!m.mute) return;

    if (m.t === "hello") {
      if (!s.online && typeof m.token === "string" && m.token === s.judgeToken) { ws.serializeAttachment({ judge: true }); return this.broadcast(); }
      const pid = Object.keys(s.players).find((id) => s.players[id].token === m.token);
      if (m.token && pid && s.players[pid].kicked) { this.send(ws, { t: "kicked" }); return; }
      if (m.token && pid && s.online && pid === s.hostPid && s.hostIdleSince) { s.hostIdleSince = null; ws.serializeAttachment({ pid }); await this.schedule(); } // المضيف رجع: نوقف العداد
      if (m.token && pid) { ws.serializeAttachment({ pid }); if (s.offSince && s.offSince[pid]) { delete s.offSince[pid]; if (s.online && !s.local && s.phase !== "lobby") this.notice(`${this.nm(pid)} رجع للعبة`); } return this.broadcast(); }
      this.send(ws, { t: "need-name", phase: s.phase });
      return;
    }
    if (m.t === "join") {
      if (s.demo) return this.err(ws, "هذي غرفة تجربة، ما ينفع أحد يدخلها.");
      if (att.pid && s.players[att.pid]) return; // هالجهاز داخل من قبل
      const name = clean(m.name, 24);
      if (!name) return this.err(ws, "اكتب اسمك.");
      const spect = s.online && s.phase !== "lobby"; // الأون لاين: اللي يدخل واللعبة شغالة يتفرج لين الجولة الجاية
      if (s.phase !== "lobby" && !spect) return this.err(ws, "اللعبة بدت، انطر لين تخلص الجولة.");
      if (spect && (s.spect || []).length >= MAX_SPECT) return this.err(ws, "المتفرجين كثار، انطر لين تخلص الجولة.");
      if (!spect && s.lobby.length >= this.capFor()) return this.err(ws, "خلاص سكرنا، العدد اكتمل.");
      if (Object.values(s.players).some((p) => p.name === name)) return this.err(ws, "هالاسم مستخدم، غيّره شوي.");
      const pid = sid(), token = tok();
      s.players[pid] = { name, token, at: Date.now() };
      if (spect) { (s.spect = s.spect || []).push(pid); ws.serializeAttachment({ pid }); this.send(ws, { t: "joined", token }); this.notice(`${name} دخل يتفرج 👀`); await this.save(); return this.broadcast(); }
      s.lobby.push(pid);
      // المضيف بالأون لاين: بس اللي فتح الغرفة (معاه مفتاحها)، مو أي أحد يدخل أول
      if (s.online && !s.hostPid && s.hostKey && typeof m.host === "string" && m.host === s.hostKey) s.hostPid = pid;
      ws.serializeAttachment({ pid });
      this.send(ws, { t: "joined", token });
      await this.save();
      return this.broadcast();
    }

    if (att.judge && !s.online) await this.judgeCmd(m);
    else if (att.pid && s.online && att.pid === s.hostPid && HOST_CMDS.has(m.t)) await this.judgeCmd(m);
    else if (att.pid && s.players[att.pid]) await this.playerCmd(att.pid, m, ws);
    else return;
    if (!this.s) return; // الغرفة تسكّرت
    if (this.au()) this.autoAdvance();
    await this.save();
    this.broadcast();
    await this.schedule();
    if (s.online) this.rtcEnforce();
  }

  async webSocketClose(ws) {
    try { ws.close(1000); } catch {}
    const a = ws.deserializeAttachment() || {}, s = this.s;
    if (s && s.online && a.pid && s.players[a.pid] && s.phase !== "lobby" && s.phase !== "over") {
      const still = [...this.ctx.getWebSockets()].some((w) => w !== ws && (w.deserializeAttachment() || {}).pid === a.pid);
      if (!still) { (s.offSince = s.offSince || {})[a.pid] = Date.now(); this.notice(`${this.nm(a.pid)} طلع من اللعبة، وممكن يغش 👀`); await this.save(); }
    }
    if (s && s.online && a.pid && a.pid === s.hostPid) { this.closing = ws; try { await this.schedule(); } finally { this.closing = null; } } // المضيف انقطع: نبدأ العداد إذا اللعبة واقفة
    this.broadcast(ws);
  }
  async closeRoom(text) {
    for (const w of this.ctx.getWebSockets()) { this.send(w, { t: "gone", text }); try { w.close(1000, "closed"); } catch {} }
    this.report(true);
    this.s = null;
    await this.ctx.storage.deleteAll();
  }
  notice(text) { for (const w of this.ctx.getWebSockets()) { const a = w.deserializeAttachment() || {}; if (a.judge || a.pid) this.send(w, { t: "notice", text }); } }
  async webSocketError(ws) { this.broadcast(ws); }

  send(ws, o) { try { ws.send(JSON.stringify(o)); } catch {} }
  err(ws, text) { this.send(ws, { t: "error", text }); }

  /* ---------- من موجود الحين ---------- */
  onlineSet(skip) {
    const on = new Set();
    for (const w of this.ctx.getWebSockets()) { if (w === skip) continue; const a = w.deserializeAttachment(); if (a && a.pid) on.add(a.pid); }
    return on;
  }

  broadcast(skip) {
    if (!this.s) return;
    this.closingWs = skip; this.report(); this.closingWs = null;
    const on = this.onlineSet(skip);
    for (const w of this.ctx.getWebSockets()) {
      if (w === skip) continue;
      const a = w.deserializeAttachment() || {};
      if (!a.judge && !a.pid) continue;
      this.send(w, { t: "state", ...this.view(a, on) });
    }
  }

  view(a, on) {
    const s = this.s;
    const ids = s.phase === "lobby" ? s.lobby : s.order;
    const pub = {
      code: s.code, phase: s.phase, step: s.step, round: s.round, gen: s.gen, canVote: s.canVote,
      announce: s.announce, sniperPending: s.sniperPending, snipe: s.sniperPending ? { dl: s.snipeDl, ask: s.snipeAsk } : null, winner: s.winner, now: Date.now(),
      timer: s.timer, event: s.event, minPlayers: MIN_PLAYERS, stepDone: s.phase === "night" || s.phase === "night0" ? this.stepDone() : true, talked: s.phase === "day" ? s.talked || {} : {},
      players: ids.filter((id) => s.players[id]).map((id) => ({
        id, name: s.players[id].name, alive: s.phase === "lobby" ? true : !!s.alive[id], online: on.has(id),
        ...(s.online && (s.vst || {})[id] ? { mic: s.vst[id] } : {}),
      })),
    };
    if ((s.phase === "vote" || s.phase === "result") && (s.voteOrder || []).length)
      pub.vote = { order: s.voteOrder, turn: s.voteTurn, votes: s.votes, cur: this.curVoter() };
    pub.adv = s.phase === "lobby" ? true : this.adv();
    if (s.phase === "lobby" && !s.online) pub.ready = s.ready || {};
    if (s.phase === "night0" && s.deadline) pub.deadline = s.deadline; // الليلة الأولى: عداد ٣٠ ثانية للكل
    if (this.au()) { pub.auto = true; pub.deadline = s.deadline; }
    // وقت الطرد: آخر ١٥ ثانية قبل هالوقت يطلع العداد للي ما اختار «تشك بمنو؟»
    if ((s.phase === "night" || s.phase === "night0") && this.adv()) { const at = s.idleDl || ((this.au() || s.phase === "night0") ? s.deadline : null); if (at) pub.idleAt = at; if (s.idleDl) pub.idleWait = true; }
    // القاضي الآلي بالنهار: منو باقي ما سولف بالدور
    if (this.au() && s.phase === "day") pub.talkQ = (s.talkQ || []).filter((i) => s.alive[i]);
    // للكل: عدد المافيا باللعبة (من البداية، ما يبين منو طلع منهم) وكم تفتيش باقي للشرطة
    if (s.phase !== "lobby" && s.order.length) {
      pub.mafiaN = s.order.filter((i) => isM(s.roles[i])).length;
      pub.qLeft = s.order.filter((i) => s.roles[i] === "cop").reduce((a, i) => a + Math.max(0, (s.queryMax || 0) - this.qUsed(i)), 0);
    }
    if (!s.online && s.assist) pub.assist = { on: !!s.assistOn };
    if (s.online) {
      pub.online = true; pub.local = !!s.local; pub.deadline = s.deadline; pub.hostId = s.hostPid; pub.watchers = (s.spect || []).filter((i) => s.players[i]).map((i) => s.players[i].name);
    }
    // الشرطة (الشريف والنصاب) تطلع للكل بالنهار، مرتبين بالاسم عشان محد يعرف منو الحقيقي
    if (["day", "vote", "result"].includes(s.phase)) pub.copsUp = this.aliveIds().filter((i) => s.roles[i] === "cop" || this.isFake(i)).sort((a, b) => this.nm(a).localeCompare(this.nm(b), "ar"));
    if (this.adv() && ["day", "vote", "result"].includes(s.phase) && s.suspect) pub.suspect = s.suspect;
    if (s.phase === "over" && (this.adv() || s.online)) pub.detectives = this.detectives();
    if (s.phase === "over") pub.best = this.best();
    if (s.phase === "over") pub.reveal = Object.fromEntries(s.order.map((id) => [id, { role: s.roles[id], fake: this.isFake(id) }]));
    if (a.judge) {
      pub.judge = {
        roles: s.roles, fakeCop: s.fakeCop, night: { ...s.night, queried: this.qmap(), save: this.smap() }, votes: s.votes, log: s.log.slice(-60),
        queriesLeft: s.order.filter((i) => s.roles[i] === "cop" && s.alive[i]).reduce((a, i) => a + Math.max(0, (s.queryMax || 0) - this.qUsed(i)), 0), queryMax: s.queryMax || 0,
        mafiaNext: s.lobby.length >= MIN_PLAYERS ? this.mafiaFor(s.lobby.length) : null,
        settings: this.sets(), cap: this.capFor(), talk: this.talkSec(), fakes: this.fakes(), fakeNeed: s.fakeNeed || 1,
        mafiaMax: maxMafia(Math.max(s.lobby.length, MIN_PLAYERS), this.copsFor(s.lobby.length), this.docsFor(s.lobby.length)),
        rolesMax: Math.max(1, Math.max(s.lobby.length, MIN_PLAYERS) - this.mafiaFor(Math.max(s.lobby.length, MIN_PLAYERS)) - 2),
        missing: this.adv() && (s.phase === "night" || s.phase === "night0") ? this.aliveIds().filter((i) => this.todo(i).length) : [],
        fakeWait: s.phase === "night0" && this.isStep("mafia") && this.fakesReady() ? this.aliveIds().filter((i) => isM(s.roles[i]) && (s.night.fakeOk || {})[i] !== this.fakeKey()) : [],
        cops: Object.fromEntries(s.order.filter((i) => s.roles[i] === "cop").map((i) => [i, { left: Math.max(0, (s.queryMax || 0) - this.qUsed(i)), q: this.qmap()[i] || null }])),
      };
      return pub;
    }
    const pid = a.pid, role = s.roles[pid];
    pub.me = { id: pid, name: s.players[pid]?.name, inGame: s.order.includes(pid) && s.phase !== "lobby" };
    if ((s.spect || []).includes(pid)) pub.me.spectator = true;
    if (s.online && pid === s.hostPid) {
      pub.me.host = true;
      if (s.phase === "lobby") pub.hostJ = {
        settings: this.sets(), cap: this.capFor(), talk: this.talkSec(),
        mafiaNext: s.lobby.length >= MIN_PLAYERS ? this.mafiaFor(s.lobby.length) : null,
        mafiaMax: maxMafia(Math.max(s.lobby.length, MIN_PLAYERS), this.copsFor(s.lobby.length), this.docsFor(s.lobby.length)),
      };
    }
    if (s.online && !s.local && pub.me.spectator && s.phase !== "lobby") pub.me.chat = { town: { msgs: ((s.chats || {}).town || []).slice(-CHAT_MAX), write: false } };
    if (s.online && !s.local && s.players[pid]) {
      const allow = this.rtcAllowed(pid);
      pub.me.voice = { on: !!this.rtcCfg(), talk: this.rtcCanTalk(pid), mafia: this.rtcCanMafia(pid), hear: allow.map((k) => k.split(":")[0]), key: allow.join(",") };
    }
    if (role && pub.me.inGame) {
      Object.assign(pub.me, { role, fake: this.isFake(pid), notes: s.notes[pid] || [] });
      if (role === "cop") Object.assign(pub.me, { queriesLeft: Math.max(0, (s.queryMax || 0) - this.qUsed(pid)), queryMax: s.queryMax || 0, queryMafia: this.qmap()[pid] ? isM(s.roles[this.qmap()[pid]]) : null });
      if (isM(role)) Object.assign(pub.me, { fakesDone: s.fakesDone || [], fakeNeed: s.fakeNeed || 1, fakeJudge: s.phase === "night0" ? this.judgeFakes() : [] });
      if (isM(role) && s.phase === "night0") Object.assign(pub.me, { fakesReady: this.fakesReady(), fakeList: this.fakes(), fakeOk: (s.night.fakeOk || {})[pid] === this.fakeKey(), fakeCands: this.fakeCands(), fakeNo: s.night.fakeNo || [], fakeAt: s.deadline && !s.night.fakeClosed ? this.fakeAt() : null, canRefuse: !s.night.fakeClosed && pid === s.fakeCop && this.fakeCands().filter((i) => i !== pid).length > 0 });
      const n = s.night;
      if (isM(role)) pub.me.team = s.order.filter((i) => isM(s.roles[i])).map((i) => ({
        id: i, role: s.roles[i], fake: this.isFake(i),
        pick: s.phase === "night0" ? (n.fake || {})[i] || null : s.phase === "night" ? n.sugg[i] || null : null,
        at: s.phase === "night" ? (n.suggAt || {})[i] || 0 : 0,
      }));
      pub.me.sel = {
        fakecop: isM(role) ? (n.fake || {})[pid] || null : null,
        kill: isM(role) ? n.sugg[pid] || null : null,
        save: role === "doctor" ? this.smap()[pid] || null : null,
        query: role === "cop" ? this.qmap()[pid] || null : null,
        vote: s.votes[pid] || null,
        guess: (n.guess || {})[pid] || null,
        fguess: (n.fguess || {})[pid] || null,
      };
      if (s.online && pub.me.inGame) {
        const dead = !s.alive[pid];
        if (!s.local) {
        const ch = s.chats || {};
        pub.me.chat = { town: { msgs: (ch.town || []).slice(-CHAT_MAX), write: !dead && ["day", "vote", "result"].includes(s.phase) } };
        if (isM(role) || dead) pub.me.chat.mafia = { msgs: (ch.mafia || []).slice(-CHAT_MAX), write: isM(role) && !dead && (s.phase === "night" || s.phase === "night0") };
        if (dead) pub.me.chat.grave = { msgs: (ch.grave || []).slice(-CHAT_MAX), write: s.phase !== "over" };
        }
        if (!this.adv() && (s.phase === "night" || s.phase === "night0") && !dead && canGuessRole(role, s.phase)) pub.me.canGuess = true;
      }
      if (this.adv() && (s.phase === "night" || s.phase === "night0")) {
        pub.me.todo = this.todo(pid);
        pub.me.nightTop = { guess: this.top(n.guess), fguess: this.top(n.fguess) };
        if (role === "cop") { const q = this.qmap()[pid]; pub.me.lastQuery = q ? { id: q, mafia: isM(s.roles[q]) } : null; }
      }
    }
    return pub;
  }

  /* ---------- أدوات ---------- */
  nm(id) { return this.s.players[id]?.name || "لاعب"; }
  // إعدادات الغرفة: افتراضي أو مخصص من القاضي
  sets() { return this.s.settings || DEF_SET; }
  // عدد الشرطة والبياطرة (بالمخصص بس)، والشرطة ما يزيدون عن المافيا عشان النصابين
  // بالمخصص القاضي حر: الأعداد مثل ما حطها (الشرط الوحيد إن الأدوار ما تزيد عن اللاعبين)
  copsFor(n) { const c = this.sets(); return c.mode === "custom" ? Math.max(1, c.cops || 1) : 1; }
  docsFor(n) { const c = this.sets(); return c.mode === "custom" ? Math.max(1, c.docs || 1) : 1; }
  mafiaFor(n) { const c = this.sets(); return c.mode === "custom" ? Math.max(1, c.mafia || 1) : mafiaCount(n); }
  // عدد اللاعبين المسموح: بالمخصص القاضي يحدده، والباقي ٣٠
  capFor() { const c = this.sets(); return c.mode === "custom" ? Math.max(MIN_PLAYERS, Math.min(MAX_PLAYERS, c.cap || MAX_PLAYERS)) : MAX_PLAYERS; }
  // النصابين: اللي تأكدوا + اللي المافيا مختارينه الحين
  fakes() { const s = this.s; return [...(s.fakesDone || []), s.fakeCop].filter(Boolean); }
  // الليلة الأولى: النصاب (أو النصابين) تحددوا
  fakesReady() {
    const s = this.s, maf = this.aliveIds().filter((i) => isM(s.roles[i]));
    if (this.fakes().length < Math.min(s.fakeNeed || 1, maf.length)) return false;
    // النصاب الأخير ما يتثبت إلا لما كل المافيا يختارون (أو القاضي / خلص الوقت)، عشان أول واحد يدوس ما يقرر بروحه
    if (s.fakeCop && !s.night.fakeByJudge && !maf.every((i) => (s.night.fake || {})[i]) && !this.fakeMajority()) return false;
    return true;
  }
  // أغلبية المافيا الأحياء اختاروا نفس الواحد (مثلاً ٢ من ٣): يطلع له إن ربعه اختاروه، بدون ما ننطر الثالث
  fakeMajority() {
    const s = this.s, maf = this.aliveIds().filter((i) => isM(s.roles[i])), f = s.night.fake || {};
    return !!s.fakeCop && maf.filter((i) => f[i] === s.fakeCop).length * 2 > maf.length;
  }
  // المرشحين للنصاب: المافيا الأحياء اللي ما تعيّنوا (واللي رفض عادي يختارونه مرة ثانية)
  fakeCands() {
    const s = this.s;
    return this.aliveIds().filter((i) => isM(s.roles[i]) && !(s.fakesDone || []).includes(i));
  }
  // كل المافيا الأحياء أكدوا إنهم عرفوا منو النصاب (عشان الصفحة ما تروح قبل لا يدرون)
  fakeKey() { return this.fakes().join(","); }
  fakeAcked() { const s = this.s, ok = s.night.fakeOk || {}, k = this.fakeKey(); return this.aliveIds().filter((i) => isM(s.roles[i])).every((i) => ok[i] === k); }
  isFake(id) { return this.fakes().includes(id); }
  // النصابين اللي القاضي عيّنهم بدال المافيا (لما تعادلوا أو ما اختاروا)
  judgeFakes() { const s = this.s; return [...(s.fakesJudge || []), ...(s.night.fakeByJudge && s.fakeCop ? [s.fakeCop] : [])]; }
  qmap() { const q = this.s.night.queried; return q && typeof q === "object" ? q : {}; }
  smap() { const v = this.s.night.save; return v && typeof v === "object" ? v : {}; }
  qUsed(id) { const u = this.s.queriesUsed; return u && typeof u === "object" ? u[id] || 0 : 0; }
  talkSec() { const c = this.sets(); return c.mode === "custom" ? c.talk : this.s.local ? TALK_LOCAL : TALK; }
  aliveIds() { return this.s.order.filter((i) => this.s.alive[i]); }
  /* ---------- الإعدادات المتقدمة ---------- */
  adv() { return !!this.s.advOn; }
  // القاضي الآلي شغال: الأون لاين، أو غرفة القاضي وهو مشغل «القاضي المساعد»
  au() { const s = this.s; return !!(s && (s.online || (s.assist && s.assistOn))); }
  // القاضي الآلي: بعد الليلة الأولى الكل يختار بنفس الدقيقة (المافيا والدكتور والشريف)
  // الأون لاين والقاضي الآلي: الليلة الأولى بعد خطوة وحدة (الشريف يفتش والمافيا يختارون النصاب بنفس الدقيقة)
  // كل الأوضاع: كل ليلة خطوة وحدة، الكل يختار بنفس الوقت (الليلة الأولى: الشريف يفتش والمافيا يختارون النصاب)
  stepsFor(p) { return p === "night0" ? STEPS_ADV : this.adv() || this.s.online ? STEPS_ADV : STEPS; }
  isStep(k) { return this.s.step === k || this.s.step === "all"; }
  // مافيا طالع يقدر يرشح للاغتيال: بالليل وفيه مافيا حي باقي
  deadMafiaCanPick(pid) { const s = this.s; return s.phase === "night" && this.isStep("mafia") && isM(s.roles[pid]) && !s.alive[pid] && s.order.includes(pid) && !s.players[pid]?.kicked && this.aliveIds().some((i) => isM(s.roles[i])); }
  // منو ينغتال: اختيار المافيا الحيين هو الأول (الأغلبية، والتعادل القاضي يختار).
  // إذا ولا واحد حي اختار: ناخذ باختيار الطالعين، وإذا تعادلوا نختار عشوائي من اختياراتهم
  pickKill() {
    const s = this.s, n = s.night, live = this.aliveIds().filter((i) => isM(s.roles[i]));
    if (!live.length) return;
    const lp = live.map((i) => n.sugg[i]).filter((t) => t && s.alive[t]);
    if (lp.length) {
      const r = plurality(lp);
      if (r.winner) { n.kill = r.winner; n.killByJudge = false; n.killByDead = false; }
      else if (!(n.killByJudge && r.tied.includes(n.kill))) { n.kill = null; n.killByJudge = false; n.killByDead = false; }
      return;
    }
    if (n.killByJudge && n.kill) return; // القاضي اختار بدالهم
    const dp = s.order.filter((i) => isM(s.roles[i]) && !s.alive[i] && !s.players[i]?.kicked).map((i) => n.sugg[i]).filter((t) => t && s.alive[t]);
    if (!dp.length) { if (n.killByDead) { n.kill = null; n.killByDead = false; } return; }
    const r = plurality(dp);
    if (r.winner) n.kill = r.winner;
    else if (!(n.killByDead && r.tied.includes(n.kill))) n.kill = r.tied[crypto.getRandomValues(new Uint32Array(1))[0] % r.tied.length];
    n.killByDead = true;
  }
  // شنو باقي على اللاعب يسويه بالخطوة الحالية (عشان كل الشاشات تمشي بنفس الطريقة)
  todo(pid) {
    const s = this.s, n = s.night, r = s.roles[pid], out = [];
    if (!this.adv() || !(s.phase === "night" || s.phase === "night0")) return out;
    // المافيا الطالعين: بالليل يرشحون للاغتيال بس (اختيار ربعهم الحيين هو الأول)
    if (!s.alive[pid]) { if (this.deadMafiaCanPick(pid) && !(n.kill && n.sugg[pid] === n.kill)) out.push("kill"); return out; }
    const g = n.guess || {}, fg = n.fguess || {}, free = canGuessRole(r, s.phase);
    if (s.phase === "night0") {
      // الدور أول، وبعدين التخمين
      if (this.isStep("police") && r === "cop" && !this.qmap()[pid] && this.qUsed(pid) < (s.queryMax || 0)) out.push("query");
      // المافيا بالليلة الأولى: النصاب وبس (بدون «تشك بمنو؟»). وكل واحد يأكد بروحه، ما ننطر ربعه
      if (this.isStep("mafia") && isM(r) && (!this.fakesReady() || (n.fakeOk || {})[pid] !== this.fakeKey())) out.push("fake");
      if (this.isStep("police") && free && !g[pid]) out.push("guess");
      if (this.isStep("mafia") && !isM(r) && r !== "cop" && free && !fg[pid]) out.push("fguess"); // الشريف ما يخمن النصاب
      return out;
    }
    // المافيا: أول ما يرشح يطلع له «تشك بمنو؟»، حتى لو ما اتفقوا للحين. وبعدها يرجع يشوف ربعه إذا مختلفين
    const kill = isM(r) && !(n.kill && (n.killByJudge || n.sugg[pid] === n.kill)), later = kill && s.alive[n.sugg[pid]] && free && !g[pid];
    if (kill && !later) out.push("kill");
    if (r === "doctor" && !this.smap()[pid]) out.push("save");
    if (r === "cop" && !this.qmap()[pid] && this.qUsed(pid) < (s.queryMax || 0)) out.push("query");
    if (free && !g[pid]) out.push("guess");
    if (later) out.push("kill");
    return out;
  }
  // أكثر واحد مختار بخريطة تخمينات
  top(map) { const t = Object.create(null); for (const [a, b] of Object.entries(map || {})) if (this.s.alive[a] && this.s.alive[b]) t[b] = (t[b] || 0) + 1; const ids = Object.keys(t); if (!ids.length) return null; ids.sort((a, b) => t[b] - t[a]); return { id: ids[0], n: t[ids[0]] }; }
  // نقاط المحقق: تخمين صح على مافيا أو النصاب، للشعب بس، وما تبين إلا بنهاية اللعبة
  scoreNight() {
    const s = this.s, n = s.night;
    if (!this.adv() && !s.online) return;
    const pts = (s.dpts = s.dpts || {});
    for (const [a, b] of Object.entries(n.guess || {})) if (!isM(s.roles[a]) && isM(s.roles[b])) pts[a] = (pts[a] || 0) + 1;
    if (s.phase === "night0") for (const [a, b] of Object.entries(n.fguess || {})) if (!isM(s.roles[a]) && this.isFake(b)) pts[a] = (pts[a] || 0) + 1;
  }
  // خريطة شك الشعب للصبح: نسبة بس، بدون منو خمّن منو
  suspectMap() {
    const s = this.s, t = {}, g = s.night.guess || {};
    for (const b of Object.values(g)) if (s.alive[b] !== undefined) t[b] = (t[b] || 0) + 1;
    const total = Object.values(t).reduce((a, b) => a + b, 0);
    s.suspect = total ? { total, list: Object.entries(t).sort((a, b) => b[1] - a[1]).map(([id, c]) => ({ id, pct: Math.round((c / total) * 100) })) } : null;
  }
  // اللي انغتال الصبح ما يطلع بخريطة الشك، والنسب تنحسب من جديد
  filterSuspect(sp) {
    const s = this.s, raw = Object.entries(s.night.guess || {}).filter(([, b]) => s.alive[b]).map(([, b]) => b);
    if (!raw.length) return null;
    const t = {}; raw.forEach((b) => (t[b] = (t[b] || 0) + 1));
    return { total: raw.length, list: Object.entries(t).sort((a, b) => b[1] - a[1]).map(([id, c]) => ({ id, pct: Math.round((c / raw.length) * 100) })) };
  }
  detectives() {
    const s = this.s, p = s.dpts || {};
    return Object.entries(p).filter(([id, v]) => v > 0 && !isM(s.roles[id])).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id, v]) => ({ id, name: this.nm(id), pts: v }));
  }
  // منو دوره يصوّت الحين
  curVoter() {
    const s = this.s;
    if (s.phase !== "vote") return null;
    while (s.voteTurn < s.voteOrder.length && !s.alive[s.voteOrder[s.voteTurn]]) s.voteTurn++;
    return s.voteOrder[s.voteTurn] || null;
  }
  castVote(v, t) {
    const s = this.s;
    if (!v || v !== this.curVoter() || (t !== "none" && (!s.alive[t] || t === v))) return; // "none" = ما يبي يصوّت على أحد
    s.votes[v] = t;
    s.voteTurn++;
    this.curVoter();
    if (this.au()) { if (this.curVoter()) this.setDl(ON.vote); else s.deadline = Date.now() + 1500; }
    s.announce = this.curVoter() ? `دور ${this.nm(this.curVoter())} يصوّت.` : this.au() ? "الكل صوّت، النتيجة طالعة." : "الكل صوّت. القاضي بيطلّع النتيجة.";
  }
  log(t) { this.s.log.push(t); if (this.s.log.length > 120) this.s.log.shift(); }
  ev(type, extra = {}) { this.s.event = { id: sid(), at: Date.now(), type, ...extra }; }
  note(id, t) { (this.s.notes[id] = this.s.notes[id] || []).push(t); }

  /* ---------- أوامر القاضي ---------- */
  async judgeCmd(m) {
    const s = this.s, id = m.id;
    switch (m.t) {
      case "kick":
        if (s.demo) break; // التجربة: لاعبينها ثابتين
        if (s.online && s.phase !== "lobby" && s.players[id] && id !== s.hostPid) {
          // المضيف طرد واحد وسط اللعبة: يطلع من اللعبة ويتسكر عليه
          if ((s.spect || []).includes(id)) { s.spect = s.spect.filter((x) => x !== id); delete s.players[id]; }
          else {
            s.players[id].kicked = true;
            if (s.alive[id]) { s.alive[id] = false; (s.why = s.why || {})[id] = "طرده المضيف"; this.log(`${this.nm(id)} طرده المضيف ← ${ROLE_N[s.roles[id]] || ""}`); }
            if (s.sniperPending === id) s.sniperPending = null;
            this.notice(`المضيف طرد ${this.nm(id)} من اللعبة`);
            if (s.phase !== "over") this.checkWin();
          }
          for (const w of this.ctx.getWebSockets()) { const a = w.deserializeAttachment(); if (a && a.pid === id) { this.send(w, { t: "kicked" }); w.serializeAttachment({}); } }
          break;
        }
        if (s.phase === "lobby" && s.players[id]) {
          s.lobby = s.lobby.filter((x) => x !== id); delete s.players[id]; if (s.ready) delete s.ready[id];
          for (const w of this.ctx.getWebSockets()) {
            const a = w.deserializeAttachment();
            if (a && a.pid === id) { this.send(w, { t: "kicked" }); w.serializeAttachment({}); }
          }
        }
        break;
      case "settings": // القاضي يغير الإعدادات قبل التوزيع
        if (s.phase === "lobby") {
          const mode = m.mode === "custom" ? "custom" : "default";
          const mafia = Math.max(1, Math.min(MAX_PLAYERS, parseInt(m.mafia, 10) || 2));
          const talk = Math.max(10, Math.min(300, Math.round((parseInt(m.talk, 10) || TALK) / 5) * 5));
          const cops = Math.max(1, Math.min(MAX_PLAYERS, parseInt(m.cops, 10) || 1));
          const docs = Math.max(1, Math.min(MAX_PLAYERS, parseInt(m.docs, 10) || 1));
          const cap = Math.max(MIN_PLAYERS, Math.min(MAX_PLAYERS, parseInt(m.cap, 10) || MAX_PLAYERS));
          s.settings = { mode, mafia, talk, cops, docs, cap, adv: !!(+m.adv), grave: !!(+m.grave), assist: !s.online && !!(+m.assist) };
        }
        break;
      case "start": return this.paidStart();
      case "begin":
        // القاضي يبدا اللعبة بعد ما شاف الكل أدوارهم، والكروت تنشال
        if (s.phase === "deal") { Object.assign(s, { phase: "night0", step: this.stepsFor("night0")[0], announce: "الليلة الأولى بدت." }); this.ev("dusk"); this.setDl(NIGHT0_SEC + DUSK_SEC); }
        break;
      case "next": if (s.phase === "night0") break; return this.next(); // الليلة الأولى وقتها ثابت، والصبح يطلع بروحه
      case "night": return this.goNight();
      case "vote":
        if (s.phase === "day" && s.canVote && !s.sniperPending) {
          const o = this.aliveIds();
          for (let i = o.length - 1; i > 0; i--) { const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1); [o[i], o[j]] = [o[j], o[i]]; }
          s.votes = {}; s.voteOrder = o; s.voteTurn = 0; s.phase = "vote"; s.timer = null;
          s.announce = `التصويت بالدور. أول واحد: ${this.nm(o[0])}.`;
          if (this.au()) this.setDl(ON.vote);
        }
        break;
      case "closeVote": if (s.phase === "vote" && !this.curVoter()) this.closeVote(); break; // لازم الكل يصوّت
      case "voteFor": if (s.phase === "vote") this.castVote(this.curVoter(), id); break; // القاضي يصوّت بدال اللي تلفونه فيه مشكلة
      case "talk":
        if (s.phase === "day" && s.alive[id] && !s.sniperPending) { s.timer = { pid: id, name: this.nm(id), endsAt: Date.now() + this.talkSec() * 1000, dur: this.talkSec(), id: sid() }; (s.talked = s.talked || {})[id] = true; s.announce = ""; if (this.au()) { s.talkQ = (s.talkQ || []).filter((x) => x !== id); s.deadline = s.timer.endsAt; } }
        break;
      case "stopT": s.timer = null; if (this.au() && s.phase === "day") s.deadline = Date.now() + 1500; break;
      case "restartT": if (s.timer && s.phase === "day") { s.timer = { ...s.timer, endsAt: Date.now() + (s.timer.dur || this.talkSec()) * 1000, id: sid() }; if (this.au()) s.deadline = s.timer.endsAt; } break;
      case "assist": // القاضي يوقف القاضي الآلي ويمسك اللعبة، أو يرجّعه يكمل من مكانه
        if (!s.online && s.assist && s.phase !== "lobby" && s.phase !== "over") {
          const on = !!(+m.v);
          if (on === !!s.assistOn) break;
          s.assistOn = on;
          if (!on) { if (s.phase !== "night0") s.deadline = null; this.log("القاضي وقف القاضي الآلي"); }
          else { this.resumeAuto(); this.log("القاضي رجّع القاضي الآلي"); }
        }
        break;
      case "closeFx": // القاضي يسكر صورة النتيجة عند الكل
        if (s.event) { s.event.closed = true; if (s.event.after) s.event.after.closed = true; }
        break;
      case "setFake":
        if (s.phase === "night0" && isM(s.roles[id]) && s.alive[id] && !(s.fakesDone || []).includes(id)) { s.fakeCop = id; s.night.fakeByJudge = true; this.log(`القاضي حط ${this.nm(id)} نصاب`); this.lockFake(); }
        break;
      case "fakeOkAll": // تلفون واحد من المافيا علق: القاضي يكمل بدون تأكيدهم
        if (s.phase === "night0" && this.isStep("mafia") && this.fakesReady()) { const k = this.fakeKey(); s.night.fakeOk = Object.fromEntries(this.aliveIds().filter((i) => isM(s.roles[i])).map((i) => [i, k])); }
        break;
      case "killFor": // تلفونات المافيا فيها مشكلة: القاضي يختار منو ينغتال
        if (s.phase === "night" && this.isStep("mafia") && s.alive[id]) { s.night.kill = id; s.night.killByJudge = true; this.log(`القاضي اختار الاغتيال بدال المافيا: ${this.nm(id)}`); }
        break;
      case "saveFor":
        if (s.phase === "night" && this.isStep("doctor") && s.alive[id]) {
          const docs = this.aliveIds().filter((i) => s.roles[i] === "doctor"), sv = this.smap();
          const by = docs.includes(m.by) ? m.by : docs.find((i) => !sv[i]);
          if (by) { s.night.save = { ...sv, [by]: id }; this.log(`القاضي فزع بدال ${this.nm(by)}: ${this.nm(id)}`); }
        }
        break;
      case "queryFor": {
        const cops = this.aliveIds().filter((i) => s.roles[i] === "cop"), q = this.qmap();
        const cop = cops.includes(m.by) ? m.by : cops.find((i) => !q[i] && this.qUsed(i) < (s.queryMax || 0));
        if (cop) this.doQuery(cop, id); break;
      }
      case "pickKill":
        if (s.phase === "night" && this.isStep("mafia") && Object.values(s.night.sugg).includes(id)) { s.night.kill = id; s.night.killByJudge = true; }
        break;
      case "snipeFor": if (s.sniperPending && s.alive[id] && id !== s.sniperPending) this.resolveSnipe(s.sniperPending, id); break;
      case "newGame":
        if (s.online && s.phase !== "lobby" && s.phase !== "over") this.notice("المضيف لغى اللعبة ورجعتوا للانتظار. اللي يبي يدخل يقدر يدخل الحين.");
        // المتفرجين يدخلون اللعبة الجاية، والمطرودين يطلعون نهائي
        for (const id of s.spect || []) if (s.players[id] && !s.lobby.includes(id)) { if (s.lobby.length < this.capFor()) s.lobby.push(id); else { this.dropFull(id); delete s.players[id]; } }
        s.spect = [];
        for (const id of Object.keys(s.players)) if (s.players[id].kicked) { s.lobby = s.lobby.filter((x) => x !== id); delete s.players[id]; }
        Object.assign(s, { idleDl: null, phase: "lobby", step: null, round: 0, timer: null, sniperPending: null, winner: null, announce: "", event: null, order: [], alive: {}, roles: {}, fakeCop: null, fakesDone: [], notes: {}, votes: {}, voteOrder: [], voteTurn: 0, night: blankNight(), advOn: false, dpts: {}, suspect: null, deadline: null, talkQ: [], chats: { mafia: [], grave: [], town: [] }, offSince: {} });
        break;
    }
  }

  // قبل لا تبدي اللعبة: إذا الغرفة لها صاحب، تنخصم منه لعبة وحدة. وإذا ما عنده رصيد ما تبدي
  canStart() {
    const s = this.s;
    const ids = s.lobby.filter((id) => s.players[id]);
    if (s.phase !== "lobby" || ids.length < MIN_PLAYERS) return false;
    if (!s.online && !s.demo && !ids.every((id) => (s.ready || {})[id])) return false;
    if (this.sets().mode === "custom") { const n = ids.length; if (this.mafiaFor(n) + this.copsFor(n) + this.docsFor(n) + 1 > n) return false; }
    return true;
  }
  async paidStart() {
    const s = this.s;
    if (s.demo || !billingOn(this.env)) return this.start(); // التجربة مجانية، والحسابات مطفية = مجاني
    const toHost = (text) => { for (const w of this.ctx.getWebSockets()) { const a = w.deserializeAttachment() || {}; if (a.judge || (a.pid && a.pid === s.hostPid)) this.err(w, text); } };
    // غرفة انفتحت قبل تفعيل الحسابات: ما لها صاحب، فلازم غرفة جديدة
    if (!s.acct) { if (this.canStart()) toHost("هالغرفة انفتحت قبل الحسابات. افتح غرفة جديدة من حسابك."); return; }
    if (this.starting) return; // طلب بدء ثاني وهو للحين يخصم
    if (!this.canStart()) return;
    this.starting = true;
    const A = acctStub(this.env), ref = `${s.code}:${s.createdAt}:${s.gen + 1}`, gen0 = s.gen;
    try {
      const r = await A.consume(s.acct, ref);
      if (!r.ok) { if (this.s === s) toHost(r.error || "ما قدرنا نخصم من الرصيد."); return; }
      // خلال الخصم ممكن أحد طلع أو انطرد أو تسكرت الغرفة: إذا ما بدت اللعبة نرجّع اللعبة للرصيد
      if (this.s === s && this.canStart()) this.start();
      if (this.s !== s || s.gen === gen0) {
        if (!r.dup) await A.refund(s.acct, r.ref);
        if (this.s === s) toHost("ما بدت اللعبة، وما انخصم شي من رصيدك.");
        return;
      }
      s.credits = r.credits;
    } catch (e) {
      console.log("consume", e && e.stack);
      if (this.s === s) toHost("صار خطأ بالرصيد، جرّب مرة ثانية.");
    } finally { this.starting = false; }
  }
  start() {
    const s = this.s;
    const ids = s.lobby.filter((id) => s.players[id]);
    if (s.phase !== "lobby" || ids.length < MIN_PLAYERS) return;
    // بغرفة القاضي: ما تبدا لين الكل يدوس جاهز (التجربة ما تحتاج)
    if (!s.online && !s.demo && !ids.every((id) => (s.ready || {})[id])) return;
    const sh = [...ids];
    for (let i = sh.length - 1; i > 0; i--) { const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1); [sh[i], sh[j]] = [sh[j], sh[i]]; }
    const n = ids.length, cu = this.sets().mode === "custom", roles = {};
    let m = this.mafiaFor(n), c = cu ? this.copsFor(n) : Math.min(this.copsFor(n), m), d = this.docsFor(n);
    // بالمخصص: إذا الأدوار أكثر من اللاعبين ما نوزع (القاضي يعدّل الأعداد)
    if (cu && m + c + d + 1 > n) return;
    while (m + c + d + 1 > n && d > 1) d--;
    while (m + c + d + 1 > n && c > 1) c--;
    sh.forEach((id, i) => { roles[id] = i < m ? "mafia" : i < m + c ? "cop" : i < m + c + d ? "doctor" : i === m + c + d ? "sniper" : "citizen"; });
    Object.assign(s, {
      gen: s.gen + 1, order: ids, roles, alive: Object.fromEntries(ids.map((i) => [i, true])),
      why: {}, phase: "deal", step: null, round: 0, timer: null, sniperPending: null, winner: null, canVote: false,
      fakeCop: null, fakesDone: [], fakesJudge: [], fakeNeed: Math.min(c, m), advOn: true /* نفس طريقة اللعب بكل الأوضاع: الإعدادات المتقدمة دايم */, dpts: {}, suspect: null, notes: {}, votes: {}, voteOrder: [], voteTurn: 0, voteHist: [], night: blankNight(), log: [], queryMax: m, queriesUsed: {},
      announce: "كل واحد يقلب كرته ويشوف دوره.",
    });
    s.ready = {};
    // القاضي المساعد: القاضي الآلي يمشي اللعبة، والقاضي يقدر يوقفه ويمسكها بيده
    s.assist = !s.online && !!this.sets().assist; s.assistOn = s.assist;
    this.ev("deal");
    if (s.online) { s.chats = { mafia: [], grave: [], town: [] }; s.offSince = {}; }
    s.talkQ = [];
    if (this.au()) this.setDl(ON.deal);
    this.log(`بدت اللعبة: ${n} لاعبين، ${m} مافيا${c > 1 ? `، ${c} شرطة` : ""}${d > 1 ? `، ${d} دكاترة` : ""}`);
  }

  next(force = false) {
    const s = this.s;
    if (s.phase !== "night0" && s.phase !== "night") return;
    if (!force && !this.stepDone()) return;
    const steps = this.stepsFor(s.phase);
    const i = steps.indexOf(s.step);
    if (i < steps.length - 1) { s.step = steps[i + 1]; if (this.au()) this.setDl(ON[s.step]); return; }
    // غرفة القاضي (الليل بدون وقت ثابت): القاضي دز للصبح وفيه ناس ما اختاروا «تشك بمنو؟» ← يبدا عد ١٥ ثانية لهم
    if (s.phase === "night" && !this.au() && !s.idleGo && this.idleList().length) { if (!s.idleDl) s.idleDl = Date.now() + IDLE_SEC * 1000 * this.spd(); return; }
    s.idleDl = null;
    const lazy = this.idleKick();
    this.scoreNight();
    if (s.phase === "night0") {
      // نخبر المافيا إذا القاضي عيّن النصاب عنهم
      for (const f of this.judgeFakes()) for (const mm of this.aliveIds().filter((i) => isM(s.roles[i])))
        this.note(mm, `${this.au() || s.night.fakeAuto ? "خلص الوقت واللعبة اختارت عنكم" : "القاضي اختار عنكم"}: ${mm === f ? "أنت صرت النصاب" : `صار ${this.nm(f)} النصاب`}`);
      if (this.adv()) this.suspectMap();
      Object.assign(s, { phase: "day", step: null, round: 1, canVote: false, talked: {}, announce: "الصبح. الشرطة طالعين للكل بتلفوناتهم." + this.idleTxt(lazy), deadline: null });
      if (lazy.length && s.suspect) s.suspect = this.filterSuspect(s.suspect);
      this.ev("dawn");
      if (lazy.length) this.checkWin();
      if (this.au() && s.phase === "day") this.dayStart();
      return;
    }
    if (this.adv()) this.suspectMap();
    this.resolveMorning(lazy);
    if (s.suspect) s.suspect = this.filterSuspect(s.suspect);
  }
  // اللي للحين ما اختاروا «تشك بمنو؟» (الأحياء بس)
  idleList() { const s = this.s, g = s.night.guess || {}; return this.adv() ? this.aliveIds().filter((i) => !g[i] && canGuessRole(s.roles[i], s.phase)) : []; }
  // نهاية الليل: اللي ما اختار ينطرد ويروح للمقبرة. القناص إذا انطرد ما يسحب أحد (دوره ينلغي)
  idleKick() {
    const s = this.s, out = this.idleList();
    for (const id of out) { s.alive[id] = false; (s.why = s.why || {})[id] = "انطرد لأنه ما اختار"; this.log(`${this.nm(id)} انطرد لأنه ما اختار «تشك بمنو؟» ← ${ROLE_N[s.roles[id]]}`); this.notice(`${this.nm(id)} انطرد لأنه مو ملتزم باللعبة`); }
    return out;
  }
  idleTxt(ids) { return ids.length ? ` ${ids.map((i) => this.nm(i)).join(" و")} ${ids.length > 1 ? "انطردوا لأنهم مو ملتزمين" : "انطرد لأنه مو ملتزم"} باللعبة.` : ""; }

  goNight() {
    const s = this.s;
    if (s.sniperPending) return;
    if (!(s.phase === "result" || (s.phase === "day" && !s.canVote))) return;
    Object.assign(s, { idleDl: null, phase: "night", step: this.stepsFor("night")[0], suspect: null, timer: null, talkQ: [], votes: {}, voteOrder: [], voteTurn: 0, night: blankNight(), announce: "الليل بدا. كل واحد يتابع تلفونه." });
    this.ev("dusk");
    if (this.au()) this.setDl(ON[s.step]);
  }

  eliminate(id, why) { this.s.alive[id] = false; (this.s.why = this.s.why || {})[id] = why; this.log(`${this.nm(id)} طلع (${why}) ← ${ROLE_N[this.s.roles[id]]}`); }

  resolveMorning(lazy = []) {
    const s = this.s, saved = Object.values(this.smap());
    let k = s.night.kill, msg;
    if (k && lazy.includes(k)) { k = null; msg = ""; } // اللي اختاروه المافيا انطرد قبل: ما فيه اغتيال
    else if (!k) { msg = "المافيا ما عرفوا يغتالون أحد الليلة."; this.ev("nokill"); }
    else if (saved.includes(k)) { msg = "اغتيال شامط، الدكتور موجووووود 🔥"; this.log(`الدكتور لحّق على ${this.nm(k)}`); this.ev("saved"); }
    else {
      this.eliminate(k, "اغتيال");
      msg = `${s.roles[k] === "sniper" ? `ودّع ${this.nm(k)}` : `تم اغتيال ${this.nm(k)}`} وطلع من اللعبة. صيدة سهلة والدكتور مدوّج 😴`;
      const sniper = s.roles[k] === "sniper";
      if (sniper) { msg = ""; s.sniperPending = k; this.snipeStart(); } // القناص: الكل قرأ الخبر بالمشهد، وبعده شاشة السكوب عند الكل
      this.ev("kill", { who: this.nm(k), sniper });
    }
    Object.assign(s, { phase: "day", step: null, round: s.round + 1, canVote: true, talked: {}, announce: ((msg || "") + this.idleTxt(lazy)).trim(), timer: null });
    if (!s.sniperPending) this.checkWin();
    if (this.au() && s.phase === "day") this.dayStart();
  }

  closeVote() {
    const s = this.s, t = Object.create(null);
    (s.voteHist = s.voteHist || []).push({ ...s.votes });
    this.aliveIds().forEach((v) => { const x = s.votes[v]; if (x && s.alive[x]) t[x] = (t[x] || 0) + 1; });
    const max = Math.max(0, ...Object.values(t));
    const top = Object.keys(t).filter((k) => t[k] === max);
    let msg;
    if (max === 0) { msg = "ما أحد صوّت، التصويت ما ينحسب."; this.ev("tie", { none: true }); }
    else if (top.length > 1) { msg = "تعادلوا بالأصوات، التصويت ما ينحسب."; this.log("تعادل بالتصويت"); this.ev("tie"); }
    else {
      const o = top[0];
      this.eliminate(o, "تصويت");
      msg = `${this.nm(o)} طلع بالتصويت (${votesTxt(max)}).`;
      const sniper = s.roles[o] === "sniper";
      if (sniper) { msg = ""; s.sniperPending = o; this.snipeStart(); }
      this.ev("out", { who: this.nm(o), votes: max, sniper });
    }
    s.announce = msg;
    s.phase = "result";
    if (!s.sniperPending) this.checkWin();
    if (this.au() && s.phase === "result") this.setDl(s.sniperPending ? ON.sniper : ON.result);
  }

  // عداد القناص (كل الأوضاع): دقيقة، بعدها يسأله «تحتاج وقت؟»، وإذا ما رد بخمس ثواني تروح عليه
  snipeStart() { const s = this.s; s.snipeAsk = null; s.snipeDl = Date.now() + SNIPE_SEC * 1000 * this.spd(); }
  snipeMore(pid) { const s = this.s; if (s.sniperPending === pid && s.snipeAsk) { s.snipeAsk = null; s.snipeDl = Date.now() + SNIPE_SEC * 1000 * this.spd(); } }
  snipeTick() {
    const s = this.s;
    if (!s.sniperPending) { s.snipeDl = null; s.snipeAsk = null; return; }
    if (!s.snipeAsk) { s.snipeAsk = Date.now() + SNIPE_ASK * 1000 * Math.max(this.spd(), 0.6); s.snipeDl = s.snipeAsk; return; }
    // ما رد: تروح عليه السحبة
    this.log(`القناص ${this.nm(s.sniperPending)} ما اختار`);
    s.announce = `القناص ${this.nm(s.sniperPending)} ما سحب أحد.`;
    s.sniperPending = null; s.snipeDl = null; s.snipeAsk = null;
    this.checkWin();
    if (this.au() && s.phase === "day" && !s.timer) this.setDl(ON.pre);
    if (this.au() && s.phase === "result") this.setDl(ON.result);
  }
  resolveSnipe(sn, t) {
    const s = this.s;
    s.snipeDl = null; s.snipeAsk = null;
    this.eliminate(t, "سحبه القناص");
    this.note(sn, `سحبت ${this.nm(t)} وياك.`); // دوره ما يبين لأحد (إلا القاضي)
    s.sniperPending = null;
    s.announce = `القناص ${this.nm(sn)} سحب ${this.nm(t)} وياه.`;
    this.ev("snipe", { who: this.nm(t) });
    this.checkWin();
    if (this.au() && s.phase === "day" && !s.timer) this.setDl(ON.pre);
    if (this.au() && s.phase === "result") this.setDl(ON.result);
  }

  // أفضل لاعبين من الشعب: الأكثر تصويت صح على المافيا، وإذا تعادلوا الأقل غلط
  best() {
    const s = this.s, sc = {};
    for (const round of s.voteHist || []) for (const [v, t] of Object.entries(round)) {
      if (isM(s.roles[v]) || !s.roles[v]) continue;
      const x = (sc[v] = sc[v] || { ok: 0, bad: 0 });
      if (isM(s.roles[t])) x.ok++; else x.bad++;
    }
    return Object.entries(sc).filter(([, x]) => x.ok > 0)
      .sort((a, b) => b[1].ok - a[1].ok || a[1].bad - b[1].bad)
      .slice(0, 3).map(([id]) => ({ id, name: this.nm(id) }));
  }

  checkWin() {
    const s = this.s, al = this.aliveIds();
    const m = al.filter((i) => isM(s.roles[i])).length, t = al.length - m;
    let w = null;
    if (m === 0) w = "town"; else if (m >= t) w = "mafia";
    if (!w) return;
    Object.assign(s, { phase: "over", winner: w, timer: null, step: null, deadline: null });
    s.announce = w === "town" ? "الشعب فاز! صادوا كل المافيا." : "المافيا فازت! صاروا قد الشعب.";
    const prev = s.event;
    this.ev("win", { winner: w, after: prev && prev.type !== "win" ? prev : null });
    this.log(s.announce);
  }

  // تفتيشات الشريف كلها باللعبة بعدد المافيا، وحدة بالليلة
  doQuery(cop, t) {
    const s = this.s, n = s.night;
    if (!((s.phase === "night" || s.phase === "night0") && this.isStep("police") && s.alive[cop] && s.alive[t] && t !== cop && !this.qmap()[cop] && this.qUsed(cop) < (s.queryMax || 0))) return;
    n.queried = { ...this.qmap(), [cop]: t };
    s.queriesUsed = { ...(s.queriesUsed && typeof s.queriesUsed === "object" ? s.queriesUsed : {}), [cop]: this.qUsed(cop) + 1 };
    const ans = isM(s.roles[t]) ? "مافيا" : "شعب";
    this.note(cop, `${nightName(s.phase === "night0" ? 1 : s.round + 1)}: ${this.nm(t)} طلع ${ans}`);
    this.log(`${this.nm(cop)} (الشريف) فتّش عن ${this.nm(t)} ← ${ans}`);
  }

  // يثبت النصاب الحالي إذا باقي نصابين بعده
  lockFake() {
    const s = this.s, done = s.fakesDone || [];
    if (!s.fakeCop || done.length + 1 >= (s.fakeNeed || 1)) return;
    if (s.night.fakeByJudge) s.fakesJudge = [...(s.fakesJudge || []), s.fakeCop];
    s.fakesDone = [...done, s.fakeCop]; s.fakeCop = null; s.night.fake = {}; s.night.fakeByJudge = false;
  }

  /* =========== الصوت (كلاودفلير Realtime) =========== */
  rtcCfg() { const e = this.env || {}; return e.REALTIME_APP_ID && e.REALTIME_APP_TOKEN ? { id: e.REALTIME_APP_ID, token: e.REALTIME_APP_TOKEN } : null; }
  // يتكلم بالمايك العام: قبل اللعبة وبعدها الكل، ووسط اللعبة بس صاحب الدور
  rtcCanTalk(pid) {
    const s = this.s;
    if (!s.online || s.local) return false;
    if (s.phase === "lobby" || s.phase === "over") return true;
    return s.phase === "day" && !!s.timer && s.timer.pid === pid && !!s.alive[pid];
  }
  // مكالمة المافيا: بالليل بس، للمافيا الأحياء
  rtcCanMafia(pid) { const s = this.s; return !!s.online && !s.local && (s.phase === "night" || s.phase === "night0") && isM(s.roles[pid]) && !!s.alive[pid]; }
  // منو يسمع منو: "pid:talk" أو "pid:mafia"
  rtcAllowed(pid) {
    const s = this.s, rtc = s.rtc || {}, out = [];
    if (!s.online || s.local || !s.players[pid] || s.players[pid].kicked) return out;
    const has = (p, n) => rtc[p] && rtc[p].prod && rtc[p].live && (rtc[p].pub || []).includes(n);
    const ids = s.phase === "lobby" ? s.lobby : s.order;
    if (s.phase === "lobby" || s.phase === "over") { for (const p of ids) if (p !== pid && has(p, "talk")) out.push(p + ":talk"); return out; }
    if (s.phase === "day" && s.timer && s.timer.pid !== pid && has(s.timer.pid, "talk")) out.push(s.timer.pid + ":talk");
    if (s.phase === "night" || s.phase === "night0") {
      const dead = !s.alive[pid], meM = isM(s.roles[pid]) && !dead;
      if (meM || (dead && s.order.includes(pid))) for (const p of this.aliveIds()) if (p !== pid && isM(s.roles[p]) && has(p, "mafia")) out.push(p + ":mafia");
    }
    return out;
  }
  async sfu(path, method, body) {
    const c = this.rtcCfg();
    if (this.env && this.env.RTC_FAKE) { // للتجربة المحلية بس: ردود وهمية بدال كلاودفلير
      if (path.endsWith("/sessions/new")) return { sessionId: sid() + sid() };
      if (path.endsWith("/tracks/new")) return { requiresImmediateRenegotiation: !!(body.tracks || []).find((x) => x.location === "remote"), sessionDescription: { type: "offer", sdp: "fake" }, tracks: (body.tracks || []).map((x) => ({ ...x, mid: x.mid || String(Math.floor(Math.random() * 1e6)) })) };
      return { tracks: [], sessionDescription: { type: "answer", sdp: "fake" } };
    }
    const r = await fetch(`https://rtc.live.cloudflare.com/v1/apps/${encodeURIComponent(c.id)}${path}`, {
      method, headers: { Authorization: `Bearer ${c.token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
    });
    let j = {}; try { j = await r.json(); } catch {}
    if (!r.ok || j.errorCode) throw new Error(`sfu ${r.status} ${j.errorCode || ""} ${j.errorDescription || ""}`.trim());
    return j;
  }
  // يسكر اللي ما يحق له يسمعه (يصير بعد كل تغيير بالحالة، حتى لو التلفون ما طلب)
  async rtcPrune(pid) {
    const s = this.s, me = (s.rtc || {})[pid];
    if (!me || !me.cons || !(me.subs || []).length) return false;
    const allow = new Set(this.rtcAllowed(pid)), drop = me.subs.filter((x) => !allow.has(x.key) || (s.rtc[x.key.split(":")[0]] || {}).prod !== x.prod);
    if (!drop.length) return false;
    try { await this.sfu(`/sessions/${me.cons}/tracks/close`, "PUT", { force: true, tracks: drop.map((x) => ({ mid: x.mid })) }); } catch (e) { console.log("prune", e.message); return false; } // فشل: نخليها ونعيد المحاولة
    me.subs = me.subs.filter((x) => !drop.includes(x));
    return true;
  }
  rtcEnforce() {
    if (!this.rtcCfg() || !this.s || !this.s.rtc) return;
    const run = (async () => { let ch = false; for (const pid of Object.keys(this.s.rtc)) ch = (await this.rtcPrune(pid)) || ch; if (ch) await this.save(); })();
    this.ctx.waitUntil ? this.ctx.waitUntil(run) : run.catch(() => {});
  }
  async rtc(req) {
    const s = this.s;
    if (!s || !this.alive()) return json({ error: "gone" }, 410);
    if (!s.online || s.local) return json({ error: "not online" }, 400);
    if (!this.rtcCfg()) return json({ error: "voice off" }, 503);
    let m; try { m = await req.json(); } catch { return json({ error: "bad json" }, 400); }
    const pid = Object.keys(s.players).find((id) => s.players[id].token === m.token);
    if (!pid || s.players[pid].kicked) return json({ error: "who" }, 403);
    const rtc = (s.rtc = s.rtc || {}), me = (rtc[pid] = rtc[pid] || {});
    try {
      if (m.op === "producer") {
        // تلفون اللاعب يرسل المايك: مسارين (العام والمافيا)، والتشغيل والكتم من التلفون نفسه
        const names = (m.tracks || []).map((x) => x.name).filter((n) => n === "talk" || n === "mafia");
        const sess = await this.sfu("/sessions/new", "POST");
        const r = await this.sfu(`/sessions/${sess.sessionId}/tracks/new`, "POST", {
          sessionDescription: m.offer, tracks: (m.tracks || []).filter((x) => names.includes(x.name)).map((x) => ({ location: "local", mid: x.mid, trackName: x.name })),
        });
        me.prod = sess.sessionId; me.pub = names; me.live = false; // يصير متاح للسماع بعد ما يتصل فعلاً
        await this.save();
        return json({ answer: r.sessionDescription });
      }
      if (m.op === "live") {
        if (!me.prod) return json({ error: "no producer" }, 409);
        me.live = true;
        await this.save(); this.broadcast();
        return json({ ok: true });
      }
      if (m.op === "consumer") {
        const sess = await this.sfu("/sessions/new", "POST");
        me.cons = sess.sessionId; me.subs = [];
        await this.save();
        return json({ ok: true });
      }
      if (m.op === "sync") {
        if (!me.cons) return json({ error: "no consumer" }, 409);
        await this.rtcPrune(pid);
        const have = new Set((me.subs || []).map((x) => x.key));
        const add = this.rtcAllowed(pid).filter((k) => !have.has(k));
        let offer = null;
        if (add.length) {
          const r = await this.sfu(`/sessions/${me.cons}/tracks/new`, "POST", {
            tracks: add.map((k) => { const [p, n] = k.split(":"); return { location: "remote", sessionId: rtc[p].prod, trackName: n }; }),
          });
          const byName = {};
          (r.tracks || []).forEach((x, i) => { if (x.mid && !x.errorCode) byName[i] = x.mid; });
          add.forEach((k, i) => { if (byName[i]) me.subs.push({ key: k, mid: byName[i], prod: rtc[k.split(":")[0]].prod }); });
          if (r.requiresImmediateRenegotiation) offer = r.sessionDescription;
        }
        await this.save();
        this.rtcEnforce(); // إذا تغيرت المرحلة خلال الطلب، نسكر اللي ما يحق له يسمعه
        return json({ offer, subs: (me.subs || []).map((x) => ({ key: x.key, mid: x.mid })) });
      }
      if (m.op === "answer") {
        if (!me.cons) return json({ error: "no consumer" }, 409);
        await this.sfu(`/sessions/${me.cons}/renegotiate`, "PUT", { sessionDescription: m.answer });
        return json({ ok: true });
      }
      return json({ error: "op" }, 400);
    } catch (e) {
      console.log("rtc", m.op, e.message);
      return json({ error: e.message }, 502);
    }
  }

  /* =========== القاضي الآلي (الأون لاين) =========== */
  // ONLINE_SPEED: للتجربة المحلية بس (يسرّع الأوقات)، وبالموقع ما ينحط
  spd() { const v = this.env && +this.env.ONLINE_SPEED; return v > 0 ? v : 1; }
  setDl(sec) { this.s.deadline = Date.now() + sec * 1000 * this.spd(); }
  chat(pid, m) {
    const s = this.s, text = clean(m.text, 300);
    if (!s.online || s.local || !text || !s.order.includes(pid) || (s.spect || []).includes(pid)) return;
    const dead = !s.alive[pid], ch = (s.chats = s.chats || { mafia: [], grave: [] });
    const msg = { id: sid(), pid, name: this.nm(pid), text, at: Date.now() };
    if (m.ch === "mafia" && isM(s.roles[pid]) && !dead && (s.phase === "night" || s.phase === "night0")) { ch.mafia.push(msg); if (ch.mafia.length > CHAT_MAX) ch.mafia.shift(); }
    if (m.ch === "grave" && dead && s.phase !== "over") { ch.grave.push(msg); if (ch.grave.length > CHAT_MAX) ch.grave.shift(); }
    if (m.ch === "town" && !dead && ["day", "vote", "result"].includes(s.phase)) { ch.town = ch.town || []; ch.town.push(msg); if (ch.town.length > CHAT_MAX) ch.town.shift(); }
  }
  // اللاعب اللي فاصل ومحتاجينه: ننطره لين تكمل دقيقة من فصلته
  graceFor(ids) {
    const s = this.s, on = this.onlineSet(), off = s.offSince || {};
    let until = 0;
    for (const i of ids) if (!on.has(i) && off[i]) until = Math.max(until, off[i] + ON.grace * 1000 * this.spd());
    return until > Date.now() ? until : 0;
  }

  // يتقدم بروحه أول ما الكل يخلص (عشان محد ينطر)
  autoAdvance() {
    const s = this.s;
    // الليل بكل الأوضاع وقته ثابت (دقيقة): ما يخلص بدري حتى لو الكل اختار، عشان السرعة ما تكشف شي
    if (s.phase === "vote" && !this.curVoter() && s.deadline > Date.now() + 1500) s.deadline = Date.now() + 1500;
    if (s.phase === "result" && s.sniperPending === null && s.event && s.event.type === "snipe") { /* handled in resolveSnipe */ }
  }
  // القاضي المساعد رجع يشتغل: يكمل من نفس المكان
  resumeAuto() {
    const s = this.s;
    switch (s.phase) {
      case "deal": this.setDl(ON.deal); break;
      case "night0": if (!s.deadline) this.setDl(ON.night0); break;
      case "night": this.setDl(ON.all); break;
      case "day":
        if (s.timer && s.timer.endsAt > Date.now()) { s.deadline = s.timer.endsAt; s.talkQ = this.talkOrder(); }
        else { const a = s.announce; this.dayStart(); s.announce = a; }
        break;
      case "vote": this.setDl(ON.vote); break;
      case "result": this.setDl(s.sniperPending ? ON.sniper : ON.result); break;
    }
  }
  // دور الكلام: الشرطة أول (عشوائي)، وبعدين الباقين عشوائي. اللي سولف أو يسولف الحين ما ينعاد
  talkOrder() {
    const s = this.s, t = s.talked || {}, al = this.aliveIds().filter((i) => !t[i] && !(s.timer && s.timer.pid === i));
    const sh = (a) => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
    const cops = sh(al.filter((i) => s.roles[i] === "cop" || this.isFake(i)));
    return [...cops, ...sh(al.filter((i) => !cops.includes(i)))];
  }
  dayStart() {
    const s = this.s, al = this.aliveIds();
    const sh = (a) => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
    s.timer = null;
    s.talkQ = this.talkOrder();
    const cops = s.talkQ.filter((i) => s.roles[i] === "cop" || this.isFake(i));
    if (cops.length) s.announce = `${s.announce ? s.announce + " " : ""}الشرطة يتكلمون أول: ${cops.map((i) => this.nm(i)).join("، ")}.`;
    this.setDl(s.sniperPending ? ON.sniper : ON.pre);
  }
  startVoteAuto() {
    const s = this.s, o = this.aliveIds();
    for (let i = o.length - 1; i > 0; i--) { const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1); [o[i], o[j]] = [o[j], o[i]]; }
    s.votes = {}; s.voteOrder = o; s.voteTurn = 0; s.phase = "vote"; s.timer = null;
    s.announce = `التصويت بالدور. أول واحد: ${this.nm(o[0])}.`;
    this.setDl(ON.vote);
  }
  fakeAt() { return this.s.deadline - FAKE_LAST * 1000 * this.spd(); }
  // خلص وقت اختيار النصاب: يتسكر الاختيار، وإذا ما تحدد ينختار عنهم (من ترشيحاتهم إذا فيه)
  autoFake() {
    const s = this.s, n = s.night;
    n.fakeClosed = true;
    if (!this.isStep("mafia") || this.fakesReady()) return;
    const r = plurality(this.aliveIds().filter((i) => isM(s.roles[i])).map((i) => (n.fake || {})[i]));
    if (!r.winner && r.tied.length > 1) r.winner = r.tied[crypto.getRandomValues(new Uint32Array(1))[0] % r.tied.length];
    for (let guard = 0; !this.fakesReady() && guard < 12; guard++) {
      const left = this.fakeCands();
      if (!left.length) break;
      s.fakeCop = guard === 0 && r.winner && left.includes(r.winner) ? r.winner : left[crypto.getRandomValues(new Uint32Array(1))[0] % left.length];
      s.night.fakeByJudge = true; s.night.fakeAuto = true; this.lockFake();
    }
  }
  tick() {
    const s = this.s;
    if (!this.au() && s.phase !== "night0") return; // بغرفة القاضي (بدون المساعد): بس الليلة الأولى لها وقت ثابت
    switch (s.phase) {
      case "deal":
        { const st0 = this.stepsFor("night0")[0]; Object.assign(s, { phase: "night0", step: st0, announce: "الليلة الأولى بدت." }); this.ev("dusk"); this.setDl(ON.night0); } return;
      case "night0": case "night": {
        // بالليل ما ننطر أحد يفصل: لو وقفنا عشانه، الكل بيعرف إن عنده دور
        const n = s.night;
        if (this.isStep("mafia") && s.phase === "night") {
          const r = plurality(this.aliveIds().filter((i) => isM(s.roles[i])).map((i) => n.sugg[i]));
          // الوقت يطلع مرة وحدة بس: إذا تعادلوا، اللعبة تختار عشوائي من اختياراتهم
          if (!n.kill && r.tied.length > 1) { n.kill = r.tied[crypto.getRandomValues(new Uint32Array(1))[0] % r.tied.length]; n.killByJudge = true; }
        }
        if (s.phase === "night0") this.autoFake();
        this.next(true); return;
      }
      case "day": {
        if (s.sniperPending) { this.setDl(10); return; } // ننطر القناص (عنده عداده)
        s.timer = null;
        const q = (s.talkQ = (s.talkQ || []).filter((i) => s.alive[i]));
        if (q.length) {
          const id = q.shift(), dur = this.talkSec();
          s.timer = { pid: id, name: this.nm(id), endsAt: Date.now() + dur * 1000 * this.spd(), dur: dur * this.spd(), id: sid() };
          (s.talked = s.talked || {})[id] = true; s.announce = "";
          s.deadline = s.timer.endsAt; return;
        }
        if (s.canVote) this.startVoteAuto(); else this.goNight();
        return;
      }
      case "vote": {
        const cur = this.curVoter();
        if (cur) { if (this.graceFor([cur])) { s.deadline = this.graceFor([cur]); return; } s.voteTurn++; const nx = this.curVoter(); s.announce = nx ? `دور ${this.nm(nx)} يصوّت.` : "الكل صوّت."; if (nx) { this.setDl(ON.vote); return; } }
        this.closeVote(); return;
      }
      case "result":
        if (s.sniperPending) { this.setDl(10); return; } // ننطر القناص (عنده عداده)
        this.goNight(); return;
    }
  }

  // هل الخطوة الحالية خلصت؟ ما نروح للي بعدها إلا لما يختارون
  stepDone() {
    const s = this.s, n = s.night, al = this.aliveIds();
    const mafiaAlive = al.some((i) => isM(s.roles[i]));
    switch (s.step) {
      case "police": return al.filter((i) => s.roles[i] === "cop").every((i) => this.qUsed(i) >= (s.queryMax || 0) || !!this.qmap()[i]);
      case "mafia": return !mafiaAlive || (s.phase === "night0" ? this.fakesReady() && this.fakeAcked() : !!n.kill);
      case "doctor": return al.filter((i) => s.roles[i] === "doctor").every((i) => !!this.smap()[i]);
      case "all": {
        const keep = s.step; let ok = true;
        for (const k of s.phase === "night0" ? STEPS0 : STEPS) { s.step = k; ok = ok && this.stepDone(); }
        s.step = keep; return ok;
      }
    }
    return true;
  }

  /* ---------- اختيارات اللاعبين ---------- */
  async playerCmd(pid, m, ws) {
    const s = this.s;
    if (m.t === "leave") {
      // المضيف طلع نهائي: الغرفة تسكر والكل يرجع للاستقبال
      if (s.online && pid === s.hostPid) { await this.closeRoom("المضيف طلع، والغرفة تسكّرت."); return; }
      if ((s.spect || []).includes(pid)) { s.spect = s.spect.filter((x) => x !== pid); delete s.players[pid]; ws.serializeAttachment({}); return; }
      if (s.phase === "lobby") { s.lobby = s.lobby.filter((x) => x !== pid); delete s.players[pid]; if (s.ready) delete s.ready[pid]; ws.serializeAttachment({}); }
      return;
    }
    if (m.t === "chat") return this.chat(pid, m);
    if (m.t === "vstate") { if (s.online) (s.vst = s.vst || {})[pid] = { on: !!m.on, mute: !!m.mute }; return; }
    if (m.t === "ready") { if (s.phase === "lobby" && !s.online && s.lobby.includes(pid)) (s.ready = s.ready || {})[pid] = !!m.v; return; }
    if (m.t === "away") {
      const key = `${s.gen}:${s.round}:${s.phase}`; s.awayN = s.awayN || {};
      if (s.online && !s.local && m.v && s.phase !== "lobby" && s.phase !== "over" && s.order.includes(pid) && s.awayN[pid] !== key) { s.awayN[pid] = key; this.notice(`${this.nm(pid)} طلع من اللعبة، وممكن يغش 👀`); }
      return;
    }
    if (m.t !== "act" || m.gen !== s.gen) return;
    const role = s.roles[pid], alive = s.alive[pid], t = m.id, tA = s.alive[t], n = s.night;
    switch (m.k) {
      case "fakecop":
        if (!n.fakeClosed && s.phase === "night0" && this.isStep("mafia") && isM(role) && isM(s.roles[t]) && !(s.fakesDone || []).includes(t) && this.fakeCands().includes(t)) {
          n.fake = n.fake || {};
          n.fake[pid] = t;
          const r = plurality(this.aliveIds().filter((i) => isM(s.roles[i])).map((i) => n.fake[i]));
          if (r.winner) { s.fakeCop = r.winner; n.fakeByJudge = false; }
          else if (!(n.fakeByJudge && r.tied.includes(s.fakeCop))) { s.fakeCop = null; n.fakeByJudge = false; }
          // أكثر من نصاب: إذا الكل اختار وفيه فايز، يتثبت وينتقلون للنصاب اللي بعده
          if (s.fakeCop && (this.aliveIds().filter((i) => isM(s.roles[i])).every((i) => n.fake[i]) || this.fakeMajority())) this.lockFake();
        }
        break;
      case "fakeno": // اللي طلع عليه النصاب رفض: يرجع الاختيار بين المافيا من جديد، وعادي يختارونه مرة ثانية
        if (!n.fakeClosed && s.phase === "night0" && this.isStep("mafia") && alive && pid === s.fakeCop && this.fakeCands().filter((i) => i !== pid).length) {
          n.fakeNo = [...(n.fakeNo || []).filter((i) => i !== pid), pid]; n.fake = {}; n.fakeOk = {}; s.fakeCop = null; n.fakeByJudge = false;
          this.log(`${this.nm(pid)} رفض يصير النصاب، والمافيا يختارون من جديد`);
        }
        break;
      case "fakeok": // المافيا: عرفنا منو النصاب
        if (s.phase === "night0" && this.isStep("mafia") && alive && isM(role) && this.fakesReady()) (n.fakeOk = n.fakeOk || {})[pid] = this.fakeKey();
        break;
      case "kill":
        // المافيا يقدرون يغتالون ربعهم أو حتى نفسهم. والطالعين منهم يرشحون بعد
        if (s.phase === "night" && this.isStep("mafia") && isM(role) && tA && (alive || this.deadMafiaCanPick(pid))) {
          if (n.sugg[pid] !== t) { n.sugg[pid] = t; (n.suggAt = n.suggAt || {})[pid] = Date.now(); }
          this.pickKill();
        }
        break;
      case "save":
        if (s.phase === "night" && this.isStep("doctor") && alive && role === "doctor" && tA) n.save = { ...this.smap(), [pid]: t };
        break;
      case "query":
        if (alive && role === "cop") this.doQuery(pid, t);
        break;
      case "guess": // تخمين: منو تشك إنه مافيا (اللي ما عنده دور بالليل بس)
        if (!canGuessRole(role, s.phase)) break;
        if (this.adv() && alive && (t === "none" || (tA && t !== pid)) && ((s.phase === "night" && s.step === "all") || (s.phase === "night0" && this.isStep("police")))) (n.guess = n.guess || {})[pid] = t;
        else if (!this.adv() && s.online && alive && (t === "none" || (tA && t !== pid)) && (s.phase === "night" || s.phase === "night0")) (n.guess = n.guess || {})[pid] = t;
        if (s.idleDl && !this.idleList().length) s.idleDl = Date.now(); // الكل اختار خلال العد: الصبح على طول
        break;
      case "done": // اللي يتكلم خلص قبل وقته
        if (this.au() && s.phase === "day" && s.timer && s.timer.pid === pid) { s.timer = null; s.deadline = Date.now(); }
        break;
      case "fguess": // الليلة الأولى: منو تتوقع النصاب
        if (this.adv() && alive && (t === "none" || (tA && t !== pid)) && !isM(role) && role !== "cop" && s.phase === "night0" && this.isStep("mafia")) (n.fguess = n.fguess || {})[pid] = t;
        break;
      case "vote":
        if (s.phase === "vote" && alive) this.castVote(pid, t); // بالدور، والصوت ما يتغير
        break;
      case "snipeMore": // القناص: «إيه، أحتاج وقت»
        this.snipeMore(pid);
        break;
      case "snipe":
        if (s.sniperPending === pid && tA && t !== pid) this.resolveSnipe(pid, t);
        break;
    }
  }
}

// التخمين بالليل («منو تشك إنه مافيا؟»): الكل، بس بعد ما يخلص دوره.
// «تشك بمنو؟»: الشريف ما عليه شك أبد (يفتش وبس)، والمافيا ما عليهم بالليلة الأولى (يختارون النصاب وبس). واللي ما عليه شك ما ينطرد بسببه
function canGuessRole(r, phase) { return !!r && r !== "cop" && !(phase === "night0" && isM(r)); }

// عدد الأصوات بالكويتي: صوت، صوتين، ٣ أصوات… ١١ صوت
function votesTxt(n) { return n === 1 ? "صوت واحد" : n === 2 ? "صوتين" : n >= 3 && n <= 10 ? `${n} أصوات` : `${n} صوت`; }

function blankNight() { return { sugg: {}, suggAt: {}, fake: {}, kill: null, save: {}, queried: {}, guess: {}, fguess: {}, killByJudge: false, fakeByJudge: false }; }
