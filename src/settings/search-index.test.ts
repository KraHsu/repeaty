import { expect, it, vi } from 'vitest'
import { rebuildMaterialSearchIndex, registerMaterialSearchIndex } from './search-index'

it('rebuilds only live indexes for the requested library scope', () => {
  const first = { rebuild: vi.fn() }
  const other = { rebuild: vi.fn() }
  const release = registerMaterialSearchIndex('first', first)
  const releaseOther = registerMaterialSearchIndex('other', other)
  expect(rebuildMaterialSearchIndex('first')).toEqual({ rebuilt: 1 })
  expect(first.rebuild).toHaveBeenCalledOnce()
  expect(other.rebuild).not.toHaveBeenCalled()
  release()
  expect(rebuildMaterialSearchIndex('first')).toEqual({ rebuilt: 0 })
  releaseOther()
})

it('drops indexes that already closed instead of failing the whole rebuild', () => {
  const closed = {
    rebuild: vi.fn(() => {
      throw new DOMException('Aborted', 'AbortError')
    }),
  }
  const live = { rebuild: vi.fn() }
  registerMaterialSearchIndex('scope', closed)
  const release = registerMaterialSearchIndex('scope', live)
  expect(rebuildMaterialSearchIndex('scope')).toEqual({ rebuilt: 1 })
  expect(rebuildMaterialSearchIndex('scope')).toEqual({ rebuilt: 1 })
  expect(closed.rebuild).toHaveBeenCalledOnce()
  release()
  expect(rebuildMaterialSearchIndex('missing')).toEqual({ rebuilt: 0 })
})
