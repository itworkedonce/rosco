import { describe, expect, it, vi } from 'vitest'

vi.mock('../server/db/persist.ts', () => ({
  saveCanvas: () => {},
  refreshAssetRefs: () => {},
  saveFrame: () => {},
  saveFrameNow: async () => {},
  saveActivity: () => {},
  saveFrameVersion: () => {},
  saveTask: () => {},
  saveComponent: () => {},
  deleteComponent: () => {},
}))

import * as actions from '../server/actions.ts'
import { healPartialHtml } from '../server/actions.ts'
import { blankComponent } from '../server/components.ts'
import { store } from '../server/store.ts'
import { indexOfAscii, lastIndexOfAscii } from '../shared/asciiSearch.ts'
import { COMPONENT_ATTR, INSTANCE_ATTR, USE_TAG } from '../shared/components.ts'
import type { Actor } from '../shared/types.ts'

/* "İ" (U+0130) lowercases to two code units: offsets found in a lowercased copy of a frame
   pointed one character past every match after it (agent reports, 2026-11-11, Turkish UI) */
const actor = { name: 'Tester', kind: 'user', color: '#000', clientId: 'x' } as unknown as Actor
const doc = (body: string) => `<!doctype html><html><head><style></style></head><body>${body}</body></html>`

function canvasWithButton() {
  const canvas = store.createCanvas('unicode', 'owner-unicode')
  const def = blankComponent({ name: 'Buton', by: 'Tester' })
  store.saveComponent(canvas.id, def)
  const main = actions.createFrame(canvas.id, { name: 'Buton main', html: '' }, actor)!
  actions.updateFrame(
    main.id,
    { html: doc(`<button ${COMPONENT_ATTR}="${def.id}"><span data-rosco-prop="label">Aç</span></button>`) },
    actor,
  )
  return { canvas, def }
}

describe('a frame with a Turkish capital dotted I', () => {
  it('expands every <rosco-use>, those after the character included', () => {
    const { canvas, def } = canvasWithButton()
    const page = actions.createFrame(canvas.id, { name: 'Sayfa', html: '' }, actor)!
    actions.updateFrame(
      page.id,
      {
        html: doc(
          '<rosco-use component="Buton" label="Önce"></rosco-use><p>İş bulma</p>' +
            '<rosco-use component="Buton" label="İş emrini aç"></rosco-use><rosco-use component="Buton" label="İptal"></rosco-use>',
        ),
      },
      actor,
    )
    const html = store.getFrame(page.id)!.html
    expect(html).not.toContain(`<${USE_TAG}`)
    expect(html.split(`${INSTANCE_ATTR}="${def.id}"`)).toHaveLength(4)
    expect(html).toContain('İş emrini aç')
    expect(html).toContain('İptal')
    expect(html).not.toContain('&lt;')
  })

  it('drops a half-written script at its start when streaming', () => {
    expect(healPartialHtml('<p>İstanbul</p><script>let a = 1')).toBe('<p>İstanbul</p>')
    expect(healPartialHtml('<p>İstanbul</p><style>p{color:red}')).toBe('<p>İstanbul</p><style>p{color:red}</style>')
  })
})

describe('the ASCII search', () => {
  it('ignores case and gives offsets into the string it was given', () => {
    const text = 'İİ<ROSCO-USE x></Rosco-Use>'
    expect(indexOfAscii(text, '<rosco-use')).toBe(2)
    expect(indexOfAscii(text, '</rosco-use')).toBe(text.indexOf('</Rosco-Use'))
    expect(lastIndexOfAscii(text, '<rosco-use')).toBe(2)
    expect(indexOfAscii(text, '<rosco-use', 3)).toBe(-1)
  })
})
