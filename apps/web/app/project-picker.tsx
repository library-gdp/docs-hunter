import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { Workspace } from '../lib/explorer'
import { Icon } from './icons'

type Props = Pick<Workspace, 'projects' | 'selected'> & {
  csrf: string
  select: (id: string) => void
}

export function ProjectPicker({ projects, selected, csrf, select }: Props) {
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const invalid = /[/\\]/.test(name)

  useEffect(() => {
    const dismiss = () => menu.current?.hidePopover()
    window.addEventListener('resize', dismiss)
    return () => window.removeEventListener('resize', dismiss)
  }, [])

  async function create(event: FormEvent) {
    event.preventDefault()
    if (saving || invalid || !name.trim()) return
    setSaving(true)
    setError('')
    try {
      const response = await fetch('/bff/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify({ project: name.trim() }),
      })
      if (response.status === 401 || response.status === 403) {
        setError('프로젝트를 만들려면 다시 로그인해 주세요.')
        return
      }
      if (response.status === 409) {
        setError('이미 사용 중인 이름입니다. 다른 이름을 입력해 주세요.')
        return
      }
      if (!response.ok) throw new Error()
      const { projectId } = await response.json()
      dialog.current?.close()
      select(projectId)
    } catch {
      setError('프로젝트를 만들 수 없습니다. 잠시 후 다시 시도해 주세요.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <button id="project" className="field" ref={trigger} popoverTarget="project-menu"
        aria-label={'프로젝트 선택, ' + (selected?.project ?? '선택 없음')}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            menu.current?.showPopover()
          }
        }}>
        <Icon name="repo" />
        <span>{selected?.project ?? '프로젝트 선택'}</span>
        <Icon name="chevron" />
      </button>
      <div id="project-menu" ref={menu} popover="auto"
        onBeforeToggle={(event) => {
          if (event.newState !== 'open') return
          const rect = trigger.current!.getBoundingClientRect()
          Object.assign(event.currentTarget.style, {
            top: rect.bottom + 6 + 'px', left: rect.left + 'px', width: rect.width + 'px',
          })
        }}
        onToggle={(event) => {
          if (event.newState !== 'open') return
          const panel = event.currentTarget
          const current = panel.querySelector<HTMLButtonElement>('[aria-current=true]')
          const first = current ?? panel.querySelector('button')
          first?.focus()
        }}
        onBlur={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)
              && event.relatedTarget !== trigger.current) event.currentTarget.hidePopover()
        }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
          event.preventDefault()
          const items = Array.from(event.currentTarget.querySelectorAll('button'))
          const index = items.findIndex(item => item === document.activeElement)
          items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus()
        }}>
        <div className="project-heading">프로젝트 <span>{projects.length}</span></div>
        <div className="project-options">
          {projects.map(({ project, projectId }) => (
            <button key={projectId} aria-current={projectId === selected?.projectId}
              onClick={() => {
                menu.current?.hidePopover()
                select(projectId)
              }}>
              <Icon name="repo" />
              <span>{project}</span>
              {projectId === selected?.projectId && <Icon name="check" />}
            </button>
          ))}
          {!projects.length && <p>아직 프로젝트가 없습니다.</p>}
        </div>
        <div className="project-action">
          <button onClick={() => {
            menu.current?.hidePopover()
            setName('')
            setError('')
            dialog.current?.showModal()
          }}><Icon name="plus" />프로젝트 생성</button>
        </div>
      </div>
      <dialog ref={dialog} className="create-project" aria-labelledby="create-title"
        onCancel={event => { if (saving) event.preventDefault() }}
        onClose={() => trigger.current?.focus()}>
        <form onSubmit={create}>
          <h2 id="create-title">프로젝트 생성</h2>
          <label htmlFor="project-name">프로젝트 이름</label>
          <input id="project-name" className="field" placeholder="예: docs-hunter"
            required maxLength={128} readOnly={saving} value={name}
            aria-describedby="project-hint" aria-invalid={invalid || !!error}
            onChange={event => { setName(event.target.value); setError('') }} />
          <p id="project-hint">MCP의 <code>project</code>에 이 이름을 그대로 사용하세요. 대소문자를 구분합니다.</p>
          {(invalid || error) && <p role="alert">{invalid ? '이름에 / 또는 \\를 사용할 수 없습니다.' : error}</p>}
          <footer>
            <button type="button" disabled={saving} onClick={() => dialog.current?.close()}>취소</button>
            <button type="submit" disabled={!name.trim() || invalid || saving}>{saving ? '생성 중…' : '생성'}</button>
          </footer>
        </form>
      </dialog>
    </>
  )
}
