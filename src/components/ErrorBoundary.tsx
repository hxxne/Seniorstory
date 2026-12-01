import { Component, type ReactNode } from 'react'

const TRIED = 'mm:error-reload-at'

/**
 * 화면을 그리다 오류가 나면 흰 화면으로 멈추는 대신 한 번 스스로 다시 불러옵니다.
 * 다시 불러온 직후에 또 오류가 나면 안내와 버튼을 보여 줍니다 (끝없이 새로 고치지 않게).
 */
export default class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: unknown) {
    console.error(error)
    try {
      const last = Number(sessionStorage.getItem(TRIED) ?? 0)
      if (Date.now() - last > 30_000) {
        sessionStorage.setItem(TRIED, String(Date.now()))
        location.reload()
      }
    } catch {
      /* 저장이 막힌 환경에서는 버튼으로만 다시 불러옵니다 */
    }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="font-dash grid min-h-screen place-items-center bg-white p-6 text-center text-d-1">
        <div className="max-w-sm">
          <h1 className="text-[22px] font-semibold tracking-[-0.02em]">화면을 불러오다 문제가 생겼습니다</h1>
          <p className="mt-3 text-[15px] leading-relaxed text-d-2">다시 불러오면 대부분 해결됩니다. 진행 중이던 운동은 그대로 이어집니다.</p>
          <button type="button" onClick={() => location.reload()} className="press mt-6 inline-flex h-12 items-center justify-center rounded-xl bg-d-a px-6 text-[15px] font-medium text-white hover:bg-d-a2">
            다시 불러오기
          </button>
        </div>
      </div>
    )
  }
}
