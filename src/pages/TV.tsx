import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check, Maximize2, Pause, Volume2, VolumeX } from 'lucide-react'
import Logo from '../components/Logo'
import Figure from '../components/Figure'
import { phaseAt, stageDuration } from '../data/programs'
import { nextExercise } from '../data/schedule'
import { asset } from '../lib/asset'
import { setRoom, useStore } from '../lib/store'
import { updateIfStale } from '../lib/update'
import { createRoom, inAccountRoom, useSync } from '../lib/sync'
import { spaced } from '../components/TvLink'
import { fmtClock, useStageClock } from '../lib/useStageClock'

const ease = [0.22, 1, 0.36, 1] as const
/* 단계별 무대 조명. 영상 영역의 분위기를 바꾸는 유일한 색 변화 */
const toneBg = {
  moss: 'radial-gradient(ellipse at 30% 20%, #18263F 0%, #0B0D11 65%)',
  amber: 'radial-gradient(ellipse at 30% 20%, #2B2617 0%, #0B0D11 65%)',
  coral: 'radial-gradient(ellipse at 30% 20%, #2C1C1F 0%, #0B0D11 65%)',
  ink: 'radial-gradient(ellipse at 30% 20%, #1D2029 0%, #0B0D11 65%)',
} as const

/** 동작 영상. 세션 시계가 기준이고, 영상은 그 시각을 따라갑니다.
 *  영상의 키프레임이 약 8초에 하나라 위치를 옮기는 일(탐색)이 느립니다. 그래서 조금 어긋난 것은
 *  재생 속도를 살짝 바꿔 따라잡고, 크게 어긋났을 때만 위치를 옮깁니다. */
function MoveVideo({ src, poster, at, playing, muted, active }: { src: string; poster: string; at: number; playing: boolean; muted: boolean; active: boolean }) {
  const ref = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    const v = ref.current
    if (!v || !active || v.readyState < 1 || v.seeking) return
    const target = Math.max(0, Math.min(at, (v.duration || at) - 0.25))
    const drift = target - v.currentTime // 양수면 영상이 뒤처진 것
    if (Math.abs(drift) > 3 || (!playing && Math.abs(drift) > 1.5)) {
      v.playbackRate = 1
      v.currentTime = target
    } else if (playing) {
      v.playbackRate = Math.abs(drift) < 0.3 ? 1 : drift > 0 ? 1.08 : 0.92
    }
  }, [at, playing, active])

  useEffect(() => {
    const v = ref.current
    if (!v) return
    v.muted = muted || !active
    if (active && playing) v.play().catch(() => {})
    else v.pause()
  }, [playing, muted, active])

  return (
    <video
      ref={ref}
      src={src}
      poster={poster}
      muted
      playsInline
      preload="auto"
      // 영상을 못 불러왔으면: 사이트가 새로 올라와 파일이 바뀐 것일 수 있으니 새 판을 확인하고, 아니면 잠시 뒤 다시 불러옵니다
      onError={(e) => {
        const v = e.currentTarget
        void updateIfStale(true)
        window.setTimeout(() => v.isConnected && v.error && v.load(), 4000)
      }}
      onLoadedMetadata={(e) => {
        if (!active) return
        if (at > 1) e.currentTarget.currentTime = at
        if (playing) e.currentTarget.play().catch(() => {})
      }}
      className={`absolute inset-0 h-full w-full bg-black object-contain ${active ? '' : 'invisible'}`}
    />
  )
}

