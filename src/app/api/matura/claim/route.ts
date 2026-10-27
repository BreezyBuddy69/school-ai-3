import { NextRequest, NextResponse } from 'next/server'
import { currentUser } from '@/lib/auth'
import { db, audit, hashIp } from '@/lib/db'
import { allow, failDelay } from '@/lib/rate-limit'
import { verifyStripeSession, logRedemption } from '@/lib/n8n'

// Matura-Zugang nach Stripe-Zahlung: Die Danke-Seite schickt die Checkout-Session-ID,
// n8n bestätigt bei Stripe, dass sie bezahlt ist, hier wird genau einmal freigeschaltet.
// Tier 'premium' = „Matura" (nur der Anzeigename ist neu), 6 Monate ab Zahlung.

const MONATE = 6

export async function POST(req: NextRequest) {
  const user = await currentUser()
  if (!user) return NextResponse.json({ error: 'Melde dich zuerst an, dann wird dein Matura-Zugang aktiviert.' }, { status: 401 })

  const ipH = hashIp(req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'local')
  if (!allow(`matura:${ipH}`, 10, 10 * 60_000)) {
    return NextResponse.json({ error: 'Zu viele Versuche — warte ein paar Minuten.' }, { status: 429 })
  }

  const { sessionId } = await req.json().catch(() => ({}))
  const sid = String(sessionId ?? '')
  if (!/^cs_(live|test)_[A-Za-z0-9]{10,200}$/.test(sid)) {
    await failDelay()
    return NextResponse.json({ error: 'Ungültiger Zahlungs-Link.' }, { status: 422 })
  }

  const d = db()
  const prev = d.prepare('SELECT user_id FROM stripe_claims WHERE session_id = ?').get(sid) as { user_id: string } | undefined
  if (prev && prev.user_id !== user.id) {
    await failDelay()
    return NextResponse.json({ error: 'Diese Zahlung wurde schon einem anderen Konto gutgeschrieben.' }, { status: 409 })
  }

  const check = await verifyStripeSession(sid, user.id)
  if (!check.paid) {
    audit('matura_unpaid', `${user.email} ${sid.slice(0, 14)}`, ipH)
    await failDelay()
    return NextResponse.json({ error: 'Die Zahlung ist (noch) nicht bestätigt. Warte kurz und lade die Seite neu — oder schreib Jayden.' }, { status: 402 })
  }
  // Die Zahlung muss zu diesem Konto gehören: entweder trägt sie dessen ID (Link von der Preisseite)
  // oder — beim nackten Stripe-Link ohne ID — die Zahlungs-E-Mail stimmt mit dem Konto überein.
  // Sonst könnte jedes Konto eine fremde (z. B. herumgezeigte) Session-ID einlösen.
  const gehoert = check.clientRef
    ? check.clientRef === user.id
    : !!check.email && check.email.trim().toLowerCase() === user.email.toLowerCase()
  if (!gehoert) {
    audit('matura_wrong_account', `${user.email} ${sid.slice(0, 14)}`, ipH)
    return NextResponse.json({ error: 'Diese Zahlung lässt sich keinem Konto zuordnen. Melde dich mit dem Konto an, mit dem du bezahlt hast, oder schreib Jayden — er schaltet dich von Hand frei.' }, { status: 403 })
  }

  d.exec('BEGIN IMMEDIATE')
  try {
    // Erst jetzt eintragen: PRIMARY KEY macht die Doppel-Einlösung auch bei parallelen Requests unmöglich.
    d.prepare('INSERT OR IGNORE INTO stripe_claims (session_id, user_id) VALUES (?, ?)').run(sid, user.id)
    const owner = d.prepare('SELECT user_id FROM stripe_claims WHERE session_id = ?').get(sid) as { user_id: string }
    if (owner.user_id !== user.id) {
      d.exec('ROLLBACK')
      return NextResponse.json({ error: 'Diese Zahlung wurde schon einem anderen Konto gutgeschrieben.' }, { status: 409 })
    }
    // Wiederholter Aufruf derselben Session (Reload der Danke-Seite) verlängert nichts.
    let bis = user.tier === 'premium' ? user.tier_expires : null
    if (!prev) {
      const ende = new Date()
      ende.setUTCMonth(ende.getUTCMonth() + MONATE)
      const neu = ende.toISOString()
      bis = bis && bis > neu ? bis : neu
      d.prepare("UPDATE users SET tier = 'premium', tier_expires = ? WHERE id = ?").run(bis, user.id)
    }
    d.exec('COMMIT')
    if (!prev) {
      audit('matura_ok', `${user.email} ${sid.slice(0, 14)}`, ipH)
      logRedemption(user.email, `STRIPE-${sid.slice(-8)}`, 'premium')
    }
    return NextResponse.json({ ok: true, tier: 'premium', bis: bis ? bis.slice(0, 10) : null })
  } catch (e) {
    d.exec('ROLLBACK')
    audit('matura_error', String(e), ipH)
    return NextResponse.json({ error: 'Serverfehler — deine Zahlung ist sicher, versuch es gleich nochmal.' }, { status: 500 })
  }
}
