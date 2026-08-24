import { z } from 'zod'
import type { DomainMainPackageSettingsHost } from '@sciforge/domain-sdk/host'

export const workerAdmissionModeSchema = z.enum(['manual', 'automatic'])
export type WorkerAdmissionMode = z.infer<typeof workerAdmissionModeSchema>

const settingsSchema = z.object({
  workerAdmissionMode: workerAdmissionModeSchema
}).strict()

export class WorkerAdmissionSettings {
  constructor(private readonly settings: DomainMainPackageSettingsHost) {}

  async mode(): Promise<WorkerAdmissionMode> {
    const snapshot = await this.settings.read()
    if (snapshot.value === null) return 'manual'
    return settingsSchema.parse(snapshot.value).workerAdmissionMode
  }

  async setMode(mode: WorkerAdmissionMode): Promise<WorkerAdmissionMode> {
    const value = settingsSchema.parse({ workerAdmissionMode: mode })
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const snapshot = await this.settings.read()
      try {
        await this.settings.write(value, snapshot.revision)
        return mode
      } catch (error) {
        if (attempt === 2) throw error
      }
    }
    throw new Error('Unable to update Worker admission mode.')
  }
}
