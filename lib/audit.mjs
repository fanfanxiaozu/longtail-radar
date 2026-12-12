/**
 * Filesystem-backed Survivorship-Free OHLCV Cohort Auditor for Node.js server mode.
 * Shares all statistical math and resolution logic with MemoryCohortAuditor.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  MemoryCohortAuditor,
  spearman,
  estimateFrictionPct,
  computeOhlcvMetrics,
  summarizeAuditReport,
} from "./audit-core.mjs";

export { spearman, estimateFrictionPct, computeOhlcvMetrics, summarizeAuditReport };

export class CohortAuditor extends MemoryCohortAuditor {
  constructor({ cohortFile, baselineFile }) {
    super();
    this.cohortFile = cohortFile;
    this.baselineFile = baselineFile;
    this.writeQueue = Promise.resolve();
    this.ready = this.load();
  }

  async load() {
    let loaded = false;
    try {
      const raw = await readFile(this.cohortFile, "utf8");
      const parsed = JSON.parse(raw);
      for (const item of parsed.entries || []) {
        if (item?.id) this.entries.set(item.id, item);
      }
      this.updatedAt = parsed.updatedAt || Date.now();
      loaded = this.entries.size > 0;
    } catch {
      // Fallback to committed baseline snapshot on fresh clone / deploy
    }
    const hasResolved = [...this.entries.values()].some((e) => e.resolved && Number.isFinite(e.resolved.netR24h));
    if (!loaded || !hasResolved) {
      try {
        const baseRaw = await readFile(this.baselineFile, "utf8");
        this.seed(JSON.parse(baseRaw));
      } catch {
        // Empty baseline until first live seed
      }
    }
    if (this.entries.size > 0) this.seeded = true;
  }

  async persist() {
    await this.ready;
    const arr = this.pruneInMemory();
    const payload = JSON.stringify({ updatedAt: this.updatedAt, entries: arr }, null, 2);
    this.writeQueue = this.writeQueue.catch(() => {}).then(async () => {
      await mkdir(path.dirname(this.cohortFile), { recursive: true });
      const tmp = `${this.cohortFile}.tmp`;
      await writeFile(tmp, payload);
      await rename(tmp, this.cohortFile);
    });
    await this.writeQueue;
  }
}
