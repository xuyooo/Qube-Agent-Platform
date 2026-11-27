import { Markdown } from '@/components/ui/markdown'
import { api } from '@/lib/api/client'
import { AskUserQuestionPanel, Transcript, toChatMessage } from '@qap/ui-sdk'
import { useQuery } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { HostSessionViewProps } from '../../../../internal/types/plugin-extensions'

function Question({ question, onRespond }: Pick<HostSessionViewProps, 'onRespond'> & {
  question: NonNullable<HostSessionViewProps['question']>
}) {
  const { i18n, t } = useTranslation()
  const submitted = useRef(false)
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState(false)

  async function respond(answers: Record<string, string>) {
    if (submitted.current) return
    submitted.current = true
    setSending(true)
    setFailed(false)
    try {
      await onRespond(question.requestId, answers)
    } catch {
      submitted.current = false
      setFailed(true)
    } finally {
      setSending(false)
    }
  }

  return (
    <div aria-busy={sending}>
      {failed && <p role="alert">{t('common.errors.operationFailed', { defaultValue: 'Could not send the answer.' })}</p>}
      <AskUserQuestionPanel request={question} locale={i18n.language} onRespond={respond} />
    </div>
  )
}

/** Readonly, session-keyed view. Mount it only while its panel is open. */
export function HostSessionView({
  workspace_id, session_id, agent_type, question, onRespond,
}: HostSessionViewProps) {
  const { i18n, t } = useTranslation()
  const messages = useQuery({
    queryKey: ['host-session-view', workspace_id, session_id],
    queryFn: () => api.getWorkspaceMessages(workspace_id, session_id),
    refetchInterval: 2_000,
  })

  return (
    <section className="flex min-h-0 flex-col gap-2">
      {messages.isPending && <p role="status">{t('common.loading')}</p>}
      {messages.isError && <p role="alert">{t('common.errors.operationFailed', { defaultValue: 'Could not load the session.' })}</p>}
      {messages.data && (
        <Transcript
          messages={messages.data.map(toChatMessage)}
          agentType={agent_type}
          locale={i18n.language}
          markdown={Markdown}
          className="min-h-0 overflow-y-auto"
        />
      )}
      {question && (
        <Question
          key={JSON.stringify([workspace_id, session_id, question.requestId])}
          question={question}
          onRespond={onRespond}
        />
      )}
    </section>
  )
}
