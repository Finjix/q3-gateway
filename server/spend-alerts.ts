import type { Feishu } from './feishu.js';
import { day, midnight, type Store } from './store.js';

const retryMinutes = [1, 5, 15];

export class SpendAlerts {
  private date = day();
  private totals = new Map<number, number>();
  private queued = new Set<number>();
  private pending = new Set<Promise<void>>();

  constructor(
    private db: Store,
    private feishu: Feishu,
    private chatId: string,
  ) {
    db.db.exec(`CREATE TABLE IF NOT EXISTS spend_alerts(
      day TEXT NOT NULL,user_id INTEGER NOT NULL REFERENCES users(id),chat_id TEXT NOT NULL,
      created INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,next_at INTEGER,sent_at INTEGER,
      PRIMARY KEY(day,user_id))`);
  }

  private dailyAmount(userId: number, date: string) {
    const from = midnight(date);
    return this.db.one(
      'SELECT coalesce(sum(amount),0) total FROM requests WHERE user_id=? AND at>=? AND at<?',
      userId,
      from,
      from + 86400000,
    )!.total;
  }

  private isMember(userId: number) {
    return !!this.db.one('SELECT id FROM users WHERE id=? AND enabled=1 AND admin=0', userId);
  }

  // Called synchronously after the ledger write. Seed once per user from all their keys,
  // including the charge just recorded, then count only new charges in this process.
  charged(userId: number, at: number, amount: number) {
    try {
      const today = day();
      if (day(at) !== today) return;
      if (this.date !== today) {
        this.date = today;
        this.totals.clear();
        this.queued.clear();
      }
      if (this.queued.has(userId)) return;
      const previous = this.totals.get(userId);
      const total = previous === undefined ? this.dailyAmount(userId, today) : previous + amount;
      this.totals.set(userId, total);
      if (total > this.db.settings.spendThresholdAmount && this.isMember(userId)) {
        const added = this.db.run(
          `INSERT INTO spend_alerts(day,user_id,chat_id,created,next_at) VALUES(?,?,?,?,0)
           ON CONFLICT(day,user_id) DO NOTHING`,
          today,
          userId,
          this.chatId,
          Date.now(),
        );
        this.queued.add(userId);
        if (added.changes) this.flush();
      }
    } catch {
      this.totals.delete(userId);
      console.warn('检查每日用量提醒失败', userId);
    }
  }

  flush() {
    try {
      const now = Date.now();
      // Keep all retries inside Feishu's one-hour UUID deduplication window.
      // Rotate by alert insertion order so retries reuse the same wording, even after a restart.
      const due = this.db.all(
        `SELECT a.rowid AS sequence,a.day,a.user_id,a.attempts,u.oid
         FROM spend_alerts a JOIN users u ON u.id=a.user_id
         WHERE a.day=? AND a.chat_id=? AND a.sent_at IS NULL AND a.next_at<=? AND a.created>?
           AND u.enabled=1 AND u.admin=0`,
        day(now),
        this.chatId,
        now,
        now - 55 * 60000,
      );
      for (const row of due) {
        if (this.dailyAmount(row.user_id, row.day) <= this.db.settings.spendThresholdAmount) continue;
        const delay = retryMinutes[row.attempts];
        const claim = this.db.run(
          `UPDATE spend_alerts SET attempts=attempts+1,next_at=?
           WHERE day=? AND user_id=? AND attempts=? AND sent_at IS NULL`,
          delay ? now + delay * 60000 : null,
          row.day,
          row.user_id,
          row.attempts,
        );
        if (!claim.changes) continue;
        const job = this.deliver(row.day, row.user_id, row.oid, row.sequence);
        this.pending.add(job);
        void job.finally(() => this.pending.delete(job));
      }
    } catch {
      console.warn('读取每日用量提醒失败');
    }
  }

  private async deliver(date: string, userId: number, oid: string, sequence: number) {
    try {
      const uuid = `q3-spend-${date}-${userId}`;
      // Fetching the bot token can take several seconds. Recheck before the actual mention.
      const sent = await this.feishu.sendSpendReminder(
        this.chatId,
        oid,
        date,
        uuid,
        sequence,
        () => this.isMember(userId) && this.dailyAmount(userId, date) > this.db.settings.spendThresholdAmount,
      );
      if (!sent) return;
      this.db.run(
        'UPDATE spend_alerts SET sent_at=?,next_at=NULL WHERE day=? AND user_id=?',
        Date.now(),
        date,
        userId,
      );
    } catch (e: any) {
      console.warn('每日用量提醒发送失败', date, userId, Number.isInteger(e?.code) ? e.code : '');
    }
  }

  async close() {
    await Promise.all(this.pending);
  }
}
