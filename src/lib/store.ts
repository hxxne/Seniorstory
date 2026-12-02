import { useSyncExternalStore } from 'react'
import { seniors } from '../data/seniors'
import { getProgram, moveStartSec, stageDuration } from '../data/programs'
import { now } from './clock'

export type SeniorStatus = 'normal' | 'caution' | 'rest'
export type SessionStatus = 'idle' | 'playing' | 'paused' | 'emergency' | 'completed'

export interface Institution {
  name: string
  manager: string
  email: string
  /** 아래는 기관 등록 3단계에서 받는 선택 정보 */
  type?: string
  capacity?: number
  phone?: string
  defaultProgram?: 'p10' | 'p30' | 'p50'
  slot?: string
  /** 이 계정의 기기들이 모이는 방. 서버가 본인에게만 알려 주는 값입니다 */
  roomKey?: string
}

/** 첫 세션까지의 시작 체크리스트 */
export interface Onboarding {
  dismissed: boolean
  attendance: boolean
  tv: boolean
  tablet: boolean
  session: boolean
}
export type OnboardingStep = Exclude<keyof Onboarding, 'dismissed'>

export interface Session {
  status: SessionStatus
  programId: string | null
  stageIndex: number
  /** 재생 시작 시각(ms). 일시정지 상태면 null */
  stageStartedAt: number | null
  /** 현재 단계에서 재생 전까지 누적된 경과 시간(초) */
  elapsedBeforePause: number
  seniorStatus: Record<string, SeniorStatus>
  startedAt: number | null
  completedAt: number | null
}

export interface AppState {
  institution: Institution | null
  /** 로그아웃해도 남겨 두는 최근 접속 기관 (로그인 화면의 "계속하기") */
  lastInstitution: Institution | null
  onboarding: Onboarding
  attendance: Record<string, boolean>
  session: Session
  completedSessionsToday: number
  lastCountedSession: number | null
  /** 다른 기기와 묶인 연결 코드. 이 기기에만 저장하고 서버로 보내지 않습니다 */
  room: string | null
  /** 로그인 직후의 시작 창(TV 연결, 프로그램 선택)을 아직 닫지 않았는지 */
  setup: boolean
}

/** 연결된 기기끼리 함께 쓰는 부분 */
export type Shared = Pick<AppState, 'session' | 'attendance' | 'completedSessionsToday' | 'lastCountedSession'>
export const pickShared = (s: AppState): Shared => ({
  session: s.session,
  attendance: s.attendance,
  completedSessionsToday: s.completedSessionsToday,
  lastCountedSession: s.lastCountedSession,
})

const KEY = 'seniorstory:v1'
const CHANNEL = 'seniorstory'

export const idleSession = (): Session => ({
  status: 'idle',
  programId: null,
  stageIndex: 0,
  stageStartedAt: null,
  elapsedBeforePause: 0,
  seniorStatus: {},
  startedAt: null,
  completedAt: null,
})

/** 세션이 시작된 지 이만큼 지났으면 끝난 것으로 봅니다 (프로그램은 길어야 50분) */
const SESSION_MAX_MS = 3 * 60 * 60 * 1000
/** 재생 중인 단계가 끝났어야 할 시각을 이만큼 넘겼으면 방치된 것으로 봅니다 */
const OVERDUE_SEC = 10 * 60

/**
 * 방치된 세션을 대기 상태로 되돌립니다.
 * 재생 중에 창을 닫으면 "재생 중"이 저장된 채로 남아, 며칠 뒤 화면을 열자마자 혼자 이어서 재생됩니다.
 * 저장된 상태를 읽을 때와 다른 기기의 상태를 받을 때 이 함수를 거칩니다.
 */
export function freshSession(s: Session): Session {
  if (s.status === 'idle') return s
  const stage = getProgram(s.programId)?.stages[s.stageIndex]
  if (!stage) return idleSession()
  const t = now()
  if (s.startedAt && t - s.startedAt > SESSION_MAX_MS) return idleSession()
  if (s.status === 'playing' && s.stageStartedAt && s.elapsedBeforePause + (t - s.stageStartedAt) / 1000 > stageDuration(stage) + OVERDUE_SEC) return idleSession()
  return s
}

const freshOnboarding = (): Onboarding => ({ dismissed: false, attendance: false, tv: false, tablet: false, session: false })

const initial = (): AppState => ({
  institution: null,
  lastInstitution: null,
  onboarding: freshOnboarding(),
  attendance: Object.fromEntries(seniors.map((s) => [s.id, s.defaultPresent])),
  session: idleSession(),
  completedSessionsToday: 1,
  lastCountedSession: null,
  room: null,
  setup: false,
})

