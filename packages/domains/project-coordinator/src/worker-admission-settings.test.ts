import assert from 'node:assert/strict'
import test from 'node:test'
import type {
  DomainMainPackageSettingsHost,
  DomainMainPackageSettingsSnapshot
} from '@sciforge/domain-sdk/host'
import { WorkerAdmissionSettings } from './worker-admission-settings.js'

test('Worker admission defaults to manual and persists only the local installation policy', async () => {
  const memory = settingsMemory(null)
  const settings = new WorkerAdmissionSettings(memory.host)

  assert.equal(await settings.mode(), 'manual')
  assert.equal(await settings.setMode('automatic'), 'automatic')
  assert.equal(await settings.mode(), 'automatic')
  assert.deepEqual(memory.snapshot(), {
    revision: 1,
    value: { workerAdmissionMode: 'automatic' }
  })
})

test('Worker admission retries an optimistic settings revision conflict without losing the choice', async () => {
  const memory = settingsMemory({ workerAdmissionMode: 'manual' }, 1)
  let first = true
  const host: DomainMainPackageSettingsHost = {
    ...memory.host,
    write: async (value, expectedRevision) => {
      if (first) {
        first = false
        await memory.host.write({ workerAdmissionMode: 'manual' }, expectedRevision)
        throw new Error('Package settings revision conflict.')
      }
      return memory.host.write(value, expectedRevision)
    }
  }

  const settings = new WorkerAdmissionSettings(host)
  assert.equal(await settings.setMode('automatic'), 'automatic')
  assert.deepEqual(memory.snapshot(), {
    revision: 3,
    value: { workerAdmissionMode: 'automatic' }
  })
})

function settingsMemory(
  initialValue: DomainMainPackageSettingsSnapshot['value'],
  initialRevision = 0
): Readonly<{
  host: DomainMainPackageSettingsHost
  snapshot: () => DomainMainPackageSettingsSnapshot
}> {
  let current: DomainMainPackageSettingsSnapshot = {
    revision: initialRevision,
    value: structuredClone(initialValue)
  }
  return {
    host: {
      read: async () => structuredClone(current),
      write: async (value, expectedRevision) => {
        if (expectedRevision !== current.revision) throw new Error('Package settings revision conflict.')
        current = { revision: current.revision + 1, value: structuredClone(value) }
        return structuredClone(current)
      },
      clear: async (expectedRevision) => {
        if (expectedRevision !== current.revision) throw new Error('Package settings revision conflict.')
        current = { revision: current.revision + 1, value: null }
        return structuredClone(current)
      }
    },
    snapshot: () => structuredClone(current)
  }
}
