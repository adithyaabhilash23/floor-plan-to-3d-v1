import { useState } from "react";
import {
  ArrowRight,
  Building2,
  Clock,
  FolderOpen,
  Home,
  Layers,
  LogOut,
  Plus,
  RotateCcw,
  Settings,
  Shield,
  User,
  Video,
} from "lucide-react";
import type { CanonicalBuildingJSON, DetailLevel } from "../types/building";

export type ShellTab = "home" | "floorplans" | "history" | "profile" | "settings";

export interface SessionFloorPlan {
  id: string;
  name: string;
  floor_id: string;
  createdAt: string;
  roomCount: number;
  wallCount: number;
  doorCount: number;
  windowCount: number;
  cameraCount: number;
  building: CanonicalBuildingJSON;
  previewUrl: string | null;
}

export interface SessionHistoryEvent {
  id: string;
  timestamp: string;
  action: "extraction" | "camera" | "edit" | "export" | "settings";
  label: string;
  detail?: string;
}

export interface AppSettings {
  studioUrl: string;
  apiBaseUrl: string;
  defaultDetailLevel: DetailLevel;
}

interface OnboardingGateProps {
  onAddFloorPlan: () => void;
  onSkipToHome: () => void;
}

export function OnboardingGate({ onAddFloorPlan, onSkipToHome }: OnboardingGateProps) {
  return (
    <div className="flex min-h-screen w-screen items-center justify-center bg-[#080c14] p-6 text-slate-100">
      <div className="w-full max-w-md rounded-2xl border border-[#1c2538] bg-[#0d1322] p-8 shadow-2xl shadow-black/60">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#3b82f6]/15 text-[#3b82f6] ring-1 ring-[#3b82f6]/30">
            <Layers className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <div className="text-sm font-semibold tracking-tight text-white">RIVOX 2.0</div>
            <div className="text-xs text-slate-400">Operator Workspace</div>
          </div>
        </div>

        <h1 className="text-xl font-semibold tracking-tight text-white">
          Add your first floor plan
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-400">
          Upload a 2D floor plan to generate an interactive 3D building, bind rooms, and place
          live CCTV cameras with FOV coverage cones.
        </p>

        <div className="mt-7 flex flex-col gap-2.5">
          <button
            type="button"
            onClick={onAddFloorPlan}
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#3b82f6] px-4 py-2.5 text-sm font-medium text-white shadow-lg shadow-[#3b82f6]/20 transition-colors hover:bg-[#2563eb]"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Add Floor Plan</span>
          </button>
          <button
            type="button"
            onClick={onSkipToHome}
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-[#1c2538] bg-[#080c14] px-4 py-2.5 text-sm font-medium text-slate-300 transition-colors hover:border-[#2a3650] hover:text-white"
          >
            <span>Skip to Home</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}

interface AppShellProps {
  activeTab: ShellTab;
  onTabChange: (tab: ShellTab) => void;
  hasAddedFloorPlan: boolean;
  sessionPlans: SessionFloorPlan[];
  sessionHistory: SessionHistoryEvent[];
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onResetOnboarding: () => void;
  onAddFloorPlan: () => void;
  onOpenPlanInStudio: (plan: SessionFloorPlan) => void;
  onLogout: () => void;
}

const NAV_ITEMS: { id: ShellTab; label: string; icon: typeof Home }[] = [
  { id: "home", label: "Home", icon: Home },
  { id: "floorplans", label: "Floor Plans", icon: Building2 },
  { id: "history", label: "History", icon: Clock },
  { id: "profile", label: "Profile", icon: User },
  { id: "settings", label: "Settings", icon: Settings },
];

export function AppShell({
  activeTab,
  onTabChange,
  hasAddedFloorPlan,
  sessionPlans,
  sessionHistory,
  settings,
  onUpdateSettings,
  onResetOnboarding,
  onAddFloorPlan,
  onOpenPlanInStudio,
  onLogout,
}: AppShellProps) {
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const totalCameras = sessionPlans.reduce((sum, p) => sum + p.cameraCount, 0);

  const showSaved = (msg: string) => {
    setSavedNotice(msg);
    setTimeout(() => setSavedNotice(null), 2200);
  };

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#080c14] text-slate-100 md:flex-row">
      {/* Navigation Sidebar */}
      <aside className="flex w-full shrink-0 flex-col border-b border-[#1c2538] bg-[#0d1322] md:h-full md:w-[240px] md:border-b-0 md:border-r">
        <div className="flex items-center gap-2.5 border-b border-[#1c2538] px-5 py-4">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#3b82f6]/15 text-[#3b82f6] ring-1 ring-[#3b82f6]/30">
            <Layers className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className="text-sm font-semibold tracking-tight text-white">RIVOX</span>
            <span className="text-xs text-slate-400">2.0</span>
          </div>
        </div>

        <nav
          aria-label="Workspace navigation"
          className="flex flex-1 gap-1 overflow-x-auto p-3 md:flex-col md:overflow-x-visible md:overflow-y-auto"
        >
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => onTabChange(id)}
                className={`flex shrink-0 cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors md:w-full ${
                  active
                    ? "bg-[#3b82f6]/15 text-white ring-1 ring-[#3b82f6]/30"
                    : "text-slate-400 hover:bg-[#141c2e] hover:text-slate-200"
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${active ? "text-[#3b82f6]" : "text-slate-500"}`}
                  aria-hidden="true"
                />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>

        <div className="hidden border-t border-[#1c2538] p-3 md:block">
          <button
            type="button"
            onClick={onAddFloorPlan}
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#3b82f6] px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-[#2563eb]"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Add Floor Plan</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 overflow-y-auto p-6 md:p-8">
        <div className="mx-auto max-w-5xl space-y-6">
          {/* TAB 1: HOME */}
          {activeTab === "home" && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h1 className="text-2xl font-semibold tracking-tight text-white">Overview</h1>
                  <p className="mt-1 text-sm text-slate-400">
                    Session workspace for 3D floor plans and camera coverage.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onAddFloorPlan}
                  className="flex cursor-pointer items-center gap-2 rounded-xl bg-[#3b82f6] px-4 py-2.5 text-sm font-medium text-white shadow-lg shadow-[#3b82f6]/20 transition-colors hover:bg-[#2563eb]"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>Add Floor Plan</span>
                </button>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-xl border border-[#1c2538] bg-[#0d1322] p-4">
                  <div className="flex items-center justify-between text-xs text-slate-400">
                    <span>Floor Plans</span>
                    <Building2 className="h-4 w-4 text-[#3b82f6]" aria-hidden="true" />
                  </div>
                  <div className="mt-2 font-mono text-2xl font-semibold text-white">
                    {sessionPlans.length}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500">Current session</div>
                </div>

                <div className="rounded-xl border border-[#1c2538] bg-[#0d1322] p-4">
                  <div className="flex items-center justify-between text-xs text-slate-400">
                    <span>Cameras Placed</span>
                    <Video className="h-4 w-4 text-[#06b6d4]" aria-hidden="true" />
                  </div>
                  <div className="mt-2 font-mono text-2xl font-semibold text-white">
                    {totalCameras}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500">Across session plans</div>
                </div>

                <div className="rounded-xl border border-[#1c2538] bg-[#0d1322] p-4">
                  <div className="flex items-center justify-between text-xs text-slate-400">
                    <span>Session Events</span>
                    <Clock className="h-4 w-4 text-[#3b82f6]" aria-hidden="true" />
                  </div>
                  <div className="mt-2 font-mono text-2xl font-semibold text-white">
                    {sessionHistory.length}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500">In-memory log</div>
                </div>

                <div className="rounded-xl border border-[#1c2538] bg-[#0d1322] p-4">
                  <div className="flex items-center justify-between text-xs text-slate-400">
                    <span>Onboarding</span>
                    <Shield className="h-4 w-4 text-[#06b6d4]" aria-hidden="true" />
                  </div>
                  <div className="mt-2 text-lg font-semibold text-white">
                    {hasAddedFloorPlan ? "Complete" : "Pending"}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500">Local flag only</div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-[#1c2538] bg-[#0d1322] p-5">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-white">Recent Floor Plans</h2>
                    <button
                      type="button"
                      onClick={() => onTabChange("floorplans")}
                      className="cursor-pointer text-xs font-medium text-[#3b82f6] hover:text-[#60a5fa]"
                    >
                      View all
                    </button>
                  </div>
                  {sessionPlans.length === 0 ? (
                    <div className="mt-4 rounded-lg border border-dashed border-[#1c2538] bg-[#080c14]/60 p-6 text-center text-xs text-slate-500">
                      No floor plans created in this session yet.
                    </div>
                  ) : (
                    <ul className="mt-3 space-y-2">
                      {sessionPlans.slice(0, 3).map((plan) => (
                        <li
                          key={plan.id}
                          className="flex items-center justify-between gap-3 rounded-lg border border-[#1c2538] bg-[#080c14] px-3 py-2.5"
                        >
                          <div className="min-w-0">
                            <div className="truncate text-xs font-medium text-white">
                              {plan.name}
                            </div>
                            <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                              {plan.roomCount} Rooms · {plan.cameraCount} Cams
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => onOpenPlanInStudio(plan)}
                            className="shrink-0 cursor-pointer rounded-lg border border-[#1c2538] bg-[#141c2e] px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-[#3b82f6]/50"
                          >
                            Open
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="rounded-xl border border-[#1c2538] bg-[#0d1322] p-5">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-white">Recent Activity</h2>
                    <button
                      type="button"
                      onClick={() => onTabChange("history")}
                      className="cursor-pointer text-xs font-medium text-[#3b82f6] hover:text-[#60a5fa]"
                    >
                      View log
                    </button>
                  </div>
                  {sessionHistory.length === 0 ? (
                    <div className="mt-4 rounded-lg border border-dashed border-[#1c2538] bg-[#080c14]/60 p-6 text-center text-xs text-slate-500">
                      No session events recorded yet.
                    </div>
                  ) : (
                    <ul className="mt-3 space-y-2">
                      {sessionHistory.slice(0, 4).map((ev) => (
                        <li
                          key={ev.id}
                          className="flex items-center justify-between gap-3 rounded-lg border border-[#1c2538] bg-[#080c14] px-3 py-2 text-xs"
                        >
                          <span className="truncate text-slate-200">{ev.label}</span>
                          <span className="shrink-0 font-mono text-[10px] text-slate-500">
                            {ev.timestamp}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </>
          )}

          {/* TAB 2: FLOOR PLANS */}
          {activeTab === "floorplans" && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h1 className="text-2xl font-semibold tracking-tight text-white">Floor Plans</h1>
                  <p className="mt-1 text-sm text-slate-400">
                    Floor plans generated or edited during this browser session.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onAddFloorPlan}
                  className="flex cursor-pointer items-center gap-2 rounded-xl bg-[#3b82f6] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#2563eb]"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>Add Floor Plan</span>
                </button>
              </div>

              {sessionPlans.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#1c2538] bg-[#0d1322]/60 px-6 py-16 text-center">
                  <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-[#141c2e] text-[#3b82f6]">
                    <FolderOpen className="h-5 w-5" aria-hidden="true" />
                  </div>
                  <h2 className="text-sm font-semibold text-white">No floor plans yet</h2>
                  <p className="mt-1 max-w-sm text-xs text-slate-400">
                    Open the 3D Studio to upload a blueprint and generate your first building model.
                  </p>
                  <button
                    type="button"
                    onClick={onAddFloorPlan}
                    className="mt-5 flex cursor-pointer items-center gap-2 rounded-xl bg-[#3b82f6] px-4 py-2 text-xs font-medium text-white hover:bg-[#2563eb]"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Add Floor Plan</span>
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {sessionPlans.map((plan) => (
                    <div
                      key={plan.id}
                      className="flex flex-col gap-4 rounded-xl border border-[#1c2538] bg-[#0d1322] p-4"
                    >
                      <div className="flex items-start gap-3">
                        {plan.previewUrl ? (
                          <img
                            src={plan.previewUrl}
                            alt={plan.name}
                            className="h-16 w-16 shrink-0 rounded-lg border border-[#1c2538] bg-white object-cover"
                          />
                        ) : (
                          <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg border border-[#1c2538] bg-[#080c14] text-[#3b82f6]">
                            <Building2 className="h-6 w-6" aria-hidden="true" />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-semibold text-white">
                            {plan.name}
                          </div>
                          <div className="mt-0.5 font-mono text-[11px] text-slate-400">
                            {plan.floor_id} · {plan.createdAt}
                          </div>
                          <div className="mt-2 flex flex-wrap gap-1.5 font-mono text-[10px]">
                            <span className="rounded bg-[#141c2e] px-2 py-0.5 text-slate-300">
                              {plan.roomCount} Rooms
                            </span>
                            <span className="rounded bg-[#141c2e] px-2 py-0.5 text-slate-300">
                              {plan.wallCount} Walls
                            </span>
                            <span className="rounded bg-[#141c2e] px-2 py-0.5 text-slate-300">
                              {plan.doorCount} Doors
                            </span>
                            <span className="rounded bg-[#141c2e] px-2 py-0.5 text-cyan-300">
                              {plan.cameraCount} Cams
                            </span>
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => onOpenPlanInStudio(plan)}
                        className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-[#3b82f6]/40 bg-[#3b82f6]/10 px-3 py-2 text-xs font-medium text-[#93c5fd] transition-colors hover:bg-[#3b82f6]/20"
                      >
                        <span>Open in 3D Studio</span>
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {/* TAB 3: HISTORY */}
          {activeTab === "history" && (
            <>
              <div>
                <h1 className="text-2xl font-semibold tracking-tight text-white">History</h1>
                <p className="mt-1 text-sm text-slate-400">
                  In-memory log of extractions, edits, cameras, and exports in this session.
                </p>
              </div>

              {sessionHistory.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[#1c2538] bg-[#0d1322]/60 px-6 py-16 text-center text-sm text-slate-500">
                  No activity recorded yet.
                </div>
              ) : (
                <ul className="space-y-2">
                  {sessionHistory.map((ev) => (
                    <li
                      key={ev.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#1c2538] bg-[#0d1322] px-4 py-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="rounded bg-[#141c2e] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[#06b6d4]">
                            {ev.action}
                          </span>
                          <span className="text-sm font-medium text-white">{ev.label}</span>
                        </div>
                        {ev.detail && (
                          <div className="mt-1 text-xs text-slate-400">{ev.detail}</div>
                        )}
                      </div>
                      <span className="shrink-0 font-mono text-[11px] text-slate-500">
                        {ev.timestamp}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}

          {/* TAB 4: PROFILE */}
          {activeTab === "profile" && (
            <>
              <div>
                <h1 className="text-2xl font-semibold tracking-tight text-white">Profile</h1>
                <p className="mt-1 text-sm text-slate-400">Operator identity and session details.</p>
              </div>

              <div className="max-w-lg space-y-5 rounded-2xl border border-[#1c2538] bg-[#0d1322] p-6">
                <div className="flex items-center gap-4">
                  <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[#3b82f6]/15 text-[#3b82f6] ring-1 ring-[#3b82f6]/30">
                    <User className="h-5 w-5" aria-hidden="true" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-base font-semibold text-white">RIVOX Operator</span>
                      <span className="rounded-full bg-[#06b6d4]/15 px-2 py-0.5 font-mono text-[10px] font-medium text-[#06b6d4] ring-1 ring-[#06b6d4]/30">
                        ADMIN
                      </span>
                    </div>
                    <div className="font-mono text-xs text-slate-400">admin@rivox.ai</div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 border-t border-[#1c2538] pt-4 text-xs">
                  <div className="rounded-lg bg-[#080c14] p-3">
                    <div className="text-slate-400">Session Plans</div>
                    <div className="mt-1 font-mono text-sm font-semibold text-white">
                      {sessionPlans.length}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#080c14] p-3">
                    <div className="text-slate-400">Session Events</div>
                    <div className="mt-1 font-mono text-sm font-semibold text-white">
                      {sessionHistory.length}
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={onLogout}
                  className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-sm font-medium text-rose-300 transition-colors hover:bg-rose-500/20"
                >
                  <LogOut className="h-4 w-4" aria-hidden="true" />
                  <span>Logout</span>
                </button>
              </div>
            </>
          )}

          {/* TAB 5: SETTINGS */}
          {activeTab === "settings" && (
            <>
              <div>
                <h1 className="text-2xl font-semibold tracking-tight text-white">Settings</h1>
                <p className="mt-1 text-sm text-slate-400">
                  Client-side studio preferences and onboarding flag.
                </p>
              </div>

              <div className="max-w-xl space-y-5 rounded-2xl border border-[#1c2538] bg-[#0d1322] p-6">
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-slate-300">
                    Studio URL (VITE_STUDIO_URL)
                  </span>
                  <input
                    type="text"
                    value={settings.studioUrl}
                    onChange={(e) => {
                      onUpdateSettings({ studioUrl: e.target.value });
                      showSaved("Studio URL updated");
                    }}
                    placeholder="http://127.0.0.1:5173"
                    className="w-full rounded-lg border border-[#1c2538] bg-[#080c14] px-3 py-2 font-mono text-xs text-slate-100 focus:border-[#3b82f6] focus:outline-none"
                  />
                </label>

                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-slate-300">API Base URL</span>
                  <input
                    type="text"
                    value={settings.apiBaseUrl}
                    onChange={(e) => {
                      onUpdateSettings({ apiBaseUrl: e.target.value });
                      showSaved("API base URL updated");
                    }}
                    placeholder="(empty = use Vite /api proxy)"
                    className="w-full rounded-lg border border-[#1c2538] bg-[#080c14] px-3 py-2 font-mono text-xs text-slate-100 focus:border-[#3b82f6] focus:outline-none"
                  />
                </label>

                <div className="space-y-1.5">
                  <span className="block text-xs font-medium text-slate-300">
                    Default Detail Level
                  </span>
                  <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-[#1c2538] bg-[#080c14] p-1">
                    {(["standard", "large", "ultra"] as DetailLevel[]).map((lvl) => (
                      <button
                        key={lvl}
                        type="button"
                        onClick={() => {
                          onUpdateSettings({ defaultDetailLevel: lvl });
                          showSaved(`Default detail set to ${lvl}`);
                        }}
                        className={`cursor-pointer rounded-lg py-2 text-xs font-medium capitalize transition-colors ${
                          settings.defaultDetailLevel === lvl
                            ? "bg-[#3b82f6] text-white"
                            : "text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {lvl}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="border-t border-[#1c2538] pt-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-medium text-slate-200">
                        Reset Onboarding Flag
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Sets <code className="font-mono text-slate-400">rivox_has_floor_plan</code>{" "}
                        back to <code className="font-mono text-slate-400">false</code>.
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onResetOnboarding();
                        showSaved("Onboarding flag reset");
                      }}
                      className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-300 transition-colors hover:bg-amber-500/20"
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Reset Flag</span>
                    </button>
                  </div>
                </div>

                {savedNotice && (
                  <div className="rounded-lg border border-[#06b6d4]/30 bg-[#06b6d4]/10 px-3 py-2 text-xs text-cyan-200">
                    {savedNotice}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
