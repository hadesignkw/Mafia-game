import { DurableObject } from "cloudflare:workers";

/* =========== صفحة الأدمن: سجل الغرف الشغالة =========== */
// كل غرفة مافيا تبلّغ هني بحالتها (بدون أسماء أدوار أو أي سر من اللعبة)، وصفحة الأدمن تقرا منها
const STALE = 12 * 3600e3; // غرفة ما تحدثت ١٢ ساعة تنشال

export class Live extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.rooms = new Map();
    ctx.blockConcurrencyWhile(async () => {
      const all = await ctx.storage.list({ prefix: "r:" });
      for (const [k, v] of all) this.rooms.set(k.slice(2), v);
    });
  }

  async put(code, info) {
    code = String(code).slice(0, 8);
    if (!info) { this.rooms.delete(code); await this.ctx.storage.delete("r:" + code); return; }
    const v = { ...info, code, at: Date.now() };
    this.rooms.set(code, v);
    await this.ctx.storage.put("r:" + code, v);
  }

  async list() {
    const now = Date.now(), dead = [];
    for (const [k, v] of this.rooms) if (now - v.at > STALE) dead.push(k);
    for (const k of dead) { this.rooms.delete(k); await this.ctx.storage.delete("r:" + k); }
    return [...this.rooms.values()].sort((a, b) => (b.connected - a.connected) || (b.at - a.at));
  }
}
