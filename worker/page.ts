// One published page. Its address is public; changing it is possible only through its workspace.
import { DurableObject } from 'cloudflare:workers'
import type { PublicPage } from '../src/sync/protocol.ts'
import type { Env } from './index.ts'

export class Page extends DurableObject<Env> {
  private sql = this.ctx.storage.sql

  private exists() {
    return this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'page'").one().n > 0
  }

  /**
   * Puts a snapshot up. Safe to repeat: the same publish always answers with the same version and changes nothing,
   * even if newer versions or a removal came in between.
   */
  put(action: string, rev: number, snapshot: string): number {
    if (!this.exists())
      this.ctx.storage.transactionSync(() => {
        this.sql.exec('CREATE TABLE page (id INTEGER PRIMARY KEY, version INTEGER NOT NULL, rev INTEGER NOT NULL, at INTEGER NOT NULL, snapshot TEXT NOT NULL)')
        this.sql.exec('CREATE TABLE done (action TEXT PRIMARY KEY, version INTEGER NOT NULL)')
      })
    const before = this.sql.exec<{ version: number }>('SELECT version FROM done WHERE action = ?', action).toArray()[0]
    if (before) return before.version
    const version = this.sql.exec<{ v: number }>('SELECT coalesce(max(version), 0) + 1 AS v FROM done').one().v
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('INSERT INTO done VALUES (?, ?)', action, version)
      this.sql.exec('INSERT INTO page VALUES (1, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET version = excluded.version, rev = excluded.rev, at = excluded.at, snapshot = excluded.snapshot', version, rev, Date.now(), snapshot)
    })
    return version
  }

  read(): PublicPage | null {
    if (!this.exists()) return null // a guess at an address must not create anything
    const p = this.sql.exec<{ version: number; rev: number; at: number; snapshot: string }>('SELECT version, rev, at, snapshot FROM page').toArray()[0]
    return p ? { version: p.version, at: p.at, dashboard: JSON.parse(p.snapshot) as PublicPage['dashboard'] } : null
  }

  /** Forgets everything, for a workspace that is deleted. */
  async erase(): Promise<void> {
    await this.ctx.storage.deleteAll()
  }

  /** Takes the page down. What was already published stays counted, so a late repeat cannot bring it back. */
  remove(): void {
    if (this.exists()) this.sql.exec('DELETE FROM page')
  }
}
