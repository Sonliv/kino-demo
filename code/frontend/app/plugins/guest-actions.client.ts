import { doneStatus, laterStatus } from "~/constants/statusIcons";
import type { PendingAction } from "~/composables/useAuthPrompt";

/**
 * What a guest did before signing in (scores in the quick start, a status or score asked for in the sign-in
 * prompt) is saved as soon as there is a user: right after sign-in or sign-up, or on the next visit signed in.
 * It no longer depends on the title being on screen.
 */
export default defineNuxtPlugin(() => {
  const { user } = useAuth();
  const toast = useToast();
  let saving = false;

  async function save() {
    if (saving || !user.value) return;
    const actions = takeGuestActions();
    if (actions.length === 0) return;
    saving = true;
    const { statusOf, rateOf, rate, setStatus } = useUserLists();
    const saved = { scores: 0, statuses: 0 };
    const failed: PendingAction[] = [];
    for (const action of actions) {
      try {
        if (action.type === "rate") {
          if (rateOf(action.kind, action.id) === action.value) continue;
          await rate(action.kind, action.id, action.value);
          saved.scores++;
          // A score means the title was seen, as when it is given signed in.
          const status = statusOf(action.kind, action.id);
          if (!status || status === laterStatus(action.kind)) await setStatus(action.kind, action.id, doneStatus(action.kind));
        } else {
          if (statusOf(action.kind, action.id) === action.status) continue;
          await setStatus(action.kind, action.id, action.status);
          saved.statuses++;
        }
      } catch {
        failed.push(action);
      }
    }
    saving = false;
    const parts = [
      ...(saved.scores ? [`${saved.scores} ${pluralize(saved.scores, ["оценку", "оценки", "оценок"])}`] : []),
      ...(saved.statuses ? [`${saved.statuses} ${pluralize(saved.statuses, ["отметку", "отметки", "отметок"])} в списках`] : []),
    ];
    if (parts.length) toast.success(`Сохранили ${parts.join(" и ")}`);
    if (failed.length) {
      toast.error(`Не удалось сохранить ${failed.length} из ${actions.length}. Попробуйте ещё раз позже.`);
      // Kept for the next try: a passing network error must not lose them.
      for (const action of failed) rememberGuestAction(action);
    }
    // The home page rows are built from the scores: a fresh set shows what they bring.
    if (saved.scores) await refreshNuxtData(`home:${user.value?.id}`);
  }

  watch(() => user.value?.id, () => void save(), { immediate: true });
});
