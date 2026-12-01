import { useEffect, useState, type FormEvent } from 'react';
import { LockKeyhole, Radio, Save, Star, UserRound } from 'lucide-react';
import type { User } from 'firebase/auth';
import type { ListenerProfileFields } from '../context/FirebaseContext';
import type { StationGenre, WorldRegionId } from '../types/radio';

interface ListenerProfileViewProps {
  authReady: boolean;
  authBusy: boolean;
  user: User | null;
  profile: ListenerProfileFields | null;
  onSignIn: () => void;
  onSave: (profile: ListenerProfileFields) => Promise<void>;
  onTuneStation: (station: StationGenre) => void;
}

const STATIONS: { id: StationGenre; label: string; detail: string }[] = [
  { id: 'witchhouse', label: 'Witch House', detail: 'Shadowed and atmospheric' },
  { id: 'wave', label: 'Wave', detail: 'Melodic, spacious, and nocturnal' },
  { id: 'future_garage', label: 'Future Garage', detail: 'Broken rhythms and warm low end' },
  { id: 'progressive_trance', label: 'Progressive Trance', detail: 'Long-form, evolving momentum' },
];

const REGIONS: { id: WorldRegionId; label: string }[] = [
  { id: 'north_america', label: 'North America' },
  { id: 'latin_america', label: 'Latin America' },
  { id: 'europe', label: 'Europe' },
  { id: 'middle_east_africa', label: 'Middle East & Africa' },
  { id: 'asia_pacific', label: 'Asia Pacific' },
  { id: 'oceania', label: 'Oceania' },
];

const controlClassName =
  'mt-2 min-h-11 w-full rounded-md border border-white/12 bg-[#0B0D11] px-3.5 py-2.5 text-sm text-[#F1F3F5] outline-none transition focus:border-amber-500/70 focus:ring-2 focus:ring-amber-500/20';

