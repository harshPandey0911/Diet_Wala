import React, { useEffect, useMemo, useState } from "react"
import { useSearchParams, useParams, useNavigate } from "react-router-dom"
import { Gift, Smartphone, Globe } from "lucide-react"
import api from "@food/api"
import { getThumbUrl, getMediaUrl } from "@/shared/utils/media.js"
import { WEBSITE_DEFAULTS } from "./websiteDefaults.js"
import { isModuleAuthenticated } from "@food/utils/auth"

/**
 * Landing page for a referral link (https://dietvala.com/invite?ref=<id>).
 * The friend who opens it is sent to download the app (Google Play / App Store links come from
 * Admin > Website Content), with the referral id kept so signup is still credited to the referrer.
 */

const CACHE_KEY = "dietvala_site_content_v1"
const REF_KEY = "dietvala_ref"
const YELLOW = "#FFC400"
const GREEN = "#0B8A3E"

const PlayIcon = ({ className = "w-7 h-7" }) => (
  <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden="true">
    <path d="M3 2.6v18.8c0 .6.7 1 1.2.6l16.1-9.4c.5-.3.5-1 0-1.3L4.2 2C3.7 1.6 3 2 3 2.6Z" />
  </svg>
)
const AppleIcon = ({ className = "w-7 h-7" }) => (
  <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden="true">
    <path d="M16.4 1.4c0 1.1-.5 2.2-1.2 3-.8.8-2.1 1.5-3.2 1.4-.1-1.1.4-2.3 1.2-3 .8-.9 2.2-1.5 3.2-1.4ZM20.5 17.3c-.6 1.3-.8 1.8-1.5 3-1 1.6-2.4 3.5-4.1 3.5-1.6 0-2-1-4.1-1-2.1 0-2.5 1-4.1 1-1.7 0-3.1-1.8-4.1-3.3C.8 16.2.5 11.1 2.2 8.5c1.2-1.8 3.1-2.9 4.9-2.9 1.8 0 3 1 4.5 1 1.5 0 2.4-1 4.4-1 1.6 0 3.3.9 4.5 2.4-3.9 2.1-3.3 7.7 0 9.3Z" />
  </svg>
)

/** Keeps the referrer on the Play Store install (Play "install referrer"), harmless elsewhere. */
function withReferrer(url, ref) {
  if (!url || !ref) return url
  try {
    const u = new URL(url)
    if (u.hostname.includes("play.google.com") && !u.searchParams.has("referrer")) {
      u.searchParams.set("referrer", `ref=${ref}`)
      return u.toString()
    }
    return url
  } catch {
    return url
  }
}

const ANDROID_PACKAGE = "com.dietvala.user"

/** True inside the DietVala app (Flutter webview) or the website installed as an app (PWA). */
function isInsideDietValaApp() {
  if (typeof window === "undefined") return false
  const ua = String(window.navigator?.userAgent || "").toLowerCase()
  return (
    Boolean(window.flutter_inappwebview) ||
    Boolean(window.ReactNativeWebView) ||
    ua.includes("; wv") ||
    ua.includes(" wv)") ||
    window.matchMedia?.("(display-mode: standalone)")?.matches === true ||
    window.navigator?.standalone === true
  )
}

/**
 * Android: open the DietVala app if it is installed (with the referral on the login link). If it is not,
 * Chrome falls back to this invite page with noapp=1, which then opens the Play Store.
 */
function toDietValaApp(ref) {
  const q = ref ? `?ref=${encodeURIComponent(ref)}` : ""
  const sep = q ? "&" : "?"
  const fallback = `${window.location.origin}/invite${q}${sep}noapp=1`
  return `intent://${window.location.host}/user/auth/login${q}#Intent;scheme=https;package=${ANDROID_PACKAGE};S.browser_fallback_url=${encodeURIComponent(fallback)};end`
}

/**
 * On Android a plain https Play link stays inside the browser (Play website), so ask for the Play Store
 * app itself. The https link is the fallback when the Play Store app is not available.
 */
function toPlayStoreApp(url) {
  try {
    const u = new URL(url)
    if (!u.hostname.includes("play.google.com")) return url
    return `intent://details${u.search}#Intent;scheme=market;package=com.android.vending;S.browser_fallback_url=${encodeURIComponent(url)};end`
  } catch {
    return url
  }
}

function StoreButton({ kind, href, label, highlight }) {
  const isPlay = kind === "play"
  const ready = Boolean(href)
  const cls = `flex items-center gap-3 rounded-2xl px-5 py-3.5 w-full sm:w-64 transition ${
    ready ? "bg-[#111] text-white shadow-lg hover:brightness-125" : "bg-black/70 text-white/80 cursor-default"
  } ${highlight && ready ? "ring-4 ring-[#FFC400]/70" : ""}`
  const inner = (
    <>
      {isPlay ? <PlayIcon /> : <AppleIcon />}
      <span className="leading-tight text-left">
        <span className="block text-[10px] uppercase tracking-wide opacity-80">
          {ready ? (isPlay ? "Get it on" : "Download on the") : "Coming soon on"}
        </span>
        <span className="block text-[18px] font-bold -mt-0.5">{label}</span>
      </span>
    </>
  )
  return ready ? (
    <a href={href} className={cls}>
      {inner}
    </a>
  ) : (
    <span className={cls} aria-disabled="true">
      {inner}
    </span>
  )
}

