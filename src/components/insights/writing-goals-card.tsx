"use client";

import { useState } from "react";
import type { WritingSessionsSummaryDto } from "../../services/insights-service.ts";

export function WritingGoalsCard({
  projectId,
  totalWords,
  summary,
  csrfToken,
  onLogged,
}: {
  projectId: string;
  totalWords: number;
  summary: WritingSessionsSummaryDto | null;
  csrfToken: string | null;
  onLogged: () => void;
}) {
  const [targetWords, setTargetWords] = useState(50000);
  const [dailyGoal, setDailyGoal] = useState(1000);
  const [logWords, setLogWords] = useState("250");
  const [saving, setSaving] = useState(false);

  const todayWords = summary?.todayWords ?? 0;
  const projectPct = Math.min(100, Math.round((totalWords / Math.max(1, targetWords)) * 100));
  const dailyPct = Math.min(100, Math.round((todayWords / Math.max(1, dailyGoal)) * 100));

  const recentDays = Array.from({ length: 14 }, (_, idx) => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - (13 - idx));
    const iso = d.toISOString().slice(0, 10);
    const match = summary?.sessions.find((s) => s.sessionDate === iso);
    return { iso, words: match?.wordsAdded ?? 0 };
  });

  async function handleLogSession(e: React.FormEvent) {
    e.preventDefault();
    if (!csrfToken || saving) return;
    const parsed = Number.parseInt(logWords, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/v1/projects/${encodeURIComponent(projectId)}/writing-sessions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
        body: JSON.stringify({ wordsAdded: parsed, durationSeconds: 900 }),
      });
      if (res.ok) {
        onLogged();
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-label="Writing Goals and Streaks" className="studio-card space-y-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-[var(--ink-primary)]">Writing Goals &amp; Streaks</h3>
          <p className="text-[var(--ink-muted)]">
            {totalWords.toLocaleString()} manuscript words · Current streak: {summary?.currentStreak ?? 0}d (Best:{" "}
            {summary?.longestStreak ?? 0}d)
          </p>
        </div>
        <form onSubmit={(e) => void handleLogSession(e)} className="flex items-center gap-1.5">
          <input
            type="number"
            min={1}
            aria-label="Log words written today"
            value={logWords}
            onChange={(e) => setLogWords(e.target.value)}
            className="studio-field min-h-7 w-20 text-xs"
          />
          <button
            type="submit"
            disabled={saving || !csrfToken}
            className="studio-secondary min-h-7 px-2.5 py-1 text-xs"
          >
            {saving ? "Logging..." : "+ Log Words"}
          </button>
        </form>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="font-medium text-[var(--ink-secondary)]">Project Target</span>
            <label className="flex items-center gap-1 text-[11px] text-[var(--ink-muted)]">
              <span>Goal:</span>
              <input
                type="number"
                min={500}
                step={500}
                aria-label="Project word target"
                value={targetWords}
                onChange={(e) => setTargetWords(Math.max(500, Number(e.target.value) || 500))}
                className="studio-field min-h-6 w-20 px-1.5 text-[11px]"
              />
            </label>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-[var(--surface-subtle)]">
            <div className="h-full bg-[var(--accent-primary)] transition-all" style={{ width: `${projectPct}%` }} />
          </div>
          <div className="text-[11px] text-[var(--ink-muted)]">
            {totalWords.toLocaleString()} / {targetWords.toLocaleString()} words ({projectPct}%)
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="font-medium text-[var(--ink-secondary)]">Today&apos;s Session</span>
            <label className="flex items-center gap-1 text-[11px] text-[var(--ink-muted)]">
              <span>Daily:</span>
              <input
                type="number"
                min={100}
                step={100}
                aria-label="Daily word goal"
                value={dailyGoal}
                onChange={(e) => setDailyGoal(Math.max(100, Number(e.target.value) || 100))}
                className="studio-field min-h-6 w-20 px-1.5 text-[11px]"
              />
            </label>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-[var(--surface-subtle)]">
            <div className="h-full bg-[var(--status-ok-dot)] transition-all" style={{ width: `${dailyPct}%` }} />
          </div>
          <div className="text-[11px] text-[var(--ink-muted)]">
            {todayWords.toLocaleString()} / {dailyGoal.toLocaleString()} words today ({dailyPct}%)
          </div>
        </div>
      </div>

      <div className="space-y-1">
        <div className="text-[11px] font-medium text-[var(--ink-muted)]">Last 14 Days Activity</div>
        <div className="grid grid-cols-14 gap-1" style={{ gridTemplateColumns: "repeat(14, minmax(0, 1fr))" }}>
          {recentDays.map((day) => {
            const intensity =
              day.words === 0 ? 0 : day.words < dailyGoal * 0.4 ? 1 : day.words < dailyGoal ? 2 : 3;
            const bg =
              intensity === 0
                ? "var(--surface-subtle)"
                : intensity === 1
                  ? "color-mix(in srgb, var(--accent-primary) 28%, transparent)"
                  : intensity === 2
                    ? "color-mix(in srgb, var(--accent-primary) 62%, transparent)"
                    : "var(--accent-primary)";
            return (
              <div
                key={day.iso}
                title={`${day.iso}: ${day.words} words`}
                className="h-5 rounded border border-[var(--border-subtle)]"
                style={{ backgroundColor: bg }}
              />
            );
          })}
        </div>
      </div>
    </section>
  );
}
