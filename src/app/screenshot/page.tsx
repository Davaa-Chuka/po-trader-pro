import { ScreenshotPanel } from '@/components/trader/ScreenshotPanel'

export default function ScreenshotOnly() {
  return (
    <main className="mx-auto min-h-screen max-w-3xl space-y-4 bg-zinc-950 px-3 py-4 text-zinc-100 sm:px-5">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-3">
        <div>
          <p className="text-sm font-extrabold text-zinc-100">PO TRADER <span className="text-emerald-400">PRO</span></p>
          <h1 className="text-lg font-bold">Зөвхөн зураг анализын горим</h1>
        </div>
        <a href="/" className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-semibold text-zinc-200">Бусад горим руу буцах</a>
      </header>
      <p className="rounded-lg border border-emerald-900/60 bg-emerald-950/30 p-3 text-xs text-emerald-200">
        Биржийн холболтгүй, Simulation эхлүүлэхгүй. Энэ горимд зураг дээрх тооцоолол л хийгдэнэ.
      </p>
      <ScreenshotPanel />
    </main>
  )
}
