import { DrillFields, type FieldDef } from './configEditorFields'
import { KeyValueField, StringMapField } from './configEditorControls'
import type { Lang } from './configEditorTypes'
import { isRecord, previewValue, tx } from './configEditorUtils'

export function AgentRequestEditor({
  value,
  onChange,
  lang,
}: {
  value: unknown
  onChange: (value: unknown) => void
  lang: Lang
}) {
  const request = isRecord(value) ? value : {}
  const set = (key: string, v: unknown) => onChange({ ...request, [key]: v })
  const fields: FieldDef[] = [
    {
      key: 'headers',
      label: 'headers',
      desc: tx("Extra HTTP headers sent with this agent's requests.", '该 agent 请求附带的 HTTP 头。', lang),
      drill: {
        title: 'headers',
        preview: previewValue(request.headers, lang),
        render: () => <StringMapField value={request.headers} onChange={v => set('headers', v)} />,
      },
    },
    {
      key: 'body',
      label: 'body',
      desc: tx('Extra request body fields (sampling options etc.).', '额外的请求体字段（采样参数等）。', lang),
      drill: {
        title: 'body',
        preview: previewValue(request.body, lang),
        render: () => <KeyValueField value={request.body} onChange={v => set('body', v)} />,
      },
    },
  ]
  return <DrillFields fields={fields} isConfigured={key => key in request} lang={lang} />
}