export default function TV() {
  const { session, program, stage, remaining, progress, current, elapsed } = useStageClock(true)
  const attendance = useStore((s) => s.attendance)
  const institution = useStore((s) => s.institution)
  const presentCount = Object.values(attendance).filter(Boolean).length
  const [clock, setClock] = useState(() => new Date())
  const [cueIdx, setCueIdx] = useState(0)
  // 브라우저는 누르기 전에는 소리 나는 영상을 틀어 주지 않습니다. 소리 없이 시작하고 버튼으로 켭니다
  const [muted, setMuted] = useState(true)
  const sync = useSync()

  // 이 TV의 연결 코드를 만들어 둡니다. 다른 기기의 태블릿이 이 코드로 들어옵니다
  useEffect(() => {
    createRoom()
  }, [])

  // 핸드폰이나 태블릿에 이 화면을 띄워 두면 얼마 뒤 화면이 꺼집니다. 보이는 동안에는 꺼지지 않게 잡아 둡니다
  useEffect(() => {
    if (!('wakeLock' in navigator)) return
    let lock: WakeLockSentinel | null = null
    let gone = false
    const hold = () => {
      if (document.visibilityState !== 'visible') return
      navigator.wakeLock
        .request('screen')
        .then((l) => {
          if (gone) void l.release()
          else lock = l
        })
        .catch(() => {})
    }
    hold()
    // 다른 앱에 갔다 오면 잠금이 풀리므로 돌아올 때 다시 잡습니다
    document.addEventListener('visibilitychange', hold)
    return () => {
      gone = true
      document.removeEventListener('visibilitychange', hold)
      void lock?.release()
    }
  }, [])

  useEffect(() => {
    const id = window.setInterval(() => setClock(new Date()), 1000)
    return () => window.clearInterval(id)
  }, [])

  // 큐잉 자막: 현재 동작 큐 + 단계 큐를 6초 간격으로 순환
  useEffect(() => {
    if (session.status !== 'playing') return
    const id = window.setInterval(() => setCueIdx((i) => i + 1), 6000)
    return () => window.clearInterval(id)
  }, [session.status])

  // 영상 기반 동작은 지금 세트의 안내와 그 동작의 구령을, 쉬는 시간에는 휴식 안내만 돌립니다
  const phase = current ? phaseAt(current.move, elapsed - current.startSec) : null
  const cues = !stage || !current ? [] : phase ? (phase.resting ? [phase.cue] : [phase.cue, ...(current.move.detail?.cues ?? [])]) : [current.move.cue, ...stage.cues]
  const cue = cues.length ? cues[cueIdx % cues.length] : ''

  const fullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen()
    else document.documentElement.requestFullscreen?.()
  }

  // 프로그램을 골라 두기만 하고 아직 한 번도 재생하지 않았으면 대기 화면을 그대로 둡니다 (연결 코드가 계속 보이게)
  const ready = session.status === 'paused' && session.stageIndex === 0 && session.elapsedBeforePause === 0 && session.stageStartedAt === null
  const idle = session.status === 'idle' || ready
  // 코드로 불려 온 TV(로그인하지 않은 기기)는 연결을 풀고 새 코드를 받을 수 있습니다
  const paired = inAccountRoom(sync.room) && !institution
  const unpair = () => {
    setRoom(null)
    createRoom()
  }
  const detail = current?.move.detail
  // 이 단계의 다음 동작, 없으면 다음 단계의 첫 동작
  const nextMove = current && stage ? (stage.moves[current.index + 1] ?? program?.stages[session.stageIndex + 1]?.moves[0]) : undefined
  const next = nextExercise()

  return (
    <div className="font-dash group relative h-tv w-screen select-none overflow-hidden bg-[#0B0D11] text-white" style={{ background: stage ? toneBg[stage.tone] : undefined }}>
      <button
        type="button"
        onClick={fullscreen}
        aria-label="전체 화면"
        className="absolute right-4 top-4 z-50 grid h-10 w-10 place-items-center rounded-lg bg-white/10 text-white/70 opacity-0 transition-opacity hover:bg-white/20 hover:text-white focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
      >
        <Maximize2 className="h-4 w-4" />
      </button>

      <AnimatePresence mode="wait">
        {idle ? (
          /* ---------- 대기 화면 ---------- */
          <motion.div key="idle" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.4 }} className="absolute inset-0 flex flex-col items-center p-[min(2.5rem,5vh)]">
            {/* 위아래 빈칸이 남는 높이를 나눠 가집니다. 핸드폰처럼 낮은 화면에서는 빈칸이 줄고, 글자는 겹치지 않습니다 */}
            <div className="min-h-0 flex-1" />
            <Logo inverse tone="neutral" size={36} className="[&>span]:!text-[22px]" />
            <p className="tnum mt-[min(2.5rem,4vh)] text-[clamp(48px,min(12vw,22vh),160px)] font-semibold leading-none tracking-[-0.04em]">{clock.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false })}</p>
            <p className="mt-[min(1rem,2vh)] text-[clamp(16px,min(2.4vw,5vh),30px)] text-white/70">{clock.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'long' })}</p>
            <div className="mt-[min(3rem,5vh)] w-[min(720px,80vw)] border-t border-white/15 pt-[min(2rem,3.5vh)] text-center">
              <p className="text-[clamp(13px,1.4vw,18px)] text-white/55">{ready ? '준비된 운동' : '다음 운동'}</p>
              <p className="mt-1 text-[clamp(18px,min(2.6vw,5.6vh),34px)] font-medium">{ready && program ? program.name : next ? `${next.time} · ${next.title}` : '오늘 예정된 운동이 없습니다'}</p>
              <p className="mt-[min(0.5rem,1.2vh)] text-[clamp(13px,1.3vw,17px)] text-white/55">출석 어르신 {presentCount}명 · 태블릿에서 재생을 누르면 화면이 켜집니다</p>
            </div>
            <div className="flex flex-1 items-end pt-[min(1.5rem,3vh)]">
              {inAccountRoom(sync.room) ? (
                <div className="flex flex-wrap items-center justify-center gap-x-[max(12px,1.6vw)] gap-y-1 text-[clamp(13px,1.3vw,17px)] text-white/55">
                  <span className="inline-flex items-center gap-2 font-medium text-white">
                    <span className={`h-2 w-2 rounded-full ${sync.link === 'lost' ? 'bg-d-bad' : 'bg-d-ok'}`} />
                    {sync.link === 'lost' ? '인터넷 연결을 확인해 주세요' : '이 TV는 기관 계정에 연결되어 있습니다'}
                  </span>
                  {sync.link === 'lost' ? null : <span>{sync.controller ? '태블릿 연결됨' : '코드 없이, 태블릿에서 로그인하면 바로 이어집니다'}</span>}
                  {paired ? (
                    <button type="button" onClick={unpair} className="rounded-md px-2 py-1 text-white/55 underline underline-offset-4 hover:text-white focus-visible:text-white">
                      연결 풀고 새 코드 받기
                    </button>
                  ) : null}
                </div>
              ) : sync.room ? (
                <div className="flex flex-wrap items-center justify-center gap-x-[max(12px,1.6vw)] gap-y-1 text-[clamp(13px,1.3vw,17px)] text-white/55">
                  <span>태블릿 연결 코드</span>
                  <span className="tnum text-[clamp(22px,2.6vw,36px)] font-semibold leading-tight tracking-[0.06em] text-white">{spaced(sync.room)}</span>
                  <span className="inline-flex items-center gap-2">
                    <span className={`h-2 w-2 rounded-full ${sync.link === 'lost' ? 'bg-d-bad' : sync.controller ? 'bg-d-ok' : 'bg-white/30'}`} />
                    {sync.link === 'lost' ? '인터넷 연결을 확인해 주세요' : sync.controller ? '태블릿 연결됨' : '태블릿의 「TV 연결」에 입력하세요'}
                  </span>
                </div>
              ) : null}
            </div>
          </motion.div>
        ) : session.status === 'completed' ? (
          /* ---------- 완료 화면 ---------- */
          <motion.div key="done" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.4, ease }} className="absolute inset-0 flex flex-col items-center justify-center p-10 text-center">
            <span className="grid h-[clamp(96px,14vw,160px)] w-[clamp(96px,14vw,160px)] place-items-center rounded-full bg-d-a text-white">
              <Check className="h-1/2 w-1/2" strokeWidth={2.5} />
            </span>
            <h1 className="mt-8 text-[clamp(40px,6vw,88px)] font-semibold leading-tight tracking-[-0.03em]">오늘 운동을 모두 마쳤습니다</h1>
            <p className="mt-4 text-[clamp(22px,3vw,40px)] font-medium text-tv-cue">정말 수고 많으셨어요. 물 한 잔 드세요</p>
            <p className="mt-10 text-[clamp(16px,1.8vw,24px)] text-white/55">
              {program?.name} · 참여 {Object.keys(session.seniorStatus).length}명
            </p>
          </motion.div>
        ) : (
          /* ---------- 송출 화면 ---------- */
          <motion.div key="live" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.4 }} className="absolute inset-0">
            {/* 영상 영역: 영상이 있는 동작은 영상을, 없는 동작(호흡)은 실루엣을 보여 줍니다 */}
            {/* 다음 동작의 영상도 미리 올려 두어, 넘어갈 때 기다리지 않게 합니다 */}
            {current
              ? [current.move, nextMove].map((mv, i) =>
                  // 다음 동작이 같은 영상 파일을 이어 쓰면 영상을 바꾸지 않고 그대로 틀어 둡니다 (끊김 없이 넘어갑니다)
                  mv?.detail && (i === 0 || mv.detail.video !== current.move.detail?.video) ? (
                    <MoveVideo
                      key={mv.detail.video}
                      src={asset(mv.detail.video)}
                      poster={asset(mv.detail.poster)}
                      at={(mv.detail.videoStart ?? 0) + (i === 0 ? elapsed - current.startSec : 0)}
                      playing={session.status === 'playing'}
                      muted={muted}
                      active={i === 0}
                    />
                  ) : null,
                )
              : null}
            <div className={`absolute inset-0 place-items-center ${detail ? 'hidden' : 'grid'}`}>
              <motion.div key={current?.index} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.4, ease }} className="flex h-full w-full flex-col items-center justify-center pb-[18vh] pt-[12vh]">
                <Figure className="h-[min(48vh,56vw)]" color="#E6EAF2" floor="#4A5261" />
                <p className="mt-6 text-[clamp(28px,4vw,56px)] font-medium">{current?.move.name}</p>
                <p className="tnum mt-2 text-[clamp(16px,1.8vw,24px)] text-white/55">
                  동작 {current ? current.index + 1 : 0} / {stage?.moves.length ?? 0}
                  {phase ? (phase.resting ? ` · 쉬는 시간 · 다음은 ${phase.set}세트` : ` · ${phase.set} / ${phase.total}세트 · ${current?.move.detail?.perSet}`) : ''}
                </p>
              </motion.div>
            </div>

            {/* 영상 위에는 영상 자체의 세트 표시와 자막이 있으므로, 가운데 위에 단계 정보만 얹습니다 */}
            {detail && program && stage && current ? (
              <div className="absolute left-1/2 top-[2.2vh] z-10 flex -translate-x-1/2 flex-col items-center gap-[1.2vh]">
                <p className="tnum flex items-center gap-[1vw] whitespace-nowrap rounded-full bg-black/60 px-[1.6vw] py-[0.9vh] text-[clamp(12px,1.25vw,19px)] text-white/85 backdrop-blur">
                  <span className={`h-[0.7vw] w-[0.7vw] min-h-2 min-w-2 rounded-full ${session.status === 'playing' ? 'animate-pulse bg-[#F06A6A]' : 'bg-[#F2B84B]'}`} />
                  <span className="font-medium text-white">
                    {session.stageIndex + 1}단계 · {stage.title}
                  </span>
                  <span>
                    동작 {current.index + 1} / {stage.moves.length}
                  </span>
                  <span>단계 남은 시간 {fmtClock(remaining)}</span>
                </p>
                {muted ? (
                  <button type="button" onClick={() => setMuted(false)} className="flex items-center gap-[0.6vw] rounded-full bg-white px-[1.6vw] py-[0.9vh] text-[clamp(13px,1.4vw,21px)] font-semibold text-[#0B0D11] shadow-[0_8px_24px_rgba(0,0,0,0.35)] hover:bg-[#F0F2F5]">
                    <VolumeX className="h-[1.2em] w-[1.2em]" /> 소리 켜기
                  </button>
                ) : null}
              </div>
            ) : null}
            {detail && !muted ? (
              <button type="button" onClick={() => setMuted(true)} aria-label="소리 끄기" className="absolute right-16 top-4 z-50 grid h-10 w-10 place-items-center rounded-lg bg-white/10 text-white/70 opacity-0 transition-opacity hover:bg-white/20 hover:text-white focus-visible:opacity-100 group-hover:opacity-100">
                <Volume2 className="h-4 w-4" />
              </button>
            ) : null}

            {/* 핸드폰을 세로로 들면 영상이 작게 나옵니다. 돌리라고 알려 줍니다 */}
            {detail ? (
              <p className="pointer-events-none absolute inset-x-0 bottom-[8vh] z-10 hidden justify-center px-6 [@media(orientation:portrait)_and_(max-width:640px)]:flex">
                <span className="rounded-full bg-white/12 px-4 py-2 text-center text-[14px] text-white/80 backdrop-blur">가로로 돌리면 영상이 화면에 꽉 찹니다</span>
              </p>
            ) : null}

            {/* 상단 브로드캐스트 HUD */}
            {program && stage && !detail ? (
              <header className="absolute inset-x-0 top-0 flex items-start justify-between gap-6 bg-gradient-to-b from-black/60 to-transparent px-[4vw] pb-[6vh] pt-[3vh]">
                <div className="min-w-0">
                  <p className="flex items-center gap-3 text-[clamp(14px,1.5vw,20px)] text-white/70">
                    <span className={`h-3 w-3 rounded-full ${session.status === 'playing' ? 'animate-pulse bg-[#F06A6A]' : 'bg-[#F2B84B]'}`} />
                    {session.status === 'playing' ? '송출 중' : '일시정지'} · {program.name}
                  </p>
                  <h1 className="mt-2 truncate text-[clamp(28px,3.6vw,52px)] font-medium leading-tight">
                    {session.stageIndex + 1}단계 · {stage.title}
                  </h1>
                  <div className="mt-4 flex w-[min(520px,40vw)] gap-2">
                    {program.stages.map((s, i) => (
                      <div key={s.id} className="h-2 flex-1 overflow-hidden rounded-full bg-white/15">
                        <div className="h-full rounded-full bg-tv-cue transition-[width] duration-500 ease-linear" style={{ width: i < session.stageIndex ? '100%' : i === session.stageIndex ? `${progress * 100}%` : '0%' }} />
                      </div>
                    ))}
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <p className="text-[clamp(14px,1.5vw,20px)] text-white/70">남은 시간</p>
                  <p className="tnum text-[clamp(44px,6.5vw,96px)] font-semibold leading-none tracking-[-0.04em]">{fmtClock(remaining)}</p>
                  <p className="tnum mt-1 text-[clamp(13px,1.3vw,18px)] text-white/50">단계 {fmtClock(stageDuration(stage))}</p>
                </div>
              </header>
            ) : null}

            {/* 일시정지 오버레이 */}
            <AnimatePresence>
              {session.status === 'paused' ? (
                <motion.div key="paused" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} className="absolute inset-0 grid place-items-center bg-black/45">
                  <div className="flex items-center gap-4 rounded-2xl border border-white/15 bg-black/60 px-10 py-6">
                    <Pause className="h-[clamp(32px,4vw,56px)] w-[clamp(32px,4vw,56px)] fill-current text-[#F2B84B]" />
                    <span className="text-[clamp(28px,4vw,56px)] font-medium">잠시 멈춤</span>
                  </div>
                </motion.div>
              ) : null}
            </AnimatePresence>

            {/* 하단 큐잉 자막 바 (시그니처). 영상에는 자막이 들어 있어 겹치지 않게 뺍니다 */}
            <footer className={`absolute inset-x-0 bottom-0 px-[3vw] pb-[3vh] ${detail ? 'hidden' : ''}`}>
              <div className="rounded-2xl bg-black/85 px-[3vw] py-[2.4vh] text-center">
                <motion.p key={cue} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease }} className="text-[clamp(30px,4.6vw,66px)] font-semibold leading-[1.25] text-tv-cue">
                  {cue}
                </motion.p>
              </div>
            </footer>

            {/* 긴급 휴식 오버레이 */}
            <AnimatePresence>
              {session.status === 'emergency' ? (
                <motion.div key="emergency" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.3 }} className="absolute inset-0 z-40 flex flex-col items-center justify-center bg-[#0B0D11]/95 p-10 text-center">
                  {/* 호흡 유도용 원: 4초 주기로 커졌다 작아지는, 목적이 있는 유일한 반복 모션 */}
                  <div className="relative grid place-items-center">
                    <span className="absolute h-[clamp(160px,26vw,340px)] w-[clamp(160px,26vw,340px)] animate-breathe rounded-full bg-white/10" />
                    <span className="relative grid h-[clamp(88px,14vw,180px)] w-[clamp(88px,14vw,180px)] place-items-center rounded-full bg-white text-[clamp(22px,3vw,40px)] font-semibold text-[#0B0D11]">휴식</span>
                  </div>
                  <h1 className="mt-12 text-[clamp(44px,7vw,104px)] font-semibold leading-tight tracking-[-0.03em]">잠시 쉬어가요</h1>
                  <p className="mt-6 text-[clamp(24px,3.4vw,48px)] font-semibold text-tv-cue">천천히 숨을 들이쉬고, 길게 내쉬어요</p>
                  <p className="mt-6 text-[clamp(16px,2vw,28px)] text-white/60">의자에 편하게 앉아 요양보호사의 안내를 기다려 주세요</p>
                </motion.div>
              ) : null}
            </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
