// @vitest-environment node
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  posted: [] as Array<Record<string, unknown>>,
  scope: null as null | {
    onmessage?: (event: { data: unknown }) => void
    postMessage: (message: unknown) => void
  },
}))

vi.mock('../build/release', async importOriginal => {
  const actual = await importOriginal<typeof import('../build/release')>()
  return {
    ...actual,
    newTree: vi.fn(actual.newTree),
    newTreeWithKeys: vi.fn(actual.newTreeWithKeys),
    clear: vi.fn(actual.clear),
    getCheckedIdList: vi.fn(actual.getCheckedIdList),
  }
})

import * as wasm from '../build/release'

const newTree = vi.mocked(wasm.newTree)
const getCheckedIdList = vi.mocked(wasm.getCheckedIdList)

const wait = (ms = 70) => new Promise(resolve => setTimeout(resolve, ms))

const configFor = (lineHeight = 26) => ({
  root: '',
  lineHeight,
  selectType: wasm.SelectType.CHECKBOX,
  checkedOutputMode: wasm.CheckedOutputMode.All,
  fieldKeys: {},
})

const rows = [
  { id: 'a', name: 'A', parentId: '' },
  { id: 'b', name: 'B', parentId: '' },
]

const send = (command: Record<string, unknown>) => {
  if (!harness.scope?.onmessage) throw new Error('worker not loaded')
  harness.scope.onmessage({ data: command })
}

const checkedRevisions = () =>
  harness.posted
    .filter(message => message.type === 'checked')
    .map(message => message.revision)

beforeAll(async () => {
  harness.scope = {
    postMessage: message =>
      harness.posted.push(message as Record<string, unknown>),
  }
  vi.stubGlobal('self', harness.scope)
  await import('../lib/core/tree.worker')
})

beforeEach(async () => {
  vi.clearAllMocks()
  harness.posted.length = 0
  send({
    type: 'init',
    revision: 1,
    tree: rows,
    config: configFor(),
    scrollTop: 0,
    scrollHeight: 500,
  })
  await wait()
  vi.clearAllMocks()
  harness.posted.length = 0
})

describe('tree.worker lifecycle and scheduling', () => {
  it('reuses the WASM instance on replace after a runtime line-height change', async () => {
    const created = newTree.mock.calls.length
    send({ type: 'set-line-height', revision: 2, lineHeight: 32 })
    send({
      type: 'replace',
      revision: 3,
      tree: rows,
      config: configFor(32),
      scrollTop: 0,
      scrollHeight: 500,
    })
    expect(newTree.mock.calls.length).toBe(created)
    await wait()
  })

  it('does not serialize checked IDs for name-only content updates', async () => {
    send({
      type: 'update-content',
      revision: 2,
      updates: [{ id: 'a', name: 'A2' }],
    })
    await wait()
    expect(checkedRevisions()).not.toContain(2)
    expect(getCheckedIdList).not.toHaveBeenCalled()

    send({
      type: 'update-content',
      revision: 3,
      updates: [{ id: 'a', disabled: true }],
    })
    await wait()
    expect(checkedRevisions()).toContain(3)
  })

  it('does not serialize checked IDs for name-only in-place node updates', async () => {
    send({
      type: 'update',
      revision: 2,
      id: 'a',
      patch: { name: 'A2', custom: 'kept' },
    })
    await wait()
    expect(checkedRevisions()).not.toContain(2)
    expect(getCheckedIdList).not.toHaveBeenCalled()

    send({ type: 'update', revision: 3, id: 'a', patch: { disabled: true } })
    await wait()
    expect(checkedRevisions()).toContain(3)
  })

  it('keeps structural updates and batched removals addressable by the input index', async () => {
    send({ type: 'remove', revision: 2, id: 'a' })
    send({
      type: 'add',
      revision: 3,
      node: { id: 'c', name: 'C', parentId: '', extra: 1 },
    })
    await wait(30)
    send({
      type: 'update',
      revision: 4,
      id: 'c',
      patch: { name: 'C2', extra: 2 },
    })
    send({ type: 'update', revision: 5, id: 'b', patch: { parentId: '' } })
    await wait()
    const snapshots = harness.posted.filter(
      message => message.type === 'snapshot'
    )
    expect(snapshots.some(message => message.revision === 3)).toBe(true)
    const last = snapshots.at(-1) as { rows: Array<Record<string, unknown>> }
    expect(last.rows.find(row => row.id === 'c')).toMatchObject({ name: 'C2' })
    expect(last.rows.some(row => row.id === 'a')).toBe(false)
  })
})
