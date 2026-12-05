import { CodeRulerComposerToggle } from './composer-toggle.ts'
import {
  CodeRulerBundleConfig,
  CodeRulerMainPage,
  CodeRulerSidebarIcon,
} from './control-center.ts'
import { REVIEW_ANNOTATION_CSS } from './review-annotation-styles.ts'
import { REVIEW_QUESTION_CSS } from './review-question-pane.ts'
import type { ClientContext } from './runtime.ts'
import { CodeRulerArchivesSessionView, CodeRulerComposerDisclosure, CodeRulerReviewSessionView } from './session-layout.ts'
import { CODE_RULER_CSS } from './styles.ts'

export const name = 'spec-dev-drift-client'
export const inject = ['slots'] as const

const STYLE_ATTR = 'data-plugin-css'
const STYLE_ID = 'spec-dev-drift/client.css'
const stylesheet = CODE_RULER_CSS + REVIEW_ANNOTATION_CSS + REVIEW_QUESTION_CSS

function injectStylesheet(): () => void {
  if (typeof document === 'undefined') return () => {}
  const existing = document.querySelector(`style[${STYLE_ATTR}="${STYLE_ID}"]`)
  if (existing) {
    existing.textContent = stylesheet
    return () => {
      existing.remove()
    }
  }
  const style = document.createElement('style')
  style.setAttribute('data-plugin', 'spec-dev-drift')
  style.setAttribute(STYLE_ATTR, STYLE_ID)
  style.textContent = stylesheet
  document.head.appendChild(style)
  return () => {
    style.remove()
  }
}

export function apply(ctx: ClientContext): void {
  const disposers: Array<() => void> = [injectStylesheet()]

  // 1. Composer left toggle pill
  disposers.push(
    ctx.slots.inject('conversation.input.left', () =>
      ctx.slots.register(
        {
          name: 'conversation.input.left',
          id: 'code-ruler-toggle',
          order: 100,
          inject: (sessionId: string) => ({ sessionId }),
        },
        CodeRulerComposerToggle,
      ),
    ),
  )

  disposers.push(
    ctx.slots.inject('conversation.input.dock', () =>
      ctx.slots.register(
        { name: 'conversation.input.dock', id: 'code-ruler-composer-disclosure', order: 100 },
        CodeRulerComposerDisclosure,
      ),
    ),
  )

  // 2. Sidebar panellist entry directly below 「自动化任务」(order: 10)
  disposers.push(
    ctx.slots.inject('sidebar.panellist', () =>
      ctx.slots.register(
        {
          name: 'sidebar.panellist',
          id: 'code-ruler',
          order: 20,
          label: () => 'CodeRuler',
        },
        CodeRulerSidebarIcon,
      ),
    ),
  )

  // 3. Dedicated CodeRuler main panel
  disposers.push(
    ctx.slots.inject('main', () =>
      ctx.slots.register(
        {
          name: 'main',
          key: 'code-ruler',
          inject: () => ({ ctx }),
        },
        CodeRulerMainPage,
      ),
    ),
  )

  // 4. Embedded settings inside DSH Plugins Manager
  disposers.push(
    ctx.slots.inject('plugins.bundle.config', () =>
      ctx.slots.register(
        {
          name: 'plugins.bundle.config',
          key: 'spec-dev-drift',
        },
        CodeRulerBundleConfig,
      ),
    ),
  )

  // 5. Session Conversation View Tab: 「审阅」(Word Track-Changes Review)
  disposers.push(
    ctx.slots.inject('conversation.view', () =>
      ctx.slots.register(
        {
          name: 'conversation.view',
          id: 'code-ruler-review',
          order: 30,
          label: () => '审阅',
          inject: (sessionId: string) => ({ ctx, sessionId }),
        },
        CodeRulerReviewSessionView,
      ),
    ),
  )

  // 6. Session Conversation View Tab: 「档案」(Traceable Governance Archives)
  disposers.push(
    ctx.slots.inject('conversation.view', () =>
      ctx.slots.register(
        {
          name: 'conversation.view',
          id: 'code-ruler-archives',
          order: 40,
          label: () => '档案',
          inject: (sessionId: string) => ({ ctx, sessionId }),
        },
        CodeRulerArchivesSessionView,
      ),
    ),
  )

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      while (disposers.length > 0) {
        try {
          disposers.pop()?.()
        } catch {
          // Ignore teardown errors during plugin unload/HMR.
        }
      }
    }, 'spec-dev-drift-client: dispose')
  }
}
