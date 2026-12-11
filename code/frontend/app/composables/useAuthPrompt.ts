import type { MediaKind, WatchStatus } from "~/types/api";

/** What a guest did or tried to do; it is saved for them right after they sign in or sign up. */
export type PendingAction =
  | { type: "rate"; kind: MediaKind; id: string; value: number }
  | { type: "status"; kind: MediaKind; id: string; status: WatchStatus };

interface AuthPrompt {
  /** Ends the sentence «Войдите, чтобы …». */
  reason: string;
  pending?: PendingAction;
}

type Stored = PendingAction & { at: number };

export const GUEST_ACTIONS_KEY = "kino:guest-actions";
/** The quick start alone asks for five scores; a keen guest may do a few dozen things before signing up. */
const MAX_ACTIONS = 30;
/** A sign-up may wait for a confirmation letter, opened days later; a week-old intent is stale. */
const ACTIONS_TTL_MS = 7 * 24 * 60 * 60_000;

const sameTitle = (a: PendingAction, b: PendingAction) => a.type === b.type && a.kind === b.kind && a.id === b.id;

function read(): Stored[] {
  if (!import.meta.client) return [];
  try {
    const saved = JSON.parse(localStorage.getItem(GUEST_ACTIONS_KEY) ?? "[]") as Stored[];
    return Array.isArray(saved) ? saved.filter((action) => Date.now() - action.at < ACTIONS_TTL_MS) : [];
  } catch {
    return [];
  }
}

function write(actions: Stored[]) {
  if (!import.meta.client) return;
  if (actions.length) localStorage.setItem(GUEST_ACTIONS_KEY, JSON.stringify(actions.slice(-MAX_ACTIONS)));
  else localStorage.removeItem(GUEST_ACTIONS_KEY);
}

/** Keeps a guest's action, replacing an earlier one of the same kind on the same title. */
export function rememberGuestAction(action: PendingAction) {
  write([...read().filter((saved) => !sameTitle(saved, action)), { ...action, at: Date.now() }]);
}

/** A guest took back a score or status given before signing in. */
export function forgetGuestAction(action: Pick<PendingAction, "type" | "kind" | "id">) {
  write(read().filter((saved) => !sameTitle(saved, action as PendingAction)));
}

/** The kept actions, oldest first; they are removed, so they are saved once. */
export function takeGuestActions(): PendingAction[] {
  const actions = read();
  write([]);
  return actions.map(({ at: _at, ...action }) => action as PendingAction);
}

/** What a guest has done so far, for screens that show it before they sign in. */
export const guestActions = (): PendingAction[] => read().map(({ at: _at, ...action }) => action as PendingAction);

/**
 * Guests browse freely; signing in is asked for only when they try to act. `requireAuth` returns true for a
 * signed-in user, otherwise opens the prompt (<AuthPromptModal /> in the default layout) and returns false.
 */
export function useAuthPrompt() {
  const { isAuthenticated } = useAuth();
  const prompt = useState<AuthPrompt | null>("auth-prompt", () => null);

  function requireAuth(reason: string, pending?: PendingAction): boolean {
    if (isAuthenticated.value) return true;
    prompt.value = { reason, pending };
    return false;
  }

  /** Called when the guest goes to sign in or sign up: only then is the intent worth keeping. */
  function keepPending() {
    const pending = prompt.value?.pending;
    if (pending) rememberGuestAction(pending);
  }

  return { prompt, requireAuth, keepPending };
}
