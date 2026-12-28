"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n/context";
import { api, ApiError } from "@/lib/api";

// Shown only on the phone that placed an order, after it is paid. The token was handed to this phone when it ordered;
// the server decides whether the order is rated-eligible. A visitor who only scanned the QR never sees this.
export function RatingCard({ orderId }: { orderId: string }) {
  const { t } = useI18n();
  const [token, setToken] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "eligible" | "hidden" | "done">("loading");
  const [stars, setStars] = useState(0);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let saved: string | null = null;
    try { saved = localStorage.getItem(`rating-token:${orderId}`); } catch { /* storage blocked */ }
    if (!saved) { const h = setTimeout(() => setState("hidden"), 0); return () => clearTimeout(h); }
    const tok = saved;
    const h = setTimeout(() => setToken(tok), 0);
    api.get<{ eligible: boolean; rated: boolean }>(`/public/ratings/status?token=${encodeURIComponent(tok)}`)
      .then((s) => setState(s.eligible ? "eligible" : s.rated ? "done" : "hidden"))
      .catch(() => setState("hidden"));
    return () => clearTimeout(h);
  }, [orderId]);

  if (state === "loading" || state === "hidden") return null;
  if (state === "done") return <p className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-center text-sm font-semibold text-emerald-900">{t("order.rated")}</p>;

  const submit = async () => {
    if (!token || stars < 1) return;
    setBusy(true);
    setErr(null);
    try {
      await api.post("/public/ratings", { token, stars, comment: comment.trim() || undefined });
      setState("done");
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "order.ratingFailed");
      if (e instanceof ApiError && e.status === 409) setState("done");
    }
    setBusy(false);
  };

  return (
    <section aria-label={t("order.rateVisit")} className="rounded-2xl border border-[#F1E6DA] bg-white p-4 text-[#2B1810]">
      <h3 className="text-sm font-bold text-[#2B1810]">{t("order.rateTitle")}</h3>
      <div role="radiogroup" aria-label={t("order.stars")} className="mt-2.5 flex justify-between gap-1.5">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={stars === n}
            aria-label={n === 1 ? t("order.oneStar") : t("order.manyStars", { count: n })}
            onClick={() => setStars(n)}
            className={`size-11 rounded-xl border text-2xl transition-colors ${
              stars >= n
                ? "border-[#F97316] bg-[#FFF0E3] text-[#F97316]"
                : "border-[#EDE0D4] bg-[#FDF9F4] text-[#B8A596]"
            }`}
          >
            ★
          </button>
        ))}
      </div>
      <label className="mt-3 block text-xs font-semibold text-[#7A6355]" htmlFor="rating-comment">{t("order.comment")}</label>
      <textarea
        id="rating-comment"
        value={comment}
        onChange={(e) => setComment(e.target.value.slice(0, 500))}
        rows={3}
        maxLength={500}
        placeholder="Tell us what you loved..."
        className="mt-1 w-full rounded-xl border border-[#EDE0D4] bg-[#FDF9F4] p-2.5 text-sm text-[#2B1810] placeholder:text-[#A38F80] focus:border-[#F97316] focus:outline-none"
      />
      {err && <p role="alert" className="mt-2 text-xs font-semibold text-red-600">{t(err)}</p>}
      <button
        type="button"
        className="mt-3 h-11 w-full rounded-full bg-[#F97316] text-sm font-bold text-white shadow-sm hover:bg-[#EA650C] disabled:opacity-50"
        disabled={busy || stars < 1}
        onClick={() => void submit()}
      >
        {busy ? t("order.sendingRating") : t("order.sendRating")}
      </button>
    </section>
  );
}
