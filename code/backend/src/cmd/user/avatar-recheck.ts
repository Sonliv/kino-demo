import { notificationKey, notify } from "../notifications/notify";
import { canCheckAvatars, checkAvatar } from "./avatar-check";
import { UserModel } from "./user.model";

/**
 * A new avatar is saved at once, marked `avatarUnchecked`, and looked at here in the background. One that turns
 * out to be forbidden is removed and its owner is told. The mark lives in the database, so a restart does not
 * lose the queue: `resumeAvatarChecks` picks it up.
 */

/** The model's free limit is per minute: after a refusal, a rest of this length is usually enough. */
const RETRY_MS = 60_000;
/** Groq down for half an hour: the rest waits for the next restart. */
const GIVE_UP_AFTER = 30;

const queue = new Set<string>();
let worker: Promise<void> | null = null;
let sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** True when this user's avatar is settled: checked, gone or replaced. */
async function checkOne(userId: string): Promise<boolean> {
  const user = await UserModel.findById(userId).select("+avatar avatarVersion avatarUnchecked");
  if (!user?.avatar || !user.avatarUnchecked) return true;
  const version = user.avatarVersion;
  const verdict = await checkAvatar(new Uint8Array(user.avatar));
  if (verdict === "unknown") return false;
  // Only the picture that was looked at: a newer upload is in the queue on its own.
  const { modifiedCount } = await UserModel.updateOne(
    { _id: userId, avatarVersion: version },
    verdict === "blocked"
      ? { $unset: { avatar: "", avatarType: "", avatarUnchecked: "" }, $set: { avatarVersion: 0 } }
      : { $unset: { avatarUnchecked: "" } },
  );
  if (verdict === "blocked" && modifiedCount) {
    await notify(userId, "avatar_removed", { dedupeKey: notificationKey.avatarRemoved(userId, version) });
  }
  return true;
}

async function work() {
  let failures = 0;
  while (queue.size > 0 && failures < GIVE_UP_AFTER) {
    const userId = queue.values().next().value!;
    if (await checkOne(userId).catch(() => false)) {
      queue.delete(userId);
      failures = 0;
    } else {
      failures++;
      await sleep(RETRY_MS);
    }
  }
}

export function checkAvatarSoon(userId: string) {
  if (!canCheckAvatars()) return;
  queue.add(userId);
  worker ??= work()
    .catch((error: unknown) => console.error("Avatar check stopped", error))
    .finally(() => (worker = null));
}

/** On startup: avatars left unchecked before a restart. */
export async function resumeAvatarChecks() {
  if (!canCheckAvatars()) return;
  const users = await UserModel.find({ avatarUnchecked: true }).select("_id").lean();
  for (const user of users) checkAvatarSoon(String(user._id));
}

/** Tests: wait for the queue, and do not really wait between tries. */
export const avatarChecksIdle = async () => {
  while (worker) await worker;
};
export const setAvatarCheckSleep = (fake: (ms: number) => Promise<void>) => (sleep = fake);
