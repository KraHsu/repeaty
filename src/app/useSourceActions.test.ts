import { expect, it, vi } from 'vitest'
import { effectScope, ref, shallowRef } from 'vue'
import { fixture } from '../core/test-fixtures'
import { useSourceActions } from './useSourceActions'

it('keeps workbench and readProperties references stable across study clock ticks until workspace scope changes', () => {
  const scope = effectScope()
  const library = shallowRef(fixture())
  const busy = ref(false)
  const workspaceScope = ref('local:one')
  const now = ref(new Date('2026-12-13T10:00:00Z'))
  const actionNotice = ref(null)
  const workspace = {
    scope: workspaceScope,
    canUndoReading: ref(false),
    readingUndo: ref(undefined),
    getSource: vi.fn(),
    readSourceProperties: vi.fn(),
    setStudyPriority: vi.fn(),
    prepareSourceEditor: vi.fn(),
    writeSourceDraft: vi.fn(),
    discardSourceDraft: vi.fn(),
    editSourceContent: vi.fn(),
    upsertSourceAnnotation: vi.fn(),
    removeSourceAnnotation: vi.fn(),
    createMaterialFolder: vi.fn(),
    renameMaterialFolder: vi.fn(),
    removeMaterialFolder: vi.fn(),
    moveMaterial: vi.fn(),
  } as never

  const result = scope.run(() =>
    useSourceActions({
      library,
      busy,
      workspace,
      readingProgress: {} as never,
      now,
      actionNotice: actionNotice as never,
      run: vi.fn() as never,
    }),
  )!

  const firstWorkbench = result.sourceBindings.value.workbench
  const firstReadProps = result.sourceBindings.value.readProperties

  // Advancing `now` updates sourceBindings.now without recreating workbench or readProperties closures.
  now.value = new Date('2026-12-13T10:01:00Z')
  expect(result.sourceBindings.value.workbench).toBe(firstWorkbench)
  expect(result.sourceBindings.value.readProperties).toBe(firstReadProps)

  // Switching workspace scope rebinds both to the new scope.
  workspaceScope.value = 'local:two'
  expect(result.sourceBindings.value.workbench).not.toBe(firstWorkbench)
  expect(result.sourceBindings.value.readProperties).not.toBe(firstReadProps)

  scope.stop()
})
