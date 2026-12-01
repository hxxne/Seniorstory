import { getState } from './store'

/**
 * 사이트가 새로 올라오면 열려 있던 화면이 스스로 새 판으로 바뀌게 합니다.
 *
 * 열어 둔 TV나 태블릿은 예전 판을 계속 쓰는데, 그 판이 찾는 영상 파일이 서버에서 사라졌거나
 * 다른 기기와 주고받는 내용의 모양이 달라져 화면이 깨질 수 있습니다.
 * 몇 분마다 서버의 첫 문서를 받아, 거기 적힌 프로그램 파일 이름이 지금 것과 다르면 새로 불러옵니다.
 * 운동이 진행 중일 때와 글자를 입력하는 화면에서는 기다립니다.
 */

const CHECK_EVERY_MS = 3 * 60 * 1000
/** 새로 불러온 직후 또 불러오는 일이 없게 남기는 표시 */
const RELOADED_AT = 'mm:reloaded-at'

const bundle = (html: string) => html.match(/assets\/index-[\w-]+\.js/)?.[0] ?? null
const mine = () => {
  const src = document.querySelector<HTMLScriptElement>('script[type="module"][src*="assets/index-"]')?.src ?? ''
  return bundle(src)
}

let stale = false

async function newer(): Promise<boolean> {
  if (stale) return true
  const current = mine()
  if (!current) return false
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}index.html?t=${Date.now()}`, { cache: 'no-store' })
    if (!res.ok) return false
    const latest = bundle(await res.text())
    stale = latest !== null && latest !== current
  } catch {
    /* 인터넷이 끊겼으면 다음 차례에 다시 봅니다 */
  }
  return stale
}

function recentlyReloaded() {
  try {
    return Date.now() - Number(sessionStorage.getItem(RELOADED_AT) ?? 0) < 60_000
  } catch {
    return false
  }
}

function reload() {
  if (recentlyReloaded()) return
  try {
    sessionStorage.setItem(RELOADED_AT, String(Date.now()))
  } catch {
    /* noop */
  }
  location.reload()
}

const path = () => location.pathname.replace(/\/+$/, '')
const live = () => ['playing', 'paused', 'emergency'].includes(getState().session.status)
/** 입력하던 내용이 사라질 수 있는 화면 */
const typing = () => /\/(login|register)$/.test(path()) || path().endsWith('/dashboard/account') || document.querySelector('[role="dialog"]') !== null

/**
 * 새 판이 있으면 새로 불러옵니다.
 * force: 화면이 이미 깨졌을 때(영상을 못 불러옴 등). 운동 중이어도 불러옵니다.
 */
export async function updateIfStale(force = false) {
  if (import.meta.env.DEV) return
  if (!(await newer())) return
  if (force) return reload()
  if (live() || typing()) return
  // TV는 보는 사람만 있으므로 바로, 나머지는 화면을 보고 있지 않을 때나 막 돌아왔을 때 바꿉니다
  reload()
}

if (typeof window !== 'undefined' && !import.meta.env.DEV) {
  window.setInterval(() => void updateIfStale(), CHECK_EVERY_MS)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void updateIfStale()
  })
  window.addEventListener('online', () => void updateIfStale())
}