export default function InvitePage() {
  const [searchParams] = useSearchParams()
  const params = useParams()
  const navigate = useNavigate()
  const ref = String(searchParams.get("ref") || params.ref || "").trim()
  const noApp = searchParams.get("noapp") === "1"
  const inApp = useMemo(() => isInsideDietValaApp(), [])
  const [site, setSite] = useState(() => {
    try {
      const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || "null")
      return cached && typeof cached === "object" ? cached : null
    } catch {
      return null
    }
  })

  // Remember who invited this visitor, so signing up on the website later still credits the referrer.
  useEffect(() => {
    if (!ref) return
    try {
      localStorage.setItem(REF_KEY, ref)
    } catch {
      /* storage unavailable */
    }
  }, [ref])

  useEffect(() => {
    let cancelled = false
    api
      .get("/food/website/public")
      .then((res) => {
        const next = res?.data?.data?.site
        if (!cancelled && next && typeof next === "object") {
          setSite(next)
          try {
            localStorage.setItem(CACHE_KEY, JSON.stringify(next))
          } catch {
            /* storage unavailable */
          }
        }
      })
      .catch(() => {
        if (!cancelled) setSite((prev) => prev || WEBSITE_DEFAULTS.site)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const c = site || WEBSITE_DEFAULTS.site
  const stores = c.stores || {}
  const isAndroidDevice = typeof navigator !== "undefined" && /android/i.test(navigator.userAgent || "")
  const playUrl = useMemo(() => {
    const url = withReferrer(stores.playStoreUrl, ref)
    return url && isAndroidDevice ? toPlayStoreApp(url) : url
  }, [stores.playStoreUrl, ref, isAndroidDevice])
  const appUrl = stores.appStoreUrl || ""

  const ua = typeof navigator !== "undefined" ? String(navigator.userAgent || "").toLowerCase() : ""
  const isAndroid = ua.includes("android")
  const isIos = /iphone|ipad|ipod/.test(ua)
  const anyStore = Boolean(playUrl || appUrl)
  const webLink = `/user/auth/login${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`

  // Already inside the DietVala app (or the installed web app): skip the invite screen.
  useEffect(() => {
    if (!inApp) return
    navigate(isModuleAuthenticated("user") ? "/food/user" : webLink, { replace: true })
  }, [inApp, navigate, webLink])

  // Send phones straight on: Android opens the DietVala app if installed, else the Play Store;
  // iPhone opens the App Store.
  useEffect(() => {
    if (inApp) return
    const target = isIos ? appUrl : isAndroid ? (noApp ? playUrl : toDietValaApp(ref)) : ""
    if (!target) return
    if (isIos && ref) {
      // App Store cannot carry the referrer, so leave it on the clipboard for the app to pick up.
      try { navigator.clipboard?.writeText(`dietvala-ref:${ref}`) } catch { /* clipboard blocked */ }
    }
    const t = setTimeout(() => window.location.replace(target), 300)
    return () => clearTimeout(t)
  }, [inApp, isIos, isAndroid, noApp, appUrl, playUrl, ref])

  useEffect(() => {
    const previous = document.title
    document.title = "You're invited to DietVala"
    return () => {
      document.title = previous
    }
  }, [])

  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-10" style={{ background: `linear-gradient(160deg, ${YELLOW}22, #ffffff 45%, ${GREEN}14)` }}>
      <div className="w-full max-w-md rounded-3xl bg-white shadow-xl border border-black/5 p-7 text-center">
        <div className="flex justify-center mb-4">
          {c.header?.logo ? (
            <img src={getThumbUrl(getMediaUrl(c.header.logo), 400)} alt="DietVala" className="h-14 w-auto object-contain" />
          ) : (
            <div className="text-3xl font-extrabold tracking-tight">
              <span style={{ color: YELLOW }}>Diet</span>
              <span style={{ color: GREEN }}>Vala</span>
            </div>
          )}
        </div>

        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full" style={{ background: `${YELLOW}33` }}>
          <Gift className="h-7 w-7" style={{ color: GREEN }} />
        </div>

        <h1 className="text-2xl font-bold text-gray-900">Your friend invited you to DietVala</h1>
        <p className="mt-2 text-sm text-gray-600">
          Healthy meals made for your goals. Download the app and sign up with this invite so your friend gets rewarded.
        </p>

        <div className="mt-6 flex flex-col items-center gap-3">
          {anyStore ? null : (
            <p className="text-sm text-amber-700 bg-amber-50 border border-amber-100 rounded-xl px-3 py-2">
              The app will be available in the stores very soon. You can continue on the website for now.
            </p>
          )}
          <StoreButton kind="play" href={playUrl} label={stores.playStoreLabel || "Google Play"} highlight={isAndroid} />
          <StoreButton kind="apple" href={appUrl} label={stores.appStoreLabel || "App Store"} highlight={isIos} />
        </div>

        <div className="mt-6 flex items-center gap-3 text-xs text-gray-400">
          <span className="h-px flex-1 bg-gray-200" />
          or
          <span className="h-px flex-1 bg-gray-200" />
        </div>

        <a
          href={webLink}
          className="mt-4 inline-flex items-center justify-center gap-2 rounded-xl border border-gray-200 px-5 py-3 text-sm font-semibold text-gray-800 hover:bg-gray-50 w-full"
        >
          <Globe className="h-4 w-4" /> Continue on the website
        </a>

        <p className="mt-4 flex items-center justify-center gap-1.5 text-[11px] text-gray-400">
          <Smartphone className="h-3.5 w-3.5" /> Best experience on the DietVala app
        </p>
      </div>
    </div>
  )
}