export function ListenerProfileView({
  authReady,
  authBusy,
  user,
  profile,
  onSignIn,
  onSave,
  onTuneStation,
}: ListenerProfileViewProps) {
  const [draft, setDraft] = useState<ListenerProfileFields | null>(profile);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setDraft((current) => (profile ? current ?? profile : null));
  }, [profile]);

  const updateDraft = <K extends keyof ListenerProfileFields>(
    key: K,
    value: ListenerProfileFields[K]
  ) => {
    setDraft((current) => (current ? { ...current, [key]: value } : current));
    setSaved(false);
    setSaveError(null);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft) return;

    const cleanedProfile = {
      ...draft,
      displayName: draft.displayName.trim(),
      bio: draft.bio.trim(),
    };
    if (cleanedProfile.displayName.length < 2) {
      setSaveError('Add a display name with at least 2 characters.');
      return;
    }

    setIsSaving(true);
    setSaveError(null);
    setSaved(false);
    try {
      await onSave(cleanedProfile);
      setDraft(cleanedProfile);
      setSaved(true);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'Could not save your profile.');
    } finally {
      setIsSaving(false);
    }
  };

  if (!authReady) {
    return (
      <section className="mx-auto max-w-4xl rounded-xl border border-white/8 bg-[#111419]/90 p-6 sm:p-8" aria-busy="true">
        <p className="text-sm text-[#8B949E]">Checking your listener profile…</p>
      </section>
    );
  }

  if (!user) {
    return (
      <section className="mx-auto max-w-4xl overflow-hidden rounded-xl border border-white/8 bg-[#111419]/90">
        <div className="border-b border-white/8 bg-gradient-to-br from-amber-500/10 via-transparent to-transparent px-6 py-8 sm:px-9 sm:py-10">
          <div className="mb-5 inline-flex h-12 w-12 items-center justify-center rounded-full border border-amber-400/25 bg-amber-400/10 text-amber-300">
            <UserRound className="h-5 w-5" aria-hidden="true" />
          </div>
          <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-amber-400">Listener account</p>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-[#F1F3F5] sm:text-3xl">Make the station yours.</h1>
          <p className="mt-3 max-w-xl text-sm leading-6 text-[#9AA2AD]">
            Sign in to choose your listener name, add a short private note, and keep your favorite station and region synced to your account.
          </p>
          <button
            type="button"
            disabled={authBusy}
            onClick={onSignIn}
            className="mt-6 inline-flex min-h-11 items-center gap-2 rounded-md bg-amber-400 px-4 py-2.5 text-sm font-semibold text-[#15110A] transition hover:bg-amber-300 disabled:cursor-wait disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#111419]"
          >
            <UserRound className="h-4 w-4" aria-hidden="true" />
            {authBusy ? 'Opening sign-in…' : 'Sign in with Google'}
          </button>
        </div>
        <div className="flex items-start gap-3 px-6 py-5 text-xs leading-5 text-[#8B949E] sm:px-9">
          <LockKeyhole className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
          <p>Your profile settings are private to your account. Your email is never shown on this screen.</p>
        </div>
      </section>
    );
  }

  if (!profile || !draft) {
    return (
      <section className="mx-auto max-w-4xl rounded-xl border border-white/8 bg-[#111419]/90 p-6 sm:p-8" aria-busy="true">
        <p className="text-sm text-[#8B949E]">Loading your saved profile…</p>
      </section>
    );
  }

  const isDirty =
    draft.displayName !== profile.displayName ||
    draft.bio !== profile.bio ||
    draft.preferredRegion !== profile.preferredRegion ||
    draft.preferredStation !== profile.preferredStation ||
    draft.favoriteStations.length !== profile.favoriteStations.length ||
    draft.favoriteStations.some((station) => !profile.favoriteStations.includes(station));
  const initial = (draft.displayName.trim()[0] || 'L').toLocaleUpperCase();
  const selectedStation = STATIONS.find((station) => station.id === draft.preferredStation);

  return (
    <section className="mx-auto max-w-4xl overflow-hidden rounded-xl border border-white/8 bg-[#111419]/90 shadow-2xl shadow-black/20">
      <div className="relative border-b border-white/8 bg-gradient-to-br from-amber-500/10 via-[#111419] to-[#111419] px-5 py-6 sm:px-8 sm:py-8">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-4">
            <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full border border-amber-400/35 bg-[#171B22] font-mono text-xl font-semibold text-amber-300 shadow-inner shadow-amber-500/10" role="img" aria-label={`Avatar initial ${initial}`}>
              {initial}
            </div>
            <div className="min-w-0">
              <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-amber-400">Your listener profile</p>
              <h1 className="mt-1 truncate text-2xl font-semibold tracking-tight text-[#F1F3F5]">{draft.displayName || 'Aetheris Listener'}</h1>
              <p className="mt-1 truncate text-sm text-[#8B949E]">{user.email || 'Signed-in listener'}</p>
            </div>
          </div>
          <div className="inline-flex w-fit items-center gap-2 rounded-full border border-emerald-400/20 bg-emerald-400/5 px-3 py-1.5 text-xs text-emerald-300">
            <LockKeyhole className="h-3.5 w-3.5" aria-hidden="true" />
            Private to you
          </div>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="grid gap-7 px-5 py-6 sm:px-8 sm:py-8 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="space-y-6">
          <div>
            <label htmlFor="listener-display-name" className="text-sm font-medium text-[#E5E7EB]">Listener name</label>
            <p id="listener-name-help" className="mt-1 text-xs leading-5 text-[#7F8792]">The name attached to your account around the station.</p>
            <input
              id="listener-display-name"
              name="displayName"
              type="text"
              autoComplete="nickname"
              required
              minLength={2}
              maxLength={80}
              value={draft.displayName}
              onChange={(event) => updateDraft('displayName', event.target.value)}
              aria-describedby="listener-name-help"
              className={controlClassName}
            />
          </div>

          <div>
            <label htmlFor="listener-bio" className="text-sm font-medium text-[#E5E7EB]">A little about your listening</label>
            <p id="listener-bio-help" className="mt-1 text-xs leading-5 text-[#7F8792]">A private note about the sounds you come back to.</p>
            <textarea
              id="listener-bio"
              name="bio"
              rows={4}
              maxLength={180}
              value={draft.bio}
              onChange={(event) => updateDraft('bio', event.target.value)}
              aria-describedby="listener-bio-help listener-bio-count"
              placeholder="Ambient nights, broken rhythms, long mixes…"
              className={`${controlClassName} min-h-28 resize-y leading-6 placeholder:text-[#626A75]`}
            />
            <p id="listener-bio-count" className="mt-1 text-right font-mono text-[11px] text-[#6E7781]">{draft.bio.length}/180</p>
          </div>

          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <label htmlFor="listener-region" className="text-sm font-medium text-[#E5E7EB]">Your region</label>
              <select
                id="listener-region"
                name="preferredRegion"
                value={draft.preferredRegion}
                onChange={(event) => updateDraft('preferredRegion', event.target.value as WorldRegionId)}
                className={controlClassName}
              >
                {REGIONS.map((region) => <option key={region.id} value={region.id}>{region.label}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="listener-station" className="text-sm font-medium text-[#E5E7EB]">Favorite station</label>
              <select
                id="listener-station"
                name="preferredStation"
                value={draft.preferredStation}
                onChange={(event) => updateDraft('preferredStation', event.target.value as StationGenre)}
                className={controlClassName}
              >
                {STATIONS.map((station) => <option key={station.id} value={station.id}>{station.label}</option>)}
              </select>
            </div>
          </div>

          <fieldset className="space-y-3">
            <legend className="text-sm font-medium text-[#E5E7EB]">Saved stations</legend>
            <p className="text-xs leading-5 text-[#7F8792]">Choose stations to keep in your personal quick-tune list.</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {STATIONS.map((station) => {
                const checked = draft.favoriteStations.includes(station.id);
                return (
                  <label
                    key={station.id}
                    className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border border-white/8 bg-[#0C0E12] px-3 py-2 text-sm text-[#D1D5DB] transition-colors hover:border-amber-400/30 focus-within:ring-2 focus-within:ring-amber-500/50"
                  >
                    <input
                      type="checkbox"
                      name="favoriteStations"
                      value={station.id}
                      checked={checked}
                      onChange={() => updateDraft(
                        'favoriteStations',
                        checked
                          ? draft.favoriteStations.filter((favorite) => favorite !== station.id)
                          : [...draft.favoriteStations, station.id]
                      )}
                      className="h-4 w-4 accent-amber-400"
                    />
                    <span className="min-w-0 truncate">{station.label}</span>
                    {checked && <Star className="ml-auto h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />}
                  </label>
                );
              })}
            </div>
          </fieldset>
        </div>

        <aside className="flex flex-col gap-4 rounded-lg border border-white/8 bg-[#0C0E12] p-4 sm:p-5">
          <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-[0.14em] text-[#8B949E]">
            <Radio className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
            Your signal
          </div>
          <div>
            <p className="text-lg font-medium text-[#F1F3F5]">{selectedStation?.label}</p>
            <p className="mt-1 text-xs leading-5 text-[#89919C]">{selectedStation?.detail}</p>
          </div>
          <div className="space-y-2 border-t border-white/8 pt-4">
            <p className="text-xs font-medium uppercase tracking-[0.12em] text-[#8B949E]">Quick tune</p>
            {draft.favoriteStations.length ? (
              <div className="flex flex-wrap gap-2">
                {STATIONS.filter((station) => draft.favoriteStations.includes(station.id)).map((station) => (
                  <button
                    key={station.id}
                    type="button"
                    aria-pressed={draft.preferredStation === station.id}
                    onClick={() => {
                      onTuneStation(station.id);
                      updateDraft('preferredStation', station.id);
                    }}
                    className="min-h-10 rounded-md border border-amber-400/20 bg-amber-400/5 px-3 py-2 text-xs font-medium text-amber-200 transition hover:border-amber-400/50 hover:bg-amber-400/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                  >
                    {station.label}
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-xs leading-5 text-[#7F8792]">Select a station to add your first quick-tune option.</p>
            )}
          </div>
          <div className="mt-auto border-t border-white/8 pt-4 text-xs leading-5 text-[#7F8792]">
            Your name, note, region, station preference, and favorites are private to your account.
          </div>
        </aside>

        <div className="flex flex-col gap-3 border-t border-white/8 pt-5 sm:flex-row sm:items-center sm:justify-between lg:col-span-2">
          <div aria-live="polite" className="min-h-5 text-sm">
            {saveError ? <p role="alert" className="text-red-300">{saveError}</p> : saved ? <p className="text-emerald-300">Profile saved to your account.</p> : <p className="text-[#737B86]">{isDirty ? 'Unsaved changes' : 'Your profile is up to date'}</p>}
          </div>
          <button
            type="submit"
            disabled={isSaving || !isDirty}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md bg-amber-400 px-4 py-2.5 text-sm font-semibold text-[#15110A] transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:bg-white/10 disabled:text-[#747C87] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#111419]"
          >
            <Save className="h-4 w-4" aria-hidden="true" />
            {isSaving ? 'Saving…' : 'Save profile'}
          </button>
        </div>
      </form>
    </section>
  );
}
