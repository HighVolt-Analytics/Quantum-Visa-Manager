import { useEffect, useId, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import Logo from './Logo'

const DISMISS_KEY = 'qvm-book-demo-entry'
export const DEMO_LEAD_KEY = 'qvm-demo-lead'
const SHARE_HASH = '#book-demo'
const SHARE_KEY = 'home--book-demo'
const SHARE_SITE = 'https://www.quantumvisamanager.com'

const BENEFITS = [
  { label: 'Handle more applications', icon: 'people' },
  { label: 'Less administrative work', icon: 'clock' },
  { label: 'Stay ahead of deadlines', icon: 'calendar' },
  { label: 'Higher practice efficiency', icon: 'chart' },
]

function dismissed() {
  try {
    return sessionStorage.getItem(DISMISS_KEY) === '1'
  } catch {
    return false
  }
}

function rememberDismissed() {
  try {
    sessionStorage.setItem(DISMISS_KEY, '1')
  } catch {
    /* Private browsing can block storage. Closing still works for this view. */
  }
}

function BenefitIcon({ name }) {
  if (name === 'people') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="9" cy="8" r="2.4" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <circle cx="16" cy="9" r="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <path d="M4.5 18.2c.8-2.4 2.6-3.6 4.5-3.6s3.7 1.2 4.5 3.6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        <path d="M13.2 14.8c1.4-.3 2.6.1 3.5.9 1 .9 1.5 2 1.8 2.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    )
  }
  if (name === 'clock') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <path d="M12 8v4.5l3 2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    )
  }
  if (name === 'calendar') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="4" y="5.5" width="16" height="14" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <path d="M8 4.5v3M16 4.5v3M4 9.5h16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        <path d="m9 14.2 1.8 1.8 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 16.5 9 11l3.2 3.2L20 7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M14.5 7H20v5.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function shareOrigin() {
  if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) return SHARE_SITE
  return location.origin
}

function ShareIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="18" cy="5" r="3" />
      <circle cx="6" cy="12" r="3" />
      <circle cx="18" cy="19" r="3" />
      <path d="M8.59 13.51 15.42 17.49" />
      <path d="M15.41 6.51 8.59 10.49" />
    </svg>
  )
}

function ClickIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M9.2 11.2V5.4a1.5 1.5 0 0 1 3 0v5.1" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <path d="M12.2 10.6V8.7a1.5 1.5 0 0 1 3 0v2.2" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <path d="M15.2 11.1V9.8a1.5 1.5 0 1 1 3 0v5.4c0 3-2.1 5.3-5.2 5.3h-.7c-2.2 0-3.7-.8-5-2.6L5.4 14.7a1.55 1.55 0 0 1 2.4-1.95L9.2 14" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M16.8 4.2 18.4 2.6M19.6 6.4h2.2M16.6 8.6l1.5 1.4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  )
}

function FieldIcon({ name }) {
  if (name === 'user') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="8" r="3.2" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <path d="M5.5 19.2c1.4-2.8 3.6-4 6.5-4s5.1 1.2 6.5 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    )
  }
  if (name === 'mail') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3.5" y="5.5" width="17" height="13" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <path d="m4.5 7 7.5 6L19.5 7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  }
  if (name === 'company') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 20V6.5A1.5 1.5 0 0 1 5.5 5h7A1.5 1.5 0 0 1 14 6.5V20" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <path d="M14 10h4.5A1.5 1.5 0 0 1 20 11.5V20M4 20h16M7.5 9h3M7.5 13h3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M8 4.5h2.2l1.2 2.8-1.6 1a12 12 0 0 0 5.9 5.9l1-1.6 2.8 1.2V19a1.5 1.5 0 0 1-1.6 1.5A14.5 14.5 0 0 1 3.5 6.1 1.5 1.5 0 0 1 5 4.5H8Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
  )
}

