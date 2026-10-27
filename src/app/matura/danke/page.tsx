'use client'

import { Suspense, useEffect, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { Wordmark } from '@/components/ui/Logo'
import { useAppStore, refreshProfile } from '@/lib/store'
import { api } from '@/lib/utils'

// Stripe leitet nach der Zahlung hierher (…/matura/danke?session_id={CHECKOUT_SESSION_ID}).

type State = { kind: 'busy' } | { kind: 'ok'; bis: string | null } | { kind: 'err'; msg: string }

function Inner() {
  const sessionId = useSearchParams().get('session_id')
  const { profile } = useAppStore()
  const uid = profile?.id
  const [state, setState] = useState<State>({ kind: 'busy' })
  const [checked, setChecked] = useState(false)

  // Profil frisch laden: diese Seite wird von Stripe aus als erste geöffnet.
  useEffect(() => { refreshProfile().finally(() => setChecked(true)) }, [])

  useEffect(() => {
    if (!sessionId) { setState({ kind: 'err', msg: 'Kein Zahlungs-Link gefunden.' }); return }
    if (!uid) return
    let alive = true
    ;(async () => {
      const res = await fetch(api('/api/matura/claim'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId }),
      })
      const data = await res.json().catch(() => ({}))
      if (!alive) return
      if (!res.ok) { setState({ kind: 'err', msg: data.error ?? 'Fehler' }); return }
      await refreshProfile()
      setState({ kind: 'ok', bis: data.bis })
    })()
    return () => { alive = false }
  }, [sessionId, uid]) // uid statt profile: refreshProfile() nach dem Claim würde sonst eine Schleife auslösen

  return (
    <div className="card anim-panel" style={{ maxWidth: 520, margin: '60px auto', padding: 28, display: 'flex', flexDirection: 'column', gap: 14, borderColor: 'var(--accent)' }}>
      {checked && !profile ? (
        <>
          <p style={{ fontSize: 15 }}>Danke für deine Zahlung! Melde dich an, dann wird dein Matura-Zugang sofort aktiviert.</p>
          <Link href="/login" className="btn btn-primary">Anmelden</Link>
        </>
      ) : !profile || state.kind === 'busy' ? (
        <p style={{ fontSize: 15 }}>Zahlung wird bestätigt …</p>
      ) : state.kind === 'ok' ? (
        <>
          <p style={{ fontSize: 15 }}>🎓 <strong>Matura-Modus aktiv</strong>{state.bis ? ` — gültig bis ${new Date(state.bis).toLocaleDateString('de-CH')}` : ''}. Stärkere KI-Modelle und höhere Limits sind ab jetzt an.</p>
          <Link href="/chat" className="btn btn-primary">Loslegen</Link>
        </>
      ) : (
        <>
          <p style={{ color: 'var(--err)', fontSize: 14 }}>{state.msg}</p>
          <p className="t-caption">Deine Zahlung geht nicht verloren. Schreib Jayden (Raum 406) oder nutze das Feedback-Feld in der App.</p>
        </>
      )}
    </div>
  )
}

export default function MaturaDankePage() {
  return (
    <div style={{ minHeight: '100dvh', background: 'var(--canvas)' }}>
      <nav style={{ padding: '14px 20px', display: 'flex', justifyContent: 'center' }}>
        <Link href="/" style={{ textDecoration: 'none', color: 'inherit' }}><Wordmark size={28} /></Link>
      </nav>
      <Suspense fallback={null}><Inner /></Suspense>
    </div>
  )
}