function load(): AppState {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return initial()
    const parsed = JSON.parse(raw) as Partial<AppState>
    const saved = { ...idleSession(), ...(parsed.session ?? {}) }
    return {
      ...initial(),
      ...parsed,
      onboarding: { ...freshOnboarding(), ...(parsed.onboarding ?? {}) },
      session: freshSession(saved),
    }
  } catch {
    return initial()
  }
}

let state: AppState = load()
const listeners = new Set<() => void>()
const bc: BroadcastChannel | null = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHANNEL) : null

function emit() {
  for (const l of listeners) l()
}

function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state))
  } catch {
    /* 저장 공간 부족 등은 무시 */
  }
}

/** 이 기기에서 바뀐 내용을 다른 기기로 내보내는 통로 (sync.ts가 등록) */
let outbound: ((prev: AppState, next: AppState) => void) | null = null
export const onLocalChange = (fn: (prev: AppState, next: AppState) => void) => {
  outbound = fn
}

function set(updater: (prev: AppState) => AppState) {
  const prev = state
  const next = updater(state)
  if (next === state) return
  state = next
  persist()
  bc?.postMessage(state)
  emit()
  outbound?.(prev, next)
}

/** 다른 기기에서 온 내용을 반영합니다. 다시 내보내지 않습니다 */
export function applyShared(shared: Shared) {
  state = { ...state, ...shared }
  persist()
  bc?.postMessage(state)
  emit()
}

bc?.addEventListener('message', (e: MessageEvent<AppState>) => {
  state = e.data
  emit()
})

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) {
      state = load()
      emit()
    }
  })
}

export const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

export function useStore<T>(selector: (s: AppState) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state), () => selector(state))
}

export const getState = () => state

export const setRoom = (room: string | null) => set((s) => (s.room === room ? s : { ...s, room }))

/* ---------- 기관 ---------- */

export const setInstitution = (inst: Institution | null) =>
  set((s) => ({ ...s, institution: inst, lastInstitution: inst ?? s.lastInstitution }))

/** 신규 기관 등록: 프로필 저장 + 시작 체크리스트 초기화 */
export const registerInstitution = (inst: Institution) =>
  set((s) => ({ ...s, institution: inst, lastInstitution: inst, onboarding: freshOnboarding() }))

const withoutKey = (inst: Institution | null): Institution | null => {
  if (!inst) return null
  const { roomKey: _key, ...rest } = inst
  return rest
}

/** 로그아웃하면 그 계정의 방(a-로 시작)에서도 나옵니다 */
export const logout = () => set((s) => ({ ...s, institution: null, lastInstitution: withoutKey(s.institution) ?? s.lastInstitution, setup: false, room: s.room?.startsWith('a-') ? null : s.room }))

/** 로그인 직후의 시작 창 */
export const openSetup = () => set((s) => (s.setup ? s : { ...s, setup: true }))
export const closeSetup = () => set((s) => (s.setup ? { ...s, setup: false } : s))

/* ---------- 시작 체크리스트 ---------- */

export const markOnboarding = (step: OnboardingStep) =>
  set((s) => (s.onboarding[step] ? s : { ...s, onboarding: { ...s.onboarding, [step]: true } }))

export const dismissOnboarding = () => set((s) => ({ ...s, onboarding: { ...s.onboarding, dismissed: true } }))

/* ---------- 출석 ---------- */

export const toggleAttendance = (id: string) =>
  set((s) => ({
    ...s,
    onboarding: { ...s.onboarding, attendance: true },
    attendance: { ...s.attendance, [id]: !s.attendance[id] },
  }))

export const setAllAttendance = (present: boolean) =>
  set((s) => ({
    ...s,
    onboarding: { ...s.onboarding, attendance: true },
    attendance: Object.fromEntries(seniors.map((x) => [x.id, present])),
  }))

/* ---------- 세션 ---------- */

export function startProgram(programId: string, autoplay = true) {
  const program = getProgram(programId)
  if (!program || program.ready === false) return
  const at = now()
  set((s) => ({
    ...s,
    onboarding: { ...s.onboarding, session: true },
    session: {
      ...idleSession(),
      status: autoplay ? 'playing' : 'paused',
      programId,
      stageStartedAt: autoplay ? at : null,
      startedAt: at,
      seniorStatus: Object.fromEntries(
        seniors.filter((x) => s.attendance[x.id]).map((x) => [x.id, 'normal' as SeniorStatus]),
      ),
    },
  }))
}

/** 현재 단계의 총 경과 시간(초) */
export function stageElapsed(session: Session, at = now()) {
  const live = session.status === 'playing' && session.stageStartedAt ? (at - session.stageStartedAt) / 1000 : 0
  return session.elapsedBeforePause + live
}

export const play = () =>
  set((s) => {
    if (s.session.status !== 'paused' && s.session.status !== 'emergency') return s
    return { ...s, session: { ...s.session, status: 'playing', stageStartedAt: now() } }
  })

