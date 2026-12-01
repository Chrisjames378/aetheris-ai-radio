import { Eye, EyeOff, LogIn, LogOut, Radio, Volume2, VolumeX } from 'lucide-react';
import type { User } from 'firebase/auth';

export type WorkspaceTab = 'broadcast' | 'synth' | 'collective' | 'superintendent' | 'profile';

interface TopBarProps {
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
  isAudioActive: boolean;
  onToggleAudio: () => void;
  masterVolume: number;
  onMasterVolumeChange: (volume: number) => void;
  showMoodCanvas: boolean;
  onToggleMoodCanvas: () => void;
  authUser: User | null;
  profileName?: string;
  authBusy: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
}

const NAV_ITEMS: { id: WorkspaceTab; label: string }[] = [
  { id: 'broadcast', label: 'Live Broadcast' },
  { id: 'synth', label: 'Synth Studio' },
  { id: 'collective', label: 'Collective 512' },
  { id: 'superintendent', label: 'Superintendent' },
  { id: 'profile', label: 'Listener Profile' },
];

export function TopBar({
  activeTab,
  onSelectTab,
  isAudioActive,
  onToggleAudio,
  masterVolume,
  onMasterVolumeChange,
  showMoodCanvas,
  onToggleMoodCanvas,
  authUser,
  profileName,
  authBusy,
  onSignIn,
  onSignOut,
}: TopBarProps) {
  const volumePercent = Math.round(masterVolume * 100);
  const firstName = profileName?.split(' ')[0] || authUser?.displayName?.split(' ')[0] || 'Account';

  return (
    <header className="sticky top-0 z-30 border-b border-white/8 bg-[#0A0C0F]/95 backdrop-blur-sm">
      <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-2 px-3.5 py-2.5 sm:px-6 md:gap-6 md:py-3.5">
        <button
          type="button"
          onClick={() => onSelectTab('broadcast')}
          className="flex items-center gap-2 text-base sm:text-lg font-semibold tracking-tight text-[#F1F3F5] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 rounded"
        >
          <Radio className="h-4 w-4 text-amber-500 shrink-0" aria-hidden="true" />
          <span className="font-display">Aetheris Radio</span>
        </button>

        <nav
          aria-label="Primary workspace navigation"
          className="hidden md:flex items-center gap-6 overflow-x-auto"
        >
          {NAV_ITEMS.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`relative py-2 text-sm font-medium transition-colors duration-150 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 rounded ${
                  active
                    ? 'text-[#F1F3F5]'
                    : 'text-[#8B949E] hover:text-[#F1F3F5]'
                }`}
              >
                {item.label}
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 -bottom-[15px] h-[2px] bg-amber-500"
                  />
                )}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
          <div className="hidden xl:flex items-center gap-2.5">
            <label
              htmlFor="master-volume-slider"
              className="text-xs text-[#8B949E] whitespace-nowrap"
            >
              Gain
            </label>
            <input
              id="master-volume-slider"
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={masterVolume}
              onChange={(e) => onMasterVolumeChange(Number(e.target.value))}
              aria-label="Master broadcast volume"
              className="synth-slider w-20"
            />
            <span className="w-8 text-right font-mono text-xs text-[#D1D5DB] tabular-nums">
              {volumePercent}%
            </span>
          </div>

          <button
            type="button"
            aria-pressed={showMoodCanvas}
            aria-label={
              showMoodCanvas
                ? 'Disable background mood canvas to reduce GPU load'
                : 'Enable background mood canvas'
            }
            title={
              showMoodCanvas
                ? 'Background Canvas On (click to disable and reduce GPU load)'
                : 'Background Canvas Off (GPU saver mode)'
            }
            onClick={onToggleMoodCanvas}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1.5 sm:px-2.5 sm:py-2 text-xs font-medium transition-colors duration-150 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
              showMoodCanvas
                ? 'border-white/14 bg-[#171B22] text-[#D1D5DB] hover:bg-[#1E242E]'
                : 'border-white/8 bg-[#0B0D11] text-[#8B949E] hover:border-white/20 hover:text-[#F1F3F5]'
            }`}
          >
            {showMoodCanvas ? (
              <Eye className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
            ) : (
              <EyeOff className="h-3.5 w-3.5 text-[#6E7781]" aria-hidden="true" />
            )}
            <span className="hidden lg:inline">
              {showMoodCanvas ? 'Canvas On' : 'Canvas Off'}
            </span>
          </button>

          {authUser ? (
            <button
              type="button"
              disabled={authBusy}
              onClick={onSignOut}
              aria-label={`Sign out of ${profileName || authUser.email || authUser.displayName || 'your account'}`}
              title={`Signed in as ${profileName || authUser.email || authUser.displayName} (click to sign out)`}
              className="inline-flex items-center gap-1.5 rounded-md border border-white/14 bg-[#171B22] px-2 py-1.5 sm:px-2.5 sm:py-2 text-xs font-medium text-[#D1D5DB] hover:bg-[#1E242E] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
            >
              <LogOut className="h-3.5 w-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">{firstName}</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={authBusy}
              onClick={onSignIn}
              aria-label="Sign in with Google"
              title="Sign in with Google for Cloud Presets & Mix Sharing"
              className="inline-flex items-center gap-1.5 rounded-md border border-white/14 bg-[#171B22] px-2 py-1.5 sm:px-2.5 sm:py-2 text-xs font-medium text-[#D1D5DB] hover:bg-[#1E242E] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
            >
              <LogIn className="h-3.5 w-3.5 text-amber-400 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">Sign In</span>
            </button>
          )}

          <button
            type="button"
            onClick={onToggleAudio}
            className={`inline-flex items-center gap-1.5 sm:gap-2 rounded-md px-2.5 py-1.5 sm:px-3.5 sm:py-2 text-xs font-semibold transition-colors duration-150 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
              isAudioActive
                ? 'bg-amber-500 text-[#0A0C0F] hover:bg-amber-400'
                : 'bg-[#F1F3F5] text-[#0A0C0F] hover:bg-white'
            }`}
          >
            {isAudioActive ? (
              <>
                <Volume2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">Live Audio On</span>
                <span className="sm:hidden">Live</span>
              </>
            ) : (
              <>
                <VolumeX className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">Tune In Live</span>
                <span className="sm:hidden">Tune</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Compact Mobile Workspace Nav */}
      <nav
        aria-label="Mobile workspace navigation"
        className="flex md:hidden items-center justify-between gap-1 border-t border-white/6 px-3.5 py-1.5 overflow-x-auto"
      >
        {NAV_ITEMS.map((item) => {
          const active = activeTab === item.id;
          const shortLabel =
            item.id === 'broadcast'
              ? 'Live'
              : item.id === 'synth'
                ? 'Synth'
                : item.id === 'collective'
                  ? 'Collective'
                  : item.id === 'profile'
                    ? 'Profile'
                    : 'Super';
          return (
            <button
              key={item.id}
              type="button"
              aria-label={item.label}
              onClick={() => onSelectTab(item.id)}
              className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                active
                  ? 'bg-[#1D222B] text-amber-400'
                  : 'text-[#8B949E] hover:text-[#F1F3F5]'
              }`}
            >
              {shortLabel}
            </button>
          );
        })}
      </nav>
    </header>
  );
}
