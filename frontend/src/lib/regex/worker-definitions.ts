import { TextBudgetCache } from '../textBudgetCache'
import type { ApplyWorkerScript } from './apply.worker'

export type WorkerScriptEntry = ApplyWorkerScript | { definitionId: number; script: ApplyWorkerScript } | number

/** The sender and worker register and evict definitions in dispatch order. */
export class WorkerRegexDefinitions {
  private readonly ids = new WeakMap<ApplyWorkerScript, number>()
  private nextId = 1
  private readonly entries = new TextBudgetCache<ApplyWorkerScript>(384, 4 * 1024 * 1024, (script) =>
    script.pattern.length + script.flags.length + script.replaceString.length
    + (script.scriptId?.length ?? 0) + (script.scriptName?.length ?? 0)
    + script.trimStrings.reduce((size, trim) => size + trim.length, 0),
  )

  encode(script: ApplyWorkerScript): WorkerScriptEntry {
    if (script.cacheDefinition === false) return script
    let id = this.ids.get(script)
    if (id === undefined) {
      id = this.nextId++
      this.ids.set(script, id)
    }
    const key = String(id)
    if (this.entries.has(key)) return id
    this.entries.set(key, script)
    return { definitionId: id, script }
  }

  decode(entry: WorkerScriptEntry): ApplyWorkerScript {
    if (typeof entry === 'number') {
      const script = this.entries.get(String(entry))
      if (!script) throw new Error(`Unknown worker regex definition ${entry}`)
      return script
    }
    if (!('definitionId' in entry)) return entry
    this.entries.set(String(entry.definitionId), entry.script)
    return entry.script
  }
}
