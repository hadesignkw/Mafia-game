import { DurableObject } from "cloudflare:workers";

/* =========== القيد المشترك (بلوت، هند، تركس) =========== */
// كل قيد مشترك له رابط عشوائي طويل، واللي معاه الرابط يشوف ويسجل.
// السيرفر ما يصدق شي يجي من التلفون: يبني القيد من جديد من الخانات المعروفة بس.
const IDLE = 3600e3; // ساعة بدون أي تسجيل وينتهي
const AFTER = 5 * 60e3; // خلصت اللعبة: ٥ دقايق يشوفون النتيجة وينمسح، إلا إذا بدوا لعبة جديدة
const isOver = (kind, s) => (kind === "trix" ? s.rounds.length >= 20 : s.over);
const MAX_WS = 30;
const RATE = { n: 25, ms: 2000 };
const INVIS = /[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;
const str = (v, max) => (typeof v === "string" ? v : "").replace(INVIS, "").slice(0, max);
const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);
const need = (v) => { if (v === null || v === undefined) throw Error("bad"); return v; };
const arr = (v, n) => { if (!Array.isArray(v) || v.length > n) throw Error("bad"); return v; };
const pair = (v, lo, hi) => { if (arr(v, 2).length !== 2) throw Error("bad"); return v.map((x) => need(int(x, lo, hi))); };
const names = (v) => { if (arr(v, 2).length !== 2) throw Error("bad"); return [str(v[0], 14) || "لنا", str(v[1], 14) || "لهم"]; };
const PT = 1e9;

const SHAPE = {
  baloot(s) {
    const sb = (x) => ({ shoot: pair(x.shoot, 0, 1), box: pair(x.box, 0, 9999) });
    return { names: names(s.names), rounds: arr(s.rounds, 300).map((r) => pair(r, -PT, PT)), over: s.over === true, ...sb(s), prev: s.prev ? sb(s.prev) : null };
  },
  hand(s) {
    return {
      names: names(s.names), rounds: arr(s.rounds, 9).map((r) => ({ p: pair(r.p, -PT, PT), tag: str(r.tag, 80) })),
      over: s.over === true, zat: s.zat === null || s.zat === undefined ? null : need(int(s.zat, 0, 1)), mode: s.mode === "manual" ? "manual" : "ready",
    };
  },
  trix(s) {
    if (arr(s.seats, 4).length !== 4) throw Error("bad");
    const uniq = (a) => { const o = arr(a, 4).map((x) => need(int(x, 0, 3))); if (new Set(o).size !== o.length) throw Error("bad"); return o; };
    const rounds = arr(s.rounds, 20).map((r) => {
      const req = ["king", "queens", "trix", "dimen", "tricks"].includes(r.req) ? r.req : need(null);
      const qs = arr(r.qs, 4).map((a) => arr(a, 4).map((x) => x === true)), c = arr(r.c, 4).map((x) => need(int(x, 0, 13)));
      const out = { req, who: r.who === null ? null : need(int(r.who, 0, 3)), ann: r.ann === true, qs, fin: uniq(r.fin), jack: uniq(r.jack), c };
      const ok = qs.length === 4 && c.length === 4 && (req === "king" ? out.who !== null : req === "queens" ? qs.flat().length === 4 : req === "trix" ? out.fin.length === 4 : c.reduce((a, b) => a + b, 0) === 13);
      if (!ok) throw Error("bad");
      return out;
    });
    for (let k = 0; k < rounds.length; k += 5) { const q = rounds.slice(k, k + 5).map((r) => r.req); if (new Set(q).size !== q.length) throw Error("bad"); }
    return { seats: s.seats.map((x) => str(x, 10)), first: need(int(s.first, 0, 3)), mode: s.mode === "team" ? "team" : "solo", on: s.on === true, rounds };
  },
};
export const KINDS = Object.keys(SHAPE);
const shape = (kind, s) => { try { return SHAPE[kind](s); } catch { return null; } };

export class Score extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.d = null;
    ctx.blockConcurrencyWhile(async () => { this.d = (await ctx.storage.get("d")) || null; });
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async create(kind, raw, key) {
    if (this.d) return { error: "taken" };
    const s = shape(kind, raw);
    if (!s) return { error: "bad" };
    this.d = { kind, s, v: 1, key };
    await this.save();
    return { ok: true };
  }
  async save() {
    await this.ctx.storage.put("d", this.d); const o = isOver(this.d.kind, this.d.s);
    await this.ctx.storage.setAlarm(Date.now() + (o ? Number(this.env.SCORE_AFTER) || AFTER : Number(this.env.SCORE_IDLE) || IDLE));
  }
  async alarm() { if (this.d) this.all({ t: "gone", why: isOver(this.d.kind, this.d.s) ? "over" : "idle" }); await this.wipe(); }
  async wipe() { for (const w of this.ctx.getWebSockets()) try { w.close(4000, "gone"); } catch {} this.d = null; await this.ctx.storage.deleteAll(); await this.ctx.storage.deleteAlarm(); }

  async fetch() {
    const p = new WebSocketPair();
    if (!this.d || this.ctx.getWebSockets().length >= MAX_WS) { // نفتح ونقول له السبب ونسكر
      p[1].accept(); p[1].send(JSON.stringify({ t: this.d ? "full" : "gone" })); p[1].close(4000, "no");
      return new Response(null, { status: 101, webSocket: p[0] });
    }
    this.ctx.acceptWebSocket(p[1]);
    this.send(p[1], { t: "st", kind: this.d.kind, v: this.d.v, s: this.d.s });
    this.count();
    return new Response(null, { status: 101, webSocket: p[0] });
  }

  send(w, m) { try { w.send(JSON.stringify(m)); } catch {} }
  all(m, not) { for (const w of this.ctx.getWebSockets()) if (w !== not) this.send(w, m); }
  count(gone) { const l = this.ctx.getWebSockets().filter((w) => w !== gone && w.readyState === 1); for (const w of l) this.send(w, { t: "n", n: l.length }); }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== "string" || raw.length > 20000) return;
    const now = Date.now(), rl = (this.rl = this.rl || new WeakMap()), b = rl.get(ws) || { n: 0, t: now };
    if (now - b.t > RATE.ms) { b.n = 0; b.t = now; }
    b.n++; rl.set(ws, b);
    if (b.n > RATE.n) { try { ws.close(4008, "flood"); } catch {} return; }
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== "object") return;
    if (!this.d) return this.send(ws, { t: "gone" });
    const d = this.d;
    if (m.t === "put") {
      // لازم يكون شايف آخر نسخة، وإلا غيره سجل قبله وما ندعس على تسجيله
      const s = m.base === d.v ? shape(d.kind, m.s) : null;
      if (!s) return this.send(ws, { t: "no", v: d.v, s: d.s });
      d.s = s; d.v++;
      await this.save();
      this.send(ws, { t: "ok", v: d.v });
      this.all({ t: "st", kind: d.kind, v: d.v, s: d.s }, ws);
    } else if (m.t === "stop" && typeof m.key === "string" && m.key === d.key) {
      this.all({ t: "gone", why: "stop" }); await this.wipe();
    }
  }
  async webSocketClose(ws) { try { ws.close(1000); } catch {} this.count(ws); }
  async webSocketError(ws) { this.count(ws); }
}