export default function BookDemoEntry() {
  const { pathname, hash } = useLocation()
  const navigate = useNavigate()
  const titleId = useId()
  const descriptionId = useId()
  const dialogRef = useRef(null)
  const closeRef = useRef(null)
  const [open, setOpen] = useState(false)
  const onBookDemoPage = pathname === '/book-demo'
  const shareUrl = `${shareOrigin()}/share/${SHARE_KEY}.html`
  const shareHref = `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(shareUrl)}`

  useEffect(() => {
    if (onBookDemoPage) {
      setOpen(false)
      return
    }
    if (hash === SHARE_HASH) {
      setOpen(true)
      return
    }
    if (dismissed()) {
      setOpen(false)
      return
    }
    setOpen(true)
  }, [onBookDemoPage, hash])

  useEffect(() => {
    if (!open) return undefined
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeRef.current?.focus()

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        rememberDismissed()
        setOpen(false)
        if (hash === SHARE_HASH) navigate(pathname, { replace: true })
        return
      }
      if (event.key !== 'Tab' || !dialogRef.current) return
      const focusable = dialogRef.current.querySelectorAll('a[href], button:not([disabled]), input:not([disabled])')
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, hash, pathname, navigate])

  if (!open) return null

  const dismiss = () => {
    rememberDismissed()
    setOpen(false)
    if (hash === SHARE_HASH) navigate(pathname, { replace: true })
  }

  const onSubmit = (event) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const lead = {
      name: String(data.get('name') ?? '').trim(),
      email: String(data.get('email') ?? '').trim(),
      company: String(data.get('company') ?? '').trim(),
      phone: String(data.get('phone') ?? '').trim(),
    }
    try {
      sessionStorage.setItem(DEMO_LEAD_KEY, JSON.stringify(lead))
    } catch {
      /* The booking page still opens if storage is blocked. */
    }
    rememberDismissed()
    setOpen(false)
    navigate('/book-demo')
  }

  return (
    <div className="demo-pop">
      <button type="button" className="demo-pop__backdrop" aria-label="Close" onClick={dismiss} />
      <div
        ref={dialogRef}
        className="demo-pop__card"
        id="book-demo"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
      >
        <a
          className="share-link demo-pop__share"
          data-share-key={SHARE_KEY}
          data-share-landing="/#book-demo"
          href={shareHref}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Share Book a Demo"
        >
          <ShareIcon />
        </a>
        <button ref={closeRef} type="button" className="demo-pop__close" onClick={dismiss}>
          <span className="demo-pop__close-icon" aria-hidden="true" />
          <span className="demo-pop__sr">Close</span>
        </button>

        <div className="demo-pop__top">
          <div className="demo-pop__brand">
            <Logo size={42} />
            <span className="demo-pop__brand-rule" aria-hidden="true" />
            <div>
              <p className="demo-pop__brand-name">Quantum Visa Manager</p>
              <p className="demo-pop__brand-by">by High Volt Analytics</p>
            </div>
          </div>
          <p className="demo-pop__badge demo-pop__glass">
            <span className="demo-pop__badge-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <path d="M12 3.5 19 6.5v5.2c0 4.2-2.8 7.2-7 8.8-4.2-1.6-7-4.6-7-8.8V6.5L12 3.5Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                <path d="m9 12 2 2 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            Immigration Practice Platform
          </p>
        </div>

        <div className="demo-pop__body">
          <div className="demo-pop__copy">
            <h2 id={titleId} className="demo-pop__title">
              Grow your practice without growing your <span>overheads.</span>
            </h2>
            <p id={descriptionId} className="demo-pop__lead">
              Handle more visa applications, reduce administrative work and stay on top of critical deadlines.
            </p>
            <div className="demo-pop__offer">
              <a
                className="demo-pop__save"
                href="/savings-calculator.html"
                onClick={() => {
                  rememberDismissed()
                  setOpen(false)
                }}
              >
                <span className="demo-pop__save-inner">
                  <span className="demo-pop__save-icon" aria-hidden="true">
                    <ClickIcon />
                  </span>
                  <span>Find Your Saving Opportunities</span>
                </span>
              </a>
              <ul className="demo-pop__stats">
                {BENEFITS.map((item) => (
                  <li key={item.label} className="demo-pop__glass">
                    <span className="demo-pop__mark" aria-hidden="true">
                      <BenefitIcon name={item.icon} />
                    </span>
                    <span className="demo-pop__stat-copy">{item.label}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <form className="demo-pop__panel" onSubmit={onSubmit}>
            <h3 className="demo-pop__panel-title">
              Book a <span>Demo</span>
            </h3>
            <label className="demo-pop__field">
              <span className="demo-pop__field-icon"><FieldIcon name="user" /></span>
              <input name="name" type="text" required autoComplete="name" placeholder="Full Name *" aria-label="Full Name" />
            </label>
            <label className="demo-pop__field">
              <span className="demo-pop__field-icon"><FieldIcon name="mail" /></span>
              <input name="email" type="email" required autoComplete="email" placeholder="Work Email *" aria-label="Work Email" />
            </label>
            <label className="demo-pop__field">
              <span className="demo-pop__field-icon"><FieldIcon name="company" /></span>
              <input name="company" type="text" required autoComplete="organization" placeholder="Company *" aria-label="Company" />
            </label>
            <label className="demo-pop__field">
              <span className="demo-pop__field-icon"><FieldIcon name="phone" /></span>
              <input name="phone" type="tel" autoComplete="tel" placeholder="Phone Number" aria-label="Phone Number" />
            </label>
            <button className="demo-pop__cta" type="submit">
              Book a Demo
              <span aria-hidden="true">→</span>
            </button>
            <p className="demo-pop__note">30 minutes · Personalised ROI assessment · No obligation</p>
          </form>
        </div>
      </div>
    </div>
  )
}