export const pause = () =>
  set((s) => {
    if (s.session.status !== 'playing') return s
    return {
      ...s,
      session: {
        ...s.session,
        status: 'paused',
        elapsedBeforePause: stageElapsed(s.session),
        stageStartedAt: null,
      },
    }
  })

export const togglePlay = () => (state.session.status === 'playing' ? pause() : play())

export function gotoStage(index: number) {
  set((s) => {
    const program = getProgram(s.session.programId)
    if (!program) return s
    const clamped = Math.max(0, Math.min(program.stages.length - 1, index))
    const resume = s.session.status === 'playing' || s.session.status === 'completed'
    return {
      ...s,
      session: {
        ...s.session,
        status: resume ? 'playing' : s.session.status,
        stageIndex: clamped,
        elapsedBeforePause: 0,
        stageStartedAt: resume ? now() : null,
        completedAt: null,
      },
    }
  })
}

function completed(s: AppState): AppState {
  // 여러 화면(TV·태블릿)이 동시에 완료 처리해도 세션당 1회만 집계
  const counted = s.lastCountedSession === s.session.startedAt
  return {
    ...s,
    completedSessionsToday: counted ? s.completedSessionsToday : s.completedSessionsToday + 1,
    lastCountedSession: s.session.startedAt,
    session: { ...s.session, status: 'completed', stageStartedAt: null, elapsedBeforePause: 0, completedAt: now() },
  }
}

function toStage(s: AppState, index: number): AppState {
  const playing = s.session.status === 'playing'
  return {
    ...s,
    session: { ...s.session, stageIndex: index, elapsedBeforePause: 0, stageStartedAt: playing ? now() : null },
  }
}

/** 현재 단계가 끝났을 때 다음 단계로. 마지막 단계면 완료 처리 */
export function advanceStage(fromIndex: number) {
  set((s) => {
    const program = getProgram(s.session.programId)
    if (!program || s.session.stageIndex !== fromIndex) return s
    if (fromIndex >= program.stages.length - 1) return completed(s)
    return toStage(s, fromIndex + 1)
  })
}

/** 지금 단계 안에서 원하는 시각(초)으로 옮깁니다. 되돌리기와 앞으로 넘기기에 씁니다 */
export function seekStage(sec: number) {
  set((s) => {
    const stage = getProgram(s.session.programId)?.stages[s.session.stageIndex]
    if (!stage) return s
    if (s.session.status !== 'playing' && s.session.status !== 'paused') return s
    const at = Math.max(0, Math.min(stageDuration(stage) - 1, sec))
    return { ...s, session: { ...s.session, elapsedBeforePause: at, stageStartedAt: s.session.status === 'playing' ? now() : null } }
  })
}

/** 단계 내 다음 동작으로 즉시 이동 */
export function nextMove() {
  set((s) => {
    const program = getProgram(s.session.programId)
    if (!program) return s
    if (s.session.status === 'idle' || s.session.status === 'completed') return s
    const stage = program.stages[s.session.stageIndex]
    const elapsed = stageElapsed(s.session)
    let acc = 0
    let target = -1
    for (let i = 0; i < stage.moves.length; i++) {
      acc += stage.moves[i].durationSec
      if (elapsed < acc) {
        target = i + 1
        break
      }
    }
    if (target === -1 || target >= stage.moves.length) {
      if (s.session.stageIndex >= program.stages.length - 1) return completed(s)
      return toStage(s, s.session.stageIndex + 1)
    }
    const playing = s.session.status === 'playing'
    return {
      ...s,
      session: {
        ...s.session,
        elapsedBeforePause: Math.min(moveStartSec(stage, target), stageDuration(stage) - 1),
        stageStartedAt: playing ? now() : null,
      },
    }
  })
}

export const setSeniorStatus = (id: string, status: SeniorStatus) =>
  set((s) => ({ ...s, session: { ...s.session, seniorStatus: { ...s.session.seniorStatus, [id]: status } } }))

const cycle: Record<SeniorStatus, SeniorStatus> = { normal: 'caution', caution: 'rest', rest: 'normal' }
export const cycleSeniorStatus = (id: string) =>
  set((s) => {
    const cur = s.session.seniorStatus[id] ?? 'normal'
    return { ...s, session: { ...s.session, seniorStatus: { ...s.session.seniorStatus, [id]: cycle[cur] } } }
  })

export const emergencyStop = () =>
  set((s) => {
    if (s.session.status === 'idle' || s.session.status === 'completed') return s
    return {
      ...s,
      session: {
        ...s.session,
        status: 'emergency',
        elapsedBeforePause: stageElapsed(s.session),
        stageStartedAt: null,
      },
    }
  })

export const endSession = () => set((s) => ({ ...s, session: idleSession() }))

export const resetAll = () => {
  try {
    localStorage.removeItem(KEY)
  } catch {
    /* noop */
  }
  set(() => initial())
}
